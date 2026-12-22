import { describe, expect, test } from "vitest";
import * as constants from "../src/analytics/planner/constants";
import { HARD_RUN_TYPES } from "../src/shared/run-contract";

const { roundHalfUp, legFactorByRuns, CONSTANT_META } = constants;
const values = constants as unknown as Record<string, unknown>;

/** Lists of codes, not planner numbers: they need no unit or source. */
const WITHOUT_META =
  /^(CONSTANT_META|PLAN_RULE_CODES.*|REMOVED_RULE_CODES|OVERRIDE_ERROR_CODES)$/;

type Range = { min: number; max: number; start: number };

/**
 * The values themselves stand in `constants.ts` and in Handbuch 5.4; a copy
 * here would only repeat them. Tested is what must hold between them.
 */
describe("planner constants (Handbuch 5.4)", () => {
  test("every constant has unit, source and evidence, and no extra meta exists", () => {
    const meta = CONSTANT_META as Record<
      string,
      { unit: string; source: string; evidence: string }
    >;
    const names = Object.keys(values)
      .filter((name) => /^[A-Z][A-Z0-9_]*$/.test(name))
      .filter((name) => !WITHOUT_META.test(name))
      .sort();
    expect(names.length).toBeGreaterThan(250);
    expect(Object.keys(meta).sort()).toEqual(names);
    for (const entry of Object.values(meta)) {
      expect(entry.unit.length).toBeGreaterThan(0);
      expect(entry.source.length).toBeGreaterThan(0);
      expect(["belegt", "fachkonsens", "faustregel", "produkt"]).toContain(
        entry.evidence,
      );
    }
  });

  test("weekly sets: the start lies in the range, and experience never lowers it", () => {
    for (const [goal, levels] of Object.entries(
      constants.WEEKLY_SET_RANGES as Record<string, Record<string, Range>>,
    )) {
      const rows = ["beginner", "intermediate", "advanced"].map(
        (level) => levels[level]!,
      );
      for (const r of rows) {
        expect(r.min, goal).toBeLessThanOrEqual(r.start);
        expect(r.start, goal).toBeLessThanOrEqual(r.max);
        expect(r.max, goal).toBeLessThanOrEqual(
          constants.WEEKLY_SETS_HARD_CAP_NO_WISH,
        );
      }
      for (const key of ["min", "max", "start"] as const) {
        expect(rows[0]![key], goal).toBeLessThanOrEqual(rows[1]![key]);
        expect(rows[1]![key], goal).toBeLessThanOrEqual(rows[2]![key]);
      }
    }
  });

  test("beginners never get more than everyone else", () => {
    const c = constants;
    expect(c.LEG_DAY_CAP_HEAVY_BEGINNER).toBeLessThan(c.LEG_DAY_CAP_HEAVY);
    expect(c.EASY_AFTER_HEAVY_MAX_MIN_BEGINNER).toBeLessThanOrEqual(
      c.EASY_AFTER_HEAVY_MAX_MIN,
    );
    expect(c.REST_DAYS_MIN_BEGINNER).toBeGreaterThan(c.REST_DAYS_MIN);
    expect(c.MAX_HARD_RUNS_BEGINNER).toBeLessThanOrEqual(
      c.HARD_RUNS_ABSOLUTE_MAX,
    );
    expect(c.BEGINNER_MAX_STRENGTH_DAYS_WISH).toBeLessThanOrEqual(
      c.BEGINNER_MAX_DAYS_TOTAL,
    );
  });

  test("nobody below 18 gets a plan", () => {
    expect(constants.MIN_AGE_YEARS).toBe(18);
  });

  test("the planner limit of the target RIR is 4", () => {
    expect(constants.PLANNER_TARGET_RIR_MAX).toBe(4);
    expect(values.TARGET_RIR_MAX).toBeUndefined();
  });

  test("HARD_RUN_TYPES has a single source (run-contract), not constants.ts", () => {
    expect(values.HARD_RUN_TYPES).toBeUndefined();
    expect(HARD_RUN_TYPES.length).toBeGreaterThan(0);
  });
});

describe("roundHalfUp (G-16)", () => {
  test.each([
    [0.5, 1],
    [1.5, 2],
    [2.5, 3],
    [0.49, 0],
    [2.4, 2],
    [7.6, 8],
    [0, 0],
  ])("roundHalfUp(%s) = %s", (input, expected) => {
    expect(roundHalfUp(input)).toBe(expected);
  });
});

describe("legFactorByRuns (F21)", () => {
  test.each([
    [0, 1],
    [1, 1],
    [2, 0.9],
    [3, 0.8],
    [4, 0.7],
    [5, 0.6],
    [9, 0.6],
  ])("%s runs -> %s", (runs, factor) => {
    expect(legFactorByRuns(runs)).toBe(factor);
  });
});

describe("PlanRuleCode register (E6 3, decision 38)", () => {
  const all = constants.PLAN_RULE_CODES as readonly string[];

  test("has exactly 93 codes: 22 hard, 1 overridable, 70 hint", () => {
    expect(constants.PLAN_RULE_CODES_HARD).toHaveLength(22);
    expect(constants.PLAN_RULE_CODES_OVERRIDABLE).toHaveLength(1);
    expect(constants.PLAN_RULE_CODES_HINT).toHaveLength(70);
    expect(all).toHaveLength(93);
    expect(new Set(all).size).toBe(93);
  });

  test("run_inside_heavy_leg_session is hard, only protected areas are overridable (OR-01)", () => {
    expect(constants.PLAN_RULE_CODES_HARD).toContain(
      "run_inside_heavy_leg_session",
    );
    expect(constants.PLAN_RULE_CODES_OVERRIDABLE).toEqual([
      "protect_area_high_load",
    ]);
  });

  test("no dropped name from E6 3 is used", () => {
    for (const removed of constants.REMOVED_RULE_CODES)
      expect(all).not.toContain(removed);
  });

  test("the three override errors are not check codes", () => {
    expect(constants.OVERRIDE_ERROR_CODES).toEqual([
      "OVERRIDE_NOT_ALLOWED",
      "OVERRIDE_REASON_MISSING",
      "OVERRIDE_LIMIT_EXCEEDED",
    ]);
    for (const code of constants.OVERRIDE_ERROR_CODES)
      expect(all).not.toContain(code);
    expect(all.length + constants.OVERRIDE_ERROR_CODES.length).toBe(96);
  });
});
