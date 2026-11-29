import { isStrengthWorkout } from "../../shared/arnold-schema-v1.js";
import type { ArnoldDataset } from "../../shared/arnold-schema-v1.js";
import {
  strengthAdvice,
  type StrengthAdvice,
} from "../../analytics/strength-advice.js";
import { proposeActivePlan } from "./proposal.js";

/** Older than this, the last training says nothing about fatigue today. */
export const ADVICE_STALE_DAYS = 14;

const DAY_MS = 86_400_000;

/**
 * Arnold's advice on the active strength plan (lighter week, one more set),
 * from the stored data. Pass the dataset as stored, NOT the training view:
 * the advice is about the normal plan, also while an adjustment applies.
 *
 * Null when there is nothing to judge: no active plan, no completed strength
 * training, or the last one is more than two weeks ago. That cut is coarse on
 * purpose (it compares with the server clock, give or take a day) and is the
 * only use of the clock; every other day is a local training day.
 */
export function strengthAdviceFor(
  dataset: ArnoldDataset,
  now: Date,
): StrengthAdvice | null {
  const active = dataset.plans.find((p) => p.status === "active");
  if (!active) return null;
  const days = dataset.workouts
    .filter((w) => w.status === "completed" && isStrengthWorkout(w))
    .map((w) => w.workout_date_local)
    .sort();
  const asOf = days.at(-1);
  if (!asOf) return null;
  if (
    now.getTime() - Date.parse(`${asOf}T00:00:00Z`) >
    ADVICE_STALE_DAYS * DAY_MS
  )
    return null;

  const exercises = new Map(dataset.exercises.map((e) => [e.exercise_id, e]));
  const items = new Map(dataset.planItems.map((i) => [i.plan_item_id, i]));
  return strengthAdvice({
    as_of: asOf,
    exercises: proposeActivePlan(dataset).flatMap((session) =>
      session.exercises.flatMap((e) =>
        e.plan_item_id === null
          ? []
          : [
              {
                plan_item_id: e.plan_item_id,
                exercise_id: e.exercise_id,
                exercise_name: e.exercise_name,
                muscle_group:
                  exercises.get(e.exercise_id)?.primary_muscle || null,
                target_sets: items.get(e.plan_item_id)?.target_sets ?? null,
                last_date: e.last_date,
                progression: e.progression ?? null,
              },
            ],
      ),
    ),
    lighter_weeks: (dataset.planAdjustments ?? [])
      .filter((a) => a.lighter === true)
      .map((a) => ({
        status: a.status,
        end_date_local: a.end_date_local,
      })),
  });
}
