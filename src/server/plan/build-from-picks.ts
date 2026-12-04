/**
 * The whole plan from a stored scaffold and the model's picks (ARN-WP W3-06,
 * Handbuch 4.6 "Schreiben").
 *
 * Every place of the template gets the picked exercise, else its first
 * candidate. Every position carries its `slot_id`. Runs keep `placement` and
 * `is_race`, own cardio sessions and mobility come from the scaffold, and so
 * do the weekdays. A pick outside the candidates is taken as it is: the
 * check (`evaluatePlan`, W3) decides about it, not this builder. Picks it
 * cannot take as they are (unknown place, twice, on a place without sets,
 * other measure) are listed, never dropped silently (OR-59). Pure; no
 * storage access. `createFromScaffold` (W3-07a) writes the result.
 */
import { candidatesFor } from "../../analytics/planner/candidates.js";
import { traitsOf } from "../../analytics/planner/exercise-traits.js";
import { RUN_TYPE_NAMES } from "../../analytics/running/catalog.js";
import type {
  CardioSlot,
  IsoWeekday,
  MobilitySlot,
  PlannerExercise,
  SessionSlot,
  SlotPick,
  StrengthRunnerSlotType,
} from "../../analytics/planner/types.js";
import type { PlannedExerciseInput } from "../../shared/plan-contract.js";
import type { RunType } from "../../shared/run-contract.js";
import type { PlannedScaffold } from "./scaffold.js";

/** One position of a strength session, bound to its place. */
export type BuiltExercise = PlannedExerciseInput & {
  exercise_order: number;
  slot_id: string;
};

export interface BuiltStrengthSession {
  session_key: string;
  session_name: string;
  session_order: number;
  preferred_weekday: IsoWeekday | null;
  cardio_finisher_min: number | null;
  exercises: BuiltExercise[];
}

export interface BuiltRunSession {
  run_slot_id: string;
  session_name: string;
  session_order: number;
  run_type: RunType;
  preferred_weekday: IsoWeekday | null;
  placement: "own_day" | "after_strength";
  /** The strength session the run follows (`after_strength` only). */
  after_session_key: string | null;
  is_race: boolean;
  long: boolean;
  counts_as_hard: boolean;
  /** Minutes of the standard week. */
  minutes: number;
  minutes_range: [number, number];
}

export interface BuiltCardioSession {
  cardio_slot_id: string;
  session_name: string;
  session_order: number;
  preferred_weekday: IsoWeekday | null;
  minutes: number;
  intensity: CardioSlot["intensity"];
  modality: CardioSlot["modality"];
}

export interface BuiltMobilitySession {
  mobility_slot_id: string;
  kind: MobilitySlot["kind"];
  session_name: string;
  session_order: number;
  weekdays: IsoWeekday[];
  minutes: number;
  /** The strength session it follows (`after_strength` only). */
  after_session_key: string | null;
  before: MobilitySlot["before"];
  areas: string[];
  pre_training: boolean;
  require_feet: boolean;
  require_runner_type_7: boolean;
}

/** Input of `createFromScaffold` (Handbuch 4.6): the plan the picks make. */
export interface BuiltPlan {
  strength: BuiltStrengthSession[];
  runs: BuiltRunSession[];
  cardio: BuiltCardioSession[];
  mobility: BuiltMobilitySession[];
  /** Places without a pick and without a candidate (the check reports them). */
  unfilled_slot_ids: string[];
  /** Picks naming a place this scaffold does not have; not built in. */
  unknown_pick_slot_ids: string[];
  /**
   * OR-59 Nr. 2: places picked more than once (the first pick counts) and
   * picks on a place the week gives no sets (not built in), each reported
   * instead of being dropped silently.
   */
  duplicate_pick_slot_ids: string[];
  zero_set_pick_slot_ids: string[];
  /**
   * OR-59 Nr. 1: places where the picked exercise is measured differently
   * from the place (seconds against repetitions) or the pick states the
   * other measure. The exercise's measure wins where it has a target, else
   * the place's (B-03); the place is reported either way.
   */
  measure_mismatch_slot_ids: string[];
}

