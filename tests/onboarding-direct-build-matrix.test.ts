/**
 * The direct plan build of the setup (`build_onboarding_plan`, planner v2)
 * across the answers a user can give (tester round 09.12.2026): days,
 * modules (strength, running split/combine, mobility with morning routine),
 * minutes, places, goals, focus, named lifts, pull-ups and edge cases.
 *
 * Every case ends in a stored draft with a valid plan or in a plain German
 * refusal; never an error without text. A sample, not the full cross
 * product: every value of every dimension is covered at least once.
 */
import { MIN_AGE_YEARS } from "../src/shared/min-age";
import { afterAll, describe, expect, it } from "vitest";
import {
  Client,
  StreamableHTTPClientTransport,
  type CallToolResult,
} from "@modelcontextprotocol/client";
import { randomUUID } from "node:crypto";
import type { Server } from "node:http";
import { createHttpApp } from "../src/server/http";
import { createFixtureOnboarding } from "../src/server/onboarding/fixture";
import { newTrackerDataset } from "../src/server/account/catalog";
import { HEALTH_NOTICE_TEXT_VERSION } from "../src/shared/health-notice";
import {
  OnboardingPlanCardResultSchema,
  OnboardingPlanCardViewSchema,
  type OnboardingState,
} from "../src/shared/onboarding-contract";
import { suggestionsForSetup } from "../src/shared/setup-goals";

const rid = () => randomUUID();

/** `both`: strength and running without a placement (days in total, Kevin 09.12.2026). */
type Modules = "strength" | "run" | "split" | "combine" | "both" | "mobility";
type Place = "gym" | "home" | "home_db" | "outdoor" | "mixed";

interface Case {
  name: string;
  modules: Modules;
  days: number;
  minutes: number;
  place: Place;
  goal?: string;
  person?: Record<string, unknown>;
  training?: Record<string, unknown>;
}

/** One fresh server and setup per case: answers never leak between cases. */
async function open() {
  const runtime = createFixtureOnboarding({
    dataset: newTrackerDataset(`trk_${rid().slice(0, 8)}`),
  });
  const http: Server = createHttpApp({
    workoutRuntime: runtime,
    allowedHosts: ["127.0.0.1", "localhost"],
  }).listen(0, "127.0.0.1");
  await new Promise<void>((resolve) => http.once("listening", resolve));
  const client = new Client({ name: "matrix", version: "1" });
  await client.connect(
    new StreamableHTTPClientTransport(
      new URL(
        `http://127.0.0.1:${(http.address() as { port: number }).port}/mcp`,
      ),
    ),
  );
  const call = async (name: string, args: Record<string, unknown> = {}) =>
    (await client.callTool({ name, arguments: args })) as CallToolResult;
  const close = async () => {
    await client.close();
    await new Promise<void>((resolve) => http.close(() => resolve()));
  };
  return { call, close };
}

const PLACES: Record<Place, Record<string, unknown>> = {
  gym: { places: ["gym"] },
  home: { places: ["home"], equipment: [] },
  home_db: { places: ["home"], equipment: ["dumbbells", "bench"] },
  outdoor: { places: ["outdoor"] },
  mixed: { places: ["gym", "home"], equipment: ["dumbbells"] },
};

function profileOf(c: Case) {
  const strength = c.modules !== "run";
  const running = ["run", "split", "combine", "both"].includes(c.modules);
  const mobility = c.modules === "mobility";
  return {
    path: "arnold_plan",
    person: {
      health_notice: {
        acknowledge: true,
        text_version: HEALTH_NOTICE_TEXT_VERSION,
        adult_confirmed: true,
      },
      age_years: 30,
      height_cm: 180,
      body_weight_kg: 80,
      sex: "male",
      ...c.person,
    },
    training: {
      modules: {
        strength,
        running,
        mobility,
        morning_routine: mobility,
        ...(mobility ? { mobility_sessions: true } : {}),
      },
      primary_goal:
        c.goal ?? (c.modules === "run" ? "endurance_running" : "muscle_gain"),
      days_per_week: c.days,
      session_minutes: c.minutes,
      ...PLACES[c.place],
      strength_background: { recent: "regular", years: "1to3" },
      ...(running
        ? {
            run: {
              aims: ["fitness"],
              background: { recent: "gt10", years: "1to3" },
            },
          }
        : {}),
      ...(c.modules === "split" || c.modules === "combine"
        ? { run_placement: c.modules }
        : {}),
      // The card's answers (card mode), as the setup card sends them.
      ...(mobility
        ? {
            mobility_focus: ["hips", "lower_back"],
            job: "sitting",
            morning_minutes: 10,
          }
        : {}),
      ...c.training,
    },
  };
}

