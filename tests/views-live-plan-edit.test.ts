import { describe, expect, it } from "vitest";
import { editsForDraft, itemIdMap } from "../src/views/model/live-plan-edit";

const item = (id: string, exercise: string, status = "active") => ({
  plan_item_id: id,
  exercise_id: exercise,
  status,
});
const plan = (sessions: Record<string, ReturnType<typeof item>[]>) =>
  ({
    sessions: Object.entries(sessions).map(([session_id, exercises]) => ({
      session_id,
      exercises,
    })),
  }) as never;

describe("a change to the active plan goes to its draft (23.12.2026)", () => {
  const active = plan({
    s1: [item("a1", "bench"), item("a0", "old", "removed"), item("a2", "row")],
    s2: [item("a3", "squat")],
  });
  const draft = plan({
    s1: [item("d1", "bench"), item("d2", "row")],
    s2: [item("d3", "squat")],
  });

  it("maps every position to its twin in the copy", () => {
    expect([...itemIdMap(active, draft)!]).toEqual([
      ["a1", "d1"],
      ["a2", "d2"],
      ["a3", "d3"],
    ]);
  });

  it("rewrites the ids inside the edits, sessions stay", () => {
    expect(
      editsForDraft(
        [
          {
            type: "replace_plan_exercise",
            plan_item_id: "a2",
            exercise_id: "pull-up",
          },
          {
            type: "reorder_plan_exercises",
            session_id: "s1",
            plan_item_ids: ["a2", "a1"],
          },
        ] as never,
        active,
        draft,
      ),
    ).toEqual([
      {
        type: "replace_plan_exercise",
        plan_item_id: "d2",
        exercise_id: "pull-up",
      },
      {
        type: "reorder_plan_exercises",
        session_id: "s1",
        plan_item_ids: ["d2", "d1"],
      },
    ]);
  });

  it("writes nothing when the copy does not mirror the plan", () => {
    const other = plan({
      s1: [item("d1", "bench"), item("d2", "curl")],
      s2: [item("d3", "squat")],
    });
    expect(editsForDraft([] as never, active, other)).toBeNull();
    expect(
      editsForDraft([] as never, active, plan({ s1: [item("d1", "bench")] })),
    ).toBeNull();
  });
});
