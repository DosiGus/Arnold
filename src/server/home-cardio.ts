/**
 * Own cardio as the start screen reads it (src/analytics/home.ts): the units
 * of the plan that applies now and what was done. Rows turned into plain
 * facts; which unit is due today is decided in the engine.
 */
import type { HomeCardio, HomeRunInputs } from "../analytics/home.js";
import {
  isCardioWorkout,
  type ArnoldDataset,
} from "../shared/arnold-schema-v1.js";
import { CARDIO_AFTER_STRENGTH } from "../shared/watch-contract.js";
import { homeRunsOf } from "./run/home-days.js";

function homeCardioOf(data: ArnoldDataset): HomeCardio | null {
  const active = data.plans.find((p) => p.status === "active");
  const results = new Map(
    (data.cardioResults ?? []).map((r) => [r.workout_id, r]),
  );
  const units = (data.planCardioSessions ?? [])
    .filter(
      (s) =>
        s.plan_version_id === active?.plan_version_id && s.status === "active",
    )
    .sort((a, b) => a.session_order - b.session_order)
    .map((s) => ({
      plan_version_id: s.plan_version_id,
      session_id: s.session_id,
      name: s.session_name,
      weekday: s.preferred_weekday ?? null,
      minutes: s.minutes,
      intensity: s.intensity,
      modality: s.modality,
    }));
  const done = data.workouts
    .filter((w) => isCardioWorkout(w) && w.status === "completed")
    .map((w) => ({
      workout_id: w.workout_id,
      date: w.workout_date_local,
      session_id: w.session_id,
      name: w.session_name_snapshot?.trim() || "Cardio",
      minutes: results.get(w.workout_id)?.minutes ?? null,
      // Ridden after the weights, on top of what the plan names.
      extra: w.session_name_snapshot === CARDIO_AFTER_STRENGTH,
    }));
  return units.length || done.length ? { units, done } : null;
}

/** Runs and own cardio of one user, from the complete dataset. */
export function homeDaysOf(data: ArnoldDataset): HomeRunInputs {
  const cardio = homeCardioOf(data);
  return { ...homeRunsOf(data), ...(cardio ? { own_cardio: cardio } : {}) };
}
