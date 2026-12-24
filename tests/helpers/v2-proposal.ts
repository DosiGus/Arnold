/**
 * A stored v2 plan proposal of the setup to edit in tests: the full starter
 * catalog, the first candidate of every place and a fixed day (03.12.2026).
 * Synthetic data only.
 */
import { randomUUID } from "node:crypto";
import { catalogRow } from "../../src/server/account/catalog";
import { createFixtureOnboarding } from "../../src/server/onboarding/fixture";
import { planFixtureDataset } from "../../src/server/plan/fixture";
import { STARTER_EXERCISES } from "../../src/shared/exercise-starter-catalog";
import { HEALTH_NOTICE_TEXT_VERSION } from "../../src/shared/health-notice";
import type {
  OnboardingBrief,
  OnboardingProfilePatch,
} from "../../src/shared/onboarding-contract";
import type { PlanEdit } from "../../src/shared/plan-contract";

export const rid = () => randomUUID();

type Training = OnboardingProfilePatch["training"];

export const STRENGTH: Training = {
  primary_goal: "muscle_gain",
  experience: "intermediate",
  days_per_week: 3,
  training_days: ["mon", "wed", "fri"],
  session_minutes: 60,
  environment: "gym",
};

export const MIXED: Training = {
  ...STRENGTH,
  secondary_goals: ["endurance_running"],
  modules: {
    strength: true,
    running: true,
    mobility: false,
    morning_routine: false,
  },
  run: {
    goal: "10k",
    runs_per_week: 2,
    base_minutes_per_week: 90,
    longest_run_4w_min: 45,
    preferred_environment: "outdoor",
    background: { recent: "gt10", years: "1to3" },
  },
  run_placement: "combine",
};

/** `built`: Arnold builds the plan itself, as the setup does in the chat. */
export async function proposedPlan(training: Training, built = false) {
  const dataset = {
    ...planFixtureDataset("empty"),
    exercises: STARTER_EXERCISES.map((e) =>
      catalogRow(e, "2026-01-01T00:00:00Z"),
    ),
  };
  const runtime = createFixtureOnboarding({
    dataset,
    clock: () => new Date("2026-12-03T10:00:00Z"),
  });
  const service = runtime.onboarding;
  await service.startOnboarding({ request_id: rid() });
  const saved = await service.updateProfile({
    request_id: rid(),
    profile: {
      path: "arnold_plan",
      person: {
        health_notice: {
          acknowledge: true,
          text_version: HEALTH_NOTICE_TEXT_VERSION,
          adult_confirmed: true,
        },
        sex: "male",
        body_weight_kg: 80,
        age_years: 30,
      },
      training,
    },
  });
  if (!saved.ok) throw new Error(`profile: ${JSON.stringify(saved.error)}`);
  if (built) {
    const own = await service.buildPlanProposal({ request_id: rid() });
    if (!own.ok) throw new Error(`build: ${JSON.stringify(own.error)}`);
  } else {
    const asked = await service.requestPlanProposal({ request_id: rid() });
    if (!asked.ok) throw new Error(`request: ${JSON.stringify(asked.error)}`);
    const brief = (await service.getBrief({})) as OnboardingBrief;
    const picks = (brief.week_plan?.sessions ?? []).flatMap((s) =>
      s.slots.flatMap((x) =>
        x.candidates.length
          ? [{ slot_id: x.slot_id, exercise_id: x.candidates[0]!.exercise_id }]
          : [],
      ),
    );
    const done = await service.submitPlanProposal({
      request_id: rid(),
      name: "Arnold-Plan",
      origin: "ai_proposal",
      sessions: [],
      picks,
    });
    if (!done.ok) throw new Error(`submit: ${JSON.stringify(done.error)}`);
  }

  const state = () => service.getOnboardingState({});
  /** One `update_plan_draft` call against the current revision. */
  const edit = async (edits: PlanEdit[]) => {
    const plan = (await state()).plan!;
    return runtime.plans.updatePlanDraft({
      request_id: rid(),
      plan_version_id: plan.plan_version_id,
      expected_row_revision: plan.row_revision,
      edits,
    });
  };
  return { runtime, service, state, edit };
}