interface Outcome {
  status: string;
  message: string;
  isError: boolean;
  text: string;
  state: OnboardingState | null;
  plan_error: string | undefined;
  ms: number;
  saveError: string | null;
}

/** Saves the answers and builds; a refused save counts as the outcome. */
async function run(c: Case): Promise<Outcome> {
  const { call, close } = await open();
  try {
    await call("show_arnold_onboarding", {});
    const saved = await call("update_onboarding_profile", {
      request_id: rid(),
      profile: profileOf(c),
    });
    const savedText =
      saved.content[0]?.type === "text" ? saved.content[0].text : "";
    if (saved.isError)
      return {
        status: "save_refused",
        message: savedText,
        isError: true,
        text: savedText,
        state: null,
        plan_error: undefined,
        ms: 0,
        saveError: savedText,
      };
    const started = performance.now();
    const built = await call("build_onboarding_plan", { request_id: rid() });
    const ms = performance.now() - started;
    const text = built.content[0]?.type === "text" ? built.content[0].text : "";
    const outcome = built.structuredContent
      ? OnboardingPlanCardResultSchema.parse(built.structuredContent)
      : { status: "none", message: "" };
    const meta = (built._meta?.arnold as { onboarding_view?: unknown })
      ?.onboarding_view;
    const view = meta ? OnboardingPlanCardViewSchema.parse(meta) : null;
    return {
      ...outcome,
      isError: built.isError === true,
      text,
      state: view?.state ?? null,
      plan_error: view?.plan_error,
      ms,
      saveError: null,
    };
  } finally {
    await close();
  }
}

/** Plain German for the user: no tool names, codes or field names. */
function expectPlainGerman(message: string) {
  expect(message.length).toBeGreaterThan(10);
  expect(message).not.toMatch(/[a-z]+_[a-z]+/);
  expect(message).not.toMatch(/\b[A-Z]{2,}_[A-Z]+/);
}

const strengthSessions = (state: OnboardingState) =>
  state.plan!.sessions.filter((s) =>
    s.exercises.some((e) => e.status === "active"),
  );
const exerciseIds = (state: OnboardingState) =>
  strengthSessions(state).flatMap((s) =>
    s.exercises.filter((e) => e.status === "active").map((e) => e.exercise_id),
  );

/** Draft with a valid plan, or a plain refusal; returns the outcome. */
function expectSound(c: Case, out: Outcome) {
  const label = `${c.name}: ${out.status} ${out.message} ${out.text}`;
  expect(out.saveError, label).toBeNull();
  expect(out.text.length, label).toBeGreaterThan(0);
  expect(["draft_ready", "blocked"], label).toContain(out.status);
  if (out.status === "blocked") {
    expectPlainGerman(out.message);
    return;
  }
  expect(out.isError, label).toBe(false);
  const state = out.state!;
  expect(state.plan?.status, label).toBe("draft");
  expect(state.plan_validation?.valid, label).toBe(true);
  const strength = strengthSessions(state).length;
  const runs = (state.plan!.run_sessions ?? []).filter(
    (r) => r.status === "active",
  ).length;
  if (c.modules !== "run") expect(strength, label).toBeGreaterThan(0);
  if (c.modules === "run") expect(runs, label).toBeGreaterThan(0);
  if (c.modules === "strength" || c.modules === "mobility")
    expect(runs, label).toBe(0);
  // At least one rest day in every week.
  expect(
    state.plan_insights?.summary?.rest_weekdays.length ?? 0,
    label,
  ).toBeGreaterThan(0);
  // Kevin 09.12.2026: never more training days than the days per week.
  expect(trainingDaysOf(state), label).toBeLessThanOrEqual(c.days);
}

/** Weekdays with strength, a run or own cardio (the card's head line). */
const trainingDaysOf = (state: OnboardingState) =>
  7 - (state.plan_insights?.summary?.rest_weekdays.length ?? 7);

