/**
 * Plan versioning: how a draft is built, derived and edited.
 *
 * Edits are applied to an in-memory *model* of one draft and only turned into
 * row changes at the end. That is not a convenience — it is what makes a batch
 * of edits correct. `changedDataset` requires that an updated row carry exactly
 * `row_revision + 1`, so two edits touching the same position in one request
 * must produce one row change, not two. Diffing the finished model against the
 * rows we read guarantees that, and it also means a no-op edit writes nothing.
 *
 * Two ordering invariants are maintained by construction rather than checked
 * afterwards: session positions are the model's `sessionOrder` array indexed
 * from 1, and exercise positions are each session's `sessionItems` array
 * indexed from 1. Duplicate or gapped order values are therefore not
 * reachable through this module.
 *
 * Identity rules:
 *   - a new version always re-issues every `plan_item_id`;
 *   - a session continued inside the same family keeps its `session_id`;
 *   - a new, duplicated or re-parented session gets a new `session_id`;
 *   - a new plan family re-issues its session ids too;
 *   - nothing is ever physically deleted: removal is `status: "removed"`.
 */
import { isUnclassified } from "../workout/own-exercise.js";
import type { PlanExplanation } from "../../shared/plan-explanation.js";
import { buildMobilityRoutine } from "../../analytics/mobility/timing.js";
import {
  drawbackOf,
  scopeKey,
  validateOverride,
} from "../../analytics/plan-rules/overrides.js";
import type { Override } from "../../analytics/planner/types.js";
import { JUMP_REPS } from "../../analytics/planner/constants.js";
import { traitsOf } from "../../analytics/planner/exercise-traits.js";
import { catalogForPlanner } from "./planner-profile.js";
import {
  ArnoldPlanCardioSessionSchema,
  ArnoldPlanItemSchema,
  ArnoldPlanMobilitySessionSchema,
  ArnoldPlanRunSessionSchema,
  ArnoldPlanVersionSchema,
  type ArnoldDataset,
  type ArnoldExercise,
  type ArnoldPlanCardioSession,
  type ArnoldPlanItem,
  type ArnoldPlanMobilitySession,
  type ArnoldPlanRunSession,
  type ArnoldPlanVersion,
} from "../../shared/arnold-schema-v1.js";
import { MOBILITY_CATALOG_VERSION } from "../../shared/mobility-catalog.js";
import type {
  PlanEdit,
  PlannedExerciseInput,
  TrainingSessionInput,
} from "../../shared/plan-contract.js";
import {
  POSITION_FIELDS,
  SPARSE_POSITION_FIELDS,
  duplicatedFields,
  fieldsAsStored,
  sessionSettingsOf,
} from "../../shared/plan-item-fields.js";
import { canonical, type EntityChange } from "../workout/infrastructure.js";
import { cardioSessionName } from "./cardio-sessions.js";
import { plannedExercise } from "./domain.js";
import { planError } from "./errors.js";
import { validatePlannedExercise } from "./validation.js";

export type ItemState = {
  /** The row as read from storage; null for a position created in this batch. */
  original: ArnoldPlanItem | null;
  current: ArnoldPlanItem;
};

export type RunSessionState = {
  /** The row as read from storage; null for a run session created in this batch. */
  original: ArnoldPlanRunSession | null;
  current: ArnoldPlanRunSession;
};

export type MobilitySessionState = {
  /** The row as read from storage; null for a mobility session created in this batch. */
  original: ArnoldPlanMobilitySession | null;
  current: ArnoldPlanMobilitySession;
};

export type CardioSessionState = {
  /** The row as read from storage; null for a cardio session created in this batch. */
  original: ArnoldPlanCardioSession | null;
  current: ArnoldPlanCardioSession;
};

/** At most one active morning routine and four mobility routines in all (ARN-MOB). */
export const MOBILITY_MAX_ACTIVE = 4;
export const MOBILITY_MAX_MORNING = 1;

export type DraftModel = {
  plan: ArnoldPlanVersion;
  /** Null while the version itself is being created. */
  planOriginal: ArnoldPlanVersion | null;
  items: Map<string, ItemState>;
  /** Session ids in display order. Removed sessions are absent. */
  sessionOrder: string[];
  /** Per session, the active position ids in display order. */
  sessionItems: Map<string, string[]>;
  sessionNames: Map<string, string>;
  /**
   * Usual weekday and cardio minutes per strength session (OBP-001). Like the
   * name they are stored on every position of the session; absent = none.
   */
  sessionSettings: Map<string, SessionSettings>;
  /** Run sessions of the version by session_id (RUN-008), removed ones included. */
  runSessions: Map<string, RunSessionState>;
  /** Active run session ids in display order. */
  runOrder: string[];
  /** Mobility routines of the version by session_id (ARN-MOB), removed ones included. */
  mobilitySessions: Map<string, MobilitySessionState>;
  /** Active mobility session ids in display order. */
  mobilityOrder: string[];
  /** Own cardio sessions of the version by session_id (AB-60), removed ones included. */
  cardioSessions: Map<string, CardioSessionState>;
  /** Active cardio session ids in display order. */
  cardioOrder: string[];
};

/** What a strength session carries besides its name and order. */
export type SessionSettings = {
  preferred_weekday?: number;
  cardio_finisher_min?: number;
};

/** The settings as a row or an input states them; null means none. */
function settingsOf(source: {
  preferred_weekday?: number | null;
  cardio_finisher_min?: number | null;
}): SessionSettings {
  return sessionSettingsOf(source);
}

export type EditContext = {
  dataset: ArnoldDataset;
  now: string;
  id: () => string;
  /**
   * The weight the active plan has for the exercise; only for a new plan,
   * whose weights stay. Goes before `ownLoad`.
   */
  planLoad?: (item: ArnoldPlanItem) => number | null;
  /**
   * The weight the user last trained a new or replaced position with; null
   * without history. Goes before `startLoad`.
   */
  ownLoad?: (item: ArnoldPlanItem) => number | null;
  /**
   * Arnold's start weight for a position from the setup's answers (OBP-005);
   * null when Arnold has none. Absent (no setup): no estimates, an exercise
   * without history keeps an unknown weight unknown.
   */
  startLoad?: (item: ArnoldPlanItem, exercise: ArnoldExercise) => number | null;
  /**
   * Repetitions the user's own figures allow for a swapped-in exercise (the
   * pull-up maximum), set with `startLoad`; null = the place's stand.
   */
  cappedReps?: (
    item: ArnoldPlanItem,
  ) => { rep_min: number; rep_max: number } | null;
};

/**
 * A position without a weight, with Arnold's estimate where there is one.
 * A weight the caller stated (null included) is never touched. A weight from
 * the plan before or the own history is no estimate and says so.
 */
function withStartLoad(
  ctx: EditContext,
  row: ArnoldPlanItem,
  stated: number | null | undefined,
): ArnoldPlanItem {
  if (stated !== undefined || row.target_load_kg !== null) return row;
  const known = ctx.planLoad?.(row) ?? ctx.ownLoad?.(row) ?? null;
  const kg =
    known ?? ctx.startLoad?.(row, catalogEntry(ctx, row.exercise_id)) ?? null;
  return kg === null
    ? row
    : withTargets(ctx, row, {
        target_load_kg: kg,
        load_confirmed: known === null ? null : true,
      });
}

/**
 * A weight stated in an edit is the user's own, also where it equals
 * Arnold's estimate; an edit that leaves the weight out changes nothing here.
 */
const confirming = (stated: Record<string, unknown>) =>
  stated.target_load_kg === undefined
    ? stated
    : {
        ...stated,
        load_confirmed: stated.target_load_kg === null ? null : true,
      };

const fail = planError;

/**
 * Route v2: an exercise stands once in a session, as the planner builds it
 * and the brief demands it.
 */
function assertNewInSession(
  model: DraftModel,
  sessionId: string,
  exerciseId: string,
) {
  const present = (model.sessionItems.get(sessionId) ?? []).some(
    (id) => model.items.get(id)!.current.exercise_id === exerciseId,
  );
  if (present) throw fail("VALIDATION_ERROR", REPEATED_EXERCISE);
}

const REPEATED_EXERCISE =
  "Diese Übung steht schon in dieser Einheit. Wähle eine andere oder erhöhe dort die Sätze.";

/** How often each exercise appears. */
function timesOf(exerciseIds: readonly string[]): Map<string, number> {
  const times = new Map<string, number>();
  for (const id of exerciseIds) times.set(id, (times.get(id) ?? 0) + 1);
  return times;
}

/**
 * The same rule for a session that arrives as a whole. `stored` names how
 * often a session of the draft already holds an exercise: an older plan with
 * a repeat can be rewritten as it is, never with one more.
 */
function assertOncePerSession(
  session: TrainingSessionInput,
  stored: ReadonlyMap<string, number> = new Map(),
) {
  for (const [id, times] of timesOf(
    session.exercises.map((e) => e.exercise_id),
  ))
    if (times > Math.max(1, stored.get(id) ?? 0))
      throw fail("VALIDATION_ERROR", REPEATED_EXERCISE, [
        `${session.session_name}: ${id}`,
      ]);
}

/** The most often one session of the draft holds each exercise. */
function storedRepeats(model: DraftModel): Map<string, number> {
  const most = new Map<string, number>();
  for (const ids of model.sessionItems.values())
    for (const [id, times] of timesOf(
      ids.map((item) => model.items.get(item)!.current.exercise_id),
    ))
      most.set(id, Math.max(times, most.get(id) ?? 0));
  return most;
}
/** Same normalisation Task 004 uses, so session names match across both domains. */
const normalizeName = (value: string) =>
  value
    .normalize("NFKD")
    .replace(/\p{M}/gu, "")
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]/gu, "");

function catalogEntry(ctx: EditContext, exerciseId: string): ArnoldExercise {
  const exercise = ctx.dataset.exercises.find(
    (row) => row.exercise_id === exerciseId,
  );
  if (!exercise)
    throw fail(
      "EXERCISE_NOT_FOUND",
      `Die Übung ${exerciseId} ist im Übungskatalog nicht vorhanden.`,
    );
  return exercise;
}

/**
 * A plan with a week scaffold counts muscles and leg load. An own exercise
 * without muscles would count as unknown there, so it is asked for first.
 * The error says what to ask and how to go on; nothing is saved.
 */
export function assertMusclesKnown(
  exercises: readonly ArnoldExercise[],
  ids: readonly string[],
): void {
  const open = exercises.filter(
    (e) => ids.includes(e.exercise_id) && isUnclassified(e),
  );
  if (!open.length) return;
  const names = open.map((e) => `„${e.name_de}“`).join(", ");
  throw fail(
    "VALIDATION_ERROR",
    `Bei ${names} fehlt, welche Muskeln die Übung trainiert. Den Nutzer fragen: „Welche Muskeln soll die Übung vor allem trainieren?“ Dann create_exercise mit genau diesem Namen, primary_muscles und movement aufrufen (das ergänzt die vorhandene Übung) und die Änderung wiederholen. Es wurde nichts gespeichert.`,
    open.map((e) => `missing_muscles: ${e.exercise_id}`),
  );
}

/**
 * A position row from an input plus the catalog defaults.
 *
 * Execution and load convention come from the catalog when the caller did not
 * state them, because those are facts about the movement. Sets, reps, target
 * weight and rest stay `null` when unstated: Arnold does not invent a training
 * prescription server-side. The editor pre-fills those fields visibly instead.
 */
function itemFrom(
  ctx: EditContext,
  planVersionId: string,
  session: { session_id: string; session_name: string; session_order: number },
  input: PlannedExerciseInput,
  exerciseOrder: number,
): ArnoldPlanItem {
  const exercise = catalogEntry(ctx, input.exercise_id);
  const candidate = {
    plan_item_id: ctx.id(),
    plan_version_id: planVersionId,
    session_id: session.session_id,
    session_order: session.session_order,
    session_name: session.session_name,
    exercise_id: input.exercise_id,
    exercise_order: exerciseOrder,
    ...targetsFrom(input, exercise),
    status: "active",
    row_revision: 1,
  } as ArnoldPlanItem;
  assertTargets(ctx, candidate);
  return ArnoldPlanItemSchema.parse(candidate);
}

/**
 * Role and effort target as a row stores them: present when stated, absent
 * otherwise. Callers say null for "not stated"; a row never holds null there
 * (migration 013), so older rows and receipts still compare equal.
 */
