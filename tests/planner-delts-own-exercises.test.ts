/**
 * Side and rear delts live from their own exercises alone; presses still help
 * the front of the shoulder (Kevin 27.12.2026). Invented values only.
 */
import { describe, expect, test } from "vitest";
import { fractionalSets } from "../src/analytics/planner/set-count";
import { traitsOf } from "../src/analytics/planner/exercise-traits";
import { planTemplate } from "../src/analytics/planner/template";
import type { WeekTemplate } from "../src/analytics/planner/types";
import { CATALOG, p0 } from "./analytics-week-planner-fixtures";

const byId = new Map(CATALOG.map((e) => [e.exercise_id, e]));
const musclesOf = (id: string) => {
  const e = byId.get(id)!;
  return { primary: e.primary_muscles, secondary: e.secondary_muscles };
};
const shouldersOf = (id: string, building = false) =>
  fractionalSets(
    [{ exercise_id: id, sets: 3 }] as unknown as Parameters<
      typeof fractionalSets
    >[0],
    musclesOf,
    false,
    building,
  ).shoulders ?? 0;

const headSets = (t: WeekTemplate, head: "side" | "rear") =>
  t.sessions
    .flatMap((s) => s.slots)
    .filter((x) => {
      const e = byId.get(x.representative_id ?? "");
      if (!e) return false;
      const traits = traitsOf(e);
      return traits.pattern === "isolation_upper" && traits.delt_head === head;
    })
    .reduce((n, x) => n + x.sets_target, 0);

describe("what counts for the shoulders", () => {
  test("a press gives a third, a pull nothing, an own exercise all", () => {
    expect(shouldersOf("bench-press")).toBeCloseTo(1);
    expect(shouldersOf("lateral-raise")).toBe(3);
    expect(shouldersOf("rear-delt-raise")).toBe(3);
    const pulls = CATALOG.filter(
      (e) =>
        traitsOf(e).pattern.startsWith("pull_") &&
        !e.primary_muscles.includes("shoulders"),
    );
    expect(pulls.length).toBeGreaterThan(5);
    for (const e of pulls)
      expect(shouldersOf(e.exercise_id), e.exercise_id).toBe(0);
  });

  test("only while the week is built a pull takes room there", () => {
    const helping = CATALOG.filter(
      (e) =>
        traitsOf(e).pattern.startsWith("pull_") &&
        !e.primary_muscles.includes("shoulders") &&
        e.secondary_muscles.includes("shoulders"),
    );
    expect(helping.length).toBeGreaterThan(0);
    for (const e of helping)
      expect(shouldersOf(e.exercise_id, true), e.exercise_id).toBeCloseTo(1);
  });
});

describe("the finished week", () => {
  test("time that is left goes to the delts, within the day and the week's cap", () => {
    for (const days_per_week of [3, 4])
      for (const session_minutes of [75, 90]) {
        const t = planTemplate(
          p0({
            days_per_week,
            session_minutes,
            strength_level: "advanced",
            primary_goal: "muscle_gain",
          }),
          "onboarding",
          CATALOG,
        );
        const name = `${days_per_week} days, ${session_minutes} min`;
        expect(t.status, name).toBe("ok");
        const rear = headSets(t, "rear");
        const side = headSets(t, "side");
        expect(rear, name).toBeGreaterThanOrEqual(2);
        expect(side, name).toBeGreaterThanOrEqual(2);
        expect(rear + side, name).toBeGreaterThanOrEqual(7);
        expect(t.weekly_sets.shoulders!.target, name).toBeLessThanOrEqual(20);
        for (const s of t.sessions)
          expect(s.planned_min!, name).toBeLessThanOrEqual(s.budget_min * 1.05);
      }
  });

  test("the credits on a place and the week's number follow the new count", () => {
    const t = planTemplate(
      p0({ days_per_week: 3, session_minutes: 90 }),
      "onboarding",
      CATALOG,
    );
    let sum = 0;
    for (const slot of t.sessions.flatMap((s) => s.slots)) {
      if (slot.pattern.startsWith("pull_"))
        expect(slot.group_credits?.shoulders ?? 0).toBe(0);
      sum += (slot.group_credits?.shoulders ?? 0) * slot.sets_target;
    }
    expect(t.weekly_sets.shoulders!.target).toBe(Math.floor(sum + 0.5 + 1e-9));
  });
});
