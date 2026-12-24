import { describe, expect, test } from "vitest";
import {
  cadenceCycles,
  cadenceOffers,
  cadencePlan,
  type CadenceInput,
} from "../src/analytics/planner/cadence";
import { addDays } from "../src/analytics/period";

const START = "2026-09-01";
const input = (
  day: number,
  over: Partial<CadenceInput> = {},
): CadenceInput => ({
  today_local: addDays(START, day),
  plan_activated_local: START,
  beginner: false,
  beginner_limits_ended: false,
  suggest_rebuild_from_plateaus: false,
  declared_vs_actual: null,
  offers: [],
  ...over,
});
const kinds = (day: number, over: Partial<CadenceInput> = {}) =>
  cadenceOffers(input(day, over)).map((o) => o.kind);
const declinedOn = (day: number) => [
  {
    kind: "plan_review" as const,
    offered_local: null,
    declined_local: addDays(START, day),
  },
];

describe("cadenceOffers", () => {
  test("exactly on the week boundaries: day 41 nothing, day 42 conversation", () => {
    expect(kinds(41)).toEqual([]);
    expect(kinds(42)).toEqual(["plan_review"]);
    expect(cadenceOffers(input(42))[0].weeks_since).toBe(6);
    expect(kinds(55)).toEqual(["plan_review"]);
    expect(kinds(56)).toEqual(["exercise_refresh"]);
    expect(kinds(83)).toEqual(["exercise_refresh"]);
    expect(kinds(84)).toEqual(["plan_rebuild"]);
  });
  test("beginners: conversation at 28 days, rebuild at 84", () => {
    expect(kinds(27, { beginner: true })).toEqual([]);
    expect(kinds(28, { beginner: true })).toEqual(["plan_review"]);
    expect(kinds(84, { beginner: true })).toEqual(["plan_rebuild"]);
  });
  test("a declined offer pauses its kind for exactly 4 weeks", () => {
    const at = (day: number) =>
      kinds(day, { beginner: true, offers: declinedOn(30) });
    expect(at(30)).toEqual([]);
    expect(at(57)).toEqual([]);
    expect(at(58)).toEqual(["plan_review"]);
  });
  test("a declined conversation does not hide the next kind", () => {
    expect(kinds(56, { offers: declinedOn(45) })).toEqual(["exercise_refresh"]);
    expect(kinds(50, { offers: declinedOn(45) })).toEqual([]);
  });
  test("a rebuild offer from plateaus or the end of beginner limits comes early", () => {
    expect(kinds(10, { suggest_rebuild_from_plateaus: true })).toEqual([
      "plan_rebuild",
    ]);
    expect(kinds(10, { beginner_limits_ended: true })).toEqual([
      "plan_rebuild",
    ]);
  });
  test("data against the declaration: 4 weeks of clearly fewer (or more) sessions", () => {
    const mismatch = (actual: number[], declared = 3) =>
      kinds(10, {
        declared_vs_actual: {
          declared_per_week: declared,
          actual_per_week: actual,
        },
      });
    expect(mismatch([1, 1, 1, 1])).toEqual(["declared_mismatch"]);
    expect(mismatch([1, 0, 1, 1])).toEqual(["declared_mismatch"]);
    expect(mismatch([1, 1, 2, 1])).toEqual([]);
    expect(mismatch([1, 1, 3, 1])).toEqual([]);
    expect(mismatch([1, 1, 1])).toEqual([]);
    expect(mismatch([5, 5, 5, 5])).toEqual(["declared_mismatch"]);
  });
  test("nothing before the plan began; ids follow the cycles", () => {
    expect(cadenceOffers({ ...input(0), today_local: "2026-08-01" })).toEqual(
      [],
    );
    expect(cadenceOffers(input(42))[0].offer_id).toBe(
      "2026-10-13:cadence-plan_review:move",
    );
    // The next cycle starts 28 days later.
    expect(cadenceOffers(input(55))[0].offer_id).toBe(
      "2026-10-13:cadence-plan_review:move",
    );
    expect(cadencePlan(input(42))).toEqual([
      { kind: "plan_review", dueDays: 42, from_local: "2026-09-01" },
    ]);
    expect(cadenceCycles("plan_review", START, addDays(START, 41), 42)).toEqual(
      [],
    );
    expect(
      cadenceCycles("plan_review", START, addDays(START, 70), 42).map(
        (c) => c.cycle_start_local,
      ),
    ).toEqual(["2026-10-13", "2026-11-10"]);
  });
});