function effortOf(source: object): Record<string, unknown> {
  return fieldsAsStored(source, SPARSE_POSITION_FIELDS);
}

/**
 * The fields of a new position from an input: stated values, else the catalog
 * default of the field, else unknown (`null`). Fields a row leaves out when
 * empty appear only when stated. Which is which comes from the register.
 */
function targetsFrom(
  input: object,
  exercise: ArnoldExercise,
): Record<string, unknown> {
  const stated = input as Record<string, unknown>;
  const out: Record<string, unknown> = {};
  for (const spec of POSITION_FIELDS) {
    if (spec.absent_when_null) continue;
    out[spec.field] =
      stated[spec.field] !== undefined
        ? stated[spec.field]
        : spec.catalog_default
          ? exercise[spec.catalog_default]
          : null;
  }
  return { ...out, ...effortOf(input) };
}

/**
 * Rejects a position whose targets are wrong, with the structured code.
 *
 * Runs before `ArnoldPlanItemSchema.parse`, so a caller always gets the same
 * vocabulary (`INVALID_REP_RANGE`, `INVALID_TARGET_LOAD`, `INVALID_EXECUTION`,
 * …) whether the plan validator or the raw data contract would have caught it.
 * The schema parse stays underneath as the final net.
 */
function assertTargets(ctx: EditContext, candidate: ArnoldPlanItem): void {
  const catalog = ctx.dataset.exercises.find(
    (row) => row.exercise_id === candidate.exercise_id,
  );
  const errors = validatePlannedExercise(
    plannedExercise(candidate, catalog),
    catalog,
  ).filter((issue) => issue.severity === "error");
  if (errors.length)
    throw planError(
      "VALIDATION_ERROR",
      errors[0].message,
      errors.map((issue) => `${issue.code}: ${issue.message}`),
    );
}

/** Repetitions for a place that had none and no neighbour to take them from. */
const REPS_AFTER_HOLD: readonly [number, number] = [8, 12];

/**
 * A replacement is measured by the new movement: a hold exercise gets its hold
 * time in seconds and loses repetitions and RIR; a repetitions exercise on a
 * held place takes the repetitions of a place with the same role.
 */
function followMeasure(
  model: DraftModel,
  ctx: EditContext,
  exerciseId: string,
  current: ArnoldPlanItem,
  fields: Record<string, unknown>,
): void {
  const [entry] = catalogForPlanner({
    exercises: [catalogEntry(ctx, exerciseId)],
  });
  const traits = traitsOf(entry!);
  if (traits.measure === "seconds") {
    fields.target_seconds = current.target_seconds ?? traits.hold_s;
    fields.rep_min = null;
    fields.rep_max = null;
    fields.target_rir = null;
    return;
  }
  if (current.target_seconds == null) return;
  const peer = [...model.items.values()]
    .map((s) => s.current)
    .find(
      (i) =>
        i.status === "active" &&
        i.rep_min !== null &&
        i.rep_max !== null &&
        i.exercise_role === current.exercise_role,
    );
  fields.target_seconds = null;
  fields.rep_min = peer?.rep_min ?? REPS_AFTER_HOLD[0];
  fields.rep_max = peer?.rep_max ?? REPS_AFTER_HOLD[1];
  fields.target_rir = peer?.target_rir ?? fields.target_rir;
}

/**
 * A jump for a jump: small hops and jumps for height are different doses, so
 * the repetitions follow the kind of jump unless the user has set their own
 * lower ones. Two sets of 10 to 15 hops never become as many box jumps.
 */
function followJump(
  ctx: EditContext,
  exerciseId: string,
  current: ArnoldPlanItem,
  fields: Record<string, unknown>,
): void {
  const jumpOf = (id: string) => {
    const [entry] = catalogForPlanner({ exercises: [catalogEntry(ctx, id)] });
    const plyo = traitsOf(entry!).plyo;
    return plyo && (plyo.contact_class === "low" ? "low" : "high");
  };
  const from = jumpOf(current.exercise_id);
  const to = jumpOf(exerciseId);
  if (from === null || to === null || from === to) return;
  const { rep_min, rep_max } = current;
  if (rep_min == null || rep_max == null) return;
  const planned =
    rep_min === JUMP_REPS[from][0] && rep_max === JUMP_REPS[from][1];
  if (!planned && !(to === "high" && rep_max > JUMP_REPS.high[1])) return;
  [fields.rep_min, fields.rep_max] = JUMP_REPS[to];
}

/**
 * The fields a replacing position starts with, by the register's rule per
 * field. Sets, repetitions and rest stay (a stated value wins). A weight, its
 * convention, the execution, the implement count and the note belong to the
 * old movement: only a stated value is taken, otherwise the catalog default or
 * unknown applies. Role, effort target and set scheme belong to the place in
 * the session: they stay, and the caller may state or clear them.
 */
function replacementFields(
  current: ArnoldPlanItem,
  targets: object,
): Record<string, unknown> {
  const stated = targets as Record<string, unknown>;
  const before = current as unknown as Record<string, unknown>;
  const out: Record<string, unknown> = {};
  for (const spec of POSITION_FIELDS) {
    const value = stated[spec.field];
    out[spec.field] =
      spec.on_replace === "keep"
        ? (value ?? before[spec.field])
        : spec.on_replace === "clear"
          ? value
          : value !== undefined
            ? value
            : before[spec.field];
  }
  return out;
}

/** Applies a patch to a position: validated, then parsed. */
function withTargets(
  ctx: EditContext,
  base: ArnoldPlanItem,
  patch: Record<string, unknown>,
): ArnoldPlanItem {
  const merged: Record<string, unknown> = { ...base, ...patch };
  for (const spec of SPARSE_POSITION_FIELDS) delete merged[spec.field];
  const candidate = {
    ...merged,
    ...effortOf({ ...base, ...patch }),
  } as ArnoldPlanItem;
  assertTargets(ctx, candidate);
  return ArnoldPlanItemSchema.parse(candidate);
}

/** The next free version number inside a family. */
export function nextVersionNo(
  dataset: ArnoldDataset,
  familyId: string,
): number {
  const used = dataset.plans
    .filter((plan) => plan.plan_family_id === familyId)
    .map((plan) => plan.version_no);
  return used.length ? Math.max(...used) + 1 : 1;
}

/** A fresh draft row. Never active: activation is always a separate, confirmed step. */
export function draftRow(
  ctx: EditContext,
  input: {
    plan_version_id: string;
    plan_family_id: string;
    version_no: number;
    name: string;
    split_key?: string | null;
    goal_key?: string | null;
    days_per_week?: number | null;
    explanation?: PlanExplanation;
  },
): ArnoldPlanVersion {
  return ArnoldPlanVersionSchema.parse({
    plan_version_id: input.plan_version_id,
    plan_family_id: input.plan_family_id,
    version_no: input.version_no,
    name: input.name,
    split_key: input.split_key ?? null,
    status: "draft",
    goal_key: input.goal_key ?? null,
    days_per_week: input.days_per_week ?? null,
    activated_at_utc: null,
    retired_at_utc: null,
    ...(input.explanation ? { explanation: input.explanation } : {}),
    created_at_utc: ctx.now,
    updated_at_utc: ctx.now,
    row_revision: 1,
  });
}

/** Model over a stored draft. */
export function loadModel(
  dataset: ArnoldDataset,
  plan: ArnoldPlanVersion,
): DraftModel {
  const rows = dataset.planItems.filter(
    (item) => item.plan_version_id === plan.plan_version_id,
  );
  const items = new Map<string, ItemState>(
    rows.map((row) => [row.plan_item_id, { original: row, current: row }]),
  );
  const sessionNames = new Map<string, string>();
  const sessionSettings = new Map<string, SessionSettings>();
  const sessionItems = new Map<string, string[]>();
  const seen = new Map<string, number>();
  for (const row of rows) {
    // An active row's view of the session wins, so a stale tombstone can never
    // rename or move a live session.
    if (row.status === "active" || !sessionNames.has(row.session_id)) {
      sessionNames.set(row.session_id, row.session_name);
      seen.set(row.session_id, row.session_order);
      sessionSettings.set(row.session_id, settingsOf(row));
    }
    if (row.status !== "active") continue;
    const bucket = sessionItems.get(row.session_id);
    if (bucket) bucket.push(row.plan_item_id);
    else sessionItems.set(row.session_id, [row.plan_item_id]);
  }
  for (const [sessionId, ids] of sessionItems)
    sessionItems.set(
      sessionId,
      ids.sort((a, b) => {
        const left = items.get(a)!.current;
        const right = items.get(b)!.current;
        return (
          left.exercise_order - right.exercise_order ||
          (left.plan_item_id < right.plan_item_id ? -1 : 1)
        );
      }),
    );
  const sessionOrder = [...sessionItems.keys()].sort((a, b) => {
    const order = (seen.get(a) ?? 0) - (seen.get(b) ?? 0);
    return order !== 0 ? order : a < b ? -1 : 1;
  });
  const runSessions = new Map<string, RunSessionState>(
    dataset.planRunSessions
      .filter((row) => row.plan_version_id === plan.plan_version_id)
      .map((row) => [row.session_id, { original: row, current: row }]),
  );
  const runOrder = [...runSessions.values()]
    .filter((state) => state.current.status === "active")
    .sort(
      (a, b) =>
        a.current.session_order - b.current.session_order ||
        (a.current.session_id < b.current.session_id ? -1 : 1),
    )
    .map((state) => state.current.session_id);
  const mobilitySessions = new Map<string, MobilitySessionState>(
    (dataset.planMobilitySessions ?? [])
      .filter((row) => row.plan_version_id === plan.plan_version_id)
      .map((row) => [row.session_id, { original: row, current: row }]),
  );
  const mobilityOrder = [...mobilitySessions.values()]
    .filter((state) => state.current.status === "active")
    .sort(
      (a, b) =>
        a.current.session_order - b.current.session_order ||
        (a.current.session_id < b.current.session_id ? -1 : 1),
    )
    .map((state) => state.current.session_id);
  const cardioSessions = new Map<string, CardioSessionState>(
    (dataset.planCardioSessions ?? [])
      .filter((row) => row.plan_version_id === plan.plan_version_id)
      .map((row) => [row.session_id, { original: row, current: row }]),
  );
  const cardioOrder = [...cardioSessions.values()]
    .filter((state) => state.current.status === "active")
    .sort(
      (a, b) =>
        a.current.session_order - b.current.session_order ||
        (a.current.session_id < b.current.session_id ? -1 : 1),
    )
    .map((state) => state.current.session_id);
  return {
    plan,
    planOriginal: plan,
    items,
    sessionOrder,
    sessionItems,
    sessionNames,
    sessionSettings,
    runSessions,
    runOrder,
    mobilitySessions,
    mobilityOrder,
    cardioSessions,
    cardioOrder,
  };
}

/** Model for a version that does not exist yet. */
export function newModel(plan: ArnoldPlanVersion): DraftModel {
  return {
    plan,
    planOriginal: null,
    items: new Map(),
    sessionOrder: [],
    sessionItems: new Map(),
    sessionNames: new Map(),
    sessionSettings: new Map(),
    runSessions: new Map(),
    runOrder: [],
    mobilitySessions: new Map(),
    mobilityOrder: [],
    cardioSessions: new Map(),
    cardioOrder: [],
  };
}

/** Live session names, compared normalised so "Push" and "push " collide. */
function nameTaken(
  model: DraftModel,
  name: string,
  exceptSessionId?: string,
): boolean {
  const wanted = normalizeName(name);
  return (
    model.sessionOrder.some(
      (id) =>
        id !== exceptSessionId &&
        normalizeName(model.sessionNames.get(id) ?? "") === wanted,
    ) ||
    // Strength, run, mobility and cardio sessions share one name space
    // inside a version (C1 8 Nr. 13).
    model.runOrder.some(
      (id) =>
        id !== exceptSessionId &&
        normalizeName(model.runSessions.get(id)?.current.session_name ?? "") ===
          wanted,
    ) ||
    model.mobilityOrder.some(
      (id) =>
        id !== exceptSessionId &&
        normalizeName(
          model.mobilitySessions.get(id)?.current.session_name ?? "",
        ) === wanted,
    ) ||
    model.cardioOrder.some(
      (id) =>
        id !== exceptSessionId &&
        normalizeName(
          model.cardioSessions.get(id)?.current.session_name ?? "",
        ) === wanted,
    )
  );
}

