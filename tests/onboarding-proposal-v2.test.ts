/**
 * W4-03 (ARN-WP, Handbuch 4.6 "Schreiben", "Profil und Gerüst", 4.8): the
 * proposal of the setup in planner v2. The server builds the plan from the
 * week scaffold and the picks, checks it in a dry run before anything is
 * stored, refuses an open finding with every finding and its fix and leaves
 * no draft behind, takes exceptions with the user's wording, finds a profile
 * changed since the brief (`inputs_hash`), and fills the plan card from the
 * check. Route v1 stays as it was. Synthetic profiles only.
 */
import { randomUUID } from "node:crypto";
import type { Server } from "node:http";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  Client,
  StreamableHTTPClientTransport,
} from "@modelcontextprotocol/client";
import { catalogRow } from "../src/server/account/catalog";
import { createHttpApp } from "../src/server/http";
import { createFixtureOnboarding } from "../src/server/onboarding/fixture";
import { planFixtureDataset } from "../src/server/plan/fixture";
import type { PlannerRoute } from "../src/server/planner-config";
import { STARTER_EXERCISES } from "../src/shared/exercise-starter-catalog";
import { HEALTH_NOTICE_TEXT_VERSION } from "../src/shared/health-notice";
import type {
  OnboardingBrief,
  OnboardingProfilePatch,
} from "../src/shared/onboarding-contract";
import {
  CODE_HINT,
  failureText,
  recoveryFor,
} from "../src/shared/write-recovery";

// Spies on the quality check and the proposal hints of route v1: route v2
// must not reach them (W4-03). The real functions keep running.
const spies = vi.hoisted(() => ({ quality: 0, fit: 0 }));
vi.mock("../src/analytics/plan-quality.js", async (importOriginal) => {
  const real =
    await importOriginal<typeof import("../src/analytics/plan-quality")>();
  return {
    ...real,
    checkPlanQuality: (...args: Parameters<typeof real.checkPlanQuality>) => {
      spies.quality += 1;
      return real.checkPlanQuality(...args);
    },
  };
});
vi.mock("../src/server/onboarding/profile.js", async (importOriginal) => {
  const real =
    await importOriginal<typeof import("../src/server/onboarding/profile")>();
  return {
    ...real,
    proposalFitIssues: (...args: Parameters<typeof real.proposalFitIssues>) => {
      spies.fit += 1;
      return real.proposalFitIssues(...args);
    },
  };
});

const rid = () => randomUUID();
const STAMP = "2026-12-03T10:00:00Z";
const NOTICE = {
  acknowledge: true,
  text_version: HEALTH_NOTICE_TEXT_VERSION,
  adult_confirmed: true,
} as const;
const RUN = {
  goal: "10k",
  runs_per_week: 2,
  base_minutes_per_week: 90,
  longest_run_4w_min: 45,
  preferred_environment: "outdoor",
  background: { recent: "gt10", years: "1to3" },
} as const;
const withRunning = (
  training: Record<string, unknown>,
  placement: "split" | "combine" | "extra",
) => ({
  ...training,
  secondary_goals: ["endurance_running"],
  modules: { running: true, mobility: false, morning_routine: false },
  run: { ...RUN },
  run_placement: placement,
});

type Training = OnboardingProfilePatch["training"];

/**
 * A representative choice of the B cases (E5 1.3) as setup answers: the
 * whole set B01–B24 runs on the planner and the check in
 * analytics-week-planner and plan-rules-checked; through the setup service
 * each case costs a full setup, so the cases cover beginner, the B03 calendar
 * days with runs, cardio with fat loss (B12, B22), strength with combined
 * runs (B19) and focus groups (B18).
 */
