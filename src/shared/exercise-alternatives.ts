/**
 * Which catalog exercises can stand in for another one. Pure and
 * deterministic; knows only the catalog, not a user's account
 * (`analytics/alternatives.ts` works on the account's own exercise rows).
 */
import {
  LATER_CATALOG_IDS,
  EXERCISE_LEVELS,
  STARTER_EXERCISES,
  starterExercise,
  type Requirement,
  type StarterExercise,
} from "./exercise-starter-catalog.js";

export const MAX_ALTERNATIVES = 6;

export interface AlternativeOptions {
  /** The equipment there is. Bodyweight always is. Omitted: no restriction. */
  available?: readonly Requirement[];
  /** Ids not to offer: already in the workout, or avoided by the user. */
  exclude?: readonly string[];
}

export type ExerciseAlternative = Pick<
  StarterExercise,
  "exercise_id" | "name_de" | "equipment_label"
>;

const levelOf = (e: Pick<StarterExercise, "level">) =>
  EXERCISE_LEVELS.indexOf(e.level);

/** How many of the source's primary muscles the candidate trains too. */
const sharedPrimaries = (source: StarterExercise, other: StarterExercise) =>
  source.primary_muscles.filter((m) => other.primary_muscles.includes(m))
    .length;

/**
 * The catalog knows one shoulder muscle. These work its rear part, whatever
 * their family says.
 */
const REAR_SHOULDER = new Set([
  "face-pull",
  "reverse-fly-machine",
  "cable-rear-delt-fly",
  "rear-delt-raise",
  "band-pull-apart",
  "dumbbell-y-raise",
  "band-face-pull",
]);
const pattern = (e: StarterExercise) =>
  REAR_SHOULDER.has(e.exercise_id) ? "rear_shoulder" : e.family_key;

/** Pushing and pulling a weight are no substitutes for each other. */
const DIRECTION: Record<string, "push" | "pull"> = {
  press: "push",
  pull: "pull",
  row: "pull",
};
const opposed = (a: StarterExercise, b: StarterExercise) => {
  const from = DIRECTION[a.family_key];
  const to = DIRECTION[b.family_key];
  return from !== undefined && to !== undefined && from !== to;
};

/**
 * How usual an exercise is in a gym, from the catalog's own fields, compared
 * in order (higher first): the basic lifts (`featured`), then the easier
 * level, then the catalog before its later special variants.
 */
export const commonness = (
  e: Pick<StarterExercise, "exercise_id" | "featured" | "level">,
): number[] => [
  Number(e.featured),
  -levelOf(e),
  Number(!LATER_CATALOG_IDS.has(e.exercise_id)),
];

/** Compared in order, higher is better. */
function rank(source: StarterExercise, other: StarterExercise): number[] {
  return [
    Number(pattern(other) === pattern(source)),
    Number(!opposed(source, other)),
    // The same muscles first; among equally close ones the usual exercise.
    sharedPrimaries(source, other) / source.primary_muscles.length,
    // Less if it is mostly for something else (a get-up for the shoulders).
    sharedPrimaries(source, other) / other.primary_muscles.length,
    ...commonness(other),
    Number(other.mechanic === source.mechanic),
    // Sets apart movements of one muscle: a face pull is not a press.
    Number(
      source.secondary_muscles.some((m) => other.secondary_muscles.includes(m)),
    ),
    Number(other.muscle_group === source.muscle_group),
  ];
}

/** Sorts two rank lists, higher first. */
export const compareRanks = (a: number[], b: number[]) => {
  const at = a.findIndex((value, i) => value !== b[i]);
  return at < 0 ? 0 : b[at] - a[at];
};

/**
 * Up to six alternatives, best first. Each shares a primary muscle, is the
 * same sort of work (strength, or jumps and fast lifts) and is at most one
 * level harder. Ties keep the catalog's order. An unknown id has none.
 */
export function similarExercises(
  exerciseId: string,
  options: AlternativeOptions = {},
): ExerciseAlternative[] {
  const source = starterExercise(exerciseId);
  if (!source) return [];
  const excluded = new Set([exerciseId, ...(options.exclude ?? [])]);
  const available = options.available && new Set(options.available);
  return STARTER_EXERCISES.filter(
    (other) =>
      !excluded.has(other.exercise_id) &&
      // Catalog 4 and later is not offered as a swap unless the swapped
      // exercise is itself new (W1-04, OR-07).
      (!LATER_CATALOG_IDS.has(other.exercise_id) ||
        LATER_CATALOG_IDS.has(exerciseId)) &&
      sharedPrimaries(source, other) > 0 &&
      (other.kind === "strength") === (source.kind === "strength") &&
      levelOf(other) <= levelOf(source) + 1 &&
      (!available || other.needs.every((need) => available.has(need))),
  )
    .sort((a, b) => compareRanks(rank(source, a), rank(source, b)))
    .slice(0, MAX_ALTERNATIVES)
    .map(({ exercise_id, name_de, equipment_label }) => ({
      exercise_id,
      name_de,
      equipment_label,
    }));
}
