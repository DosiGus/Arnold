/**
 * The exercises the plan's lists offer when the user swaps or adds one: what
 * can be done where they train, without the ones they avoid or that load a
 * spared area highly, usual ones first. Catalog facts only; whether a plan
 * takes the choice stays with the server.
 */
import {
  highLoadIds,
  traitRowOf,
} from "../../analytics/planner/exercise-traits.js";
import { activeTempAreas } from "../../analytics/planner/protect-temp.js";
import { pullUpTooHard } from "../../analytics/start-load.js";
import {
  commonness,
  compareRanks,
} from "../../shared/exercise-alternatives.js";
import { searchKey } from "../../shared/exercise-search.js";
import {
  exercisesFor,
  starterExercise,
  type MuscleGroup,
  type StarterExercise,
} from "../../shared/exercise-starter-catalog.js";
import type { OnboardingProfile } from "../../shared/onboarding-contract.js";

/** A list is short enough to leave "Abbrechen" within reach. */
export const CHOICES_SHOWN = 8;

export type Choice = Pick<
  StarterExercise,
  "exercise_id" | "name_de" | "equipment_label"
>;

/**
 * The catalog exercises open to this user; without a stored setup nothing is
 * known about place or wishes, so all of them.
 */
export function offeredExercisesOf(
  profile: OnboardingProfile | null | undefined,
  today: string,
): StarterExercise[] {
  const training = profile?.training;
  const person = profile?.person;
  const areas = [
    ...(person?.protect_areas ?? []),
    ...activeTempAreas(person?.protect_areas_temp ?? [], today),
  ];
  const excluded = new Set([
    ...(training?.avoided_exercise_ids ?? []),
    ...highLoadIds(areas),
  ]);
  return exercisesFor(
    training?.environment ?? null,
    training?.equipment ?? [],
  ).filter(
    (e) =>
      !excluded.has(e.exercise_id) &&
      // A pull-up the user's own maximum cannot carry.
      !pullUpTooHard(
        { exercise_id: e.exercise_id },
        training?.known_pull_up ?? null,
      ),
  );
}

/** Basic lifts first, then easier, then older catalog; ties keep its order. */
const usualFirst = (list: readonly StarterExercise[]) =>
  [...list].sort((a, b) => compareRanks(commonness(a), commonness(b)));

const choiceOf = ({
  exercise_id,
  name_de,
  equipment_label,
}: StarterExercise): Choice => ({ exercise_id, name_de, equipment_label });

/**
 * The exercises whose German or English name or equipment holds every word of
 * the query. The exercise named exactly stands first, then the usual ones.
 */
export function searchChoices(
  query: string,
  offered: readonly StarterExercise[],
  present: ReadonlySet<string>,
): Choice[] {
  const wanted = searchKey(query);
  if (!wanted) return [];
  const words = wanted.split(" ");
  const hits = offered.filter((e) => {
    if (present.has(e.exercise_id)) return false;
    const text = searchKey(
      `${e.name_de} ${e.name_en ?? ""} ${e.equipment_label}`,
    );
    return words.every((w) => text.includes(w));
  });
  const rank = (e: StarterExercise) => [
    Number(searchKey(e.name_de) === wanted),
    Number(e.featured),
    Number(searchKey(e.name_de).startsWith(wanted)),
    ...commonness(e),
  ];
  return hits.sort((a, b) => compareRanks(rank(a), rank(b))).map(choiceOf);
}

/**
 * What "Übung hinzufügen" lists before a search: the usual strength exercises
 * for the session's muscle groups, one group after the other.
 */
export function suggestedChoices(
  offered: readonly StarterExercise[],
  present: ReadonlySet<string>,
): Choice[] {
  const groups: MuscleGroup[] = [
    ...new Set(
      [...present].flatMap((id) => starterExercise(id)?.muscle_group ?? []),
    ),
  ];
  const free = usualFirst(
    offered.filter((e) => e.kind === "strength" && !present.has(e.exercise_id)),
  );
  const perGroup = (groups.length ? groups : [null]).map((group) =>
    free.filter((e) => group === null || e.muscle_group === group),
  );
  const out: StarterExercise[] = [];
  for (let i = 0; out.length < CHOICES_SHOWN; i++) {
    const next = perGroup.flatMap((list) => list[i] ?? []);
    if (!next.length) break;
    out.push(...next);
  }
  return out.slice(0, CHOICES_SHOWN).map(choiceOf);
}

/** Sets and repetitions of a new position without a neighbour to copy. */
const NEW_TARGETS = { sets: 3, repMin: 8, repMax: 12 } as const;

/**
 * The targets a newly added exercise starts with: like the first comparable
 * exercise of the session, a hold exercise with its usual seconds.
 */
export function newExerciseTargets(
  exerciseId: string,
  rows: readonly {
    sets: number | null;
    repMin: number | null;
    repMax: number | null;
    hold: boolean;
  }[],
):
  | { target_sets: number; target_seconds: number }
  | { target_sets: number; rep_min: number; rep_max: number } {
  const seconds = traitRowOf(exerciseId)?.hold_s ?? null;
  const peer = rows.find((r) => !r.hold && r.repMin && r.repMax);
  const sets = peer?.sets ?? rows.find((r) => r.sets)?.sets ?? NEW_TARGETS.sets;
  return seconds !== null
    ? { target_sets: sets, target_seconds: seconds }
    : {
        target_sets: sets,
        rep_min: peer?.repMin ?? NEW_TARGETS.repMin,
        rep_max: peer?.repMax ?? NEW_TARGETS.repMax,
      };
}
