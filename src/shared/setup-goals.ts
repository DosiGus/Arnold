/**
 * The goal suggestions of a setup, from its stored answers: the bridge
 * between the onboarding profile and `src/analytics/goal-suggestions.ts`.
 */
import {
  suggestSetupGoals,
  type SuggestedGoal,
} from "../analytics/goal-suggestions.js";
import {
  modulesOf,
  normalizeKnownLoads,
  type AddedGoal,
  type OnboardingProfile,
} from "./onboarding-contract.js";

/** The suggestions for a setup's answers and proposed plan. */
export function suggestionsForSetup(
  training: OnboardingProfile["training"],
  planExerciseIds: readonly string[],
  today: string,
): SuggestedGoal[] {
  const ref = training.run?.reference;
  return suggestSetupGoals({
    known_loads: normalizeKnownLoads(training.known_loads),
    known_pull_up: training.known_pull_up ?? null,
    run_reference: ref ? { ...ref } : null,
    running: modulesOf(training).running,
    plan_exercise_ids: planExerciseIds,
    today,
  });
}

/** A goal the finish creates: a kept suggestion or one the user named. */
export type SetupGoal = Pick<
  SuggestedGoal,
  "key" | "exercise_id" | "run_distance_m" | "target_value"
> & { kind: AddedGoal["kind"] };

/** The goals named during the setup, keyed like the suggestions. */
export const addedSetupGoals = (
  training: OnboardingProfile["training"],
): SetupGoal[] =>
  (training.added_goals ?? []).map((goal) => ({
    key: `${goal.kind}:${goal.exercise_id ?? goal.run_distance_m ?? "self"}`,
    kind: goal.kind,
    exercise_id: goal.exercise_id ?? null,
    run_distance_m: goal.run_distance_m ?? null,
    target_value: goal.target_value,
  }));

/** The suggestions the user kept: all but the deselected ones. */
export const chosenSetupGoals = (
  suggestions: readonly SuggestedGoal[],
  training: OnboardingProfile["training"],
) => {
  const out = new Set(training.goal_opt_out ?? []);
  return suggestions.filter((goal) => !out.has(goal.key));
};
