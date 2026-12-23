/**
 * The goals a finished setup keeps (`suggestSetupGoals`), created like any
 * goal: through the workout service's write path with request id, audit and
 * receipt. A goal that already exists stays as it is; one that is refused does
 * not keep the others from being created.
 */
import type { SetupGoal } from "../../shared/setup-goals.js";
import type { WorkoutLoggingService } from "./service.js";

export async function recordSetupGoals(
  service: WorkoutLoggingService,
  goals: readonly SetupGoal[],
  onboardingSessionId: string,
  context: unknown,
) {
  let refused: string | undefined;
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
      refused ??= response.error?.message ?? "Ziel nicht gespeichert.";
  }
  if (refused !== undefined) throw new Error(refused);
}
