/**
 * Planner findings of stresstest round 2 (track D). Every setup is invented
 * and runs through the onboarding service of route v2 like the card saves it.
 */
import { describe, expect, test } from "vitest";
import {
  cardProfileOf,
  restDayMissing,
  withPlacement,
  type CardProfile,
} from "../src/views/model/onboarding";
import { specsOf } from "../src/analytics/planner/template-slots";
import { plannerProfileFor } from "../src/server/plan/planner-profile";
import { STARTER_EXERCISES } from "../src/shared/exercise-starter-catalog";
import type { TrainingPatch } from "../src/shared/onboarding-contract";
import type { Weekday } from "../src/shared/weekdays";
import { CARD_STRENGTH, stressPlan } from "./helpers/stresstest-plan";

const WD = ["mon", "tue", "wed", "thu", "fri", "sat", "sun"];
const dayOf = (x: any) => WD[x.preferred_weekday - 1];
const runDaysOf = (r: any) =>
  (r.done.state.plan.run_sessions ?? []).map(dayOf).sort() as string[];
const findingsOf = (r: any) =>
  (r.done.state.plan_validation?.findings ?? []).map((f: any) => f.code);

const RUN = {
  run: true,
  runGoals: ["fitness"],
  runStand: { recent: "gt10", years: "1to3" },
};

/** Strength Mo/Mi/Fr (or other days), runs on `runDays`, placement "extra". */
const extra = (
  runDays: string[],
  trainingDays = ["mon", "wed", "fri"],
  more: Record<string, unknown> = {},
) =>
  stressPlan({
    card: {
      ...CARD_STRENGTH,
      trainingDays,
      ...RUN,
      runDays,
      runsPerWeek: runDays.length,
      runPlacement: "extra",
      ...more,
    } as any,
  });

describe("stresstest r2 A: runs never fall away silently", () => {
  test("strength Mo/Mi/Fr, runs Mo/Do: both runs, Monday's after strength", async () => {
    const r = await extra(["mon", "thu"]);
    expect(r.done?.ok, JSON.stringify(r.done?.error)).toBe(true);
    expect(runDaysOf(r)).toEqual(["mon", "thu"]);
    const mon = r.done.state.plan.run_sessions.find(
      (x: any) => dayOf(x) === "mon",
    );
    expect(mon.placement).toBe("after_strength");
    expect(findingsOf(r)).not.toContain("runs_below_wish");
  });

  test("strength Mo/Mi/Fr, runs Mo/Di/Mi/Do: five days, no rest-day conflict", async () => {
    const r = await extra(["mon", "tue", "wed", "thu"]);
    expect(r.briefError).toBeUndefined();
    expect(r.done?.ok, JSON.stringify(r.done?.error)).toBe(true);
    expect(runDaysOf(r)).toEqual(["mon", "thu", "tue", "wed"]);
  });

  test("running days inside the strength days: the runs go after strength", async () => {
    const r = await extra(["mon", "fri"]);
    expect(r.done?.ok, JSON.stringify(r.done?.error)).toBe(true);
    expect(runDaysOf(r)).toEqual(["fri", "mon"]);
  });

  test("strength Di/Do/Sa with runs Di/Do and a stale extra: both runs", async () => {
    const r = await extra(["tue", "thu"], ["tue", "thu", "sat"]);
    expect(r.done?.ok, JSON.stringify(r.done?.error)).toBe(true);
    expect(runDaysOf(r)).toEqual(["thu", "tue"]);
  });

  test("extra with fixed strength days and no running days: runs besides them", async () => {
    const r = await stressPlan({
      training: {
        primary_goal: "muscle_gain",
        experience: "intermediate",
        days_per_week: 3,
        session_minutes: 60,
        environment: "gym",
        training_days: ["mon", "wed", "fri"],
        modules: { running: true, mobility: false, morning_routine: false },
        run_placement: "extra",
        run: {
          goal: "10k",
          runs_per_week: 2,
          base_minutes_per_week: 90,
          longest_run_4w_min: 45,
          preferred_environment: "outdoor",
          background: { recent: "gt10", years: "1to3" },
        },
      },
    });
    expect(r.done?.ok, JSON.stringify(r.done?.error)).toBe(true);
    const runs = runDaysOf(r);
    expect(runs).toHaveLength(2);
    for (const d of runs) expect(["mon", "wed", "fri"]).not.toContain(d);
    expect(findingsOf(r)).not.toContain("fixed_day_violated");
  });

  test("30 minutes with running days inside the strength days: fewer runs are named", async () => {
    const r = await extra(["mon", "fri"], ["mon", "wed", "fri"], {
      minutes: 30,
    });
    expect(r.done?.ok, JSON.stringify(r.done?.error)).toBe(true);
    // Below 40 minutes no run follows strength (K3): said, not silent.
    expect(runDaysOf(r)).toEqual([]);
    expect(findingsOf(r)).toContain("runs_below_wish");
    expect(r.brief.week_plan.notices.map((n: any) => n.code)).toContain(
      "run_dropped_no_light_day",
    );
  });

  test("a running beginner capped below the wish gets a notice and a hint", async () => {
    const r = await extra(["mon", "tue", "sat", "sun"], ["mon", "wed", "fri"], {
      runStand: { recent: "none", years: "lt1", pause: "gt12m" },
    });
    expect(r.done?.ok, JSON.stringify(r.done?.error)).toBe(true);
    const notices = r.brief.week_plan.notices.map((n: any) => n.code);
    expect(r.done.state.plan.run_sessions.length).toBeLessThan(4);
    expect(notices).toContain("beginner_days_capped");
    expect(findingsOf(r)).toContain("runs_below_wish");
  });
});

