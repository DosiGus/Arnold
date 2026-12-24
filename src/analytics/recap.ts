/**
 * Rückblick nach dem Training: which workout is "the new one", and what is
 * worth saying about it (UX-006).
 *
 * Pure, reads only. Nothing is calculated that the engine does not already
 * deliver: records come from `HomeAnalytics`, the suggestion from the
 * progression the server put into its proposals, the weekly goal from the
 * streak. This module only selects. Whether the user has seen the recap is
 * not known here (it is a stored receipt, see `src/server/workout/recap.ts`).
 */
import {
  isStrengthWorkout,
  type ArnoldDataset,
} from "../shared/arnold-schema-v1.js";
import type { ArnoldLoadBasis } from "../shared/arnold-schema-v1.js";
import type { HomeAnalytics } from "./home.js";
import { paceSecondsPerKm } from "./running/metrics/run.js";
import { RUN_TYPE_NAMES } from "./running/catalog.js";
import { addDays, compareDate, weekStart } from "./period.js";

/** A workout older than this is not "new" any more. */
export const RECAP_MAX_AGE_DAYS = 7;
const MAX_RECORDS = 3;

export type RecapRecord = Readonly<{
  exercise_id: string;
  exercise_name: string;
  metric: "max_load" | "max_reps_at_load" | "max_reps_bodyweight";
  value: number;
  previous_value: number;
  load_kg: number | null;
  reps: number | null;
  load_basis: ArnoldLoadBasis;
}>;

export type RecapSuggestion = Readonly<{
  exercise_id: string;
  exercise_name: string;
  decision: "increase" | "more_reps" | "reduce";
  load_basis: ArnoldLoadBasis;
  next_load_kg: number | null;
  last_load_kg: number | null;
  next_reps: number;
  last_reps: number;
  /** The set that changes (1 based, per side); absent: the first one. */
  set_number?: number;
}>;

/**
 * What the engine knows about the new workout; the presenter adds its title
 * and counts. Structurally the same as the fields of the dashboard contract.
 */
export type RecapCore = Readonly<{
  workout_id: string;
  date: string;
  records: RecapRecord[];
  week_goal: { goal: number; training_days: number } | null;
  suggestion: RecapSuggestion | null;
  next_session_id: string | null;
}>;

/** The part of the server's session proposal the recap reads. */
export type RecapProposal = Readonly<{
  session_id: string;
  exercises: readonly Readonly<{
    exercise_id: string;
    exercise_name: string;
    source: string;
    conventions: { load_basis: ArnoldLoadBasis };
    sets: readonly { reps: number; load_kg: number | null; side?: string }[];
    progression?: Readonly<{
      decision: "increase" | "more_reps" | "top_reached" | "reduce";
      /** The training the recommendation is built on. */
      last_date?: string;
      last_sets: readonly { reps: number; load_kg: number | null }[];
    }>;
  }>[];
}>;

/** The most recent completed strength workout, if it is recent enough. */
export function newestWorkout(
  dataset: Pick<ArnoldDataset, "workouts">,
  referenceDate: string | null,
  maxAgeDays = RECAP_MAX_AGE_DAYS,
) {
  if (referenceDate === null) return null;
  const oldest = addDays(referenceDate, -maxAgeDays);
  const latest = dataset.workouts
    .filter(
      (w) =>
        w.status === "completed" &&
        isStrengthWorkout(w) &&
        compareDate(w.workout_date_local, referenceDate) <= 0 &&
        compareDate(w.workout_date_local, oldest) >= 0,
    )
    .sort(
      (a, b) =>
        compareDate(a.workout_date_local, b.workout_date_local) ||
        (a.created_at_utc < b.created_at_utc ? -1 : 1) ||
        (a.workout_id < b.workout_id ? -1 : 1),
    )
    .at(-1);
  return latest ?? null;
}

/** What the engine knows about a new run; unknown values are null. */
export type RunRecapCore = Readonly<{
  workout_id: string;
  date: string;
  title: string;
  from_watch: boolean;
  distance_m: number | null;
  duration_s: number | null;
  pace_s_per_km: number | null;
}>;

