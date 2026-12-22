/**
 * Owner, 22.12.2026: one or two strength days hold every basic movement of
 * the week (knee, hip, push, pull), also next to runs; and a strength session
 * takes the time the user named, or the card says why not. For every session,
 * not only for the mean. All people are invented.
 */
import { describe, expect, test } from "vitest";
import { traitsOf } from "../src/analytics/planner/exercise-traits";
import {
  FULL_WEEK_MAX_DAYS,
  SESSION_SHORT_BELOW_RATIO,
} from "../src/analytics/planner/constants";
import { STARTER_EXERCISES } from "../src/shared/exercise-starter-catalog";
import { WEEKDAYS } from "../src/shared/weekdays";
import type { CardProfile } from "../src/views/model/onboarding";
import { CARD_STRENGTH, stressPlan } from "./helpers/stresstest-plan";

const WEEKDAY_IDS = ["mon", "tue", "wed", "thu", "fri", "sat", "sun"];
const LONG = { recent: "regular", years: "gt3" };
const NEW = { recent: "none", years: "lt1", pause: "gt12m" };
const RUNNER = { recent: "gt10", years: "gt3" };
const PEOPLE = [
  { name: "strength and running for years", strength: LONG, run: RUNNER },
  { name: "strength for years, new to running", strength: LONG, run: NEW },
  {
    name: "one to three years of strength",
    strength: { recent: "regular", years: "1to3" },
    run: RUNNER,
  },
  { name: "new to both", strength: NEW, run: NEW },
];
const BASIC = {
  knee: ["squat"],
  hip: ["hinge", "hip_extension"],
  push: ["push_horizontal", "push_vertical"],
  pull: ["pull_horizontal", "pull_vertical"],
};
const EXERCISES = new Map(STARTER_EXERCISES.map((e) => [e.exercise_id, e]));

function missingOf(plan: {
  sessions: Array<{ exercises: Array<{ exercise_id: string }> }>;
}) {
  const patterns = new Set<string>();
  for (const s of plan.sessions)
    for (const e of s.exercises) {
      const traits = traitsOf(EXERCISES.get(e.exercise_id) as never);
      if (traits.measure === "reps") patterns.add(traits.pattern);
    }
  return Object.entries(BASIC)
    .filter(([, any]) => !any.some((p) => patterns.has(p)))
    .map(([name]) => name);
}

async function planOf(
  person: (typeof PEOPLE)[number],
  k: number,
  l: number,
  minutes: number,
  days: "in a row" | "changing",
  goal: string,
) {
  const week = WEEKDAYS.slice(0, k + l);
  const fixed = days === "in a row";
  const result = await stressPlan({
    card: {
      ...CARD_STRENGTH,
      minutes,
      goals: [goal],
      strengthStand: person.strength,
      days: k + l,
      trainingDays: fixed ? week.slice(0, k) : undefined,
      ...(fixed ? {} : { daysChange: true }),
      ...(!fixed && l > 0 ? { strengthDays: k } : {}),
      run: l > 0,
      ...(l > 0
        ? {
            runGoals: ["fitness"],
            runStand: person.run,
            ...(fixed ? { runDays: week.slice(k) } : { runsPerWeek: l }),
          }
        : {}),
    } as unknown as Partial<CardProfile>,
  });
  expect(result.done?.ok, JSON.stringify(result.done?.error)).toBe(true);
  const { plan, plan_insights } = result.done.state;
  return {
    plan,
    missing: missingOf(plan),
    limits: ((plan_insights.limits_de ?? []) as string[]).join(" "),
    short: (
      plan_insights.week as Array<{
        weekday: number;
        kinds: string[];
        minutes: number;
      }>
    ).filter(
      (d) =>
        d.kinds.includes("strength") &&
        d.minutes < minutes * SESSION_SHORT_BELOW_RATIO,
    ),
  };
}

