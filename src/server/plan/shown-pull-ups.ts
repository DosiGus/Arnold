/**
 * Whether the user already does pull-ups in training. One answer for the new
 * plan, the setup's proposal and the swap suggestions: a logged set of at
 * least three repetitions, or, where no pull-up was logged at all, pull-ups
 * in the active routine the user trains by.
 */
import type { ArnoldDataset } from "../../shared/arnold-schema-v1.js";
import {
  FREE_PULL_UPS,
  type ShownPullUps,
} from "../../analytics/start-load.js";

const SHOWN_REPS = 3;

export function shownPullUps(
  data: Pick<ArnoldDataset, "plans" | "planItems" | "sets" | "workouts">,
): ShownPullUps | null {
  const dropped = new Set(
    data.workouts
      .filter((w) => w.status === "cancelled" || w.status === "voided")
      .map((w) => w.workout_id),
  );
  const logged = data.sets.filter(
    (s) =>
      s.status === "active" &&
      FREE_PULL_UPS.has(s.exercise_id) &&
      !dropped.has(s.workout_id),
  );
  if (logged.length) {
    const reps = Math.max(...logged.map((s) => s.reps));
    return reps >= SHOWN_REPS ? { reps } : null;
  }
  const active = data.plans.find((p) => p.status === "active");
  if (
    !active ||
    !data.planItems.some(
      (i) =>
        i.plan_version_id === active.plan_version_id &&
        i.status === "active" &&
        FREE_PULL_UPS.has(i.exercise_id),
    )
  )
    return null;
  const routine = new Set(
    data.plans
      .filter((p) => p.plan_family_id === active.plan_family_id)
      .map((p) => p.plan_version_id),
  );
  return data.workouts.some(
    (w) =>
      w.status === "completed" &&
      w.plan_version_id !== null &&
      routine.has(w.plan_version_id),
  )
    ? { reps: SHOWN_REPS }
    : null;
}
