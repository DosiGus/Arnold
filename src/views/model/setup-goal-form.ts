/**
 * "Ziel hinzufügen" on the plan proposal: what a goal can be about, and the
 * form → a goal kept with the answers (`training.added_goals`), created when
 * the setup is finished. The target is checked like on the goals screen; it
 * is the user's own number, never filled in or guessed.
 */
import { traitRowOf } from "../../analytics/planner/exercise-traits.js";
import {
  STARTER_EXERCISES,
  starterExercise,
} from "../../shared/exercise-starter-catalog.js";
import type { AddedGoal } from "../../shared/onboarding-contract.js";
import { addedGoalKey } from "../../shared/setup-goals.js";
import type { Candidate } from "./exercise-choice.js";
import { createGoalInput, type GoalFormUnit } from "./goals.js";
import type { ProposalSession } from "./onboarding.js";

export type GoalExercise = Candidate & {
  /** False for body weight and assisted exercises: only repetitions count. */
  weighted: boolean;
};

const isWeighted = (basis: string | null | undefined) =>
  basis !== "bodyweight_only" && basis !== "assistance";

const CATALOG: readonly GoalExercise[] = STARTER_EXERCISES
  // A hold exercise counts seconds: there is no goal for that.
  .filter((e) => !traitRowOf(e.exercise_id)?.hold_s)
  .map((e) => ({ ...e, weighted: isWeighted(e.load_basis) }));

/**
 * The exercises a goal can be set for: those of the plan first (main lifts
 * before the others), then the whole catalog for the search. Exercises of the
 * user's own are known from the plan.
 */
export function goalExercises(sessions: Iterable<ProposalSession>): {
  inPlan: GoalExercise[];
  all: GoalExercise[];
} {
  const rows = [...sessions].flatMap((s) => s.rows).filter((r) => !r.hold);
  const byId = new Map(CATALOG.map((e) => [e.exercise_id, e]));
  const inPlan = new Map<string, GoalExercise>();
  for (const row of [
    ...rows.filter((r) => r.main),
    ...rows.filter((r) => !r.main),
  ]) {
    const id = row.exerciseId;
    if (!id || inPlan.has(id)) continue;
    const known = byId.get(id);
    if (known) inPlan.set(id, known);
    else if (!starterExercise(id))
      inPlan.set(id, {
        exercise_id: id,
        name_de: row.name,
        equipment_label: "",
        featured: false,
        level: "beginner",
        weighted: isWeighted(row.basis),
      });
  }
  return {
    inPlan: [...inPlan.values()],
    all: [
      ...[...inPlan.values()].filter((e) => !byId.has(e.exercise_id)),
      ...CATALOG,
    ],
  };
}

/** The form's text → the goal to keep, or why it cannot be. */
export function addedGoalOf(form: {
  choice: string;
  unit: GoalFormUnit;
  target: string;
}): { ok: true; goal: AddedGoal } | { ok: false; error: string } {
  const built = createGoalInput(form, "");
  if (!built.ok) return built;
  const { kind, exercise_id, run_distance_m, target_value } =
    built.input as AddedGoal;
  return {
    ok: true,
    goal: {
      kind,
      ...(exercise_id === undefined ? {} : { exercise_id }),
      ...(run_distance_m === undefined ? {} : { run_distance_m }),
      target_value,
    },
  };
}

/** The list with the goal; one for the same thing is replaced. */
export const withAddedGoal = (
  goals: readonly AddedGoal[],
  goal: AddedGoal,
): AddedGoal[] => [
  ...goals.filter((g) => addedGoalKey(g) !== addedGoalKey(goal)),
  goal,
];
