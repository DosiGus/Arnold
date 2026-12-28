/**
 * Adjustment for a while (UX-008): the service that writes adjustments.
 *
 * Three writes, each through `commitWrite` (revision, request_id, audit and
 * receipt in one transaction, serialised per user):
 *
 *   - create: a draft adjustment plus its temporary plan version, built from
 *     the active plan by the pure rules in adjustment-rules.ts;
 *   - confirm: makes it apply on its days; refused when it overlaps another
 *     confirmed adjustment;
 *   - cancel: a draft or a confirmed one, also while it runs; the normal plan
 *     applies again at once.
 *
 * The active plan is never written. The temporary version is frozen from the
 * moment it is created; changing an adjustment means cancelling it and
 * creating a new one. A new active plan does the same for a confirmed one
 * (adjustment-carry.ts, written with the activation).
 */
import {
  PLAN_ADJUSTMENT_MAX_DAYS,
  TARGET_RIR_MAX,
  ArnoldPlanAdjustmentSchema,
  ArnoldPlanItemSchema,
  ArnoldPlanVersionSchema,
  type ArnoldDataset,
  type ArnoldExercise,
  type ArnoldPlanAdjustment,
  type ArnoldPlanItem,
  type ArnoldPlanVersion,
} from "../../shared/arnold-schema-v1.js";
import {
  GetPlanAdjustmentsInputSchema,
  PlanAdjustmentErrorCodeSchema,
  PlanAdjustmentInputs,
  PlanAdjustmentListSchema,
  PlanAdjustmentWriteResponseSchema,
  type PlanAdjustmentErrorCode,
  type PlanAdjustmentList,
  type PlanAdjustmentResult,
  type PlanAdjustmentView,
  type PlanAdjustmentWriteOperation,
  type PlanAdjustmentWriteResponse,
} from "../../shared/plan-adjustment-contract.js";
import { recoveryFor } from "../../shared/write-recovery.js";
import { formatShortDay } from "../../shared/arnold-format.js";
import { prepareAnalyticsInput } from "../../analytics/eligibility.js";
import { nextSession } from "../../analytics/home.js";
import { addDays, daysBetween, weekStart } from "../../analytics/period.js";
import { drawbackOf } from "../../analytics/plan-rules/overrides.js";
import { sparingToday } from "../../analytics/planner/protect-temp.js";
import type { BodyArea, Level } from "../../analytics/planner/types.js";
import {
  WriteError,
  fingerprint,
  type Actor,
  type ArnoldStore,
  type AuditEvent,
  type EntityChange,
} from "../workout/infrastructure.js";
import { localDayOf } from "../reference-day.js";
import { commitWrite, STORAGE_RETRY_MESSAGE } from "./commit.js";
import { diffVersions } from "./comparison.js";
import { activePlan, projectVersion } from "./domain.js";
import { PlanError } from "./errors.js";
import {
  adjustedSessionsV2,
  adjustmentPeriod,
  adjustmentBudget,
  appliesAt,
  hasWeekdays,
  overlapping,
  runningAdjustment,
  sessionMinutesV2,
  sessionsInPeriod,
  sessionsOfVersion,
  trainedInWeek,
  type AdjustedSession,
  type AdjustmentContentError,
  type ShortenedSession,
  LIGHTER_EXTRA_RIR,
} from "./adjustment-rules.js";
import { catalogForPlanner } from "./planner-profile.js";
import { PLANNER_FAILED_MESSAGE } from "./errors.js";
import { DEFAULT_TARGET_RIR } from "../../analytics/progression.js";
import { POSITION_FIELDS } from "../../shared/plan-item-fields.js";
import {
  highLoadSentences,
  sparedAreaLoads,
  trainedItemIds,
  unknownLoadSentence,
} from "./spared-areas.js";
import type { TrainingPlanService } from "./service.js";

class AdjustmentError extends Error {
  constructor(
    readonly code: PlanAdjustmentErrorCode,
    message: string,
    readonly retryable = false,
    readonly details: string[] = [],
  ) {
    super(message);
  }
}
const fail = (code: PlanAdjustmentErrorCode, message: string) =>
  new AdjustmentError(code, message);

