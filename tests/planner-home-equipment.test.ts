/**
 * Where strength happens and with what (22.12.2026): the equipment at home is
 * asked, an old place per day never decides the plan of other days, and days
 * the user left free stay rest days. All people are invented.
 */
import { describe, expect, test } from "vitest";
import { STARTER_EXERCISES } from "../src/shared/exercise-starter-catalog";
import { CARD_STRENGTH, stressPlan } from "./helpers/stresstest-plan";

const EXERCISE = new Map(
  STARTER_EXERCISES.map((e) => [e.exercise_id as string, e]),
);
const planned = async (card: any) => {
  const r = await stressPlan({ card });
  expect(
    r.done?.ok,
    JSON.stringify(r.done?.error ?? r.briefError ?? r.saved.error),
  ).toBe(true);
  return r.done.state;
};
const idsOf = (state: any): string[] =>
  state.plan.sessions.flatMap((s: any) =>
    s.exercises.map((e: any) => e.exercise_id),
  );

describe("equipment at home", () => {
  test("home without a word on the equipment: asked, never planned", async () => {
    const r = await stressPlan({
      card: { ...CARD_STRENGTH, places: ["home"] } as any,
    });
    expect(r.saved.ok).toBe(true);
    expect(r.saved.state.open_questions.map((q: any) => q.id)).toEqual([
      "training.equipment",
    ]);
    expect(r.briefError.details).toEqual(["training.equipment: fehlt"]);
  });

  test("only a studio or a park: not asked", async () => {
    for (const places of [["gym"], ["outdoor"], ["gym", "outdoor"]])
      await planned({ ...CARD_STRENGTH, places });
  });

  test("no equipment is an answer: the plan names what is missing", async () => {
    const state = await planned({
      ...CARD_STRENGTH,
      places: ["home"],
      equipment: [],
    });
    for (const id of idsOf(state)) expect(EXERCISE.get(id)!.needs).toEqual([]);
    expect(state.plan_insights.limits_de.join(" ")).toContain("Rudern");
  });

  test("changing weekdays: an old place per day does not count", async () => {
    const state = await planned({
      ...CARD_STRENGTH,
      trainingDays: undefined,
      days: 3,
      daysChange: true,
      places: ["gym", "home"],
      equipment: [],
      placeByWeekday: { mon: "home", wed: "home", fri: "gym" },
    });
    const bare = state.plan.sessions.filter((s: any) =>
      s.exercises.every(
        (e: any) => EXERCISE.get(e.exercise_id)!.needs.length === 0,
      ),
    );
    expect(bare).toEqual([]);
    expect(state.plan_insights.limits_de.join(" ")).toContain("fürs Studio");
  });
});

describe("free days of the total", () => {
  test.each([
    [4, 1, 1],
    [5, 2, 1],
    [6, 3, 1],
  ])(
    "%i days, %i strength, %i run: the rest stays rest",
    async (days, strengthDays, runsPerWeek) => {
      const state = await planned({
        ...CARD_STRENGTH,
        run: true,
        runGoals: ["fitness"],
        runStand: { recent: "gt10", years: "1to3" },
        trainingDays: undefined,
        days,
        daysChange: true,
        strengthDays,
        runsPerWeek,
        places: ["gym"],
      });
      const summary = state.plan_insights.week_summary ?? state.week_summary;
      const kinds = state.plan.sessions.map((s: any) => s.kind ?? "strength");
      expect(kinds.length, JSON.stringify(summary)).toBeLessThanOrEqual(
        strengthDays + runsPerWeek,
      );
      expect(JSON.stringify(state.plan)).not.toMatch(/"kind":"cardio"/);
    },
  );
});
