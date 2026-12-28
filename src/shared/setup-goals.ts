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

/** Metres of a race goal; "fitness" is none. */
const RACE_METERS = {
  "5k": 5000,
  "10k": 10000,
  half_marathon: 21097,
} as const;

/** The suggestions for a setup's answers and proposed plan. */
export function suggestionsForSetup(
  training: OnboardingProfile["training"],
  planExerciseIds: readonly string[],
  today: string,
): SuggestedGoal[] {
  const ref = training.run?.reference;
  const goal = training.run?.goal;
  // A date or a time makes it a race; the goal alone also stands for the
  // speed work the card's answers ask for.
  const race =
    goal &&
    goal !== "fitness" &&
    (training.run?.race_date ?? today) >= today &&
    (goal === "half_marathon" ||
      training.run?.race_date !== undefined ||
      training.run?.target_time_s !== undefined)
      ? {
          distance_m: RACE_METERS[goal],
          target_time_s: training.run?.target_time_s ?? null,
        }
      : null;
  return suggestSetupGoals({
    known_loads: normalizeKnownLoads(training.known_loads),
    known_pull_up: training.known_pull_up ?? null,
    run_reference: ref ? { ...ref } : null,
    running: modulesOf(training).running,
    race,
    running_first:
      training.priority_override === "running" ||
      (training.priority_override === undefined &&
        training.primary_goal === "endurance_running"),
    plan_exercise_ids: planExerciseIds,
    today,
  });
}

/** A goal the finish creates: a kept suggestion or one the user named. */
export type SetupGoal = Pick<
  SuggestedGoal,
  "key" | "exercise_id" | "run_distance_m" | "target_value"
> & { kind: AddedGoal["kind"] };

/** A named goal's key, like the suggestions': one goal per exercise or distance. */
export const addedGoalKey = (goal: AddedGoal) =>
  `${goal.kind}:${goal.exercise_id ?? goal.run_distance_m ?? "self"}`;

/** The goals named during the setup, keyed like the suggestions. */
export const addedSetupGoals = (
  training: OnboardingProfile["training"],
): SetupGoal[] =>
  (training.added_goals ?? []).map((goal) => ({
    key: addedGoalKey(goal),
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
