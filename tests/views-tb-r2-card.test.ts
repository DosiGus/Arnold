/**
 * Second test round, findings about the setup card (R2-K): the check of the
 * requested days before the plan is asked for, the count per area, the sentence
 * under "Deine Ziele" without goals and the cardio question. Synthetic data.
 */
import { describe, expect, it } from "vitest";
import {
  areaProgress,
  areaQuestions,
  cardGoalsOf,
  cardPlanFrom,
  editorProgress,
  noGoalsReasonOf,
  questionNumberOf,
  restDayMissing,
  type CardProfile,
} from "../src/views/model/onboarding";
import { proposedPlan, STRENGTH } from "./helpers/v2-proposal";

const base: CardProfile = {
  path: "arnold_plan",
  strength: true,
  run: false,
  mobility: false,
  morning: false,
  v2: true,
  goals: ["muscle_gain"],
};

describe("2: the days are checked before the plan is asked for", () => {
  const both: CardProfile = {
    ...base,
    run: true,
    runPlacement: "extra",
    daysChange: true,
  };

  it("stops five strength days and two runs on days of their own", () => {
    expect(restDayMissing({ ...both, days: 5, runsPerWeek: 2 })).toBe(true);
    // Fixed strength days with a count of runs are the same week.
    expect(
      restDayMissing({
        ...both,
        daysChange: false,
        trainingDays: ["mon", "tue", "wed", "thu", "fri"],
        runsPerWeek: 2,
      }),
    ).toBe(true);
    // Fixed running days with a count of strength days too.
    expect(restDayMissing({ ...both, days: 5, runDays: ["sat", "sun"] })).toBe(
      true,
    );
  });

  it("lets pass what fits, runs on strength days and what the planner may cut", () => {
    expect(restDayMissing({ ...both, days: 4, runsPerWeek: 2 })).toBe(false);
    expect(restDayMissing({ ...both, days: 5, runsPerWeek: 1 })).toBe(false);
    // Runs placed after the strength add no day.
    expect(
      restDayMissing({
        ...both,
        runPlacement: "combine",
        days: 5,
        runsPerWeek: 2,
      }),
    ).toBe(false);
    // Strength alone, running alone and the old planner are not checked here.
    expect(
      restDayMissing({ ...both, run: false, days: 5, runsPerWeek: 2 }),
    ).toBe(false);
    expect(
      restDayMissing({ ...both, v2: false, days: 5, runsPerWeek: 2 }),
    ).toBe(false);
    // Four strength days and three runs may be cut to two runs by the
    // planner for a beginner: the card does not decide that.
    expect(restDayMissing({ ...both, days: 4, runsPerWeek: 3 })).toBe(false);
  });

  it("still stops seven fixed days", () => {
    expect(
      restDayMissing({
        ...both,
        daysChange: false,
        trainingDays: ["mon", "tue", "wed", "thu", "fri"],
        runDays: ["sat", "sun"],
      }),
    ).toBe(true);
  });
});

describe("9: 'Frage x von n' counts the area, the badge all areas", () => {
  const p: CardProfile = {
    ...base,
    run: true,
    goals: ["muscle_gain"],
    runGoals: ["fitness"],
  };

  it("sums the areas to the badge", () => {
    const a = areaProgress("strength", p);
    const r = areaProgress("run", p);
    expect(a.total).toBe(areaQuestions("strength", p).length);
    expect(r.total).toBe(areaQuestions("run", p).length);
    expect(editorProgress(p)).toEqual({
      done: a.done + r.done,
      total: a.total + r.total,
    });
  });

  it("starts every area at question 1 and does not move with the other area", () => {
    const strengthOnly = { ...base };
    const first = questionNumberOf(
      areaProgress("strength", strengthOnly),
      false,
    );
    expect(first).toBe(1 + areaProgress("strength", strengthOnly).done);
    // Running ticked besides: the strength count is the same.
    expect(areaProgress("strength", p)).toEqual(
      areaProgress("strength", strengthOnly),
    );
    // A passed-over question of one area does not count in the other.
    const skipped = new Set(["strength:exercises"]);
    expect(areaProgress("run", p, skipped)).toEqual(areaProgress("run", p));
    expect(areaProgress("strength", p, skipped).done).toBe(
      areaProgress("strength", p).done + 1,
    );
  });
});