/** "Push (Kopie)", then "(Kopie 2)", so duplicating twice never fails on a name. */
function freeCopyName(model: DraftModel, sourceName: string): string {
  const base = `${sourceName} (Kopie)`;
  if (!nameTaken(model, base)) return base;
  for (let n = 2; n < 100; n++) {
    const candidate = `${sourceName} (Kopie ${n})`;
    if (!nameTaken(model, candidate)) return candidate;
  }
  throw fail(
    "VALIDATION_ERROR",
    "Für diese Kopie ist kein freier Name mehr verfügbar.",
  );
}

function requireSession(model: DraftModel, sessionId: string): string {
  if (!model.sessionOrder.includes(sessionId))
    throw fail(
      "SESSION_NOT_FOUND",
      "Diese Trainingseinheit gehört nicht zum Entwurf oder enthält keine aktive Übung.",
    );
  return sessionId;
}

function requireItem(model: DraftModel, planItemId: string): ItemState {
  const state = model.items.get(planItemId);
  if (!state || state.current.status !== "active")
    throw fail(
      "PLAN_ITEM_NOT_FOUND",
      "Diese Planposition gehört nicht zum Entwurf oder ist bereits entfernt.",
    );
  return state;
}

/** Adds a session with its first positions. An empty session has no storable row. */
function addSession(
  model: DraftModel,
  ctx: EditContext,
  input: TrainingSessionInput,
  sessionId = ctx.id(),
  /** A new plan: weights nobody stated are filled in. */
  fillLoads = false,
): string {
  if (nameTaken(model, input.session_name))
    throw fail(
      "VALIDATION_ERROR",
      `Es gibt bereits eine Trainingseinheit mit dem Namen "${input.session_name}".`,
    );
  model.sessionNames.set(sessionId, input.session_name);
  model.sessionSettings.set(sessionId, settingsOf(input));
  const at =
    input.session_order === undefined
      ? model.sessionOrder.length
      : Math.min(
          Math.max(input.session_order - 1, 0),
          model.sessionOrder.length,
        );
  model.sessionOrder.splice(at, 0, sessionId);
  const ids: string[] = [];
  const session = {
    session_id: sessionId,
    session_name: input.session_name,
    session_order: at + 1,
  };
  for (const [index, spec] of [...input.exercises]
    .sort(
      (a, b) =>
        (a.exercise_order ?? Number.MAX_SAFE_INTEGER) -
        (b.exercise_order ?? Number.MAX_SAFE_INTEGER),
    )
    .entries()) {
    const planned = itemFrom(
      ctx,
      model.plan.plan_version_id,
      session,
      spec,
      index + 1,
    );
    const row = fillLoads
      ? withStartLoad(ctx, planned, spec.target_load_kg)
      : planned;
    model.items.set(row.plan_item_id, { original: null, current: row });
    ids.push(row.plan_item_id);
  }
  model.sessionItems.set(sessionId, ids);
  return sessionId;
}

/** Tombstones a position. Nothing is deleted, so history stays resolvable. */
function removeItem(model: DraftModel, state: ItemState) {
  state.current = { ...state.current, status: "removed" };
  const sessionId = state.current.session_id;
  const ids = (model.sessionItems.get(sessionId) ?? []).filter(
    (id) => id !== state.current.plan_item_id,
  );
  model.sessionItems.set(sessionId, ids);
  if (!ids.length) {
    // The session has no active position left: it is gone from this draft.
    model.sessionOrder = model.sessionOrder.filter((id) => id !== sessionId);
  }
}

/** Re-attaches a session that had been emptied, so it gets a fresh position. */
function reviveSession(model: DraftModel, sessionId: string) {
  if (!model.sessionOrder.includes(sessionId))
    model.sessionOrder.push(sessionId);
}

/**
 * The session_id space of a version is shared by strength, run, mobility and
 * cardio sessions: an id is taken when any of them (removed ones included)
 * has it.
 */
function sessionIdTaken(
  model: DraftModel,
  ctx: EditContext,
  sessionId: string,
): boolean {
  return (
    model.runSessions.has(sessionId) ||
    model.mobilitySessions.has(sessionId) ||
    model.cardioSessions.has(sessionId) ||
    model.sessionNames.has(sessionId) ||
    ctx.dataset.planItems.some(
      (item) =>
        item.plan_version_id === model.plan.plan_version_id &&
        item.session_id === sessionId,
    )
  );
}

function requireRunSession(
  model: DraftModel,
  sessionId: string,
): RunSessionState {
  const state = model.runSessions.get(sessionId);
  if (!state || state.current.status !== "active")
    throw fail(
      "SESSION_NOT_FOUND",
      "Diese Laufeinheit gehört nicht zum Entwurf oder ist bereits entfernt.",
    );
  return state;
}

function addRunSession(
  model: DraftModel,
  ctx: EditContext,
  input: {
    session_name: string;
    run_type: ArnoldPlanRunSession["run_type"];
    session_order?: number;
    preferred_weekday?: number | null;
    template?: ArnoldPlanRunSession["template"];
    /** 016 fields; only copies and the scaffold write set them (B-11). */
    placement?: ArnoldPlanRunSession["placement"];
    after_session_id?: string;
    is_race?: boolean;
  },
  sessionId = ctx.id(),
): string {
  if (nameTaken(model, input.session_name))
    throw fail(
      "VALIDATION_ERROR",
      `Es gibt bereits eine Einheit mit dem Namen "${input.session_name}".`,
    );
  if (sessionIdTaken(model, ctx, sessionId))
    throw fail("VALIDATION_ERROR", "Diese Einheits-ID ist schon vergeben.");
  const at =
    input.session_order === undefined
      ? model.runOrder.length
      : Math.min(Math.max(input.session_order - 1, 0), model.runOrder.length);
  model.runOrder.splice(at, 0, sessionId);
  const row = ArnoldPlanRunSessionSchema.parse({
    plan_run_session_id: ctx.id(),
    plan_version_id: model.plan.plan_version_id,
    session_id: sessionId,
    session_order: at + 1,
    session_name: input.session_name,
    run_type: input.run_type,
    template: input.template ?? { level: 0 },
    preferred_weekday: input.preferred_weekday ?? null,
    status: "active",
    row_revision: 1,
    ...(input.placement !== undefined ? { placement: input.placement } : {}),
    ...(input.after_session_id !== undefined
      ? { after_session_id: input.after_session_id }
      : {}),
    ...(input.is_race !== undefined ? { is_race: input.is_race } : {}),
  });
  model.runSessions.set(sessionId, { original: null, current: row });
  return sessionId;
}

function requireMobilitySession(
  model: DraftModel,
  sessionId: string,
): MobilitySessionState {
  const state = model.mobilitySessions.get(sessionId);
  if (!state || state.current.status !== "active")
    throw fail(
      "SESSION_NOT_FOUND",
      "Diese Mobility-Einheit gehört nicht zum Entwurf oder ist bereits entfernt.",
    );
  return state;
}

/**
 * The routine of a mobility session, timed by the server.
 *
 * The model chooses exercises and length; the seconds always come from the
 * timing engine. A timing error rejects the operation with its code in the
 * details (`MOBILITY_BUDGET_UNREACHABLE: …`), so a caller sees exactly which
 * rule the selection broke. Nothing is written for a rejected operation.
 */
function timedTemplate(
  kind: ArnoldPlanMobilitySession["kind"],
  minutes: number,
  exerciseIds: readonly string[],
): ArnoldPlanMobilitySession["template"] {
  const routine = buildMobilityRoutine({
    kind,
    minutes,
    exercise_ids: exerciseIds,
  });
  if (!routine.ok)
    throw fail("VALIDATION_ERROR", routine.message, [
      `${routine.code}: ${routine.message}`,
    ]);
  return {
    catalog_version: MOBILITY_CATALOG_VERSION,
    rules_version: routine.rules_version,
    exercise_ids: [...exerciseIds],
    items: routine.items,
    total_s: routine.total_s,
  } as ArnoldPlanMobilitySession["template"];
}

/** The row, parsed; a shape violation is reported in the plan vocabulary. */
function mobilityRow(candidate: unknown): ArnoldPlanMobilitySession {
  const parsed = ArnoldPlanMobilitySessionSchema.safeParse(candidate);
  if (!parsed.success)
    throw fail(
      "VALIDATION_ERROR",
      parsed.error.issues[0]?.message ?? "Die Mobility-Einheit ist ungültig.",
      parsed.error.issues.map(
        (issue) => `${issue.path.join(".")}: ${issue.message}`,
      ),
    );
  return parsed.data as ArnoldPlanMobilitySession;
}

/** A mobility session after a strength session needs an active one of the same version. */
function assertAnchor(model: DraftModel, row: ArnoldPlanMobilitySession) {
  if (row.placement !== "after_strength") return;
  if (
    !row.after_session_id ||
    !model.sessionOrder.includes(row.after_session_id)
  )
    throw fail(
      "SESSION_NOT_FOUND",
      "Die Krafteinheit, der die Mobility-Einheit folgt, gehört nicht zum Entwurf oder enthält keine aktive Übung.",
    );
}

/** At most one morning routine and four mobility routines at a time. */
function assertMobilityLimits(
  model: DraftModel,
  kind: ArnoldPlanMobilitySession["kind"],
  exceptSessionId?: string,
) {
  const others = model.mobilityOrder
    .filter((id) => id !== exceptSessionId)
    .map((id) => model.mobilitySessions.get(id)!.current);
  if (
    kind === "morning" &&
    others.filter((r) => r.kind === "morning").length >= MOBILITY_MAX_MORNING
  )
    throw fail(
      "VALIDATION_ERROR",
      "Es gibt schon eine Morgenroutine. Eine zweite ist nicht möglich; die vorhandene lässt sich ändern.",
    );
  if (others.length >= MOBILITY_MAX_ACTIVE)
    throw fail(
      "VALIDATION_ERROR",
      `Ein Plan hat höchstens ${MOBILITY_MAX_ACTIVE} Mobility-Einheiten einschließlich der Morgenroutine.`,
    );
}

type MobilityInput = {
  session_name: string;
  kind: ArnoldPlanMobilitySession["kind"];
  minutes: number;
  placement: ArnoldPlanMobilitySession["placement"];
  weekdays: number[];
  after_session_id: string | null;
  template: ArnoldPlanMobilitySession["template"];
  session_order?: number;
};

/** Inserts a mobility session after the identity, name, limit and anchor checks. */
function insertMobilitySession(
  model: DraftModel,
  ctx: EditContext,
  input: MobilityInput,
  sessionId: string,
): string {
  if (nameTaken(model, input.session_name))
    throw fail(
      "VALIDATION_ERROR",
      `Es gibt bereits eine Einheit mit dem Namen "${input.session_name}".`,
    );
  if (sessionIdTaken(model, ctx, sessionId))
    throw fail("VALIDATION_ERROR", "Diese Einheits-ID ist schon vergeben.");
  assertMobilityLimits(model, input.kind);
  const at =
    input.session_order === undefined
      ? model.mobilityOrder.length
      : Math.min(
          Math.max(input.session_order - 1, 0),
          model.mobilityOrder.length,
        );
  const row = mobilityRow({
    plan_mobility_session_id: ctx.id(),
    plan_version_id: model.plan.plan_version_id,
    session_id: sessionId,
    session_order: at + 1,
    session_name: input.session_name,
    kind: input.kind,
    placement: input.placement,
    weekdays: [...input.weekdays].sort((a, b) => a - b),
    after_session_id: input.after_session_id,
    minutes: input.minutes,
    template: input.template,
    status: "active",
    row_revision: 1,
  });
  assertAnchor(model, row);
  model.mobilityOrder.splice(at, 0, sessionId);
  model.mobilitySessions.set(sessionId, { original: null, current: row });
  return sessionId;
}

