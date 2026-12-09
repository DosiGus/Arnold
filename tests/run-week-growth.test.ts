/**
 * Tester round 2 (09.12.2026): which run sessions of the active plan may grow
 * beyond their stored minutes in the run week (`runGrowthOf`). Only runs of a
 * planner v2 plan whose stored minutes are still the start of their scaffold
 * slot, on their own day and with room in the slot's time budget.
 */
import { describe, expect, it } from "vitest";
import { runGrowthOf, weekSessionInputs } from "../src/server/run/week.js";
import type {
  ArnoldPlanRunSession,
  ArnoldPlanVersion,
} from "../src/shared/arnold-schema-v1.js";

type Slot = {
  run_slot_id: string;
  run_type: string;
  minutes_min: number;
  minutes_max: number;
  budget_min: number;
  placement: "own_day" | "after_strength";
  is_race: boolean;
};

const slot = (over: Partial<Slot> & { run_slot_id: string }): Slot => ({
  run_type: "long",
  minutes_min: 45,
  minutes_max: 45,
  budget_min: 180,
  placement: "own_day",
  is_race: false,
  ...over,
});

const planOf = (
  slots: Slot[],
  bindings: Record<string, string>,
): Pick<ArnoldPlanVersion, "week_scaffold"> =>
  ({
    week_scaffold: {
      kind: "planned",
      template: { runs: slots },
      bindings,
    },
  }) as unknown as Pick<ArnoldPlanVersion, "week_scaffold">;

const session = (
  session_id: string,
  run_type: ArnoldPlanRunSession["run_type"],
  minutes: [number, number],
) =>
  ({
    session_id,
    session_order: 1,
    session_name: "Lauf",
    run_type,
    template: { level: 2, minutes },
    preferred_weekday: null,
  }) as unknown as ArnoldPlanRunSession;

describe("runGrowthOf", () => {
  const slots = [
    slot({ run_slot_id: "R1" }),
    slot({
      run_slot_id: "R2",
      run_type: "base",
      minutes_min: 20,
      minutes_max: 30,
      budget_min: 60,
    }),
    slot({
      run_slot_id: "R3",
      run_type: "base",
      minutes_min: 25,
      minutes_max: 25,
      budget_min: 60,
      placement: "after_strength",
    }),
    slot({
      run_slot_id: "R4",
      run_type: "base",
      minutes_min: 30,
      minutes_max: 30,
      budget_min: 60,
    }),
    slot({
      run_slot_id: "R5",
      run_type: "base",
      minutes_min: 60,
      minutes_max: 60,
      budget_min: 60,
    }),
  ];
  const bindings = {
    "r:R1": "s1",
    "r:R2": "s2",
    "r:R3": "s3",
    "r:R4": "s4",
    "r:R5": "s5",
  };
  const sessions = [
    session("s1", "long", [45, 45]),
    session("s2", "base", [20, 30]),
    session("s3", "base", [25, 25]),
    // the user changed the range: it stays fixed
    session("s4", "base", [40, 40]),
    // no room in the time budget
    session("s5", "base", [60, 60]),
  ];

  it("gives the slot's time budget to untouched own-day runs", () => {
    const growth = runGrowthOf(planOf(slots, bindings), sessions);
    expect([...growth.entries()]).toEqual([
      ["s1", { budget_min: 180 }],
      ["s2", { budget_min: 60 }],
    ]);
    const inputs = weekSessionInputs(sessions, growth);
    expect(inputs.map((s) => s.growth)).toEqual([
      { budget_min: 180 },
      { budget_min: 60 },
      null,
      null,
      null,
    ]);
    expect(inputs[0].level).toBe(2);
  });

  it("grows nothing on route v1 or without a planned scaffold", () => {
    expect(runGrowthOf(planOf(slots, bindings), sessions, "v1").size).toBe(0);
    expect(
      runGrowthOf(
        { week_scaffold: undefined } as Pick<
          ArnoldPlanVersion,
          "week_scaffold"
        >,
        sessions,
      ).size,
    ).toBe(0);
    expect(weekSessionInputs(sessions).every((s) => s.growth === null)).toBe(
      true,
    );
  });

  it("grows nothing when the session's run type differs from its slot", () => {
    const growth = runGrowthOf(planOf(slots, bindings), [
      session("s1", "base", [45, 45]),
    ]);
    expect(growth.size).toBe(0);
  });
});
