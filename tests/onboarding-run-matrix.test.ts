/**
 * Running in the direct plan build of the setup (tester round 2, finding 4,
 * 09.12.2026): only running on 2 to 5 days with the goals fit, faster,
 * longer, 5 km, 10 km and half marathon and different running experience,
 * and strength with running on the same day (combine) and on own days
 * (split).
 *
 * Every case ends in a valid draft or a plain German refusal. Beginners and
 * runners without regular runs (10 or fewer in three months) get no run in
 * the hard class (tempo, threshold, intervals, hills: zone 4 and 5); a
 * beginner's moderate run is announced as easy for the first four weeks.
 * The long run never exceeds the user's upper limit, and when it starts
 * below it the card says why.
 */
import { describe, expect, it } from "vitest";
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
import { intensityClassOf } from "../src/analytics/planner/run-classes";
import type { RunType } from "../src/shared/run-contract";

const rid = () => randomUUID();

type Modules = "run" | "split" | "combine";
type Aim = "fitness" | "faster" | "longer";
type RaceGoal = "5k" | "10k" | "half_marathon";

interface Background {
  recent: "gt10" | "lt10" | "none";
  years: "lt1" | "1to3" | "gt3";
  pause?: "none" | "lt3m" | "3to12m" | "gt12m";
}

interface Case {
  name: string;
  modules: Modules;
  days: number;
  minutes: number;
  background: Background;
  aims: Aim[];
  goal?: RaceGoal;
  race?: boolean;
  long_max?: number;
}

/** One fresh server and setup per case. */
async function open() {
  const runtime = createFixtureOnboarding({
    dataset: newTrackerDataset(`trk_${rid().slice(0, 8)}`),
    planner: "v2",
  });
  const http: Server = createHttpApp({
    workoutRuntime: runtime,
    planner: "v2",
    allowedHosts: ["127.0.0.1", "localhost"],
  }).listen(0, "127.0.0.1");
  await new Promise<void>((resolve) => http.once("listening", resolve));
  const client = new Client({ name: "run-matrix", version: "1" });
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

/** A race twelve weeks ahead, as a calendar date. */
const raceDate = () =>
  new Date(Date.now() + 84 * 86_400_000).toISOString().slice(0, 10);

function profileOf(c: Case) {
  return {
    path: "arnold_plan",
    person: {
      health_notice: {
        acknowledge: true,
        text_version: HEALTH_NOTICE_TEXT_VERSION,
        adult_confirmed: true,
      },
      age_years: 30,
      height_cm: 175,
      body_weight_kg: 72,
      sex: "female",
    },
    training: {
      modules: {
        strength: c.modules !== "run",
        running: true,
        mobility: false,
        morning_routine: false,
      },
      primary_goal: c.modules === "run" ? "endurance_running" : "muscle_gain",
      days_per_week: c.days,
      session_minutes: c.minutes,
      places: ["gym"],
      strength_background: { recent: "regular", years: "1to3" },
      ...(c.modules === "run" ? {} : { run_placement: c.modules }),
      run: {
        aims: c.aims,
        background: c.background,
        ...(c.goal ? { goal: c.goal } : {}),
        ...(c.goal && c.race ? { race_date: raceDate() } : {}),
        ...(c.long_max ? { long_run_minutes_max: c.long_max } : {}),
      },
    },
  };
}

interface Outcome {
  status: string;
  message: string;
  isError: boolean;
  saveError: string | null;
  state: OnboardingState | null;
}

async function build(c: Case): Promise<Outcome> {
  const { call, close } = await open();
  try {
    await call("start_arnold_onboarding", { request_id: rid() });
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
        saveError: savedText,
        state: null,
      };
    const built = await call("build_onboarding_plan", { request_id: rid() });
    const outcome = built.structuredContent
      ? OnboardingPlanCardResultSchema.parse(built.structuredContent)
      : { status: "none", message: "" };
    const meta = (built._meta?.arnold as { onboarding_view?: unknown })
      ?.onboarding_view;
    const view = meta ? OnboardingPlanCardViewSchema.parse(meta) : null;
    return {
      status: outcome.status,
      message: outcome.message,
      isError: built.isError === true,
      saveError: null,
      state: view?.state ?? null,
    };
  } finally {
    await close();
  }
}

const cautious = (b: Background) => b.years === "lt1" || b.recent !== "gt10";

/** The checks of finding 4; returns the outcome for case-specific ones. */
async function check(c: Case) {
  const out = await build(c);
  const label = `${c.name}: ${out.status} ${out.message}`;
  expect(out.saveError, label).toBeNull();
  expect(["draft_ready", "blocked"], label).toContain(out.status);
  if (out.status === "blocked") {
    expect(out.message.length, label).toBeGreaterThan(10);
    expect(out.message, label).not.toMatch(/[a-z]+_[a-z]+/);
    return out;
  }
  expect(out.isError, label).toBe(false);
  const state = out.state!;
  expect(state.plan?.status, label).toBe("draft");
  expect(state.plan_validation?.valid, label).toBe(true);
  const runs = (state.plan!.run_sessions ?? []).filter(
    (r) => r.status === "active" && r.is_race !== true,
  );
  expect(runs.length, label).toBeGreaterThan(0);
  const limits = state.plan_insights?.limits_de ?? [];

  // No zone 4/5 run for a beginner or an irregular runner.
  if (cautious(c.background))
    for (const r of runs)
      expect(
        intensityClassOf(r.run_type as RunType),
        `${label} ${r.run_type}`,
      ).not.toBe("hard");

  // A beginner's moderate run is announced as easy for the first weeks.
  const moderate = runs.some(
    (r) => intensityClassOf(r.run_type as RunType) !== "easy",
  );
  if (c.background.years === "lt1" && moderate)
    expect(
      limits.some((l) => l.includes("ersten vier Wochen")),
      label,
    ).toBe(true);

  // The long run within the user's upper limit, explained when shorter.
  const long = runs.find((r) => r.run_type === "long");
  if (c.long_max !== undefined && long) {
    const [from, to] = long.template.minutes!;
    expect(to, label).toBeLessThanOrEqual(c.long_max);
    if (from < c.long_max)
      expect(
        limits.some(
          (l) =>
            l.includes(`startet mit ${from} statt ${c.long_max} Minuten`) &&
            l.includes("Obergrenze"),
        ),
        label,
      ).toBe(true);
  }
  return out;
}

