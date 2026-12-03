import { describe, expect, it } from "vitest";
import { RUN_TYPE_RPE as CONSTANT_RPE } from "../src/analytics/planner/constants";
import {
  RUN_TYPE_RPE,
  countsAsHard,
  intensityClassOf,
  isLegDemandingRun,
  maxHardRuns,
  spacingRoleOf,
  type MaxHardRunsInput,
} from "../src/analytics/planner/run-classes";
import { isHardRun } from "../src/analytics/running/interference";
import { HARD_RUN_TYPES, RUN_TYPES } from "../src/shared/run-contract";

describe("intensity class (F43, R-F43-01, D-027)", () => {
  it("puts every run type into one class, as in the table", () => {
    expect(
      Object.fromEntries(RUN_TYPES.map((t) => [t, intensityClassOf(t)])),
    ).toEqual({
      recovery: "easy",
      base: "easy",
      long: "easy",
      progression: "moderate",
      tempo: "hard",
      threshold_intervals: "hard",
      intervals: "hard",
      repetitions: "hard",
      strides: "easy",
      hills: "hard",
      fartlek: "moderate",
      run_walk: "easy",
      test: "hard",
      free: "easy",
    });
  });

  it("counts moderate and hard as hard, and agrees with HARD_RUN_TYPES (single source)", () => {
    for (const type of RUN_TYPES) {
      expect(countsAsHard({ run_type: type })).toBe(
        HARD_RUN_TYPES.includes(type),
      );
      expect(isHardRun(type)).toBe(HARD_RUN_TYPES.includes(type));
    }
    expect(countsAsHard({ run_type: "fartlek" })).toBe(true);
    expect(countsAsHard({ run_type: "progression" })).toBe(true);
    expect(countsAsHard({ run_type: "long" })).toBe(false);
    expect(countsAsHard({ run_type: "strides" })).toBe(false);
  });

  it("never counts a race as hard, even with run_type test (G-13)", () => {
    for (const type of RUN_TYPES)
      expect(countsAsHard({ run_type: type, is_race: true })).toBe(false);
    expect(countsAsHard({ run_type: "test", is_race: true })).toBe(false);
    expect(countsAsHard({ run_type: "test", is_race: false })).toBe(true);
    expect(countsAsHard({ run_type: "test", is_race: null })).toBe(true);
  });

  it("keeps the race hard for the distances", () => {
    expect(spacingRoleOf({ run_type: "test", is_race: true })).toBe("hard");
    expect(spacingRoleOf({ run_type: "base", is_race: true })).toBe("hard");
  });
});

describe("leg-demanding run (R-F43-03, D-047) and the role for the distances", () => {
  it("is hard, long, or easy from 75 minutes", () => {
    expect(isLegDemandingRun({ run_type: "tempo" })).toBe(true);
    expect(isLegDemandingRun({ run_type: "fartlek" })).toBe(true);
    expect(isLegDemandingRun({ run_type: "long" })).toBe(true);
    expect(isLegDemandingRun({ run_type: "base", minutes: 74 })).toBe(false);
    expect(isLegDemandingRun({ run_type: "base", minutes: 75 })).toBe(true);
    expect(isLegDemandingRun({ run_type: "base", minutes: null })).toBe(false);
    expect(isLegDemandingRun({ run_type: "strides" })).toBe(false);
  });

  it("gives a long run its own role, not the hard one (R-F43-04)", () => {
    expect(spacingRoleOf({ run_type: "long" })).toBe("long");
    expect(spacingRoleOf({ run_type: "base", minutes: 80 })).toBe("long");
    expect(spacingRoleOf({ run_type: "progression" })).toBe("hard");
    expect(spacingRoleOf({ run_type: "recovery", minutes: 30 })).toBe("easy");
  });
});

describe("RUN_TYPE_RPE (U-a-29)", () => {
  it("is the constant, with fartlek and progression [4, 6]", () => {
    expect(RUN_TYPE_RPE).toBe(CONSTANT_RPE);
    expect(RUN_TYPE_RPE.fartlek).toEqual([4, 6]);
    expect(RUN_TYPE_RPE.progression).toEqual([4, 6]);
    expect(RUN_TYPE_RPE.long).toEqual([2, 4]);
  });
});

describe("maxHardRuns (F44, OR-11)", () => {
  const base: MaxHardRunsInput = {
    runs_per_week: 4,
    priority: "running",
    run_level: "intermediate",
    fitness_goal: false,
    base_phase: false,
    beginner_days_since_start: null,
    pause_days: null,
    physical_job_early: false,
  };
  const max = (over: Partial<MaxHardRunsInput>) =>
    maxHardRuns({ ...base, ...over });

  it("follows min(2, floor(runs / 2)): 1 run 0, 2 and 3 runs 1, 4 and more 2", () => {
    expect(
      [0, 1, 2, 3, 4, 5, 7].map((runs_per_week) => max({ runs_per_week })),
    ).toEqual([0, 0, 1, 1, 2, 2, 2]);
  });

  it("caps at 1 for strength priority, balanced (advanced with 4 runs: 2) and a beginner", () => {
    expect(max({ priority: "strength" })).toBe(1);
    expect(max({ priority: "balanced" })).toBe(1);
    expect(max({ priority: "balanced", run_level: "advanced" })).toBe(2);
    expect(
      max({ priority: "balanced", run_level: "advanced", runs_per_week: 3 }),
    ).toBe(1);
    expect(max({ run_level: "beginner" })).toBe(1);
  });

  it("gives 0 for a beginner in the first 28 days, and 1 on day 28", () => {
    expect(max({ run_level: "beginner", beginner_days_since_start: 27 })).toBe(
      0,
    );
    expect(max({ run_level: "beginner", beginner_days_since_start: 28 })).toBe(
      1,
    );
  });

  it("caps at 1 for fit-bleiben, the base phase and a physical job in the first weeks", () => {
    expect(max({ fitness_goal: true })).toBe(1);
    expect(max({ base_phase: true })).toBe(1);
    expect(max({ physical_job_early: true })).toBe(1);
  });

  it("gives 0 after a pause of more than 14 days, and keeps the smallest cap", () => {
    expect(max({ pause_days: 14 })).toBe(2);
    expect(max({ pause_days: 15 })).toBe(0);
    expect(
      max({ priority: "strength", base_phase: true, pause_days: 20 }),
    ).toBe(0);
  });
});