function addMobilitySession(
  model: DraftModel,
  ctx: EditContext,
  edit: Extract<PlanEdit, { type: "add_mobility_session" }>,
): string {
  const morning = edit.kind === "morning";
  if (morning && edit.placement === "after_strength")
    throw fail(
      "VALIDATION_ERROR",
      "Die Morgenroutine steht an eigenen Tagen, nicht nach dem Krafttraining.",
    );
  if (morning && !edit.weekdays?.length)
    throw fail(
      "VALIDATION_ERROR",
      "Die Morgenroutine braucht mindestens einen Wochentag (weekdays, 1 bis 7).",
    );
  // A session without a stated placement follows a strength session when one
  // is named, otherwise it takes its own day.
  const placement = morning
    ? "own_day"
    : (edit.placement ??
      (edit.after_session_id ? "after_strength" : "own_day"));
  const weekdays = edit.weekdays ?? [];
  const template = timedTemplate(edit.kind, edit.minutes, edit.exercise_ids);
  return insertMobilitySession(
    model,
    ctx,
    {
      session_name: edit.session_name,
      kind: edit.kind,
      minutes: edit.minutes,
      placement,
      weekdays,
      after_session_id: edit.after_session_id ?? null,
      template,
      session_order: edit.session_order,
    },
    ctx.id(),
  );
}

function updateMobilitySession(
  model: DraftModel,
  edit: Extract<PlanEdit, { type: "update_mobility_session" }>,
) {
  const state = requireMobilitySession(model, edit.session_id);
  const current = state.current;
  if (
    edit.session_name !== undefined &&
    nameTaken(model, edit.session_name, edit.session_id)
  )
    throw fail(
      "VALIDATION_ERROR",
      `Es gibt bereits eine Einheit mit dem Namen "${edit.session_name}".`,
    );
  const placement = edit.placement ?? current.placement;
  // Moving between the two placements resets the fields of the one left, so a
  // stale weekday or anchor never lingers; the shape check then asks for the
  // fields the new placement needs.
  const weekdays =
    edit.weekdays ?? (placement === "after_strength" ? [] : current.weekdays);
  const after =
    edit.after_session_id !== undefined
      ? edit.after_session_id
      : placement === "own_day"
        ? null
        : current.after_session_id;
  const minutes = edit.minutes ?? current.minutes;
  const retime = edit.minutes !== undefined || edit.exercise_ids !== undefined;
  const template = retime
    ? timedTemplate(
        current.kind,
        minutes,
        edit.exercise_ids ?? current.template.exercise_ids,
      )
    : current.template;
  const row = mobilityRow({
    ...current,
    session_name: edit.session_name ?? current.session_name,
    placement,
    weekdays: [...weekdays].sort((a, b) => a - b),
    after_session_id: after,
    minutes,
    template,
  });
  assertAnchor(model, row);
  state.current = row;
}

/**
 * A strength session a mobility session follows cannot disappear: the removal
 * is refused with the names, so nothing is left pointing at a day that is gone.
 */
function assertNoDanglingMobility(model: DraftModel) {
  for (const id of model.mobilityOrder) {
    const row = model.mobilitySessions.get(id)!.current;
    if (
      row.placement === "after_strength" &&
      row.after_session_id !== null &&
      !model.sessionOrder.includes(row.after_session_id)
    )
      throw fail(
        "VALIDATION_ERROR",
        `Die Krafteinheit "${model.sessionNames.get(row.after_session_id) ?? "?"}" lässt sich nicht entfernen: Die Mobility-Einheit "${row.session_name}" folgt ihr. Erst die Mobility-Einheit ändern oder entfernen.`,
      );
  }
}

/**
 * Route v2 (B-10, W3-09a, OR-75): after the whole batch (the order of the
 * edits in it does not matter), every run that follows a strength session
 * ("after strength") still has one, now that the check reads the anchor.
 * A run whose session is gone (removed, or every session replaced) follows
 * the one live strength session on its own weekday; without exactly one
 * there, the batch is refused with the run's name.
 *
 * A run and the session it follows also stay on one day (`before` are the
 * weekdays before the batch): a moved session takes its run along; a run
 * moved on its own follows the one strength session of its new day, else it
 * stands on its own. A run the week was planned after strength with follows
 * again as soon as a move leaves exactly one strength session on its day.
 */
export function settleRunAnchors(
  model: DraftModel,
  before?: Map<string, number | null>,
): void {
  const live = new Set(model.sessionOrder);
  const dayOf = (sessionId: string) =>
    model.sessionSettings.get(sessionId)?.preferred_weekday ?? null;
  const scaffold = model.plan.week_scaffold;
  const plannedAfter = new Set(
    scaffold?.kind === "planned"
      ? scaffold.template.runs
          .filter((r) => r.placement === "after_strength")
          .map((r) => scaffold.bindings[`r:${r.run_slot_id}`])
      : [],
  );
  for (const id of model.runOrder) {
    const state = model.runSessions.get(id)!;
    const row = state.current;
    if (
      row.placement !== "after_strength" ||
      row.after_session_id === undefined
    ) {
      const day = row.preferred_weekday;
      if (!before || !plannedAfter.has(id) || day === null) continue;
      if (row.placement !== "own_day") continue;
      const here = model.sessionOrder.filter((s) => dayOf(s) === day);
      if (here.length !== 1) continue;
      // Only when this batch moved the run or the strength of its day.
      const was = model.sessionOrder.filter((s) => before.get(s) === day);
      if (before.get(id) === day && was.length === 1 && was[0] === here[0])
        continue;
      state.current = ArnoldPlanRunSessionSchema.parse({
        ...row,
        placement: "after_strength",
        after_session_id: here[0],
      });
      continue;
    }
    const sameDay = model.sessionOrder.filter(
      (sessionId) =>
        row.preferred_weekday !== null &&
        dayOf(sessionId) === row.preferred_weekday,
    );
    if (live.has(row.after_session_id)) {
      const anchorDay = dayOf(row.after_session_id);
      if (!before || row.preferred_weekday === anchorDay) continue;
      const was = before.get(id);
      if (was !== undefined && was !== row.preferred_weekday) {
        const { after_session_id: _anchor, ...rest } = row;
        state.current = ArnoldPlanRunSessionSchema.parse(
          sameDay.length === 1
            ? { ...row, after_session_id: sameDay[0] }
            : { ...rest, placement: "own_day" },
        );
      } else if (before.get(row.after_session_id) !== anchorDay)
        state.current = ArnoldPlanRunSessionSchema.parse({
          ...row,
          preferred_weekday: anchorDay,
        });
      continue;
    }
    if (sameDay.length === 1) {
      state.current = ArnoldPlanRunSessionSchema.parse({
        ...row,
        after_session_id: sameDay[0],
      });
      continue;
    }
    throw fail(
      "VALIDATION_ERROR",
      `Der Lauf "${row.session_name}" folgt der Krafteinheit "${model.sessionNames.get(row.after_session_id) ?? "?"}", die es im Entwurf nicht mehr gibt, und an seinem Wochentag liegt keine eindeutige andere Krafteinheit. Den Lauf entfernen oder an einem eigenen Tag neu anlegen, oder die Krafteinheit an diesem Tag behalten. Es wurde nichts geändert.`,
      [`run: ${row.session_name} (session_id ${row.session_id})`],
    );
  }
}

/* ------------------------------------------------------------ weekdays */

/**
 * A-1 (W3-09a, server side): a plan checked against its week
 * scaffold needs a weekday for every strength, run and cardio unit, since
 * the day, rest-day and spacing rules only see units on a day. True there;
 * plans in analysis mode (no planned scaffold: the rules give
 * hints only) keep units without a day.
 */
export function weekdayRequired(model: DraftModel): boolean {
  return model.plan.week_scaffold?.kind === "planned";
}

/** Weekday of every live strength, run and cardio unit (null = none). */
export function unitWeekdays(model: DraftModel): Map<string, number | null> {
  const out = new Map<string, number | null>();
  for (const id of model.sessionOrder)
    out.set(id, model.sessionSettings.get(id)?.preferred_weekday ?? null);
  for (const id of model.runOrder)
    out.set(id, model.runSessions.get(id)?.current.preferred_weekday ?? null);
  for (const id of model.cardioOrder)
    out.set(
      id,
      model.cardioSessions.get(id)?.current.preferred_weekday ?? null,
    );
  return out;
}

export const DAY_NAMES = [
  "Montag",
  "Dienstag",
  "Mittwoch",
  "Donnerstag",
  "Freitag",
  "Samstag",
  "Sonntag",
] as const;

const ORDINALS = ["zweite", "dritte", "vierte"] as const;

/** "Oberkörper Montag", "Lauf (Montag)", "Lauf, zweite am Montag". */
const DAY_SUFFIX = (() => {
  const day = `(${DAY_NAMES.join("|")})`;
  const nth = `(?:${ORDINALS.join("|")})`;
  return new RegExp(`^(.+?)(?: \\(${day}\\)|, ${nth} am ${day}| ${day})$`);
})();

/** "Oberkörper" for "Oberkörper Montag". */
export const nameWithoutDay = (name: string): string =>
  DAY_SUFFIX.exec(name)?.[1] ?? name;

/**
 * The planner tells units of one name apart by their weekday ("Oberkörper
 * Montag", "Lockerer Lauf (Samstag)"). A unit that moved takes its new day's
 * name with it, so no name states a day the unit is not on. Where that name
 * is taken (two of a kind on one day) it reads "…, zweite am <Tag>", and
 * goes back to the plain form once that is free again. Runs and cardio keep
 * the brackets. A name without a day stays as it is. Route v2.
 */
export function followWeekdayNames(
  model: DraftModel,
  before: Map<string, number | null>,
): void {
  const nameOf = (id: string) =>
    model.sessionOrder.includes(id)
      ? model.sessionNames.get(id)
      : (model.runSessions.get(id)?.current.session_name ??
        model.cardioSessions.get(id)?.current.session_name);
  const rename = (id: string, name: string) => {
    if (model.sessionOrder.includes(id)) {
      model.sessionNames.set(id, name);
      return;
    }
    const run = model.runSessions.get(id);
    if (run) {
      run.current = ArnoldPlanRunSessionSchema.parse({
        ...run.current,
        session_name: name,
      });
      return;
    }
    const cardio = model.cardioSessions.get(id)!;
    cardio.current = { ...cardio.current, session_name: name };
  };
  const units = [...unitWeekdays(model)].flatMap(([id, now]) => {
    const name = nameOf(id);
    const match = name === undefined ? null : DAY_SUFFIX.exec(name);
    if (name === undefined || !match) return [];
    const old = before.get(id);
    const moved = !!old && old !== now;
    if (!moved && match[3] === undefined) return [];
    const base = match[1]!;
    // Strength reads "Name Tag" unless one of its name wears brackets.
    const brackets =
      !model.sessionOrder.includes(id) ||
      match[2] !== undefined ||
      model.sessionOrder.some((s) =>
        model.sessionNames.get(s)?.startsWith(`${base} (`),
      );
    return [{ id, now, moved, name, base, brackets }];
  });
  // Movers let go of their names first, so two can trade days.
  units.forEach((u, i) => {
    if (u.moved) rename(u.id, `~${i}`);
  });
  // Those that stayed take a freed plain name before the movers do.
  for (const u of [...units].sort((a, b) => +a.moved - +b.moved)) {
    const day = u.now ? DAY_NAMES[u.now - 1] : null;
    const next = !day
      ? [u.base]
      : [
          u.brackets ? `${u.base} (${day})` : `${u.base} ${day}`,
          ...ORDINALS.map((nth) => `${u.base}, ${nth} am ${day}`),
        ];
    // Nothing free: the old name is better than the placeholder.
    rename(u.id, next.find((n) => !nameTaken(model, n, u.id)) ?? u.name);
  }
  followMobilityNames(model);
}

/** "Mobility (Montag)", "Mobility, zweite am Montag", "Mobility Montag", each with an optional " 2". */
const MOBILITY_DAY_SUFFIX = (() => {
  const day = `(${DAY_NAMES.join("|")})`;
  const nth = `(?:${ORDINALS.join("|")})`;
  return new RegExp(
    `^(.+?)(?: \\(${day}\\)|, ${nth} am ${day}| ${day})(?: \\d+)?$`,
  );
})();

/**
 * The weekday names of a mobility session, whatever moved it: its strength
 * session (after_strength), its own weekdays (own_day, a changed
 * update_mobility_session) or a swap of two. A name that states a day the
 * session is not on takes the day it is on (host session's day, else the
 * first of its weekdays), in the plain "(Tag)" form, "..., zweite am <Tag>"
 * where that is taken. Names without a day, and names whose day is right,
 * stay. Found in the ChatGPT checks 09.12. ("..., zweite am Donnerstag" on
 * a Wednesday).
 */
