/**
 * Swapping or adding an exercise in a draft of the active plan estimates the
 * start weight like the setup does, and the user's own history goes first.
 * "≈" marks only the weight Arnold fills in. Synthetic data only.
 */
import { randomUUID } from "node:crypto";
import { describe, expect, it } from "vitest";
import { newTrackerDataset } from "../src/server/account/catalog";
import {
  startLoadFromHistory,
  startLoadFromPlan,
} from "../src/analytics/start-load";
import { createFixtureOnboarding } from "../src/server/onboarding/fixture";
import { planFixtureDataset } from "../src/server/plan/fixture";
import type {
  PlanEdit,
  TrainingPlanVersion,
} from "../src/shared/plan-contract";
import { NOTICE } from "./helpers/health-notice";

const rid = () => randomUUID();

const ex = (exercise_id: string) => ({
  exercise_id,
  target_sets: 3,
  rep_min: 8,
  rep_max: 10,
});

/** A finished setup and a draft copy of its active plan. */
async function draftOfActivePlan() {
  const runtime = createFixtureOnboarding({
    dataset: newTrackerDataset(planFixtureDataset("empty").config.tracker_id),
    clock: () => new Date("2026-12-03T10:00:00Z"),
  });
  const service = runtime.onboarding;
  await service.startOnboarding({ request_id: rid() });
  await service.updateProfile({
    request_id: rid(),
    profile: {
      path: "own_plan",
      person: {
        health_notice: NOTICE,
        sex: "male",
        body_weight_kg: 80,
        age_years: 30,
      },
      training: {
        primary_goal: "muscle_gain",
        experience: "intermediate",
        days_per_week: 2,
        session_minutes: 60,
        environment: "gym",
      },
    },
  });
  const submitted = await service.submitPlanProposal({
    request_id: rid(),
    name: "Zweier",
    origin: "ai_proposal",
    sessions: [
      { session_name: "Drücken", exercises: [ex("bench-press")] },
      { session_name: "Beine", exercises: [ex("squat")] },
    ],
  });
  expect(submitted.ok, submitted.error?.message).toBe(true);
  const state = submitted.state!;
  const confirmed = await service.confirmPlan({
    request_id: rid(),
    confirmation: {
      plan_version_id: state.plan!.plan_version_id,
      row_revision: state.plan!.row_revision,
      confirmed: true,
    },
  });
  expect(confirmed.ok, confirmed.error?.message).toBe(true);
  const finished = await service.finishSetup({ request_id: rid() });
  expect(finished.ok, finished.error?.message).toBe(true);
  expect(finished.state!.session.status).toBe("COMPLETED");

  /** Logs one training, as the chat does. */
  const train = async (
    exerciseId: string,
    loadKg: number,
    reps = 8,
    date = "2026-12-01",
  ) => {
    const logged = await runtime.service.execute("log_workout", {
      request_id: rid(),
      workout_date_local: date,
      timezone: "Europe/Berlin",
      session_name: "Frei",
      exercises: [
        { exercise_id: exerciseId, set_count: 3, reps, load_kg: loadKg },
      ],
    });
    expect(logged.ok, logged.error?.message).toBe(true);
  };
  const created = await runtime.plans.createPlanVersion({
    request_id: rid(),
    source_plan_version_id: state.plan!.plan_version_id,
  });
  expect(created.ok, created.error?.message).toBe(true);
  let draft = created.result!.plan!.version as TrainingPlanVersion;
  const edit = async (...edits: PlanEdit[]) => {
    const response = await runtime.plans.updatePlanDraft({
      request_id: rid(),
      plan_version_id: draft.plan_version_id,
      expected_row_revision: draft.row_revision,
      edits,
    });
    expect(response.ok, response.error?.message).toBe(true);
    draft = response.result!.plan!.version as TrainingPlanVersion;
    return draft;
  };
  const item = (exerciseId: string) =>
    draft.sessions
      .flatMap((s) => s.exercises)
      .find((e) => e.exercise_id === exerciseId && e.status === "active")!;
  return { runtime, service, edit, item, train, draft: () => draft };
}

