/**
 * Planner traits of an exercise (ARN-WP, W1-06; Handbuch 4.2, 4.10 Nr. 6, 6.1).
 * Catalog exercises: the table row first (explicit, never derived from family_key).
 * Own exercises (no row): derived per E3 2.2 (new vocabulary), AB-01/L-01 and AB-09,
 * `derived: true`. Pure, no I/O.
 */
import { LEG_MUSCLES } from "./constants.js";
import {
  EXERCISE_TRAIT_ROWS,
  type ExerciseTraitRow,
} from "./exercise-traits-data.js";
import type {
  BodyArea,
  ExerciseTraits,
  Pattern,
  PlannerExercise,
} from "./types.js";

const TABLE: ReadonlyMap<string, ExerciseTraitRow> = new Map(
  EXERCISE_TRAIT_ROWS.map((row) => [row.exercise_id, row]),
);

/** Number of catalog exercises with a table row (I-23: must equal the catalog). */
export const TRAIT_TABLE_SIZE = TABLE.size;

/** Table row of a catalog exercise, or undefined for an own exercise. */
export const traitRowOf = (exerciseId: string): ExerciseTraitRow | undefined =>
  TABLE.get(exerciseId);

/**
 * Catalog exercises that load one of these areas highly. The planner never
 * picks them for a user who protects the area (R-F32-04), so a swap does not
 * offer them either.
 */
export const highLoadIds = (areas: readonly BodyArea[]): string[] =>
  EXERCISE_TRAIT_ROWS.filter((row) =>
    areas.some((area) => row.area_load[area]?.level === "high"),
  ).map((row) => row.exercise_id);

/**
 * The areas among `areas` that a catalog exercise loads moderately (`medium`).
 * Such an exercise stays allowed for a user who spares the area (owner
 * decision 09.12.2026); the card marks it. `high` never reaches the plan, so
 * it is not listed here. An own exercise has no area load: none.
 */
export const mediumLoadAreas = (
  exerciseId: string,
  areas: readonly BodyArea[],
): BodyArea[] => {
  const load = TABLE.get(exerciseId)?.area_load;
  return load ? areas.filter((area) => load[area]?.level === "medium") : [];
};

/** Patterns that may never be `main` (AB-09). */
const NOT_MAIN: ReadonlySet<Pattern> = new Set<Pattern>([
  "carry",
  "core",
  "calves",
  "plyo",
  "power",
  "isolation_upper",
  "isolation_lower",
]);

const isLegMuscle = (muscle: string): boolean =>
  (LEG_MUSCLES as readonly string[]).includes(muscle);

/** Muscles of a group that make an isolation exercise a leg isolation (E3 6.2). */
const LOWER_ISOLATION_MUSCLES: ReadonlySet<string> = new Set([
  "adductors",
  "abductors",
  "tibialis",
  "hip_flexors",
]);

/** Arm muscles for `isolation_group` (Handbuch 4.2). */
const ARM_MUSCLES: ReadonlySet<string> = new Set([
  "biceps",
  "triceps",
  "forearms",
]);

/** Group of an upper-body isolation exercise (shoulder, arms, otherwise chest/back). */
export function isolationGroupOf(
  exerciseId: string,
  primaryMuscles: readonly string[],
): "shoulder" | "arms" | "chest_back" {
  if (primaryMuscles.includes("shoulders") && exerciseId !== "scapular-push-up")
    return "shoulder";
  if (primaryMuscles.some((muscle) => ARM_MUSCLES.has(muscle))) return "arms";
  return "chest_back";
}

/** Pattern of an own exercise (E3 2.2, first matching row wins; `other` becomes isolation). */
function derivePattern(exercise: PlannerExercise): Pattern {
  const { kind, family_key: family, muscle_group: group } = exercise;
  const primary = exercise.primary_muscles;
  const compound = exercise.mechanic === "compound";
  if (kind === "power") return "power";
  if (kind === "plyometric") return "plyo";
  if (family === "carry") return "carry";
  if (family === "squat" || family === "lunge") return "squat";
  if (family === "press" && (group === "legs" || group === "glutes"))
    return "squat";
  if (family === "hinge") {
    if (
      compound &&
      (primary.includes("hamstrings") || primary.includes("lower_back"))
    )
      return "hinge";
    return "hip_extension";
  }
  if (family === "press" && (group === "chest" || group === "arms"))
    return "push_horizontal";
  if (family === "press" && group === "shoulders") return "push_vertical";
  if (family === "pull" && group === "back" && compound) return "pull_vertical";
  if (family === "row" && group === "back") return "pull_horizontal";
  if (family === "curl" && group === "legs") return "knee_flexion";
  if (family === "extension" && group === "legs") return "knee_extension";
  if (primary.includes("calves")) return "calves";
  if (group === "core" && kind === "strength") return "core";
  if (
    primary.length > 0 &&
    primary.every((muscle) => LOWER_ISOLATION_MUSCLES.has(muscle))
  )
    return "isolation_lower";
  return (compound || family === "hold") && !SMALL_FAMILIES.has(family)
    ? (MUSCLE_COMPOUND[primary[0] ?? ""] ?? "isolation_upper")
    : (LEG_ISOLATION[primary[0] ?? ""] ?? "isolation_upper");
}