const B_CASES: Array<[string, Training]> = [
  [
    "B01",
    {
      primary_goal: "muscle_gain",
      experience: "beginner",
      days_per_week: 3,
      session_minutes: 45,
      environment: "gym",
    },
  ],
  [
    "B03",
    withRunning(
      {
        primary_goal: "general_fitness",
        experience: "intermediate",
        days_per_week: 4,
        session_minutes: 60,
        environment: "gym",
      },
      "split",
    ),
  ],
  [
    "B12",
    {
      primary_goal: "fat_loss",
      experience: "beginner",
      days_per_week: 2,
      session_minutes: 30,
      environment: "home",
      equipment: ["dumbbells"],
    },
  ],
  [
    "B18",
    {
      primary_goal: "muscle_gain",
      experience: "intermediate",
      days_per_week: 4,
      session_minutes: 60,
      environment: "gym",
      focus_muscle_groups: ["chest", "back"],
    },
  ],
  [
    "B19",
    withRunning(
      {
        primary_goal: "strength",
        experience: "intermediate",
        days_per_week: 4,
        session_minutes: 90,
        environment: "gym",
      },
      "combine",
    ),
  ],
  [
    "B22",
    withRunning(
      {
        primary_goal: "fat_loss",
        experience: "intermediate",
        days_per_week: 4,
        session_minutes: 45,
        environment: "gym",
      },
      "split",
    ),
  ],
] as Array<[string, Training]>;

const GYM: Training = {
  primary_goal: "muscle_gain",
  experience: "intermediate",
  days_per_week: 4,
  session_minutes: 60,
  environment: "gym",
} as Training;

const dataset = () => ({
  ...planFixtureDataset("empty"),
  exercises: STARTER_EXERCISES.map((e) =>
    catalogRow(e, "2026-01-01T00:00:00Z"),
  ),
});

async function setup(
  planner: PlannerRoute,
  training: Training,
  person: Record<string, unknown> = {},
) {
  const runtime = createFixtureOnboarding({
    planner,
    dataset: dataset(),
    clock: () => new Date(STAMP),
  });
  const service = runtime.onboarding;
  await service.startOnboarding({ request_id: rid() });
  const saved = await service.updateProfile({
    request_id: rid(),
    profile: {
      path: "arnold_plan",
      person: {
        ...(planner === "v2" ? { health_notice: NOTICE } : {}),
        ...person,
      },
      training,
    },
  });
  expect(saved.ok, saved.error?.message).toBe(true);
  return { runtime, service };
}

type Pick = { slot_id: string; exercise_id: string; target_sets?: number };

/** One pick per place with candidates: the first, as the planner counted. */
const firstPicks = (brief: OnboardingBrief): Pick[] =>
  brief.week_plan!.sessions.flatMap((s) =>
    s.slots
      .filter((slot) => slot.candidates.length > 0)
      .map((slot) => ({
        slot_id: slot.slot_id,
        exercise_id: slot.candidates[0]!.exercise_id,
      })),
  );

const submit = (
  service: Awaited<ReturnType<typeof setup>>["service"],
  picks: Pick[],
  extra: Record<string, unknown> = {},
) =>
  service.submitPlanProposal({
    request_id: rid(),
    name: "Arnold-Plan",
    origin: "ai_proposal",
    sessions: [],
    picks,
    ...extra,
  });

const rows = async (runtime: Awaited<ReturnType<typeof setup>>["runtime"]) => {
  const data = await runtime.store.read();
  return {
    plans: data.plans.length,
    items: data.planItems.length,
    runs: data.planRunSessions?.length ?? 0,
  };
};

beforeEach(() => {
  spies.quality = 0;
  spies.fit = 0;
});

/* ------------------------------------------------ B cases through the service */