function followMobilityNames(model: DraftModel): void {
  const wrong: Array<{ id: string; base: string; day: string; old: string }> =
    [];
  for (const id of model.mobilityOrder) {
    const row = model.mobilitySessions.get(id)!.current;
    const match = MOBILITY_DAY_SUFFIX.exec(row.session_name);
    if (!match) continue;
    const stated = DAY_NAMES.indexOf(
      (match[2] ?? match[3] ?? match[4]) as (typeof DAY_NAMES)[number],
    );
    const hostDay = model.sessionSettings.get(
      row.after_session_id ?? "",
    )?.preferred_weekday;
    const actual =
      row.placement === "after_strength"
        ? hostDay
          ? [hostDay]
          : []
        : row.weekdays;
    if (stated < 0 || actual.length === 0 || actual.includes(stated + 1))
      continue;
    wrong.push({
      id,
      base: match[1]!,
      day: DAY_NAMES[actual[0]! - 1]!,
      old: row.session_name,
    });
  }
  const set = (id: string, name: string) => {
    const state = model.mobilitySessions.get(id)!;
    state.current = { ...state.current, session_name: name };
  };
  // Release the wrong names first, so two sessions can trade days.
  wrong.forEach((w, i) => set(w.id, `~m${i}`));
  for (const w of wrong) {
    const next = [
      `${w.base} (${w.day})`,
      ...ORDINALS.map((nth) => `${w.base}, ${nth} am ${w.day}`),
    ].find((n) => !nameTaken(model, n, w.id));
    // Nothing free: the old name is better than the placeholder.
    set(w.id, next ?? w.old);
  }
}

const NO_WEEKDAY =
  "Im Plan nach dem Wochengerüst braucht jede Kraft-, Lauf- und Cardio-Einheit einen Wochentag (preferred_weekday 1–7). Es wurde nichts geändert.";

/**
 * The weekday `add_session`/`duplicate_session` may name (W3-09a, A-1):
 * not on the day of an own cardio session
 * (AB-60), like `set_session_weekday`.
 */
function assertNewSessionDay(model: DraftModel, weekday: number | undefined) {
  if (weekday === undefined) return;

  const clash = cardioOnDay(model, weekday);
  if (clash)
    throw fail(
      "CARDIO_EDIT_INVALID",
      `An diesem Wochentag liegt schon die Cardio-Einheit "${clash.session_name}". Eine Einheit braucht einen freien Tag, oder die Cardio-Einheit zuerst verschieben.`,
      [`preferred_weekday: ${weekday}`],
    );
}

/** Refuses an explicit "no weekday" where one is required (A-1). */
function assertWeekdayGiven(
  model: DraftModel,
  weekday: number | null | undefined,
  name: string,
) {
  if (weekday === null && weekdayRequired(model))
    throw fail("VALIDATION_ERROR", NO_WEEKDAY, [
      `preferred_weekday: null (${name})`,
    ]);
}

/**
 * After a batch (A-1): a unit this batch added or moved off its day ends
 * the batch with a weekday where one is required. `before` is
 * `unitWeekdays` before the edits; a unit that had no day before and was
 * left as it was keeps it (older drafts), the check counts it cautiously.
 */
export function assertWeekdays(
  model: DraftModel,
  before: ReadonlyMap<string, number | null>,
) {
  if (!weekdayRequired(model)) return;
  const missing = [...unitWeekdays(model)].filter(
    ([id, day]) => day === null && (!before.has(id) || before.get(id) !== null),
  );
  if (!missing.length) return;
  const nameOf = (id: string) =>
    model.sessionNames.get(id) ??
    model.runSessions.get(id)?.current.session_name ??
    model.cardioSessions.get(id)?.current.session_name ??
    id;
  throw fail(
    "VALIDATION_ERROR",
    NO_WEEKDAY,
    missing.map(([id]) => `${nameOf(id)}: kein Wochentag (session_id ${id})`),
  );
}

/**
 * A-5 (W3-09a): a strength session of the scaffold whose plan session is
 * gone (removed, or every session replaced) hands its binding to a new
 * session of the draft that has none, so the places of the template are
 * checked on it again (the check matches its positions by pattern and
 * role). A new session on the template session's weekday is taken first,
 * then the remaining ones in display order. Route v2 with a planned
 * scaffold only; a session left without a template session stays unbound
 * (the session count reports it), a template session left without a plan
 * session keeps its old binding.
 */
export function rebindSessions(model: DraftModel): void {
  const scaffold = model.plan.week_scaffold;
  if (scaffold?.kind !== "planned") return;
  const live = new Set(model.sessionOrder);
  const bound = new Set(
    Object.entries(scaffold.bindings)
      .filter(([key, id]) => key.startsWith("s:") && live.has(id))
      .map(([, id]) => id),
  );
  const orphans = scaffold.template.sessions
    .map((s) => `s:${s.session_key}`)
    .filter((key) => {
      const id = scaffold.bindings[key];
      return id === undefined || !live.has(id);
    });
  const free = model.sessionOrder.filter((id) => !bound.has(id));
  if (!orphans.length || !free.length) return;
  const weekdayOfKey = (key: string) => {
    const sessionKey = key.slice(2);
    return (
      scaffold.template.days.find((d) => d.session_key === sessionKey)
        ?.weekday ??
      scaffold.template.sessions.find((s) => s.session_key === sessionKey)
        ?.weekday ??
      null
    );
  };
  const bindings = { ...scaffold.bindings };
  const take = (key: string, id: string) => {
    bindings[key] = id;
    free.splice(free.indexOf(id), 1);
  };
  const left: string[] = [];
  for (const key of orphans) {
    const day = weekdayOfKey(key);
    const sameDay = free.find(
      (id) =>
        day !== null &&
        model.sessionSettings.get(id)?.preferred_weekday === day,
    );
    if (sameDay !== undefined) take(key, sameDay);
    else left.push(key);
  }
  for (const key of left) {
    const next = free[0];
    if (next === undefined) break;
    take(key, next);
  }
  model.plan = ArnoldPlanVersionSchema.parse({
    ...model.plan,
    week_scaffold: { ...scaffold, bindings },
  });
}

/* ------------------------------------------------------------ supersets */

/**
 * Superset pairs of a session (I-16, route v2): the active positions by group
 * number, in display order. The number is only a label inside one session.
 */
function supersetGroups(
  model: DraftModel,
  sessionId: string,
): Map<number, string[]> {
  const groups = new Map<number, string[]>();
  for (const id of model.sessionItems.get(sessionId) ?? []) {
    const group = model.items.get(id)?.current.superset_group;
    if (group == null) continue;
    const bucket = groups.get(group);
    if (bucket) bucket.push(id);
    else groups.set(group, [id]);
  }
  return groups;
}

/** A third member is refused: a superset is exactly two positions (I-16). */
function assertSupersetSize(model: DraftModel, sessionId: string) {
  for (const [group, ids] of supersetGroups(model, sessionId))
    if (ids.length > 2)
      throw fail(
        "VALIDATION_ERROR",
        `Ein Supersatz besteht aus genau zwei Übungen. Die Gruppe ${group} hätte ${ids.length}.`,
        [`INVALID_SUPERSET: group ${group}`],
      );
}

/**
 * Keeps each complete pair together: the second member sits directly after
 * the first, which keeps its place. Only a pair that drifted apart moves.
 */
function joinSupersets(model: DraftModel, sessionId: string) {
  for (const ids of supersetGroups(model, sessionId).values()) {
    if (ids.length !== 2) continue;
    const order = [...(model.sessionItems.get(sessionId) ?? [])];
    const first = order.indexOf(ids[0]);
    const second = order.indexOf(ids[1]);
    if (second - first === 1) continue;
    order.splice(second, 1);
    order.splice(order.indexOf(ids[0]) + 1, 0, ids[1]);
    model.sessionItems.set(sessionId, order);
  }
}

/** Takes the group off the other members: a pair never leaves one member alone. */
function dissolveSuperset(
  model: DraftModel,
  sessionId: string,
  group: number,
  exceptId: string,
) {
  for (const id of supersetGroups(model, sessionId).get(group) ?? []) {
    if (id === exceptId) continue;
    const state = model.items.get(id)!;
    const { superset_group: _group, ...rest } = state.current;
    state.current = rest as ArnoldPlanItem;
  }
}

/**
 * After a position changed its group (route v2): the pair it left dissolves,
 * the pair it joined is limited to two and brought together (I-16).
 */
function applyGroupChange(
  model: DraftModel,
  planItemId: string,
  before: number | null,
) {
  const current = model.items.get(planItemId)!.current;
  const after = current.superset_group ?? null;
  const sessionId = current.session_id;
  if (before !== null && before !== after)
    dissolveSuperset(model, sessionId, before, planItemId);
  if (after !== null) {
    assertSupersetSize(model, sessionId);
    joinSupersets(model, sessionId);
  }
}

/** The live own cardio session of the draft that sits on this weekday, if any. */
function cardioOnDay(model: DraftModel, weekday: number) {
  for (const id of model.cardioOrder) {
    const row = model.cardioSessions.get(id)?.current;
    if (row?.preferred_weekday === weekday) return row;
  }
  return undefined;
}

