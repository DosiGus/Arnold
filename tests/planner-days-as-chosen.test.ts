/**
 * The user decides the days (owner, 22.12.2026): every combination of days in
 * total, strength days and runs comes out exactly as chosen, for beginners
 * too, passes the plan check and keeps the chosen weekdays. Care shows in
 * the volume, the intensity and a hint, never in the number. All values are
 * invented.
 */
import { describe, expect, test } from "vitest";
import { NEEDS_REST_DAY_DE, WEEKDAYS } from "../src/shared/weekdays";
import { dayNoteOf, type CardProfile } from "../src/views/model/onboarding";
import { CARD_STRENGTH, stressPlan } from "./helpers/stresstest-plan";

const LONG = { recent: "regular", years: "gt3" };
const NEW = { recent: "regular", years: "lt1" };
const RUNNER = { recent: "gt10", years: "gt3" };
const NEW_RUNNER = { recent: "none", years: "lt1", pause: "gt12m" };

const PEOPLE = [
  { name: "both for years", strength: LONG, run: RUNNER },
  {
    name: "strength for years, new to running",
    strength: LONG,
    run: NEW_RUNNER,
  },
  { name: "new to strength, runs for years", strength: NEW, run: RUNNER },
  { name: "new to both", strength: NEW, run: NEW_RUNNER },
];

interface Week {
  total: number;
  k: number;
  l: number;
}
/** Every week the card accepts: no unused day, no run without a day. */
const WEEKS: Week[] = [];
for (let total = 1; total <= 6; total++)
  for (let k = 0; k <= total; k++)
    for (let l = 0; l <= total; l++)
      if (k + l >= total && k + l - total <= Math.min(k, l))
        WEEKS.push({ total, k, l });

/** The weekdays a week spreads over; strength first, shared days in between. */
const ORDER = [0, 2, 4, 1, 5, 3].map((i) => WEEKDAYS[i]!);

const cardOf = (
  person: (typeof PEOPLE)[number],
  { total, k, l }: Week,
  fixed: boolean,
  goal: string,
): Partial<CardProfile> => {
  const days = ORDER.slice(0, total);
  return {
    ...CARD_STRENGTH,
    minutes: fixed ? 60 : 30,
    goals: [k > 0 ? goal : "general_fitness"],
    strength: k > 0,
    strengthStand: person.strength,
    days: total,
    trainingDays: fixed && k > 0 ? days.slice(0, k) : undefined,
    ...(fixed ? {} : { daysChange: true }),
    ...(k > 0 && l > 0 && !fixed ? { strengthDays: k } : {}),
    run: l > 0,
    ...(l > 0
      ? {
          runGoals: ["fitness"],
          runStand: person.run,
          ...(fixed ? { runDays: days.slice(total - l) } : { runsPerWeek: l }),
        }
      : {}),
  } as Partial<CardProfile>;
};

const dayOf = (x: { preferred_weekday: number }) =>
  WEEKDAYS[x.preferred_weekday - 1]!;

describe.each(PEOPLE)("$name", (person) => {
  test.each([
    { fixed: true, goal: "muscle_gain" },
    { fixed: false, goal: "fat_loss" },
  ])(
    "every week comes out as chosen (fixed weekdays $fixed, $goal)",
    async ({ fixed, goal }) => {
      const wrong: string[] = [];
      for (const week of WEEKS) {
        const card = cardOf(person, week, fixed, goal);
        const where = `${week.total} days, ${week.k}+${week.l}`;
        const result = await stressPlan({ card });
        const state = result.done?.state;
        if (!result.done?.ok) {
          wrong.push(`${where}: ${JSON.stringify(result.done?.error)}`);
          continue;
        }
        const sessions = state.plan.sessions;
        const runs = state.plan.run_sessions ?? [];
        const days = new Set([...sessions, ...runs].map(dayOf));
        if (
          sessions.length !== week.k ||
          runs.length !== week.l ||
          days.size !== week.total
        )
          wrong.push(
            `${where}: ${sessions.length}+${runs.length} on ${days.size} days`,
          );
        if (fixed) {
          const same = (a: string[], b: readonly string[] = []) =>
            [...a].sort().join() === [...b].sort().join();
          if (
            !same(sessions.map(dayOf), card.trainingDays) ||
            !same(runs.map(dayOf), card.runDays)
          )
            wrong.push(`${where}: another weekday than chosen`);
        }
        // Hints: only advice for a start, never a unit left out.
        const limits: string = (state.plan_insights.limits_de ?? []).join(" ");
        const said = (text: string, wanted: boolean) => {
          if (limits.includes(text) !== wanted)
            wrong.push(`${where}: "${text}" ${wanted ? "missing" : "wrong"}`);
        };
        said(
          "reichen meist 3 Krafttage",
          person.strength === NEW && week.k > 3,
        );
        said("höchstens 2 Läufe", person.run === NEW_RUNNER && week.l > 2);
        said("Du wolltest", false);
        said("gewünschter Lauf", false);
        // A new runner never gets a hard or long run.
        if (
          person.run === NEW_RUNNER &&
          runs.some((r: { run_type: string }) => r.run_type !== "run_walk")
        )
          wrong.push(`${where}: more than run-walk for a new runner`);
      }
      expect(wrong).toEqual([]);
    },
    60_000,
  );
});

test("a week without a rest day is refused while entering it, nothing is changed", () => {
  const note = dayNoteOf({
    ...CARD_STRENGTH,
    days: 7,
    trainingDays: [...WEEKDAYS],
  } as unknown as CardProfile);
  expect(note).toMatchObject({ blocked: true, message: NEEDS_REST_DAY_DE });
});
