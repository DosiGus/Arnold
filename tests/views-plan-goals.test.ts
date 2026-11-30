/** The plan's goal line: Arnold's numbers, unknown progress never 0 %. */
import { describe, expect, it } from "vitest";
import type { HomeGoal } from "../src/shared/arnold-view";
import { planGoalLines } from "../src/views/model/plan-goals";

const goal = (over: Partial<HomeGoal>) =>
  ({
    kind: "exercise_load",
    exercise_id: "bench",
    unit: "kg",
    target_value: 132.5,
    progress: 0.4,
    ...over,
  }) as HomeGoal;

describe("planGoalLines", () => {
  it("names target and progress, the load goal before the reps goal", () => {
    const lines = planGoalLines({
      goals: [
        goal({ kind: "exercise_reps", unit: "reps", target_value: 15 }),
        goal({}),
      ],
    });
    expect([...lines]).toEqual([["bench", "Ziel 132,5 kg · 40 % geschafft"]]);
  });

  it("leaves unknown progress out and skips goals without an exercise", () => {
    const lines = planGoalLines({
      goals: [
        goal({
          kind: "exercise_reps",
          exercise_id: "pull-up",
          unit: "reps",
          target_value: 12,
          progress: null,
        }),
        goal({ kind: "body_weight", exercise_id: null }),
      ],
    });
    expect([...lines]).toEqual([["pull-up", "Ziel 12 Wdh."]]);
  });
});