const MODALITY_NAME: Record<CardioSlot["modality"], string> = {
  bike: "Rad",
  cross_trainer: "Crosstrainer",
  rowing: "Rudern",
  walking: "Gehen",
  other: "Cardio",
};
const INTENSITY_NAME: Record<CardioSlot["intensity"], string> = {
  easy: "locker",
  moderate: "mittel",
  hard: "hart",
};
const MOBILITY_NAME: Record<MobilitySlot["kind"], string> = {
  morning: "Morgenroutine",
  session: "Mobility-Einheit",
  after_strength: "Mobility nach dem Krafttraining",
  warmup: "Mobility zum Aufwärmen",
};

const WEEKDAY_NAME = [
  "Montag",
  "Dienstag",
  "Mittwoch",
  "Donnerstag",
  "Freitag",
  "Samstag",
  "Sonntag",
] as const;

/** Names compared the way the plan edits compare them (C1 8 Nr. 13). */
const nameKey = (value: string) =>
  value
    .normalize("NFKD")
    .replace(/\p{M}/gu, "")
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]/gu, "");

/**
 * B-01 (W3-09a): strength, run and cardio units share one name space, and
 * the server numbers no names in route v2. A name that more than one unit
 * would carry gets the unit's weekday ("Drücken (Montag)", "Lockerer Lauf
 * (Samstag)"), never a number or letter. A unit without a weekday keeps its
 * name; a pair left equal is refused by `createFromScaffold` (fail closed).
 * Names the planner already made unique stay as they are.
 */
function distinctNames(
  units: Array<{ session_name: string; preferred_weekday: IsoWeekday | null }>,
): void {
  const count = new Map<string, number>();
  for (const u of units)
    count.set(
      nameKey(u.session_name),
      (count.get(nameKey(u.session_name)) ?? 0) + 1,
    );
  for (const u of units)
    if (
      (count.get(nameKey(u.session_name)) ?? 0) > 1 &&
      u.preferred_weekday !== null
    )
      u.session_name = `${u.session_name} (${WEEKDAY_NAME[u.preferred_weekday - 1]})`;
}

type DaySlot = NonNullable<
  PlannedScaffold["standard_week"]["days"][number]["strength"]
>["slots"][number];

type Measure = "reps" | "seconds";

/**
 * The targets of one place: the pick's own numbers, else the standard
 * week's. Seconds or repetitions follow the measure of the picked exercise
 * (OR-59 Nr. 1); only an exercise the catalog does not know follows the
 * place. A hold exercise without seconds anywhere takes its own hold time.
 *
 * B-03 (W3-09a, OR-73): the measure of the place wins where the exercise's
 * own measure has no target: an exercise counted in repetitions on a hold
 * place, picked without repetitions, keeps the place's seconds (the place
 * has no repetitions to give). So a position never ends up without any
 * target; the mismatch stays reported (`measure_mismatch_slot_ids`) and
 * the check judges the exercise by its own measure.
 */
function targetsOf(
  slot: SessionSlot,
  week: DaySlot | undefined,
  pick: SlotPick | undefined,
  measure: Measure | null,
  holdS: number | null,
): Omit<BuiltExercise, "exercise_id" | "exercise_order" | "slot_id"> {
  const placeSeconds = week?.target_seconds ?? slot.target_seconds ?? null;
  const repsKnown =
    (pick?.rep_min ?? slot.reps_min) !== null ||
    (pick?.rep_max ?? slot.reps_max) !== null;
  const hold =
    measure === null
      ? (pick?.target_seconds ?? placeSeconds) !== null
      : measure === "seconds" ||
        (!repsKnown && (pick?.target_seconds ?? placeSeconds) !== null);
  const seconds = hold ? (pick?.target_seconds ?? placeSeconds ?? holdS) : null;
  return {
    target_sets: pick?.target_sets ?? week?.sets_target ?? slot.sets_target,
    rep_min: hold ? null : (pick?.rep_min ?? slot.reps_min),
    rep_max: hold ? null : (pick?.rep_max ?? slot.reps_max),
    target_seconds: hold ? seconds : null,
    target_rir: week?.target_rir ?? slot.target_rir,
    rest_seconds: week?.rest_s ?? slot.rest_s,
    // Stored is only top_backoff; null is one weight (straight sets).
    set_scheme:
      (week?.set_scheme ?? slot.set_scheme) === "top_backoff"
        ? "top_backoff"
        : null,
    exercise_role: slot.role,
  };
}