describe("7: the cardio question is today's cardio, and only for fat loss", () => {
  const rows = (p: CardProfile) =>
    areaQuestions("strength", p).map((q) => q.short);

  it("is asked with the goal fat loss only and says Cardio bisher", () => {
    expect(rows({ ...base, goals: ["fat_loss"] })).toContain("Cardio bisher");
    expect(rows({ ...base, goals: ["muscle_gain"] })).not.toContain(
      "Cardio bisher",
    );
    // Also with the answer stored and running off: the goal decides.
    expect(
      rows({ ...base, goals: ["muscle_gain"], cardioMinutes: 120, run: false }),
    ).not.toContain("Cardio bisher");
    const q = areaQuestions("strength", {
      ...base,
      goals: ["fat_loss"],
      cardioMinutes: 120,
    }).find((x) => x.id === "cardioMinutes")!;
    expect(q.answer).toBe("120 Min./Woche");
    expect(q.title).toContain("Cardio");
  });
});

describe("10: 'Deine Ziele' says why there is no goal", () => {
  const today = "2026-12-03";

  it("names the lift whose exercise left the plan", async () => {
    const c = await proposedPlan({
      ...STRENGTH,
      known_loads: { "bench-press": { kg: 70, reps: 8 } },
    });
    const state = await c.state();
    const plan = cardPlanFrom(
      state.plan,
      state.plan_insights,
      state.load_estimates,
    );
    expect(cardGoalsOf(state, plan, today).length).toBeGreaterThan(0);
    expect(noGoalsReasonOf(state, plan, today)).toBeNull();
  });

  it("says so when no figure was given", async () => {
    const c = await proposedPlan(STRENGTH);
    const state = await c.state();
    const plan = cardPlanFrom(
      state.plan,
      state.plan_insights,
      state.load_estimates,
    );
    expect(cardGoalsOf(state, plan, today)).toEqual([]);
    expect(noGoalsReasonOf(state, plan, today)).toMatch(
      /keine Ziele, weil du keine aktuelle Leistung angegeben hast/,
    );
  });

  it("names the exercises that are not in the plan", async () => {
    const c = await proposedPlan({
      ...STRENGTH,
      known_loads: { "bench-press": { kg: 70, reps: 8 } },
    });
    const items = (await c.state()).plan!.sessions.flatMap((s) =>
      s.exercises.filter(
        (e) => e.status === "active" && e.exercise_id === "bench-press",
      ),
    );
    const swapped = await c.edit(
      items.map((e) => ({
        type: "replace_plan_exercise" as const,
        plan_item_id: e.plan_item_id,
        new_exercise_id: "dumbbell-bench-press",
      })),
    );
    expect(swapped.ok).toBe(true);
    const state = await c.state();
    const plan = cardPlanFrom(
      state.plan,
      state.plan_insights,
      state.load_estimates,
    );
    expect(cardGoalsOf(state, plan, today)).toEqual([]);
    expect(noGoalsReasonOf(state, plan, today)).toMatch(
      /keine Ziele, weil diese Übungen nicht im Plan stehen: Bankdrücken\./,
    );
  });

  it("stays silent for a plan without strength and runs", () => {
    const state = { session: { profile: { training: {} } } } as never;
    expect(
      noGoalsReasonOf(state, { days: [{ kind: "mobility" }] } as never, today),
    ).toBeNull();
    expect(noGoalsReasonOf(state, null, today)).toBeNull();
  });
});
