/**
 * The whole plan from a stored scaffold and the model's picks (ARN-WP W3-06,
 * Handbuch 4.6 "Schreiben").
 *
 * Every place of the template gets the picked exercise, else its first
 * candidate not yet in the session. Every position carries its `slot_id`. Runs keep `placement` and
 * `is_race`, own cardio sessions and mobility come from the scaffold, and so
 * do the weekdays. A pick outside the candidates is taken as it is: the
 * check (`evaluatePlan`, W3) decides about it, not this builder. Picks it
 * cannot take as they are (unknown place, twice, on a place without sets,
 * other measure) are listed, never dropped silently (OR-59). Pure; no
 * storage access. `createFromScaffold` (W3-07a) writes the result.
 */
import {
  candidatesFor,
  protectedAreasOf,
} from "../../analytics/planner/candidates.js";
import {
  PLANNER_TARGET_RIR_MAX,
  REP_RANGE_BEGINNER,
  REP_RANGES,
  TARGET_RIR,
  type RirRow,
} from "../../analytics/planner/constants.js";
import { chooseMobilityExercises } from "./mobility-sessions.js";
import {
  KNEE_LOADING_MOBILITY,
  PROTECTED_AREA_TO_MOBILITY,
} from "./mobility-validation.js";
import { LEG_PATTERNS } from "../../analytics/planner/template-slots.js";
import { traitsOf } from "../../analytics/planner/exercise-traits.js";
import {
  EASIER_PULL_UPS,
  PULL_UPS_FOR_BEGINNERS,
  pullUpTooHard,
  type ShownPullUps,
} from "../../analytics/start-load.js";
import { RUN_TYPE_NAMES } from "../../analytics/running/catalog.js";
import type {
  CardioSlot,
  IsoWeekday,
  MobilitySlot,
  Pattern,
  PlannerExercise,
  PlannerProfile,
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
  /**
   * The exercises Arnold chose for the place (`chooseMobilityExercises`,
   * direct build 09.12.2026). Empty for a warm-up block, which is not a
   * routine of its own, and for a place no selection can fill.
   */
  exercise_ids: string[];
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
   * Places whose exercise is already in the same session; the services refuse
   * such a plan (brief: "Keine Übung doppelt in einer Einheit").
   */
  repeated_exercise_slot_ids: string[];
  /**
   * OR-59 Nr. 1: places where the picked exercise is measured differently
   * from the place (seconds against repetitions) or the pick states the
   * other measure. The exercise's measure wins, with a target of its own
   * measure (B-03); the place is reported.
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

/** Repetitions of a place's role, as the planner gives them (F34). */
function roleReps(
  profile: PlannerProfile,
  role: SessionSlot["role"],
  pattern: Pattern,
  beginner: boolean,
): [number, number] {
  const goal = profile.primary_goal;
  const row = REP_RANGES[goal] as {
    main: readonly [number, number];
    main_beginner?: readonly [number, number];
    main_upper?: readonly [number, number];
    secondary: readonly [number, number];
    accessory: readonly [number, number];
  };
  if (role === "main") {
    if (
      goal === "endurance_running" &&
      !LEG_PATTERNS.includes(pattern) &&
      row.main_upper
    )
      return [...row.main_upper];
    if (beginner) return [...(row.main_beginner ?? REP_RANGE_BEGINNER)];
    return [...row.main];
  }
  if (beginner && role === "secondary") return [...REP_RANGE_BEGINNER];
  return [...row[role]];
}

/**
 * Reps in reserve of a place's role (F35, U-a-23), for a repetitions
 * exercise on a hold place, which has none. Cautious: the higher value of
 * a light leg day and of a protected area wins where one applies.
 */
function roleRir(
  profile: PlannerProfile,
  slot: SessionSlot,
  beginner: boolean,
): number {
  const row = TARGET_RIR[slot.role] as RirRow;
  const pick = (v: RirRow["beginner"], high: boolean) =>
    v === null ? null : typeof v === "number" ? v : high ? v[1] : v[0];
  let rir: number = row.standard;
  if (beginner) rir = pick(row.beginner, true) ?? rir;
  else if (profile.primary_goal === "strength")
    rir = pick(row.strength, false) ?? rir;
  if (slot.leg_damage_max !== "high" && LEG_PATTERNS.includes(slot.pattern))
    rir = Math.max(rir, pick(row.light_leg_day, false) ?? rir);
  if (protectedAreasOf(profile).length > 0)
    rir = Math.max(rir, pick(row.protect_area, false) ?? rir);
  return Math.min(rir, PLANNER_TARGET_RIR_MAX);
}

/**
 * The targets of one place: the pick's own numbers, else the standard
 * week's. Seconds or repetitions follow the measure of the picked exercise
 * (OR-59 Nr. 1); only an exercise the catalog does not know follows the
 * place.
 *
 * B-03 (W3-09a, OR-73/OR-75): the measure of the exercise decides, and the
 * position always has a target of that measure, because the check judges
 * the exercise by it (`isHold`). A hold exercise without seconds anywhere
 * takes its own hold time and has no repetitions and no RIR (U-b-42). A
 * repetitions exercise on a hold place without repetitions gets the range
 * and the RIR of the place's role, as the planner gives them, and no
 * seconds. The mismatch stays reported (`measure_mismatch_slot_ids`).
 */
function targetsOf(
  slot: SessionSlot,
  week: DaySlot | undefined,
  pick: SlotPick | undefined,
  measure: Measure | null,
  holdS: number | null,
  context: { profile: PlannerProfile; beginner: boolean },
): Omit<BuiltExercise, "exercise_id" | "exercise_order" | "slot_id"> {
  const placeSeconds = week?.target_seconds ?? slot.target_seconds ?? null;
  const hold =
    measure === null
      ? (pick?.target_seconds ?? placeSeconds) !== null
      : measure === "seconds";
  const seconds = hold ? (pick?.target_seconds ?? placeSeconds ?? holdS) : null;
  let rep_min = hold ? null : (pick?.rep_min ?? slot.reps_min);
  let rep_max = hold ? null : (pick?.rep_max ?? slot.reps_max);
  let target_rir = week?.target_rir ?? slot.target_rir;
  if (measure === "seconds") target_rir = null;
  if (measure === "reps" && (rep_min === null || rep_max === null)) {
    const [lo, hi] = roleReps(
      context.profile,
      slot.role,
      slot.pattern,
      context.beginner,
    );
    rep_min ??= rep_max !== null ? Math.min(lo, rep_max) : lo;
    rep_max ??= Math.max(hi, rep_min);
  }
  if (measure === "reps" && target_rir === null)
    target_rir = roleRir(context.profile, slot, context.beginner);
  return {
    target_sets: pick?.target_sets ?? week?.sets_target ?? slot.sets_target,
    rep_min,
    rep_max,
    target_seconds: hold ? seconds : null,
    target_rir,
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

  // The planner's level for role ranges (template-slots: no level = beginner).
  const beginner = (t.levels.strength ?? "beginner") === "beginner";
  let order = 0;
  const unfilled: string[] = [];
  const zeroSet: string[] = [];
  const mismatch: string[] = [];
  const repeated: string[] = [];
  const used: StrengthRunnerSlotType[] = [];
  const strength: BuiltStrengthSession[] = [];
  for (const session of t.sessions) {
    const groups = new Map<string, number>();
    session.superset_pairs.forEach(([a, b], i) => {
      groups.set(a, i + 1);
      groups.set(b, i + 1);
    });
    const exercises: BuiltExercise[] = [];
    // The picks of this session first: the default fill steps around them.
    const taken = new Set(
      session.slots.flatMap((x) => byId.get(x.slot_id)?.exercise_id ?? []),
    );
    for (const slot of session.slots) {
      const pick = byId.get(slot.slot_id);
      const week = weekSlots.get(slot.slot_id);
      const exerciseId =
        pick?.exercise_id ??
        candidatesFor(slot, scaffold.profile, catalog, used).find(
          (c) => !taken.has(c.exercise_id),
        )?.exercise_id;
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
        { profile: scaffold.profile, beginner },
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
      taken.add(exerciseId);
      if (exercises.some((e) => e.exercise_id === exerciseId))
        repeated.push(slot.slot_id);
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

  // Mobility exercises chosen by Arnold: the morning routine first, the
  // sessions then avoid its exercises and differ from each other.
  const morningIds = new Set<string>();
  const spared = protectedAreasOf(scaffold.profile);
  const protectedMobility = spared.flatMap((area) => {
    const mapped = PROTECTED_AREA_TO_MOBILITY[area];
    return mapped ? [mapped] : [];
  });
  let sessionTurn = 0;
  const mobility: BuiltMobilitySession[] = t.mobility.map((m) => {
    const exercise_ids =
      chooseMobilityExercises(m, {
        avoid: m.kind === "morning" ? new Set() : morningIds,
        protectedAreas: protectedMobility,
        ...(spared.includes("knee") ? { exclude: KNEE_LOADING_MOBILITY } : {}),
        turn: m.kind === "morning" || m.kind === "warmup" ? 0 : sessionTurn++,
      }) ?? [];
    if (m.kind === "morning") for (const id of exercise_ids) morningIds.add(id);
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
      exercise_ids,
    };
  });

  distinctNames([...strength, ...runs, ...cardio]);
  // Routines are stored under their names too: two sessions read
  // "Mobility-Einheit (Mittwoch)"; two on one day keep apart by order.
  const routines = mobility.filter((m) => m.kind !== "warmup");
  // A routine after strength lies on its strength session's day, so that
  // day names it (not the first of its candidate days).
  const named = routines.map((m) => ({
    session_name: m.session_name,
    preferred_weekday: (m.after_session_key
      ? (strength.find((s) => s.session_key === m.after_session_key)
          ?.preferred_weekday ?? m.weekdays[0])
      : (m.weekdays[0] ?? null)) as IsoWeekday | null,
  }));
  distinctNames(named);
  const seen = new Map<string, number>();
  routines.forEach((m, i) => {
    const key = nameKey(named[i]!.session_name);
    const n = (seen.get(key) ?? 0) + 1;
    seen.set(key, n);
    m.session_name =
      n === 1 ? named[i]!.session_name : `${named[i]!.session_name} ${n}`;
  });

  return {
    strength,
    runs,
    cardio,
    mobility,
    unfilled_slot_ids: unfilled,
    unknown_pick_slot_ids: unknown,
    duplicate_pick_slot_ids: [...duplicate],
    zero_set_pick_slot_ids: zeroSet,
    repeated_exercise_slot_ids: repeated,
    measure_mismatch_slot_ids: mismatch,
  };
}

/**
 * A pull-up the user's own maximum cannot carry gives way to an easier
 * candidate of its place (stress test round 2, N6): one with help first.
 * Without any, it stays. `keep` names places the user set the numbers of.
 *
 * A beginner whose number nobody knows counts as not able to do one yet, and
 * gets the pulldown first. Pull-ups the user asked for stay: preferred ones.
 * A pick alone is no such wish, the assistant names one for every place.
 * Pull-ups the user does in training (`shown`) stay as well. `onEased` hears
 * of every exchange.
 */
export function easePullUps(
  built: BuiltPlan,
  scaffold: PlannedScaffold,
  catalog: readonly PlannerExercise[],
  known: { added_kg: number; reps: number } | null | undefined,
  keep: ReadonlySet<string>,
  shown: ShownPullUps | null = null,
  onEased: (slotId: string, from: string, to: string) => void = () => {},
): BuiltPlan {
  const beginner =
    (scaffold.template.levels.strength ?? "beginner") === "beginner";
  const wished = new Set(scaffold.profile.preferred_exercise_ids);
  const easier = known ? EASIER_PULL_UPS : PULL_UPS_FOR_BEGINNERS;
  const slots = new Map(
    scaffold.template.sessions.flatMap((s) =>
      s.slots.map((slot) => [slot.slot_id, slot] as const),
    ),
  );
  return {
    ...built,
    strength: built.strength.map((session) => {
      const taken = new Set(session.exercises.map((e) => e.exercise_id));
      return {
        ...session,
        exercises: session.exercises.map((item) => {
          const slot = slots.get(item.slot_id);
          if (
            !slot ||
            keep.has(item.slot_id) ||
            !pullUpTooHard(item, known, beginner, shown) ||
            (!known && wished.has(item.exercise_id))
          )
            return item;
          const options = candidatesFor(slot, scaffold.profile, catalog, [])
            .map((c) => c.exercise_id)
            .filter((id) => {
              const exercise = catalog.find((e) => e.exercise_id === id)!;
              return (
                !taken.has(id) &&
                traitsOf(exercise).measure === "reps" &&
                !pullUpTooHard(
                  { ...item, exercise_id: id },
                  known,
                  beginner,
                  shown,
                )
              );
            });
          const next = easier.find((id) => options.includes(id)) ?? options[0];
          if (next === undefined) return item;
          taken.add(next);
          onEased(item.slot_id, item.exercise_id, next);
          return { ...item, exercise_id: next };
        }),
      };
    }),
  };
}