describe.each(B_CASES)("%s: proposal from picks (v2)", (id, training) => {
  it("is checked, stored as a draft, built from the scaffold", async () => {
    const { runtime, service } = await setup("v2", training);
    const brief = await service.getBrief({});
    const week = brief.week_plan!;
    const picks = firstPicks(brief);
    const done = await submit(service, picks);
    expect(done.ok, JSON.stringify(done.error)).toBe(true);
    const state = done.state!;
    expect(state.session.status).toBe("REVIEWING_PLAN");
    expect(state.plan_validation?.valid).toBe(true);
    const plan = state.plan!;

    // Weekdays come from the scaffold, not from withSessionDefaults.
    const scaffoldDays = new Map(
      week.sessions.map((s) => [s.name_de, s.weekday]),
    );
    for (const session of plan.sessions)
      if (scaffoldDays.has(session.session_name))
        expect(session.preferred_weekday).toBe(
          scaffoldDays.get(session.session_name),
        );
    expect(plan.sessions.length).toBe(week.sessions.length);

    // Every position from the picks carries its slot_id.
    const data = await runtime.store.read();
    const items = data.planItems.filter(
      (i) => i.plan_version_id === plan.plan_version_id,
    );
    expect(items.length).toBe(picks.length);
    const picked = new Map(picks.map((p) => [p.slot_id, p.exercise_id]));
    for (const item of items) {
      expect(item.slot_id).toBeDefined();
      expect(picked.get(item.slot_id!)).toBe(item.exercise_id);
    }

    // Runs and cardio come from the scaffold (OR-84).
    expect((plan.run_sessions ?? []).length).toBe(week.runs.length);
    expect((plan.cardio_sessions ?? []).length).toBe(week.cardio.length);
    // B12 and B22 have no free day for an own cardio session (E5, "no free
    // day → gap", analytics-planner-runs); their cardio is the scaffold's
    // finisher, carried into the sessions, not withSessionDefaults'.
    if (id === "B12" || id === "B22") {
      const finisher = brief.availability!.cardio_finisher_min;
      expect(finisher).not.toBeNull();
      expect(plan.sessions.map((s) => s.cardio_finisher_min)).toContain(
        finisher,
      );
    }

    // B03: "X Tage" stays X calendar days through the whole path.
    if (id === "B03") {
      const days = new Set(
        [
          ...plan.sessions.map((s) => s.preferred_weekday),
          ...(plan.run_sessions ?? []).map((r) => r.preferred_weekday),
          ...(plan.cardio_sessions ?? []).map((c) => c.preferred_weekday),
        ].filter((d) => d !== undefined && d !== null),
      );
      expect(days.size).toBe(4);
    }

    // No quality check, no proposal hints of route v1 (spies).
    expect(spies.quality).toBe(0);
    expect(spies.fit).toBe(0);
    expect(await rows(runtime)).toMatchObject({ plans: 1 });
  });
});

describe("route v1 stays as it was", () => {
  it("refuses picks and overrides with the validation error", async () => {
    const { runtime, service } = await setup("v1", GYM);
    const before = await rows(runtime);
    const refused = await submit(service, [
      { slot_id: "s1", exercise_id: "bench-press" },
    ]);
    expect(refused.ok).toBe(false);
    expect(refused.error?.code).toBe("VALIDATION_ERROR");
    expect(await rows(runtime)).toEqual(before);
  });

  it("takes sessions and runs the quality check and the hints", async () => {
    const { service } = await setup("v1", GYM);
    const brief = await service.getBrief({});
    const ids = brief.exercise_catalog
      .filter((e) => e.kind === undefined)
      .map((e) => e.exercise_id);
    const sessions = [0, 1, 2, 3].map((n) => ({
      session_name: ["Brustfokus", "Rückenfokus", "Beinfokus", "Schulterfokus"][
        n
      ]!,
      exercises: ids.slice(n * 5, n * 5 + 5).map((exercise_id) => ({
        exercise_id,
        target_sets: 3,
        rep_min: 8,
        rep_max: 12,
      })),
    }));
    const done = await service.submitPlanProposal({
      request_id: rid(),
      name: "Plan",
      origin: "ai_proposal",
      sessions,
    });
    expect(done.ok, JSON.stringify(done.error)).toBe(true);
    expect(spies.quality).toBeGreaterThan(0);
    expect(spies.fit).toBeGreaterThan(0);
  });
});

/* ------------------------------------------------------ refused proposals */

