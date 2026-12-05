/**
 * Rückblick for the overview: the engine's selection (`src/analytics/recap.ts`)
 * plus the "seen" receipt (UX-006).
 *
 * The recap is shown only when there is a real new workout and its receipt
 * does not exist. If the receipt cannot be read, nothing is shown: once too
 * little beats showing it every time.
 */
import {
  computeRecap,
  computeRunRecap,
  recapKind,
} from "../../analytics/recap.js";
import type { ArnoldDashboardView } from "../../shared/arnold-view.js";
import type { ArnoldDataset } from "../../shared/arnold-schema-v1.js";
import type { DatasetWithRunDays } from "../../analytics/activity.js";
import { addDays, compareDate, weekStart } from "../../analytics/period.js";
import {
  doneStrengthMinutes,
  plannedRpeOf,
  weekLoad,
  weekLoadExtrasOf,
  type WeekLoadExtras,
} from "../../analytics/planner/week-load.js";
import type { SessionLoadInput } from "../../analytics/planner/types.js";
import { isStrengthWorkout } from "../../shared/arnold-schema-v1.js";
import type { WeekLoadView } from "../../shared/recap-contract.js";
import type { ArnoldDataSource } from "../arnold-source.js";
import type { PlannerRoute } from "../planner-config.js";
import { restHintFor } from "./rest-review.js";
import { reviewOffersFor } from "./review-offers.js";

/** A dataset that may carry the week-load extras (W6-03b). */
export type DatasetWithWeekLoadExtras = Readonly<{
  weekLoadExtras?: WeekLoadExtras;
}>;

type RecapDataset = ArnoldDataset & Pick<DatasetWithRunDays, "runRecapInputs">;
import type { ArnoldRecap } from "../../shared/recap-contract.js";
import { proposeActivePlan } from "./proposal.js";
import type { WorkoutLoggingService } from "./service.js";

export async function recapFor(
  dataset: RecapDataset,
  view: ArnoldDashboardView,
  referenceDate: string,
  logging: Pick<WorkoutLoggingService, "isRecapSeen"> | undefined,
): Promise<ArnoldRecap | null> {
  if (!logging || view.state !== "ready") return null;
  const kind = recapKind(dataset, referenceDate);
  if (kind === null) return null;
  if (kind === "run") return runRecapFor(dataset, referenceDate, logging);
  const core = computeRecap(
    dataset,
    view.home,
    proposeActivePlan(dataset),
    referenceDate,
  );
  if (!core) return null;
  const summary = view.recent_workouts.find(
    (w) => w.workout_id === core.workout_id,
  );
  if (!summary) return null;
  try {
    if (await logging.isRecapSeen(core.workout_id)) return null;
  } catch {
    return null;
  }
  return {
    ...core,
    title: summary.title,
    from_watch: summary.from_watch,
    exercise_count: summary.exercise_count,
    working_set_count: summary.working_set_count,
  };
}

async function runRecapFor(
  dataset: RecapDataset,
  referenceDate: string,
  logging: Pick<WorkoutLoggingService, "isRecapSeen">,
): Promise<ArnoldRecap | null> {
  const core = computeRunRecap(dataset, referenceDate);
  if (!core) return null;
  try {
    if (await logging.isRecapSeen(core.workout_id)) return null;
  } catch {
    return null;
  }
  return {
    kind: "run",
    workout_id: core.workout_id,
    date: core.date,
    title: core.title,
    from_watch: core.from_watch,
    exercise_count: 0,
    working_set_count: 0,
    records: [],
    week_goal: null,
    suggestion: null,
    next_session_id: null,
    run: {
      distance_m: core.distance_m,
      duration_s: core.duration_s,
      pace_s_per_km: core.pace_s_per_km,
    },
  };
}

/** The view with its recap; the recap never makes the overview fail. */
export async function withRecap(
  dataset: RecapDataset,
  view: ArnoldDashboardView,
  referenceDate: string,
  logging: Pick<WorkoutLoggingService, "isRecapSeen"> | undefined,
): Promise<ArnoldDashboardView> {
  try {
    return {
      ...view,
      recap: await recapFor(dataset, view, referenceDate, logging),
    };
  } catch {
    return { ...view, recap: null };
  }
}

/* ------------------------------------------------ ARN-WP, W6-03 (route v2) */

/** Completed weeks before the current one that feed `low_weeks_in_row`. */
const PREVIOUS_WEEKS = 4;

const medianOf = (values: readonly number[]): number | null => {
  if (!values.length) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
};

/** The reference load of the plan that applies. */
function scaffoldOf(dataset: ArnoldDataset) {
  const scaffold = dataset.plans.find(
    (p) => p.status === "active",
  )?.week_scaffold;
  return scaffold?.kind === "planned"
    ? {
        reference_load_au: scaffold.reference_load_au,
      }
    : null;
}

/**
 * Load of the calendar week of `referenceDate` against the reference from the
 * plan's scaffold (F82). Completed strength trainings, runs (recorded RPE,
 * else planned by run type), own cardio (session RPE, else planned by
 * intensity, AB-60) and mobility (0 AU). The extras travel with the dataset
 * (`weekLoadExtras`) or are read from a raw one. Absent without a reference
 * or without a known load. Pure; the hint stands as long as the week does
 * (4.10 Nr. 7).
 */
