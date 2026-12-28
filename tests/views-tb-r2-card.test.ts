/**
 * Second test round, findings about the setup card (R2-K): the check of the
 * requested days before the plan is asked for, the count per area, the sentence
 * under "Deine Ziele" without goals and the cardio question. Synthetic data.
 */
import { describe, expect, it } from "vitest";
import {
  areaQuestions,
  cardGoalsOf,
  cardPlanFrom,
  editorProgress,
  noGoalsReasonOf,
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
      extra: null,
      message: null,
      blocked: false,
    });
    // Said only where it applies: with mobility or the morning routine.
    expect(note({ mobility: true }).extra).toBe(
      "Mobility und Morgenroutine kommen dazu und zählen nicht als Trainingstag.",
    );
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
      /Für Zielvorschläge fehlt deine aktuelle Leistung/,
    );
  });

  it("the weekly sets name their exercises with day and sets (23.12.2026)", async () => {
    const c = await proposedPlan(STRENGTH);
    const state = await c.state();
    const plan = cardPlanFrom(
      state.plan,
      state.plan_insights,
      state.load_estimates,
    )!;
    const chest = plan.weeklySets!.find((r) => r.muscle === "Brust")!;
    expect(chest.exercises!.length).toBeGreaterThan(0);
    for (const x of chest.exercises!) {
      expect(x.name).not.toBe("");
      expect(["Mo", "Mi", "Fr"]).toContain(x.day);
      expect(x.sets).toBeGreaterThan(0);
    }
    // A press trains the shoulders along: listed there as helping.
    const shoulders = plan.weeklySets!.find((r) => r.muscle === "Schultern")!;
    expect(shoulders.exercises!.some((x) => !x.full)).toBe(true);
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
        new_exercise_id: "push-up",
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
      /Ohne Ziel, weil die Übung nicht im Plan steht: Bankdrücken\./,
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
