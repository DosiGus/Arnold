/**
 * OBP-001: the training days as a total with a strength/run split
 * (`training.run_placement`), easy cardio after strength for fat loss, and a
 * usual weekday per strength session. Everything runs against synthetic
 * in-memory trackers.
 */
import { randomUUID } from "node:crypto";
import { describe, expect, it } from "vitest";
import { createFixtureOnboarding } from "../src/server/onboarding/fixture";
import { weekSessionSplit, type RunPlacement } from "../src/shared/run-start";
import type { OnboardingProfilePatch } from "../src/shared/onboarding-contract";
import type { PlanEdit } from "../src/shared/plan-contract";
import { NOTICE } from "./helpers/health-notice";

const rid = () => randomUUID();

const RUN = {
  goal: "10k",
  runs_per_week: 2,
  base_minutes_per_week: 60,
  longest_run_4w_min: 30,
  preferred_environment: "outdoor",
  background: { recent: "gt10", years: "1to3" },
} as const;

type Setup = {
  days?: number;
  placement?: RunPlacement;
  running?: boolean;
  goal?: "muscle_gain" | "fat_loss";
  secondary?: "fat_loss"[];
  weekdays?: ("mon" | "tue" | "wed" | "thu" | "fri" | "sat" | "sun")[];
};

const profile = (setup: Setup): OnboardingProfilePatch => ({
  path: "own_plan",
  person: { health_notice: NOTICE },
  training: {
    primary_goal: setup.goal ?? "muscle_gain",
    secondary_goals: [
      ...(setup.running ? (["endurance_running"] as const) : []),
      ...(setup.secondary ?? []),
    ],
    experience: "intermediate",
    days_per_week: setup.days ?? 4,
    session_minutes: 60,
    environment: "gym",
    ...(setup.placement ? { run_placement: setup.placement } : {}),
    ...(setup.weekdays ? { training_days: setup.weekdays } : {}),
    ...(setup.running ? { run: RUN } : {}),
  },
});

const NAMES = ["Beine", "Rücken", "Brust", "Schultern", "Arme", "Rumpf", "Po"];

/** A setup with saved answers and its brief. */
async function setup(answers: Setup) {
  const runtime = createFixtureOnboarding();
  const service = runtime.onboarding;
  await service.startOnboarding({ request_id: rid() });
  const saved = await service.updateProfile({
    request_id: rid(),
    profile: profile(answers),
  });
  expect(saved.ok, saved.error?.message).toBe(true);
  await service.requestPlanProposal({ request_id: rid() });
  const brief = await service.getBrief({});
  return { runtime, service, brief };
}

/** Submits `count` strength sessions of one exercise each. */
async function propose(
  context: Awaited<ReturnType<typeof setup>>,
  count: number,
  sessionExtra: Record<string, unknown> = {},
) {
  const { service, brief } = context;
  const response = await service.submitPlanProposal({
    request_id: rid(),
    name: "Testplan",
    origin: "ai_proposal",
    sessions: Array.from({ length: count }, (_, i) => ({
      session_name: NAMES[i]!,
      exercises: [
        {
          exercise_id: brief.exercise_catalog[i]!.exercise_id,
          target_sets: 3,
          rep_min: 8,
          rep_max: 12,
        },
      ],
      ...sessionExtra,
    })),
  });
  expect(response.ok, response.error?.message).toBe(true);
  return response.state!;
}

async function edit(
  context: Awaited<ReturnType<typeof setup>>,
  edits: PlanEdit[],
) {
  const { plans } = context.runtime;
  const { plan } = await plans.getPlan({});
  const response = await plans.updatePlanDraft({
    request_id: rid(),
    plan_version_id: plan.plan_version_id,
    expected_row_revision: plan.row_revision,
    edits,
  });
  expect(response.ok, response.error?.message).toBe(true);
  return response.result!.plan!.version;
}

const addRuns = (count: number): PlanEdit[] =>
  Array.from({ length: count }, (_, i) => ({
    type: "add_run_session" as const,
    session_name: `Lauf ${i + 1}`,
    run_type: "base" as const,
  }));

async function week(context: Awaited<ReturnType<typeof setup>>) {
  const state = await context.service.getOnboardingState({});
  return state.plan_insights!.week;
}

