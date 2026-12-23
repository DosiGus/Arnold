/**
 * OBP-005: the setup's plan proposal is edited in the card before it is
 * confirmed. The server side: the proposal details in the setup state, the
 * alternatives for one exercise, weights the user sets or clears, Arnold's
 * estimate after a swap or an added exercise, and "Arnold schätzen lassen".
 * Synthetic fixture data only.
 */
import { randomUUID } from "node:crypto";
import { highLoadIds } from "../src/analytics/planner/exercise-traits";
import { describe, expect, it } from "vitest";
import { warmupSets } from "../src/analytics/warmup";
import { newTrackerDataset } from "../src/server/account/catalog";
import { createFixtureOnboarding } from "../src/server/onboarding/fixture";
import { planFixtureDataset } from "../src/server/plan/fixture";
import type { OnboardingProfilePatch } from "../src/shared/onboarding-contract";
import type {
  PlanEdit,
  TrainingPlanVersion,
} from "../src/shared/plan-contract";
import { NOTICE } from "./helpers/health-notice";

const rid = () => randomUUID();

type Exercise = {
  exercise_id: string;
  target_sets: number;
  rep_min: number;
  rep_max: number;
  target_load_kg?: number;
  exercise_role?: "main" | "secondary" | "accessory";
};
const ex = (exercise_id: string, extra: Partial<Exercise> = {}): Exercise => ({
  exercise_id,
  target_sets: 3,
  rep_min: 8,
  rep_max: 10,
  ...extra,
});

const PUSH = [
  ex("bench-press", { exercise_role: "main" }),
  ex("incline-dumbbell-press"),
  ex("push-up"),
];
const LEGS = [ex("squat", { rep_min: 5, rep_max: 5 }), ex("leg-press")];

/** A setup with a proposed plan, as the card sees it. */
async function setup(
  training: Partial<OnboardingProfilePatch["training"]> = {},
  sessions = [
    { session_name: "Drücken", exercises: PUSH },
    { session_name: "Beine", exercises: LEGS },
  ],
  person: Partial<OnboardingProfilePatch["person"]> = {},
) {
  const runtime = createFixtureOnboarding({
    dataset: newTrackerDataset(planFixtureDataset("empty").config.tracker_id),
  });
  const service = runtime.onboarding;
  await service.startOnboarding({ request_id: rid() });
  const saved = await service.updateProfile({
    request_id: rid(),
    profile: {
      path: "own_plan",
      person: {
        health_notice: NOTICE,
        sex: "male",
        body_weight_kg: 80,
        age_years: 30,
        ...person,
      },
      training: {
        primary_goal: "muscle_gain",
        experience: "intermediate",
        days_per_week: 2,
        session_minutes: 60,
        environment: "gym",
        avoided_exercise_ids: ["dumbbell-bench-press"],
        ...training,
      },
    },
  });
  expect(saved.ok, saved.error?.message).toBe(true);
  const submitted = await service.submitPlanProposal({
    request_id: rid(),
    name: "Zweier",
    origin: "ai_proposal",
    sessions,
  });
  expect(submitted.ok, submitted.error?.message).toBe(true);
  const state = submitted.state!;
  expect(state.session.status).toBe("REVIEWING_PLAN");

  const plan = async () =>
    (await service.getOnboardingState({})).plan as TrainingPlanVersion;
  const item = (version: TrainingPlanVersion, exerciseId: string) =>
    version.sessions
      .flatMap((s) => s.exercises)
      .find((e) => e.exercise_id === exerciseId && e.status === "active")!;
  /** One edit of the setup's draft, as the card sends it. */
  const edit = async (...edits: PlanEdit[]) => {
    const current = await plan();
    return runtime.plans.updatePlanDraft({
      request_id: rid(),
      plan_version_id: current.plan_version_id,
      expected_row_revision: current.row_revision,
      edits,
    });
  };
  const editOk = async (...edits: PlanEdit[]) => {
    const response = await edit(...edits);
    expect(response.ok, response.error?.message).toBe(true);
    return service.getOnboardingState({});
  };
  return { runtime, service, state, plan, item, edit, editOk };
}

