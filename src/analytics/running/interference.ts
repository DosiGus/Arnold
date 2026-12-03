import type { RunType } from "../../shared/run-contract.js";
import { addDays, compareDate } from "../period.js";
import { LEG_MUSCLES as PLANNER_LEG_MUSCLES } from "../planner/constants.js";
import { traitsOf } from "../planner/exercise-traits.js";
import {
  HIGH_DAMAGE_HEAVY_RIR_MAX,
  LIGHT_LEG_RIR_MIN,
} from "../planner/constants.js";
import { legLoadOfDay } from "../planner/leg-load.js";
import { countsAsHard } from "../planner/run-classes.js";
import type { CountedItem } from "../planner/types.js";
import {
  day,
  dayLabel,
  type TrainingFocus,
  type WeekNote,
} from "./week-context.js";

/**
 * Strength and running together (ARN-RUN, spec "Kraft und Laufen zusammen"):
 * which strength days are heavy leg days, and the hints for runs around them.
 * A violation is a hint with a reason, never a block. Pure: no I/O.
 */

/** Working sets for the legs from which a strength session is a heavy leg day. */
export const HEAVY_LEG_MIN_WORKING_SETS = 6;
/** Hours between a hard run and leg training on the same day, at least. */
export const SAME_DAY_GAP_HOURS = 6;

/**
 * Primary muscles that count as legs (spec: Beine, Gesäß, Oberschenkel). The
 * exercise catalog stores `legs` and `glutes`; user exercises may carry the
 * German or a more specific name. Calves alone do not make a heavy leg day.
 */
export const LEG_MUSCLES: ReadonlySet<string> = new Set([
  "legs",
  "leg",
  "glutes",
  "glute",
  "quads",
  "quadriceps",
  "hamstrings",
  "thighs",
  "beine",
  "bein",
  "gesäß",
  "gesaess",
  "po",
  "oberschenkel",
  "beinstrecker",
  "beinbeuger",
]);

export const isLegMuscle = (muscle: string | null | undefined) =>
  muscle !== null &&
  muscle !== undefined &&
  LEG_MUSCLES.has(muscle.trim().toLowerCase());

/** One strength day: done (from the dataset) or planned. */
export interface StrengthDay {
  readonly date: string;
  /** Working sets for the legs; null = unknown. */
  readonly leg_sets: number | null;
  /** True from six leg sets on; null = unknown (treated with caution). */
  readonly heavy_legs: boolean | null;
  readonly planned: boolean;
}

/** The dataset fields this module reads (a validated `ArnoldDataset` fits). */
export interface StrengthDataInput {
  readonly workouts: readonly {
    readonly workout_id: string;
    readonly workout_date_local: string;
    readonly status: string;
    readonly activity_type?: string | null;
  }[];
  readonly sets: readonly {
    readonly workout_id: string;
    readonly exercise_id: string | null;
    readonly set_type: string;
    /** Repetitions (jump contacts); absent = unknown. */
    readonly reps?: number | null;
    /** Reps in reserve; null or absent = unknown (counts like RIR <= 2). */
    readonly rir?: number | null;
  }[];
  readonly exercises: readonly {
    readonly exercise_id: string;
    readonly primary_muscle: string | null;
    /** All primary muscles; absent: `[primary_muscle]` (OR-26). */
    readonly primary_muscles?: readonly string[] | null;
    readonly secondary_muscles?: readonly string[] | null;
    readonly kind?: string | null;
    readonly mechanic?: string | null;
    readonly default_execution_mode?: string | null;
  }[];
}

const heavy = (sets: number | null) =>
  sets === null ? null : sets >= HEAVY_LEG_MIN_WORKING_SETS;

/** Legacy leg names that mean one planner muscle (the rest of them: quads). */
const LEGACY_TO_PLANNER: Readonly<Record<string, string>> = {
  glute: "glutes",
  gesäß: "glutes",
  gesaess: "glutes",
  po: "glutes",
  beinbeuger: "hamstrings",
};

/**
 * A muscle name as the planner counts it: `legs` and the other legacy names
 * of this module become a leg muscle (OR-26), calves and the like stay what
 * they are and never count.
 */
function plannerMuscle(muscle: string): string {
  const key = muscle.trim().toLowerCase();
  if ((PLANNER_LEG_MUSCLES as readonly string[]).includes(key)) return key;
  if (LEGACY_TO_PLANNER[key] !== undefined) return LEGACY_TO_PLANNER[key];
  return LEG_MUSCLES.has(key) ? "quads" : key;
}

const primaryOf = (exercise: StrengthDataInput["exercises"][number]) => [
  ...new Set(
    (exercise.primary_muscles?.length
      ? exercise.primary_muscles
      : exercise.primary_muscle === null
        ? []
        : [exercise.primary_muscle]
    ).map(plannerMuscle),
  ),
];

