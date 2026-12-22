/**
 * The asked minutes are the minutes of the strength part (Kevin 22.12.2026):
 * sessions fill them as far as the weekly and session limits allow, what
 * stays open is said, and no movement goes missing in silence. Runs have a
 * sensible length. All people are invented.
 */
import { describe, expect, test } from "vitest";
import { traitRowOf } from "../src/analytics/planner/exercise-traits";
import {
  nextFill,
  type FillLimits,
  type FillSession,
} from "../src/analytics/planner/template-fill";
import { CARD_STRENGTH, stressPlan } from "./helpers/stresstest-plan";

const REENTRY = { recent: "irregular", years: "gt3", pause: "3to12m" };
const REGULAR = { recent: "regular", years: "1to3" };
const BEGINNER = { recent: "regular", years: "lt1" };

const planned = async (card: any) => {
  const r = await stressPlan({ card: { ...CARD_STRENGTH, ...card } });
  expect(
    r.done?.ok,
    JSON.stringify(r.done?.error ?? r.briefError ?? r.saved.error),
  ).toBe(true);
  return r.done.state;
};
const minutesOf = (state: any): number =>
  state.plan_insights.summary.strength_minutes_per_session;
const limitsOf = (state: any): string =>
  (state.plan_insights.limits_de ?? []).join(" ");
const patternsOf = (state: any) =>
  new Set(
    state.plan.sessions.flatMap((s: any) =>
      s.exercises.map((e: any) => traitRowOf(e.exercise_id)?.pattern),
    ),
  );

describe("strength fills the asked time", () => {
  test.each(
    [45, 60, 75, 90].flatMap((minutes) =>
      [
        ["strength", REENTRY],
        ["muscle_gain", REGULAR],
        ["general_fitness", REGULAR],
        ["fat_loss", BEGINNER],
      ].map(([goal, stand]) => [minutes, goal, stand] as const),
    ),
  )("%i minutes, three days, %s", async (minutes, goal, stand) => {
    const state = await planned({
      minutes,
      goals: [goal],
      strengthStand: stand,
    });
    expect(state.plan.sessions).toHaveLength(3);
    const mean = minutesOf(state);
    expect(mean).toBeLessThanOrEqual(minutes * 1.1);
    // Only a long session of a user with a small weekly range stays below,
    // and then the card says so.
    if (mean < minutes * 0.8)
      expect(limitsOf(state)).toContain(`statt ${minutes} Minuten`);
    else expect(mean).toBeGreaterThanOrEqual(minutes * 0.8);
    if (minutes <= 75) expect(mean).toBeGreaterThanOrEqual(minutes * 0.85);
    const patterns = patternsOf(state);
    for (const p of [
      "squat",
      "push_horizontal",
      "pull_horizontal",
      "pull_vertical",
    ])
      expect(patterns, p).toContain(p);
  });

  test("experienced re-entry, 90 minutes, strength and two runs on own days", async () => {
    const state = await planned({
      minutes: 90,
      goals: ["strength"],
      strengthStand: REENTRY,
      run: true,
      runGoals: ["fitness", "longer"],
      runStand: { recent: "lt10", years: "gt3", pause: "3to12m" },
      trainingDays: undefined,
      days: 5,
      daysChange: true,
      strengthDays: 3,
      runsPerWeek: 2,
      places: ["gym", "home"],
      equipment: [],
      placeByWeekday: { mon: "home", wed: "home", fri: "gym" },
    });
    expect(state.plan.sessions).toHaveLength(3);
    expect(minutesOf(state)).toBeGreaterThanOrEqual(80);
    for (const s of state.plan.sessions)
      expect(s.exercises.length).toBeGreaterThanOrEqual(6);
    expect(patternsOf(state)).toContain("pull_vertical");
    for (const r of state.plan.run_sessions)
      expect(Math.max(...r.template.minutes)).toBeGreaterThanOrEqual(40);
  });

  test("six short-range days of 90 minutes: the gap is explained", async () => {
    const state = await planned({
      minutes: 90,
      goals: ["fat_loss"],
      trainingDays: ["mon", "tue", "wed", "thu", "fri", "sat"],
    });
    expect(limitsOf(state)).toContain("statt 90 Minuten");
    expect(limitsOf(state)).toContain("Mit weniger Krafttagen");
  });
});