const daysWith = (
  rows: Awaited<ReturnType<typeof week>>,
  kind: "strength" | "run",
) => rows.filter((d) => d.kinds.includes(kind)).map((d) => d.weekday);

const occupied = (rows: Awaited<ReturnType<typeof week>>) =>
  rows.filter((d) => d.kinds.length).map((d) => d.weekday);

describe("weekSessionSplit", () => {
  const split = (
    days: number,
    runs: number | null,
    placement?: RunPlacement,
    strength = true,
    running = true,
  ) => {
    const result = weekSessionSplit({
      strength,
      running,
      days_per_week: days,
      run_placement: placement,
      runs_per_week: runs,
    });
    return [
      result.strength_sessions,
      result.run_sessions,
      result.training_days,
    ];
  };

  it("counts the days according to the placement", () => {
    expect(split(4, 2, "split")).toEqual([2, 2, 4]);
    expect(split(4, 2, "combine")).toEqual([4, 2, 4]);
    expect(split(4, 2, "extra")).toEqual([4, 2, 6]);
    expect(split(4, 2)).toEqual([4, 2, 6]);
    // Unknown runs a week plan two.
    expect(split(4, null, "split")).toEqual([2, 2, 4]);
  });

  it("holds its edges: one day, seven days, many runs", () => {
    // With split each part keeps at least one session, even on a single day.
    expect(split(1, 2, "split")).toEqual([1, 1, 1]);
    expect(split(1, 3, "combine")).toEqual([1, 1, 1]);
    expect(split(7, 2, "split")).toEqual([5, 2, 7]);
    expect(split(7, 7, "split")).toEqual([4, 3, 7]);
    expect(split(7, 3, "extra")).toEqual([7, 3, 10]);
    // More runs than half the days: strength keeps its half.
    expect(split(4, 5, "split")).toEqual([2, 2, 4]);
    expect(split(3, 5, "split")).toEqual([2, 1, 3]);
    expect(split(3, 5, "combine")).toEqual([3, 3, 3]);
  });

  it("ignores the placement without both parts", () => {
    expect(split(4, 2, "split", true, false)).toEqual([4, 0, 4]);
    expect(split(4, 2, "split", false, true)).toEqual([0, 2, 2]);
  });
});

describe("the proposal and the example week", () => {
  it("split: two strength sessions and two runs take exactly four days", async () => {
    const context = await setup({ running: true, placement: "split" });
    await propose(context, 2);
    const plan = await edit(context, addRuns(2));
    const rows = await week(context);
    expect(occupied(rows)).toHaveLength(4);
    expect(daysWith(rows, "strength")).toHaveLength(2);
    expect(daysWith(rows, "run")).toHaveLength(2);
    const checked = await context.runtime.plans.validate({
      plan_version_id: plan.plan_version_id,
    });
    expect(JSON.stringify(checked)).not.toContain("DAYS_PER_WEEK_MISMATCH");
  });

  it("combine: the runs share a day with strength", async () => {
    const context = await setup({ running: true, placement: "combine" });
    await propose(context, 4);
    await edit(context, addRuns(2));
    const rows = await week(context);
    expect(occupied(rows)).toHaveLength(4);
    expect(daysWith(rows, "strength")).toHaveLength(4);
    const runDays = daysWith(rows, "run");
    expect(runDays).toHaveLength(2);
    for (const day of runDays)
      expect(daysWith(rows, "strength")).toContain(day);
  });

  it.each([["extra" as const], [undefined]])(
    "%s: runs come on days of their own",
    async (placement) => {
      const context = await setup({ running: true, placement });
      await propose(context, 4);
      await edit(context, addRuns(2));
      const rows = await week(context);
      expect(occupied(rows)).toHaveLength(6);
      for (const day of daysWith(rows, "run"))
        expect(daysWith(rows, "strength")).not.toContain(day);
    },
  );
});

