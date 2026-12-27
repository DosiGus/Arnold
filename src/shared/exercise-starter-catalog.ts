/**
 * Arnold's exercise catalog.
 *
 * The one source of truth for the exercises Arnold knows: what they are
 * called, which muscles they train, which equipment they need, how their
 * weight is counted, and whether they are strength, power or jump work. The
 * data lives in `exercise-catalog-data.ts`; this module types it, checks it
 * and answers the questions the rest of the app asks.
 *
 * Every account carries the catalog as its own exercise rows (plans and sets
 * refer to them), and is brought up to date whenever `CATALOG_VERSION` rises
 * (src/server/db/runtime.ts). The onboarding picker shows only the `featured`
 * exercises, the basic lifts a trainer would offer first; the plan may use
 * all of them. Each entry says which equipment it needs, so a user is only
 * offered what they can do where they train.
 */
import { CATALOG_ENTRIES } from "./exercise-catalog-data.js";
import type {
  ArnoldExecutionMode,
  ArnoldLoadBasis,
} from "./arnold-schema-v1.js";

/** Muscle groups as the picker and the "focus" question group them. */
export const MUSCLE_GROUPS = [
  "chest",
  "back",
  "shoulders",
  "arms",
  "legs",
  "glutes",
  "core",
] as const;
export type MuscleGroup = (typeof MUSCLE_GROUPS)[number];

export const MUSCLE_GROUP_LABEL: Record<MuscleGroup, string> = {
  chest: "Brust",
  back: "Rücken",
  shoulders: "Schultern",
  arms: "Arme",
  legs: "Beine",
  glutes: "Po",
  core: "Bauch",
};

/** Equipment a user can own or find outside a gym. Bodyweight is always there. */
export const EQUIPMENT = [
  "dumbbells",
  "barbell",
  "bench",
  "kettlebell",
  "pull_up_bar",
  "dip_bars",
  "resistance_bands",
  "box",
  "medicine_ball",
] as const;
export type Equipment = (typeof EQUIPMENT)[number];

export const EQUIPMENT_LABEL: Record<Equipment, string> = {
  dumbbells: "Kurzhanteln",
  barbell: "Langhantel",
  bench: "Hantelbank",
  kettlebell: "Kettlebell",
  pull_up_bar: "Klimmzugstange",
  dip_bars: "Dip-Barren",
  resistance_bands: "Widerstandsbänder",
  box: "Sprungbox oder stabile Bank",
  medicine_ball: "Medizinball",
};

/** What only a gym has. Never offered as a choice, always present in a gym. */
type GymOnly = "machine" | "cable";
export type Requirement = Equipment | GymOnly;

/**
 * Bump whenever `exercise-catalog-data.ts` changes: every account is then
 * brought up to date once (new exercises added, changed ones updated).
 */
export const CATALOG_VERSION = 10;

/** The muscles the catalog names. Finer than the seven muscle groups. */
export const MUSCLES = [
  "chest",
  "shoulders",
  "triceps",
  "biceps",
  "forearms",
  "lats",
  "upper_back",
  "traps",
  "lower_back",
  "abs",
  "glutes",
  "quads",
  "hamstrings",
  "adductors",
  "abductors",
  "calves",
  "tibialis",
  "hip_flexors",
] as const;
export type Muscle = (typeof MUSCLES)[number];

export const MUSCLE_LABEL: Record<Muscle, string> = {
  chest: "Brust",
  shoulders: "Schultern",
  triceps: "Trizeps",
  biceps: "Bizeps",
  forearms: "Unterarme",
  lats: "Latissimus",
  upper_back: "Oberer Rücken",
  traps: "Nacken",
  lower_back: "Unterer Rücken",
  abs: "Bauch",
  glutes: "Po",
  quads: "Oberschenkel vorn",
  hamstrings: "Oberschenkel hinten",
  adductors: "Adduktoren",
  abductors: "Abduktoren",
  calves: "Waden",
  tibialis: "Schienbeinmuskel",
  hip_flexors: "Hüftbeuger",
};

