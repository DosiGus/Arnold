/**
 * Which exercises the watch may offer as a swap. The training on the watch has
 * no conversation, so the plan's own limits decide: nothing that loads a spared
 * area heavily, nothing the user rules out, nothing their equipment does not
 * allow. The profile comes with the scaffold of the plan; a plan without one
 * (route v1) names no limits, so nothing is left out.
 */
import type {
  ArnoldDataset,
  ArnoldExercise,
} from "../../shared/arnold-schema-v1.js";
import {
  equipmentOk,
  protectedAreasOf,
} from "../../analytics/planner/candidates.js";
import { traitsOf } from "../../analytics/planner/exercise-traits.js";
import { catalogForPlanner } from "../plan/planner-profile.js";

export function swapAllowed(
  dataset: Pick<ArnoldDataset, "plans">,
  planVersionId: string,
): (exercise: ArnoldExercise) => boolean {
  const scaffold = dataset.plans.find(
    (p) => p.plan_version_id === planVersionId,
  )?.week_scaffold;
  if (scaffold?.kind !== "planned") return () => true;
  const { profile } = scaffold;
  const areas = protectedAreasOf(profile);
  return (exercise) => {
    if (profile.avoided_exercise_ids.includes(exercise.exercise_id))
      return false;
    const [planner] = catalogForPlanner({ exercises: [exercise] });
    if (!planner) return false;
    // "mixed" does not say where this day takes place: then the equipment
    // decides nothing here.
    if (profile.environment !== "mixed" && !equipmentOk(planner, null, profile))
      return false;
    const load = traitsOf(planner).area_load;
    return !areas.some((area) => load[area]?.level === "high");
  };
}