describe("start weights in a draft of the active plan", () => {
  it("estimates a swapped exercise after the setup is finished", async () => {
    const { edit, item } = await draftOfActivePlan();
    await edit({
      type: "replace_plan_exercise",
      plan_item_id: item("bench-press").plan_item_id,
      new_exercise_id: "incline-dumbbell-press",
    });
    expect(item("incline-dumbbell-press").target_load_kg).toBeGreaterThan(0);
  });

  it("takes the weight last trained before any estimate", async () => {
    const { edit, item, train, draft } = await draftOfActivePlan();
    await train("dumbbell-row", 34);
    await edit({
      type: "add_plan_exercise",
      session_id: draft().sessions[0]!.session_id,
      exercise_id: "dumbbell-row",
      target_sets: 3,
      rep_min: 8,
      rep_max: 12,
    });
    expect(item("dumbbell-row").target_load_kg).toBe(34);
  });

  it("never takes a heavy single or an old training for a target", async () => {
    const { edit, item, train, draft } = await draftOfActivePlan();
    const add = (exercise_id: string) =>
      edit({
        type: "add_plan_exercise",
        session_id: draft().sessions[0]!.session_id,
        exercise_id,
        target_sets: 3,
        rep_min: 8,
        rep_max: 12,
      });
    await train("deadlift", 180, 1);
    await add("deadlift");
    expect(item("deadlift").target_load_kg).not.toBe(180);
    await train("barbell-row", 120, 8, "2021-05-01");
    await add("barbell-row");
    expect(item("barbell-row").target_load_kg).not.toBe(120);
  });

  it("drops the mark of an estimate once the user confirms the same weight", async () => {
    const { service, edit, item, draft } = await draftOfActivePlan();
    await edit({
      type: "replace_plan_exercise",
      plan_item_id: item("bench-press").plan_item_id,
      new_exercise_id: "incline-dumbbell-press",
    });
    const estimated = async () =>
      (
        await service.planCard({
          plan_version_id: draft().plan_version_id,
        })
      ).load_estimates.map((e) => e.plan_item_id);
    const press = item("incline-dumbbell-press");
    expect(await estimated()).toContain(press.plan_item_id);
    await edit({
      type: "update_plan_exercise_targets",
      plan_item_id: press.plan_item_id,
      targets: { target_load_kg: press.target_load_kg },
    });
    expect(await estimated()).not.toContain(press.plan_item_id);
  });

  it("leaves an exercise without any basis open, never 0", async () => {
    const { edit, item, draft } = await draftOfActivePlan();
    await edit({
      type: "add_plan_exercise",
      session_id: draft().sessions[0]!.session_id,
      exercise_id: "push-up",
      target_sets: 3,
      rep_min: 8,
      rep_max: 12,
    });
    expect(item("push-up").target_load_kg).toBeNull();
  });
});

describe("start weights in a new plan without places", () => {
  const plan = async (exercises: Record<string, unknown>[]) => {
    const made = await draftOfActivePlan();
    return {
      ...made,
      create: async () => {
        const created = await made.runtime.plans.createTrainingPlan({
          request_id: rid(),
          name: "Neu",
          origin: "imported",
          sessions: [{ session_name: "Ganz", exercises }],
        });
        expect(created.ok, created.error?.message).toBe(true);
        return created.result!.plan!.version.sessions[0]!.exercises.map(
          (e) => e.target_load_kg,
        );
      },
    };
  };

  it("fills an unstated weight, never one stated or left empty on purpose", async () => {
    const { create } = await plan([
      ex("squat"),
      { ...ex("bench-press"), target_load_kg: 62.5 },
      { ...ex("barbell-row"), target_load_kg: null },
      ex("push-up"),
    ]);
    const [squat, bench, row, pushUp] = await create();
    expect(squat).toBeGreaterThan(0);
    expect([bench, row, pushUp]).toEqual([62.5, null, null]);
  });

  it("takes the weight last trained for an exercise the plan did not have", async () => {
    const { create, train } = await plan([ex("dumbbell-row")]);
    await train("dumbbell-row", 34);
    expect(await create()).toEqual([34]);
  });

  it("names the last training, not a gap, where a weight is left empty", async () => {
    const { runtime, edit, item, train, draft } = await draftOfActivePlan();
    const empty = () =>
      edit({
        type: "update_plan_exercise_targets",
        plan_item_id: item("bench-press").plan_item_id,
        targets: { target_load_kg: null },
      });
    const load = async () => {
      const active = (await runtime.plans.context({})).active_plan_version_id!;
      const { changes } = await runtime.plans.compare({
        from_plan_version_id: active,
        to_plan_version_id: draft().plan_version_id,
      });
      return changes.find((c) => c.field === "target_load_kg")!.after;
    };
    await empty();
    expect(await load()).toBeNull();
    await train("bench-press", 60);
    expect(await load()).toBe("wie zuletzt trainiert");
  });
});

