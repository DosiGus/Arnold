import { isStrengthWorkout } from "../../shared/arnold-schema-v1.js";
import type {
  ArnoldDataset,
  ArnoldExercise,
  ArnoldPlanItem,
  ArnoldSet,
} from "../../shared/arnold-schema-v1.js";
import {
  PROGRESSION_HISTORY,
  recommendProgression,
  weightStep,
} from "../../analytics/progression.js";
import { starterExercise } from "../../shared/exercise-starter-catalog.js";
import { warmupSets } from "../../analytics/warmup.js";
import {
  changedTargets,
  positionDistance,
  countsForPosition,
  repsAtNewLoad,
  type PositionTargets,
} from "../../analytics/position-history.js";
import {
  ANCHOR_LIFTS,
  KNOWN_REPS_MAX,
  estimateStartLoad,
  startLoadFromHistory,
} from "../../analytics/start-load.js";
import { traitsOf } from "../../analytics/planner/exercise-traits.js";
import { checkTimezone } from "../plan/plan-under-check.js";
import { localDayOf } from "../reference-day.js";
import {
  isZeroExternalLoad,
  type ProposedExercise,
  type ProposedSet,
  type SessionProposal,
  type SetConventions,
} from "../../shared/workout-contract.js";

/**
 * What "so gemacht" saves for a plan session, per exercise:
 *
 *   1. Arnold's recommendation (src/analytics/progression.ts) built on the
 *      working sets of the last completed workouts with that exercise, when
 *      the plan gives a repetition range;
 *   2. else last time's working sets as they were;
 *   3. else the plan's own targets.
 *
 * An exercise that stands in the plan twice with different repetition ranges
 * has one history per position (src/analytics/position-history.ts), so the
 * light day never takes the heavy day's weight. A position without a history
 * of its own starts with the plan's weight, else with what the user's sets of
 * the other position say about its range, else the weight is asked for.
 *
 * A weight or hold time the user changed in the plan since the position was
 * last trained applies the next time; from then on the progression goes on.
 *
 * The plan sets the number of sets: after a shortened or lighter session, or
 * after the plan gained or lost a set, the proposal has the plan's count
 * again (a missing set repeats the last one).
 *
 * A position with the scheme `top_backoff` has a heavy first set and lighter
 * sets after it: where the sets still share one weight, the sets after the
 * first go about 10 % lighter. From then on the history carries the two
 * weights and the progression moves both.
 *
 * The exercise a session is built around (role `main`, or the first position
 * of a plan without roles) gets warm-up sets (src/analytics/warmup.ts). They
 * are shown, never stored.
 *
 * Jumps and throws (kind `plyometric`) are never stepped up and get no
 * warm-up ramp: there quality counts, not more repetitions or weight. They
 * keep last time's values, else the plan's.
 *
 * In a lighter week (an adjustment for a while marked `lighter`) nothing is
 * stepped up: the weight of the last normal session, repetitions at the
 * bottom of the range, the fewer sets of that week. Sessions trained in a
 * lighter week are never what a later recommendation builds on.
 *
 * Nothing is guessed: a missing weight or repetition count stays missing and
 * the exercise is marked, so the user (or the chat) fills it in first.
 *
 * The card shows exactly this, and `log_workout` builds its sets from the same
 * function, so what the user saw is what is saved.
 */

type Data = Pick<
  ArnoldDataset,
  "workouts" | "sets" | "exercises" | "planItems"
> &
  Partial<Pick<ArnoldDataset, "planAdjustments" | "plans">>;

/** The temporary plan versions that are lighter weeks. */
function lighterVersions(data: Data): Set<string> {
  return new Set(
    (data.planAdjustments ?? [])
      .filter((a) => a.lighter === true)
      .map((a) => a.plan_version_id),
  );
}

/**
 * True for a hold exercise (plank, wall sit): the plan item gives a hold time,
 * or the exercise is measured in seconds (`traitsOf(...).measure`). Such sets
 * are saved with `reps = 0` and `duration_s`. An own exercise is a hold
 * through its plan item or as the movement `hold`.
 */