const estimateOf = (
  state: { load_estimates: { plan_item_id: string; normal: number }[] },
  planItemId: string,
) => state.load_estimates.find((e) => e.plan_item_id === planItemId);

describe("editing the proposed plan from the card (1)", () => {
  it("changes the setup's draft and the setup state shows the change", async () => {
    const { plan, item, editOk } = await setup();
    const before = await plan();
    const [push, legs] = before.sessions;
    const state = await editOk(
      {
        type: "reorder_sessions",
        session_ids: [legs.session_id, push.session_id],
      },
      {
        type: "reorder_plan_exercises",
        session_id: push.session_id,
        plan_item_ids: [...push.exercises].reverse().map((e) => e.plan_item_id),
      },
      {
        type: "set_session_weekday",
        session_id: legs.session_id,
        preferred_weekday: 3,
      },
      { type: "set_cardio_finisher", cardio_finisher_min: 10 },
    );
    expect(state.session.status).toBe("REVIEWING_PLAN");
    expect(state.plan!.row_revision).toBeGreaterThan(before.row_revision);
    expect(state.plan!.sessions.map((s) => s.session_name)).toEqual([
      "Beine",
      "Drücken",
    ]);
    expect(state.plan!.sessions[1].exercises.map((e) => e.exercise_id)).toEqual(
      ["push-up", "incline-dumbbell-press", "bench-press"],
    );
    expect(state.plan!.sessions[0].preferred_weekday).toBe(3);
    expect(state.plan!.sessions.map((s) => s.cardio_finisher_min)).toEqual([
      10, 10,
    ]);
    // The confirmation follows the edited revision, not the proposed one.
    expect(state.progress.can_confirm_plan).toBe(true);
    expect(item(state.plan!, "bench-press")).toBeDefined();
  });
});

describe("proposal details in the setup state (2)", () => {
  it("names equipment, weight possible and warm-up", async () => {
    const { state, item } = await setup({
      secondary_goals: ["fat_loss"],
      training_days: ["mon", "thu"],
    });
    const plan = state.plan!;
    const proposal = state.proposal!;
    expect(proposal.cardio_recommended).toBe(true);
    expect(proposal.run_placement).toBeNull();
    const push = proposal.sessions.find(
      (s) => s.session_id === plan.sessions[0].session_id,
    )!;
    const byItem = new Map(push.exercises.map((e) => [e.plan_item_id, e]));
    const bench = item(plan, "bench-press");
    const pushUp = item(plan, "push-up");
    const dumbbell = item(plan, "incline-dumbbell-press");
    expect(byItem.get(bench.plan_item_id)).toEqual({
      plan_item_id: bench.plan_item_id,
      equipment_label: "Langhantel",
      can_have_load: true,
    });
    expect(byItem.get(pushUp.plan_item_id)!.can_have_load).toBe(false);
    expect(byItem.get(pushUp.plan_item_id)!.equipment_label).toBe(
      "Körpergewicht",
    );
    // "je Hantel" comes from the plan's own load basis.
    expect(dumbbell.target_load_basis).toBe("per_implement");
    expect(bench.target_load_basis).toBe("total");

    // Warm-up: the main exercise with its ramp from src/analytics/warmup.ts.
    expect(push.warmup.general_minutes).toBe(5);
    expect(push.warmup.plan_item_id).toBe(bench.plan_item_id);
    expect(push.warmup.exercise_name).toBe(bench.exercise_name);
    expect(push.warmup.sets).toEqual(
      warmupSets({
        load_kg: bench.target_load_kg,
        reps: 10,
        load_basis: "total",
        step_kg: 2.5,
      }),
    );
    expect(push.warmup.sets.length).toBeGreaterThan(0);
    expect(push.warmup.note).toBeNull();
  });

  it("has no cardio, no fixed days and a warm-up hint without numbers when nothing is known", async () => {
    const { state } = await setup({}, [
      {
        session_name: "Ganzkörper",
        exercises: [ex("push-up"), ex("pull-up")],
      },
    ]);
    const proposal = state.proposal!;
    expect(proposal.cardio_recommended).toBe(false);
    expect(proposal.fixed_weekdays).toBe(false);
    const [session] = proposal.sessions;
    expect(session.warmup.sets).toEqual([]);
    expect(session.warmup.note).toMatch(/leichte Sätze/);
    expect(session.warmup.note).not.toMatch(/\d/);
  });
});

