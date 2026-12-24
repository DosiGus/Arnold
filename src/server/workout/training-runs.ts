/**
 * The runs next to the strength view. The dashboard's dataset holds strength
 * training only (RUN-003); the offers also judge planned and done runs, so the
 * loader hands them over beside it. The field is not enumerable, like
 * `weekLoadExtras`: the strength readers see the dataset as before.
 */
import { isRunWorkout } from "../../shared/arnold-schema-v1.js";
import type { ArnoldDataset } from "../../shared/arnold-schema-v1.js";

export type TrainingRuns = Pick<ArnoldDataset, "runs" | "planRunSessions"> &
  Readonly<{ workouts: ArnoldDataset["workouts"] }>;

export type DatasetWithTrainingRuns = ArnoldDataset &
  Readonly<{ trainingRuns?: TrainingRuns }>;

/** From the complete dataset. */
export const trainingRunsOf = (dataset: ArnoldDataset): TrainingRuns => ({
  workouts: dataset.workouts.filter(isRunWorkout),
  runs: dataset.runs ?? [],
  planRunSessions: dataset.planRunSessions ?? [],
});

/** Strength and runs together; a dataset that carries none stays as it is. */
export function withTrainingRuns(
  dataset: DatasetWithTrainingRuns,
): ArnoldDataset {
  const carried = dataset.trainingRuns;
  if (!carried) return dataset;
  return {
    ...dataset,
    workouts: [
      ...dataset.workouts.filter((w) => !isRunWorkout(w)),
      ...carried.workouts,
    ],
    runs: carried.runs,
    planRunSessions: carried.planRunSessions,
  };
}
