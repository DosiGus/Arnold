/**
 * The lists for swapping and adding exercises: the search over what the
 * server offers (`get_exercise_alternatives`, which alone decides what is
 * allowed), usual exercises first, and the targets a new exercise starts with.
 */
import type { ExerciseAlternatives } from "../../shared/exercise-alternatives-contract.js";
import { searchKey } from "../../shared/exercise-search.js";
import {
  EXERCISE_LEVELS,
  LATER_CATALOG_IDS,
  MUSCLE_GROUP_LABEL,
  MUSCLE_LABEL,
  starterExercise,
  type MuscleGroup,
  type StarterExercise,
} from "../../shared/exercise-starter-catalog.js";

/** A list is short enough to leave "Abbrechen" within reach. */
export const CHOICES_SHOWN = 8;

export type Choice = Pick<
  StarterExercise,
  "exercise_id" | "name_de" | "equipment_label"
>;

/** One offered exercise with what the catalog knows about it. */
export type Candidate = Choice &
  Pick<StarterExercise, "featured" | "level"> & {
    name_en?: string | null;
    mechanic?: StarterExercise["mechanic"];
    muscle_group?: MuscleGroup;
    primary_muscles?: StarterExercise["primary_muscles"];
    /** A hold exercise: its usual seconds. */
    hold_s?: number;
  };

/**
 * The server's offer with the catalog's names. The user's own exercises bring
 * theirs; an id this card's catalog does not know yet is left out.
 */
export function candidatesOf(
  offered: ExerciseAlternatives["offered"],
): Candidate[] {
  return offered.flatMap(({ exercise_id, hold_s, ...own }): Candidate[] => {
    const hold = hold_s ? { hold_s } : {};
    const known = starterExercise(exercise_id);
    if (known) return [{ ...known, ...hold }];
    return own.name_de
      ? [
          {
            exercise_id,
            name_de: own.name_de,
            equipment_label: own.equipment_label ?? "",
            featured: false,
            level: "beginner",
            ...hold,
          },
        ]
      : [];
  });
}

/**
 * How usual an exercise is in a gym, from the catalog's own fields, compared
 * in order (higher first): the basic lifts (`featured`), then the easier
 * level, then the catalog before its later special variants.
 */
const commonness = (
  e: Pick<StarterExercise, "exercise_id" | "featured" | "level">,
): number[] => [
  Number(e.featured),
  -EXERCISE_LEVELS.indexOf(e.level),
  Number(!LATER_CATALOG_IDS.has(e.exercise_id)),
];

/** Sorts two rank lists, higher first. */
const compareRanks = (a: number[], b: number[]) => {
  const at = a.findIndex((value, i) => value !== b[i]);
  return at < 0 ? 0 : b[at] - a[at];
};

/** Basic lifts first, then easier, then older catalog; ties keep its order. */
const usualFirst = (list: readonly Candidate[]) =>
  [...list].sort((a, b) => compareRanks(commonness(a), commonness(b)));

/**
 * The exercises whose German or English name, equipment or muscle holds every
 * word of the query. The exercise named exactly stands first, then those found
 * without the muscle, among them the usual ones.
 */
export function searchChoices(
  query: string,
  offered: readonly Candidate[],
  present: ReadonlySet<string>,
): Candidate[] {
  const wanted = searchKey(query);
  if (!wanted) return [];
  const words = wanted.split(" ");
  const holds = (text: string) => {
    const key = searchKey(text);
    return words.every((w) => key.includes(w));
  };
  const named = (e: Candidate) =>
    `${e.name_de} ${e.name_en ?? ""} ${e.equipment_label}`;
  const muscles = (e: Candidate) =>
    [
      e.muscle_group && MUSCLE_GROUP_LABEL[e.muscle_group],
      ...(e.primary_muscles ?? []).map((m) => MUSCLE_LABEL[m]),
    ].join(" ");
  const hits = offered.filter(
    (e) => !present.has(e.exercise_id) && holds(`${named(e)} ${muscles(e)}`),
  );
  const rank = (e: Candidate) => [
    Number(searchKey(e.name_de) === wanted),
    Number(holds(named(e))),
    Number(e.featured),
    Number(searchKey(e.name_de).startsWith(wanted)),
    ...commonness(e),
  ];
  return hits.sort((a, b) => compareRanks(rank(a), rank(b)));
}

/**
 * What "Übung hinzufügen" lists before a search: the usual exercises for the
 * session's muscle groups, one group after the other.
 */
export function suggestedChoices(
  offered: readonly Candidate[],
  present: ReadonlySet<string>,
): Candidate[] {
  const groups: MuscleGroup[] = [
    ...new Set(
      [...present].flatMap((id) => starterExercise(id)?.muscle_group ?? []),
    ),
  ];
  const free = usualFirst(offered.filter((e) => !present.has(e.exercise_id)));
  const perGroup = (groups.length ? groups : [null]).map((group) =>
    free.filter((e) => group === null || e.muscle_group === group),
  );
  const out: Candidate[] = [];
  for (let i = 0; out.length < CHOICES_SHOWN; i++) {
    const next = perGroup.flatMap((list) => list[i] ?? []);
    if (!next.length) break;
    out.push(...next);
  }
  return out.slice(0, CHOICES_SHOWN);
}

/** A new exercise starts as an accessory: never more sets than this. */
const NEW_SETS_MAX = 3;
const NEW_REPS = { compound: [8, 12], isolation: [10, 15] } as const;

/**
 * The targets a newly added exercise starts with: like the session's last
 * accessory of the same kind of movement, never like its main lift; without
 * one the usual range. A hold exercise gets its usual seconds.
 */
export function newExerciseTargets(
  exercise: Pick<Candidate, "mechanic" | "hold_s">,
  rows: readonly {
    exerciseId?: string;
    sets: number | null;
    repMin: number | null;
    repMax: number | null;
    hold: boolean;
    main: boolean;
  }[],
):
  | { target_sets: number; target_seconds: number }
  | { target_sets: number; rep_min: number; rep_max: number } {
  const mechanic = exercise.mechanic ?? "compound";
  // Newest last in the session: the last accessory is looked at first.
  const accessories = rows.filter((r) => !r.main).reverse();
  const peer = accessories.find(
    (r) =>
      !r.hold &&
      r.repMin &&
      r.repMax &&
      starterExercise(r.exerciseId ?? "")?.mechanic === mechanic,
  );
  const sets = Math.min(
    NEW_SETS_MAX,
    peer?.sets ?? accessories.find((r) => r.sets)?.sets ?? NEW_SETS_MAX,
  );
  return exercise.hold_s
    ? { target_sets: sets, target_seconds: exercise.hold_s }
    : {
        target_sets: sets,
        rep_min: peer?.repMin ?? NEW_REPS[mechanic][0],
        rep_max: peer?.repMax ?? NEW_REPS[mechanic][1],
      };
}