describe("stresstest r2 A (d): the placement follows the stored running days", () => {
  test("after a reload a change of the strength days derives the placement again", () => {
    const stored = cardProfileOf({
      path: "arnold_plan",
      person: {},
      training: {
        primary_goal: "muscle_gain",
        experience: null,
        days_per_week: 3,
        session_minutes: 60,
        environment: "gym",
        training_days: ["mon", "wed", "fri"],
        modules: { strength: true, running: true },
        run: { runs_per_week: 2, weekdays: ["tue", "thu"] },
        run_placement: "extra",
      },
      revision: 3,
      updated_at_utc: null,
    } as any);
    const picked: Partial<CardProfile> = {
      trainingDays: ["tue", "thu", "sat"],
      days: 3,
    };
    const now = { ...stored, ...picked } as CardProfile;
    // Nothing remembered in the card after the reload.
    expect(withPlacement(picked, now, undefined).runPlacement).toBe("combine");
  });
});

describe("fixed hybrid weeks from the browser stress test", () => {
  const hybrid = async (
    trainingDays: Weekday[],
    runDays: Weekday[],
    options: TrainingPatch = {},
  ) => {
    const result = await stressPlan({
      training: {
        primary_goal: "general_fitness",
        session_minutes: 45,
        places: ["home"],
        training_days: trainingDays,
        modules: {
          strength: true,
          running: true,
          mobility: false,
          morning_routine: false,
        },
        strength_background: {
          recent: "irregular",
          years: "lt1",
          pause: "none",
        },
        run_placement: "combine",
        ...options,
        run: {
          goal: "fitness",
          weekdays: runDays,
          background: { recent: "gt10", years: "lt1" },
          ...options.run,
        },
      },
    });
    expect(result.saved.ok, JSON.stringify(result.saved.error)).toBe(true);
    expect(result.briefError).toBeUndefined();
    return result;
  };

  test("Tuesday and Friday can both carry an easy run after strength for a beginner at home", async () => {
    const r = await hybrid(["tue", "fri"], ["tue", "fri"]);
    expect(r.done?.ok, JSON.stringify(r.done?.error)).toBe(true);
    expect(runDaysOf(r)).toEqual(["fri", "tue"]);
    expect(r.done.state.plan.run_sessions.map((s: any) => s.placement)).toEqual(
      ["after_strength", "after_strength"],
    );
  });

  test.each<{
    runs: Weekday[];
    goal: TrainingPatch["primary_goal"];
    places: TrainingPatch["places"];
    priority: TrainingPatch["priority_override"];
  }>([
    {
      runs: ["tue", "sun"],
      goal: "muscle_gain",
      places: ["gym"],
      priority: "strength",
    },
    {
      runs: ["tue", "fri", "sun"],
      goal: "fat_loss",
      places: ["gym", "home"],
      priority: "balanced",
    },
  ])(
    "named running days take precedence over a stale combine answer ($goal)",
    async ({ runs, goal, places, priority }) => {
      const r = await hybrid(["mon", "tue", "thu", "sat"], runs, {
        session_minutes: 60,
        primary_goal: goal,
        places,
        priority_override: priority,
        strength_background: { recent: "regular", years: "gt3" },
        run: { weekdays: runs, background: { recent: "gt10", years: "gt3" } },
      });
      expect(r.done?.ok, JSON.stringify(r.done?.error)).toBe(true);
      expect(runDaysOf(r)).toEqual([...runs].sort());
    },
  );

  test.each<{ strength: Weekday[]; years: "1to3" | "lt1" }>([
    { strength: ["mon", "tue", "wed", "thu", "fri", "sat"], years: "1to3" },
    {
      strength: ["mon", "tue", "wed", "thu", "fri", "sat", "sun"],
      years: "lt1",
    },
  ])(
    "a week with seven requested training days asks for a rest day",
    async ({ strength, years }) => {
      const r = await hybrid(strength, ["tue", "sun"], {
        session_minutes: 30,
        places: ["gym"],
        priority_override: "running",
        strength_background: { recent: "regular", years },
      });
      expect(
        restDayMissing({
          ...cardProfileOf(r.saved.state.session.profile),
          v2: true,
        }),
      ).toBe(true);
      expect(r.brief?.week_plan.conflicts.map((c: any) => c.code)).toContain(
        "no_rest_day",
      );
      expect(r.done?.ok).toBe(false);
    },
  );

  test("the proposal names each requested weekday whose run cannot fit", async () => {
    const r = await hybrid(["tue", "fri"], ["tue", "fri"], {
      session_minutes: 30,
    });
    expect(r.done?.ok, JSON.stringify(r.done?.error)).toBe(true);
    expect(runDaysOf(r)).toEqual([]);
    expect(r.done.state.plan_insights.limits_de).toContain(
      "Am Dienstag und Freitag fehlt jeweils ein gewünschter Lauf.",
    );
  });

  test("switching to flexible strength days clears a conflict with old fixed days", async () => {
    const r = await hybrid(
      ["mon", "tue", "wed", "thu", "fri", "sat"],
      ["tue", "sun"],
      {
        days_change_weekly: true,
        session_minutes: 60,
        places: ["gym"],
        strength_background: { recent: "regular", years: "gt3" },
      },
    );
    const card = { ...cardProfileOf(r.saved.state.session.profile), v2: true };
    expect(restDayMissing(card)).toBe(false);
    expect(withPlacement({ daysChange: true }, card).runPlacement).toBe(
      "extra",
    );
    expect(r.brief?.week_plan.conflicts.map((c: any) => c.code)).not.toContain(
      "no_rest_day",
    );
    expect(r.done?.ok, JSON.stringify(r.done?.error)).toBe(true);
  });

  test("the usual three strength days plus two separate runs remain intact", async () => {
    const r = await hybrid(["mon", "wed", "fri"], ["tue", "sun"], {
      places: ["gym"],
      priority_override: "running",
      strength_background: { recent: "regular", years: "1to3" },
      run: {
        weekdays: ["tue", "sun"],
        background: { recent: "gt10", years: "1to3" },
      },
    });
    expect(r.done?.ok, JSON.stringify(r.done?.error)).toBe(true);
    expect(runDaysOf(r)).toEqual(["sun", "tue"]);
    expect(r.done.state.plan.sessions).toHaveLength(3);
    expect(r.done.state.plan_insights.limits_de ?? []).not.toEqual(
      expect.arrayContaining([expect.stringContaining("gewünschter Lauf")]),
    );
  });
});