describe("cardio after strength in an own plan", () => {
  it("can be chosen differently and removed for all sessions", async () => {
    const context = await setup({ goal: "fat_loss", days: 2 });
    await propose(context, 2);
    const longer = await edit(context, [
      { type: "set_cardio_finisher", cardio_finisher_min: 10 },
    ]);
    expect(longer.sessions.map((s) => s.cardio_finisher_min)).toEqual([10, 10]);
    const none = await edit(context, [
      { type: "set_cardio_finisher", cardio_finisher_min: null },
    ]);
    expect(none.sessions.map((s) => s.cardio_finisher_min)).toEqual([
      null,
      null,
    ]);
    const stored = (await context.runtime.store.read()).planItems;
    for (const row of stored)
      expect(row).not.toHaveProperty("cardio_finisher_min");
  });
});

describe("a weekday per session", () => {
  it("is stored, read back, used by the example week and removable", async () => {
    const context = await setup({ days: 2 });
    const state = await propose(context, 2);
    const [first] = state.plan!.sessions;
    expect(first!.preferred_weekday).toBeNull();

    const moved = await edit(context, [
      {
        type: "set_session_weekday",
        session_id: first!.session_id,
        preferred_weekday: 6,
      },
    ]);
    expect(moved.sessions[0]!.preferred_weekday).toBe(6);
    expect(
      (await context.runtime.plans.getPlan({})).plan.sessions[0]!
        .preferred_weekday,
    ).toBe(6);
    expect(daysWith(await week(context), "strength")).toContain(6);

    const cleared = await edit(context, [
      {
        type: "set_session_weekday",
        session_id: first!.session_id,
        preferred_weekday: null,
      },
    ]);
    expect(cleared.sessions[0]!.preferred_weekday).toBeNull();
  });

  it("also moves a run session", async () => {
    const context = await setup({ running: true, placement: "split" });
    await propose(context, 2);
    const plan = await edit(context, addRuns(1));
    const run = plan.run_sessions![0]!;
    const moved = await edit(context, [
      {
        type: "set_session_weekday",
        session_id: run.session_id,
        preferred_weekday: 7,
      },
    ]);
    expect(moved.run_sessions![0]!.preferred_weekday).toBe(7);
    expect(daysWith(await week(context), "run")).toEqual([7]);
  });

  it("keeps both values in a new version, a copy only the cardio", async () => {
    const context = await setup({
      goal: "fat_loss",
      days: 2,
    });
    const state = await propose(context, 2, { cardio_finisher_min: 15 });
    const copied = await edit(context, [
      {
        type: "set_session_weekday",
        session_id: state.plan!.sessions[0]!.session_id,
        preferred_weekday: 1,
      },
      {
        type: "set_session_weekday",
        session_id: state.plan!.sessions[1]!.session_id,
        preferred_weekday: 4,
      },
      {
        type: "duplicate_session",
        session_id: state.plan!.sessions[0]!.session_id,
        session_name: "Kopie",
      },
    ]);
    const copy = copied.sessions.find((s) => s.session_name === "Kopie")!;
    expect(copy).toMatchObject({
      preferred_weekday: null,
      cardio_finisher_min: 15,
    });

    const { plans } = context.runtime;
    const next = await plans.createPlanVersion({
      request_id: rid(),
      source_plan_version_id: copied.plan_version_id,
    });
    expect(next.ok, next.error?.message).toBe(true);
    expect(
      next.result!.plan!.version.sessions.map((s) => [
        s.session_name,
        s.preferred_weekday,
        s.cardio_finisher_min,
      ]),
    ).toEqual([
      ["Beine", 1, 15],
      ["Kopie", null, 15],
      ["Rücken", 4, 15],
    ]);
  });

  it("refuses an unknown session and a day outside the week", async () => {
    const context = await setup({ days: 1 });
    const state = await propose(context, 1);
    const { plans } = context.runtime;
    const attempt = (session_id: string, preferred_weekday: number) =>
      plans.updatePlanDraft({
        request_id: rid(),
        plan_version_id: state.plan!.plan_version_id,
        expected_row_revision: state.plan!.row_revision,
        edits: [{ type: "set_session_weekday", session_id, preferred_weekday }],
      });
    expect((await attempt("sess_unknown", 1)).error?.code).toBe(
      "SESSION_NOT_FOUND",
    );
    expect((await attempt(state.plan!.sessions[0]!.session_id, 8)).ok).toBe(
      false,
    );
  });
});