export function applyEdit(
  model: DraftModel,
  edit: PlanEdit,
  ctx: EditContext,
): void {
  switch (edit.type) {
    case "update_plan_metadata": {
      model.plan = ArnoldPlanVersionSchema.parse({
        ...model.plan,
        name: edit.name ?? model.plan.name,
        split_key:
          edit.split_key !== undefined ? edit.split_key : model.plan.split_key,
        goal_key:
          edit.goal_key !== undefined ? edit.goal_key : model.plan.goal_key,
        days_per_week:
          edit.days_per_week !== undefined
            ? edit.days_per_week
            : model.plan.days_per_week,
      });
      return;
    }
    case "add_session": {
      assertNewSessionDay(model, edit.preferred_weekday);
      assertOncePerSession(edit);
      addSession(model, ctx, {
        session_name: edit.session_name,
        session_order: edit.session_order,
        exercises: edit.exercises,
        ...(edit.preferred_weekday !== undefined
          ? { preferred_weekday: edit.preferred_weekday }
          : {}),
      });
      return;
    }
    case "rename_session": {
      const sessionId = requireSession(model, edit.session_id);
      if (nameTaken(model, edit.session_name, sessionId))
        throw fail(
          "VALIDATION_ERROR",
          `Es gibt bereits eine Trainingseinheit mit dem Namen "${edit.session_name}".`,
        );
      // Every position of the session carries the name, so all of them move
      // together — including tombstones, which the data contract requires to
      // agree with their session.
      model.sessionNames.set(sessionId, edit.session_name);
      return;
    }
    case "reorder_sessions": {
      const current = [...model.sessionOrder];
      const requested = edit.session_ids;
      if (
        requested.length !== current.length ||
        new Set(requested).size !== requested.length ||
        requested.some((id) => !current.includes(id))
      )
        throw fail(
          "VALIDATION_ERROR",
          "Die neue Reihenfolge muss jede vorhandene Trainingseinheit genau einmal nennen.",
          current,
        );
      model.sessionOrder = [...requested];
      return;
    }
    case "duplicate_session": {
      const sessionId = requireSession(model, edit.session_id);
      assertNewSessionDay(model, edit.preferred_weekday);
      const sourceName = model.sessionNames.get(sessionId)!;
      const name = edit.session_name ?? freeCopyName(model, sourceName);
      const sourceIds = [...(model.sessionItems.get(sessionId) ?? [])];
      // New session id and new position ids; the original stays untouched and
      // the catalog references are reused unchanged.
      const copyId = addSession(model, ctx, {
        session_name: name,
        // The copy keeps the cardio, not the weekday: it is another day,
        // the one the edit names (route v2, A-1) or none.
        ...sessionSettingsOf(model.sessionSettings.get(sessionId) ?? {}, true),
        ...(edit.preferred_weekday !== undefined
          ? { preferred_weekday: edit.preferred_weekday }
          : {}),
        exercises: sourceIds.map((id) => {
          const row = model.items.get(id)!.current;
          // The copy is no place of the week template, so it must not repeat
          // a `slot_id` (two positions on one place); both routes (OR-68).
          const { slot_id: _slot, ...fields } = duplicatedFields(row);
          return { exercise_id: row.exercise_id, ...fields };
        }),
      });
      // Place the copy directly after its original.
      model.sessionOrder = model.sessionOrder.filter((id) => id !== copyId);
      model.sessionOrder.splice(
        model.sessionOrder.indexOf(sessionId) + 1,
        0,
        copyId,
      );
      return;
    }
    case "set_session_weekday": {
      assertWeekdayGiven(model, edit.preferred_weekday, edit.session_id);
      // Route v2: a session does not move onto the day of an own cardio
      // session (AB-60); reported like the cardio edits do, nothing changes.
      const known =
        model.sessionOrder.includes(edit.session_id) ||
        model.runSessions.get(edit.session_id)?.current.status === "active";
      const now = model.sessionSettings.get(edit.session_id)?.preferred_weekday;
      const run = model.runSessions.get(edit.session_id)?.current
        .preferred_weekday;
      const clash =
        known &&
        edit.preferred_weekday != null &&
        edit.preferred_weekday !== (now ?? run ?? null)
          ? cardioOnDay(model, edit.preferred_weekday)
          : undefined;
      if (clash)
        throw fail(
          "CARDIO_EDIT_INVALID",
          `An diesem Wochentag liegt schon die Cardio-Einheit "${clash.session_name}". Eine Einheit braucht einen freien Tag, oder die Cardio-Einheit zuerst verschieben.`,
          [`preferred_weekday: ${edit.preferred_weekday}`],
        );
      if (model.sessionOrder.includes(edit.session_id)) {
        model.sessionSettings.set(
          edit.session_id,
          settingsOf({
            ...model.sessionSettings.get(edit.session_id),
            preferred_weekday: edit.preferred_weekday,
          }),
        );
        return;
      }
      const state = model.runSessions.get(edit.session_id);
      if (state && state.current.status === "active") {
        state.current = ArnoldPlanRunSessionSchema.parse({
          ...state.current,
          preferred_weekday: edit.preferred_weekday,
        });
        return;
      }
      throw fail(
        "SESSION_NOT_FOUND",
        "Diese Kraft- oder Laufeinheit gehört nicht zum Entwurf.",
      );
    }
    case "set_cardio_finisher": {
      if (!model.sessionOrder.length)
        throw fail(
          "VALIDATION_ERROR",
          "Der Entwurf hat keine Krafteinheit, nach der Cardio folgen könnte.",
        );
      for (const sessionId of model.sessionOrder)
        model.sessionSettings.set(
          sessionId,
          settingsOf({
            ...model.sessionSettings.get(sessionId),
            cardio_finisher_min: edit.cardio_finisher_min,
          }),
        );
      return;
    }
    case "remove_session": {
      const sessionId = requireSession(model, edit.session_id);
      for (const id of [...(model.sessionItems.get(sessionId) ?? [])])
        removeItem(model, model.items.get(id)!);
      assertNoDanglingMobility(model);
      return;
    }
    case "add_plan_exercise": {
      const sessionId = requireSession(model, edit.session_id);
      const session = {
        session_id: sessionId,
        session_name: model.sessionNames.get(sessionId)!,
        session_order: model.sessionOrder.indexOf(sessionId) + 1,
      };
      const { type: _type, session_id: _session, ...spec } = edit;
      assertNewInSession(model, sessionId, spec.exercise_id);
      if (weekdayRequired(model))
        assertMusclesKnown(ctx.dataset.exercises, [spec.exercise_id]);
      const ids = model.sessionItems.get(sessionId) ?? [];
      const row = withStartLoad(
        ctx,
        itemFrom(
          ctx,
          model.plan.plan_version_id,
          session,
          confirming(spec) as typeof spec,
          ids.length + 1,
        ),
        edit.target_load_kg,
      );
      model.items.set(row.plan_item_id, { original: null, current: row });
      const at =
        edit.exercise_order === undefined
          ? ids.length
          : Math.min(Math.max(edit.exercise_order - 1, 0), ids.length);
      const next = [...ids];
      next.splice(at, 0, row.plan_item_id);
      model.sessionItems.set(sessionId, next);
      reviveSession(model, sessionId);
      assertSupersetSize(model, sessionId);
      // A new position never lands between the two of a pair.
      joinSupersets(model, sessionId);
      return;
    }
    case "replace_plan_exercise": {
      const state = requireItem(model, edit.plan_item_id);
      const {
        type: _type,
        plan_item_id: _item,
        new_exercise_id,
        ...targets
      } = edit;
      const sessionId = state.current.session_id;
      if (new_exercise_id === state.current.exercise_id) {
        // Same movement: this is a retargeting, not a replacement, and the
        // position keeps its identity.
        const before = state.current.superset_group ?? null;
        state.current = withTargets(
          ctx,
          state.current,
          confirming(clean(targets)),
        );
        applyGroupChange(model, state.current.plan_item_id, before);
        return;
      }
      const session = {
        session_id: sessionId,
        session_name: model.sessionNames.get(sessionId)!,
        session_order: state.current.session_order,
      };
      const next = catalogEntry(ctx, new_exercise_id);
      if (weekdayRequired(model)) assertMusclesKnown([next], [new_exercise_id]);
      assertNewInSession(model, sessionId, new_exercise_id);
      // A different movement variant gets its own position id; the replaced one
      // becomes a tombstone so the historical reference stays resolvable.
      // Sets and repetitions stay; in the setup's draft an unknown weight
      // becomes Arnold's estimate for the new exercise (OBP-005).
      const fields = replacementFields(state.current, confirming(targets));
      // Seconds or repetitions follow the movement the caller states: a
      // stated hold clears repetitions, stated repetitions clear the hold.
      const stated = targets as Record<string, unknown>;
      if (
        stated.target_seconds != null &&
        stated.rep_min === undefined &&
        stated.rep_max === undefined
      ) {
        fields.rep_min = null;
        fields.rep_max = null;
      } else if (
        (stated.rep_min != null || stated.rep_max != null) &&
        stated.target_seconds === undefined
      )
        fields.target_seconds = null;
      else if (
        stated.target_seconds === undefined &&
        stated.rep_min === undefined &&
        stated.rep_max === undefined
      ) {
        followMeasure(model, ctx, new_exercise_id, state.current, fields);
        followJump(ctx, new_exercise_id, state.current, fields);
      }
      const replaced = itemFrom(
        ctx,
        model.plan.plan_version_id,
        session,
        {
          exercise_id: new_exercise_id,
          ...fields,
        },
        state.current.exercise_order,
      );
      // Repetitions the caller states stay; kept ones follow the maximum.
      const capped =
        targets.rep_min === undefined && targets.rep_max === undefined
          ? ctx.cappedReps?.(replaced)
          : null;
      const row = withStartLoad(
        ctx,
        capped ? withTargets(ctx, replaced, capped) : replaced,
        targets.target_load_kg,
      );
      const ids = [...(model.sessionItems.get(sessionId) ?? [])];
      const at = ids.indexOf(edit.plan_item_id);
      model.items.set(row.plan_item_id, { original: null, current: row });
      removeItem(model, state);
      const after = [...(model.sessionItems.get(sessionId) ?? [])];
      after.splice(at < 0 ? after.length : at, 0, row.plan_item_id);
      model.sessionItems.set(sessionId, after);
      reviveSession(model, sessionId);
      applyGroupChange(
        model,
        row.plan_item_id,
        state.current.superset_group ?? null,
      );
      return;
    }
    case "estimate_plan_loads": {
      if (!ctx.startLoad)
        throw fail(
          "VALIDATION_ERROR",
          "Zum Schätzen fehlen Arnold deine Angaben aus der Einrichtung. Trag das Gewicht selbst ein.",
        );
      for (const ids of model.sessionItems.values())
        for (const id of ids) {
          const state = model.items.get(id)!;
          state.current = withStartLoad(ctx, state.current, undefined);
        }
      return;
    }
    case "remove_plan_exercise": {
      const removed = requireItem(model, edit.plan_item_id);
      // Route v2: removing one member dissolves the pair (I-16).
      if (removed.current.superset_group != null)
        dissolveSuperset(
          model,
          removed.current.session_id,
          removed.current.superset_group,
          removed.current.plan_item_id,
        );
      removeItem(model, removed);
      assertNoDanglingMobility(model);
      return;
    }
    case "reorder_plan_exercises": {
      const sessionId = requireSession(model, edit.session_id);
      const current = model.sessionItems.get(sessionId) ?? [];
      const requested = edit.plan_item_ids;
      if (
        requested.length !== current.length ||
        new Set(requested).size !== requested.length ||
        requested.some((id) => !current.includes(id))
      )
        throw fail(
          "VALIDATION_ERROR",
          "Die neue Reihenfolge muss jede aktive Übung dieser Trainingseinheit genau einmal nennen.",
          current,
        );
      model.sessionItems.set(sessionId, [...requested]);
      // Route v2: pairs stay together, whatever order was asked for (I-16).
      joinSupersets(model, sessionId);
      return;
    }
    case "update_plan_exercise_targets": {
      const state = requireItem(model, edit.plan_item_id);
      const before = state.current.superset_group ?? null;
      state.current = withTargets(
        ctx,
        state.current,
        confirming(clean(edit.targets)),
      );
      applyGroupChange(model, state.current.plan_item_id, before);
      return;
    }
    case "update_plan_exercise_execution": {
      const state = requireItem(model, edit.plan_item_id);
      state.current = withTargets(ctx, state.current, {
        target_execution_mode: edit.target_execution_mode,
        target_implement_count:
          edit.target_implement_count !== undefined
            ? edit.target_implement_count
            : state.current.target_implement_count,
        target_load_basis:
          edit.target_load_basis !== undefined
            ? edit.target_load_basis
            : state.current.target_load_basis,
      });
      return;
    }
    case "add_run_session": {
      assertWeekdayGiven(model, edit.preferred_weekday, edit.session_name);
      addRunSession(model, ctx, edit);
      return;
    }
    case "update_run_session": {
      const state = requireRunSession(model, edit.session_id);
      assertWeekdayGiven(
        model,
        edit.preferred_weekday,
        state.current.session_name,
      );
      if (
        edit.session_name !== undefined &&
        nameTaken(model, edit.session_name, edit.session_id)
      )
        throw fail(
          "VALIDATION_ERROR",
          `Es gibt bereits eine Einheit mit dem Namen "${edit.session_name}".`,
        );
      state.current = ArnoldPlanRunSessionSchema.parse({
        ...state.current,
        session_name: edit.session_name ?? state.current.session_name,
        run_type: edit.run_type ?? state.current.run_type,
        template: edit.template ?? state.current.template,
        preferred_weekday:
          edit.preferred_weekday !== undefined
            ? edit.preferred_weekday
            : state.current.preferred_weekday,
      });
      return;
    }
    case "remove_run_session": {
      const state = requireRunSession(model, edit.session_id);
      state.current = { ...state.current, status: "removed" };
      model.runOrder = model.runOrder.filter((id) => id !== edit.session_id);
      return;
    }
    case "add_mobility_session": {
      addMobilitySession(model, ctx, edit);
      return;
    }
    case "update_mobility_session": {
      updateMobilitySession(model, edit);
      return;
    }
    case "remove_mobility_session": {
      const state = requireMobilitySession(model, edit.session_id);
      state.current = { ...state.current, status: "removed" };
      model.mobilityOrder = model.mobilityOrder.filter(
        (id) => id !== edit.session_id,
      );
      return;
    }
    case "replace_draft_sessions": {
      const stored = storedRepeats(model);
      for (const session of edit.sessions)
        assertOncePerSession(session, stored);
      // A wholesale redesign. Every existing position is tombstoned and the new
      // structure is built from scratch, so no stale row survives unnoticed.
      for (const sessionId of [...model.sessionOrder])
        for (const id of [...(model.sessionItems.get(sessionId) ?? [])])
          removeItem(model, model.items.get(id)!);
      model.sessionOrder = [];
      // Names held only by tombstoned sessions are free again: the collision
      // check looks at live sessions, and a reused name on a new session id is
      // what the data contract expects.
      for (const session of edit.sessions) addSession(model, ctx, session);
      assertNoDanglingMobility(model);
      return;
    }
    case "set_plan_override":
    case "remove_plan_override": {
      if (edit.type === "set_plan_override") setOverride(model, edit, ctx);
      else removeOverride(model, edit);
      return;
    }
    // Own cardio sessions (AB-60, W3-07c).
    case "add_cardio_session":
    case "update_cardio_session":
    case "remove_cardio_session": {
      if (edit.type !== "remove_cardio_session")
        assertWeekdayGiven(
          model,
          edit.preferred_weekday,
          edit.session_name ?? edit.type,
        );
      if (edit.type === "add_cardio_session")
        addCardioSession(model, ctx, edit);
      else if (edit.type === "update_cardio_session")
        updateCardioSession(model, edit);
      else {
        const state = requireCardioSession(model, edit.session_id);
        // A tombstone: the row stays, so history and receipts resolve.
        state.current = { ...state.current, status: "removed" };
        model.cardioOrder = model.cardioOrder.filter(
          (id) => id !== edit.session_id,
        );
      }
      return;
    }
  }
}

