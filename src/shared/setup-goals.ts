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

/** The suggestions the user kept: all but the deselected ones. */
export const chosenSetupGoals = (
  suggestions: readonly SuggestedGoal[],
  training: OnboardingProfile["training"],
) => {
  const out = new Set(training.goal_opt_out ?? []);
  return suggestions.filter((goal) => !out.has(goal.key));
};