export function isHoldExercise(
  exercise: Pick<ArnoldExercise, "exercise_id" | "family_key">,
  item?: Pick<ArnoldPlanItem, "target_seconds"> &
    Partial<Pick<ArnoldPlanItem, "rep_min" | "rep_max">>,
): boolean {
  if (item?.target_seconds !== undefined) return true;
  // "hold" may be free text of an older own exercise: a position that counts
  // repetitions decides. (On a catalog hold, reps mean seconds, as ever.)
  if (
    (item?.rep_min != null || item?.rep_max != null) &&
    starterExercise(exercise.exercise_id) === undefined
  )
    return false;
  return (
    traitsOf({
      exercise_id: exercise.exercise_id,
      name_de: "",
      status: "active",
      family_key: exercise.family_key,
      muscle_group: "",
      primary_muscles: [],
      secondary_muscles: [],
      mechanic: null,
      kind: null,
      level: null,
      needs: [],
      default_execution_mode: null,
    }).measure === "seconds"
  );
}

/**
 * An own exercise as its logged sets count it: with repetitions logged, the
 * family "hold" was only a word (older versions took any text there).
 */
export function asCounted<
  E extends Pick<ArnoldExercise, "exercise_id" | "family_key">,
>(data: Pick<ArnoldDataset, "sets">, exercise: E): E {
  return exercise.family_key === "hold" &&
    starterExercise(exercise.exercise_id) === undefined &&
    data.sets.some(
      (s) =>
        s.exercise_id === exercise.exercise_id &&
        s.status === "active" &&
        s.reps > 0,
    )
    ? { ...exercise, family_key: "" }
    : exercise;
}

/**
 * A set of a hold exercise as it is saved: the seconds in `duration_s`,
 * `reps` 0. A set that carries only `reps` (an old watch, or a chat that
 * says "45") means seconds: they move to `duration_s` (3600 at most).
 */
export function asHoldSet<T extends { reps: number; duration_s?: number }>(
  set: T,
): T {
  const seconds =
    set.duration_s ?? (set.reps > 0 ? Math.min(set.reps, 3600) : undefined);
  const { duration_s: _drop, ...rest } = set;
  return {
    ...rest,
    reps: 0,
    ...(seconds !== undefined ? { duration_s: seconds } : {}),
  } as T;
}

/** Sets after the heavy first one are about this share of its weight. */
export const BACKOFF_FACTOR = 0.9;

const round2 = (value: number) => Math.round(value * 100) / 100;

/**
 * `sets` as a heavy first set and lighter ones after it. Only where every
 * set still has the same known weight: sets that already differ (the user's
 * own weights, or the scheme from last time) stay as they are.
 */
export function withBackoff(
  sets: ProposedSet[],
  conventions: SetConventions,
  step: number,
): ProposedSet[] {
  const perSet = sidesFor(conventions.execution_mode).length;
  const load = sets[0]?.load_kg;
  if (
    conventions.load_basis === "bodyweight_only" ||
    conventions.load_basis === "assistance" ||
    load === null ||
    load === undefined ||
    !(load > 0) ||
    !(step > 0) ||
    sets.length <= perSet ||
    sets.some((s) => s.load_kg !== load)
  )
    return sets;
  let lighter = round2(Math.round((load * BACKOFF_FACTOR) / step) * step);
  if (lighter >= load) lighter = round2(load - step);
  if (lighter <= 0) return sets;
  return sets.map((s, i) => (i < perSet ? s : { ...s, load_kg: lighter }));
}

/**
 * `sets` with the plan's number of sets: cut after the last planned set, or
 * filled up by repeating the last set (every side of it). Unchanged when the
 * plan states no number.
 */
export function withPlannedSets(
  sets: ProposedSet[],
  targetSets: number | null | undefined,
  execution: SetConventions["execution_mode"],
): ProposedSet[] {
  const perSet = sidesFor(execution).length;
  if (!targetSets || !sets.length || sets.length % perSet !== 0) return sets;
  const wanted = targetSets * perSet;
  if (sets.length >= wanted) return sets.slice(0, wanted);
  const lastSet = sets.slice(-perSet);
  const filled = [...sets];
  while (filled.length < wanted) filled.push(...lastSet.map((s) => ({ ...s })));
  return filled;
}

export interface ProposalOptions {
  /** Only workouts on or before this calendar day. */
  before?: string;
  /** Only workouts on or after this calendar day. */
  from?: string;
  /** Leave out this workout, the one being replaced. */
  excludeWorkoutId?: string;
  /** false: last time's values as they were, without a recommendation. */
  progression?: boolean;
  /** Only workouts recorded by this instant (UTC). */
  recordedBy?: string;
  /** Only sets that count for this position of a plan. */
  position?: ArnoldPlanItem;
}

