import type { ArnoldDataset } from "../../shared/arnold-schema-v1.js";
import type { ExerciseNextTraining } from "../../shared/arnold-view.js";
import { proposeActivePlan } from "./proposal.js";

/**
 * Arnold's recommendation for the next training of one exercise, for the
 * exercise progress. The same proposal as `get_next_workout`: whoever asks
 * about a plateau must not have to call a second tool to learn the weight, or
 * the chat makes one up. Only real recommendations; without one the list is
 * empty. `dataset` is the training view (a running adjustment applies).
 */
export function nextTrainingOf(
  dataset: ArnoldDataset,
  exerciseId: string,
): ExerciseNextTraining[] {
  return proposeActivePlan(dataset).flatMap((session) =>
    session.exercises.flatMap(
      ({ exercise_id, conventions, sets, progression }) =>
        exercise_id === exerciseId && progression
          ? [
              {
                session_id: session.session_id,
                session_name: session.session_name,
                load_basis: conventions.load_basis,
                sets: sets.map(({ reps, load_kg, side }) => ({
                  reps,
                  load_kg,
                  side,
                })),
                progression: {
                  decision: progression.decision,
                  reason: progression.reason,
                  change_kg: progression.change_kg,
                  stalled_sessions: progression.stalled_sessions,
                },
              },
            ]
          : [],
    ),
  );
}
