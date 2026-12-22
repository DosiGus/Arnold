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
  dayNoteOf,
  type CardProfile,
} from "../src/views/model/onboarding";
import { NEEDS_REST_DAY_DE } from "../src/shared/weekdays";
import { proposedPlan, STRENGTH } from "./helpers/v2-proposal";

const base: CardProfile = {
  path: "arnold_plan",
  strength: true,
  run: false,
  mobility: false,
  morning: false,
  goals: ["muscle_gain"],
};

describe("2: the days are checked before the plan is asked for", () => {
  const both: CardProfile = {
    ...base,
    run: true,
    days: 4,
    trainingDays: ["mon", "thu"],
    runDays: ["tue", "fri"],
  };
  const note = (p: Partial<CardProfile>) => dayNoteOf({ ...both, ...p });

  it("counts the days given against the total and lets them pass", () => {
    // Once the week is settled it stands there in one line (22.12.2026).
    expect(note({})).toMatchObject({
      label: "2× Kraft, 2× Laufen, 3 Ruhetage",
      extra:
        "Mobility und Morgenroutine kommen dazu und zählen nicht als Trainingstag.",
      message: null,
      blocked: false,
    });
    // A run on a strength weekday comes after the strength: no day of its own.
    expect(note({ runDays: ["mon", "fri"] }).label).toBe(
      "3 von 4 Tagen vergeben",
    );
    expect(note({ days: 3, runDays: ["mon", "fri"] }).label).toBe(
      "2× Kraft, 2× Laufen (davon 1 nach dem Krafttraining), 4 Ruhetage",
    );
    expect(note({ days: 5 })).toMatchObject({
      label: "4 von 5 Tagen vergeben",
      extra: null,
    });
  });

  it("blocks more days than the total, with the shared words", () => {
    // Four strength days and two other run days make six of four.
    const over = note({
      trainingDays: ["mon", "tue", "wed", "thu"],
      runDays: ["fri", "sat"],
    });
    expect(over.blocked).toBe(true);
    expect(over.label).toBe("6 von 4 Tagen vergeben");
    expect(over.message).toMatch(/6 Trainingstage gewählt, aber 4 Tage/);
  });

  it("blocks seven days with the rest day message", () => {
    const seven = note({
      days: 6,
      trainingDays: ["mon", "tue", "wed", "thu", "fri"],
      runDays: ["sat", "sun"],
    });
    expect(seven.blocked).toBe(true);
    expect(seven.message).toBe(NEEDS_REST_DAY_DE);
    // Seven as the total is no week either.
    expect(note({ days: 7 }).blocked).toBe(true);
  });

  it("counts changing days by the numbers, the weekdays stored before do not count", () => {
    const changing = note({
      daysChange: true,
      strengthDays: 3,
      runsPerWeek: 1,
    });
    expect(changing).toMatchObject({
      label: "3× Kraft, 1× Laufen, 3 Ruhetage",
      blocked: false,
    });
    // Three strength days and two runs after 4 days: one run after strength.
    expect(
      note({ daysChange: true, strengthDays: 3, runsPerWeek: 2 }).blocked,
    ).toBe(false);
    // Five strength days next to a total of four.
    expect(
      note({ daysChange: true, strengthDays: 5, runsPerWeek: 1 }).blocked,
    ).toBe(true);
    // Strength alone: the count is the total, nothing to add up.
    expect(dayNoteOf({ ...base, days: 4, daysChange: true })).toMatchObject({
      label: "4× Kraft, 3 Ruhetage",
      blocked: false,
    });
  });

  it("advises a start with many days, and never blocks it", () => {
    const start = note({
      strengthStand: { recent: "none", years: "lt1", pause: "gt12m" },
      runStand: { recent: "none", years: "lt1", pause: "gt12m" },
      days: 6,
      trainingDays: ["mon", "tue", "thu", "fri"],
      runDays: ["mon", "wed", "sat"],
    });
    expect(start.blocked).toBe(false);
    expect(start.advice).toBe(
      "Zum Einstieg reichen meist 3 Krafttage. Bei 4 plant Arnold weniger Sätze pro Tag. Zum Einstieg reichen meist 2 Läufe. Bei 3 plant Arnold sie kurz und locker.",
    );
    expect(note({}).advice).toBeNull();
  });

  it("says nothing without a total or an area", () => {
    expect(note({ days: undefined }).label).toBeNull();
    expect(dayNoteOf({ ...both, strength: false, run: false })).toMatchObject({
      blocked: false,
    });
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
    // ... and the days in total, asked under "Über dich" for both areas.
    expect(editorProgress(p)).toEqual({
      done: a.done + r.done,
      total: a.total + r.total + 1,
    });
    expect(editorProgress({ ...p, days: 4 })).toEqual({
      done: a.done + r.done + 1,
      total: a.total + r.total + 1,
    });
    // Mobility alone has no days to count.
    const mobility = { ...p, strength: false, run: false, mobility: true };
    expect(editorProgress(mobility).total).toBe(
      areaQuestions("mobility", mobility).length,
    );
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