export function weekLoadFor(
  dataset: ArnoldDataset &
    Pick<DatasetWithRunDays, "runScoreInputs"> &
    DatasetWithWeekLoadExtras,
  referenceDate: string,
): WeekLoadView | undefined {
  const scaffold = scaffoldOf(dataset);
  if (!scaffold || scaffold.reference_load_au === null) return undefined;
  const thisWeek = weekStart(referenceDate);
  const from = addDays(thisWeek, -7 * PREVIOUS_WEEKS);
  const inRange = (date: string) =>
    compareDate(date, from) >= 0 && compareDate(date, referenceDate) <= 0;
  const sessions: SessionLoadInput[] = [];
  for (const w of dataset.workouts) {
    if (
      w.status !== "completed" ||
      !isStrengthWorkout(w) ||
      !inRange(w.workout_date_local)
    )
      continue;
    const sets = dataset.sets.filter(
      (s) =>
        s.workout_id === w.workout_id &&
        s.status === "active" &&
        s.set_type !== "warmup",
    );
    const { minutes, minutes_source } = doneStrengthMinutes({
      sets: sets.map((s) => ({
        exercise_order: s.exercise_order,
        started_at_utc: s.started_at_utc ?? null,
        ended_at_utc: s.ended_at_utc ?? null,
      })),
      started_at_utc: w.started_at_utc,
      ended_at_utc: w.ended_at_utc,
    });
    sessions.push({
      date_local: w.workout_date_local,
      kind: "strength",
      status: "done",
      minutes,
      minutes_source,
      session_rpe: w.session_rpe ?? null,
      run_rpe: null,
      median_rir: medianOf(
        sets.flatMap((s) => (s.rir === null ? [] : [s.rir])),
      ),
      planned_rpe: plannedRpeOf("strength", {}),
    });
  }
  const extras = dataset.weekLoadExtras ?? weekLoadExtrasOf(dataset);
  const runRpe = new Map(extras.run_rpe.map((r) => [r.workout_id, r.rpe]));
  for (const run of dataset.runScoreInputs ?? []) {
    if (!inRange(run.date)) continue;
    sessions.push({
      date_local: run.date,
      kind: "run",
      status: "done",
      minutes: run.duration_s === null ? null : run.duration_s / 60,
      minutes_source: run.duration_s === null ? null : "duration",
      session_rpe: null,
      run_rpe: runRpe.get(run.workout_id) ?? null,
      median_rir: null,
      planned_rpe: plannedRpeOf("run", { run_type: run.run_type }),
    });
  }
  for (const c of extras.cardio) {
    if (!inRange(c.date_local)) continue;
    sessions.push({
      date_local: c.date_local,
      kind: "cardio",
      status: "done",
      minutes: c.minutes,
      minutes_source: c.minutes === null ? null : "duration",
      session_rpe: c.session_rpe,
      run_rpe: null,
      median_rir: null,
      planned_rpe: plannedRpeOf("cardio", {
        intensity: c.intensity ?? undefined,
      }),
    });
  }
  for (const date of extras.mobility_dates) {
    if (!inRange(date)) continue;
    sessions.push({
      date_local: date,
      kind: "mobility",
      status: "done",
      minutes: null,
      minutes_source: null,
      session_rpe: null,
      run_rpe: null,
      median_rir: null,
      planned_rpe: null,
    });
  }
  const previous_weeks_au = Array.from({ length: PREVIOUS_WEEKS }, (_, i) =>
    weekLoad({
      week_start_local: addDays(thisWeek, -7 * (i + 1)),
      sessions,
      reference_load_au: scaffold.reference_load_au,
      previous_weeks_au: [],
      already_hinted_this_week: false,
    }),
  ).map((w) => w.week_load_au);
  const load = weekLoad({
    week_start_local: thisWeek,
    sessions,
    reference_load_au: scaffold.reference_load_au,
    previous_weeks_au,
    already_hinted_this_week: false,
  });
  return load.week_load_au === null ? undefined : load;
}

/**
 * Route v2 only (W6-03): adds the week load, the rest hint and the review offers (W6-07) to the overview
 * and to its recap. Both are recomputed on every read and stored nowhere;
 * neither can make the overview fail or block anything. Route v1 returns the
 * view unchanged.
 */
export async function withReview<T extends ArnoldDashboardView>(
  dataset: ArnoldDataset &
    Pick<DatasetWithRunDays, "runScoreInputs"> &
    DatasetWithWeekLoadExtras,
  view: T,
  referenceDate: string,
  source: Pick<ArnoldDataSource, "watchRecordings"> | undefined,
  route: PlannerRoute,
  /** Reads the receipt of a declined offer; null when nothing can answer (W6-07). */
  declined?: ((offerId: string) => Promise<boolean>) | null,
): Promise<T> {
  if (route !== "v2" || view.state !== "ready") return view;
  let week_load: WeekLoadView | undefined;
  try {
    week_load = weekLoadFor(dataset, referenceDate);
  } catch {
    week_load = undefined;
  }
  const rest_hint = await restHintFor(dataset, source, referenceDate);
  const review_offers = await reviewOffersFor(
    dataset,
    referenceDate,
    source,
    declined,
  );
  const recap = view.recap
    ? {
        ...view.recap,
        ...(week_load ? { week_load } : {}),
        ...(review_offers.length && view.recap.kind !== "run"
          ? { review_offers }
          : {}),
        ...(rest_hint && view.recap.kind !== "run" ? { rest_hint } : {}),
      }
    : view.recap;
  return {
    ...view,
    ...(week_load ? { week_load } : {}),
    ...(rest_hint ? { rest_hint } : {}),
    ...(review_offers.length ? { review_offers } : {}),
    ...(recap !== undefined ? { recap } : {}),
  } as T;
}
