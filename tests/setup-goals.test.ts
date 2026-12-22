/**
 * Goals a setup suggests from the named performance (src/analytics/
 * goal-suggestions.ts), and that finishing the setup creates the kept ones
 * through the normal goal write path. Synthetic data only.
 */
import { randomUUID } from "node:crypto";
import { describe, expect, it } from "vitest";
import { suggestSetupGoals } from "../src/analytics/goal-suggestions";
import { chosenSetupGoals } from "../src/shared/setup-goals";
import { createFixtureOnboarding } from "../src/server/onboarding/fixture";
import type {
  OnboardingProfile,
  OnboardingProfilePatch,
} from "../src/shared/onboarding-contract";
import { NOTICE } from "./helpers/health-notice";

const rid = () => randomUUID();
const TODAY = "2026-11-29";
const base = {
  known_loads: {},
  running: false,
  plan_exercise_ids: [] as string[],
  today: TODAY,
};

describe("suggestSetupGoals", () => {
  it("sets strength 30 % higher, on the barbell's 2.5 kg, only for planned lifts", () => {
    const goals = suggestSetupGoals({
      ...base,
      known_loads: {
        squat: { kg: 100, reps: 5 },
        deadlift: { kg: 140, reps: 3 },
      },
      plan_exercise_ids: ["squat"],
    });
    expect(goals).toEqual([
      {
        key: "exercise_load:squat",
        kind: "exercise_load",
        exercise_id: "squat",
        run_distance_m: null,
        from: 100,
        target_value: 130,
      },
    ]);
    expect(
      suggestSetupGoals({
        ...base,
        known_loads: { "bench-press": { kg: 62.5, reps: 5 } },
        plan_exercise_ids: ["bench-press"],
      })[0]!.target_value,
    ).toBe(82.5);
  });

  it("asks at least three more pull-ups, only at bodyweight", () => {
    const plan = { ...base, plan_exercise_ids: ["pull-up"] };
    expect(
      suggestSetupGoals({
        ...plan,
        known_pull_up: { added_kg: 0, reps: 8 },
      })[0]!.target_value,
    ).toBe(11);
    expect(
      suggestSetupGoals({
        ...plan,
        known_pull_up: { added_kg: 0, reps: 2 },
      })[0]!.target_value,
    ).toBe(5);
    expect(
      suggestSetupGoals({ ...plan, known_pull_up: { added_kg: 10, reps: 6 } }),
    ).toEqual([]);
  });

  it("makes a run time 8 % faster, only from a recent reference with running", () => {
    const ref = {
      distance_m: 10000,
      time_s: 3150,
      date: "2026-11-15",
      source: "user" as const,
    };
    const [goal] = suggestSetupGoals({
      ...base,
      running: true,
      run_reference: ref,
    });
    expect(goal).toMatchObject({
      key: "run_time_for_distance:10000",
      run_distance_m: 10000,
      from: 3150,
      target_value: 2900,
    });
    expect(
      suggestSetupGoals({ ...base, running: false, run_reference: ref }),
    ).toEqual([]);
    expect(
      suggestSetupGoals({
        ...base,
        running: true,
        run_reference: { ...ref, date: "2026-06-01" },
      }),
    ).toEqual([]);
  });

  it("keeps at most three, mixed: a lift, pull-ups, the run, more lifts", () => {
    const goals = suggestSetupGoals({
      known_loads: {
        squat: { kg: 100, reps: 5 },
        deadlift: { kg: 140, reps: 3 },
        "bench-press": { kg: 80, reps: 5 },
      },
      known_pull_up: { added_kg: 0, reps: 8 },
      run_reference: {
        distance_m: 5000,
        time_s: 1500,
        date: "2026-11-20",
        source: "user",
      },
      running: true,
      plan_exercise_ids: ["squat", "deadlift", "bench-press", "pull-up"],
      today: TODAY,
    });
    expect(goals.map((g) => g.key)).toEqual([
      "exercise_load:squat",
      "exercise_reps:pull-up",
      "run_time_for_distance:5000",
    ]);
    expect(
      chosenSetupGoals(goals, {
        goal_opt_out: ["exercise_reps:pull-up"],
      } as OnboardingProfile["training"]).map((g) => g.key),
    ).toEqual(["exercise_load:squat", "run_time_for_distance:5000"]);
  });
});

/** A setup with running and a 10 km time, driven to a confirmed plan. */
async function confirmedSetup(optOut?: string[]) {
  const runtime = createFixtureOnboarding({
    clock: () => new Date(`${TODAY}T12:00:00Z`),
  });
  const service = runtime.onboarding;
  await service.startOnboarding({ request_id: rid() });
  const profile = {
    path: "own_plan",
    person: { health_notice: NOTICE },
    training: {
      primary_goal: "strength",
      experience: "intermediate",
      days_per_week: 3,
      session_minutes: 60,
      environment: "gym",
      modules: {
        strength: true,
        running: true,
        mobility: false,
        morning_routine: false,
      },
      run: {
        aims: ["faster"],
        background: { recent: "gt10", years: "1to3" },
        reference: {
          distance_m: 10000,
          time_s: 3150,
          date: "2026-11-15",
          source: "user",
        },
      },
      ...(optOut ? { goal_opt_out: optOut } : {}),
    },
  } as OnboardingProfilePatch;
  const saved = await service.updateProfile({ request_id: rid(), profile });
  expect(saved.ok, saved.error?.message).toBe(true);
  const brief = await service.getBrief({});
  const ids = brief.exercise_catalog.slice(0, 2).map((e) => e.exercise_id);
  const submitted = await service.submitPlanProposal({
    request_id: rid(),
    name: "Mein Plan",
    origin: "ai_proposal",
    sessions: ids.map((exercise_id, i) => ({
      session_name: i === 0 ? "Brustfokus" : "Rückenfokus",
      exercises: [{ exercise_id, target_sets: 3, rep_min: 5, rep_max: 8 }],
    })),
  });
  expect(submitted.ok, submitted.error?.message).toBe(true);
  const plan = submitted.state!.plan!;
  const done = await service.confirmPlan({
    request_id: rid(),
    confirmation: {
      plan_version_id: plan.plan_version_id,
      row_revision: plan.row_revision,
      confirmed: true,
    },
  });
  expect(done.ok, done.error?.message).toBe(true);
  return runtime;
}

const activeGoals = async (
  runtime: Awaited<ReturnType<typeof confirmedSetup>>,
) => (await runtime.store.read()).goals.filter((g) => g.status === "active");

describe("finishing the setup", () => {
  it("creates the kept goals once, also when the finish is repeated", async () => {
    const runtime = await confirmedSetup();
    const finished = await runtime.onboarding.finishSetup({
      request_id: rid(),
    });
    expect(finished.ok, finished.error?.message).toBe(true);
    const goals = await activeGoals(runtime);
    expect(goals).toHaveLength(1);
    expect(goals[0]).toMatchObject({
      kind: "run_time_for_distance",
      run_distance_m: 10000,
      target_value: 2900,
    });
    await runtime.onboarding.finishSetup({ request_id: rid() });
    expect(await activeGoals(runtime)).toHaveLength(1);
  });

  it("creates no goal the user deselected", async () => {
    const runtime = await confirmedSetup(["run_time_for_distance:10000"]);
    const finished = await runtime.onboarding.finishSetup({
      request_id: rid(),
    });
    expect(finished.ok, finished.error?.message).toBe(true);
    expect(await activeGoals(runtime)).toHaveLength(0);
  });
});