/** The conventions of a set come from the plan item, else from the exercise. */
export function conventionsFor(
  exercise: ArnoldExercise,
  item?: ArnoldPlanItem,
): SetConventions {
  const execution_mode =
    item?.target_execution_mode ?? exercise.default_execution_mode;
  return {
    load_basis: item?.target_load_basis ?? exercise.default_load_basis,
    execution_mode,
    implement_count:
      item?.target_implement_count ?? exercise.default_implement_count,
    reps_basis: execution_mode === "unilateral" ? "per_side" : "total",
  };
}

/** Sides one planned set is logged as. */
export function sidesFor(
  execution: SetConventions["execution_mode"],
): ArnoldSet["side"][] {
  if (execution === "unilateral") return ["left", "right"];
  if (execution === "alternating") return ["alternating"];
  return ["both"];
}

/** Completed workouts, newest first; the same day falls back to creation. */
function completedNewestFirst(data: Data, before?: string, from?: string) {
  return data.workouts
    .filter(
      (w) =>
        w.status === "completed" &&
        isStrengthWorkout(w) &&
        (before === undefined || w.workout_date_local <= before) &&
        (from === undefined || w.workout_date_local >= from),
    )
    .sort(
      (a, b) =>
        b.workout_date_local.localeCompare(a.workout_date_local) ||
        (b.ended_at_utc ?? b.created_at_utc).localeCompare(
          a.ended_at_utc ?? a.created_at_utc,
        ),
    );
}

/**
 * Every position of an exercise in a plan version. An adjustment for a while
 * may hold only some of the days, so the others of its plan count as well.
 */
function positionsOf(
  data: Data,
  items: readonly ArnoldPlanItem[],
  versionId: string,
): ArnoldPlanItem[] {
  const own = items.filter(
    (i) => i.plan_version_id === versionId && i.status === "active",
  );
  const base = (data.planAdjustments ?? []).find(
    (a) => a.plan_version_id === versionId,
  )?.base_plan_version_id;
  if (base === undefined) return own;
  const sessions = new Set(own.map((i) => i.session_id));
  return [
    ...own,
    ...items.filter(
      (i) =>
        i.plan_version_id === base &&
        i.status === "active" &&
        !sessions.has(i.session_id),
    ),
  ];
}

/** Sets outside a position: what they were for is what was done. */
const asDone = (sets: readonly ArnoldSet[]): PositionTargets => {
  const reps = sets.map((s) => s.reps);
  const held = Math.max(...sets.map((s) => s.duration_s ?? 0));
  return {
    session_id: null,
    rep_min: Math.min(...reps),
    rep_max: Math.max(...reps),
    ...(held > 0 ? { target_seconds: held } : {}),
  };
};

/** Which sets of one past workout count for `position`. */
export function setsForPosition(
  data: Data,
  position: ArnoldPlanItem,
): (sets: ArnoldSet[]) => ArnoldSet[] {
  const items = data.planItems.filter(
    (i) => i.exercise_id === position.exercise_id,
  );
  const byId = new Map(items.map((i) => [i.plan_item_id, i]));
  const now = positionsOf(data, items, position.plan_version_id).filter(
    (i) => i.plan_item_id !== position.plan_item_id,
  );
  const then = new Map<string, ArnoldPlanItem[]>();
  const thenOf = (versionId: string) => {
    if (!then.has(versionId))
      then.set(versionId, positionsOf(data, items, versionId));
    return then.get(versionId)!;
  };
  return (sets) => {
    const parts = new Map<ArnoldPlanItem | undefined, ArnoldSet[]>();
    for (const set of sets) {
      const item = set.plan_item_id ? byId.get(set.plan_item_id) : undefined;
      parts.set(item, [...(parts.get(item) ?? []), set]);
    }
    const counted = new Set(
      [...parts].flatMap(([item, part]) =>
        countsForPosition(
          position,
          item ?? asDone(part),
          now,
          item ? thenOf(item.plan_version_id) : [],
        )
          ? part
          : [],
      ),
    );
    return sets.filter((s) => counted.has(s));
  };
}

/**
 * The working sets of the newest completed workouts that have this exercise,
 * newest first, at most `limit` of them. A set with 0 kg on a barbell,
 * dumbbell or machine says nothing about the weight and is left out, so no
 * proposal ever repeats it. With `position`, only the sets that count for it.
 */