test("the proposal names the strength estimate and budget for the affected session", async () => {
  const r = await stressPlan({
    card: {
      ...CARD_STRENGTH,
      strengthStand: { recent: "irregular", years: "lt1", pause: "none" },
      trainingDays: ["mon"],
      minutes: 30,
    },
  });
  expect(r.done?.ok, JSON.stringify(r.done?.error)).toBe(true);
  expect(r.done.state.plan_insights.strength_over_budget).toEqual([
    {
      session_id: r.done.state.plan.sessions[0].session_id,
      minutes: expect.any(Number),
      budget: 30,
    },
  ]);
  expect(
    r.done.state.plan_insights.strength_over_budget[0].minutes,
  ).toBeGreaterThan(30);
});

describe("stresstest r2 B: running only ignores deselected strength answers", () => {
  test("old days, fixed days, minutes and a strength goal do not steer the runs", () => {
    const result = plannerProfileFor({
      setup: {
        path: "arnold_plan",
        person: {},
        training: {
          primary_goal: "muscle_gain",
          experience: "intermediate",
          days_per_week: 5,
          training_days: ["mon", "tue", "wed", "thu", "fri"],
          session_minutes: 30,
          environment: "gym",
          modules: {
            strength: false,
            running: true,
            mobility: false,
            morning_routine: false,
          },
          run: {
            runs_per_week: 2,
            weekdays: ["tue", "sat"],
            background: { recent: "gt10", years: "1to3" },
          },
        },
        revision: 2,
        updated_at_utc: null,
      },
      run_profile: null,
      mobility_profile: null,
      health_notice: null,
      active_plan: null,
    } as any);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.profile.days_per_week).toBe(2);
    expect(result.profile.training_days).toBeNull();
    expect(result.profile.session_minutes).not.toBe(30);
    expect(result.profile.primary_goal).toBe("endurance_running");
  });
});