describe("what a card may offer to add (get_exercise_alternatives)", () => {
  it("lists what is allowed here, holds with their seconds, no jumps", async () => {
    const { service, plan } = await setup({}, undefined, {
      protect_areas: ["knee"],
    });
    const session = (await plan()).sessions[0]!;
    const found = await service.exerciseAlternatives({
      session_id: session.session_id,
    });
    const offered = found.offered.map((e) => e.exercise_id);
    expect(found.alternatives).toEqual([]);
    expect(offered).toContain("barbell-row");
    // In the session, avoided, too much for the knee, a jump.
    for (const out of [
      "bench-press",
      "dumbbell-bench-press",
      ...highLoadIds(["knee"]),
      "box-jump",
    ])
      expect(offered).not.toContain(out);
    expect(found.offered.find((e) => e.exercise_id === "plank")?.hold_s).toBe(
      30,
    );
  });

  it("offers the same beside the alternatives of a swap", async () => {
    const { service, plan } = await setup();
    const bench = (await plan()).sessions[0]!.exercises[0]!;
    const found = await service.exerciseAlternatives({
      plan_item_id: bench.plan_item_id,
    });
    const offered = new Set(found.offered.map((e) => e.exercise_id));
    for (const a of found.alternatives)
      expect(offered).toContain(a.exercise_id);
  });

  it("offers the user's own exercise with its name", async () => {
    const { runtime, service, plan } = await setup();
    const made = await runtime.service.execute("create_exercise", {
      request_id: rid(),
      name_de: "Demo Zugschlitten",
      family_key: "demo_sled",
      variant_key: "demo_sled",
      equipment: "Schlitten",
      primary_muscle: "legs",
      default_load_basis: "total",
      default_execution_mode: "bilateral_simultaneous",
      default_implement_count: 1,
    });
    expect(made.ok, made.error?.message).toBe(true);
    const found = await service.exerciseAlternatives({
      session_id: (await plan()).sessions[0]!.session_id,
    });
    expect(found.offered).toContainEqual(
      expect.objectContaining({
        name_de: "Demo Zugschlitten",
        equipment_label: "Schlitten",
      }),
    );
  });

  it("refuses a session of another plan", async () => {
    const { service } = await setup();
    await expect(
      service.exerciseAlternatives({ session_id: "not-in-this-plan" }),
    ).rejects.toThrow();
  });
});