function requireCardioSession(
  model: DraftModel,
  sessionId: string,
): CardioSessionState {
  const state = model.cardioSessions.get(sessionId);
  if (!state || state.current.status !== "active")
    throw fail(
      "SESSION_NOT_FOUND",
      "Diese Cardio-Einheit gehört nicht zum Entwurf oder ist bereits entfernt.",
    );
  return state;
}

/**
 * The row, parsed; minutes outside 10–90, an unknown intensity or kind are
 * `CARDIO_EDIT_INVALID` (PB-09), never a bare shape error.
 */
function cardioRow(candidate: unknown): ArnoldPlanCardioSession {
  const parsed = ArnoldPlanCardioSessionSchema.safeParse(candidate);
  if (!parsed.success)
    throw fail(
      "CARDIO_EDIT_INVALID",
      "Die Cardio-Einheit ist ungültig: Minuten 10 bis 90, Intensität easy, moderate oder hard, Art bike, cross_trainer, rowing, walking oder other.",
      parsed.error.issues.map(
        (issue) => `${issue.path.join(".")}: ${issue.message}`,
      ),
    );
  return parsed.data as ArnoldPlanCardioSession;
}

/**
 * The weekdays a cardio session cannot take: those of the live strength,
 * run and other cardio sessions of the draft. An own cardio session lies on
 * a free day (AB-60); mobility never counts as a training day (D-020).
 */
function occupiedWeekdays(
  model: DraftModel,
  exceptSessionId?: string,
): Set<number> {
  const days = new Set<number>();
  for (const id of model.sessionOrder) {
    const day = model.sessionSettings.get(id)?.preferred_weekday;
    if (day !== undefined) days.add(day);
  }
  for (const id of model.runOrder) {
    const day = model.runSessions.get(id)?.current.preferred_weekday;
    if (day !== null && day !== undefined) days.add(day);
  }
  for (const id of model.cardioOrder) {
    if (id === exceptSessionId) continue;
    const day = model.cardioSessions.get(id)?.current.preferred_weekday;
    if (day !== undefined) days.add(day);
  }
  return days;
}

function assertCardioDayFree(
  model: DraftModel,
  weekday: number | null | undefined,
  exceptSessionId?: string,
) {
  if (weekday === null || weekday === undefined) return;
  if (occupiedWeekdays(model, exceptSessionId).has(weekday))
    throw fail(
      "CARDIO_EDIT_INVALID",
      // Cardio edits exist in route v2 only; with a planned scaffold a unit
      // without a day is no way out (A-1).
      model.plan.week_scaffold?.kind === "planned"
        ? "An diesem Wochentag liegt schon eine Kraft-, Lauf- oder Cardio-Einheit. Eine eigene Cardio-Einheit braucht einen freien Tag."
        : "An diesem Wochentag liegt schon eine Kraft-, Lauf- oder Cardio-Einheit. Eine eigene Cardio-Einheit braucht einen freien Tag oder keinen festen Tag.",
      [`preferred_weekday: ${weekday}`],
    );
}

function addCardioSession(
  model: DraftModel,
  ctx: EditContext,
  edit: Extract<PlanEdit, { type: "add_cardio_session" }>,
) {
  const sessionName =
    edit.session_name ?? cardioSessionName(edit.modality, edit.intensity);
  if (nameTaken(model, sessionName))
    throw fail(
      "VALIDATION_ERROR",
      `Es gibt bereits eine Einheit mit dem Namen "${sessionName}".`,
    );
  assertCardioDayFree(model, edit.preferred_weekday);
  const sessionId = ctx.id();
  if (sessionIdTaken(model, ctx, sessionId))
    throw fail("VALIDATION_ERROR", "Diese Einheits-ID ist schon vergeben.");
  const at =
    edit.session_order === undefined
      ? model.cardioOrder.length
      : Math.min(Math.max(edit.session_order - 1, 0), model.cardioOrder.length);
  const row = cardioRow({
    plan_cardio_session_id: ctx.id(),
    plan_version_id: model.plan.plan_version_id,
    session_id: sessionId,
    session_order: at + 1,
    session_name: sessionName,
    // Absent = no fixed day (the row has no null, 016 mapping).
    ...(edit.preferred_weekday == null
      ? {}
      : { preferred_weekday: edit.preferred_weekday }),
    minutes: edit.minutes,
    intensity: edit.intensity,
    modality: edit.modality,
    status: "active",
    row_revision: 1,
  });
  model.cardioOrder.splice(at, 0, sessionId);
  model.cardioSessions.set(sessionId, { original: null, current: row });
}

function updateCardioSession(
  model: DraftModel,
  edit: Extract<PlanEdit, { type: "update_cardio_session" }>,
) {
  const state = requireCardioSession(model, edit.session_id);
  const current = state.current;
  const intensity = edit.intensity ?? current.intensity;
  const modality = edit.modality ?? current.modality;
  // A name Arnold gave follows kind and intensity; a name of the user stays.
  const generated =
    current.session_name ===
    cardioSessionName(current.modality, current.intensity);
  const sessionName =
    edit.session_name ??
    (generated ? cardioSessionName(modality, intensity) : current.session_name);
  if (
    sessionName !== current.session_name &&
    nameTaken(model, sessionName, edit.session_id)
  )
    throw fail(
      "VALIDATION_ERROR",
      `Es gibt bereits eine Einheit mit dem Namen "${sessionName}".`,
    );
  // Only a day that changes is checked: the day the session already has
  // stays its own (the plan from the scaffold may combine, the check judges).
  if (
    edit.preferred_weekday !== undefined &&
    edit.preferred_weekday !== (current.preferred_weekday ?? null)
  )
    assertCardioDayFree(model, edit.preferred_weekday, edit.session_id);
  const { preferred_weekday: day, ...rest } = current;
  const weekday =
    edit.preferred_weekday !== undefined ? edit.preferred_weekday : day;
  state.current = cardioRow({
    ...rest,
    session_name: sessionName,
    ...(weekday == null ? {} : { preferred_weekday: weekday }),
    minutes: edit.minutes ?? current.minutes,
    intensity,
    modality,
  });
}

/** Every live session id of the draft: strength, run, mobility and cardio. */
function liveSessionIds(model: DraftModel): Set<string> {
  return new Set([
    ...model.sessionOrder,
    ...model.runOrder,
    ...model.mobilityOrder,
    ...model.cardioOrder,
  ]);
}

/**
 * Records an exception on the draft (Handbuch 4.14 "Ausnahme speichern",
 * A1 5, D-006). Only a draft with a planned scaffold takes one (analysis
 * mode gives hints only, AB-37); the checks of `validateOverride` come first
 * (class, words, scope, duplicate, limit), then the places the scope names
 * must exist in the draft (OR-63 A4: an unknown session is refused, never a
 * silent `override_unused`). The server sets the disadvantage sentence, the
 * time and the version; the words are kept as said, trimmed. Whether a
 * finding is open at that place is decided by the service after all edits
 * (`TrainingPlanService.build`).
 */
function setOverride(
  model: DraftModel,
  edit: Extract<PlanEdit, { type: "set_plan_override" }>,
  ctx: EditContext,
): void {
  const scaffold = model.plan.week_scaffold;
  if (scaffold?.kind !== "planned")
    throw fail(
      "OVERRIDE_NOT_ALLOWED",
      "Dieser Plan wird nur mit Hinweisen geprüft (eigener oder älterer Plan); Ausnahmen gibt es dafür nicht.",
    );
  const existing = model.plan.overrides ?? [];
  const scope = clean(edit.scope ?? {});
  const check = validateOverride(
    {
      code: edit.code,
      scope,
      user_wording: edit.user_wording,
      ...(edit.value === undefined ? {} : { value: edit.value }),
    },
    existing,
    scaffold.profile.path,
  );
  if (!check.ok) throw fail(check.error, check.fix_hint_de);
  if (
    scope.session_id !== undefined &&
    !liveSessionIds(model).has(scope.session_id)
  )
    throw fail(
      "OVERRIDE_NOT_ALLOWED",
      "Diese Einheit gibt es im Entwurf nicht. Nenne eine Einheit des Entwurfs (session_id aus get_training_plan).",
    );
  // B-16 (OR-76): the spacing rules name a hard own cardio session by its
  // id in `run_session_id` too, so a cardio session of the draft counts.
  if (
    scope.run_session_id !== undefined &&
    !model.runOrder.includes(scope.run_session_id) &&
    !model.cardioOrder.includes(scope.run_session_id)
  )
    throw fail(
      "OVERRIDE_NOT_ALLOWED",
      "Diesen Lauf gibt es im Entwurf nicht. Nenne einen Lauf oder eine Cardio-Einheit des Entwurfs (session_id aus run_sessions oder cardio_sessions).",
    );
  const override: Override = {
    code: edit.code,
    scope,
    user_wording: edit.user_wording.trim(),
    ...(edit.value === undefined ? {} : { value: edit.value }),
    drawback_de: drawbackOf(edit.code, scope),
    created_at: ctx.now,
    plan_version: model.plan.plan_version_id,
  };
  model.plan = { ...model.plan, overrides: [...existing, override] };
}

/**
 * Takes an exception off the draft: the one with the same code and scope.
 * One that does not exist is refused; nothing is skipped silently.
 */
function removeOverride(
  model: DraftModel,
  edit: Extract<PlanEdit, { type: "remove_plan_override" }>,
): void {
  const key = scopeKey(clean(edit.scope ?? {}));
  const existing = model.plan.overrides ?? [];
  const index = existing.findIndex(
    (o) => o.code === edit.code && scopeKey(o.scope) === key,
  );
  if (index < 0)
    throw fail(
      "VALIDATION_ERROR",
      "Für diese Regel und Stelle gibt es im Entwurf keine Ausnahme. Es wurde nichts geändert.",
    );
  const rest = existing.filter((_, i) => i !== index);
  const { overrides: _removed, ...plan } = model.plan;
  model.plan = rest.length ? { ...plan, overrides: rest } : plan;
}

/** Drops `undefined` so an absent field never overwrites a stored value. */
function clean<T extends object>(value: T): Partial<T> {
  return Object.fromEntries(
    Object.entries(value).filter(([, v]) => v !== undefined),
  ) as Partial<T>;
}

/**
 * Turns the finished model into row changes.
 *
 * Positions are renumbered here, which is why no edit has to care about keeping
 * `session_order` or `exercise_order` contiguous. Rows that end up unchanged
 * produce no change at all, so an edit that cancels itself out writes nothing
 * but the version's own revision bump.
 */