describe("a refused proposal leaves nothing behind", () => {
  it("a heavy squat with a protected knee: every finding, no draft", async () => {
    // Hint rules no longer block a proposal; a protected area does (the one
    // overridable rule) until the user words an exception.
    const { runtime, service } = await setup("v2", GYM, {
      protect_areas: ["knee"],
    });
    const brief = await service.getBrief({});
    const slot = brief
      .week_plan!.sessions.flatMap((s) => s.slots)
      .find((s) => s.pattern === "squat" && s.required)!;
    const wrong = firstPicks(brief).map((p) =>
      p.slot_id === slot.slot_id ? { ...p, exercise_id: "squat" } : p,
    );
    const before = await rows(runtime);
    const status = (await service.getOnboardingState({})).session.status;
    const refused = await submit(service, wrong);
    expect(refused.ok).toBe(false);
    expect(refused.error?.code).toBe("PLAN_PROPOSAL_INVALID");
    expect(refused.error!.details.join("\n")).toContain(
      "protect_area_high_load",
    );
    // Every line carries its fix, not only the first one.
    for (const line of refused.error!.details)
      expect(line).toContain("Lösung:");
    expect(await rows(runtime)).toEqual(before);
    expect((await service.getOnboardingState({})).session.status).toBe(status);
  });

  it("a pick outside the candidates with the place's pattern is taken", async () => {
    const { service } = await setup("v2", GYM);
    const brief = await service.getBrief({});
    const slots = brief.week_plan!.sessions.flatMap((s) => s.slots);
    // Another place with the same pattern offers an exercise this one does not.
    let choice: { slot_id: string; exercise_id: string } | null = null;
    for (const a of slots)
      for (const b of slots)
        if (a !== b && a.pattern === b.pattern && choice === null) {
          const outside = b.candidates.find(
            (c) => !a.candidates.some((x) => x.exercise_id === c.exercise_id),
          );
          if (outside)
            choice = { slot_id: a.slot_id, exercise_id: outside.exercise_id };
        }
    expect(choice).not.toBeNull();
    const picks = firstPicks(brief).map((p) =>
      p.slot_id === choice!.slot_id ? choice! : p,
    );
    const done = await submit(service, picks);
    expect(done.ok, JSON.stringify(done.error)).toBe(true);
    expect(
      done.state!.plan!.sessions.flatMap((s) =>
        s.exercises.map((e) => e.exercise_id),
      ),
    ).toContain(choice!.exercise_id);
  });

  it("an unknown place is refused before anything is stored", async () => {
    const { runtime, service } = await setup("v2", GYM);
    const brief = await service.getBrief({});
    const before = await rows(runtime);
    const refused = await submit(service, [
      ...firstPicks(brief),
      { slot_id: "erfunden", exercise_id: "bench-press" },
    ]);
    expect(refused.error?.code).toBe("PLAN_PROPOSAL_INVALID");
    expect(refused.error?.details).toContain("unknown_slot_id: erfunden");
    expect(await rows(runtime)).toEqual(before);
  });

  it("sessions instead of picks are refused in route v2", async () => {
    const { service } = await setup("v2", GYM);
    await service.getBrief({});
    const refused = await service.submitPlanProposal({
      request_id: rid(),
      name: "Plan",
      origin: "ai_proposal",
      sessions: [
        {
          session_name: "A",
          exercises: [{ exercise_id: "bench-press", target_sets: 3 }],
        },
      ],
    });
    expect(refused.error?.code).toBe("PLAN_PROPOSAL_INVALID");
    expect(refused.error?.message).toContain("build_onboarding_plan");
  });
});

/* ---------------------------------------------- brief and proposal in step */

describe("answers changed between brief and proposal (inputs_hash)", () => {
  it("asks for the brief again, then takes the proposal", async () => {
    const { runtime, service } = await setup("v2", GYM);
    const first = await service.getBrief({});
    const changed = await service.updateProfile({
      request_id: rid(),
      profile: { training: { session_minutes: 45 } },
    });
    expect(changed.ok, changed.error?.message).toBe(true);
    const before = await rows(runtime);
    const refused = await submit(service, firstPicks(first));
    expect(refused.error?.code).toBe("PLAN_PROPOSAL_INVALID");
    expect(refused.error?.message).toContain("build_onboarding_plan");
    expect(refused.error?.message).toContain("inputs_hash");
    expect(await rows(runtime)).toEqual(before);

    const again = await service.getBrief({});
    expect(again.week_plan!.inputs_hash).not.toBe(first.week_plan!.inputs_hash);
    const done = await submit(service, firstPicks(again));
    expect(done.ok, JSON.stringify(done.error)).toBe(true);
  });

  it("a proposal without any brief is refused the same way", async () => {
    const { service } = await setup("v2", GYM);
    const refused = await submit(service, []);
    expect(refused.error?.code).toBe("PLAN_PROPOSAL_INVALID");
    expect(refused.error?.message).toContain("build_onboarding_plan");
  });
});

/* ------------------------------------------- exceptions, confirm and finish */