describe("get_exercise_alternatives (3)", () => {
  it("offers similar exercises without the session's and the avoided ones", async () => {
    const { service, state, item } = await setup();
    const bench = item(state.plan!, "bench-press");
    const found = await service.exerciseAlternatives({
      plan_item_id: bench.plan_item_id,
    });
    expect(found.plan_item_id).toBe(bench.plan_item_id);
    expect(found.alternatives.length).toBeGreaterThan(0);
    expect(found.alternatives.length).toBeLessThanOrEqual(6);
    const ids = found.alternatives.map((a) => a.exercise_id);
    for (const excluded of [
      "bench-press",
      "incline-dumbbell-press",
      "push-up",
      "dumbbell-bench-press",
    ])
      expect(ids).not.toContain(excluded);
    for (const a of found.alternatives) {
      expect(Object.keys(a).sort()).toEqual([
        "equipment_label",
        "exercise_id",
        "name_de",
      ]);
      expect(a.equipment_label).toBeTruthy();
    }
  });

  it("offers only what is possible where the user trains", async () => {
    const { service, state, item } = await setup({
      environment: "home",
      equipment: ["dumbbells", "bench", "barbell"],
    });
    const found = await service.exerciseAlternatives({
      plan_item_id: item(state.plan!, "bench-press").plan_item_id,
    });
    const ids = found.alternatives.map((a) => a.exercise_id);
    expect(ids).not.toContain("chest-press-machine");
    expect(ids.length).toBeGreaterThan(0);
  });

  it("offers nothing that loads a protected area highly (stress test 12)", async () => {
    const alternatives = async (
      person: Parameters<typeof setup>[2] = {},
    ): Promise<string[]> => {
      const { service, state, item } = await setup({}, undefined, person);
      const found = await service.exerciseAlternatives({
        plan_item_id: item(state.plan!, "leg-press").plan_item_id,
      });
      return found.alternatives.map((a) => a.exercise_id);
    };
    const free = await alternatives();
    const risky = highLoadIds(["knee"]);
    expect(free.some((id) => risky.includes(id))).toBe(true);

    const fixed = await alternatives({ protect_areas: ["knee"] });
    expect(fixed.length).toBeGreaterThan(0);
    expect(fixed.filter((id) => risky.includes(id))).toEqual([]);
  });

  it("refuses a position outside the setup's draft", async () => {
    const { service } = await setup();
    await expect(
      service.exerciseAlternatives({ plan_item_id: "not-in-the-draft" }),
    ).rejects.toMatchObject({ code: "VALIDATION_ERROR" });
  });
});

describe("weights the user sets (4)", () => {
  it("removes the estimate mark for a set weight; null makes it open again", async () => {
    const { state, item, editOk } = await setup();
    const bench = item(state.plan!, "bench-press");
    expect(estimateOf(state, bench.plan_item_id)?.normal).toBe(
      bench.target_load_kg,
    );

    const set = await editOk({
      type: "update_plan_exercise_targets",
      plan_item_id: bench.plan_item_id,
      targets: { target_load_kg: 52.5 },
    });
    expect(item(set.plan!, "bench-press").target_load_kg).toBe(52.5);
    expect(estimateOf(set, bench.plan_item_id)).toBeUndefined();

    const cleared = await editOk({
      type: "update_plan_exercise_targets",
      plan_item_id: bench.plan_item_id,
      targets: { target_load_kg: null },
    });
    expect(item(cleared.plan!, "bench-press").target_load_kg).toBeNull();
    expect(estimateOf(cleared, bench.plan_item_id)).toBeUndefined();
    // The other positions keep their estimate and its mark.
    const squat = item(cleared.plan!, "squat");
    expect(estimateOf(cleared, squat.plan_item_id)?.normal).toBe(
      squat.target_load_kg,
    );
  });
});

