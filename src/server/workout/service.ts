import { recoveryFor } from "../../shared/write-recovery.js";
import { z } from "zod";
import { stoodInOn } from "../../analytics/adjusted-days.js";
import { analyzeSetLoad } from "../../analytics/load.js";
import {
  isCardioWorkout,
  isStrengthWorkout,
  ArnoldCardioResultSchema,
  ArnoldExerciseSchema,
  ArnoldSetSchema,
  ArnoldWorkoutSchema,
  type ArnoldDataset,
  type ArnoldExercise,
  type ArnoldPlanCardioSession,
  type ArnoldSet,
  type ArnoldWorkout,
} from "../../shared/arnold-schema-v1.js";
import {
  UNUSUAL_SET_LIMITS,
  isUnusualSet,
  isZeroExternalLoad,
  DeclineTrainingOfferInputSchema,
  WriteInputs,
  WriteResultSchema,
  WriteResponseSchema,
  type DeclineTrainingOfferInput,
  type WriteInput,
  type WriteOperation,
  type WriteResponse,
  type WriteResult,
} from "../../shared/workout-contract.js";
import {
  classified,
  isUnclassified,
  ownExerciseFields,
} from "./own-exercise.js";
import {
  STORAGE_RETRY_MESSAGE,
  commitWrite,
  type WatchRecordingRow,
  type WatchSetTiming,
} from "../plan/commit.js";
import { trainingView } from "../plan/adjustment-rules.js";
import { localDayOf } from "../reference-day.js";
import {
  WriteError,
  canonical,
  entityId,
  fingerprint,
  uuid7,
  type Actor,
  type ArnoldStore,
  type AuditEvent,
  type AuthorizationGuard,
  type EntityChange,
  type Permission,
  type WriteMode,
} from "./infrastructure.js";
import {
  MarkRecapSeenInputSchema,
  recapSeenRequestId,
  type MarkRecapSeenOutput,
} from "../../shared/recap-contract.js";
import { buildGoalChange, isGoalOperation } from "./goals.js";
import {
  asCounted,
  asHoldSet,
  isHoldExercise,
  proposeSession,
} from "./proposal.js";
import { applyChanges, missingLabel } from "./log-workout.js";

/**
 * Refuses values that are almost certainly a slip (1000 kg, 300 reps) until
 * the user confirmed them in the chat (B13, corpus case W2).
 */
function assertUsualValues(
  sets: readonly {
    load_kg?: number | null;
    reps?: number;
    duration_s?: number;
    load_basis?: string | null;
  }[],
  confirmed: true | undefined,
  /** false: a weight of 0 is not what this write says, or cannot be asked. */
  askZero = true,
) {
  if (confirmed) return;
  const zero = askZero ? sets.filter(isZeroExternalLoad) : [];
  if (zero.length)
    throw new WriteError(
      "CONFIRMATION_REQUIRED",
      "Gewicht 0 kg bei einer Übung mit Zusatzlast (Hantel, Stange oder Gerät). Es wurde nichts gespeichert. Ein unbekanntes Gewicht nie als 0 senden: Den Nutzer nach dem Gewicht fragen; nur wenn er ausdrücklich sagt, dass es wirklich 0 kg waren, mit confirm_unusual_values: true erneut senden.",
      false,
      zero.map((set) => `load_kg=0, reps=${set.reps ?? "–"}`),
    );
  const unusual = sets.filter(isUnusualSet);
  if (unusual.length)
    throw new WriteError(
      "CONFIRMATION_REQUIRED",
      `Ungewöhnlicher Wert (ein Gewicht, das für diese Übung kaum vorkommt, oder über ${UNUSUAL_SET_LIMITS.reps} Wiederholungen oder eine Haltezeit über ${UNUSUAL_SET_LIMITS.duration_s} Sekunden). Es wurde nichts gespeichert. Den Nutzer fragen, ob der Wert stimmt; nur nach ausdrücklichem Ja mit confirm_unusual_values: true erneut senden.`,
      false,
      unusual.map(
        (set) =>
          `load_kg=${set.load_kg ?? "–"}, reps=${set.reps ?? "–"}` +
          (set.duration_s !== undefined
            ? `, duration_s=${set.duration_s}`
            : ""),
      ),
    );
}