const results: { c: Case; out: Outcome }[] = [];
afterAll(() => {
  // The table of the sample, for the report (status, build time, minutes).
  const rows = results.map(({ c, out }) => {
    const sum = out.state?.plan_insights?.summary;
    return `${c.name.padEnd(44)} ${out.status.padEnd(12)} ${String(Math.round(out.ms)).padStart(5)} ms  Kraft ${sum?.strength_minutes_per_session ?? "-"} / Lauf ${sum?.run_minutes_per_session ?? "-"} / alt ${sum?.minutes_per_session ?? "-"}${out.status === "blocked" ? `  „${out.message}“` : ""}`;
  });
  console.log(`\n${rows.join("\n")}\n`);
});

async function check(c: Case) {
  const out = await run(c);
  results.push({ c, out });
  expectSound(c, out);
  return out;
}

/* ------------------------------------------------------------- the sample */

const MODULES: Modules[] = [
  "strength",
  "run",
  "split",
  "combine",
  "both",
  "mobility",
];
const MINUTES = [30, 45, 60, 90];
const PLACE_LIST: Place[] = ["gym", "home", "home_db", "outdoor", "mixed"];

// Days × modules, with minutes and places rotating so each appears often.
const GRID: Case[] = [2, 3, 4, 5].flatMap((days, d) =>
  MODULES.map((modules, m) => ({
    name: `${days} Tage, ${modules}, ${MINUTES[(d + m) % 4]} Min., ${PLACE_LIST[(d * 2 + m) % 5]}`,
    modules,
    days,
    minutes: MINUTES[(d + m) % 4]!,
    place: PLACE_LIST[(d * 2 + m) % 5]!,
  })),
);
// Minutes × places for strength with mobility (the build the chat did before).
const BUDGET: Case[] = [...MINUTES, 75].flatMap((minutes) =>
  PLACE_LIST.map((place) => ({
    name: `3 Tage, mobility, ${minutes} Min., ${place}`,
    modules: "mobility" as const,
    days: 3,
    minutes,
    place,
  })),
);