describe("the weight of the plan before", () => {
  const position = (more: object = {}) => ({
    exercise_id: "squat",
    rep_min: 8,
    rep_max: 10,
    target_load_kg: 80,
    target_load_basis: "total",
    target_execution_mode: "bilateral_simultaneous",
    target_implement_count: 1,
    ...more,
  });
  const from = (old: object[], now: object = {}, estimated = false) =>
    startLoadFromPlan({
      positions: old.map((o) => position(o)),
      position: position(now),
      isEstimate: () => estimated,
    });

  it("stays for the same or fewer repetitions, never for more", () => {
    expect(from([{}])).toBe(80);
    expect(from([{}], { rep_min: 5, rep_max: 6 })).toBe(80);
    expect(from([{}], { rep_min: 12, rep_max: 15 })).toBeNull();
    // Of several, the one for the same repetitions.
    expect(from([{ rep_max: 12, target_load_kg: 70 }, {}])).toBe(80);
  });

  it("does not count when it was only an estimate", () => {
    expect(from([{}], {}, true)).toBeNull();
    expect(from([{}], { rep_min: 5, rep_max: 6 }, true)).toBeNull();
  });

  it("does not count when measured differently or unknown", () => {
    expect(from([{ target_load_basis: "per_implement" }])).toBeNull();
    expect(from([{ target_load_kg: null }])).toBeNull();
    expect(from([])).toBeNull();
  });
});

describe("the figures marked as estimated", () => {
  it("marks only the weight Arnold fills in, not a step set by the user", async () => {
    const { runtime, service } = await draftOfActivePlan();
    const { loadEstimates } =
      await import("../src/server/onboarding/start-loads");
    const state = await service.getOnboardingState({});
    const dataset = await runtime.store.read();
    const plan = state.plan!;
    const own = (figure: "normal" | "heavier") => {
      const copy = structuredClone(plan);
      const bench = copy.sessions[0]!.exercises[0]!;
      const [estimate] = loadEstimates(
        plan,
        state.session.profile,
        dataset.exercises,
      ).filter((e) => e.plan_item_id === bench.plan_item_id);
      bench.target_load_kg = estimate![figure];
      return loadEstimates(copy, state.session.profile, dataset.exercises).some(
        (e) => e.plan_item_id === bench.plan_item_id,
      );
    };
    expect(own("normal")).toBe(true);
    expect(own("heavier")).toBe(false);
  });
});

describe("the start weight from history", () => {
  const set = (load_kg: number, reps: number, load_basis = "total") => ({
    load_kg,
    reps,
    load_basis,
    execution_mode: "bilateral_simultaneous",
    implement_count: 1,
  });
  const position = {
    rep_min: 8,
    target_load_basis: "total",
    target_execution_mode: "bilateral_simultaneous",
    target_implement_count: 1,
  };
  const today = "2026-12-03";

  it("takes the newest session that reached the range", () => {
    const sessions = [
      { date: "2026-12-01", sets: [set(150, 3)] },
      { date: "2026-11-20", sets: [set(100, 8), set(105, 6)] },
    ];
    expect(startLoadFromHistory({ sessions, position, today })).toBe(100);
  });

  it("ends after twelve weeks", () => {
    const on = (date: string) =>
      startLoadFromHistory({
        sessions: [{ date, sets: [set(100, 8)] }],
        position,
        today,
      });
    expect(on("2026-09-10")).toBe(100);
    expect(on("2026-09-09")).toBeNull();
  });

  it("reads less help as harder", () => {
    const sessions = [
      {
        date: "2026-12-01",
        sets: [set(30, 8, "assistance"), set(20, 8, "assistance")],
      },
    ];
    expect(
      startLoadFromHistory({
        sessions,
        position: { ...position, target_load_basis: "assistance" },
        today,
      }),
    ).toBe(20);
  });

  it("counts held seconds for a hold", () => {
    const sessions = [
      {
        date: "2026-12-01",
        sets: [
          { ...set(24, 0), duration_s: 40 },
          { ...set(32, 0), duration_s: 15 },
        ],
      },
    ];
    expect(
      startLoadFromHistory({
        sessions,
        position: { ...position, rep_min: null, target_seconds: 30 },
        today,
      }),
    ).toBe(24);
  });

  it("does not take a heavy single for a position without a bottom", () => {
    const at = (rep_max: number | null, sets: ReturnType<typeof set>[]) =>
      startLoadFromHistory({
        sessions: [{ date: "2026-12-01", sets }],
        position: { ...position, rep_min: null, rep_max },
        today,
      });
    expect(at(12, [set(180, 1), set(80, 12)])).toBe(80);
    expect(at(12, [set(180, 1)])).toBeNull();
    expect(at(null, [set(180, 1)])).toBeNull();
  });

  it("does not read repetitions as held seconds", () => {
    expect(
      startLoadFromHistory({
        sessions: [{ date: "2026-12-01", sets: [set(32, 40)] }],
        position: { ...position, rep_min: null, target_seconds: 30 },
        today,
      }),
    ).toBeNull();
  });
});