/**
 * Strength days from the stored training: completed strength workouts, one
 * entry per calendar day (`workout_date_local`). The leg load of a day is the
 * planner's (`legLoadOfDay`, F27): whole working sets with a leg muscle in the
 * primary muscles (deadlift counts, calves never), at the lowest logged RIR
 * of an exercise. A day with an unknown exercise or set count is unknown
 * (`heavy_legs: null`, unknown is not 0); a missing RIR alone is not, for 1 to
 * 5 leg sets (OR-34). Warm-up sets do not count.
 */
export function strengthDays(data: StrengthDataInput): StrengthDay[] {
  const exercises = new Map(data.exercises.map((e) => [e.exercise_id, e]));
  const workouts = new Map(
    data.workouts
      .filter(
        (w) =>
          (w.activity_type ?? "strength") === "strength" &&
          w.status === "completed",
      )
      .map((w) => [w.workout_id, day(w.workout_date_local)]),
  );
  /** Per day and exercise: working sets, their RIR and reps. */
  type Group = { sets: number; rirs: (number | null)[]; reps: number | null };
  const byDate = new Map<string, Map<string, Group>>();
  for (const date of workouts.values())
    if (!byDate.has(date)) byDate.set(date, new Map());
  for (const set of data.sets) {
    const date = workouts.get(set.workout_id);
    if (date === undefined || set.set_type === "warmup") continue;
    const groups = byDate.get(date)!;
    // A set without an exercise cannot be told from a leg set: one unknown group.
    const id = set.exercise_id ?? "";
    const group = groups.get(id) ?? { sets: 0, rirs: [], reps: null };
    group.sets += 1;
    group.rirs.push(set.rir ?? null);
    if (set.reps != null) group.reps = Math.max(group.reps ?? 0, set.reps);
    groups.set(id, group);
  }
  const muscles = (id: string) => {
    const exercise = exercises.get(id);
    return { primary: exercise === undefined ? [] : primaryOf(exercise) };
  };
  const traits = (id: string) => {
    const exercise = exercises.get(id);
    return traitsOf({
      exercise_id: id,
      name_de: "",
      status: "active",
      family_key: "",
      muscle_group: exercise?.primary_muscle ?? "",
      primary_muscles: exercise === undefined ? [] : primaryOf(exercise),
      secondary_muscles: [...(exercise?.secondary_muscles ?? [])],
      mechanic:
        exercise?.mechanic === "compound" || exercise?.mechanic === "isolation"
          ? exercise.mechanic
          : null,
      kind: exercise?.kind ?? null,
      level: null,
      needs: [],
      default_execution_mode: exercise?.default_execution_mode ?? null,
    });
  };
  return [...byDate]
    .sort(([a], [b]) => compareDate(a, b))
    .map(([date, groups]) => {
      const items: CountedItem[] = [...groups].map(([id, group]) => ({
        exercise_id: id,
        sets: group.sets,
        target_rir: group.rirs.some((rir) => rir === null)
          ? null
          : Math.min(...(group.rirs as number[])),
        reps_max: group.reps,
        target_seconds: null,
        warmup_drill: false,
      }));
      const load = legLoadOfDay(items, traits, muscles);
      // What is known can already decide: six known leg sets or known jumps
      // make the day heavy whatever is unknown beside them (as before W2-02).
      const knownLegSets = items
        .filter(
          (item) =>
            traits(item.exercise_id).plyo === null &&
            muscles(item.exercise_id).primary.some((m) =>
              (PLANNER_LEG_MUSCLES as readonly string[]).includes(m),
            ),
        )
        .reduce((sum, item) => sum + (item.sets ?? 0), 0);
      const decidedHeavy =
        load.level === "heavy" &&
        (knownLegSets >= HEAVY_LEG_MIN_WORKING_SETS ||
          load.reasons.some((reason) =>
            ["leg_sets_ge_6", "plyo_low_gt_40", "plyo_high"].includes(reason),
          ));
      // OR-34: in the history a missing RIR alone does not make a day with
      // 1 to 5 leg sets unknown (most users log no RIR). No RIR is invented:
      // the day is light when the planner's only reasons for "unknown" are
      // the missing RIR and no logged RIR is low. A logged low RIR stays
      // heavy, unknown sets or exercises stay unknown (R-F27-05).
      const onlyRirMissing =
        load.unknown &&
        load.leg_sets !== null &&
        load.leg_sets >= 1 &&
        load.leg_sets < HEAVY_LEG_MIN_WORKING_SETS &&
        !load.reasons.some(
          (reason) => reason !== "unknown_rir" && reason !== "high_damage_rir",
        );
      const loggedLowRir = [...groups].some(([id, group]) => {
        const logged = group.rirs.filter((rir): rir is number => rir !== null);
        if (logged.length === 0) return false;
        const lowest = Math.min(...logged);
        const highDamage = traits(id).leg_damage === "high";
        const legWork =
          highDamage ||
          muscles(id).primary.some((m) =>
            (PLANNER_LEG_MUSCLES as readonly string[]).includes(m),
          );
        return (
          legWork &&
          (lowest < LIGHT_LEG_RIR_MIN ||
            (highDamage && lowest <= HIGH_DAMAGE_HEAVY_RIR_MAX))
        );
      });
      return {
        date,
        leg_sets: load.leg_sets,
        heavy_legs: decidedHeavy
          ? true
          : onlyRirMissing
            ? loggedLowRir
            : load.unknown
              ? null
              : load.level === "heavy",
        planned: false,
      };
    });
}