export function pastSessions(
  data: Data,
  exerciseId: string,
  options: ProposalOptions = {},
  limit = 1,
): { date: string; sets: ArnoldSet[]; lighter: boolean }[] {
  const found: { date: string; sets: ArnoldSet[]; lighter: boolean }[] = [];
  const lighter = lighterVersions(data);
  const counting = options.position
    ? setsForPosition(data, options.position)
    : (sets: ArnoldSet[]) => sets;
  const byWorkout = new Map<string, ArnoldSet[]>();
  for (const s of data.sets)
    if (
      s.exercise_id === exerciseId &&
      s.status === "active" &&
      s.set_type === "working" &&
      !isZeroExternalLoad(s)
    )
      byWorkout.set(s.workout_id, [...(byWorkout.get(s.workout_id) ?? []), s]);
  for (const workout of completedNewestFirst(
    data,
    options.before,
    options.from,
  )) {
    if (found.length >= limit) break;
    if (workout.workout_id === options.excludeWorkoutId) continue;
    if (options.recordedBy && workout.created_at_utc > options.recordedBy)
      continue;
    const done = (byWorkout.get(workout.workout_id) ?? []).sort(
      (a, b) => a.set_number - b.set_number,
    );
    const sets = done.length ? counting(done) : done;
    if (sets.length)
      found.push({
        date: workout.workout_date_local,
        sets,
        lighter:
          workout.plan_version_id !== null &&
          lighter.has(workout.plan_version_id),
      });
  }
  return found;
}

/**
 * When the targets of a version were settled: a plan with its activation, an
 * adjustment for a while when it was made (a copy of the plan of that moment,
 * also when it is confirmed or shown as the active plan later).
 */
function wordingTime(data: Data, versionId: string): string {
  const plan = data.plans?.find((p) => p.plan_version_id === versionId);
  const copy = (data.planAdjustments ?? []).some(
    (a) => a.plan_version_id === versionId,
  );
  return (copy ? null : plan?.activated_at_utc) ?? plan?.created_at_utc ?? "";
}

/**
 * What Arnold would have filled into this open position from the training
 * recorded by then: when the first draft with today's weight was made, and
 * after every training until its version applied. A training recorded later
 * cannot have been known. `after` is the wording that still had no weight.
 */
function filledLoads(
  data: Data,
  item: ArnoldPlanItem,
  after: string,
  until: string,
): (number | null)[] {
  const versions = new Set(
    data.planItems
      .filter(
        (i) =>
          i.session_id === item.session_id &&
          i.exercise_id === item.exercise_id &&
          i.target_load_kg === item.target_load_kg &&
          wordingTime(data, i.plan_version_id) > after,
      )
      .map((i) => i.plan_version_id),
  );
  const drafted = (data.plans ?? [])
    .filter((p) => versions.has(p.plan_version_id))
    .map((p) => p.created_at_utc)
    .sort()[0];
  if (drafted === undefined) return [null];
  const zone = checkTimezone(data);
  const moments = data.workouts
    .map((w) => w.created_at_utc)
    .filter((at) => at > drafted && at <= until);
  return [...new Set([drafted, ...moments])].map((at) =>
    startLoadFromHistory({
      sessions: pastSessions(
        data,
        item.exercise_id,
        { recordedBy: at },
        Number.MAX_SAFE_INTEGER,
      ),
      position: item,
      today: localDayOf(new Date(at), zone),
    }),
  );
}

/**
 * The position a rebuilt plan took this weight from: in the plan in force when
 * it was drafted, the nearest position of the exercise with the same weight.
 * A rebuild gives every session a new id, so the session does not tell.
 */
function takenOverFrom(
  data: Data,
  item: ArnoldPlanItem,
): ArnoldPlanItem | undefined {
  if (item.target_load_kg === null) return undefined;
  const plans = data.plans ?? [];
  const drafted = plans.find(
    (p) => p.plan_version_id === item.plan_version_id,
  )?.created_at_utc;
  if (drafted === undefined) return undefined;
  const source = plans
    .filter(
      (p) =>
        p.plan_version_id !== item.plan_version_id &&
        p.status !== "temporary" &&
        p.activated_at_utc !== null &&
        p.activated_at_utc < drafted &&
        (p.retired_at_utc === null || p.retired_at_utc >= drafted),
    )
    .sort((a, b) => (a.activated_at_utc! < b.activated_at_utc! ? 1 : -1))[0];
  return data.planItems
    .filter(
      (i) =>
        i.plan_version_id === source?.plan_version_id &&
        i.exercise_id === item.exercise_id &&
        i.status === "active" &&
        i.session_id !== item.session_id &&
        i.target_load_kg === item.target_load_kg,
    )
    .sort((a, b) => positionDistance(a, item) - positionDistance(b, item))[0];
}