function toAdjustmentError(error: unknown): AdjustmentError {
  if (error instanceof AdjustmentError) return error;
  if (error instanceof PlanError || error instanceof WriteError) {
    const mapped = PlanAdjustmentErrorCodeSchema.safeParse(error.code);
    return new AdjustmentError(
      mapped.success ? mapped.data : "VALIDATION_ERROR",
      error.message,
      error.retryable,
      error.details,
    );
  }
  if (error && typeof error === "object" && "issues" in error)
    return new AdjustmentError(
      "VALIDATION_ERROR",
      "Eingaben sind nicht eindeutig oder ungültig.",
      false,
      (error as { issues: { path: PropertyKey[]; message: string }[] }).issues
        .slice(0, 5)
        .map((i) => `${i.path.map(String).join(".")}: ${i.message}`),
    );
  return new AdjustmentError(
    "STORAGE_UNAVAILABLE",
    STORAGE_RETRY_MESSAGE,
    true,
  );
}

/** "Mo. 24.11." — short, readable aloud (src/shared/arnold-format.ts). */
export const dayLabel = formatShortDay;

const ALL = {
  from: null,
  to: null,
  exercise_ids: null,
  plan_version_ids: null,
  session_ids: null,
  workout_ids: null,
  set_types: null,
  workout_statuses: null,
} as const;

/**
 * The adjustment that took this one's place when the plan changed
 * (adjustment-carry.ts): same days, made at the same moment.
 */
function successorOf(
  dataset: ArnoldDataset,
  adjustment: ArnoldPlanAdjustment,
): ArnoldPlanAdjustment | undefined {
  if (adjustment.status !== "cancelled") return undefined;
  return (dataset.planAdjustments ?? []).find(
    (a) =>
      a.status === "confirmed" &&
      a.created_at_utc === adjustment.created_at_utc &&
      a.kind === adjustment.kind &&
      a.start_date_local === adjustment.start_date_local &&
      a.end_date_local === adjustment.end_date_local,
  );
}

/** The display of one adjustment: sessions, old → new, the way back. */
export function adjustmentView(
  dataset: ArnoldDataset,
  adjustment: ArnoldPlanAdjustment,
  now: Date,
  capped = false,
  shortened: readonly ShortenedSession[] = [],
  spared: readonly BodyArea[] | null = null,
): PlanAdjustmentView {
  const exercises = new Map(dataset.exercises.map((e) => [e.exercise_id, e]));
  const catalog = new Map(
    catalogForPlanner(dataset).map((e) => [e.exercise_id, e]),
  );
  const temp = dataset.plans.find(
    (p) => p.plan_version_id === adjustment.plan_version_id,
  )!;
  const base = dataset.plans.find(
    (p) => p.plan_version_id === adjustment.base_plan_version_id,
  )!;
  const sessions = sessionsOfVersion(dataset.planItems, temp.plan_version_id);
  const tempProjection = projectVersion(dataset, temp);
  const baseProjection = projectVersion(dataset, base);
  // Runs and mobility stay as they are (UX-008 c). Only the sessions of the
  // adjusted days are compared: the others are not touched by it. The month's
  // full-body sessions stand in for the whole plan.
  const touched = new Set(sessions.map((s) => s.session_id));
  if (adjustment.kind === "week" || adjustment.kind === "range") {
    const planned = sessionsOfVersion(dataset.planItems, base.plan_version_id);
    // What was trained before the adjustment was made is not part of it.
    const done = trainedInWeek(
      dataset.workouts,
      planned,
      base.days_per_week,
      localDayOf(new Date(adjustment.created_at_utc), adjustment.timezone),
      adjustment.created_at_utc,
    );
    const period = {
      start: adjustment.start_date_local,
      end: adjustment.end_date_local,
      done,
    };
    // Without weekdays the days cannot be told again later; a session that
    // was left out for fewer days is then still named.
    if (hasWeekdays(planned))
      for (const s of sessionsInPeriod(planned, period))
        touched.add(s.session_id);
    else if (adjustment.sessions_per_week !== null)
      for (const s of planned)
        if (
          weekStart(period.end) !== done.week ||
          !done.session_ids.has(s.session_id)
        )
          touched.add(s.session_id);
  }
  // Session settings are not carried into a temporary version (register).
  const withoutSettings = (list: typeof baseProjection.sessions) =>
    list.map((s) => ({
      ...s,
      preferred_weekday: null,
      cardio_finisher_min: null,
    }));
  const from = {
    ...baseProjection,
    run_sessions: undefined,
    mobility_sessions: undefined,
    cardio_sessions: undefined,
    sessions: withoutSettings(
      adjustment.kind === "month"
        ? baseProjection.sessions
        : baseProjection.sessions.filter((s) => touched.has(s.session_id)),
    ),
  };
  const to = {
    ...tempProjection,
    run_sessions: undefined,
    mobility_sessions: undefined,
    cardio_sessions: undefined,
    sessions: withoutSettings(tempProjection.sessions),
  };
  const items = sessions.flatMap((s) => s.items);
  const loads = sparedAreaLoads(
    items.map((i) => i.exercise_id),
    dataset.exercises,
    spared ?? [],
  );
  // Of the own exercises only a newly chosen one is worth the sentence.
  const unknown = loads.unknown.filter((e) =>
    items.some(
      (i) =>
        i.exercise_id === e.exercise_id && i.source.notes === REPLACED_NOTE,
    ),
  );
  const sparedHints = [
    ...highLoadSentences(loads.high),
    ...(unknown.length
      ? [
          unknownLoadSentence(
            unknown.map((e) => e.name_de),
            spared ?? [],
          ),
        ]
      : []),
  ];
  return {
    adjustment,
    base_plan_name: base.name,
    sessions: sessions.map((session) => ({
      session_id: session.session_id,
      session_name: session.session_name,
      minutes: sessionMinutesV2(
        session.items,
        catalog,
        adjustmentBudget(adjustment),
      ),
      exercises: session.items.map((item) => ({
        exercise_id: item.exercise_id,
        exercise_name:
          exercises.get(item.exercise_id)?.name_de ?? "Unbekannte Übung",
        target_sets: item.target_sets,
        rep_min: item.source.rep_min,
        rep_max: item.source.rep_max,
        rest_seconds: item.rest_seconds,
        replaced: item.source.notes === REPLACED_NOTE,
      })),
    })),
    changes: diffVersions(from, to).filter(
      (c) =>
        c.kind !== "plan_renamed" &&
        c.kind !== "exercise_reordered" &&
        c.kind !== "session_reordered",
    ),
    normal_from: addDays(adjustment.end_date_local, 1),
    runs_unchanged: (dataset.planRunSessions ?? []).some(
      (s) =>
        s.plan_version_id === base.plan_version_id && s.status === "active",
    ),
    capped,
    running: appliesAt(adjustment, now),
    ...(shortened.length
      ? {
          shortened: shortened.map(({ session_id, result }) => ({
            session_id,
            dropped: [...result.dropped],
            steps: result.steps.map((s) => s.step),
            fits: result.fits,
            ...(result.offer ? { offer: result.offer } : {}),
          })),
        }
      : {}),
    ...(sparedHints.length ? { spared_hints: sparedHints } : {}),
  };
}

