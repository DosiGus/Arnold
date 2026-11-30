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
export const CATALOG_VERSION = 3;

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