/** The muscle group a muscle counts towards (weekly sets, focus). */
export const MUSCLE_GROUP_OF: Record<Muscle, MuscleGroup> = {
  chest: "chest",
  shoulders: "shoulders",
  triceps: "arms",
  biceps: "arms",
  forearms: "arms",
  lats: "back",
  upper_back: "back",
  traps: "back",
  lower_back: "back",
  abs: "core",
  glutes: "glutes",
  quads: "legs",
  hamstrings: "legs",
  adductors: "legs",
  abductors: "glutes",
  calves: "legs",
  tibialis: "legs",
  // Hip flexors train with the abdominal work (leg raises, L-sit), and as
  // "legs" they would inflate a runner's leg volume.
  hip_flexors: "core",
};

/**
 * What kind of work an exercise is. `strength`: sets and repetitions with
 * progressive load. `power`: fast lifts with a weight (cleans, swings).
 * `plyometric`: jumps and throws, where quality counts and nothing is pushed
 * to fatigue.
 */
export const EXERCISE_KINDS = ["strength", "power", "plyometric"] as const;
export type ExerciseKind = (typeof EXERCISE_KINDS)[number];
export const EXERCISE_KIND_LABEL: Record<ExerciseKind, string> = {
  strength: "Kraft",
  power: "Schnellkraft",
  plyometric: "Sprünge und Würfe",
};

export const EXERCISE_MECHANICS = ["compound", "isolation"] as const;
export type ExerciseMechanic = (typeof EXERCISE_MECHANICS)[number];

export const EXERCISE_LEVELS = [
  "beginner",
  "intermediate",
  "advanced",
] as const;
export type ExerciseLevel = (typeof EXERCISE_LEVELS)[number];

export interface StarterExercise {
  exercise_id: string;
  name_de: string;
  /** English name, for matching what a user calls it; null when unknown. */
  name_en: string | null;
  muscle_group: MuscleGroup;
  /** All of these are needed. Empty means bodyweight only. */
  needs: readonly Requirement[];
  /** Arnold exercise row fields, used when an account is brought up to date. */
  equipment_label: string;
  family_key: string;
  load_basis: ArnoldLoadBasis;
  execution_mode: ArnoldExecutionMode;
  implement_count: number;
  kind: ExerciseKind;
  mechanic: ExerciseMechanic;
  level: ExerciseLevel;
  /** The muscles the exercise is done for; each planned set counts fully. */
  primary_muscles: readonly Muscle[];
  /** Clearly co-trained muscles; each planned set counts half. */
  secondary_muscles: readonly Muscle[];
  /** Offered in the onboarding picker. */
  featured: boolean;
}

/**
 * The list, in the order it is shown. Ids are storage keys and must never be
 * renamed: plans and logged sets refer to them. Checked in
 * tests/exercise-catalog.test.ts.
 */
export const STARTER_EXERCISES: readonly StarterExercise[] = CATALOG_ENTRIES;

export const STARTER_EXERCISE_IDS = STARTER_EXERCISES.map(
  (exercise) => exercise.exercise_id,
) as [string, ...string[]];

/** The exercises the onboarding picker offers: the basic lifts. */
export const FEATURED_EXERCISES = STARTER_EXERCISES.filter((e) => e.featured);

/** Core work with weight that catalog 8 added (Kevin 23.12.2026). */
export const CATALOG_8_NEW_IDS: ReadonlySet<string> = new Set([
  "cable-side-bend",
  "low-to-high-cable-wood-chop",
  "lying-cable-knee-raise",
  "weighted-hanging-leg-raise",
]);

