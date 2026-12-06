/**
 * Planner findings of the stresstest (track A). Every setup is invented and
 * runs through the onboarding service of route v2 like the card saves it.
 */
import { describe, expect, test } from "vitest";
import { planTemplate } from "../src/analytics/planner/template";
import { STARTER_EXERCISES } from "../src/shared/exercise-starter-catalog";
import { CATALOG, withRun } from "./analytics-week-planner-fixtures";
import { CARD_STRENGTH, stressPlan } from "./helpers/stresstest-plan";

/* eslint-disable @typescript-eslint/no-explicit-any */
const WD = ["mon", "tue", "wed", "thu", "fri", "sat", "sun"];

describe("stresstest 2: runs on their own days next to fixed strength days", () => {
  test.each([[["tue", "sat"]], [["thu", "sun"]], [["tue", "thu", "sun"]]])(
    "strength Mo/Mi/Fr, runs on %j: every run on its day",
    async (runDays) => {
      const r = await stressPlan({
        card: {
          ...CARD_STRENGTH,
          run: true,
          runGoals: ["fitness"],
          runStand: { recent: "gt10", years: "1to3" },
          runDays,
          runsPerWeek: runDays.length,
          runPlacement: "extra",
        } as any,
      });
      expect(r.done?.ok, JSON.stringify(r.done?.error)).toBe(true);
      const plan = r.done.state.plan;
      const runs = plan.run_sessions.map(
        (x: any) => WD[x.preferred_weekday - 1],
      );
      expect(runs.sort()).toEqual([...runDays].sort());
      const strength = plan.sessions.map(
        (x: any) => WD[x.preferred_weekday - 1],
      );
      expect(strength.sort()).toEqual(["fri", "mon", "wed"]);
    },
  );
});

const NO_AREA = {
  strength: false,
  run: false,
  mobility: false,
  morning: false,
};
const RUN_CARD = {
  run: true,
  runGoals: ["fitness"],
  runStand: { recent: "gt10", years: "1to3" },
  runDays: ["thu", "sun"],
  runsPerWeek: 2,
};
const MOB_CARD = { mobility: true, mobilityFocus: ["hips"], job: "sitting" };
const MORNING_CARD = { morning: true, morningMinutes: 10 };

describe("stresstest 3: every area choice leads to a plan or an honest question", () => {
  test.each([
    ["running", { ...NO_AREA, ...RUN_CARD }],
    ["running + mobility", { ...NO_AREA, ...RUN_CARD, ...MOB_CARD }],
    ["running + morning", { ...NO_AREA, ...RUN_CARD, ...MORNING_CARD }],
  ])("%s without strength: a plan with the runs", async (_, card) => {
    const r = await stressPlan({ card: card as any });
    expect(r.saved.state.progress.missing_fields).toEqual([]);
    expect(r.briefError).toBeUndefined();
    expect(r.done?.ok, JSON.stringify(r.done?.error)).toBe(true);
    const runs = r.done.state.plan.run_sessions.map(
      (x: any) => WD[x.preferred_weekday - 1],
    );
    expect(runs.sort()).toEqual(["sun", "thu"]);
  });

  test.each([
    ["mobility", { ...NO_AREA, ...MOB_CARD }],
    ["morning routine", { ...NO_AREA, ...MORNING_CARD }],
    ["mobility + morning", { ...NO_AREA, ...MOB_CARD, ...MORNING_CARD }],
  ])("%s alone: the card asks for strength or running", async (_, card) => {
    const r = await stressPlan({ card: card as any, submit: false });
    const state = r.saved.state;
    expect(state.progress.missing_fields).toEqual(["training.modules"]);
    expect(state.session.status).not.toBe("PROFILE_READY");
    expect(r.briefError?.details).toEqual(["training.modules: fehlt"]);
  });
});

const runTypes = (r: any) =>
  r.done.state.plan.run_sessions.map((x: any) => x.run_type).sort();

describe("stresstest 14: the running goal shapes the runs", () => {
  const card = (runGoals: string[]) =>
    stressPlan({
      card: {
        ...NO_AREA,
        ...RUN_CARD,
        runDays: ["tue", "sat"],
        runGoals,
      } as any,
    });

  test("fit, faster and longer give three different weeks", async () => {
    const fit = runTypes(await card(["fitness"]));
    const faster = runTypes(await card(["faster"]));
    const longer = runTypes(await card(["longer"]));
    expect(fit).toEqual(["base", "fartlek"]);
    expect(faster).toContain("tempo");
    expect(longer).toContain("long");
  });

  test("5k, 10k and half marathon without a race date differ from fitness", async () => {
    const chat = (goal: string) =>
      stressPlan({
        training: {
          primary_goal: "endurance_running",
          days_per_week: 2,
          session_minutes: 45,
          environment: "outdoor",
          modules: {
            strength: false,
            running: true,
            mobility: false,
            morning_routine: false,
          },
          run: {
            goal,
            runs_per_week: 2,
            base_minutes_per_week: 90,
            longest_run_4w_min: 45,
            preferred_environment: "outdoor",
            background: { recent: "gt10", years: "1to3" },
          },
        },
      });
    expect(runTypes(await chat("fitness"))).toEqual(["base", "fartlek"]);
    expect(runTypes(await chat("10k"))).toContain("tempo");
    expect(runTypes(await chat("5k"))).toContain("tempo");
    expect(runTypes(await chat("half_marathon"))).toContain("long");
  });
});