type Ordered = Readonly<{
  workout_date_local: string;
  created_at_utc: string;
  workout_id: string;
}>;
const compareOrder = (a: Ordered, b: Ordered) =>
  compareDate(a.workout_date_local, b.workout_date_local) ||
  (a.created_at_utc === b.created_at_utc
    ? 0
    : a.created_at_utc < b.created_at_utc
      ? -1
      : 1) ||
  (a.workout_id < b.workout_id ? -1 : a.workout_id > b.workout_id ? 1 : 0);

/**
 * A completed run as the recap needs it. The dashboard dataset holds strength
 * training only, so the server's loader reads these from the raw rows and
 * carries them next to it (like the score inputs).
 */
export type RunRecapInput = Readonly<{
  workout_id: string;
  workout_date_local: string;
  created_at_utc: string;
  title: string;
  from_watch: boolean;
  distance_m: number | null;
  timer_s: number | null;
}>;

type RunSource = Readonly<{
  runRecapInputs?: readonly RunRecapInput[];
  runs?: ArnoldDataset["runs"];
}> &
  Pick<ArnoldDataset, "workouts">;

/** Completed runs of a dataset that still contains its runs. */
export function runRecapInputsOf(
  dataset: Pick<ArnoldDataset, "workouts" | "runs">,
): RunRecapInput[] {
  const runs = new Map((dataset.runs ?? []).map((r) => [r.workout_id, r]));
  return dataset.workouts.flatMap((w) => {
    const run = runs.get(w.workout_id);
    if (w.status !== "completed" || w.activity_type !== "run" || !run)
      return [];
    return [
      {
        workout_id: w.workout_id,
        workout_date_local: w.workout_date_local,
        created_at_utc: w.created_at_utc,
        title: w.session_name_snapshot?.trim() || RUN_TYPE_NAMES[run.run_type],
        from_watch: !!w.client_session_id,
        distance_m: run.distance_m,
        timer_s: run.timer_s,
      },
    ];
  });
}

const inputsOf = (d: RunSource): readonly RunRecapInput[] =>
  d.runRecapInputs ?? (d.runs ? runRecapInputsOf({ ...d, runs: d.runs }) : []);

/** The most recent completed run, if it is recent enough (UX-014). */
export function newestRun(
  dataset: RunSource,
  referenceDate: string | null,
  maxAgeDays = RECAP_MAX_AGE_DAYS,
) {
  if (referenceDate === null) return null;
  const oldest = addDays(referenceDate, -maxAgeDays);
  return (
    [...inputsOf(dataset)]
      .filter(
        (r) =>
          compareDate(r.workout_date_local, referenceDate) <= 0 &&
          compareDate(r.workout_date_local, oldest) >= 0,
      )
      .sort(compareOrder)
      .at(-1) ?? null
  );
}

/**
 * Which kind of workout the recap is about: with a new strength workout and a
 * new run, the younger one. The other one gets no receipt, so it stays unseen.
 */
export function recapKind(
  dataset: RunSource,
  referenceDate: string | null,
): "strength" | "run" | null {
  const strength = newestWorkout(dataset, referenceDate);
  const run = newestRun(dataset, referenceDate);
  if (strength && run)
    return compareOrder(run, strength) > 0 ? "run" : "strength";
  return run ? "run" : strength ? "strength" : null;
}

/** Distance, duration and pace of the newest run; only what is stored. */
export function computeRunRecap(
  dataset: RunSource,
  referenceDate: string | null,
): RunRecapCore | null {
  const run = newestRun(dataset, referenceDate);
  if (!run) return null;
  return {
    workout_id: run.workout_id,
    date: run.workout_date_local,
    title: run.title,
    from_watch: run.from_watch,
    distance_m:
      run.distance_m !== null && run.distance_m > 0 ? run.distance_m : null,
    duration_s: run.timer_s !== null && run.timer_s > 0 ? run.timer_s : null,
    pace_s_per_km: paceSecondsPerKm(run.timer_s, run.distance_m).value,
  };
}

const DECISION_RANK = { increase: 0, reduce: 1, more_reps: 2 } as const;

/**
 * The first set whose weight or repetitions differ from last time, with both
 * values; null when the proposal repeats last time set for set.
 */