/** The exercises catalog 7 added; left out of `briefCatalog` like those of 4. */
export const CATALOG_7_NEW_IDS: ReadonlySet<string> = new Set([
  "pendulum-squat",
  "pause-squat",
  "pin-squat",
  "sissy-squat",
  "glute-ham-raise",
  "stiff-leg-deadlift",
  "long-lever-single-leg-glute-bridge",
  "smith-lunge",
  "lunge-to-box",
  "medicine-ball-lunge-rotation",
  "smith-calf-raise",
  "frog-pump",
  "banded-around-the-world",
  "chest-supported-t-bar-row",
  "one-arm-machine-row",
  "croc-row",
  "deficit-pendlay-row",
  "cable-lat-pull-around",
  "one-arm-cable-lat-pulldown",
  "neutral-grip-pull-up",
  "pullover-machine",
  "cable-shrug",
  "kelso-shrug",
  "cable-fly-seated",
  "cable-fly-lying",
  "cable-press-around",
  "cable-chest-press",
  "cambered-bar-bench-press",
  "close-grip-incline-bench-press",
  "decline-dumbbell-press",
  "larsen-press",
  "deficit-push-up",
  "band-push-up",
  "weighted-push-up",
  "weighted-dips",
  "lean-in-lateral-raise",
  "chest-supported-lateral-raise",
  "side-lying-lateral-raise",
  "behind-body-cable-lateral-raise",
  "cable-y-raise",
  "lying-dumbbell-curl",
  "spider-curl",
  "overhead-cable-curl",
  "preacher-hammer-curl",
  "reverse-dumbbell-wrist-curl",
  "cross-body-cable-triceps-extension",
  "one-arm-overhead-dumbbell-extension",
  "jm-press",
  "katana-cable-extension",
  "cable-triceps-kickback",
  "reverse-grip-pushdown",
  "ab-mat-crunch",
  "swiss-ball-crunch",
  "decline-crunch",
  "lat-pulldown-crunch",
  "face-away-cable-crunch",
  "negative-leg-raise",
  "garhammer-raise",
  "front-lever-raise",
  "dragon-flag",
  "rkc-plank",
  "jump-rope",
  "single-leg-bound",
  "dumbbell-jump-squat",
]);

/**
 * The 138 exercises catalog 4 added (CATALOG_VERSION 4). The brief of an
 * own plan (`briefCatalog`) leaves them out unless the user prefers one, so
 * that it keeps its size; a proposal may still use any active exercise. The
 * planner itself uses them all.
 */