describe("swapping or adding an exercise in the setup's draft (5)", () => {
  it("estimates the new exercise and keeps sets and repetitions", async () => {
    const { state, item, editOk } = await setup();
    const bench = item(state.plan!, "bench-press");
    const swapped = await editOk({
      type: "replace_plan_exercise",
      plan_item_id: bench.plan_item_id,
      new_exercise_id: "chest-press-machine",
    });
    const machine = item(swapped.plan!, "chest-press-machine");
    expect(machine.target_load_kg).toBeGreaterThan(0);
    expect(machine.target_load_kg).not.toBe(bench.target_load_kg);
    expect([machine.target_sets, machine.rep_min, machine.rep_max]).toEqual([
      3, 8, 10,
    ]);
    expect(machine.exercise_role).toBe("main");
    expect(estimateOf(swapped, machine.plan_item_id)?.normal).toBe(
      machine.target_load_kg,
    );
  });

  it("keeps a weight the swap states, and bodyweight stays without one", async () => {
    const { state, item, editOk } = await setup();
    const swapped = await editOk(
      {
        type: "replace_plan_exercise",
        plan_item_id: item(state.plan!, "bench-press").plan_item_id,
        new_exercise_id: "chest-press-machine",
        target_load_kg: 40,
      },
      {
        type: "replace_plan_exercise",
        plan_item_id: item(state.plan!, "incline-dumbbell-press").plan_item_id,
        new_exercise_id: "incline-push-up",
      },
    );
    expect(item(swapped.plan!, "chest-press-machine").target_load_kg).toBe(40);
    expect(item(swapped.plan!, "incline-push-up").target_load_kg).toBeNull();
    expect(
      swapped.load_estimates.some(
        (e) =>
          e.plan_item_id ===
          item(swapped.plan!, "incline-push-up").plan_item_id,
      ),
    ).toBe(false);
  });

  it("estimates an added exercise", async () => {
    const { state, editOk } = await setup();
    const push = state.plan!.sessions[0];
    const added = await editOk({
      type: "add_plan_exercise",
      session_id: push.session_id,
      exercise_id: "dumbbell-shoulder-press",
      target_sets: 3,
      rep_min: 10,
      rep_max: 12,
    });
    const press = added.plan!.sessions[0].exercises.find(
      (e) => e.exercise_id === "dumbbell-shoulder-press",
    )!;
    expect(press.target_load_kg).toBeGreaterThan(0);
    expect(press.target_load_basis).toBe("per_implement");
    expect(estimateOf(added, press.plan_item_id)?.normal).toBe(
      press.target_load_kg,
    );
  });
});

describe("estimate_plan_loads (6)", () => {
  it("fills only the weights that are open and keeps the user's", async () => {
    const { state, item, editOk } = await setup();
    const bench = item(state.plan!, "bench-press");
    const squat = item(state.plan!, "squat");
    await editOk(
      {
        type: "update_plan_exercise_targets",
        plan_item_id: bench.plan_item_id,
        targets: { target_load_kg: null },
      },
      {
        type: "update_plan_exercise_targets",
        plan_item_id: squat.plan_item_id,
        targets: { target_load_kg: 97.5 },
      },
    );
    const estimated = await editOk({ type: "estimate_plan_loads" });
    const plan = estimated.plan!;
    expect(item(plan, "bench-press").target_load_kg).toBe(bench.target_load_kg);
    expect(estimateOf(estimated, bench.plan_item_id)).toBeDefined();
    expect(item(plan, "squat").target_load_kg).toBe(97.5);
    expect(estimateOf(estimated, squat.plan_item_id)).toBeUndefined();
    // Bodyweight stays without a weight: unknown is not 0.
    expect(item(plan, "push-up").target_load_kg).toBeNull();
  });

  it("is refused outside an open setup's draft", async () => {
    const { runtime, service, plan } = await setup();
    const current = await plan();
    // Once the setup is cancelled, the draft is no setup draft any more.
    await service.cancelOnboarding({ request_id: rid() });
    const response = await runtime.plans.updatePlanDraft({
      request_id: rid(),
      plan_version_id: current.plan_version_id,
      expected_row_revision: current.row_revision,
      edits: [{ type: "estimate_plan_loads" }],
    });
    expect(response.ok).toBe(false);
    expect(response.error?.code).toBe("VALIDATION_ERROR");
  });

  it("replays a repeated request instead of estimating twice", async () => {
    const { runtime, plan } = await setup();
    const current = await plan();
    const request = {
      request_id: rid(),
      plan_version_id: current.plan_version_id,
      expected_row_revision: current.row_revision,
      edits: [{ type: "estimate_plan_loads" as const }],
    };
    const first = await runtime.plans.updatePlanDraft(request);
    const again = await runtime.plans.updatePlanDraft(request);
    expect(first.ok, first.error?.message).toBe(true);
    expect(again.ok).toBe(true);
    expect(again.replayed).toBe(true);
  });
});
