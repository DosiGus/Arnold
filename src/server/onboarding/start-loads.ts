/**
 * Start weights in the plan a setup proposes.
 *
 * The chat model builds the plan (days, exercises, sets, reps) and leaves
 * weights it was not told empty. Before the draft is stored, Arnold fills
 * those from its own estimate (`src/analytics/start-load.ts`), so the first
 * training does not open with "Gewicht fehlt" on every exercise. A weight the
 * model was given stays exactly as it is; an exercise Arnold cannot estimate
 * stays empty and is asked for in the card.
 */
import {
  canEstimateStartLoad,
  cappedPullUpReps,
  estimateStartLoad,
  startLoadFloor,
  type StartLoadInput,
  type StartLoadLevel,
} from "../../analytics/start-load.js";
import type { ArnoldExercise } from "../../shared/arnold-schema-v1.js";
import type { OnboardingProfile } from "../../shared/onboarding-contract.js";
import type {
  TrainingPlanVersion,
  TrainingSessionInput,
} from "../../shared/plan-contract.js";

type Targets = {
  exercise_id: string;
  rep_min?: number | null;
  rep_max?: number | null;
  target_load_basis?: string | null;
};

/** What the estimate runs on, or null when Arnold estimates nothing here. */
function inputFor(
  profile: OnboardingProfile,
  exercise: ArnoldExercise | undefined,
  targets: Targets,
  level: StartLoadLevel,
): StartLoadInput | null {
  if (!exercise || !canEstimateStartLoad(exercise.exercise_id)) return null;
  // Bodyweight, or bodyweight with optional added weight: nothing to estimate.
  if (
    exercise.default_load_basis === "bodyweight_only" ||
    exercise.default_load_basis === "added"
  )
    return null;
  // The table is in the exercise's own load basis; a plan item that weighs
  // the exercise differently is left to the user.
  if (
    targets.target_load_basis &&
    targets.target_load_basis !== exercise.default_load_basis
  )
    return null;
  return {
    exercise_id: exercise.exercise_id,
    reps: targets.rep_max ?? targets.rep_min ?? null,
    sex: profile.person.sex ?? null,
    body_weight_kg: profile.person.body_weight_kg ?? null,
    age_years: profile.person.age_years ?? null,
    experience: profile.training.experience,
    known: profile.training.known_loads ?? {},
    pause: profile.training.strength_background?.pause ?? null,
    level,
  };
}

/** The estimate for one planned exercise, or null when Arnold has none. */
function estimateFor(
  profile: OnboardingProfile,
  exercise: ArnoldExercise | undefined,
  targets: Targets,
  level: StartLoadLevel,
): number | null {
  const input = inputFor(profile, exercise, targets, level);
  return input && estimateStartLoad(input);
}

/**
 * The equipment's lightest weight when a position has no weight because the
 * answers give less than that; null otherwise. The card says so instead of
 * leaving an unexplained gap.
 */
export function loadFloorFor(
  profile: OnboardingProfile,
  exercise: ArnoldExercise | undefined,
  targets: Targets,
): number | null {
  const input = inputFor(profile, exercise, targets, "normal");
  return input && startLoadFloor(input);
}

/**
 * Arnold's start weight for one position (the "normal" level), or null when
 * Arnold has none: bodyweight, optional added weight, an exercise without a
 * table, or a position weighed differently from its exercise. Used by the plan
 * service when the setup's draft is edited (OBP-005).
 */
export function startLoadFor(
  profile: OnboardingProfile,
  exercise: ArnoldExercise | undefined,
  targets: Targets,
): number | null {
  return estimateFor(profile, exercise, targets, "normal");
}

/**
 * The proposal's sessions with every missing, estimable weight filled in, and
 * pull-up repetitions capped at the user's own maximum where `cap` says the
 * repetitions are Arnold's (never for a plan or numbers the user brought).
 */
export function withStartLoads(
  sessions: readonly TrainingSessionInput[],
  profile: OnboardingProfile,
  catalog: readonly ArnoldExercise[],
  cap: (exercise: TrainingSessionInput["exercises"][number]) => boolean = () =>
    true,
): TrainingSessionInput[] {
  const byId = new Map(catalog.map((e) => [e.exercise_id, e]));
  return sessions.map((session) => ({
    ...session,
    exercises: session.exercises.map((planned) => {
      const exercise = {
        ...planned,
        ...(cap(planned)
          ? cappedPullUpReps(planned, profile.training.known_pull_up)
          : null),
      };
      if (exercise.target_load_kg != null) return exercise;
      const kg = estimateFor(
        profile,
        byId.get(exercise.exercise_id),
        exercise,
        "normal",
      );
      return kg === null ? exercise : { ...exercise, target_load_kg: kg };
    }),
  }));
}

/**
 * The three levels of the "Startgewichte" switch, per position whose stored
 * weight is the one Arnold fills in (`startLoadFor`), i.e. still Arnold's
 * estimate. A weight the user set, confirmed (018) or cleared has no entry
 * (OBP-005).
 */
export function loadEstimates(
  plan: TrainingPlanVersion | null,
  profile: OnboardingProfile,
  catalog: readonly ArnoldExercise[],
) {
  if (!plan) return [];
  const byId = new Map(catalog.map((e) => [e.exercise_id, e]));
  return plan.sessions.flatMap((session) =>
    session.exercises.flatMap((item) => {
      const exercise = byId.get(item.exercise_id);
      const at = (level: StartLoadLevel) =>
        estimateFor(profile, exercise, item, level);
      const normal = at("normal");
      // Below the equipment's lightest there is no lighter level.
      const lighter = at("lighter") ?? normal;
      const heavier = at("heavier");
      // Only the figure Arnold fills in counts as estimated: a step up or
      // down from it is the user's own weight ("≈" would be wrong there).
      return lighter !== null &&
        normal !== null &&
        heavier !== null &&
        !item.load_confirmed &&
        item.target_load_kg === normal
        ? [{ plan_item_id: item.plan_item_id, lighter, normal, heavier }]
        : [];
    }),
  );
}
