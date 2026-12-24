import { z } from "zod";
import {
  strengthTrainingView,
  ARNOLD_SCHEMA_ID,
  ARNOLD_SCHEMA_VERSION,
  type ArnoldDataset,
} from "../shared/arnold-schema-v1.js";
import {
  computeActivity,
  resolveRunDays,
  runTrainingDatesOf,
  type DatasetWithRunDays,
} from "./activity.js";
import { weekGoalOf } from "./adjusted-days.js";
import { prepareAnalyticsInput, type PreparedInput } from "./eligibility.js";
import { isCalendarDate } from "./period.js";
import { computePlanAdherence } from "./plans.js";
import { computeHome, type HomeAnalytics, type HomeRunInputs } from "./home.js";
import { completedRunsOf, type DatasetWithRunInputs } from "./run-records.js";
import {
  computeScores,
  scoreInputOf,
  scoreRunsOf,
  type ScoreHealthInput,
  type Scores,
} from "./scores.js";
import { computeExerciseProgress } from "./progress.js";
import { computeDataQuality } from "./quality.js";
import { computeRecords } from "./records.js";
import { computeTrends } from "./trends.js";
import {
  AnalyticsOptionsError,
  parseAnalyticsFilter,
  type AnalyticsFilterInput,
} from "./validation.js";
import { computeVolume } from "./volume.js";
import {
  ArnoldDashboardAnalyticsSchema,
  METRICS_VERSION,
  type ArnoldDashboardAnalytics,
} from "./types.js";

const optionsSchema = z
  .strictObject({
    filter: z.unknown().optional(),
    /** Anchor for "current week" and "current month"; no wall clock is read. */
    reference_date: z
      .string()
      .refine(isCalendarDate, "reference_date muss YYYY-MM-DD sein.")
      .nullish(),
    /** Training days per week the user aims for; no default is assumed. */
    weekly_goal_training_days: z.number().int().min(1).max(7).nullish(),
    progress_exercise_ids: z.array(z.string().min(1)).min(1).nullish(),
    include_series: z.boolean().optional(),
    validate: z.boolean().optional(),
  })
  .partial();

export type AnalyticsOptions = Omit<z.input<typeof optionsSchema>, "filter"> & {
  filter?: AnalyticsFilterInput;
};

/**
 * Prepares the shared per-set analysis for a dataset and a filter. Exposed so a
 * caller that needs several sections can reuse one pass over the set history.
 */
export function prepareAnalytics(
  dataset: ArnoldDataset,
  options: AnalyticsOptions = {},
): PreparedInput {
  const parsed = optionsSchema.safeParse(options);
  if (!parsed.success)
    throw new AnalyticsOptionsError(
      parsed.error.issues.map(
        (issue) => `${issue.path.join(".") || "options"}: ${issue.message}`,
      ),
    );
  return prepareAnalyticsInput(
    dataset,
    parseAnalyticsFilter(options.filter ?? {}),
    parsed.data.reference_date ?? null,
  );
}

/**
 * The single public entry point of the analytics engine.
 *
 * Pure with respect to its input: the dataset is never mutated, no clock, file
 * system or network is touched, and the same dataset with the same options always
 * produces the same object. The result is validated against its Zod schema, so
 * no `NaN`, no `Infinity` and no unlabelled unit can leave this function.
 */