/**
 * The swaps of an adjustment that need the user's own words, as in the plan
 * itself: a newly chosen exercise with a reviewed high load on a spared area,
 * over a plan with a week scaffold.
 */
function sparedBlock(
  dataset: ArnoldDataset,
  adjustment: ArnoldPlanAdjustment,
  spared: readonly BodyArea[] | null,
): string[] {
  const base = dataset.plans.find(
    (p) => p.plan_version_id === adjustment.base_plan_version_id,
  );
  if (base?.week_scaffold?.kind !== "planned") return [];
  // The user's own words, given when the adjustment was made.
  const temp = dataset.plans.find(
    (p) => p.plan_version_id === adjustment.plan_version_id,
  );
  if (temp?.overrides?.some((o) => o.code === "protect_area_high_load"))
    return [];
  const trained = new Set(
    trainedItemIds(
      dataset,
      { plan_version_id: adjustment.plan_version_id },
      dataset.planItems,
    ),
  );
  const chosen = dataset.planItems.filter(
    (i) =>
      i.plan_version_id === adjustment.plan_version_id &&
      i.notes === REPLACED_NOTE &&
      !trained.has(i.plan_item_id),
  );
  return highLoadSentences(
    sparedAreaLoads(
      chosen.map((i) => i.exercise_id),
      dataset.exercises,
      spared ?? [],
    ).high.filter((l) => l.reviewed),
  );
}

/** Marks a swapped exercise in the temporary version (it has no own column). */
export const REPLACED_NOTE = "Getauscht für diesen Zeitraum";

export class PlanAdjustmentService {
  constructor(
    private readonly plans: TrainingPlanService,
    private readonly options: {
      trackerId: string;
      store: ArnoldStore;
      clock?: () => Date;
      id?: () => string;
    },
  ) {}

  private clock() {
    return this.options.clock?.() ?? new Date();
  }

  private newId() {
    return this.options.id?.() ?? crypto.randomUUID();
  }

  /* ------------------------------------------------------------------ reads */