describe("an exception in the setup", () => {
  const WORDING = "Ich will trotz Knie bewusst Kniebeugen machen.";

  /** A heavy squat on a place while the knee is to be spared. */
  async function squatWithKnee() {
    const context = await setup("v2", GYM, { protect_areas: ["knee"] });
    const brief = await context.service.getBrief({});
    const session = brief.week_plan!.sessions.find((s) =>
      s.slots.some((slot) => slot.pattern === "squat" && slot.required),
    )!;
    const slot = session.slots.find(
      (s) => s.pattern === "squat" && s.required,
    )!;
    const picks = firstPicks(brief).map((p) =>
      p.slot_id === slot.slot_id ? { ...p, exercise_id: "squat" } : p,
    );
    return { ...context, picks, session };
  }

  const overrideOf = (sessionKey: string) => ({
    overrides: [
      {
        code: "protect_area_high_load",
        scope: { session_id: sessionKey },
        user_wording: WORDING,
      },
    ],
  });

  it("blocks without the exception, holds with the user's wording, takes effect with finish", async () => {
    const { runtime, service, picks, session } = await squatWithKnee();
    const before = await rows(runtime);
    const refused = await submit(service, picks);
    expect(refused.error?.code).toBe("PLAN_PROPOSAL_INVALID");
    const line = refused.error!.details.find((d) =>
      d.startsWith("protect_area_high_load"),
    );
    expect(line, refused.error!.details.join("\n")).toBeDefined();
    expect(line).toContain("Ausnahme ist möglich");
    expect(await rows(runtime)).toEqual(before);

    // The session is named by its key in the week of the brief.
    const done = await submit(service, picks, overrideOf(session.session_key));
    expect(done.ok, JSON.stringify(done.error)).toBe(true);
    const state = done.state!;
    expect(state.plan_validation?.valid).toBe(true);
    const finding = state.plan_validation!.findings!.find(
      (f) => f.code === "protect_area_high_load",
    )!;
    expect(finding.status).toBe("overridden_pending");
    expect(state.plan!.overrides?.[0]?.user_wording).toBe(WORDING);

    // Confirm holds; the exception takes effect with the activation.
    const confirmed = await service.confirmPlan({
      request_id: rid(),
      confirmation: {
        plan_version_id: state.plan!.plan_version_id,
        row_revision: state.plan!.row_revision,
        confirmed: true,
      },
      finish_later: true,
    });
    expect(confirmed.ok, JSON.stringify(confirmed.error)).toBe(true);
    expect(confirmed.state!.session.status).toBe("READY_TO_FINISH");
    const pending = await runtime.plans.getPlan({
      plan_version_id: state.plan!.plan_version_id,
    });
    expect(pending.plan.status).toBe("draft");

    const finished = await service.finishSetup({ request_id: rid() });
    expect(finished.ok, JSON.stringify(finished.error)).toBe(true);
    const active = await runtime.plans.getPlan({
      plan_version_id: state.plan!.plan_version_id,
    });
    expect(active.plan.status).toBe("active");
    expect(
      (
        await runtime.plans.validate({
          plan_version_id: state.plan!.plan_version_id,
        })
      ).findings!.find((f) => f.code === "protect_area_high_load")?.status,
    ).toBe("overridden");
  });
});

describe("confirm and an exception taken back", () => {
  it("confirm refuses an open finding with every finding and its fix", async () => {
    const context = await setup("v2", GYM, { protect_areas: ["knee"] });
    const { runtime, service } = context;
    const brief = await service.getBrief({});
    const session = brief.week_plan!.sessions.find((s) =>
      s.slots.some((slot) => slot.pattern === "squat" && slot.required),
    )!;
    const slot = session.slots.find(
      (s) => s.pattern === "squat" && s.required,
    )!;
    const picks = firstPicks(brief).map((p) =>
      p.slot_id === slot.slot_id ? { ...p, exercise_id: "squat" } : p,
    );
    const done = await submit(service, picks, {
      overrides: [
        {
          code: "protect_area_high_load",
          scope: { session_id: session.session_key },
          user_wording: "Ich will trotz Knie bewusst Kniebeugen machen.",
        },
      ],
    });
    expect(done.ok, JSON.stringify(done.error)).toBe(true);
    const plan = done.state!.plan!;
    const stored = plan.overrides![0]!;
    // The user takes the exception back in the editor: the finding is open.
    const edited = await runtime.plans.execute("update_plan_draft", {
      request_id: rid(),
      plan_version_id: plan.plan_version_id,
      expected_row_revision: plan.row_revision,
      edits: [
        {
          type: "remove_plan_override",
          code: "protect_area_high_load",
          scope: stored.scope,
        },
      ],
    });
    expect(edited.ok, JSON.stringify(edited.error)).toBe(true);
    const revision = edited.result!.plan!.version.row_revision;
    const refused = await service.confirmPlan({
      request_id: rid(),
      confirmation: {
        plan_version_id: plan.plan_version_id,
        row_revision: revision,
        confirmed: true,
      },
    });
    expect(refused.error?.code).toBe("PLAN_PROPOSAL_INVALID");
    expect(refused.error!.details.join("\n")).toContain(
      "protect_area_high_load",
    );
    expect(refused.error!.details[0]).toContain("Lösung:");
  });
});