/**
 * The weight or hold time the user changed in the plan since `item` was last
 * trained (`changedTargets`); empty when there is none, or when the last
 * session already had it.
 */
function changedSince(
  data: Data,
  item: ArnoldPlanItem,
  last: { sets: ArnoldSet[] },
  options: ProposalOptions,
): { load_kg?: number; seconds?: number } {
  const items = new Map(
    data.planItems
      .filter((i) => i.exercise_id === item.exercise_id)
      .map((i) => [i.plan_item_id, i]),
  );
  const positionOf = (sets: readonly ArnoldSet[], sessionId?: string) =>
    sets
      .map((s) => (s.plan_item_id ? items.get(s.plan_item_id) : undefined))
      .find((i) => i && (sessionId ?? i.session_id) === i.session_id);
  const every = pastSessions(
    data,
    item.exercise_id,
    { ...options, position: undefined },
    Number.MAX_SAFE_INTEGER,
  );
  // The latest wording of the position that was trained. An adjustment made
  // before a plan change keeps the old wording, so the day of the training
  // does not tell. A lighter week holds the weights back: it does not try the
  // new one.
  const wordedAt = (i: ArnoldPlanItem) => wordingTime(data, i.plan_version_id);
  const trained = every
    .filter((s) => !s.lighter)
    .flatMap((s) => positionOf(s.sets, item.session_id) ?? [])
    .reduce<ArnoldPlanItem | undefined>(
      (a, b) => (a && wordedAt(a) >= wordedAt(b) ? a : b),
      undefined,
    );
  // Never trained in this session: compare with the first wording. The same
  // weight still counts if a rebuilt plan took it over before it was trained.
  const first = trained
    ? undefined
    : [...items.values()]
        .filter((i) => i.session_id === item.session_id)
        .reduce((a, b) => (wordedAt(b) < wordedAt(a) ? b : a), item);
  if (first && first.target_load_kg === item.target_load_kg) {
    const source = takenOverFrom(data, first);
    if (!source) return {};
    const { load_kg } = changedSince(data, source, last, options);
    return load_kg === undefined ? {} : { load_kg };
  }
  const before = trained ?? first;
  if (
    !before ||
    before.plan_version_id === item.plan_version_id ||
    wordedAt(item) <= wordedAt(before)
  )
    return {};
  const changed = changedTargets(item, before, () =>
    filledLoads(data, item, wordedAt(before), wordedAt(item)),
  );
  // Trained already: with this weight, or at the position's twin that got
  // the same change.
  const twin = positionOf(last.sets);
  if (
    changed.load_kg !== undefined &&
    (last.sets.some((s) => s.load_kg === changed.load_kg) ||
      twin?.target_load_kg === changed.load_kg)
  )
    delete changed.load_kg;
  if (
    changed.seconds !== undefined &&
    (last.sets.some((s) => s.duration_s === changed.seconds) ||
      twin?.target_seconds === changed.seconds)
  )
    delete changed.seconds;
  return changed;
}

/**
 * A weight for a position that was never trained, from the user's sets of the
 * exercise at another position: what already reached its range, else the
 * conversion of the start weights. Null: unknown, so the user is asked.
 */
function loadFromOtherPosition(
  data: Data,
  exercise: ArnoldExercise,
  item: ArnoldPlanItem,
  conventions: SetConventions,
  options: ProposalOptions,
): number | null {
  const sessions = pastSessions(
    data,
    exercise.exercise_id,
    { ...options, position: undefined },
    PROGRESSION_HISTORY,
  );
  const newest = sessions.find((s) => !s.lighter);
  if (!newest) return null;
  const reached = startLoadFromHistory({
    sessions,
    position: {
      rep_min: item.rep_min,
      rep_max: item.rep_max,
      target_seconds: item.target_seconds,
      target_load_basis: conventions.load_basis,
      target_execution_mode: conventions.execution_mode,
      target_implement_count: conventions.implement_count,
    },
    today: newest.date,
  });
  if (reached !== null) return reached;
  const anchor = ANCHOR_LIFTS.find((id) => id === exercise.exercise_id);
  const top = item.rep_max ?? item.rep_min;
  if (!anchor || top === null) return null;
  const known = newest.sets
    .filter(
      (s) =>
        s.load_kg !== null &&
        s.reps > 0 &&
        s.reps <= KNOWN_REPS_MAX &&
        s.load_basis === exercise.default_load_basis &&
        s.load_basis === conventions.load_basis &&
        s.execution_mode === conventions.execution_mode &&
        s.implement_count === conventions.implement_count,
    )
    .sort((a, b) => b.load_kg! - a.load_kg! || b.reps - a.reps)[0];
  return known
    ? estimateStartLoad({
        exercise_id: anchor,
        reps: top,
        known: { [anchor]: { kg: known.load_kg!, reps: known.reps } },
      })
    : null;
}