  async list(
    raw: unknown = {},
    canWrite = true,
    context?: unknown,
  ): Promise<PlanAdjustmentList> {
    const input = GetPlanAdjustmentsInputSchema.parse(raw ?? {});
    const dataset = await this.options.store.read();
    const spared = await this.plans.sparedToday(context);
    const now = this.clock();
    const asked = (dataset.planAdjustments ?? []).find(
      (a) => a.plan_adjustment_id === input.plan_adjustment_id,
    );
    const wanted = asked && (successorOf(dataset, asked) ?? asked);
    const open = (dataset.planAdjustments ?? []).filter((a) =>
      input.plan_adjustment_id
        ? a === wanted
        : a.status !== "cancelled" &&
          localDayOf(now, a.timezone) <= a.end_date_local,
    );
    if (input.plan_adjustment_id && !open.length)
      throw fail("ADJUSTMENT_NOT_FOUND", "Diese Anpassung gibt es nicht.");
    const running = runningAdjustment(dataset, now);
    return PlanAdjustmentListSchema.parse({
      running: running
        ? adjustmentView(dataset, running, now, false, [], spared)
        : null,
      adjustments: open
        .sort(
          (a, b) =>
            (a.start_date_local < b.start_date_local ? -1 : 1) ||
            (a.created_at_utc < b.created_at_utc ? 1 : -1),
        )
        .map((a) => adjustmentView(dataset, a, now, false, [], spared)),
      can_write: canWrite,
      max_days: PLAN_ADJUSTMENT_MAX_DAYS,
    });
  }

  /* ----------------------------------------------------------------- writes */