describe("chosen strength days are strength sessions", () => {
  test.each([
    [["tue", "sat"]],
    [["tue", "thu"]],
    [["sat", "sun"]],
    [["thu", "sun"]],
  ])("Mo, Mi, Fr with runs on %j", async (runDays) => {
    for (const strengthStand of [REENTRY, REGULAR, BEGINNER]) {
      const state = await planned({
        minutes: 90,
        strengthStand,
        run: true,
        runGoals: ["fitness"],
        runStand: { recent: "gt10", years: "1to3" },
        days: 5,
        runDays,
      });
      expect(
        state.plan.sessions.map((s: any) => s.preferred_weekday).sort(),
      ).toEqual([1, 3, 5]);
      expect(state.plan.run_sessions).toHaveLength(2);
    }
  });

  test("fewer strength sessions than chosen days are always counted out", async () => {
    const state = await planned({
      minutes: 60,
      strengthStand: BEGINNER,
      run: true,
      runGoals: ["fitness"],
      runStand: { recent: "gt10", years: "1to3" },
      trainingDays: ["mon", "tue", "thu", "fri"],
      days: 6,
      runDays: ["wed", "sat"],
    });
    const n = state.plan.sessions.length;
    expect(n).toBeLessThan(4);
    expect(limitsOf(state)).toContain(
      `statt 6 Trainingstage pro Woche, damit du dich gut erholst. Darin: ${n} Krafteinheiten.`,
    );
  });

  test("answers with the old meaning of the days: fewer sessions are explained", async () => {
    const r = await stressPlan({
      training: {
        modules: {
          strength: true,
          running: true,
          mobility: false,
          morning_routine: false,
        },
        primary_goal: "strength",
        strength_background: REGULAR,
        session_minutes: 90,
        environment: "gym",
        days_per_week: 3,
        training_days: ["mon", "wed", "fri"],
        run_placement: "split",
        run: {
          aims: ["fitness"],
          background: { recent: "gt10", years: "1to3" },
          runs_per_week: 2,
        },
      },
    });
    expect(r.done.ok).toBe(true);
    expect(r.done.state.plan.sessions).toHaveLength(2);
    expect(limitsOf(r.done.state)).toContain("teilen sich Kraft und Laufen");
  });
});

describe("nextFill keeps every limit", () => {
  const limits = (over: Partial<FillLimits> = {}): FillLimits => ({
    week_max: { chest: 10, back: 10, legs: 10 },
    with_target: new Set(["chest", "back", "legs"]),
    session_group_cap: 8,
    focus: [],
    focus_margin: 0,
    ...over,
  });
  const session = (slots: any[], leg_cap = 16): FillSession => ({
    leg_cap,
    slots: slots.map((s, i) => ({
      slot_id: `S1-${i + 1}`,
      role: "secondary",
      table_max: 3,
      leg: false,
      ...s,
    })),
  });

  test("raises within the table first, then opens a place", () => {
    const one = session([
      { sets: 2, credits: { chest: 1 } },
      { sets: 0, credits: { back: 1 } },
    ]);
    expect(nextFill([one], 0, limits(), new Set())).toEqual({
      slot_id: "S1-1",
      sets: 3,
    });
    expect(nextFill([one], 0, limits(), new Set(["S1-1"]))).toEqual({
      slot_id: "S1-2",
      sets: 2,
    });
  });

  test("a missing movement comes before everything", () => {
    const one = session([
      { sets: 2, credits: { chest: 1 } },
      { sets: 0, credits: { legs: 1 }, leg: true, needed: true },
    ]);
    expect(nextFill([one], 0, limits(), new Set())?.slot_id).toBe("S1-2");
  });

  test("stops at the week, the session group, the leg day and four sets", () => {
    const chest = (sets: number) => session([{ sets, credits: { chest: 1 } }]);
    expect(nextFill([chest(4)], 0, limits(), new Set())).toBeNull();
    expect(
      nextFill([chest(3), chest(4), chest(3)], 0, limits(), new Set()),
    ).toBeNull();
    expect(
      nextFill([chest(3)], 0, limits({ session_group_cap: 3 }), new Set()),
    ).toBeNull();
    expect(
      nextFill(
        [session([{ sets: 3, leg: true, credits: { legs: 1 } }], 3)],
        0,
        limits(),
        new Set(),
      ),
    ).toBeNull();
  });
});