/** Same load basis, execution and implements: the sets measure the same thing. */
const sameMeasure = (a: ArnoldSet, b: ArnoldSet) =>
  a.load_basis === b.load_basis &&
  a.execution_mode === b.execution_mode &&
  a.implement_count === b.implement_count &&
  a.reps_basis === b.reps_basis;

const bodyweight = (c: SetConventions) => c.load_basis === "bodyweight_only";

/**
 * The effort of a session with one exercise: the repetitions in reserve of
 * its last working set that carries one (the lower of two sides). Null when
 * the user reported none; never assumed.
 */
export function reportedEffort(
  sets: readonly Pick<ArnoldSet, "set_number" | "rir">[],
): number | null {
  const rated = sets.filter((s) => s.rir !== null);
  if (!rated.length) return null;
  const lastNumber = Math.max(...rated.map((s) => s.set_number));
  return Math.min(
    ...rated.filter((s) => s.set_number === lastNumber).map((s) => s.rir!),
  );
}

/**
 * One exercise of the proposal. With history the last sets are copied (with
 * their own conventions); otherwise the plan target is expanded into sets.
 */
export function proposeExercise(
  data: Data,
  exercise: ArnoldExercise,
  item: ArnoldPlanItem | undefined,
  options: ProposalOptions = {},
): ProposedExercise {
  const all = pastSessions(
    data,
    exercise.exercise_id,
    { ...options, position: item },
    PROGRESSION_HISTORY,
  );
  // Never build on a lighter week: without a normal session the plan's own
  // targets apply, as if the exercise had not been trained yet.
  const last = all.find((s) => !s.lighter);
  const lighterWeek =
    item !== undefined && lighterVersions(data).has(item.plan_version_id);
  const hold = isHoldExercise(asCounted(data, exercise), item);
  const base = {
    plan_item_id: item?.plan_item_id ?? null,
    exercise_id: exercise.exercise_id,
    exercise_name: exercise.name_de,
    target_sets: item?.target_sets ?? null,
    rep_min: item?.rep_min ?? null,
    rep_max: item?.rep_max ?? null,
    ...(item?.target_seconds !== undefined
      ? { target_seconds: item.target_seconds }
      : {}),
    ...(item?.target_rir !== undefined ? { target_rir: item.target_rir } : {}),
    ...(item?.set_scheme !== undefined ? { set_scheme: item.set_scheme } : {}),
    ...(lighterWeek ? { lighter: true as const } : {}),
  };
  // The exercise the session is built around warms up with a short ramp.
  const plyometric = exercise.kind === "plyometric";
  const rampUp =
    item !== undefined &&
    !plyometric &&
    !hold &&
    (item.exercise_role === "main" ||
      (item.exercise_role === undefined &&
        item.exercise_order ===
          Math.min(
            ...data.planItems
              .filter(
                (i) =>
                  i.plan_version_id === item.plan_version_id &&
                  i.session_id === item.session_id &&
                  i.status === "active",
              )
              .map((i) => i.exercise_order),
          )));
  const step = (conventions: SetConventions) =>
    weightStep(exercise.equipment, conventions.load_basis);
  /** Scheme and set count of the plan, then the warm-up for the result. */
  const finish = (sets: ProposedSet[], conventions: SetConventions) => {
    const built = withPlannedSets(
      item?.set_scheme === "top_backoff"
        ? withBackoff(sets, conventions, step(conventions))
        : sets,
      item?.target_sets,
      conventions.execution_mode,
    );
    const warmup =
      rampUp && built.length
        ? warmupSets({
            load_kg: built[0].load_kg,
            reps: built[0].reps,
            load_basis: conventions.load_basis,
            step_kg: step(conventions),
          })
        : [];
    return { sets: built, ...(warmup.length ? { warmup } : {}) };
  };
  if (last) {
    const first = last.sets[0];
    const conventions: SetConventions = {
      load_basis: first.load_basis,
      execution_mode: first.execution_mode,
      implement_count: first.implement_count,
      reps_basis: first.reps_basis,
    };
    const proposedFrom = (s: ArnoldSet): ProposedSet => {
      const set: ProposedSet = {
        reps: s.reps,
        load_kg: bodyweight(conventions) ? null : s.load_kg,
        side: s.side,
        ...(s.duration_s !== undefined ? { duration_s: s.duration_s } : {}),
      };
      return hold ? asHoldSet(set) : set;
    };
    const lastSets: ProposedSet[] = last.sets.map(proposedFrom);
    // Only sessions measured like the last one: a switch from dumbbells to
    // the barbell, or from both sides to one, starts the history anew.
    const comparable: {
      date: string;
      sets: ProposedSet[];
      effort_rir: number | null;
      lighter: boolean;
    }[] = [];
    for (const session of all) {
      if (session.lighter) {
        comparable.push({
          date: session.date,
          sets: [],
          effort_rir: null,
          lighter: true,
        });
        continue;
      }
      if (!session.sets.every((s) => sameMeasure(s, first))) break;
      comparable.push({
        date: session.date,
        lighter: false,
        effort_rir: reportedEffort(session.sets),
        sets: session.sets.map(proposedFrom),
      });
    }
    const planned = (sets: ProposedSet[]) => finish(sets, conventions);
    // The user set another weight or hold time since: that applies once.
    const changed =
      item && options.progression !== false
        ? changedSince(data, item, last, options)
        : {};
    // A lighter week: last time's weight, at most the bottom of the range. A
    // change that makes it easier counts; a harder one waits for the first
    // normal session.
    if (lighterWeek) {
      const bottom = item!.rep_min ?? item!.rep_max;
      const stated = conventionsFor(exercise, item);
      const load =
        stated.load_basis === conventions.load_basis &&
        stated.execution_mode === conventions.execution_mode &&
        stated.implement_count === conventions.implement_count
          ? changed.load_kg
          : undefined;
      const easier =
        conventions.load_basis === "assistance" ? Math.max : Math.min;
      const sets = lastSets.map((s): ProposedSet => ({
        ...s,
        reps: bottom ? Math.min(s.reps, bottom) : s.reps,
        ...(load !== undefined && s.load_kg !== null
          ? { load_kg: easier(s.load_kg, load) }
          : {}),
        ...(changed.seconds !== undefined && s.duration_s !== undefined
          ? { duration_s: Math.min(s.duration_s, changed.seconds) }
          : {}),
      }));
      const eased = sets.some(
        (s, i) =>
          s.load_kg !== lastSets[i]!.load_kg ||
          s.duration_s !== lastSets[i]!.duration_s,
      );
      return {
        ...base,
        conventions,
        ...planned(sets),
        source: eased ? "plan" : "last_time",
        last_date: last.date,
        missing: [],
      };
    }
    if (item && changed.load_kg !== undefined) {
      const stated = conventionsFor(exercise, item);
      const loads = last.sets.flatMap((s) =>
        s.load_kg === null ? [] : [s.load_kg],
      );
      const harder =
        stated.load_basis !== conventions.load_basis || !loads.length
          ? true
          : stated.load_basis === "assistance"
            ? changed.load_kg < Math.min(...loads)
            : changed.load_kg > Math.max(...loads);
      const reps = repsAtNewLoad({
        rep_min: item.rep_min,
        rep_max: item.rep_max,
        last_reps: Math.min(...last.sets.map((s) => s.reps)),
        harder,
      });
      const seconds = changed.seconds ?? first.duration_s;
      const sides = sidesFor(stated.execution_mode);
      const count =
        item.target_sets ??
        Math.ceil(
          last.sets.length / sidesFor(conventions.execution_mode).length,
        );
      return {
        ...base,
        conventions: stated,
        ...finish(
          Array.from({ length: count }, () =>
            sides.map((side): ProposedSet => ({
              reps: hold ? 0 : (reps ?? 0),
              load_kg: changed.load_kg!,
              side,
              ...(hold && seconds !== undefined ? { duration_s: seconds } : {}),
            })),
          ).flat(),
          stated,
        ),
        source: "plan",
        last_date: last.date,
        missing: [],
      };
    }
    if (hold && changed.seconds !== undefined)
      return {
        ...base,
        conventions,
        ...planned(
          lastSets.map((s) => ({ ...s, duration_s: changed.seconds! })),
        ),
        source: "plan",
        last_date: last.date,
        missing: [],
      };
    // The first normal session is the last one, so it holds lastSets' values.
    const next =
      item && options.progression !== false && !plyometric && !hold
        ? recommendProgression({
            sessions: comparable,
            load_basis: conventions.load_basis,
            rep_min: item.rep_min,
            rep_max: item.rep_max,
            step_kg: step(conventions),
            target_rir: item.target_rir ?? null,
          })
        : undefined;
    if (next?.status === "recommended")
      return {
        ...base,
        conventions,
        ...planned(next.sets),
        source: "progression",
        last_date: last.date,
        progression: next.progression,
        missing: [],
      };
    return {
      ...base,
      conventions,
      ...planned(lastSets),
      source: "last_time",
      last_date: last.date,
      missing: [],
    };
  }
  const conventions = conventionsFor(exercise, item);
  // A hold exercise counts seconds: no repetitions, the plan's hold time.
  const seconds = hold ? (item?.target_seconds ?? null) : null;
  const reps = hold ? seconds : (item?.rep_max ?? item?.rep_min ?? null);
  const count = item?.target_sets ?? null;
  const load =
    bodyweight(conventions) ||
    isZeroExternalLoad({
      load_kg: item?.target_load_kg,
      load_basis: conventions.load_basis,
    })
      ? null
      : (item?.target_load_kg ??
        (item
          ? loadFromOtherPosition(data, exercise, item, conventions, options)
          : null));
  const missing: ProposedExercise["missing"] = [];
  if (count === null) missing.push("sets");
  if (reps === null) missing.push("reps");
  if (!bodyweight(conventions) && load === null) missing.push("load");
  const sets: ProposedSet[] = [];
  for (let n = 0; n < (count ?? 0); n++)
    for (const side of sidesFor(conventions.execution_mode))
      sets.push(
        hold
          ? {
              reps: 0,
              load_kg: load,
              side,
              ...(seconds !== null ? { duration_s: seconds } : {}),
            }
          : { reps: reps ?? 0, load_kg: load, side },
      );
  return {
    ...base,
    conventions,
    ...(missing.length ? { sets } : finish(sets, conventions)),
    source: "plan",
    last_date: null,
    missing,
  };
}