/* ------------------------------------------------------------- the sample */

const BACKGROUNDS: Background[] = [
  { recent: "lt10", years: "lt1", pause: "none" },
  { recent: "none", years: "lt1", pause: "gt12m" },
  { recent: "gt10", years: "lt1" },
  { recent: "lt10", years: "1to3", pause: "none" },
  { recent: "lt10", years: "gt3", pause: "lt3m" },
  { recent: "gt10", years: "1to3" },
  { recent: "gt10", years: "gt3" },
];
const AIMS: Aim[][] = [
  ["fitness"],
  ["faster"],
  ["longer"],
  ["faster", "longer"],
];
const bg = (b: Background) =>
  `${b.recent}/${b.years}${b.pause ? `/${b.pause}` : ""}`;

// Only running: days × experience, the aims rotating, every third with a limit.
const RUN_ONLY: Case[] = [2, 3, 4, 5].flatMap((days, d) =>
  BACKGROUNDS.map((background, b) => {
    const aims = AIMS[(d + b) % AIMS.length]!;
    const long_max =
      (d + b) % 3 === 0 ? 180 : (d + b) % 3 === 1 ? 60 : undefined;
    return {
      name: `nur Laufen ${days} Tage, ${bg(background)}, ${aims.join("+")}${long_max ? `, lang ≤ ${long_max}` : ""}`,
      modules: "run" as const,
      days,
      minutes: 60,
      background,
      aims,
      ...(long_max ? { long_max } : {}),
    };
  }),
);

// Race goals, with and without a date, for a beginner, an irregular and a regular runner.
const RACES: Case[] = (["5k", "10k", "half_marathon"] as const).flatMap(
  (goal, g) =>
    [BACKGROUNDS[0]!, BACKGROUNDS[3]!, BACKGROUNDS[6]!].flatMap(
      (background, b) =>
        [false, true].map((race) => ({
          name: `nur Laufen 4 Tage, Ziel ${goal}${race ? " mit Termin" : ""}, ${bg(background)}`,
          modules: "run" as const,
          days: 4,
          minutes: 60,
          background,
          aims: ["faster"] as Aim[],
          goal,
          race,
          ...((g + b) % 2 === 0 ? { long_max: 180 } : {}),
        })),
    ),
);

// Strength and running: same day (combine) and own days (split).
const MIXED: Case[] = (["combine", "split"] as const).flatMap((modules) =>
  [3, 4, 5].flatMap((days, d) =>
    [BACKGROUNDS[0]!, BACKGROUNDS[3]!, BACKGROUNDS[5]!].map(
      (background, b) => ({
        name: `Kraft+Laufen ${modules} ${days} Tage, ${bg(background)}`,
        modules,
        days,
        minutes: modules === "combine" ? 90 : 60,
        background,
        aims: AIMS[(d + b) % AIMS.length]!,
        ...((d + b) % 2 === 0 ? { long_max: 120 } : {}),
      }),
    ),
  ),
);

describe("running in the direct plan build (tester round 2, finding 4)", () => {
  it.each(RUN_ONLY)("$name", async (c) => {
    await check(c);
  });

  it.each(RACES)("$name", async (c) => {
    await check(c);
  });

  it.each(MIXED)("$name", async (c) => {
    await check(c);
  });

  it("the tester's case: 180 minutes is the upper limit, the plan says where the long run starts", async () => {
    const out = await check({
      name: "Tester: wenig Erfahrung, schneller und länger, lang ≤ 180",
      modules: "run",
      days: 4,
      minutes: 60,
      background: { recent: "lt10", years: "1to3", pause: "none" },
      aims: ["faster", "longer"],
      long_max: 180,
    });
    expect(out.status).toBe("draft_ready");
    const runs = out.state!.plan!.run_sessions!.filter(
      (r) => r.status === "active",
    );
    expect(runs.map((r) => r.run_type)).not.toContain("tempo");
    const long = runs.find((r) => r.run_type === "long")!;
    expect(long.template.minutes![0]).toBeLessThan(180);
    expect(
      out.state!.plan_insights?.limits_de?.some((l) =>
        l.includes("180 Minuten bleiben deine Obergrenze"),
      ),
    ).toBe(true);
  });

  it("a regular, experienced runner who wants to get faster keeps the tempo run", async () => {
    const out = await check({
      name: "erfahren, schneller",
      modules: "run",
      days: 4,
      minutes: 60,
      background: { recent: "gt10", years: "gt3" },
      aims: ["faster"],
    });
    expect(out.status).toBe("draft_ready");
    expect(out.state!.plan!.run_sessions!.map((r) => r.run_type)).toContain(
      "tempo",
    );
  });
});
