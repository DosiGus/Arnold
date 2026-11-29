/**
 * The goals a finished setup keeps (`suggestSetupGoals`), created like any
 * goal: through the workout service's write path with request id, audit and
 * receipt. A goal that already exists stays as it is.
 */
import type { SuggestedGoal } from "../../analytics/goal-suggestions.js";
import type { WorkoutLoggingService } from "./service.js";

export async function recordSetupGoals(
  service: WorkoutLoggingService,
  goals: readonly SuggestedGoal[],
  onboardingSessionId: string,
  context: unknown,
) {
  for (const goal of goals) {
    const response = await service.execute(
      "create_training_goal",
      {
        request_id: `setup-goal-${onboardingSessionId}-${goal.key}`,
        kind: goal.kind,
        ...(goal.exercise_id ? { exercise_id: goal.exercise_id } : {}),
        ...(goal.run_distance_m ? { run_distance_m: goal.run_distance_m } : {}),
        target_value: goal.target_value,
        source: "ui",
      },
      context,
    );
    if (!response.ok && response.error?.code !== "GOAL_EXISTS")
      throw new Error(response.error?.message ?? "Ziel nicht gespeichert.");
  }
}