/**
 * A planned strength day from plan items (target sets and primary muscle of
 * each exercise). A leg item without target sets makes the day unknown unless
 * the known sets already reach the threshold.
 */
export function plannedStrengthDay(
  date: string,
  items: readonly {
    readonly target_sets: number | null;
    readonly primary_muscle: string | null;
    /** All primary muscles; a leg muscle among them counts (OR-26). */
    readonly primary_muscles?: readonly string[] | null;
  }[],
): StrengthDay {
  let legs = 0;
  let unknown = false;
  for (const item of items) {
    if (
      !isLegMuscle(item.primary_muscle) &&
      !(item.primary_muscles ?? []).some((m) =>
        (PLANNER_LEG_MUSCLES as readonly string[]).includes(plannerMuscle(m)),
      )
    )
      continue;
    if (item.target_sets === null) unknown = true;
    else legs += item.target_sets;
  }
  const decided = legs >= HEAVY_LEG_MIN_WORKING_SETS || !unknown;
  return {
    date: day(date),
    leg_sets: unknown ? null : legs,
    heavy_legs: decided ? heavy(legs) : null,
    planned: true,
  };
}

/** Leg load of a day: true heavy, null unknown, false light or no strength. */
export function legLoadOn(
  days: readonly StrengthDay[],
  date: string,
): { strength: boolean; heavy: boolean | null } {
  const mine = days.filter((d) => d.date === date);
  if (mine.length === 0) return { strength: false, heavy: false };
  if (mine.some((d) => d.heavy_legs === true))
    return { strength: true, heavy: true };
  if (mine.some((d) => d.heavy_legs === null))
    return { strength: true, heavy: null };
  // Two sessions on one day: their leg sets add up.
  const sum = mine.reduce((total, d) => total + (d.leg_sets ?? 0), 0);
  return { strength: true, heavy: sum >= HEAVY_LEG_MIN_WORKING_SETS };
}

/** Alias of `countsAsHard` for a run type (fartlek and progression count, D-027). */
export const isHardRun = (type: RunType) => countsAsHard({ run_type: type });

/**
 * Interference of one run on `date` with the strength days around it. The
 * day-after rule is a week rule (checked in `checkRunWeek`); this returns
 * the hints for the run: same day as a heavy leg day (gap and order by the
 * main goal), unknown leg load the day before, an easy run on a leg day.
 */
export function runInterference(
  run: {
    readonly date: string;
    readonly run_type: RunType;
    readonly session_id?: string | null;
  },
  days: readonly StrengthDay[],
  focus: TrainingFocus,
): WeekNote[] {
  const notes: WeekNote[] = [];
  const date = day(run.date);
  const same = legLoadOn(days, date);
  const before = legLoadOn(days, addDays(date, -1));
  const hard = isHardRun(run.run_type);
  const ref = run.session_id ? { session_id: run.session_id } : {};
  if (hard && same.strength && same.heavy !== false)
    notes.push({
      code: "hard_on_leg_day",
      date,
      ...ref,
      text:
        `${dayLabel(date)}: harter Lauf und Beintraining am selben Tag. Mindestens ${SAME_DAY_GAP_HOURS} Stunden Abstand; ` +
        (focus === "running"
          ? "Laufziel: zuerst laufen, dann Kraft."
          : "Kraftziel: zuerst Kraft, dann laufen."),
    });
  if (hard && before.strength && before.heavy === null)
    notes.push({
      code: "unknown_leg_load",
      date,
      ...ref,
      text: `${dayLabel(date)}: Die Beinbelastung vom Vortag ist unbekannt. War es ein schwerer Beintag, lauf heute locker statt hart.`,
    });
  if (!hard && same.strength && same.heavy !== false)
    notes.push({
      code: "easy_on_leg_day",
      date,
      ...ref,
      text: `${dayLabel(date)}: Lockerer Lauf am Beintag ist in Ordnung, am besten nach dem Krafttraining.`,
    });
  return notes;
}