export function finalizeModel(model: DraftModel, now: string): EntityChange[] {
  model.sessionOrder.forEach((sessionId, index) => {
    const session_order = index + 1;
    const session_name = model.sessionNames.get(sessionId)!;
    const settings = model.sessionSettings.get(sessionId) ?? {};
    for (const state of model.items.values())
      if (state.current.session_id === sessionId) {
        const {
          preferred_weekday: _day,
          cardio_finisher_min: _cardio,
          ...row
        } = state.current;
        state.current = {
          ...row,
          session_order,
          session_name,
          ...settings,
        } as ArnoldPlanItem;
      }
  });
  for (const [sessionId, ids] of model.sessionItems) {
    if (!model.sessionOrder.includes(sessionId)) continue;
    ids.forEach((id, index) => {
      const state = model.items.get(id)!;
      state.current = { ...state.current, exercise_order: index + 1 };
    });
  }

  const changes: EntityChange[] = [];
  for (const state of [...model.items.values()].sort((a, b) =>
    a.current.plan_item_id < b.current.plan_item_id ? -1 : 1,
  )) {
    if (!state.original) {
      // The row the model carries must be the row that gets written, so the
      // projection handed back to the caller reports the stored revision.
      state.current = ArnoldPlanItemSchema.parse({
        ...state.current,
        row_revision: 1,
      });
      changes.push({ table: "planItems", before: null, after: state.current });
      continue;
    }
    const normalized = {
      ...state.current,
      row_revision: state.original.row_revision,
    };
    if (canonical(normalized) === canonical(state.original)) {
      state.current = state.original;
      continue;
    }
    state.current = ArnoldPlanItemSchema.parse({
      ...state.current,
      row_revision: state.original.row_revision + 1,
    });
    changes.push({
      table: "planItems",
      before: state.original,
      after: state.current,
    });
  }

  // Run sessions: positions follow the display order, a changed row advances
  // its revision, an unchanged one writes nothing.
  model.runOrder.forEach((sessionId, index) => {
    const state = model.runSessions.get(sessionId)!;
    state.current = { ...state.current, session_order: index + 1 };
  });
  for (const state of [...model.runSessions.values()].sort((a, b) =>
    a.current.session_id < b.current.session_id ? -1 : 1,
  )) {
    if (!state.original) {
      state.current = ArnoldPlanRunSessionSchema.parse({
        ...state.current,
        row_revision: 1,
      });
      changes.push({
        table: "planRunSessions",
        before: null,
        after: state.current,
      });
      continue;
    }
    const normalized = {
      ...state.current,
      row_revision: state.original.row_revision,
    };
    if (canonical(normalized) === canonical(state.original)) {
      state.current = state.original;
      continue;
    }
    state.current = ArnoldPlanRunSessionSchema.parse({
      ...state.current,
      row_revision: state.original.row_revision + 1,
    });
    changes.push({
      table: "planRunSessions",
      before: state.original,
      after: state.current,
    });
  }

  // Mobility sessions: the same rules as run sessions.
  model.mobilityOrder.forEach((sessionId, index) => {
    const state = model.mobilitySessions.get(sessionId)!;
    state.current = { ...state.current, session_order: index + 1 };
  });
  for (const state of [...model.mobilitySessions.values()].sort((a, b) =>
    a.current.session_id < b.current.session_id ? -1 : 1,
  )) {
    if (!state.original) {
      state.current = ArnoldPlanMobilitySessionSchema.parse({
        ...state.current,
        row_revision: 1,
      });
      changes.push({
        table: "planMobilitySessions",
        before: null,
        after: state.current,
      });
      continue;
    }
    const normalized = {
      ...state.current,
      row_revision: state.original.row_revision,
    };
    if (canonical(normalized) === canonical(state.original)) {
      state.current = state.original;
      continue;
    }
    state.current = ArnoldPlanMobilitySessionSchema.parse({
      ...state.current,
      row_revision: state.original.row_revision + 1,
    });
    changes.push({
      table: "planMobilitySessions",
      before: state.original,
      after: state.current,
    });
  }

  // Own cardio sessions (AB-60): the same rules as run sessions.
  model.cardioOrder.forEach((sessionId, index) => {
    const state = model.cardioSessions.get(sessionId)!;
    state.current = { ...state.current, session_order: index + 1 };
  });
  for (const state of [...model.cardioSessions.values()].sort((a, b) =>
    a.current.session_id < b.current.session_id ? -1 : 1,
  )) {
    if (!state.original) {
      state.current = ArnoldPlanCardioSessionSchema.parse({
        ...state.current,
        row_revision: 1,
      });
      changes.push({
        table: "planCardioSessions",
        before: null,
        after: state.current,
      });
      continue;
    }
    const normalized = {
      ...state.current,
      row_revision: state.original.row_revision,
    };
    if (canonical(normalized) === canonical(state.original)) {
      state.current = state.original;
      continue;
    }
    state.current = ArnoldPlanCardioSessionSchema.parse({
      ...state.current,
      row_revision: state.original.row_revision + 1,
    });
    changes.push({
      table: "planCardioSessions",
      before: state.original,
      after: state.current,
    });
  }

  // The version's own row is the single optimistic-concurrency token for the
  // whole draft, so any edit advances it even when only positions moved.
  const plan = ArnoldPlanVersionSchema.parse(
    model.planOriginal
      ? {
          ...model.plan,
          updated_at_utc: now,
          row_revision: model.planOriginal.row_revision + 1,
        }
      : model.plan,
  );
  changes.unshift({ table: "plans", before: model.planOriginal, after: plan });
  model.plan = plan;
  return changes;
}

/**
 * Derives a new draft from any existing version.
 *
 * This is the one path for "change my active plan", "go back to my old plan"
 * and "start a second routine from this one". The source is only ever read.
 */
export function deriveDraft(
  ctx: EditContext,
  source: ArnoldPlanVersion,
  options: { asNewFamily?: boolean; name?: string },
): DraftModel {
  const family = options.asNewFamily ? ctx.id() : source.plan_family_id;
  const model = newModel(
    draftRow(ctx, {
      plan_version_id: ctx.id(),
      plan_family_id: family,
      version_no: options.asNewFamily ? 1 : nextVersionNo(ctx.dataset, family),
      name: options.name ?? source.name,
      split_key: source.split_key,
      goal_key: source.goal_key,
      days_per_week: source.days_per_week,
    }),
  );
  const sessions = sessionInputsOf(ctx.dataset, source);
  // Old to new id of every strength session, so a mobility session that
  // follows one still points at the same day in the copy.
  const strengthIds = new Map<string, string>();
  for (const [sessionId, input] of sessions) {
    // Within the same family a continued session keeps its identity, so
    // historical workouts and the new plan still speak about the same day.
    // A new family is a new routine and re-issues its session ids.
    const issued = options.asNewFamily ? ctx.id() : sessionId;
    strengthIds.set(sessionId, issued);
    addSession(model, ctx, input, issued);
  }
  // Run sessions travel with the version: the same rules for identity, and the
  // current level stays what it is (the progression does not start over).
  // Placement, anchor and race flag travel too, in both routes (B-11,
  // Handbuch 3.5: copying is data care): the anchor follows its strength
  // session to the new id like a mobility session's does. A run whose
  // strength session is no longer active in the source has no anchor to
  // follow; it is copied on its own day (the row cannot say "after" without
  // a session), never dropped.
  for (const row of ctx.dataset.planRunSessions
    .filter(
      (r) =>
        r.plan_version_id === source.plan_version_id && r.status === "active",
    )
    .sort(
      (a, b) =>
        a.session_order - b.session_order ||
        (a.session_id < b.session_id ? -1 : 1),
    )) {
    const anchor =
      row.after_session_id === undefined
        ? undefined
        : strengthIds.get(row.after_session_id);
    addRunSession(
      model,
      ctx,
      {
        session_name: row.session_name,
        run_type: row.run_type,
        preferred_weekday: row.preferred_weekday,
        template: row.template,
        ...(row.placement === undefined
          ? {}
          : row.placement === "after_strength" && anchor !== undefined
            ? { placement: "after_strength" as const, after_session_id: anchor }
            : { placement: "own_day" as const }),
        ...(row.is_race === undefined ? {} : { is_race: row.is_race }),
      },
      options.asNewFamily ? ctx.id() : row.session_id,
    );
  }
  // Mobility routines travel with the version too, with the timing they were
  // computed with (no new computation: a copy is not a new choice).
  for (const row of (ctx.dataset.planMobilitySessions ?? [])
    .filter(
      (r) =>
        r.plan_version_id === source.plan_version_id && r.status === "active",
    )
    .sort(
      (a, b) =>
        a.session_order - b.session_order ||
        (a.session_id < b.session_id ? -1 : 1),
    )) {
    const anchor =
      row.after_session_id === null
        ? null
        : (strengthIds.get(row.after_session_id) ?? null);
    if (row.after_session_id !== null && anchor === null)
      throw fail(
        "VALIDATION_ERROR",
        `Die Mobility-Einheit "${row.session_name}" folgt einer Krafteinheit, die in dieser Version nicht mehr aktiv ist. Die Version kann so nicht als Grundlage dienen.`,
      );
    insertMobilitySession(
      model,
      ctx,
      {
        session_name: row.session_name,
        kind: row.kind,
        minutes: row.minutes,
        placement: row.placement,
        weekdays: [...row.weekdays],
        after_session_id: anchor,
        template: row.template,
      },
      options.asNewFamily ? ctx.id() : row.session_id,
    );
  }
  // Own cardio sessions travel with the version like the runs (AB-60).
  for (const row of (ctx.dataset.planCardioSessions ?? [])
    .filter(
      (r) =>
        r.plan_version_id === source.plan_version_id && r.status === "active",
    )
    .sort(
      (a, b) =>
        a.session_order - b.session_order ||
        (a.session_id < b.session_id ? -1 : 1),
    )) {
    const sessionId = options.asNewFamily ? ctx.id() : row.session_id;
    model.cardioSessions.set(sessionId, {
      original: null,
      current: ArnoldPlanCardioSessionSchema.parse({
        ...row,
        plan_cardio_session_id: ctx.id(),
        plan_version_id: model.plan.plan_version_id,
        session_id: sessionId,
        row_revision: 1,
      }),
    });
    model.cardioOrder.push(sessionId);
  }
  // Week scaffold and exceptions travel unchanged, in both routes: copying
  // is data care, not a rule (Handbuch 3.5, 4.6; OR-63). Within the family
  // every session keeps its id, so bindings and scopes still fit; an
  // exception that no longer fits becomes the hint `override_unused`. A new
  // family re-issues the session ids: it takes neither scaffold nor
  // exceptions and runs in analysis mode. `slot_id` comes with every
  // position (register field, `sessionInputsOf`).
  if (!options.asNewFamily)
    model.plan = ArnoldPlanVersionSchema.parse({
      ...model.plan,
      ...(source.week_scaffold ? { week_scaffold: source.week_scaffold } : {}),
      ...(source.overrides?.length ? { overrides: source.overrides } : {}),
    });
  return model;
}

/** The active sessions of a version, in display order, as reusable inputs. */
export function sessionInputsOf(
  dataset: ArnoldDataset,
  plan: ArnoldPlanVersion,
): [string, TrainingSessionInput][] {
  const rows = dataset.planItems.filter(
    (item) =>
      item.plan_version_id === plan.plan_version_id && item.status === "active",
  );
  const groups = new Map<string, ArnoldPlanItem[]>();
  for (const row of rows) {
    const bucket = groups.get(row.session_id);
    if (bucket) bucket.push(row);
    else groups.set(row.session_id, [row]);
  }
  return [...groups]
    .sort(
      ([, a], [, b]) =>
        a[0].session_order - b[0].session_order ||
        (a[0].session_id < b[0].session_id ? -1 : 1),
    )
    .map(([sessionId, items]) => [
      sessionId,
      {
        session_name: items[0].session_name,
        ...settingsOf(items[0]),
        exercises: [...items]
          .sort(
            (a, b) =>
              a.exercise_order - b.exercise_order ||
              (a.plan_item_id < b.plan_item_id ? -1 : 1),
          )
          .map((item) => ({
            exercise_id: item.exercise_id,
            ...duplicatedFields(item),
          })),
      },
    ]);
}

/** Builds a brand-new draft from a full proposal. */
export function buildNewPlan(
  ctx: EditContext,
  input: {
    name: string;
    split_key?: string;
    goal_key?: string;
    days_per_week?: number;
    sessions: readonly TrainingSessionInput[];
    plan_family_id?: string;
    explanation?: PlanExplanation;
    picks?: unknown;
    overrides?: unknown;
    profile_changes?: unknown;
  },
): DraftModel {
  // Planner v2 inputs (W1-03): not supported before W4-04. Refuse, never skip.
  if (input.picks || input.overrides || input.profile_changes)
    throw fail(
      "VALIDATION_ERROR",
      "Plätze (picks), Ausnahmen (overrides) und Profiländerungen (profile_changes) werden von diesem Server noch nicht unterstützt. Es wurde nichts gespeichert.",
    );
  const family = input.plan_family_id ?? ctx.id();
  if (
    input.plan_family_id &&
    !ctx.dataset.plans.some((p) => p.plan_family_id === family)
  )
    throw fail("PLAN_NOT_FOUND", "Diese Planfamilie existiert nicht.");
  const model = newModel(
    draftRow(ctx, {
      plan_version_id: ctx.id(),
      plan_family_id: family,
      version_no: nextVersionNo(ctx.dataset, family),
      name: input.name,
      split_key: input.split_key ?? null,
      goal_key: input.goal_key ?? null,
      days_per_week: input.days_per_week ?? null,
      explanation: input.explanation,
    }),
  );
  for (const session of input.sessions)
    addSession(model, ctx, session, ctx.id(), true);
  return model;
}
