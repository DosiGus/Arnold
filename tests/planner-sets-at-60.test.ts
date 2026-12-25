/**
 * Click test 23.12.2026: three days of 60 minutes in the gym left four of
 * five main groups under their weekly range, while arm, calf and core places
 * stayed. From 60 minutes an experienced user now gets a compound place of
 * the long session instead of isolation without focus.
 */
import { describe, expect, it } from "vitest";
import { randomUUID } from "node:crypto";
import { createFixtureOnboarding } from "../src/server/onboarding/fixture";
import { newTrackerDataset } from "../src/server/account/catalog";
import { HEALTH_NOTICE_TEXT_VERSION } from "../src/shared/health-notice";

const rid = () => randomUUID();

async function setsOf(training: Record<string, unknown>) {
  const { onboarding } = createFixtureOnboarding({
    dataset: newTrackerDataset(`trk_${rid().slice(0, 8)}`),
    clock: () => new Date("2026-12-23T10:00:00Z"),
  });
  await onboarding.startOnboarding({ request_id: rid() });
  const saved = await onboarding.updateProfile({
    request_id: rid(),
    profile: {
      path: "arnold_plan",
      person: {
        health_notice: {
          acknowledge: true,
          text_version: HEALTH_NOTICE_TEXT_VERSION,
          adult_confirmed: true,
        },
        age_years: 30,
        body_weight_kg: 80,
        sex: "male",
      },
      training,
    } as never,
  });
  expect(saved.ok, saved.error?.message).toBe(true);
  const built = await onboarding.buildPlanProposal({ request_id: rid() });
  expect(built.ok, built.error?.message).toBe(true);
  const insights = built.state!.plan_insights!;
  return {
    exercises: built.state!.plan!.sessions.flatMap((x) =>
      x.exercises
        .filter((e) => e.status === "active")
        .map((e) => e.exercise_id),
    ),
    rows: insights.weekly_sets,
    minutes: insights.week.flatMap((d) =>
      typeof d.minutes === "number" ? [d.minutes] : [],
    ),
  };
}

const BASE = {
  modules: {
    strength: true,
    running: false,
    mobility: false,
    morning_routine: false,
  },
  primary_goal: "muscle_gain",
  days_per_week: 3,
  training_days: ["mon", "wed", "fri"],
  session_minutes: 60,
  places: ["gym"],
  strength_background: { recent: "regular", years: "1to3" },
};

describe("weekly sets at 60 minutes", () => {
  it("three days of 60 minutes reach the range for the upper body", async () => {
    const { rows, minutes, exercises } = await setsOf(BASE);
    const by = new Map(rows.map((r) => [r.label, r.sets]));
    for (const group of ["Rücken", "Brust", "Schultern"])
      // 10 to 16 at one to three years; the time also holds side and rear
      // delts and triceps on their own (Kevin 25.12.2026).
      expect(by.get(group), group).toBeGreaterThanOrEqual(10);
    const inRange = rows.filter(
      (r) =>
        (r.min === null || r.sets >= r.min) &&
        (r.max === null || r.sets <= r.max),
    );
    expect(inRange.length).toBeGreaterThanOrEqual(4);
    // One to three years: the range is 10 to 16, not 12 to 20.
    for (const r of rows) expect(r.max ?? 0, r.label).toBeLessThanOrEqual(18);
    // Not a plan without any direct arm work.
    expect(
      exercises.some((id) => /curl|triceps|pushdown/.test(id)),
      exercises.join(", "),
    ).toBe(true);
    // The asked time still holds.
    for (const m of minutes) expect(m).toBeLessThanOrEqual(60);
  });

  it("every figure names the exercises behind it (23.12.2026)", async () => {
    const { rows, exercises } = await setsOf(BASE);
    for (const r of rows) {
      expect(r.exercises?.length, r.label).toBeGreaterThan(0);
      // What the exercises count adds up to the figure of the row.
      const sum = r.exercises!.reduce((n, x) => n + x.counted, 0);
      expect(Math.abs(sum - r.sets), r.label).toBeLessThanOrEqual(1);
      for (const x of r.exercises!) expect(x.sets).toBeGreaterThan(0);
    }
    expect(exercises.length).toBeGreaterThan(0);
  });

  it("a focus on the arms keeps their place", async () => {
    const { exercises } = await setsOf({ ...BASE, focus_areas: ["biceps"] });
    expect(exercises.some((id) => id.includes("curl"))).toBe(true);
  });
});