  async execute(
    operation: PlanAdjustmentWriteOperation,
    raw: unknown,
    context?: unknown,
  ): Promise<PlanAdjustmentWriteResponse> {
    const requestId =
      raw &&
      typeof raw === "object" &&
      "request_id" in raw &&
      typeof raw.request_id === "string"
        ? raw.request_id
        : "";
    try {
      const actor = await this.plans.actor(context);
      const input = PlanAdjustmentInputs[operation].parse(raw);
      const { spared, level } = await this.plans.adjustmentAnswers(context);
      const outcome = await commitWrite<PlanAdjustmentResult>({
        trackerId: this.options.trackerId,
        store: this.options.store,
        requestId: input.request_id,
        fingerprint: fingerprint({ operation, input }),
        actorSubject: actor.subject,
        clock: () => this.clock(),
        build: (dataset, now) =>
          operation === "create_plan_adjustment"
            ? this.buildCreate(
                PlanAdjustmentInputs.create_plan_adjustment.parse(input),
                dataset,
                actor,
                now,
                spared,
                level,
              )
            : this.buildStatus(
                operation,
                PlanAdjustmentInputs.confirm_plan_adjustment.parse(input),
                dataset,
                actor,
                now,
                spared,
              ),
      });
      return PlanAdjustmentWriteResponseSchema.parse({
        ok: true,
        operation,
        request_id: input.request_id,
        replayed: outcome.replayed,
        result: outcome.result,
        error: null,
      });
    } catch (error) {
      const failure = toAdjustmentError(error);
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

  private event(
    event_type: AuditEvent["event_type"],
    entity_id: string,
    operation_id: string,
    actor: Actor,
    at: string,
    previous: number | null,
    next: number,
    fields: Record<string, { before: unknown; after: unknown }>,
  ): AuditEvent {
    return {
      operation_id,
      event_type,
      entity_id,
      at,
      actor: actor.subject,
      previous_revision: previous,
      new_revision: next,
      result: "verified",
      changed_fields: Object.keys(fields),
      correction_reason: null,
      changes: fields,
    };
  }

  private buildCreate(
    input: ReturnType<
      (typeof PlanAdjustmentInputs)["create_plan_adjustment"]["parse"]
    >,
    dataset: ArnoldDataset,
    actor: Actor,
    nowIso: string,
    spared: readonly BodyArea[] | null,
    level: Level | null,
  ) {
    const now = new Date(nowIso);
    const today = localDayOf(now, input.timezone);
    const base = activePlan(dataset);
    if (!base)
      throw fail(
        "PLAN_NOT_FOUND",
        "Es gibt noch keinen aktiven Plan, den Arnold anpassen könnte.",
      );

    // Days, in the user's zone.
    let start: string, end: string;
    let capped = false;
    if (input.kind === "range") {
      start = input.start_date_local!;
      end = input.end_date_local!;
      if (start < today)
        throw fail(
          "VALIDATION_ERROR",
          "Der Zeitraum beginnt in der Vergangenheit. Eine Anpassung beginnt frühestens heute.",
        );
      if (end < start)
        throw fail("VALIDATION_ERROR", "Das Ende liegt vor dem Anfang.");
      if (daysBetween(start, end) + 1 > PLAN_ADJUSTMENT_MAX_DAYS)
        throw fail(
          "VALIDATION_ERROR",
          `Eine Anpassung auf Zeit dauert höchstens ${PLAN_ADJUSTMENT_MAX_DAYS} Tage.`,
        );
    } else ({ start, end, capped } = adjustmentPeriod(input.kind, today));

    // A day already trained on has nothing left to adjust: "today" says so,
    // and a period from today on starts tomorrow. The month replaces the plan
    // by its own sessions and keeps its days.
    const trainedToday =
      input.kind !== "month" &&
      start === today &&
      dataset.workouts.some(
        (w) =>
          (w.activity_type ?? "strength") === "strength" &&
          w.status === "completed" &&
          w.workout_date_local === today,
      );
    if (trainedToday) {
      if (end === today)
        throw fail(
          "ALREADY_TRAINED_TODAY",
          "Heute wurde schon trainiert. Es gibt heute nichts mehr zu kürzen.",
        );
      start = addDays(today, 1);
    }

    const taken = overlapping(dataset, start, end);
    if (taken) throw overlapError(taken);

    const exercises = new Map(dataset.exercises.map((e) => [e.exercise_id, e]));
    for (const id of [
      ...(input.replacements ?? []).map((r) => r.to_exercise_id),
    ])
      if (exercises.get(id)?.status !== "active")
        throw fail(
          "EXERCISE_NOT_FOUND",
          `Die Übung „${id}“ gibt es im Katalog nicht.`,
        );

    const next = nextSession(
      prepareAnalyticsInput(dataset, ALL),
      today,
      input.timezone,
    );
    if (
      input.session_id !== undefined &&
      input.kind !== "today" &&
      !(input.kind === "range" && start === end)
    )
      throw fail(
        "VALIDATION_ERROR",
        "session_id gilt nur für einen einzelnen Tag: diese Einheit statt der vorgesehenen anpassen.",
      );
    const baseSessions = sessionsOfVersion(
      dataset.planItems,
      base.plan_version_id,
    );
    const done = trainedInWeek(
      dataset.workouts,
      baseSessions,
      base.days_per_week,
      today,
      nowIso,
    );
    const request = {
      kind: input.kind,
      period: { start, end, done },
      minutes_per_session: input.minutes_per_session ?? null,
      sessions_per_week: input.sessions_per_week ?? null,
      replacements: input.replacements ?? [],
      remove_exercise_ids: input.remove_exercise_ids ?? [],
      lighter: input.lighter === true,
      unloaded_reps: level !== null && level !== "beginner",
    };
    const dueId =
      next && next.plan_version_id === base.plan_version_id
        ? next.session_id
        : null;
    // A unit already begun today is not cut into a second one next to it.
    const wanted = baseSessions.find(
      (s) => s.session_id === (input.session_id ?? dueId),
    );
    const begun =
      start === today &&
      end === today &&
      wanted !== undefined &&
      dataset.workouts.some(
        (w) =>
          (w.activity_type ?? "strength") === "strength" &&
          w.status === "in_progress" &&
          w.workout_date_local === today &&
          (w.session_id === null
            ? w.session_name_snapshot === wanted.session_name
            : w.session_id === wanted.session_id) &&
          dataset.sets.some(
            (s) => s.workout_id === w.workout_id && s.status === "active",
          ),
      );
    if (begun)
      throw fail(
        "VALIDATION_ERROR",
        `„${wanted.session_name}“ läuft heute schon und hat eingetragene Sätze. Mach dort weiter und beende das Training, wenn deine Zeit um ist. Es wurde nichts geändert.`,
      );
    let sessions: AdjustedSession[] | AdjustmentContentError;
    let shortened: ShortenedSession[] = [];
    let outcome: ReturnType<typeof adjustedSessionsV2>;
    try {
      // `shorten` (W6-01) is the only shortening; a failure is refused.
      outcome = adjustedSessionsV2(
        baseSessions,
        exercises,
        request,
        dueId,
        {
          goal: base.goal_key ?? null,
          scaffold:
            base.week_scaffold?.kind === "planned"
              ? {
                  ...base.week_scaffold,
                  profile: sparingToday(base.week_scaffold.profile, spared),
                }
              : null,
          catalog: new Map(
            catalogForPlanner(dataset).map((e) => [e.exercise_id, e]),
          ),
        },
        input.session_id ?? null,
      );
    } catch {
      throw fail("VALIDATION_ERROR", PLANNER_FAILED_MESSAGE);
    }
    if (outcome === "TOO_SHORT_FOR_STRENGTH")
      throw fail(
        "TOO_SHORT_FOR_STRENGTH",
        "Unter 15 Minuten gibt es keine Krafteinheit. Arnold kann stattdessen Mobility oder einen lockeren Lauf anbieten oder die Einheit verschieben. Es wurde nichts angelegt.",
      );
    if (outcome === "NOT_SHORTENABLE")
      throw fail(
        "VALIDATION_ERROR",
        `Arnold kann diese Einheit nicht sicher auf ${input.minutes_per_session ?? 30} Minuten kürzen, weil Sätze oder Übungsangaben fehlen. Es wurde nichts angelegt. Die Angaben im Plan ergänzen oder eine längere Zeit wählen.`,
      );
    if (outcome === "SESSION_NOT_FOUND")
      throw fail(
        "VALIDATION_ERROR",
        "Diese Einheit gibt es im aktiven Plan nicht (session_id).",
      );
    if (typeof outcome === "string") sessions = outcome;
    else ({ sessions, shortened } = outcome);
    if (sessions === "NO_SESSION_TODAY")
      throw fail(
        "NO_SESSION_TODAY",
        "Heute ist keine Krafteinheit geplant. Es gibt nichts zu kürzen.",
      );
    if (sessions === "NO_SESSION_IN_PERIOD")
      throw fail(
        start === today && end === today
          ? "NO_SESSION_TODAY"
          : "VALIDATION_ERROR",
        `${start === end ? `Am ${dayLabel(start)}` : `Vom ${dayLabel(start)} bis ${dayLabel(end)}`} steht keine Krafteinheit in deinem Plan. ${done.session_ids.size ? "Was diese Woche schon trainiert ist, zählt nicht mehr. " : ""}Es wurde nichts angelegt. Willst du trotzdem trainieren, sag, welche Einheit du an einem einzelnen Tag machst.`,
      );
    if (sessions === "NO_SESSION_LEFT")
      throw fail(
        "VALIDATION_ERROR",
        "Ohne diese Übungen bleibt keine Einheit übrig. Weniger Übungen weglassen oder andere tauschen.",
      );
    if (sessions === "NOTHING_TO_ADJUST")
      throw fail(
        "VALIDATION_ERROR",
        "Für den Zeitraum ist nichts angegeben, was sich ändern soll: Minuten pro Einheit, Trainingstage pro Woche oder Übungen zum Tauschen.",
      );

    const { version: made, items } = temporaryPlan({
      base,
      sessions,
      kind: input.kind,
      sessions_per_week: input.sessions_per_week ?? null,
      lighter: input.lighter === true,
      exercises,
      now: nowIso,
      id: () => this.newId(),
    });
    let version = made;
    const adjustment = ArnoldPlanAdjustmentSchema.parse({
      plan_adjustment_id: this.newId(),
      plan_version_id: version.plan_version_id,
      base_plan_version_id: base.plan_version_id,
      kind: input.kind,
      start_date_local: start,
      end_date_local: end,
      timezone: input.timezone,
      minutes_per_session: input.minutes_per_session ?? null,
      sessions_per_week: input.sessions_per_week ?? null,
      reason: input.reason ?? null,
      ...(input.lighter === true ? { lighter: true } : {}),
      status: "draft",
      confirmed_at_utc: null,
      cancelled_at_utc: null,
      created_at_utc: nowIso,
      updated_at_utc: nowIso,
      row_revision: 1,
    });
    const withVersion = () =>
      ({
        ...dataset,
        plans: [...dataset.plans, version],
        planItems: [...dataset.planItems, ...items],
        planAdjustments: [...(dataset.planAdjustments ?? []), adjustment],
      }) as ArnoldDataset;
    // The user's words are kept only where a swap needs them, as in a plan.
    if (
      input.spared_area_wording !== undefined &&
      sparedBlock(withVersion(), adjustment, spared).length
    )
      version = ArnoldPlanVersionSchema.parse({
        ...version,
        overrides: [
          {
            code: "protect_area_high_load",
            scope: {},
            user_wording: input.spared_area_wording,
            drawback_de: drawbackOf("protect_area_high_load", {}),
            created_at: nowIso,
            plan_version: version.plan_version_id,
          },
        ],
      });
    const next_dataset = withVersion();
    const changes: EntityChange[] = [
      { table: "plans", before: null, after: version },
      ...items.map((after): EntityChange => ({
        table: "planItems",
        before: null,
        after,
      })),
      { table: "planAdjustments", before: null, after: adjustment },
    ];
    return {
      changes,
      result: {
        plan_adjustment: adjustmentView(
          next_dataset,
          adjustment,
          now,
          capped,
          shortened,
          spared,
        ),
      },
      audit: [
        this.event(
          "PLAN_ADJUSTMENT_CREATED",
          adjustment.plan_adjustment_id,
          input.request_id,
          actor,
          nowIso,
          null,
          1,
          {
            kind: { before: null, after: adjustment.kind },
            start_date_local: { before: null, after: start },
            end_date_local: { before: null, after: end },
            status: { before: null, after: "draft" },
          },
        ),
      ],
    };
  }

  private buildStatus(
    operation: Exclude<PlanAdjustmentWriteOperation, "create_plan_adjustment">,
    input: {
      request_id: string;
      plan_adjustment_id: string;
      expected_row_revision: number;
    },
    dataset: ArnoldDataset,
    actor: Actor,
    nowIso: string,
    spared: readonly BodyArea[] | null,
  ) {
    const now = new Date(nowIso);
    const before = (dataset.planAdjustments ?? []).find(
      (a) => a.plan_adjustment_id === input.plan_adjustment_id,
    );
    if (!before)
      throw fail("ADJUSTMENT_NOT_FOUND", "Diese Anpassung gibt es nicht.");
    // Confirmed in the card a moment ago, and the chat confirms the revision it
    // still knows: exactly that one applies, nothing was changed since.
    if (
      operation === "confirm_plan_adjustment" &&
      before.status === "confirmed" &&
      before.row_revision === input.expected_row_revision + 1 &&
      localDayOf(now, before.timezone) <= before.end_date_local
    )
      throw fail(
        "INVALID_STATUS_TRANSITION",
        "Diese Anpassung gilt schon. Es ist nichts mehr zu tun.",
      );
    if (
      before.row_revision !== input.expected_row_revision ||
      successorOf(dataset, before)
    )
      throw fail(
        "REVISION_CONFLICT",
        "Die Anpassung wurde inzwischen geändert. Neu laden und noch einmal versuchen.",
      );
    const confirm = operation === "confirm_plan_adjustment";
    if (confirm) {
      if (before.status !== "draft")
        throw fail(
          "INVALID_STATUS_TRANSITION",
          before.status === "confirmed"
            ? "Diese Anpassung gilt schon."
            : "Diese Anpassung ist abgesagt. Für einen neuen Zeitraum eine neue anlegen.",
        );
      if (localDayOf(now, before.timezone) > before.end_date_local)
        throw fail(
          "VALIDATION_ERROR",
          "Der Zeitraum dieser Anpassung ist schon vorbei.",
        );
      if (activePlan(dataset)?.plan_version_id !== before.base_plan_version_id)
        throw fail(
          "VALIDATION_ERROR",
          "Dein Plan hat sich seit diesem Vorschlag geändert. Leg die Anpassung neu an, dann passt sie zum neuen Plan. Es wurde nichts geändert.",
        );
      const taken = overlapping(
        dataset,
        before.start_date_local,
        before.end_date_local,
        before.plan_adjustment_id,
      );
      if (taken) throw overlapError(taken);
      const block = sparedBlock(dataset, before, spared);
      if (block.length)
        throw fail(
          "VALIDATION_ERROR",
          `${block.join(" ")} Du willst das schonen. Nimm eine schonendere Übung, oder sag im Chat ausdrücklich, dass du es trotzdem so willst. Es wurde nichts geändert.`,
        );
    } else if (before.status === "cancelled")
      throw fail(
        "INVALID_STATUS_TRANSITION",
        "Diese Anpassung ist schon abgesagt.",
      );

    const after = ArnoldPlanAdjustmentSchema.parse({
      ...before,
      status: confirm ? "confirmed" : "cancelled",
      confirmed_at_utc: confirm ? nowIso : before.confirmed_at_utc,
      cancelled_at_utc: confirm ? null : nowIso,
      updated_at_utc: nowIso,
      row_revision: before.row_revision + 1,
    });
    const next_dataset = {
      ...dataset,
      planAdjustments: (dataset.planAdjustments ?? []).map((a) =>
        a.plan_adjustment_id === after.plan_adjustment_id ? after : a,
      ),
    } as ArnoldDataset;
    return {
      changes: [
        { table: "planAdjustments", before, after } satisfies EntityChange,
      ],
      result: {
        plan_adjustment: adjustmentView(
          next_dataset,
          after,
          now,
          false,
          [],
          spared,
        ),
      },
      audit: [
        this.event(
          confirm ? "PLAN_ADJUSTMENT_CONFIRMED" : "PLAN_ADJUSTMENT_CANCELLED",
          after.plan_adjustment_id,
          input.request_id,
          actor,
          nowIso,
          before.row_revision,
          after.row_revision,
          { status: { before: before.status, after: after.status } },
        ),
      ],
    };
  }
}

function overlapError(taken: ArnoldPlanAdjustment) {
  return fail(
    "ADJUSTMENT_OVERLAP",
    `Vom ${dayLabel(taken.start_date_local)} bis ${dayLabel(taken.end_date_local)} gilt schon eine Anpassung. Sag sie zuerst ab oder wähle einen anderen Zeitraum.`,
  );
}

/**
 * The register-driven fields of one adjusted position: copied from the base
 * position, unknown or the catalog default for a swapped exercise, or taken
 * from the adjusted position (shortened sets and rest). Session settings are
 * not carried into the temporary version.
 */
function adjustedFields(
  item: AdjustedSession["items"][number],
  exercise: ArnoldExercise | undefined,
): Record<string, unknown> {
  const source = item.source as unknown as Record<string, unknown>;
  const adjusted = item as unknown as Record<string, unknown>;
  const out: Record<string, unknown> = {};
  for (const spec of POSITION_FIELDS) {
    if (spec.on_adjustment === "skip") continue;
    const kept = source[spec.field];
    let value: unknown;
    switch (spec.on_adjustment) {
      case "adjusted":
        value = adjusted[spec.field];
        break;
      case "null_if_replaced":
        value = item.replaced ? null : kept;
        break;
      case "catalog_default_if_replaced":
        value = item.replaced
          ? ((spec.catalog_default && exercise?.[spec.catalog_default]) ?? null)
          : kept;
        break;
      default:
        value = kept;
    }
    // Fields a row leaves out when empty are copied only when the base had them.
    if (spec.absent_when_null && value == null) continue;
    out[spec.field] = value;
  }
  // Route v2: `shorten` may have dissolved a superset (null) or kept it.
  if (item.superset_group !== undefined) {
    if (item.superset_group === null) delete out.superset_group;
    else out.superset_group = item.superset_group;
  }
  return out;
}

/**
 * The temporary version of an adjustment and its positions: own family, the
 * base's name, never activated.
 */
export function temporaryPlan(input: {
  base: ArnoldPlanVersion;
  sessions: readonly AdjustedSession[];
  kind: ArnoldPlanAdjustment["kind"];
  sessions_per_week: number | null;
  lighter: boolean;
  exercises: ReadonlyMap<string, ArnoldExercise>;
  now: string;
  id: () => string;
}): { version: ArnoldPlanVersion; items: ArnoldPlanItem[] } {
  const { base, sessions, kind } = input;
  const planVersionId = input.id();
  const version = ArnoldPlanVersionSchema.parse({
    plan_version_id: planVersionId,
    plan_family_id: input.id(),
    version_no: 1,
    name: base.name,
    split_key: base.split_key,
    status: "temporary",
    goal_key: base.goal_key,
    days_per_week:
      kind !== "today" && (input.sessions_per_week !== null || kind === "month")
        ? sessions.length
        : base.days_per_week,
    activated_at_utc: null,
    retired_at_utc: null,
    created_at_utc: input.now,
    updated_at_utc: input.now,
    row_revision: 1,
  });
  const items = sessions.flatMap((session, k) =>
    itemRows(
      session,
      k,
      planVersionId,
      kind,
      input.exercises,
      input.id,
      input.lighter,
    ),
  );
  return { version, items };
}

/** The plan rows of one adjusted session in the temporary version. */
export function itemRows(
  session: AdjustedSession,
  index: number,
  planVersionId: string,
  kind: ArnoldPlanAdjustment["kind"],
  exercises: ReadonlyMap<string, ArnoldExercise>,
  id: () => string,
  lighter = false,
): ArnoldPlanItem[] {
  return session.items.map((item, i) => {
    const exercise = exercises.get(item.exercise_id);
    return ArnoldPlanItemSchema.parse({
      plan_item_id: id(),
      plan_version_id: planVersionId,
      session_id: session.session_id,
      // In the order they come up, starting with the next one due.
      session_order: index + 1,
      session_name: session.session_name,
      exercise_id: item.exercise_id,
      exercise_order: kind === "month" ? i + 1 : item.source.exercise_order,
      ...adjustedFields(item, exercise),
      // A swapped exercise says so in its note.
      ...(item.replaced ? { notes: REPLACED_NOTE } : {}),
      status: "active",
      row_revision: 1,
      // A lighter week leaves more in reserve than the plan (or its standard).
      ...(lighter
        ? {
            target_rir: Math.min(
              TARGET_RIR_MAX,
              (item.source.target_rir ?? DEFAULT_TARGET_RIR) +
                LIGHTER_EXTRA_RIR,
            ),
          }
        : {}),
    });
  });
}
