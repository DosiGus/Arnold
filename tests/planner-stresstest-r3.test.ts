/**
 * Planner findings of stresstest round 3. Every setup is invented (muscle
 * gain, gym, 60 minutes, 1-3 years of strength unless said otherwise) and
 * runs through the onboarding service of route v2 like the card saves it.
 */
import { describe, expect, test } from "vitest";
import type { CardProfile } from "../src/views/model/onboarding";
import { plannerProfileFor } from "../src/server/plan/planner-profile";
import { completeFigures } from "../src/server/mcp-onboarding";
import { planLimitsOf } from "../src/analytics/planner/plan-limits";
import { planWhyOf } from "../src/analytics/planner/why";
import { STARTER_EXERCISES } from "../src/shared/exercise-starter-catalog";
import { CARD_STRENGTH, stressPlan } from "./helpers/stresstest-plan";

const BEGINNER = { recent: "regular", years: "lt1" };

const RUN_ONLY = {
  modules: {
    strength: false,
    running: true,
    mobility: false,
    morning_routine: false,
  },
  run: {
    runs_per_week: 3,
    weekdays: ["mon", "wed", "sat"],
    aims: ["fitness"],
    background: { recent: "gt10", years: "1to3" },
  },
};

/** Strength on `trainingDays`, runs on `runDays` as the card derives it. */
const card = (
  trainingDays: string[],
  runDays: string[],
  more: Record<string, unknown> = {},
): Partial<CardProfile> =>
  ({
    ...CARD_STRENGTH,
    trainingDays,
    run: true,
    runGoals: ["fitness"],
    runStand: { recent: "gt10", years: "1to3" },
    runDays,
    days: new Set([...trainingDays, ...runDays]).size,
    ...more,
  }) as any;

const planOf = async (c: Partial<CardProfile>) => {
  const r = await stressPlan({ card: c });
  expect(r.done?.ok, JSON.stringify(r.done?.error ?? r.briefError)).toBe(true);
  return r.done.state;
};
const limitsOf = (state: any): string[] => state.plan_insights.limits_de ?? [];
const daysOf = (state: any) =>
  new Set(
    [...state.plan.sessions, ...(state.plan.run_sessions ?? [])].map(
      (x: any) => x.preferred_weekday,
    ),
  ).size;

describe("a beginner's days hold, the box says what Arnold advises (owner, 22.12.2026)", () => {
  test("strength Mo/Mi/Fr/Sa, runs Di/Sa: 4 + 2 on five days", async () => {
    const state = await planOf(
      card(["mon", "wed", "fri", "sat"], ["tue", "sat"], {
        strengthStand: BEGINNER,
      }),
    );
    expect(state.plan.sessions).toHaveLength(4);
    expect(state.plan.run_sessions).toHaveLength(2);
    expect(daysOf(state)).toBe(5);
    expect(limitsOf(state)).toContain(
      "Zum Einstieg reichen meist 3 Krafttage. Deine 4 bleiben im Plan, die Sätze pro Woche passen zu Einsteigern. Wird es dir zu viel, nimm einen Tag heraus.",
    );
  });

  test("run beginner, five runs, four on strength days: every run on its day", async () => {
    const state = await planOf(
      card(["mon", "tue", "thu", "sat"], ["mon", "tue", "thu", "sat", "sun"], {
        runStand: { recent: "none", years: "lt1", pause: "gt12m" },
      }),
    );
    expect(
      state.plan.run_sessions.map((r: any) => r.preferred_weekday).sort(),
    ).toEqual([1, 2, 4, 6, 7]);
    expect(limitsOf(state)).toContain(
      "Zum Einstieg empfiehlt Arnold höchstens 2 Läufe pro Woche. Deine 5 bleiben im Plan, dafür kurz und mit Gehpausen. Zwischen den Läufen liegt nicht immer ein Tag Pause.",
    );
  });
});