/** Monday of the week of a local calendar day (YYYY-MM-DD). */
function weekStart(date: string): string {
  const d = new Date(`${date}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() - ((d.getUTCDay() + 6) % 7));
  return d.toISOString().slice(0, 10);
}

const HOLD_ONLY =
  "Sekunden (duration_s) gibt es nur bei Halteübungen; Wiederholungen und Sekunden in einem Satz gehen nicht. Bei einer Halteübung Wiederholungen 0 angeben.";

/** The exercise row; an unknown id stands for itself. */
const exerciseIn = (data: ArnoldDataset, exercise_id: string) =>
  asCounted(
    data,
    data.exercises.find((e) => e.exercise_id === exercise_id) ?? {
      exercise_id,
      family_key: "",
    },
  );

/**
 * A set as it is saved. A hold exercise (plan hold time, or measured in
 * seconds) stores `reps = 0` and `duration_s`; reps alone mean seconds (old
 * watch). Seconds without repetitions on another exercise are kept as they
 * are; seconds together with repetitions are refused.
 */
function holdSet<
  T extends {
    exercise_id: string;
    plan_item_id?: string | null;
    reps: number;
    duration_s?: number;
  },
>(data: ArnoldDataset, spec: T): T {
  const item = spec.plan_item_id
    ? data.planItems.find((i) => i.plan_item_id === spec.plan_item_id)
    : undefined;
  if (isHoldExercise(exerciseIn(data, spec.exercise_id), item))
    return asHoldSet(spec);
  if (spec.duration_s !== undefined && spec.reps > 0)
    throw new WriteError("VALIDATION_ERROR", HOLD_ONLY);
  return spec;
}

/** The changes of `update_set` with the same rule for holds. */
function holdChanges(
  data: ArnoldDataset,
  before: ArnoldSet,
  changes: Partial<ArnoldSet>,
): Partial<ArnoldSet> {
  const item = before.plan_item_id
    ? data.planItems.find((i) => i.plan_item_id === before.plan_item_id)
    : undefined;
  const hold =
    before.duration_s !== undefined ||
    isHoldExercise(exerciseIn(data, before.exercise_id), item);
  if (hold) {
    if (changes.duration_s !== undefined) return { ...changes, reps: 0 };
    if (changes.reps !== undefined && changes.reps > 0)
      return {
        ...changes,
        reps: 0,
        duration_s: Math.min(changes.reps, 3600),
      };
    return changes;
  }
  if (changes.duration_s !== undefined && (changes.reps ?? before.reps) > 0)
    throw new WriteError("VALIDATION_ERROR", HOLD_ONLY);
  return changes;
}

/**
 * What only the watch route sets (07 D-08, D-09). It is a separate argument,
 * never part of the tool input, so /mcp can neither claim `source: sync` nor
 * pick a client session.
 */
export interface WatchUpload {
  client_session_id: string;
  device_id: string;
  app_version: string;
  set_timings: readonly WatchSetTiming[];
}
interface InternalWrite {
  source: "sync";
  watch: WatchUpload;
}

export interface LoggingOptions {
  mode: WriteMode;
  trackerId: string;
  store: ArnoldStore;
  authorization: AuthorizationGuard;
  clock?: () => Date;
  id?: () => string;
}
const events = {
  start_workout: "WORKOUT_CREATED",
  log_workout_sets: "SET_CREATED",
  update_set: "SET_UPDATED",
  void_set: "SET_VOIDED",
  complete_workout: "WORKOUT_COMPLETED",
  cancel_workout: "WORKOUT_CANCELLED",
  log_workout: "WORKOUT_LOGGED",
  rate_workout: "WORKOUT_RATED",
  void_workout: "WORKOUT_VOIDED",
  create_exercise: "EXERCISE_CREATED",
  create_training_goal: "GOAL_CREATED",
  update_training_goal: "GOAL_UPDATED",
  archive_training_goal: "GOAL_ARCHIVED",
  log_body_weight: "BODY_WEIGHT_LOGGED",
  void_body_weight: "BODY_WEIGHT_VOIDED",
} as const satisfies Record<WriteOperation, string>;
const normalize = (s: string) =>
  s
    .normalize("NFKD")
    .replace(/\p{M}/gu, "")
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]/gu, "");
/**
 * The event of one changed row. `log_workout` and `void_workout` change a
 * workout and its sets together, so each row gets the event that fits it.
 */
function eventType(
  operation: WriteOperation,
  change: EntityChange,
): AuditEvent["event_type"] {
  const table = (change as { table: string }).table;
  if (operation === "log_workout")
    return table === "cardioResults"
      ? "CARDIO_LOGGED"
      : table === "sets"
        ? change.before
          ? "SET_VOIDED"
          : "SET_CREATED"
        : change.before
          ? "WORKOUT_VOIDED"
          : "WORKOUT_LOGGED";
  if (operation === "void_workout")
    return table === "sets"
      ? "SET_VOIDED"
      : (change.after as ArnoldWorkout).status === "voided"
        ? "WORKOUT_VOIDED"
        : "WORKOUT_RECORDING_MOVED";
  return events[operation];
}

/** The same strength session, saved for the same day: what Arnold asks about. */
const isSavedTwin = (w: ArnoldWorkout, date: string, name: string | null) =>
  w.status === "completed" &&
  isStrengthWorkout(w) &&
  w.workout_date_local === date &&
  normalize(w.session_name_snapshot ?? "") === normalize(name ?? "");

/** The same strength session, started for the same day and still open. */
const isRunningTwin = (
  w: ArnoldWorkout,
  date: string,
  session: string | null,
  name: string,
) =>
  w.status === "in_progress" &&
  isStrengthWorkout(w) &&
  w.workout_date_local === date &&
  (session !== null
    ? w.session_id === session
    : w.session_id === null &&
      normalize(w.session_name_snapshot ?? "") === normalize(name));

/**
 * The watch recording of a training that takes the place of another one: its
 * own, else the one of the replaced training (07 D-09). Recording and health
 * data hang on this id, so they follow without a second write.
 */
const recordingAfterReplacing = (
  own: string | null | undefined,
  replaced: ArnoldWorkout | undefined,
) => own ?? replaced?.client_session_id;

/** Fields whose before/after values an audit event records. */
const AUDITED_FIELDS = [
  "status",
  "reps",
  "reps_basis",
  "load_kg",
  "load_basis",
  "implement_count",
  "execution_mode",
  "side",
  "rpe",
  "rir",
  "default_load_basis",
  "default_execution_mode",
  "default_implement_count",
  "kind",
  "primary_muscles",
  "secondary_muscles",
  "family_key",
  "target_value",
  "measured_on",
  "weight_kg",
  "session_rpe",
  "duration_s",
  "minutes",
  "intensity",
  "modality",
] as const;

/** One audit event per changed row, with the business-relevant fields only. */
function auditEvents(
  operation: WriteOperation,
  input: Record<string, unknown>,
  changes: readonly EntityChange[],
  actor: Actor,
  now: string,
): AuditEvent[] {
  const value = (row: object | null, key: string) =>
    row ? (row as Record<string, unknown>)[key] : undefined;
  return changes.map((c) => ({
    operation_id: String(input.request_id),
    event_type: eventType(operation, c),
    entity_id: entityId(c.after),
    at: now,
    actor: actor.subject,
    previous_revision: c.before?.row_revision ?? null,
    new_revision: c.after.row_revision,
    result: "verified",
    changed_fields: Object.keys(c.after).filter(
      (key) =>
        !c.before ||
        canonical(value(c.after, key)) !== canonical(value(c.before, key)),
    ),
    correction_reason:
      typeof input.correction_reason === "string"
        ? input.correction_reason
        : null,
    changes: Object.fromEntries(
      AUDITED_FIELDS.filter(
        (field) =>
          field in c.after &&
          (!c.before ||
            canonical(value(c.after, field)) !==
              canonical(value(c.before, field))),
      ).map((field) => [
        field,
        {
          before: c.before ? value(c.before, field) : null,
          after: value(c.after, field),
        },
      ]),
    ),
  }));
}
/**
 * The plan version that applied on a local day, if `has` accepts it: the
 * adjustment that stood in on that day (UX-008), else the version in force.
 * What an adjustment leaves out still belongs to the plan below it.
 */
function planForDay(
  data: ArnoldDataset,
  date: string,
  timezone: string,
  has: (planVersionId: string) => boolean,
): string | undefined {
  const adjustment = (data.planAdjustments ?? []).find(
    (a) => stoodInOn(a, date) && has(a.plan_version_id),
  );
  if (adjustment) return adjustment.plan_version_id;
  const day = (utc: string) => localDayOf(new Date(utc), timezone);
  const inForce = newestActivated(data).find(
    (p) => day(p.activated_at_utc!) <= date,
  );
  return inForce &&
    (inForce.retired_at_utc === null || date <= day(inForce.retired_at_utc)) &&
    has(inForce.plan_version_id)
    ? inForce.plan_version_id
    : undefined;
}

const newestActivated = (data: ArnoldDataset) =>
  data.plans
    .filter((p) => p.activated_at_utc !== null)
    .sort((a, b) => b.activated_at_utc!.localeCompare(a.activated_at_utc!));

/**
 * The plan version a session id refers to on a local day. A session keeps its
 * id across versions, so the id alone names several: the one that applied on
 * the day (`planForDay`), else (a day before the plan began, or a session it
 * no longer has) the newest one with the session.
 */
function versionForDay(
  data: ArnoldDataset,
  versionIds: ReadonlySet<string>,
  date: string,
  timezone: string,
): string | undefined {
  const applied = planForDay(data, date, timezone, (id) => versionIds.has(id));
  if (applied) return applied;
  const activated = newestActivated(data).filter((p) =>
    versionIds.has(p.plan_version_id),
  );
  const chosen =
    activated.find(
      (p) => localDayOf(new Date(p.activated_at_utc!), timezone) <= date,
    ) ??
    activated[0] ??
    data.plans
      .filter(
        (p) =>
          versionIds.has(p.plan_version_id) &&
          trainablePlan(data, p.plan_version_id),
      )
      .sort((a, b) => b.created_at_utc.localeCompare(a.created_at_utc))[0];
  // Only a draft has it: named, so the caller refuses it as one.
  return chosen?.plan_version_id ?? [...versionIds][0];
}

/**
 * The session a name alone refers to on a local day: the one of that name in
 * the plan that applied then. Null when there is none or more than one.
 */
function sessionByName(
  data: ArnoldDataset,
  name: string,
  date: string,
  timezone: string,
): { plan: string; session: string } | null {
  const named = data.planItems.filter(
    (i) =>
      i.status === "active" && normalize(i.session_name) === normalize(name),
  );
  const versions = new Set(named.map((i) => i.plan_version_id));
  const plan = planForDay(data, date, timezone, (id) => versions.has(id));
  if (!plan) return null;
  const sessions = new Set(
    named.filter((i) => i.plan_version_id === plan).map((i) => i.session_id),
  );
  return sessions.size === 1 ? { plan, session: [...sessions][0]! } : null;
}

/** The recording row of a watch upload (start and end are checked before). */
const recordingOf = (
  internal: InternalWrite,
  input: { started_at_utc?: string | null; ended_at_utc?: string | null },
): WatchRecordingRow => ({
  client_session_id: internal.watch.client_session_id,
  device_id: internal.watch.device_id,
  started_at_utc: input.started_at_utc!,
  ended_at_utc: input.ended_at_utc!,
  set_timings: internal.watch.set_timings,
  app_version: internal.watch.app_version,
});

/**
 * A plan version a workout may be recorded against: not a draft, and a
 * temporary one (UX-008) only once its adjustment was confirmed. A workout
 * of an adjustment cancelled later keeps its version.
 */
function trainablePlan(data: ArnoldDataset, planVersionId: string): boolean {
  const plan = data.plans.find((p) => p.plan_version_id === planVersionId);
  if (!plan || plan.status === "draft") return false;
  if (plan.status !== "temporary") return true;
  return (data.planAdjustments ?? []).some(
    (a) => a.plan_version_id === planVersionId && a.confirmed_at_utc !== null,
  );
}

/** The one-time offer to rebuild an old plan (W3-08); declined the same way. */
export const PLAN_RULES_OFFER_ID = "plan-rules-offer";

/** Receipt key of a "no" (Handbuch 4.14): one per offer, the same on every device. */
export const offerDeclinedRequestId = (offerId: string) =>
  `offer-declined:${offerId}`;

/** An offer id of the watch offers: `${date}:${session key}:${kind}`. */
const READINESS_OFFER_ID = /^\d{4}-\d{2}-\d{2}:.+:(swap|lighter|move)$/;

export class WorkoutLoggingService {
  readonly mode: WriteMode;
  constructor(private options: LoggingOptions) {
    this.mode = options.mode;
    if (this.mode !== "disabled" && this.mode !== options.store.kind)
      throw new WriteError(
        "PERMISSION_DENIED",
        "Schreibmodus passt nicht zum Speicher.",
      );
  }
  async actor(
    context: unknown,
    permission: Permission = "write",
  ): Promise<Actor> {
    if (this.mode === "disabled")
      throw new WriteError(
        "PERMISSION_DENIED",
        "Schreibfunktionen sind deaktiviert.",
      );
    const actor = await this.options.authorization.authorize(
      this.options.trackerId,
      permission,
      context,
    );
    if (!actor?.verified || !actor.subject)
      throw new WriteError(
        "AUTH_REQUIRED",
        "Geprüfte Nutzeridentität erforderlich.",
      );
    if (
      actor.trackerId !== this.options.trackerId ||
      !actor.permissions.includes(permission) ||
      (this.mode === "database" && actor.kind !== "authenticated") ||
      (this.mode === "fixture" && actor.kind !== "fixture")
    )
      throw new WriteError(
        "PERMISSION_DENIED",
        "Keine Berechtigung für diesen Tracker oder Vorgang.",
      );
    return actor;
  }
  /**
   * True when the recap of this workout was acknowledged. Reads the receipt
   * only; a failing read throws, so the caller shows nothing instead of
   * showing the recap again.
   */
  async isRecapSeen(workoutId: string): Promise<boolean> {
    return this.options.store.hasOperation(recapSeenRequestId(workoutId));
  }
  /**
   * True when the user said no to this offer (receipt
   * `offer-declined:<offer_id>`). A failing read throws; the caller then
   * makes no offer (OR-68).
   */
  async isOfferDeclined(offerId: string): Promise<boolean> {
    return this.options.store.hasOperation(offerDeclinedRequestId(offerId));
  }
  /**
   * Stores the "no" to an offer (W6-04b, Handbuch 4.14) as a receipt without
   * data changes, with the audit `TRAINING_OFFER_DECLINED`, in one
   * transaction. The key follows the offer, not the `request_id`, so a repeat
   * on any device changes nothing. Throws `WriteError`.
   */
  async declineOffer(
    context: unknown,
    raw: Pick<DeclineTrainingOfferInput, "request_id" | "offer_id">,
  ): Promise<{ offer_id: string; replayed: boolean }> {
    const actor = await this.actor(context);
    const parsed = DeclineTrainingOfferInputSchema.safeParse(raw);
    if (
      !parsed.success ||
      (parsed.data.offer_id !== PLAN_RULES_OFFER_ID &&
        !READINESS_OFFER_ID.test(parsed.data.offer_id))
    )
      throw new WriteError(
        "VALIDATION_ERROR",
        "Eingaben sind nicht eindeutig oder ungültig.",
      );
    const input = parsed.data;
    const requestId = offerDeclinedRequestId(input.offer_id);
    const outcome = await commitWrite<WriteResult>({
      trackerId: this.options.trackerId,
      store: this.options.store,
      requestId,
      fingerprint: fingerprint({
        operation: "decline_training_offer",
        offer_id: input.offer_id,
      }),
      actorSubject: actor.subject,
      clock: this.options.clock ?? (() => new Date()),
      build: (_dataset, now) => ({
        changes: [],
        result: WriteResultSchema.parse({
          workout: null,
          sets: [],
          exercise: null,
          warnings: [],
        }),
        audit: [
          {
            operation_id: requestId,
            event_type: "TRAINING_OFFER_DECLINED",
            entity_id: input.offer_id,
            at: now,
            actor: actor.subject,
            previous_revision: null,
            new_revision: 0,
            result: "verified",
            changed_fields: [],
            correction_reason: null,
            changes: {},
          },
        ],
      }),
    });
    return { offer_id: input.offer_id, replayed: outcome.replayed };
  }
  /**
   * Marks the recap of a completed workout as seen (UX-006). The marker is a
   * receipt without data changes under a key derived from the workout, so it
   * is the same on every device and a repeat changes nothing. The user comes
   * from the verified token, the workout must be the user's own and completed.
   */
  async markRecapSeen(
    raw: unknown,
    context?: unknown,
  ): Promise<MarkRecapSeenOutput> {
    const workoutId =
      raw &&
      typeof raw === "object" &&
      "workout_id" in raw &&
      typeof raw.workout_id === "string"
        ? raw.workout_id
        : "";
    try {
      const actor = await this.actor(context);
      const input = MarkRecapSeenInputSchema.parse(raw);
      const requestId = recapSeenRequestId(input.workout_id);
      const outcome = await commitWrite<WriteResult>({
        trackerId: this.options.trackerId,
        store: this.options.store,
        requestId,
        fingerprint: fingerprint({
          operation: "mark_recap_seen",
          workout_id: input.workout_id,
        }),
        actorSubject: actor.subject,
        clock: this.options.clock ?? (() => new Date()),
        build: (dataset, now) => {
          const workout = dataset.workouts.find(
            (w) => w.workout_id === input.workout_id,
          );
          if (!workout)
            throw new WriteError(
              "WORKOUT_NOT_FOUND",
              "Dieses Training gibt es in deinen Daten nicht.",
            );
          if (workout.status !== "completed")
            throw new WriteError(
              "INVALID_STATUS_TRANSITION",
              "Nur ein abgeschlossenes Training hat einen Rückblick.",
            );
          return {
            changes: [],
            result: { workout, sets: [], exercise: null, warnings: [] },
            audit: [
              {
                operation_id: requestId,
                event_type: "RECAP_SEEN",
                entity_id: workout.workout_id,
                at: now,
                actor: actor.subject,
                previous_revision: workout.row_revision,
                new_revision: workout.row_revision,
                result: "verified",
                changed_fields: [],
                correction_reason: null,
                changes: {},
              },
            ],
          };
        },
      });
      return {
        ok: true,
        workout_id: input.workout_id,
        replayed: outcome.replayed,
        error: null,
      };
    } catch (error) {
      const failure =
        error instanceof WriteError
          ? error
          : error instanceof z.ZodError
            ? new WriteError(
                "VALIDATION_ERROR",
                "Eingaben sind nicht eindeutig oder ungültig.",
              )
            : new WriteError(
                "STORAGE_UNAVAILABLE",
                STORAGE_RETRY_MESSAGE,
                true,
              );
      return {
        ok: false,
        workout_id: workoutId,
        replayed: false,
        error: {
          code: failure.code,
          message: failure.message,
          retryable: failure.retryable,
        },
      };
    }
  }
  async execute(
    operation: WriteOperation,
    raw: unknown,
    context?: unknown,
    internal?: InternalWrite,
  ): Promise<WriteResponse> {
    const requestId =
      raw &&
      typeof raw === "object" &&
      "request_id" in raw &&
      typeof raw.request_id === "string"
        ? raw.request_id
        : "";
    try {
      const actor = await this.actor(context);
      const input = WriteInputs[operation].parse(raw);
      if (internal && operation !== "log_workout")
        throw new WriteError(
          "PERMISSION_DENIED",
          "Uhr-Uploads gibt es nur als log_workout.",
        );
      // The watch part belongs to the operation: the same request_id with
      // another recording is a different write.
      const hash = fingerprint(
        internal ? { operation, input, internal } : { operation, input },
      );
      const outcome = await commitWrite<WriteResult>({
        trackerId: this.options.trackerId,
        store: this.options.store,
        requestId: input.request_id,
        fingerprint: hash,
        actorSubject: actor.subject,
        clock: this.options.clock ?? (() => new Date()),
        build: async (dataset, now) => {
          const built = await this.build(
            operation,
            raw,
            dataset,
            actor,
            context,
            now,
            internal,
          );
          return {
            ...built,
            audit: auditEvents(operation, input, built.changes, actor, now),
          };
        },
      });
      return WriteResponseSchema.parse({
        ok: true,
        operation,
        request_id: input.request_id,
        ...outcome,
        error: null,
      });
    } catch (error) {
      const failure =
        error instanceof WriteError
          ? error
          : error instanceof z.ZodError
            ? new WriteError(
                "VALIDATION_ERROR",
                "Eingaben sind nicht eindeutig oder ungültig.",
                false,
                error.issues.map((i) => `${i.path.join(".")}: ${i.message}`),
              )
            : new WriteError(
                "STORAGE_UNAVAILABLE",
                STORAGE_RETRY_MESSAGE,
                true,
              );
      return {
        ok: false,
        operation,
        request_id: requestId,
        replayed: false,
        result: null,
        error: {
          code: failure.code,
          message: failure.message,
          retryable: failure.retryable,
          details: failure.details,
          recovery: recoveryFor(failure.code, failure.retryable),
        },
      };
    }
  }
  private id() {
    return this.options.id?.() ?? uuid7();
  }
  private workout(data: ArnoldDataset, id: string) {
    const row = data.workouts.find((w) => w.workout_id === id);
    if (!row)
      throw new WriteError(
        "WORKOUT_NOT_FOUND",
        "Trainingseinheit nicht gefunden.",
      );
    return row;
  }
  private revision(row: { row_revision: number }, expected: number) {
    if (row.row_revision !== expected)
      throw new WriteError(
        "REVISION_CONFLICT",
        "Revision veraltet. Datensatz erneut laden.",
        false,
        [`current_revision=${row.row_revision}`],
      );
  }
  private async editable(
    workout: ArnoldWorkout,
    correction: { correct_completed?: boolean; correction_reason?: string },
    context: unknown,
  ) {
    if (workout.status === "in_progress") return;
    if (
      workout.status === "completed" &&
      correction.correct_completed &&
      correction.correction_reason?.trim()
    ) {
      await this.actor(context, "correct_completed");
      return;
    }
    throw new WriteError(
      "INVALID_STATUS_TRANSITION",
      "Abgeschlossene Einheiten benötigen einen ausdrücklich autorisierten Korrekturvorgang mit Begründung; andere geschlossene Einheiten sind gesperrt.",
    );
  }
  private validateSet(set: ArnoldSet, date: string) {
    const parsed = ArnoldSetSchema.parse(set);
    const analysis = analyzeSetLoad(parsed, date);
    if (
      analysis.volume_reasons.includes(
        "reps_basis_ambiguous_for_execution_mode",
      ) ||
      (parsed.execution_mode === "unilateral" &&
        parsed.implement_count !== 1) ||
      (parsed.execution_mode === "alternating" && parsed.implement_count > 2)
    )
      throw new WriteError(
        "VALIDATION_ERROR",
        "Wiederholungsbasis oder Anzahl der Geräte ist für diese Ausführung nicht eindeutig.",
      );
    return parsed;
  }
  /** Marks a workout and its active sets voided; returns the voided workout. */
  private voidWorkout(
    data: ArnoldDataset,
    before: ArnoldWorkout,
    now: string,
    changes: EntityChange[],
  ) {
    const after = ArnoldWorkoutSchema.parse({
      ...before,
      status: "voided",
      updated_at_utc: now,
      row_revision: before.row_revision + 1,
    });
    changes.push({ table: "workouts", before, after });
    for (const set of data.sets)
      if (set.workout_id === before.workout_id && set.status === "active")
        changes.push({
          table: "sets",
          before: set,
          after: ArnoldSetSchema.parse({
            ...set,
            status: "voided",
            updated_at_utc: now,
            row_revision: set.row_revision + 1,
          }),
        });
    return after;
  }
  /**
   * Resolves the plan version and session of a workout. A session alone
   * belongs to the version of its day (`versionForDay`), unless the call says
   * which one it means: the training it replaces, or positions of the plan
   * the user sees now (a past day told with them). A name alone matches one
   * session of the plan that was active on that day.
   */
  private planSession(
    data: ArnoldDataset,
    planVersionId: string | null,
    sessionId: string | null,
    sessionName: string | undefined,
    day: {
      date: string;
      timezone: string;
      now: string;
      replaced: ArnoldWorkout | undefined;
      planItemIds: readonly string[];
    },
  ) {
    const { date, replaced } = day;
    let plan = planVersionId,
      session = sessionId;
    if (!plan && session) {
      const rows = data.planItems.filter((i) => i.session_id === session);
      const active = rows.filter((i) => i.status === "active");
      const shown = trainingView(data, new Date(day.now)).plans.find(
        (p) => p.status === "active",
      )?.plan_version_id;
      if (replaced?.session_id === session && replaced.plan_version_id)
        plan = replaced.plan_version_id;
      else if (
        shown !== undefined &&
        active.some(
          (i) =>
            i.plan_version_id === shown &&
            day.planItemIds.includes(i.plan_item_id),
        )
      )
        plan = shown;
      else
        plan =
          versionForDay(
            data,
            new Set(
              (active.length ? active : rows).map((i) => i.plan_version_id),
            ),
            date,
            day.timezone,
          ) ?? null;
    }
    if (!plan && !session && sessionName) {
      const found = sessionByName(data, sessionName, date, day.timezone);
      if (found) ({ plan, session } = found);
    }
    if (plan && !trainablePlan(data, plan))
      throw new WriteError(
        "VALIDATION_ERROR",
        "Planversion unbekannt oder noch im Entwurf.",
      );
    if (
      session &&
      !data.planItems.some(
        (i) => i.plan_version_id === plan && i.session_id === session,
      )
    )
      throw new WriteError(
        "VALIDATION_ERROR",
        "Session gehört nicht zur Planversion.",
      );
    return { plan, session };
  }
  /**
   * The planned cardio session a done cardio workout belongs to: the named
   * session, else the one of the active plan that fits by name, device and
   * weekday and is not done yet this week. None for free cardio.
   */
  private cardioSession(
    data: ArnoldDataset,
    input: {
      plan_version_id?: string;
      session_id?: string;
      session_name?: string;
      modality?: string;
      workout_date_local: string;
      timezone: string;
    },
  ): ArnoldPlanCardioSession | undefined {
    const active = (data.planCardioSessions ?? []).filter(
      (s) => s.status === "active",
    );
    if (input.session_id) {
      const rows = active.filter((s) => s.session_id === input.session_id);
      const version =
        input.plan_version_id ??
        versionForDay(
          data,
          new Set(rows.map((s) => s.plan_version_id)),
          input.workout_date_local,
          input.timezone,
        );
      const found = rows.find((s) => s.plan_version_id === version);
      if (!found || !trainablePlan(data, found.plan_version_id))
        throw new WriteError(
          "VALIDATION_ERROR",
          "Die Cardio-Einheit gehört nicht zu einer gültigen Planversion.",
        );
      return found;
    }
    const plan =
      input.plan_version_id ??
      planForDay(data, input.workout_date_local, input.timezone, (id) =>
        active.some((s) => s.plan_version_id === id),
      );
    if (!plan || !trainablePlan(data, plan)) return undefined;
    const date = input.workout_date_local;
    const done = (s: ArnoldPlanCardioSession) =>
      data.workouts.some(
        (w) =>
          w.status === "completed" &&
          isCardioWorkout(w) &&
          w.plan_version_id === s.plan_version_id &&
          w.session_id === s.session_id &&
          weekStart(w.workout_date_local) === weekStart(date),
      );
    let fits = active.filter(
      (s) =>
        s.plan_version_id === plan &&
        (input.modality === undefined || s.modality === input.modality) &&
        !done(s),
    );
    const named = input.session_name
      ? fits.filter(
          (s) => normalize(s.session_name) === normalize(input.session_name!),
        )
      : [];
    if (named.length === 1) return named[0];
    // A name that matches none is a free session unless the device says more.
    if (input.session_name && !named.length)
      fits = fits.filter(() => input.modality !== undefined);
    else if (named.length) fits = named;
    if (fits.length > 1) {
      const day = new Date(`${date}T00:00:00Z`).getUTCDay() || 7;
      const sameDay = fits.filter((s) => s.preferred_weekday === day);
      if (sameDay.length === 1) return sameDay[0];
    }
    return fits.length === 1 ? fits[0] : undefined;
  }
  /**
   * A done own cardio session: the workout (kind cardio, completed) and its
   * result row, assigned to the planned session where there is one. Unknown
   * minutes, intensity and device stay unknown (never 0).
   */
  private logCardio(
    data: ArnoldDataset,
    input: WriteInput<"log_workout">,
    source: "chat" | "ui" | "sync",
    technical: {
      created_at_utc: string;
      updated_at_utc: string;
      row_revision: number;
    },
    clientSessionId?: string,
  ) {
    const match = this.cardioSession(data, input);
    const name = input.session_name ?? match?.session_name ?? "Cardio";
    const workout = ArnoldWorkoutSchema.parse({
      ...technical,
      workout_id: this.id(),
      activity_type: "cardio",
      workout_date_local: input.workout_date_local,
      timezone: input.timezone,
      started_at_utc: input.started_at_utc ?? null,
      ended_at_utc: input.ended_at_utc ?? null,
      plan_version_id: match?.plan_version_id ?? null,
      session_id: match?.session_id ?? null,
      session_name_snapshot: name,
      status: "completed",
      source,
      notes: input.notes ?? null,
      ...(clientSessionId ? { client_session_id: clientSessionId } : {}),
      ...(input.session_rpe !== undefined
        ? { session_rpe: input.session_rpe }
        : {}),
    });
    const results = new Map(
      (data.cardioResults ?? []).map((r) => [r.workout_id, r]),
    );
    const twins = data.workouts.filter((w) => {
      const r = results.get(w.workout_id);
      if (
        w.status !== "completed" ||
        !isCardioWorkout(w) ||
        w.workout_date_local !== input.workout_date_local
      )
        return false;
      // The same planned unit twice a day is asked about, whatever its minutes.
      if (match && w.session_id === match.session_id) return true;
      return (
        normalize(w.session_name_snapshot ?? "") === normalize(name) &&
        r?.minutes === input.minutes &&
        r?.intensity === input.intensity &&
        r?.modality === input.modality
      );
    });
    if (twins.length && !input.confirm_duplicate)
      throw new WriteError(
        "DUPLICATE_WORKOUT",
        `„${name}“ ist für ${input.workout_date_local} schon gespeichert (workout_id ${twins.map((w) => w.workout_id).join(", ")}). Es wurde nichts gespeichert. Den Nutzer fragen: zusätzlich speichern (confirm_duplicate: true) oder nichts tun.`,
        false,
        twins.map((w) => `workout_id=${w.workout_id}`),
      );
    const cardio = ArnoldCardioResultSchema.parse({
      ...technical,
      workout_id: workout.workout_id,
      activity_type: "cardio",
      ...(match
        ? {
            plan_version_id: match.plan_version_id,
            session_id: match.session_id,
          }
        : {}),
      ...(input.minutes !== undefined ? { minutes: input.minutes } : {}),
      ...(input.intensity !== undefined ? { intensity: input.intensity } : {}),
      ...(input.modality !== undefined ? { modality: input.modality } : {}),
      result_source:
        source === "ui" ? "card" : source === "sync" ? "watch" : "chat",
    });
    return {
      workout,
      changes: [
        { table: "workouts" as const, before: null, after: workout },
        { table: "cardioResults" as const, before: null, after: cardio },
      ],
    };
  }
  private async build(
    operation: WriteOperation,
    raw: unknown,
    data: ArnoldDataset,
    _actor: Actor,
    context: unknown,
    now: string,
    internal?: InternalWrite,
  ): Promise<{
    changes: EntityChange[];
    result: WriteResult;
    watchRecording?: WatchRecordingRow;
  }> {
    if (isGoalOperation(operation))
      return buildGoalChange(operation, raw, data, now, () => this.id());
    const changes: EntityChange[] = [];
    let watchRecording: WatchRecordingRow | undefined;
    const result: WriteResult = {
      workout: null,
      sets: [],
      exercise: null,
      warnings: [],
    };
    const technical = {
      created_at_utc: now,
      updated_at_utc: now,
      row_revision: 1,
    };
    switch (operation) {
      case "start_workout": {
        const input = WriteInputs.start_workout.parse(raw);
        let plan = input.plan_version_id ?? null,
          session = input.session_id ?? null;
        if (!plan && session)
          throw new WriteError(
            "VALIDATION_ERROR",
            "Session erfordert eine Planversion.",
          );
        if (!plan && !session) {
          const found = sessionByName(
            data,
            input.session_name,
            input.workout_date_local,
            input.timezone,
          );
          if (found) ({ plan, session } = found);
        }
        if (plan && !trainablePlan(data, plan))
          throw new WriteError(
            "VALIDATION_ERROR",
            "Planversion unbekannt oder noch im Entwurf.",
          );
        if (
          session &&
          !data.planItems.some(
            (i) => i.plan_version_id === plan && i.session_id === session,
          )
        )
          throw new WriteError(
            "VALIDATION_ERROR",
            "Session gehört nicht zur Planversion.",
          );
        const today = new Intl.DateTimeFormat("en-CA", {
          timeZone: input.timezone,
        }).format(new Date(now));
        if (input.workout_date_local > today)
          throw new WriteError(
            "DATE_IN_FUTURE",
            `Das Trainingsdatum ${input.workout_date_local} liegt in der Zukunft (heute ist ${today}). Es wurde nichts gespeichert. Den Nutzer nach dem richtigen Datum fragen.`,
          );
        if (
          input.started_at_utc &&
          new Intl.DateTimeFormat("en-CA", { timeZone: input.timezone }).format(
            new Date(input.started_at_utc),
          ) !== input.workout_date_local
        )
          throw new WriteError(
            "VALIDATION_ERROR",
            "Startzeit passt nicht zum angegebenen lokalen Trainingsdatum.",
          );
        // Two cards (or card and chat) must not open the same training twice.
        const running = data.workouts.filter((w) =>
          isRunningTwin(
            w,
            input.workout_date_local,
            session,
            input.session_name,
          ),
        );
        if (running.length && !input.confirm_duplicate)
          throw new WriteError(
            "DUPLICATE_WORKOUT",
            `„${input.session_name}“ läuft für ${input.workout_date_local} schon. Es wurde nichts gespeichert. Mit dieser workout_id weitermachen (log_workout_sets); nur wenn der Nutzer ausdrücklich ein zweites Training will, mit confirm_duplicate: true erneut senden.`,
            false,
            running.map((w) => `workout_id=${w.workout_id}`),
          );
        result.workout = ArnoldWorkoutSchema.parse({
          ...technical,
          workout_id: this.id(),
          workout_date_local: input.workout_date_local,
          timezone: input.timezone,
          started_at_utc: input.started_at_utc ?? null,
          ended_at_utc: null,
          plan_version_id: plan,
          session_id: session,
          session_name_snapshot: input.session_name,
          status: "in_progress",
          source: input.source ?? "chat",
          notes: input.notes ?? null,
        });
        changes.push({
          table: "workouts",
          before: null,
          after: result.workout,
        });
        break;
      }
      case "log_workout_sets": {
        const input = WriteInputs.log_workout_sets.parse(raw);
        // Seconds of a hold before the check for unusual values, so that
        // 120 s are not read as 120 repetitions.
        const specs = input.sets.map((spec) => holdSet(data, spec));
        assertUsualValues(specs, input.confirm_unusual_values);
        const workout = this.workout(data, input.workout_id);
        await this.editable(workout, {}, context);
        const previous = [
          ...data.sets.filter((s) => s.workout_id === workout.workout_id),
        ];
        for (const spec of specs) {
          const exercise = data.exercises.find(
            (e) => e.exercise_id === spec.exercise_id && e.status === "active",
          );
          if (!exercise)
            throw new WriteError(
              "EXERCISE_NOT_FOUND",
              "Aktive Übung nicht gefunden.",
            );
          if (spec.plan_item_id) {
            const item = data.planItems.find(
              (i) =>
                i.plan_item_id === spec.plan_item_id && i.status === "active",
            );
            if (
              !item ||
              item.exercise_id !== exercise.exercise_id ||
              item.plan_version_id !== workout.plan_version_id ||
              item.session_id !== workout.session_id
            )
              throw new WriteError(
                "VALIDATION_ERROR",
                "Planposition passt nicht zu Übung und Workout-Session.",
              );
          }
          const same = previous.filter(
            (s) => s.exercise_id === exercise.exercise_id,
          );
          const order =
            spec.exercise_order ??
            same[0]?.exercise_order ??
            Math.max(0, ...previous.map((s) => s.exercise_order)) + 1;
          if (
            same.some((s) => s.exercise_order !== order) ||
            previous.some(
              (s) =>
                s.exercise_id !== exercise.exercise_id &&
                s.exercise_order === order,
            )
          )
            throw new WriteError(
              "VALIDATION_ERROR",
              "Übungsreihenfolge ist widersprüchlich.",
            );
          const number =
            spec.set_number ??
            Math.max(
              0,
              ...same
                .filter(
                  (s) => s.side === spec.side && s.set_type === spec.set_type,
                )
                .map((s) => s.set_number),
            ) + 1;
          // A named set number is one place in the training: whoever sends it
          // again (another card, a retry under a new id) must not add a set.
          if (
            spec.set_number !== undefined &&
            same.some(
              (s) =>
                s.status === "active" &&
                s.set_number === number &&
                s.side === spec.side &&
                s.set_type === spec.set_type,
            )
          )
            throw new WriteError(
              "REVISION_CONFLICT",
              `Satz ${number} von „${exercise.name_de}“ ist schon gespeichert. Es wurde nichts gespeichert. Datensatz erneut laden.`,
            );
          const row = this.validateSet(
            {
              ...spec,
              ...technical,
              set_id: this.id(),
              workout_id: workout.workout_id,
              exercise_name_snapshot: exercise.name_de,
              exercise_order: order,
              set_number: number,
              plan_item_id: spec.plan_item_id ?? null,
              rpe: spec.rpe ?? null,
              rir: spec.rir ?? null,
              notes: spec.notes ?? null,
              source: input.source ?? "chat",
              status: "active",
            },
            workout.workout_date_local,
          );
          previous.push(row);
          result.sets.push(row);
          changes.push({ table: "sets", before: null, after: row });
          if (
            (row.load_kg !== null && row.load_kg > 500) ||
            row.reps > 100 ||
            (row.duration_s ?? 0) > UNUSUAL_SET_LIMITS.duration_s
          )
            result.warnings.push(
              "Ungewöhnlicher Wert wurde unverändert erfasst; Eingabe prüfen.",
            );
        }
        result.workout = workout;
        break;
      }
      case "update_set":
      case "void_set": {
        const input =
          operation === "update_set"
            ? WriteInputs.update_set.parse(raw)
            : WriteInputs.void_set.parse(raw);
        const before = data.sets.find((s) => s.set_id === input.set_id);
        if (!before)
          throw new WriteError(
            "SET_NOT_FOUND",
            "Satz nicht gefunden; stabile Satz-ID erforderlich.",
          );
        const workout = this.workout(data, before.workout_id);
        await this.editable(workout, input, context);
        this.revision(before, input.expected_row_revision);
        if (before.status !== "active")
          throw new WriteError(
            "INVALID_STATUS_TRANSITION",
            "Ein stornierter Satz kann nicht erneut verändert werden. Für Wiederholungen dieselbe Operations-ID verwenden.",
          );
        let changed: Partial<ArnoldSet> = { status: "voided" as const };
        if (operation === "update_set") {
          const update = WriteInputs.update_set.parse(raw);
          changed = holdChanges(data, before, update.changes);
          assertUsualValues(
            [{ ...before, ...changed }],
            update.confirm_unusual_values,
            // Correcting only the repetitions does not state a weight.
            update.changes.load_kg !== undefined ||
              update.changes.load_basis !== undefined,
          );
        }
        const after = this.validateSet(
          {
            ...before,
            ...changed,
            updated_at_utc: now,
            row_revision: before.row_revision + 1,
          },
          workout.workout_date_local,
        );
        changes.push({ table: "sets", before, after });
        result.sets = [after];
        result.workout = workout;
        break;
      }
      case "complete_workout":
      case "cancel_workout": {
        const input =
          operation === "complete_workout"
            ? WriteInputs.complete_workout.parse(raw)
            : WriteInputs.cancel_workout.parse(raw);
        const before = this.workout(data, input.workout_id);
        this.revision(before, input.expected_row_revision);
        if (
          before.status !== "in_progress" &&
          !(operation === "cancel_workout" && before.status === "planned")
        )
          throw new WriteError(
            "INVALID_STATUS_TRANSITION",
            "Unzulässiger Statuswechsel.",
          );
        if (
          operation === "complete_workout" &&
          !data.sets.some(
            (s) =>
              s.workout_id === before.workout_id &&
              s.status === "active" &&
              (s.reps > 0 || (s.duration_s ?? 0) > 0),
          )
        )
          throw new WriteError(
            "VALIDATION_ERROR",
            "Abschluss benötigt mindestens einen aktiven Satz mit Wiederholungen oder gehaltenen Sekunden.",
          );
        if (
          "ended_at_utc" in input &&
          typeof input.ended_at_utc === "string" &&
          new Intl.DateTimeFormat("en-CA", {
            timeZone: before.timezone,
          }).format(new Date(input.ended_at_utc)) < before.workout_date_local
        )
          throw new WriteError(
            "VALIDATION_ERROR",
            "Workout-Ende liegt vor dem lokalen Trainingstag.",
          );
        // The same session is already saved for that day (the watch or the chat
        // was faster): ask, as log_workout does.
        if (operation === "complete_workout") {
          const finish = WriteInputs.complete_workout.parse(raw);
          const name = before.session_name_snapshot ?? "";
          const twins = data.workouts.filter((w) =>
            isSavedTwin(w, before.workout_date_local, name),
          );
          if (isStrengthWorkout(before) && twins.length) {
            if (!finish.confirm_duplicate)
              throw new WriteError(
                "DUPLICATE_WORKOUT",
                `„${name}“ ist für ${before.workout_date_local} schon gespeichert (workout_id ${twins.map((w) => w.workout_id).join(", ")}). Das laufende Training ist noch offen, seine Sätze bleiben. Den Nutzer fragen: zusätzlich abschließen (confirm_duplicate: true), danach auf Wunsch das frühere zurücknehmen (void_workout), oder das laufende abbrechen (cancel_workout).`,
                false,
                twins.map((w) => `workout_id=${w.workout_id}`),
              );
            result.warnings.push(
              `Für diesen Tag sind jetzt ${twins.length + 1} Trainings „${name}“ gespeichert.`,
            );
          }
        }
        result.workout = ArnoldWorkoutSchema.parse({
          ...before,
          status: operation === "complete_workout" ? "completed" : "cancelled",
          ended_at_utc:
            "ended_at_utc" in input
              ? (input.ended_at_utc ?? null)
              : before.ended_at_utc,
          ...("session_rpe" in input && input.session_rpe !== undefined
            ? { session_rpe: input.session_rpe }
            : {}),
          updated_at_utc: now,
          row_revision: before.row_revision + 1,
        });
        changes.push({ table: "workouts", before, after: result.workout });
        break;
      }
      case "log_workout": {
        const input = WriteInputs.log_workout.parse(raw);
        const today = new Intl.DateTimeFormat("en-CA", {
          timeZone: input.timezone,
        }).format(new Date(now));
        if (input.workout_date_local > today)
          throw new WriteError(
            "DATE_IN_FUTURE",
            `Das Trainingsdatum ${input.workout_date_local} liegt in der Zukunft (heute ist ${today}). Es wurde nichts gespeichert. Den Nutzer nach dem richtigen Datum fragen.`,
          );
        // Start and end are checked like start_workout and complete_workout.
        const localDay = (iso: string) =>
          new Intl.DateTimeFormat("en-CA", { timeZone: input.timezone }).format(
            new Date(iso),
          );
        if (
          input.started_at_utc &&
          localDay(input.started_at_utc) !== input.workout_date_local
        )
          throw new WriteError(
            "VALIDATION_ERROR",
            "Startzeit passt nicht zum angegebenen lokalen Trainingsdatum.",
          );
        if (
          input.ended_at_utc &&
          localDay(input.ended_at_utc) < input.workout_date_local
        )
          throw new WriteError(
            "VALIDATION_ERROR",
            "Workout-Ende liegt vor dem lokalen Trainingstag.",
          );
        if (
          input.started_at_utc &&
          input.ended_at_utc &&
          Date.parse(input.ended_at_utc) < Date.parse(input.started_at_utc)
        )
          throw new WriteError(
            "VALIDATION_ERROR",
            "Workout-Ende liegt vor dem Beginn.",
          );
        if (internal && (!input.started_at_utc || !input.ended_at_utc))
          throw new WriteError(
            "VALIDATION_ERROR",
            "Ein Uhr-Upload braucht Beginn und Ende.",
          );
        const source = internal?.source ?? input.source ?? "chat";
        if (input.kind === "cardio") {
          if (input.replaces_workout_id)
            throw new WriteError(
              "VALIDATION_ERROR",
              "Eine Cardio-Einheit wird nicht ersetzt: void_workout und neu eintragen.",
            );
          const done = this.logCardio(
            data,
            input,
            source,
            technical,
            internal?.watch.client_session_id,
          );
          changes.push(...done.changes);
          result.workout = done.workout;
          if (internal) watchRecording = recordingOf(internal, input);
          break;
        }
        // Editing a saved workout replaces it: the old one is voided in the
        // same transaction, so there is never a moment with both or neither.
        let replaced: ArnoldWorkout | undefined;
        if (input.replaces_workout_id) {
          replaced = this.workout(data, input.replaces_workout_id);
          if (input.expected_row_revision === undefined)
            throw new WriteError(
              "VALIDATION_ERROR",
              "Zum Ersetzen ist expected_row_revision erforderlich.",
            );
          this.revision(replaced, input.expected_row_revision);
          if (replaced.status !== "completed" || !isStrengthWorkout(replaced))
            throw new WriteError(
              "INVALID_STATUS_TRANSITION",
              "Nur ein abgeschlossenes Krafttraining kann ersetzt werden.",
            );
          await this.actor(context, "correct_completed");
        }
        const { plan, session } = this.planSession(
          data,
          input.plan_version_id ?? null,
          input.session_id ?? null,
          input.session_name,
          {
            date: input.workout_date_local,
            timezone: input.timezone,
            now,
            replaced,
            planItemIds: (input.exercises ?? []).flatMap((e) =>
              e.plan_item_id ? [e.plan_item_id] : [],
            ),
          },
        );
        // Always the newest values, also when a past day is logged: that is
        // what the card and get_next_workout show. "Alles wie letztes Mal" keeps
        // last time's values instead of Arnold's recommendation.
        const options = {
          excludeWorkoutId: replaced?.workout_id,
          progression: input.same_as_last_time !== true,
        };
        const proposal =
          plan && session
            ? proposeSession(data, plan, session, options)
            : undefined;
        if (!proposal && !input.exercises?.length)
          throw new WriteError(
            "VALIDATION_ERROR",
            "Ohne Trainingstag des Plans die Übungen mit Sätzen angeben.",
          );
        const name = input.session_name ?? proposal?.session_name;
        if (!name)
          throw new WriteError("VALIDATION_ERROR", "Name des Trainings fehlt.");
        const slots = applyChanges(
          data,
          proposal?.exercises ?? [],
          input.exercises ?? [],
          options,
        );
        if (!slots.length)
          throw new WriteError(
            "VALIDATION_ERROR",
            "Es bleibt keine Übung übrig; nichts gespeichert.",
          );
        const incomplete = slots.filter((slot) => slot.missing.length);
        if (incomplete.length)
          throw new WriteError(
            "VALIDATION_ERROR",
            `Es fehlen Angaben: ${incomplete
              .map(
                (slot) =>
                  `${slot.exercise_name} (${slot.missing.map((m) => missingLabel(slot, m)).join(", ")})`,
              )
              .join(
                "; ",
              )}. Es wurde nichts gespeichert. Den Nutzer nach den fehlenden Werten fragen.`,
            false,
            incomplete.map(
              (slot) =>
                `${slot.plan_item_id ?? slot.exercise_id}: ${slot.missing.join(",")}`,
            ),
          );
        assertUsualValues(
          slots.flatMap((slot) =>
            slot.sets.map((set) => ({
              ...set,
              load_basis: slot.conventions.load_basis,
            })),
          ),
          input.confirm_unusual_values,
          // Installed watches send the 0 their dial stood on and cannot ask;
          // the training is kept, and no proposal builds on that 0.
          !internal,
        );
        if (
          !slots.some((slot) =>
            slot.sets.some((set) => set.reps > 0 || (set.duration_s ?? 0) > 0),
          )
        )
          throw new WriteError(
            "VALIDATION_ERROR",
            "Ein Training braucht mindestens einen Satz mit Wiederholungen oder gehaltenen Sekunden.",
          );
        // The same session twice on one day is almost always a slip (a second
        // "so gemacht", or the chat logging what was already saved). Arnold
        // asks first, like it does for unusual values.
        const twins = data.workouts.filter(
          (w) =>
            w.workout_id !== replaced?.workout_id &&
            isSavedTwin(w, input.workout_date_local, name),
        );
        if (twins.length && !input.confirm_duplicate)
          throw new WriteError(
            "DUPLICATE_WORKOUT",
            `„${name}“ ist für ${input.workout_date_local} schon gespeichert (workout_id ${twins.map((w) => w.workout_id).join(", ")}). Es wurde nichts gespeichert. Den Nutzer fragen: das gespeicherte Training ersetzen (replaces_workout_id mit expected_row_revision), zusätzlich speichern (confirm_duplicate: true) oder nichts tun.`,
            false,
            twins.map((w) => `workout_id=${w.workout_id}`),
          );
        // Begun in the card and told in the chat: the open training holds
        // sets already. A watch upload is always kept, and an open training
        // without a set stands in nobody's way.
        const running =
          internal || replaced
            ? []
            : data.workouts.filter(
                (w) =>
                  isRunningTwin(w, input.workout_date_local, session, name) &&
                  data.sets.some(
                    (s) =>
                      s.workout_id === w.workout_id && s.status === "active",
                  ),
              );
        if (running.length && !input.confirm_duplicate)
          throw new WriteError(
            "DUPLICATE_WORKOUT",
            `„${name}“ ist für ${input.workout_date_local} noch offen und hat schon Sätze (workout_id ${running.map((w) => w.workout_id).join(", ")}). Es wurde nichts gespeichert. Den Nutzer fragen: das offene Training weiterführen (fehlende Sätze mit log_workout_sets, dann complete_workout) oder ein zweites speichern (confirm_duplicate: true).`,
            false,
            running.map((w) => `workout_id=${w.workout_id}`),
          );
        const clientSessionId = recordingAfterReplacing(
          internal?.watch.client_session_id,
          replaced,
        );
        const workout = ArnoldWorkoutSchema.parse({
          ...technical,
          workout_id: this.id(),
          ...(clientSessionId ? { client_session_id: clientSessionId } : {}),
          workout_date_local: input.workout_date_local,
          timezone: input.timezone,
          started_at_utc: input.started_at_utc ?? null,
          ended_at_utc: input.ended_at_utc ?? null,
          plan_version_id: plan,
          session_id: session,
          session_name_snapshot: name,
          status: "completed",
          source,
          notes: input.notes ?? null,
          ...(input.session_rpe !== undefined
            ? { session_rpe: input.session_rpe }
            : {}),
        });
        if (replaced) this.voidWorkout(data, replaced, now, changes);
        changes.push({ table: "workouts", before: null, after: workout });
        slots.forEach((slot, index) => {
          const numbers = new Map<string, number>();
          // The reported effort belongs to the last set of each side; with a
          // heavy first set and lighter ones after it, to that first set.
          const totals = new Map<string, number>();
          for (const planned of slot.sets)
            totals.set(planned.side, (totals.get(planned.side) ?? 0) + 1);
          for (const planned of slot.sets) {
            const number = (numbers.get(planned.side) ?? 0) + 1;
            numbers.set(planned.side, number);
            const row = this.validateSet(
              {
                ...technical,
                set_id: this.id(),
                workout_id: workout.workout_id,
                exercise_id: slot.exercise_id,
                plan_item_id: slot.plan_item_id,
                exercise_name_snapshot: slot.exercise_name,
                exercise_order: index + 1,
                set_number: number,
                set_type: "working",
                reps: planned.reps,
                ...(planned.duration_s !== undefined
                  ? { duration_s: planned.duration_s }
                  : {}),
                reps_basis: slot.conventions.reps_basis,
                load_kg:
                  slot.conventions.load_basis === "bodyweight_only"
                    ? null
                    : planned.load_kg,
                load_basis: slot.conventions.load_basis,
                implement_count: slot.conventions.implement_count,
                execution_mode: slot.conventions.execution_mode,
                side: planned.side,
                rpe: null,
                rir:
                  slot.effort_rir !== undefined &&
                  number ===
                    (slot.set_scheme === "top_backoff"
                      ? 1
                      : totals.get(planned.side))
                    ? slot.effort_rir
                    : null,
                notes: null,
                source,
                status: "active",
              },
              workout.workout_date_local,
            );
            result.sets.push(row);
            changes.push({ table: "sets", before: null, after: row });
          }
        });
        if (twins.length)
          result.warnings.push(
            `Für diesen Tag sind jetzt ${twins.length + 1} Trainings „${name}“ gespeichert.`,
          );
        result.workout = workout;
        if (internal) watchRecording = recordingOf(internal, input);
        break;
      }
      case "rate_workout": {
        const input = WriteInputs.rate_workout.parse(raw);
        const before = this.workout(data, input.workout_id);
        if (input.expected_row_revision !== undefined)
          this.revision(before, input.expected_row_revision);
        if (before.status !== "completed")
          throw new WriteError(
            "INVALID_STATUS_TRANSITION",
            "Die Anstrengung gibt es nur für ein abgeschlossenes Training.",
          );
        if (!isStrengthWorkout(before) && !isCardioWorkout(before))
          throw new WriteError(
            "VALIDATION_ERROR",
            "Die Anstrengung der Einheit gibt es für Kraft- und Cardio-Training; einen Lauf bewertet rate_run.",
          );
        // The first value needs no reason; another one is a correction.
        if (
          before.session_rpe !== undefined &&
          before.session_rpe !== input.session_rpe
        )
          await this.actor(context, "correct_completed");
        result.workout = ArnoldWorkoutSchema.parse({
          ...before,
          session_rpe: input.session_rpe,
          updated_at_utc: now,
          row_revision: before.row_revision + 1,
        });
        changes.push({ table: "workouts", before, after: result.workout });
        break;
      }
      case "void_workout": {
        const input = WriteInputs.void_workout.parse(raw);
        const before = this.workout(data, input.workout_id);
        this.revision(before, input.expected_row_revision);
        if (before.status === "completed")
          await this.actor(context, "correct_completed");
        else if (before.status !== "in_progress")
          throw new WriteError(
            "INVALID_STATUS_TRANSITION",
            "Nur ein laufendes oder abgeschlossenes Training kann verworfen werden.",
          );
        const by = input.replaced_by_workout_id
          ? this.workout(data, input.replaced_by_workout_id)
          : undefined;
        if (
          by &&
          (by.workout_id === before.workout_id ||
            [by, before].some(
              (w) =>
                !isSavedTwin(
                  w,
                  before.workout_date_local,
                  before.session_name_snapshot,
                ),
            ))
        )
          throw new WriteError(
            "INVALID_STATUS_TRANSITION",
            "Ersetzen geht nur zwischen zwei abgeschlossenen Krafttrainings derselben Einheit am selben Tag. Es wurde nichts geändert.",
          );
        result.workout = this.voidWorkout(data, before, now, changes);
        // After the voided row: only one completed training may hold it.
        const recording =
          by && recordingAfterReplacing(by.client_session_id, before);
        if (by && recording && recording !== by.client_session_id)
          changes.push({
            table: "workouts",
            before: by,
            after: ArnoldWorkoutSchema.parse({
              ...by,
              client_session_id: recording,
              updated_at_utc: now,
              row_revision: by.row_revision + 1,
            }),
          });
        result.sets = changes
          .filter((c) => c.table === "sets")
          .map((c) => c.after as ArnoldSet);
        break;
      }
      case "create_exercise": {
        const { request_id: _request, ...input } =
          WriteInputs.create_exercise.parse(raw);
        const stated = ownExerciseFields(input);
        if (!stated.ok)
          throw new WriteError("VALIDATION_ERROR", stated.message);
        const { fields } = stated;
        const sameName = (e: ArnoldExercise) =>
          [e.name_de, e.name_en].some(
            (n) =>
              n &&
              [input.name_de, input.name_en].some(
                (v) => v && normalize(n) === normalize(v),
              ),
          );
        const matches = data.exercises.filter(
          (e) =>
            sameName(e) ||
            (normalize(e.family_key) === normalize(fields.family_key) &&
              normalize(e.variant_key) === normalize(fields.variant_key)),
        );
        // The same own exercise (exactly its German name), now with the muscles it lacked: completed,
        // never a second one. Nothing that was stated before changes.
        const known = matches.length === 1 ? matches[0]! : undefined;
        if (
          known &&
          normalize(known.name_de) === normalize(input.name_de) &&
          isUnclassified(known) &&
          fields.primary_muscles
        ) {
          result.exercise = ArnoldExerciseSchema.parse(
            classified(known, fields, input, now),
          );
          result.warnings.push(
            fields.family_key === "hold" && known.family_key !== "hold"
              ? "Die Übung gab es schon; die Muskeln sind jetzt ergänzt. Sie zählt weiter in Wiederholungen, weil sie so angelegt ist. Sekunden gehen an der Planposition (target_seconds)."
              : input.movement
                ? "Die Übung gab es schon; Muskeln und Bewegung sind jetzt ergänzt."
                : "Die Übung gab es schon; die Muskeln sind jetzt ergänzt.",
          );
          changes.push({
            table: "exercises",
            before: known,
            after: result.exercise,
          });
          break;
        }
        if (matches.length)
          throw new WriteError(
            "EXERCISE_MATCH_FOUND",
            "Mögliche bestehende Übungen zuerst klären.",
            false,
            matches.map((e) => e.exercise_id),
          );
        result.exercise = ArnoldExerciseSchema.parse({
          ...fields,
          ...technical,
          exercise_id: this.id(),
          status: "active",
        });
        changes.push({
          table: "exercises",
          before: null,
          after: result.exercise,
        });
        break;
      }
    }
    return { changes, result, ...(watchRecording ? { watchRecording } : {}) };
  }
  /** log_workout from the watch route: source sync, recording in the same write. */
  logWatchWorkout(input: unknown, watch: WatchUpload, context?: unknown) {
    return this.execute("log_workout", input, context, {
      source: "sync",
      watch,
    });
  }
  startWorkout(input: unknown, context?: unknown) {
    return this.execute("start_workout", input, context);
  }
  logWorkoutSets(input: unknown, context?: unknown) {
    return this.execute("log_workout_sets", input, context);
  }
  updateSet(input: unknown, context?: unknown) {
    return this.execute("update_set", input, context);
  }
  voidSet(input: unknown, context?: unknown) {
    return this.execute("void_set", input, context);
  }
  completeWorkout(input: unknown, context?: unknown) {
    return this.execute("complete_workout", input, context);
  }
  cancelWorkout(input: unknown, context?: unknown) {
    return this.execute("cancel_workout", input, context);
  }
  createExercise(input: unknown, context?: unknown) {
    return this.execute("create_exercise", input, context);
  }
  createTrainingGoal(input: unknown, context?: unknown) {
    return this.execute("create_training_goal", input, context);
  }
  updateTrainingGoal(input: unknown, context?: unknown) {
    return this.execute("update_training_goal", input, context);
  }
  archiveTrainingGoal(input: unknown, context?: unknown) {
    return this.execute("archive_training_goal", input, context);
  }
  logBodyWeight(input: unknown, context?: unknown) {
    return this.execute("log_body_weight", input, context);
  }
  voidBodyWeight(input: unknown, context?: unknown) {
    return this.execute("void_body_weight", input, context);
  }
}