/**
 * An own exercise with several joints whose family says nothing: the first
 * main muscle names the movement (a landmine press for the shoulders).
 */
const MUSCLE_COMPOUND: Readonly<Record<string, Pattern>> = {
  chest: "push_horizontal",
  triceps: "push_horizontal",
  shoulders: "push_vertical",
  lats: "pull_vertical",
  upper_back: "pull_horizontal",
  lower_back: "hinge",
  hamstrings: "hinge",
  glutes: "hip_extension",
  quads: "squat",
};
/** Leg and hip work of one joint is never upper body work. */
const LEG_ISOLATION: Readonly<Record<string, Pattern>> = {
  quads: "knee_extension",
  hamstrings: "knee_flexion",
  glutes: "hip_extension",
  lower_back: "hip_extension",
};
/** Families that name a small movement whatever the joints say. */
const SMALL_FAMILIES: ReadonlySet<string> = new Set([
  "raise",
  "fly",
  "curl",
  "shrug",
  "rotation",
]);

/** Shoulder part and trunk type an own exercise's stated movement implies. */
const DELT_OF_FAMILY: Readonly<Record<string, ExerciseTraits["delt_head"]>> = {
  raise: "side",
  fly: "rear",
  pull: "rear",
};
const CORE_OF_FAMILY: Readonly<Record<string, ExerciseTraits["core_type"]>> = {
  flexion: "flexion",
  rotation: "anti_rotation",
  stability: "anti_extension",
  hold: "anti_extension",
};
/** Hold time of an own hold nobody gave a time for (as the plank's). */
const OWN_HOLD_S = 30;

const THIGHS: ReadonlySet<string> = new Set(["quads", "hamstrings"]);

/**
 * Leg damage of an own exercise (L-01, AB-01): `high` with a leg muscle in
 * `primary_muscles`, with `kind` other than strength, or without any muscle
 * information (unknown is not 0); otherwise `none`. A stated isolation or
 * hold is less, as in the table: calves, hips and glutes `low`, thighs
 * `medium`.
 */
function deriveLegDamage(
  exercise: PlannerExercise,
): ExerciseTraits["leg_damage"] {
  if (exercise.primary_muscles.length === 0) return "high";
  if (exercise.kind !== null && exercise.kind !== "strength") return "high";
  if (!exercise.primary_muscles.some(isLegMuscle)) return "none";
  if (exercise.mechanic !== "isolation" && exercise.family_key !== "hold")
    return "high";
  return exercise.primary_muscles.some((m) => THIGHS.has(m)) ? "medium" : "low";
}

/**
 * Traits per exercise object. The planner asks for the same few hundred
 * objects many thousand times while it fills a week; they never change
 * within a run, and the entry goes with the object.
 */
const TRAITS = new WeakMap<PlannerExercise, ExerciseTraits>();

/**
 * Traits of an exercise. A catalog exercise gets its table row; an own
 * exercise is derived and marked `derived: true`. Treat both the exercise
 * and the result as read-only.
 */
export function traitsOf(exercise: PlannerExercise): ExerciseTraits {
  let traits = TRAITS.get(exercise);
  if (traits === undefined) {
    traits = Object.freeze(buildTraits(exercise));
    TRAITS.set(exercise, traits);
  }
  return traits;
}

function buildTraits(exercise: PlannerExercise): ExerciseTraits {
  const row = TABLE.get(exercise.exercise_id);
  const compound = exercise.mechanic === "compound";
  const mode = exercise.default_execution_mode;
  const unilateral = mode === "unilateral" || mode === "alternating";
  const longSetup = exercise.needs.includes("barbell");
  if (row) {
    return {
      ...row,
      measure: row.hold_s === null ? "reps" : "seconds",
      compound,
      unilateral,
      long_setup: longSetup,
      derived: false,
    };
  }
  const pattern = derivePattern(exercise);
  const family = exercise.family_key;
  const hold = family === "hold";
  return {
    exercise_id: exercise.exercise_id,
    pattern,
    leg_damage: deriveLegDamage(exercise),
    area_load: {},
    core_type: pattern === "core" ? (CORE_OF_FAMILY[family] ?? null) : null,
    runner_slot_types: [],
    measure: hold ? "seconds" : "reps",
    hold_s: hold ? OWN_HOLD_S : null,
    plyo: null,
    delt_head:
      pattern === "isolation_upper" &&
      exercise.primary_muscles.includes("shoulders")
        ? (DELT_OF_FAMILY[family] ?? null)
        : null,
    push_angle: pattern === "push_vertical" ? "vertical" : null,
    isolation_group:
      pattern === "isolation_upper"
        ? isolationGroupOf(exercise.exercise_id, exercise.primary_muscles)
        : null,
    main_ok:
      compound &&
      !hold &&
      exercise.kind === "strength" &&
      !NOT_MAIN.has(pattern),
    compound,
    unilateral,
    long_setup: longSetup,
    derived: true,
  };
}