/* --------------------------------------------------- recovery for new codes */

describe("next steps of the new codes (write-recovery)", () => {
  it("planner failures go to support, override errors need a change", () => {
    expect(recoveryFor("PLANNER_FAILED", false)).toBe("contact_support");
    for (const code of Object.keys(CODE_HINT)) {
      expect(recoveryFor(code, false)).toBe("none");
      expect(failureText(code, "x", "none")).toBe(
        `${code}: x ${CODE_HINT[code]}`,
      );
    }
    // Codes of route v1 keep their text.
    expect(failureText("PLAN_PROPOSAL_INVALID", "x", "none")).toBe(
      "PLAN_PROPOSAL_INVALID: x",
    );
  });
});

/* ------------------------------------------------ description per route */

describe("proposal description per route (4.10 Nr. 10)", () => {
  let client: Client;
  let http: Server;

  async function describeSubmit(planner: PlannerRoute) {
    const runtime = createFixtureOnboarding({
      planner,
      dataset: dataset(),
      clock: () => new Date(STAMP),
    });
    http = createHttpApp({
      workoutRuntime: runtime,
      allowedHosts: ["127.0.0.1", "localhost"],
    }).listen(0, "127.0.0.1");
    await new Promise<void>((resolve, reject) => {
      http.once("listening", resolve);
      http.once("error", reject);
    });
    client = new Client({ name: "synthetic-w4-03", version: "1" });
    await client.connect(
      new StreamableHTTPClientTransport(
        new URL(
          `http://127.0.0.1:${(http.address() as { port: number }).port}/mcp`,
        ),
      ),
    );
    return (await client.listTools()).tools.find(
      (tool) => tool.name === "submit_onboarding_plan_proposal",
    )!.description!;
  }

  afterEach(async () => {
    await client.close();
    await new Promise<void>((resolve) => http.close(() => resolve()));
  });

  it("v1 names no picks, places or exceptions", async () => {
    const text = await describeSubmit("v1");
    expect(text.startsWith("Übergibt einen Trainingsplanvorschlag;")).toBe(
      true,
    );
    for (const word of ["picks", "slot_id", "overrides", "inputs_hash"])
      expect(text).not.toContain(word);
  });

  it("v2 is only for the own plan: an Arnold plan is built by build_onboarding_plan", async () => {
    const text = await describeSubmit("v2");
    for (const word of [
      "own_plan",
      "existing_routine",
      "build_onboarding_plan",
      "einzige Weg",
      "kein add_mobility_session",
      "kein add_run_session",
      "NICHT aktiviert",
    ])
      expect(text).toContain(word);
    // The old chat route is gone from the text: no places, no exceptions.
    for (const word of ["slot_id", "inputs_hash", "user_wording"])
      expect(text).not.toContain(word);
  });
});