describe("stresstest r3 5: running only and the minutes from the chat", () => {
  const profileOf = (training: Record<string, unknown>) => {
    const result = plannerProfileFor({
      setup: { path: "arnold_plan", person: {}, training },
      run_profile: null,
      mobility_profile: null,
      health_notice: null,
      active_plan: null,
    } as any);
    expect(result.ok).toBe(true);
    return result.ok ? result.profile : null;
  };

  test("minutes named for the runs count, in the plan and in the chat", () => {
    const training = { ...RUN_ONLY, session_minutes: 30 };
    expect(profileOf(training)?.session_minutes).toBe(30);
    expect(completeFigures(training as any)).toBe(
      "Ausdauer und Laufen, 3 Läufe pro Woche, 30 Minuten je Lauf",
    );
  });

  test("minutes left from deselected strength count nowhere", () => {
    const training = {
      ...RUN_ONLY,
      primary_goal: "muscle_gain",
      days_per_week: 2,
      training_days: ["tue", "thu"],
      session_minutes: 30,
      strength_background: { recent: "regular", years: "1to3" },
    };
    expect(profileOf(training)?.session_minutes).not.toBe(30);
    expect(completeFigures(training as any)).toBe(
      "Ausdauer und Laufen, 3 Läufe pro Woche",
    );
  });
});

describe("stresstest r3 6: gym and home without a place per day", () => {
  test("a bare home: strength goes to the studio and the box says so", async () => {
    const state = await planOf({
      ...CARD_STRENGTH,
      places: ["gym", "home"],
      equipment: [],
    });
    const text = limitsOf(state).join(" ");
    expect(text).toContain("plant Arnold dein Krafttraining fürs Studio");
    expect(text).toContain("wähle den Ort je Tag");
    expect(text).not.toContain("Im Plan fehlt");
    expect(text).not.toContain("Widerstandsband");
  });
});

describe("stresstest r3 7: an arm focus next to a chest focus keeps the core", () => {
  test("beginner, three days, 45 minutes, biceps and chest", async () => {
    const state = await planOf({
      ...CARD_STRENGTH,
      strengthStand: BEGINNER,
      minutes: 45,
      focusAreas: ["biceps", "chest"],
    } as any);
    const abs = new Set(
      STARTER_EXERCISES.filter((e) =>
        (e.primary_muscles as readonly string[]).includes("abs"),
      ).map((e) => e.exercise_id as string),
    );
    const ids = state.plan.sessions.flatMap((x: any) =>
      x.exercises.map((e: any) => e.exercise_id),
    );
    expect(ids.filter((id: string) => abs.has(id)).length).toBeGreaterThan(0);
  });
});

describe("stresstest r3 9: hard runs are named only where there are some", () => {
  const why = (runs: number, hard_runs: number) =>
    planWhyOf(
      {
        status: "ok",
        sessions: [],
        levels: { strength: null, run: "advanced" },
        weekly_sets: {},
      } as any,
      40,
      null,
      [],
      { strength_sessions: 0, runs, hard_runs, heavy_leg_days: [] } as any,
    )![0];

  test("easy weeks, one run, mixed weeks", () => {
    expect(why(1, 0)).toBe("1 Lauf pro Woche, locker.");
    expect(why(2, 0)).toBe("2 Läufe pro Woche, beide locker.");
    expect(why(3, 1)).toBe(
      "3 Läufe pro Woche, harte und lockere Läufe mit Abstand zueinander.",
    );
  });
});

describe("stresstest r3 12: the limit of the long run holds for every run", () => {
  test("30 minutes at most: no other run is longer", async () => {
    const r = await stressPlan({
      training: {
        ...RUN_ONLY,
        run: { ...RUN_ONLY.run, long_run_minutes_max: 30 },
      },
    });
    expect(r.done?.ok, JSON.stringify(r.done?.error ?? r.briefError)).toBe(
      true,
    );
    const runs = r.brief.week_plan.runs;
    const long = runs.find((x: any) => x.run_type === "long");
    for (const run of runs)
      expect(run.minutes[1]).toBeLessThanOrEqual(long.minutes[1]);
  });
});
