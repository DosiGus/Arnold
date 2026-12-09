/**
 * OBP-001: the training days as a total with a strength/run split
 * (`training.run_placement`), easy cardio after strength for fat loss, and a
 * usual weekday per strength session. Everything runs against synthetic
 * in-memory trackers.
 */
import { randomUUID } from "node:crypto";
import { describe, expect, it } from "vitest";
import { createFixtureOnboarding } from "../src/server/onboarding/fixture";
import { validateProposalAgainstProfile } from "../src/server/onboarding/profile";
import { weekSessionSplit, type RunPlacement } from "../src/shared/run-start";
import type { OnboardingProfilePatch } from "../src/shared/onboarding-contract";
import type { PlanEdit } from "../src/shared/plan-contract";

const rid = () => randomUUID();

const RUN = {
  goal: "10k",
  runs_per_week: 2,
  base_minutes_per_week: 60,
  longest_run_4w_min: 30,
  preferred_environment: "outdoor",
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
  path: "arnold_plan",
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

describe("the brief by run_placement", () => {
  it("split: the days are the total, shared between strength and runs", async () => {
    const { brief } = await setup({ running: true, placement: "split" });
    expect(brief.availability).toMatchObject({
      days_per_week: 4,
      strength_sessions_per_week: 2,
      run_sessions_per_week: 2,
      run_placement: "split",
    });
    const text = brief.constraints.join(" ");
    expect(text).toContain("Genau 2 Trainingseinheiten mit Krafttraining");
    expect(text).toContain("keine zusätzlichen Tage");
  });

  it("combine: every day is a strength day, the runs follow on them", async () => {
    const { brief } = await setup({ running: true, placement: "combine" });
    expect(brief.availability).toMatchObject({
      strength_sessions_per_week: 4,
      run_sessions_per_week: 2,
      run_placement: "combine",
    });
    expect(brief.constraints.join(" ")).toContain("nach dem Krafttraining");
  });

  it("extra: strength days plus run days, as before", async () => {
    const { brief } = await setup({ running: true, placement: "extra" });
    expect(brief.availability).toMatchObject({
      strength_sessions_per_week: 4,
      run_sessions_per_week: 2,
      run_placement: "extra",
    });
    expect(brief.constraints.join(" ")).toContain("zusammen 6 Tage");
  });

  it("without a placement the days are the total (Kevin 09.12.2026)", async () => {
    const { brief } = await setup({ running: true });
    expect(brief.availability).toMatchObject({
      strength_sessions_per_week: 2,
      run_sessions_per_week: 2,
      run_placement: "split",
    });
    const text = brief.constraints.join(" ");
    expect(text).toContain("Die 4 Trainingstage sind die Gesamtzahl");
    expect(text).not.toContain("Offene Frage (run_placement fehlt)");
  });

  it("says nothing about runs for strength alone", async () => {
    const { brief } = await setup({});
    expect(brief.availability).not.toHaveProperty("run_placement");
    expect(brief.constraints.join(" ")).not.toContain("run_placement");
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

  it("split: the strength share is the expected session count", async () => {
    const context = await setup({ running: true, placement: "split" });
    const { session } = await context.service.getOnboardingState({});
    const hints = (count: number) =>
      validateProposalAgainstProfile(
        session.profile,
        Array.from({ length: count }, (_, i) => ({ session_name: NAMES[i]! })),
      ).warnings.map((w) => w.code);
    expect(hints(2)).not.toContain("PROPOSAL_DAYS_MISMATCH");
    expect(hints(4)).toContain("PROPOSAL_DAYS_MISMATCH");
  });

  it("split with chosen days: strength spread out, runs between, no other day", async () => {
    const context = await setup({
      running: true,
      placement: "split",
      weekdays: ["mon", "tue", "thu", "fri"],
    });
    const state = await propose(context, 2);
    expect(state.plan!.sessions.map((s) => s.preferred_weekday)).toEqual([
      1, 4,
    ]);
    await edit(context, addRuns(2));
    const rows = await week(context);
    expect(daysWith(rows, "strength")).toEqual([1, 4]);
    expect(daysWith(rows, "run")).toEqual([2, 5]);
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

describe("cardio after strength for fat loss", () => {
  it.each([
    ["the main goal", { goal: "fat_loss" as const }],
    ["a further goal", { secondary: ["fat_loss" as const] }],
  ])("is 15 minutes after every session with fat loss as %s", async (_, a) => {
    const context = await setup({ ...a, days: 3 });
    expect(context.brief.availability?.cardio_finisher_min).toBe(15);
    expect(context.brief.constraints.join(" ")).toContain(
      "cardio_finisher_min",
    );
    const state = await propose(context, 3);
    expect(state.plan!.sessions.map((s) => s.cardio_finisher_min)).toEqual([
      15, 15, 15,
    ]);
  });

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

  it("stays away when the model declines it or fat loss is no goal", async () => {
    const declined = await setup({ goal: "fat_loss", days: 1 });
    const state = await propose(declined, 1, { cardio_finisher_min: null });
    expect(state.plan!.sessions[0]!.cardio_finisher_min).toBeNull();

    const muscle = await setup({ days: 1 });
    expect(muscle.brief.availability?.cardio_finisher_min).toBeNull();
    const plain = await propose(muscle, 1);
    expect(plain.plan!.sessions[0]!.cardio_finisher_min).toBeNull();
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
      weekdays: ["mon", "thu"],
    });
    const state = await propose(context, 2);
    const copied = await edit(context, [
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