describe("answers changed after the proposal (stress test 1)", () => {
  const confirm = (
    service: Awaited<ReturnType<typeof setup>>["service"],
    plan: { plan_version_id: string; row_revision: number },
  ) =>
    service.confirmPlan({
      request_id: rid(),
      finish_later: true,
      confirmation: {
        plan_version_id: plan.plan_version_id,
        row_revision: plan.row_revision,
        confirmed: true,
      },
    });
  const change = (
    service: Awaited<ReturnType<typeof setup>>["service"],
    days_per_week: number,
  ) =>
    service.updateProfile({
      request_id: rid(),
      profile: { training: { days_per_week } },
    });

  it("refuses the old draft until it is rebuilt", async () => {
    const { service } = await setup("v2", GYM);
    const brief = await service.getBrief({});
    const done = await submit(service, firstPicks(brief));
    const plan = done.state!.plan!;
    expect(done.state!.plan_outdated).toBeUndefined();

    const changed = await change(service, 3);
    expect(changed.state!.plan_outdated).toBe(true);
    expect(changed.state!.progress.can_confirm_plan).toBe(false);
    const refused = await confirm(service, plan);
    expect(refused.error?.code).toBe("PLAN_PROPOSAL_REQUIRED");

    // Taking the change back makes the draft current again.
    const back = await change(service, 4);
    expect(back.state!.plan_outdated).toBeUndefined();

    await change(service, 3);
    const next = await service.getBrief({});
    const rebuilt = await submit(service, firstPicks(next));
    expect(rebuilt.ok, JSON.stringify(rebuilt.error)).toBe(true);
    expect(rebuilt.state!.plan_outdated).toBeUndefined();
    const confirmed = await confirm(service, rebuilt.state!.plan!);
    expect(confirmed.ok, JSON.stringify(confirmed.error)).toBe(true);
  });

  it("keeps the draft when only the goal selection changes", async () => {
    const { service } = await setup("v2", GYM);
    const done = await submit(service, firstPicks(await service.getBrief({})));
    const saved = await service.updateProfile({
      request_id: rid(),
      profile: { training: { goal_opt_out: [] } },
    });
    expect(saved.state!.plan_outdated).toBeUndefined();
    expect((await confirm(service, done.state!.plan!)).ok).toBe(true);
  });
});

describe("lifts the user gave a weight for (stress test round 2)", () => {
  it("lead their place in every brief", async () => {
    const { service } = await setup("v2", {
      ...GYM,
      known_loads: {
        "bench-press": { kg: 60, reps: 8 },
        squat: { kg: 80, reps: 8 },
      },
    } as Training);
    const week = (await service.getBrief({})).week_plan!;
    const leading = week.sessions.flatMap((s) =>
      s.slots.map((slot) => slot.candidates[0]?.exercise_id),
    );
    expect(leading).toContain("bench-press");
    expect(leading).toContain("squat");
  });

  it("are placed even when the model picks something else", async () => {
    const known_loads = { "bench-press": { kg: 60, reps: 8 } };
    const run = async (extra: Record<string, unknown>) => {
      const { runtime, service } = await setup("v2", {
        ...GYM,
        known_loads,
        ...extra,
      } as Training);
      const brief = await service.getBrief({});
      const picks = brief.week_plan!.sessions.flatMap((s) => {
        const taken = new Set<string>();
        return s.slots.flatMap((slot) => {
          const other = slot.candidates.find(
            (c) => c.exercise_id !== "bench-press" && !taken.has(c.exercise_id),
          );
          if (!other) return [];
          taken.add(other.exercise_id);
          return [{ slot_id: slot.slot_id, exercise_id: other.exercise_id }];
        });
      });
      const done = await submit(service, picks);
      expect(done.ok, JSON.stringify(done.error)).toBe(true);
      const data = await runtime.store.read();
      return data.planItems.map((i) => i.exercise_id);
    };
    expect(await run({})).toContain("bench-press");
    // A wish for another press keeps the model's picks.
    expect(
      await run({
        preferred_exercise_ids: [
          "chest-press-machine",
          "dumbbell-bench-press",
          "incline-dumbbell-press",
          "chest-dips",
        ],
        avoided_exercise_ids: ["bench-press"],
      }),
    ).not.toContain("bench-press");
  });

  it.each(["squat", "deadlift", "bench-press", "overhead-press"])(
    "%s is placed in the automatic build too (no picks)",
    async (lift) => {
      const { runtime, service } = await setup("v2", {
        ...GYM,
        known_loads: { [lift]: { kg: 60, reps: 8 } },
      } as Training);
      const done = await service.buildPlanProposal({ request_id: rid() });
      expect(done.ok, JSON.stringify(done.error)).toBe(true);
      const data = await runtime.store.read();
      expect(data.planItems.map((i) => i.exercise_id)).toContain(lift);
    },
  );
});