/** The active plan items of one session, in plan order. */
export function sessionItems(
  data: Pick<ArnoldDataset, "planItems">,
  planVersionId: string,
  sessionId: string,
) {
  return data.planItems
    .filter(
      (i) =>
        i.plan_version_id === planVersionId &&
        i.session_id === sessionId &&
        i.status === "active",
    )
    .sort((a, b) => a.exercise_order - b.exercise_order);
}

/** The proposal for one session of a plan version. */
export function proposeSession(
  data: Data,
  planVersionId: string,
  sessionId: string,
  options: ProposalOptions = {},
): SessionProposal | undefined {
  const items = sessionItems(data, planVersionId, sessionId);
  if (!items.length) return undefined;
  const exercises = new Map(data.exercises.map((e) => [e.exercise_id, e]));
  return {
    plan_version_id: planVersionId,
    session_id: sessionId,
    session_name: items[0].session_name,
    session_order: items[0].session_order,
    exercises: items.flatMap((item) => {
      const exercise = exercises.get(item.exercise_id);
      return exercise ? [proposeExercise(data, exercise, item, options)] : [];
    }),
  };
}

/** Proposals for every session of the active plan, in session order. */
export function proposeActivePlan(
  data: Pick<
    ArnoldDataset,
    "workouts" | "sets" | "exercises" | "planItems" | "plans"
  >,
  before?: string,
): SessionProposal[] {
  const active = data.plans.find((p) => p.status === "active");
  if (!active) return [];
  const sessions = [
    ...new Map(
      data.planItems
        .filter(
          (i) =>
            i.plan_version_id === active.plan_version_id &&
            i.status === "active",
        )
        .map((i) => [i.session_id, i.session_order] as const),
    ),
  ].sort((a, b) => a[1] - b[1]);
  return sessions.flatMap(([sessionId]) => {
    const proposal = proposeSession(data, active.plan_version_id, sessionId, {
      before,
    });
    return proposal ? [proposal] : [];
  });
}