/**
 * Builds the plan of a scaffold from the picks (Handbuch 4.6, W3-06).
 * `catalog` is the account's catalog as the planner sees it
 * (`catalogForPlanner`); it only supplies the first candidate of a place
 * without a pick.
 */
export function buildPlanFromPicks(
  scaffold: PlannedScaffold,
  picks: readonly SlotPick[],
  catalog: readonly PlannerExercise[],
): BuiltPlan {
  const t = scaffold.template;
  const known = new Set(
    t.sessions.flatMap((s) => s.slots.map((x) => x.slot_id)),
  );
  const byId = new Map<string, SlotPick>();
  const unknown: string[] = [];
  const duplicate = new Set<string>();
  for (const pick of picks) {
    if (!known.has(pick.slot_id)) unknown.push(pick.slot_id);
    else if (byId.has(pick.slot_id)) duplicate.add(pick.slot_id);
    else byId.set(pick.slot_id, pick);
  }
  const catalogById = new Map(catalog.map((e) => [e.exercise_id, e]));
  const traitsById = (id: string) => {
    const exercise = catalogById.get(id);
    return exercise === undefined ? null : traitsOf(exercise);
  };
  const weekSlots = new Map<string, DaySlot>();
  const dayOfSession = new Map<string, IsoWeekday>();
  for (const day of scaffold.standard_week.days)
    if (day.strength) {
      dayOfSession.set(day.strength.session_key, day.weekday);
      for (const s of day.strength.slots) weekSlots.set(s.slot_id, s);
    }
  const weekRuns = new Map(
    scaffold.standard_week.days.flatMap((d) =>
      d.runs.map((r) => [r.run_slot_id, r] as const),
    ),
  );
  const weekCardio = new Map(
    scaffold.standard_week.days.flatMap((d) =>
      d.cardio.map((c) => [c.cardio_slot_id, c] as const),
    ),
  );
  const weekdayOf = (key: string, fallback: IsoWeekday | null) =>
    dayOfSession.get(key) ??
    fallback ??
    t.days.find((d) => d.session_key === key)?.weekday ??
    null;

  let order = 0;
  const unfilled: string[] = [];
  const zeroSet: string[] = [];
  const mismatch: string[] = [];
  const used: StrengthRunnerSlotType[] = [];
  const strength: BuiltStrengthSession[] = [];
  for (const session of t.sessions) {
    const groups = new Map<string, number>();
    session.superset_pairs.forEach(([a, b], i) => {
      groups.set(a, i + 1);
      groups.set(b, i + 1);
    });
    const exercises: BuiltExercise[] = [];
    for (const slot of session.slots) {
      const pick = byId.get(slot.slot_id);
      const week = weekSlots.get(slot.slot_id);
      const exerciseId =
        pick?.exercise_id ??
        candidatesFor(slot, scaffold.profile, catalog, used)[0]?.exercise_id;
      if (exerciseId === undefined) {
        unfilled.push(slot.slot_id);
        continue;
      }
      const traits = traitsById(exerciseId);
      const measure = traits?.measure ?? null;
      const targets = targetsOf(
        slot,
        week,
        pick,
        measure,
        traits?.hold_s ?? null,
      );
      // A place the standard week sets to no sets is not part of the week;
      // a pick there is reported, not dropped silently (OR-59 Nr. 2).
      if (targets.target_sets === 0 && !pick?.target_sets) {
        if (pick !== undefined) zeroSet.push(slot.slot_id);
        continue;
      }
      const placeMeasure: Measure =
        (week?.target_seconds ?? slot.target_seconds ?? null) !== null
          ? "seconds"
          : "reps";
      const pickMeasure: Measure | null =
        pick?.target_seconds != null
          ? "seconds"
          : pick?.rep_min != null || pick?.rep_max != null
            ? "reps"
            : null;
      if (
        measure !== null &&
        (measure !== placeMeasure ||
          (pickMeasure !== null && pickMeasure !== measure))
      )
        mismatch.push(slot.slot_id);
      const group = groups.get(slot.slot_id);
      exercises.push({
        exercise_id: exerciseId,
        exercise_order: exercises.length + 1,
        slot_id: slot.slot_id,
        ...targets,
        ...(group !== undefined ? { superset_group: group } : {}),
      });
    }
    // A superset is two neighbouring positions (I-16). When a place was
    // skipped (no sets, no candidate) or the two places are not neighbours,
    // the group is left out rather than stored broken.
    for (const [index, exercise] of exercises.entries()) {
      const group = exercise.superset_group;
      if (group === undefined) continue;
      const partners = exercises.flatMap((e, i) =>
        e.superset_group === group && i !== index ? [i] : [],
      );
      if (partners.length !== 1 || Math.abs(partners[0]! - index) !== 1)
        delete exercise.superset_group;
    }
    for (const slot of session.slots)
      if (slot.runner_slot_type !== null) used.push(slot.runner_slot_type);
    if (!exercises.length) continue;
    strength.push({
      session_key: session.session_key,
      session_name: session.name_de,
      session_order: ++order,
      preferred_weekday: weekdayOf(session.session_key, session.weekday),
      cardio_finisher_min: session.cardio_finisher_min,
      exercises,
    });
  }

  const runs: BuiltRunSession[] = t.runs.map((run) => {
    const week = weekRuns.get(run.run_slot_id);
    return {
      run_slot_id: run.run_slot_id,
      session_name: run.is_race
        ? "Wettkampf"
        : (RUN_TYPE_NAMES[run.run_type as RunType] ?? "Lauf"),
      session_order: ++order,
      run_type: run.run_type as RunType,
      preferred_weekday: run.weekday,
      placement: run.placement,
      after_session_key: run.after_session_key,
      is_race: run.is_race,
      long: run.long,
      counts_as_hard: run.counts_as_hard,
      minutes: week?.minutes ?? run.minutes_min,
      minutes_range: [run.minutes_min, run.minutes_max],
    };
  });

  const cardio: BuiltCardioSession[] = t.cardio.map((c) => {
    const week = weekCardio.get(c.cardio_slot_id);
    return {
      cardio_slot_id: c.cardio_slot_id,
      session_name: `Cardio: ${MODALITY_NAME[c.modality]}, ${INTENSITY_NAME[week?.intensity ?? c.intensity]}`,
      session_order: ++order,
      preferred_weekday: c.weekday,
      minutes: week?.minutes ?? c.minutes,
      intensity: week?.intensity ?? c.intensity,
      modality: c.modality,
    };
  });

  const mobility: BuiltMobilitySession[] = t.mobility.map((m) => {
    const host =
      m.kind === "after_strength"
        ? (t.days.find(
            (d) => d.session_key !== null && m.weekdays.includes(d.weekday),
          )?.session_key ?? null)
        : null;
    return {
      mobility_slot_id: m.mobility_slot_id,
      kind: m.kind,
      session_name: MOBILITY_NAME[m.kind],
      session_order: ++order,
      weekdays: [...m.weekdays],
      minutes: m.minutes,
      after_session_key: host,
      before: m.before,
      areas: [...m.areas],
      pre_training: m.pre_training,
      require_feet: m.require_feet,
      require_runner_type_7: m.require_runner_type_7,
    };
  });

  distinctNames([...strength, ...runs, ...cardio]);

  return {
    strength,
    runs,
    cardio,
    mobility,
    unfilled_slot_ids: unfilled,
    unknown_pick_slot_ids: unknown,
    duplicate_pick_slot_ids: [...duplicate],
    zero_set_pick_slot_ids: zeroSet,
    measure_mismatch_slot_ids: mismatch,
  };
}