export function buildArnoldDashboardAnalytics(
  dataset: ArnoldDataset,
  options: AnalyticsOptions = {},
): ArnoldDashboardAnalytics {
  const parsed = optionsSchema.safeParse(options);
  if (!parsed.success)
    throw new AnalyticsOptionsError(
      parsed.error.issues.map(
        (issue) => `${issue.path.join(".") || "options"}: ${issue.message}`,
      ),
    );
  // Completed runs count as training days (RUN-022), nothing else of them.
  const runDates = runTrainingDatesOf(dataset as DatasetWithRunDays);
  // Strength figures only: runs and planned workouts never count (RUN-003).
  dataset = strengthTrainingView(dataset);
  const filter = parseAnalyticsFilter(options.filter ?? {});
  const input = prepareAnalyticsInput(
    dataset,
    filter,
    parsed.data.reference_date ?? null,
  );
  const runs = resolveRunDays(
    input,
    runDates,
    (parsed.data.reference_date ?? null) !== null,
  );
  const result = {
    metadata: {
      metrics_version: METRICS_VERSION,
      schema_id: ARNOLD_SCHEMA_ID,
      schema_version: ARNOLD_SCHEMA_VERSION,
      tracker_id: dataset.config.tracker_id,
      file_role: dataset.config.file_role,
      period: {
        from: input.periodFrom,
        to: input.periodTo,
        weeks: input.periodWeeks.length,
        reference_date: input.referenceDate,
      },
      filter,
      week_starts_on: "monday",
      unit_mass: "kg",
      dataset_counts: {
        exercises: dataset.exercises.length,
        plans: dataset.plans.length,
        plan_items: dataset.planItems.length,
        workouts: dataset.workouts.length,
        sets: dataset.sets.length,
      },
    },
    activity: computeActivity(
      input,
      parsed.data.weekly_goal_training_days ?? null,
      runs,
    ),
    volume: computeVolume(input),
    records: computeRecords(input),
    exercise_progress: computeExerciseProgress(
      input,
      parsed.data.progress_exercise_ids ?? null,
      parsed.data.include_series ?? true,
    ),
    weekly_trends: computeTrends(input, runs),
    plan_adherence: computePlanAdherence(input),
    data_quality: computeDataQuality(input),
  };
  return parsed.data.validate === false
    ? (result as ArnoldDashboardAnalytics)
    : ArnoldDashboardAnalyticsSchema.parse(result);
}

/**
 * The start screen's figures. All history is used, no filter: a streak or a
 * record is a claim about everything the user did.
 */
export function buildHomeAnalytics(
  dataset: ArnoldDataset,
  options: {
    reference_date?: string | null;
    weekly_goal_training_days?: number | null;
    /** Planned and completed runs, for "today" and the week. */
    day_runs?: HomeRunInputs;
    /** The zone `reference_date` was read in. */
    timezone?: string | null;
  } = {},
): HomeAnalytics {
  const input = prepareAnalytics(dataset, {
    reference_date: options.reference_date ?? null,
  });
  const runs = resolveRunDays(
    input,
    runTrainingDatesOf(dataset as DatasetWithRunDays),
    (options.reference_date ?? null) !== null,
  );
  return computeHome(
    input,
    options.weekly_goal_training_days ?? null,
    runs,
    completedRunsOf(dataset as DatasetWithRunInputs),
    options.day_runs,
    options.reference_date ?? null,
    options.timezone ?? null,
  );
}

/**
 * The three scores of the overview (UX-009). All history, no filter. Runs come
 * from the dataset itself or, after the strength-only view, from the summaries
 * the loader carried along.
 */
export function buildScores(
  dataset: ArnoldDataset,
  options: {
    reference_date: string | null;
    weekly_goal_training_days: number | null;
    health: ScoreHealthInput;
  },
): Scores {
  const carried = dataset as DatasetWithRunDays;
  const own = scoreRunsOf(dataset);
  const seen = new Set(own.map((r) => r.workout_id));
  const runs = [
    ...own,
    ...(carried.runScoreInputs ?? []).filter((r) => !seen.has(r.workout_id)),
  ];
  const input = prepareAnalytics(strengthTrainingView(dataset), {
    reference_date: options.reference_date,
  });
  return computeScores(
    scoreInputOf(input, {
      reference_date: options.reference_date,
      weekly_goal: options.weekly_goal_training_days,
      week_goal: weekGoalOf(dataset, options.weekly_goal_training_days),
      runs,
      run_dates: runTrainingDatesOf(carried),
      health: options.health,
    }),
  );
}