describe("stresstest 21: runs on the same day go on the wished days", () => {
  test.each([
    [
      ["mon", "wed", "fri"],
      ["mon", "wed"],
    ],
    [["mon", "wed", "fri"], ["mon"]],
    [
      ["tue", "thu", "sat"],
      ["tue", "sat"],
    ],
    [
      ["mon", "tue", "thu", "fri"],
      ["mon", "thu"],
    ],
  ])(
    "strength %j, runs after strength on %j",
    async (trainingDays, runDays) => {
      const r = await stressPlan({
        card: {
          ...CARD_STRENGTH,
          trainingDays,
          ...RUN_CARD,
          runDays,
          runsPerWeek: runDays.length,
          runPlacement: "combine",
        } as any,
      });
      expect(r.done?.ok, JSON.stringify(r.done?.error)).toBe(true);
      const plan = r.done.state.plan;
      const days = plan.run_sessions
        .map((x: any) => {
          const host = plan.sessions.find(
            (s: any) => s.session_id === x.host_session_id,
          );
          return WD[(x.preferred_weekday ?? host?.preferred_weekday) - 1];
        })
        .sort();
      expect(days).toEqual([...runDays].sort());
    },
  );
});

const PRIMARY = new Map(
  STARTER_EXERCISES.map((e) => [e.exercise_id, e.primary_muscles[0]]),
);
/** Planned sets per primary muscle of the plan's exercises. */
async function setsByMuscle(card: Record<string, unknown>) {
  const r = await stressPlan({ card: { ...CARD_STRENGTH, ...card } as any });
  expect(r.done?.ok, JSON.stringify(r.done?.error)).toBe(true);
  const out: Record<string, number> = {};
  for (const s of r.done.state.plan.sessions)
    for (const e of s.exercises) {
      const m = String(PRIMARY.get(e.exercise_id));
      out[m] = (out[m] ?? 0) + e.target_sets;
    }
  return out;
}

describe("stresstest 15: a muscle focus adds work to that muscle", () => {
  const TWO_FULL_BODY = { trainingDays: ["tue", "fri"], minutes: 45 };
  const FOUR_DAYS = { trainingDays: ["mon", "tue", "thu", "fri"] };

  test("biceps focus on two full-body days", async () => {
    const none = await setsByMuscle({ ...TWO_FULL_BODY, focusAreas: [] });
    const biceps = await setsByMuscle({
      ...TWO_FULL_BODY,
      focusAreas: ["biceps"],
    });
    expect(biceps.biceps ?? 0).toBeGreaterThanOrEqual((none.biceps ?? 0) + 6);
  });

  test("calves focus in an upper/lower week", async () => {
    const none = await setsByMuscle({ ...FOUR_DAYS, focusAreas: [] });
    const calves = await setsByMuscle({ ...FOUR_DAYS, focusAreas: ["calves"] });
    expect(calves.calves ?? 0).toBeGreaterThan(none.calves ?? 0);
  });

  test("calves focus on two full-body days", async () => {
    const none = await setsByMuscle({ ...TWO_FULL_BODY, focusAreas: [] });
    const calves = await setsByMuscle({
      ...TWO_FULL_BODY,
      focusAreas: ["calves"],
    });
    expect(calves.calves ?? 0).toBeGreaterThanOrEqual((none.calves ?? 0) + 4);
  });

  test("arms without a part train biceps and triceps", async () => {
    const arms = await setsByMuscle({ ...FOUR_DAYS, focusAreas: ["arms"] });
    expect(arms.biceps ?? 0).toBeGreaterThan(0);
    expect(arms.triceps ?? 0).toBeGreaterThan(0);
  });
});

const EXERCISE = new Map(STARTER_EXERCISES.map((e) => [e.exercise_id, e]));
const planIds = (r: any): string[] =>
  r.done.state.plan.sessions.flatMap((s: any) =>
    s.exercises.map((e: any) => e.exercise_id),
  );

describe("stresstest 22: places and level of the exercises", () => {
  test("1–3 years at home: no exercise for the advanced", async () => {
    const r = await stressPlan({
      card: { ...CARD_STRENGTH, places: ["home"] } as any,
    });
    expect(r.done?.ok, JSON.stringify(r.done?.error)).toBe(true);
    const advanced = planIds(r).filter(
      (id) => EXERCISE.get(id)?.level === "advanced",
    );
    expect(advanced).toEqual([]);
  });

  test("gym and outdoor without a place per day: pulls on the bar", async () => {
    const r = await stressPlan({
      card: { ...CARD_STRENGTH, places: ["gym", "outdoor"] } as any,
    });
    expect(r.done?.ok, JSON.stringify(r.done?.error)).toBe(true);
    const pulls = planIds(r).filter((id) =>
      EXERCISE.get(id)?.needs.includes("pull_up_bar"),
    );
    expect(pulls.length).toBeGreaterThan(0);
  });
});

describe("stresstest small: the conflict option keeps a rest day", () => {
  test.each([
    [3, 7, "1 Krafttag und 5 Läufe an eigenen Tagen."],
    [3, 5, "1 Krafttag und 5 Läufe an eigenen Tagen."],
    [4, 4, "2 Krafttage und 4 Läufe an eigenen Tagen."],
  ])("%i strength days and %i runs", (days, runs, text) => {
    const t = planTemplate(
      withRun(
        {
          days_per_week: days,
          strength_level: "advanced",
          run_placement: "extra",
        },
        { runs_per_week: runs, run_level: "advanced" },
      ),
      "onboarding",
      CATALOG,
    );
    expect(t.status).toBe("conflict");
    const c = t.conflicts[0]!;
    expect(c.options_de).toContain(text);
    const option = c.options.find((o) => o.days_per_week !== undefined)!;
    expect(option.days_per_week! + option.run!.runs_per_week!).toBe(6);
  });
});