export const CATALOG_4_NEW_IDS: ReadonlySet<string> = new Set([
  "single-leg-calf-raise",
  "single-leg-dumbbell-calf-raise",
  "barbell-calf-raise",
  "eccentric-calf-raise",
  "single-leg-calf-raise-hold",
  "bent-knee-calf-raise",
  "seated-dumbbell-calf-raise",
  "soleus-wall-hold",
  "tibialis-raise",
  "banded-dorsiflexion",
  "split-squat",
  "dumbbell-split-squat",
  "bodyweight-reverse-lunge",
  "bodyweight-bulgarian-split-squat",
  "bodyweight-step-up",
  "lateral-step-up",
  "step-down",
  "skater-squat",
  "single-leg-box-squat",
  "single-leg-leg-press",
  "copenhagen-plank-short",
  "copenhagen-plank-long",
  "copenhagen-adduction",
  "side-lying-hip-adduction",
  "cable-hip-adduction",
  "adductor-squeeze",
  "band-assisted-nordic-curl",
  "slider-leg-curl",
  "wall-sit",
  "spanish-squat",
  "reverse-nordic",
  "terminal-knee-extension",
  "pogo-hops",
  "single-leg-pogo-hops",
  "bounding",
  "goblet-squat-kettlebell",
  "kettlebell-deadlift",
  "kettlebell-suitcase-deadlift",
  "kettlebell-front-rack-lunge",
  "dumbbell-deadlift",
  "dumbbell-sumo-squat",
  "dumbbell-lateral-lunge",
  "dumbbell-walking-lunge",
  "landmine-squat",
  "zercher-squat",
  "standing-leg-curl",
  "single-leg-extension",
  "box-sit-to-stand",
  "lateral-lunge",
  "cossack-squat",
  "band-squat",
  "bodyweight-single-leg-deadlift",
  "dumbbell-single-leg-deadlift",
  "side-plank-hip-abduction",
  "side-lying-hip-abduction",
  "clamshell",
  "hip-hike",
  "standing-band-hip-abduction",
  "cable-hip-abduction",
  "single-leg-hip-thrust",
  "single-leg-dumbbell-hip-thrust",
  "elevated-single-leg-bridge",
  "kettlebell-one-arm-swing",
  "dumbbell-hip-thrust",
  "dumbbell-curtsy-lunge",
  "hip-thrust-machine",
  "glute-kickback-machine",
  "band-good-morning",
  "band-pull-through",
  "band-glute-kickback",
  "plank",
  "side-plank",
  "side-plank-knees",
  "bird-dog",
  "suitcase-carry",
  "band-pallof-press",
  "kettlebell-suitcase-carry",
  "kettlebell-rack-carry",
  "kettlebell-windmill",
  "dumbbell-wood-chop",
  "landmine-rotation",
  "rotary-torso-machine",
  "hanging-knee-raise",
  "l-sit",
  "hollow-hold",
  "bear-hold",
  "plank-shoulder-tap",
  "reverse-plank",
  "stir-the-pot",
  "v-up",
  "banded-knee-drive",
  "psoas-march",
  "kettlebell-farmer-carry",
  "dumbbell-farmer-carry",
  "renegade-row",
  "pendlay-row",
  "meadows-row",
  "neutral-grip-lat-pulldown",
  "assisted-pull-up-machine",
  "back-extension-machine",
  "dead-hang",
  "scapular-pull-up",
  "negative-pull-up",
  "flexed-arm-hang",
  "australian-pull-up",
  "band-lat-pulldown",
  "superman-hold",
  "kettlebell-one-arm-press",
  "kettlebell-overhead-carry",
  "dumbbell-z-press",
  "dumbbell-push-press",
  "dumbbell-y-raise",
  "dumbbell-side-lying-external-rotation",
  "landmine-press",
  "lateral-raise-machine",
  "scapular-push-up",
  "pike-push-up",
  "elevated-pike-push-up",
  "wall-handstand-hold",
  "band-face-pull",
  "kettlebell-floor-press",
  "single-arm-cable-chest-press",
  "cable-fly-mid",
  "smith-incline-bench-press",
  "wall-push-up",
  "knee-push-up",
  "archer-push-up",
  "dumbbell-zottman-curl",
  "dumbbell-preacher-curl",
  "dumbbell-tate-press",
  "dumbbell-wrist-curl",
  "bayesian-curl",
  "dip-support-hold",
  "negative-dip",
  "band-assisted-dip",
  "band-curl",
  "band-triceps-pushdown",
  "band-overhead-triceps-extension",
]);

/** Everything added after catalog 3: kept out of own-plan briefs and swaps. */
export const LATER_CATALOG_IDS: ReadonlySet<string> = new Set([
  ...CATALOG_4_NEW_IDS,
  ...CATALOG_7_NEW_IDS,
  ...CATALOG_8_NEW_IDS,
]);

const BY_ID = new Map(STARTER_EXERCISES.map((e) => [e.exercise_id, e]));
export const starterExercise = (id: string) => BY_ID.get(id);

/** Where someone trains. `outdoor` means a park: bars, bodyweight, own bands. */
export type TrainingPlace = "gym" | "home" | "outdoor" | "mixed";

/**
 * What is available at a place.
 *
 * A gym has everything. At home and outdoors only what the user said they own,
 * plus the bars a calisthenics park always has. "Mixed" offers the gym's range:
 * the brief then asks for exercises that also work at home.
 */
function available(
  place: TrainingPlace,
  owned: readonly Equipment[],
): ReadonlySet<Requirement> {
  if (place === "gym" || place === "mixed")
    return new Set<Requirement>([...EQUIPMENT, "machine", "cable"]);
  if (place === "outdoor")
    return new Set<Requirement>([...owned, "pull_up_bar", "dip_bars"]);
  return new Set<Requirement>(owned);
}

/** The exercises a user can do where they train, in catalog order. */
export function exercisesFor(
  place: TrainingPlace | null,
  owned: readonly Equipment[] = [],
): StarterExercise[] {
  if (place === null) return [...STARTER_EXERCISES];
  const have = available(place, owned);
  return STARTER_EXERCISES.filter((exercise) =>
    exercise.needs.every((need) => have.has(need)),
  );
}