function changedSet(
  next: RecapProposal["exercises"][number]["sets"],
  last: readonly { reps: number; load_kg: number | null }[],
) {
  const index = next.findIndex((set, i) => {
    const before = last[i];
    return (
      before !== undefined &&
      (set.reps !== before.reps || set.load_kg !== before.load_kg)
    );
  });
  if (index < 0) return null;
  const set = next[index]!;
  // With one side at a time, both sides of a set share its number.
  const number = next
    .slice(0, index + 1)
    .filter((s) => s.side === set.side).length;
  return {
    next_load_kg: set.load_kg,
    last_load_kg: last[index]!.load_kg,
    next_reps: set.reps,
    last_reps: last[index]!.reps,
    ...(number > 1 ? { set_number: number } : {}),
  };
}

export function computeRecap(
  dataset: Pick<ArnoldDataset, "workouts" | "sets" | "exercises">,
  home: Pick<HomeAnalytics, "records" | "streak">,
  proposals: readonly RecapProposal[],
  referenceDate: string | null,
): RecapCore | null {
  const workout = newestWorkout(dataset, referenceDate);
  if (!workout) return null;
  const name = (exerciseId: string) =>
    dataset.exercises.find((e) => e.exercise_id === exerciseId)?.name_de;

  const records: RecapRecord[] = [];
  for (const r of home.records) {
    if (r.workout_id !== workout.workout_id) continue;
    const exercise_name = name(r.exercise_id);
    if (!exercise_name) continue;
    records.push({
      exercise_id: r.exercise_id,
      exercise_name,
      metric: r.metric,
      value: r.value,
      previous_value: r.previous_value,
      load_kg: r.load_kg,
      reps: r.reps,
      load_basis: r.load_basis,
    });
  }

  // The goal counts as reached by this workout when the week met it with it
  // and would not have without it.
  const week = home.streak.weeks.find(
    (w) => w.week_start === weekStart(workout.workout_date_local),
  );
  const goal = home.streak.weekly_goal;
  let week_goal: RecapCore["week_goal"] = null;
  if (goal !== null && week?.goal_met && week.training_days >= goal) {
    const sameDayOther = dataset.workouts.some(
      (w) =>
        w.workout_id !== workout.workout_id &&
        w.status === "completed" &&
        isStrengthWorkout(w) &&
        w.workout_date_local === workout.workout_date_local,
    );
    const before = week.training_days - (sameDayOther ? 0 : 1);
    if (before < goal) week_goal = { goal, training_days: week.training_days };
  }

  const trained = new Set(
    dataset.sets
      .filter(
        (s) =>
          s.workout_id === workout.workout_id &&
          s.status === "active" &&
          s.set_type === "working",
      )
      .map((s) => s.exercise_id),
  );
  // An exercise planned twice for different ranges: only the position this
  // training belongs to has something new to say.
  const builtOn = new Set(
    proposals.flatMap((p) =>
      p.exercises
        .filter((e) => e.progression?.last_date === workout.workout_date_local)
        .map((e) => e.exercise_id),
    ),
  );
  let suggestion: RecapCore["suggestion"] = null;
  let next_session_id: string | null = null;
  let best = Infinity;
  for (const proposal of proposals)
    for (const exercise of proposal.exercises) {
      const p = exercise.progression;
      if (
        exercise.source !== "progression" ||
        !p ||
        p.decision === "top_reached" ||
        !trained.has(exercise.exercise_id) ||
        (builtOn.has(exercise.exercise_id) &&
          p.last_date !== workout.workout_date_local)
      )
        continue;
      const rank = DECISION_RANK[p.decision];
      if (rank >= best) continue;
      // Nothing new to say: another exercise may still have something.
      const change = changedSet(exercise.sets, p.last_sets);
      if (!change) continue;
      best = rank;
      next_session_id = proposal.session_id;
      suggestion = {
        exercise_id: exercise.exercise_id,
        exercise_name: exercise.exercise_name,
        decision: p.decision,
        load_basis: exercise.conventions.load_basis,
        ...change,
      };
    }

  return {
    workout_id: workout.workout_id,
    date: workout.workout_date_local,
    records: records.slice(0, MAX_RECORDS),
    week_goal,
    suggestion,
    next_session_id,
  };
}