describe("direct plan build matrix", () => {
  it.each(GRID)("$name", async (c) => {
    await check(c);
  });

  it.each(BUDGET)("$name", async (c) => {
    const out = await check(c);
    if (out.status !== "draft_ready") return;
    const state = out.state!;
    // Morning routine and mobility sessions come with the plan.
    const routines = (state.plan!.mobility_sessions ?? []).filter(
      (s) => s.status === "active",
    );
    expect(routines.filter((r) => r.kind === "morning")).toHaveLength(1);
    expect(routines.filter((r) => r.kind === "session")).toHaveLength(2);
    const morning = routines.find((r) => r.kind === "morning")!;
    expect(morning.weekdays).toEqual([1, 2, 3, 4, 5, 6, 7]);
    expect(morning.minutes).toBe(10);
    // The strength block fits the asked minutes roughly (M6).
    const strength = state.plan_insights?.summary?.strength_minutes_per_session;
    expect(strength).not.toBeNull();
    expect(strength!).toBeLessThanOrEqual(Math.ceil(c.minutes * 1.2));
    expect(strength!).toBeGreaterThanOrEqual(Math.floor(c.minutes * 0.5));
    // Kevin 09.12.2026: from 75 minutes the planner fills the time with the
    // places of a long session and stays within it (was 45–53 minutes for
    // 75 and 90). Without any equipment at home the catalogue holds less.
    if (c.minutes >= 75) {
      expect(strength!).toBeLessThanOrEqual(c.minutes);
      expect(strength!).toBeGreaterThanOrEqual(
        Math.floor(c.minutes * (c.place === "home" ? 0.7 : 0.8)),
      );
    }
  });

  // Kevin 09.12.2026 (tester round): 75 and 90 minutes used to give 50–58
  // minutes of strength. Two to four days in the gym now use 80–100 % of it,
  // no muscle group above 20 weekly sets, and two days reach the range.
  it.each(
    [2, 3, 4].flatMap((days) =>
      [75, 90].map((minutes) => ({
        name: `${days} Tage, strength, ${minutes} Min., gym (lang)`,
        modules: "strength" as const,
        days,
        minutes,
        place: "gym" as const,
      })),
    ),
  )("$name", async (c) => {
    const out = await check(c);
    expect(out.status).toBe("draft_ready");
    const insights = out.state!.plan_insights!;
    const strength = insights.summary!.strength_minutes_per_session!;
    expect(strength).toBeLessThanOrEqual(c.minutes);
    expect(strength).toBeGreaterThanOrEqual(Math.floor(c.minutes * 0.8));
    expect(insights.summary!.strength_minutes_wanted ?? null).toBeNull();
    for (const row of insights.weekly_sets)
      expect(row.sets, row.muscle_group).toBeLessThanOrEqual(20);
    const judged = insights.weekly_sets.filter((r) => r.min !== null);
    const inRange = judged.filter(
      (r) => r.sets >= r.min! && (r.max === null || r.sets <= r.max),
    );
    // Was 0 of 5 with two days; the front thigh of a two-day week stays short.
    // So do its shoulders since rows no longer count for them (27.12.2026).
    expect(inRange.length, JSON.stringify(judged)).toBeGreaterThanOrEqual(
      c.days === 2 && c.minutes === 75 ? 2 : 4,
    );
  });

  it("6 days keep a rest day, 7 days are refused in plain words", async () => {
    const six = await check({
      name: "6 Tage, strength, 60 Min., gym",
      modules: "strength",
      days: 6,
      minutes: 60,
      place: "gym",
    });
    expect(six.status).toBe("draft_ready");
    const seven = await run({
      name: "7 Tage",
      modules: "strength",
      days: 7,
      minutes: 60,
      place: "gym",
    });
    results.push({
      c: {
        name: "7 Tage",
        modules: "strength",
        days: 7,
        minutes: 60,
        place: "gym",
      },
      out: seven,
    });
    // Refused either when saving or when building, always in words.
    if (seven.status === "save_refused")
      expect(seven.text.length).toBeGreaterThan(10);
    else {
      expect(seven.status).toBe("blocked");
      expectPlainGerman(seven.message);
    }
  });

  it.each([
    "muscle_gain",
    "strength",
    "fat_loss",
    "general_fitness",
    "endurance_running",
  ])("goal %s with strength and with strength and running", async (goal) => {
    await check({
      name: `Ziel ${goal}, strength`,
      modules: "strength",
      days: 3,
      minutes: 60,
      place: "gym",
      goal,
    });
    await check({
      name: `Ziel ${goal}, split`,
      modules: "split",
      days: 4,
      minutes: 60,
      place: "gym",
      goal,
    });
  });

  it("focus areas are trained", async () => {
    const out = await check({
      name: "Fokus Trizeps und Rumpf",
      modules: "strength",
      days: 3,
      minutes: 60,
      place: "gym",
      training: { focus_areas: ["triceps", "core"] },
    });
    expect(out.status).toBe("draft_ready");
  });

  it("named lifts are in the plan with plausible start loads, pull-ups within the maximum", async () => {
    const known = {
      squat: { kg: 100, reps: 5 },
      deadlift: { kg: 120, reps: 5 },
      "bench-press": { kg: 80, reps: 8 },
    };
    const out = await check({
      name: "bekannte Gewichte, Klimmzug 6",
      modules: "strength",
      days: 3,
      minutes: 60,
      place: "gym",
      training: { known_loads: known, known_pull_up: { added_kg: 0, reps: 6 } },
    });
    expect(out.status).toBe("draft_ready");
    const state = out.state!;
    const items = strengthSessions(state).flatMap((s) =>
      s.exercises.filter((e) => e.status === "active"),
    );
    for (const [lift, figure] of Object.entries(known)) {
      const found = items.filter((e) => e.exercise_id === lift);
      expect(found.length, lift).toBeGreaterThan(0);
      for (const item of found)
        if (item.target_load_kg != null)
          expect(item.target_load_kg, lift).toBeLessThanOrEqual(figure.kg);
    }
    for (const item of items.filter((e) => e.exercise_id === "pull-up"))
      expect(item.rep_max ?? 0).toBeLessThanOrEqual(6);
    // Goals only for exercises of the plan and never for running (N4).
    const goals = suggestionsForSetup(
      state.session.profile.training,
      exerciseIds(state),
      "2026-12-09",
    );
    expect(goals.length).toBeGreaterThan(0);
    for (const goal of goals) {
      expect(goal.kind).not.toBe("run_time_for_distance");
      expect(exerciseIds(state)).toContain(goal.exercise_id);
    }
  });

  it("keeps the tester's answers (K1) working after running is deselected", async () => {
    const { call, close } = await open();
    try {
      await call("show_arnold_onboarding", {});
      const tester = profileOf({
        name: "K1",
        modules: "split",
        days: 3,
        minutes: 90,
        place: "gym",
        person: {
          age_years: 31,
          height_cm: 178,
          body_weight_kg: 88,
          protect_areas: ["knee"],
        },
        training: {
          secondary_goals: ["fat_loss"],
          strength_background: {
            recent: "irregular",
            years: "gt3",
            pause: "none",
          },
          focus_areas: ["triceps", "core"],
          known_loads: {
            squat: { kg: 20, reps: 10 },
            deadlift: { kg: 50, reps: 5 },
            "bench-press": { kg: 70, reps: 8 },
          },
          known_pull_up: { added_kg: 0, reps: 11 },
          days_change_weekly: true,
          current_cardio_minutes_week: 120,
          run: {
            aims: ["fitness"],
            background: { recent: "gt10", years: "lt1" },
            reference: {
              distance_m: 5000,
              time_s: 1500,
              date: "2026-11-30",
              source: "user",
            },
          },
        },
      });
      expect(
        (
          await call("update_onboarding_profile", {
            request_id: rid(),
            profile: tester,
          })
        ).isError,
      ).toBeFalsy();
      expect(
        (await call("build_onboarding_plan", { request_id: rid() })).isError,
      ).toBeFalsy();
      const off = await call("update_onboarding_profile", {
        request_id: rid(),
        profile: {
          training: {
            modules: {
              strength: true,
              running: false,
              mobility: false,
              morning_routine: false,
            },
            days_per_week: 2,
          },
        },
      });
      expect(off.isError).toBeFalsy();
      const built = await call("build_onboarding_plan", {
        request_id: rid(),
        rebuild: true,
      });
      expect(built.isError).toBeFalsy();
      expect(
        OnboardingPlanCardResultSchema.parse(built.structuredContent).status,
      ).toBe("draft_ready");
      const state = OnboardingPlanCardViewSchema.parse(
        (built._meta?.arnold as { onboarding_view?: unknown }).onboarding_view,
      ).state;
      expect(
        state.plan!.run_sessions?.filter((r) => r.status === "active") ?? [],
      ).toHaveLength(0);
      expect(strengthSessions(state)).toHaveLength(2);
      // N3/N5: no running goal without running, lifts only from the plan.
      const goals = suggestionsForSetup(
        state.session.profile.training,
        exerciseIds(state),
        "2026-12-09",
      );
      expect(goals.some((g) => g.kind === "run_time_for_distance")).toBe(false);
      for (const goal of goals)
        expect(exerciseIds(state)).toContain(goal.exercise_id);
      // Nothing about running in the plan's limits or explanation.
      for (const line of [
        ...(state.plan_insights?.limits_de ?? []),
        ...(state.plan_insights?.why_de ?? []),
      ])
        expect(line).not.toMatch(/Lauf|Läuf/);
    } finally {
      await close();
    }
  });

  it.each([
    {
      name: "Alter unter dem Mindestalter",
      person: { age_years: MIN_AGE_YEARS - 1 },
    },
    { name: "Alter 80", person: { age_years: 80 } },
    { name: "50 kg", person: { body_weight_kg: 50, height_cm: 160 } },
    { name: "200 kg", person: { body_weight_kg: 200 } },
    {
      name: "Anfänger nach langer Pause",
      training: {
        strength_background: { recent: "none", years: "lt1", pause: "gt12m" },
      },
    },
  ])("edge case: $name", async (edge) => {
    const c: Case = {
      modules: "strength",
      days: 3,
      minutes: 45,
      place: "gym",
      ...edge,
    };
    const out = await run(c);
    results.push({ c, out });
    if (edge.name === "Alter unter dem Mindestalter") {
      // Refused when saving or when building, always in words.
      expect(out.status).not.toBe("draft_ready");
      expect(
        (out.status === "blocked" ? out.message : out.text).length,
      ).toBeGreaterThan(10);
      if (out.status === "blocked") expectPlainGerman(out.message);
      return;
    }
    expectSound(c, out);
    expect(out.status).toBe("draft_ready");
  });

  it("the same long session twice gives the same plan", async () => {
    const c: Case = {
      name: "zweimal gleich, 90 Min.",
      modules: "strength",
      days: 2,
      minutes: 90,
      place: "gym",
    };
    const items = (out: Outcome) =>
      strengthSessions(out.state!).map((s) =>
        s.exercises
          .filter((e) => e.status === "active")
          .map((e) => [e.exercise_id, e.target_sets, e.rep_min, e.rep_max]),
      );
    const first = await check(c);
    expect(first.status).toBe("draft_ready");
    expect(items(await check(c))).toEqual(items(first));
  });

  it("the same answers twice give the same plan, mobility included", async () => {
    const c: Case = {
      name: "zweimal gleich",
      modules: "mobility",
      days: 3,
      minutes: 60,
      place: "gym",
      training: { known_loads: { squat: { kg: 60, reps: 8 } } },
    };
    const shape = (out: Outcome) => {
      const plan = out.state!.plan!;
      return {
        strength: strengthSessions(out.state!).map((s) => ({
          name: s.session_name,
          day: s.preferred_weekday,
          items: s.exercises
            .filter((e) => e.status === "active")
            .map((e) => [
              e.exercise_id,
              e.target_sets,
              e.rep_min,
              e.rep_max,
              e.target_load_kg,
            ]),
        })),
        mobility: (plan.mobility_sessions ?? []).map((m) => ({
          kind: m.kind,
          weekdays: m.weekdays,
          ids: m.template.exercise_ids,
        })),
      };
    };
    const first = await check(c);
    const second = await check(c);
    expect(first.status).toBe("draft_ready");
    expect(shape(second)).toEqual(shape(first));
  });

  it("builds a plan with mobility within a few seconds (H4)", async () => {
    const out = await check({
      name: "Bauzeit mit Mobility, 4 Tage, split",
      modules: "split",
      days: 4,
      minutes: 60,
      place: "gym",
      training: {
        // The chat's answer: a mobility preference, no card fields.
        modules: {
          strength: true,
          running: true,
          mobility: true,
          morning_routine: true,
        },
        job: "sitting",
        mobility: {
          wants: true,
          morning: { weekdays: ["mon", "wed", "fri"], minutes: 15 },
          sessions: { placement: "after_strength", per_week: 2, minutes: 15 },
          stiff_areas: ["calves_ankles"],
        },
      },
    });
    expect(out.status).toBe("draft_ready");
    expect(out.ms).toBeLessThan(5000);
    const routines = out.state!.plan!.mobility_sessions ?? [];
    expect(routines.some((r) => r.kind === "morning")).toBe(true);
    expect(routines.filter((r) => r.kind === "session")).toHaveLength(2);
  });
});