describe.each(PEOPLE)("$name", (person) => {
  test("one and two strength days: every basic movement, with 0 to 4 runs", async () => {
    const wrong: string[] = [];
    for (const days of ["in a row", "changing"] as const)
      for (let k = 1; k <= FULL_WEEK_MAX_DAYS; k++)
        for (let l = 0; l <= 4; l++)
          for (const minutes of [30, 45, 60, 90]) {
            const where = `${days} ${k}+${l} ${minutes} min`;
            const p = await planOf(person, k, l, minutes, days, "muscle_gain");
            if (p.missing.length) wrong.push(`${where}: ${p.missing}`);
            if (p.limits.includes("Im Plan fehlt"))
              wrong.push(`${where}: ${p.limits}`);
            if (p.short.length && !p.limits.includes("dauer"))
              wrong.push(`${where}: short without a reason`);
          }
    expect(wrong).toEqual([]);
  }, 90_000);

  test("three to six strength days: a short session has its reason", async () => {
    const wrong: string[] = [];
    for (const goal of ["muscle_gain", "fat_loss", "strength"])
      for (let k = 3; k <= 6; k++)
        for (const l of [0, 2].filter((n) => k + n <= 6))
          for (const minutes of [45, 60, 90]) {
            const p = await planOf(person, k, l, minutes, "changing", goal);
            if (p.short.length && !p.limits.includes("dauer"))
              wrong.push(`${goal} ${k}+${l} ${minutes}: ${p.limits}`);
          }
    expect(wrong).toEqual([]);
  }, 90_000);
});

test("at home or with an area to protect: a gap has a real reason, never the room", async () => {
  const wrong: string[] = [];
  const seen = new Set<string>();
  const cases = [
    { places: ["home"], equipment: [] },
    { places: ["home"], equipment: ["dumbbells", "bench"] },
    { places: ["gym"], protect_areas: ["knee"] },
    { places: ["gym"], protect_areas: ["lower_back"] },
    { places: ["gym"], protect_areas: ["shoulder"] },
  ];
  for (const { protect_areas, ...where } of cases)
    for (const k of [1, 2])
      for (const l of [0, 2, 3])
        for (const session_minutes of [30, 45, 60]) {
          const days = WEEKDAY_IDS.slice(0, k + l);
          const result = await stressPlan({
            person: protect_areas ? { protect_areas } : {},
            training: {
              modules: {
                strength: true,
                running: l > 0,
                mobility: false,
                morning_routine: false,
              },
              primary_goal: "muscle_gain",
              days_per_week: k + l,
              training_days: days.slice(0, k),
              session_minutes,
              ...where,
              strength_background: LONG,
              ...(l > 0
                ? {
                    run: {
                      goal: "fitness",
                      weekdays: days.slice(k),
                      background: RUNNER,
                    },
                  }
                : {}),
            },
          });
          const name = JSON.stringify([where, protect_areas, k, l]);
          expect(result.done?.ok, name + JSON.stringify(result)).toBe(true);
          const said = (result.done.state.plan_insights.limits_de ?? []).join(
            " ",
          );
          const gaps = missingOf(result.done.state.plan);
          gaps.forEach((gap) => seen.add(gap));
          if (
            said.includes("dafür kein Platz") ||
            (gaps.length > 0 && !said.includes("Im Plan fehlt"))
          )
            wrong.push(`${name} ${session_minutes}: ${gaps} | ${said}`);
        }
  expect(wrong).toEqual([]);
  // The cases do hold real gaps (no pulling without any equipment).
  expect([...seen]).toContain("pull");
}, 60_000);

test("a race ahead: the card says what changes before it", async () => {
  const said = async (race_date: string | null) => {
    const result = await stressPlan({
      training: {
        modules: {
          strength: true,
          running: true,
          mobility: false,
          morning_routine: false,
        },
        primary_goal: "muscle_gain",
        days_per_week: 5,
        training_days: ["mon", "thu"],
        session_minutes: 60,
        places: ["gym"],
        strength_background: LONG,
        priority_override: "running",
        run: {
          goal: "10k",
          ...(race_date ? { race_date } : {}),
          weekdays: ["tue", "wed", "sat"],
          background: RUNNER,
        },
      },
    });
    expect(result.done?.ok, JSON.stringify(result)).toBe(true);
    return (result.done.state.plan_insights.limits_de ?? []).join(" ");
  };
  expect(await said("2027-03-14")).toContain(
    "Für deinen Wettkampf werden die Läufe in den letzten 10 Tagen davor kürzer",
  );
  expect(await said(null)).not.toContain("Wettkampf");
});

test("strength for years, new to running, 4+2, 60 minutes: no session far below the time", async () => {
  // Was 35 of 60 minutes on Monday: every pair at once as a superset.
  const p = await planOf(PEOPLE[1]!, 4, 2, 60, "changing", "muscle_gain");
  expect(p.short).toEqual([]);
});