describe("stresstest r2 D: every place has a choice of its own", () => {
  test.each([
    [["outdoor"], ["mon", "tue", "wed", "fri", "sat"]],
    [["outdoor"], ["mon", "tue", "wed", "thu", "fri", "sat"]],
    [
      ["gym", "outdoor"],
      ["mon", "tue", "wed", "thu", "fri", "sat"],
    ],
  ])("%j on %j days: the proposal goes through", async (places, days) => {
    const r = await stressPlan({
      card: { ...CARD_STRENGTH, places, trainingDays: days } as any,
    });
    expect(r.done?.ok, JSON.stringify(r.done?.error)).toBe(true);
    for (const s of r.brief.week_plan.sessions) {
      const leads = s.slots.map((x: any) => x.candidates[0]?.exercise_id);
      expect(new Set(leads).size, s.session_key).toBe(leads.length);
    }
  });
});

describe("stresstest r2 C: an arm focus keeps the core in the week", () => {
  const coreSets = (r: any) =>
    r.done.state.plan.sessions
      .flatMap((s: any) => s.exercises)
      .filter(
        (e: any) =>
          STARTER_EXERCISES.find((x) => x.exercise_id === e.exercise_id)
            ?.muscle_group === "core",
      )
      .reduce((n: number, e: any) => n + e.target_sets, 0);
  const card = (years: string, focusAreas: string[]) =>
    stressPlan({
      card: {
        ...CARD_STRENGTH,
        strengthStand: { recent: "regular", years },
        focusRegion: "balanced",
        focusAreas,
      } as any,
    });

  test.each([
    ["lt1", ["triceps"]],
    ["lt1", ["biceps"]],
    ["1to3", ["biceps"]],
    ["1to3", ["triceps"]],
  ])("%s years, focus %j: core sets in the week", async (years, focus) => {
    const r = await card(years, focus);
    expect(r.done?.ok, JSON.stringify(r.done?.error)).toBe(true);
    expect(coreSets(r)).toBeGreaterThan(0);
  });

  test("the core place of a full-body day stays; the arm gets its own place", () => {
    const specs = specsOf("fb_b", {
      profile: { focus_muscle_groups: ["arms"], focus_detail: ["biceps"] },
    } as any);
    expect(specs.some((s) => s.patterns.join() === "core")).toBe(true);
    const arm = specs.find((s) => s.extra?.primary_muscles_any?.length);
    expect(arm?.extra?.primary_muscles_any).toEqual(["biceps"]);
    // Without a fitting arm exercise this place is not created.
    expect(arm?.fallback).toBeNull();
  });
});

describe("stresstest r2 E: the running goals", () => {
  const runOnly = (
    runDays: string[],
    runGoals: string[],
    runStand: Record<string, string> = { recent: "gt10", years: "1to3" },
  ) =>
    stressPlan({
      card: {
        strength: false,
        run: true,
        mobility: false,
        morning: false,
        runGoals,
        runStand,
        runDays,
        runsPerWeek: runDays.length,
      } as any,
    });
  const runs = (r: any) =>
    r.done.state.plan.run_sessions
      .map((x: any) => `${dayOf(x)}:${x.run_type}`)
      .sort() as string[];

  test("longer on Sat/Sun: both runs on the wished days, one easy, one long", async () => {
    const r = await runOnly(["sat", "sun"], ["longer"]);
    expect(r.done?.ok, JSON.stringify(r.done?.error)).toBe(true);
    const got = runs(r);
    expect(got.map((x) => x.split(":")[0]).sort()).toEqual(["sat", "sun"]);
    expect(got.map((x) => x.split(":")[1]).sort()).toEqual(["base", "long"]);
    expect(findingsOf(r)).not.toContain("run_off_wished_day");
  });

  test("a running beginner who wants to get faster gets no tempo run", async () => {
    const r = await runOnly(["tue", "thu", "sat"], ["faster"], {
      recent: "lt10",
      years: "lt1",
      pause: "none",
    });
    expect(r.done?.ok, JSON.stringify(r.done?.error)).toBe(true);
    expect(runs(r).some((x) => x.endsWith(":tempo"))).toBe(false);
  });

  test("longer differs from fit with three runs too", async () => {
    const fit = await runOnly(["tue", "thu", "sat"], ["fitness"]);
    const longer = await runOnly(["tue", "thu", "sat"], ["longer"]);
    const types = (r: any) => runs(r).map((x) => x.split(":")[1]);
    expect(types(longer)).not.toEqual(types(fit));
    expect(types(longer)).toContain("long");
  });
});