/* -------------------------------------------- days in total (Kevin 09.12.) */

const runsOf = (state: OnboardingState) =>
  (state.plan!.run_sessions ?? []).filter((r) => r.status === "active");
const findingCodes = (state: OnboardingState) =>
  (state.plan_validation?.findings ?? []).map((f) => f.code);
/** Heavy legs next to a hard or long run (spacing table, rules-spacing). */
const LEGS_NEXT_TO_HARD_RUN = [
  "hard_run_same_day_heavy_legs",
  "hard_run_after_heavy_legs",
  "hard_run_before_heavy_legs",
  "long_run_next_to_heavy_legs",
  "long_run_before_heavy_legs",
];

describe("days in total: strength and running share the days (Kevin 09.12.2026)", () => {
  const both = (
    name: string,
    training: Record<string, unknown>,
    days = 4,
  ): Case => ({
    name,
    modules: "both",
    days,
    minutes: 60,
    place: "gym",
    training,
  });
  const runAnswers = (weekdays?: string[], runs?: number) => ({
    aims: ["fitness"],
    background: { recent: "gt10", years: "1to3" },
    ...(weekdays ? { weekdays } : {}),
    ...(runs ? { runs_per_week: runs } : {}),
  });

  it("4 days, strength Mon+Thu, runs Tue+Fri: exactly 4 training days", async () => {
    const out = await check(
      both("4 gesamt, Kraft Mo+Do, Laufen Di+Fr", {
        training_days: ["mon", "thu"],
        run: runAnswers(["tue", "fri"]),
      }),
    );
    expect(out.status).toBe("draft_ready");
    const state = out.state!;
    expect(trainingDaysOf(state)).toBe(4);
    expect(strengthSessions(state)).toHaveLength(2);
    expect(
      strengthSessions(state)
        .map((s) => s.preferred_weekday)
        .sort(),
    ).toEqual([1, 4]);
    expect(
      runsOf(state)
        .map((r) => r.preferred_weekday)
        .sort(),
    ).toEqual([2, 5]);
    const summary = state.plan_insights!.summary!;
    expect(summary.strength_days).toBe(2);
    expect(summary.run_days).toBe(2);
    expect(summary.rest_weekdays).toEqual([3, 6, 7]);
    // No heavy leg day right before or after a hard or long run.
    for (const code of LEGS_NEXT_TO_HARD_RUN)
      expect(findingCodes(state)).not.toContain(code);
  });

  it("4 days with changing weekdays, 2 strength days and 2 runs: 4 days", async () => {
    const out = await check(
      both("4 gesamt, wechselnd, 2 Kraft + 2 Läufe", {
        days_change_weekly: true,
        strength_days_per_week: 2,
        run: runAnswers(undefined, 2),
      }),
    );
    expect(out.status).toBe("draft_ready");
    const state = out.state!;
    expect(trainingDaysOf(state)).toBe(4);
    expect(strengthSessions(state)).toHaveLength(2);
    expect(runsOf(state)).toHaveLength(2);
    for (const code of LEGS_NEXT_TO_HARD_RUN)
      expect(findingCodes(state)).not.toContain(code);
  });

  it("4 days, strength Mon Tue Thu Fri, runs Tue+Fri: the runs follow strength", async () => {
    const out = await check(
      both("4 gesamt, Kraft Mo/Di/Do/Fr, Laufen Di+Fr", {
        training_days: ["mon", "tue", "thu", "fri"],
        run: runAnswers(["tue", "fri"]),
      }),
    );
    expect(out.status).toBe("draft_ready");
    const state = out.state!;
    expect(trainingDaysOf(state)).toBe(4);
    expect(strengthSessions(state)).toHaveLength(4);
    const runs = runsOf(state);
    expect(runs.map((r) => r.preferred_weekday).sort()).toEqual([2, 5]);
    for (const r of runs) expect(r.placement).toBe("after_strength");
  });

  it("4 days, 4 strength days and 2 running days of their own: refused in words", async () => {
    const out = await check(
      both("4 gesamt, 4 Krafttage + 2 eigene Lauftage", {
        training_days: ["mon", "tue", "thu", "fri"],
        run: runAnswers(["wed", "sat"]),
      }),
    );
    expect(out.status).toBe("blocked");
    expect(out.message).toContain("6 Trainingstage");
    expect(out.message).toContain("4 Tage pro Woche");
  });

  it("only the total named: Arnold asks, it never shares the days", async () => {
    const out = await check(
      both("4 gesamt, nichts weiter", { run: runAnswers() }),
    );
    expect(out.status).toBe("blocked");
    expect(out.state!.progress.missing_fields).toEqual([
      "training.run_placement",
    ]);
    expect(out.state!.plan).toBeNull();
  });

  it("a stored setup of the old meaning stays as it was (4 strength + runs)", async () => {
    // Kevin's live answers (anonymised): days counted strength, extra runs.
    const c: Case = {
      name: "Altbestand: 4 Krafttage, extra, wechselnd, Laufen Di+Fr",
      modules: "both",
      days: 4,
      minutes: 60,
      place: "gym",
      training: {
        days_change_weekly: true,
        run_placement: "extra",
        run: runAnswers(["tue", "fri"]),
      },
    };
    const out = await run(c);
    results.push({ c, out });
    expect(out.status).toBe("draft_ready");
    expect(strengthSessions(out.state!)).toHaveLength(4);
    expect(runsOf(out.state!)).toHaveLength(2);
  });
});
