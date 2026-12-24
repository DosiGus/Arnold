/**
 * The figures of the start screen: streak, year, strength, muscle groups,
 * records and goals.
 *
 * Pure like the rest of the engine. Everything is computed from completed
 * workouts and calendar dates as written (`workout_date_local`); no clock is
 * read, the reference date comes in from the caller.
 */
import {
  isStrengthWorkout,
  type ArnoldLoadBasis,
} from "../shared/arnold-schema-v1.js";
import { adjustedDaysOf, weekGoalOf } from "./adjusted-days.js";
import { weekActivity, weekStreak, type RunDays } from "./activity.js";
import type { PreparedInput } from "./eligibility.js";
import { goalProgress, type GoalProgress } from "./goals.js";
import {
  addDays,
  compareDate,
  isSingleDayAdjustment,
  localDateOf,
  monthKey,
  weekStart,
} from "./period.js";
import { computeRecords } from "./records.js";
import { computeRunRecords, type RunRecord } from "./run-records.js";
import { scheduledSession, type StrengthSchedule } from "./schedule.js";
import type { RunInput } from "./running/metrics/index.js";
import { round } from "./validation.js";
import type { PersonalRecord } from "./types.js";

/** Weeks shown in the streak strip, the current one included. */
export const STREAK_STRIP_WEEKS = 8;
/** Window of the per-muscle-group strength change. */
export const MUSCLE_GAIN_WINDOW_DAYS = 56;
/** Window of the per-muscle-group sets per week. */
export const MUSCLE_SETS_WINDOW_DAYS = 28;
/** Label for exercises without a usable muscle group. */
export const OTHER_MUSCLE_GROUP = "Sonstiges";

export type HomeStreakWeek = Readonly<{
  week_start: string;
  training_days: number;
  goal_met: boolean;
  is_current_week: boolean;
}>;

export type HomeStreak = Readonly<{
  /** Training days per week that make a week count; null without a plan. */
  weekly_goal: number | null;
  current: number | null;
  longest: number | null;
  /** True when the current streak is the longest one so far. */
  is_best: boolean;
  current_week_training_days: number;
  /** Oldest first; the last entry is the current week. */
  weeks: readonly HomeStreakWeek[];
}>;

export type HomeRecord = Readonly<{
  /** Stable key: the set that set the record. */
  key: string;
  exercise_id: string;
  metric: "max_load" | "max_reps_at_load" | "max_reps_bodyweight";
  /** kg for max_load, repetitions otherwise. */
  value: number;
  previous_value: number;
  load_kg: number | null;
  reps: number | null;
  load_basis: ArnoldLoadBasis;
  achieved_on: string;
  workout_id: string;
}>;

export type HomeExerciseRecords = Readonly<{
  exercise_id: string;
  /** The record set most recently. */
  latest: HomeRecord;
  count: number;
  /** Every record of the exercise, newest first. */
  history: readonly HomeRecord[];
}>;

export type HomeMuscleGroup = Readonly<{
  name: string;
  /** Average change of the estimated 1RM in the last eight weeks, in percent. */
  strength_change_pct: number | null;
  records: number;
  /** Working sets per week over the last four weeks. */
  sets_per_week: number;
}>;

export type HomeExerciseBest = Readonly<{
  exercise_id: string;
  /** Heaviest working set in the exercise's own load convention. */
  best_load_kg: number | null;
  best_load_reps: number | null;
  load_basis: ArnoldLoadBasis;
  /** Most repetitions in one working set. */
  best_reps: number | null;
}>;

export type HomeOpenTraining = Readonly<{
  workout_id: string;
  session_id: string | null;
  name: string | null;
  date: string;
  sets: number;
}>;

export type HomeNextSession = Readonly<{
  plan_version_id: string;
  session_id: string;
  session_name: string;
  exercise_count: number;
  /**
   * The planned day, today or later; null for a plan without fixed weekdays,
   * or when the day of "today" was not asked for.
   */
  date: string | null;
  /**
   * Set when the unit above is a missed one, offered to catch up: the next
   * planned one.
   */
  following?: Readonly<{
    session_id: string;
    session_name: string;
    date: string;
    after_adjustment?: true;
  }>;
  /**
   * The unit above comes from the plan after a running adjustment: what is in
   * force today cannot start it.
   */
  after_adjustment?: true;
}>;

/** One planned or completed run, as the start screen reads it. */
export type HomeRunDay = Readonly<{
  workout_id: string;
  date: string;
  status: "planned" | "completed";
  name: string;
  /** From the prescription, only when every segment gives it; else null. */
  planned_seconds: number | null;
  planned_distance_m: number | null;
  /** Measured; null while planned or when unknown. */
  timer_s: number | null;
  distance_m: number | null;
}>;

/** The runs the start screen needs next to the strength view. */
export type HomeRunInputs = Readonly<{
  /** The active plan that applies now has run sessions. */
  has_run_plan: boolean;
  runs: readonly HomeRunDay[];
  /** ISO weekdays (1 = Monday) the plan names for its runs; absent: none. */
  plan_weekdays?: readonly number[];
  /** Own cardio: the plan's weekdays and the days it was done; absent: none. */
  cardio?: Readonly<{
    weekdays: readonly number[];
    done_dates: readonly string[];
  }>;
  /** The own cardio units and what was done; absent: none at all. */
  own_cardio?: HomeCardio;
}>;

export type HomeCardio = Readonly<{
  /** The units of the plan that applies now, in plan order. */
  units: readonly Readonly<{
    plan_version_id: string;
    session_id: string;
    name: string;
    /** ISO weekday; null: the plan names no day. */
    weekday: number | null;
    minutes: number;
    intensity: "easy" | "moderate" | "hard";
    modality: string;
  }>[];
  done: readonly Readonly<{
    workout_id: string;
    date: string;
    /** The planned unit it was; null for free cardio. */
    session_id: string | null;
    name: string;
    minutes: number | null;
    /** On top of the plan: it never stands for a planned unit. */
    extra: boolean;
  }>[];
}>;

/** One own cardio unit of the day: done, or still to do. */
export type HomeCardioDay = Readonly<{
  done: boolean;
  name: string;
  /** Done: the recorded minutes, null when unknown. Else the planned ones. */
  minutes: number | null;
  session_id: string | null;
  /** To do only: what the write needs to name the unit. */
  plan_version_id?: string;
  intensity?: "easy" | "moderate" | "hard";
  modality?: string;
  /** Done only. */
  workout_id?: string;
}>;

/** One completed training of a day, strength or run. */
export type HomeDoneSession = Readonly<{
  kind: "strength" | "run";
  workout_id: string;
  date: string;
  /** The recorded name; null when none was stored. */
  name: string | null;
  /** Strength only. */
  working_sets: number | null;
  /** Runs only. */
  timer_s: number | null;
  distance_m: number | null;
}>;

/** The reference day, per kind of training. */
export type HomeToday = Readonly<{
  date: string;
  done: readonly HomeDoneSession[];
  /** Runs planned for the day and not yet done. */
  planned_runs: readonly HomeRunDay[];
  /** The first planned run after the day. */
  next_run: HomeRunDay | null;
  has_run_plan: boolean;
  /** ISO weekdays the plan names for its runs, ascending; empty: none. */
  plan_run_weekdays: readonly number[];
  /** Runs saved as planned in the day's week and not done, oldest first. */
  week_planned_runs: readonly HomeRunDay[];
  /**
   * Nothing is planned or done today. Only said for a plan with fixed
   * weekdays: without them no day is a free one.
   */
  free: boolean;
  /** Own cardio is planned today and not done yet. */
  cardio_planned: boolean;
  /** Own cardio done today, then the units still to do; null: none at all. */
  cardio: readonly HomeCardioDay[] | null;
}>;

export type HomeAnalytics = Readonly<{
  reference_date: string | null;
  /** Null without a reference date. */
  today: HomeToday | null;
  /** Completed trainings of the reference date's week, oldest first. */
  week_sessions: readonly HomeDoneSession[];
  /**
   * Strength trainings started and not finished that hold at least one set,
   * latest first. They count in no other figure.
   */
  open_trainings: readonly HomeOpenTraining[];
  /** The plan session after the last one trained; the first one to begin with. */
  next_session: HomeNextSession | null;
  streak: HomeStreak;
  workouts_this_year: number;
  /** Average change of the estimated 1RM across all exercises since the start. */
  strength_change: Readonly<{
    percent: number | null;
    since: string | null;
    exercises: number;
  }>;
  best_month: Readonly<{ month: string; workouts: number }> | null;
  muscle_groups: readonly HomeMuscleGroup[];
  records: readonly HomeRecord[];
  records_by_exercise: readonly HomeExerciseRecords[];
  /** Running records over every completed run (src/analytics/run-records.ts). */
  run_records: readonly RunRecord[];
  goals: readonly GoalProgress[];
  exercise_bests: readonly HomeExerciseBest[];
  /** The newest active entry, with what `void_body_weight` needs. */
  latest_body_weight: Readonly<{
    body_weight_id: string;
    row_revision: number;
    date: string;
    weight_kg: number;
  }> | null;
}>;

function streakOf(
  input: PreparedInput,
  weeklyGoal: number | null,
  runs?: RunDays,
): HomeStreak {
  // Training days include completed runs; everything else on this screen stays
  // strength-only.
  const reference = (runs?.input ?? input).referenceDate;
  const weeks = weekActivity(input, runs);
  // The current week is measured as the card shows it, by today's goal.
  const thisWeek = reference === null ? null : weekStart(reference);
  const earlier = weekGoalOf(input.dataset, weeklyGoal);
  const goalOf = (week: string) =>
    week === thisWeek ? weeklyGoal : earlier(week);
  const streak = weekStreak(weeks, reference, weeklyGoal, goalOf);
  const byWeek = new Map(weeks.map((w) => [w.week_start, w]));
  const anchor = reference ?? input.dataLastDate ?? weeks.at(-1)?.week_start;
  const strip: HomeStreakWeek[] = [];
  if (anchor) {
    const current = weekStart(anchor);
    for (let i = STREAK_STRIP_WEEKS - 1; i >= 0; i -= 1) {
      const week = addDays(current, -7 * i);
      const days = byWeek.get(week)?.training_days ?? 0;
      strip.push(
        Object.freeze({
          week_start: week,
          training_days: days,
          goal_met: weeklyGoal !== null && days >= goalOf(week)!,
          is_current_week: i === 0 && reference !== null,
        }),
      );
    }
  }
  const current = streak.completed_weeks_streak.value;
  const longest = streak.longest_streak.value;
  return Object.freeze({
    weekly_goal: weeklyGoal,
    current,
    longest,
    is_best: current !== null && current > 0 && current === longest,
    current_week_training_days: streak.current_week_training_days,
    weeks: Object.freeze(strip),
  });
}

/** Best estimated 1RM per day for one exercise, in its most used comparability. */
function oneRmSeries(input: PreparedInput) {
  const byKey = new Map<
    string,
    { exercise_id: string; days: Map<string, number> }
  >();
  for (const workout of input.completedWorkouts)
    for (const analysis of workout.analyses) {
      if (analysis.bucket !== "working" || analysis.one_rm_kg === null)
        continue;
      const key = analysis.comparability.key;
      let entry = byKey.get(key);
      if (!entry) {
        entry = { exercise_id: analysis.set.exercise_id, days: new Map() };
        byKey.set(key, entry);
      }
      const day = entry.days.get(analysis.date);
      if (day === undefined || analysis.one_rm_kg > day)
        entry.days.set(analysis.date, analysis.one_rm_kg);
    }
  const dominant = new Map<string, Map<string, number>>();
  for (const [key, entry] of [...byKey].sort(([a], [b]) => (a < b ? -1 : 1))) {
    const current = dominant.get(entry.exercise_id);
    if (!current || entry.days.size > current.size)
      dominant.set(entry.exercise_id, entry.days);
    void key;
  }
  return dominant;
}

/** First against last day inside the window, as a percentage. */
function changePct(days: Map<string, number>, from: string | null) {
  const points = [...days.entries()]
    .filter(([date]) => from === null || compareDate(date, from) >= 0)
    .sort(([a], [b]) => compareDate(a, b));
  if (points.length < 2) return null;
  const first = points[0];
  const last = points[points.length - 1];
  if (first[1] <= 0) return null;
  return {
    pct: ((last[1] - first[1]) / first[1]) * 100,
    since: first[0],
  };
}

const average = (values: readonly number[]) =>
  values.length
    ? round(values.reduce((sum, v) => sum + v, 0) / values.length)
    : null;

/**
 * Records the way a person counts them: more weight, or more repetitions at
 * the same weight. Bodyweight exercises count more repetitions. The first time
 * an exercise is done is a starting point, not a record. One exercise in one
 * workout is at most one record, even when it beat two things at once or both
 * sides of a one-arm exercise improved: a heavier load wins over more
 * repetitions, a higher value over a lower one.
 */
function recordsOf(input: PreparedInput): HomeRecord[] {
  const events = computeRecords(input).events_in_period;
  const bySet = new Map<string, HomeRecord>();
  const rank = (r: HomeRecord) => (r.metric === "max_load" ? 1 : 0);
  const add = (record: HomeRecord) => {
    const slot = `${record.exercise_id}|${record.workout_id}`;
    const existing = bySet.get(slot);
    if (
      !existing ||
      rank(record) > rank(existing) ||
      (rank(record) === rank(existing) && record.value > existing.value)
    )
      bySet.set(slot, record);
  };
  for (const event of events as readonly PersonalRecord[]) {
    if (
      event.kind !== "improvement" ||
      event.previous_value === null ||
      event.set_id === null ||
      (event.metric !== "max_load" && event.metric !== "max_reps_at_load")
    )
      continue;
    add(
      Object.freeze({
        key: event.set_id,
        exercise_id: event.exercise_id,
        metric: event.metric,
        value: event.value,
        previous_value: event.previous_value,
        load_kg: event.at_load_kg,
        reps: event.reps,
        load_basis: event.comparability?.load_basis ?? "total",
        achieved_on: event.achieved_on,
        workout_id: event.workout_id,
      }),
    );
  }
  // Bodyweight repetitions have no comparable load, so the engine's records
  // leave them out. Counted here per exercise and execution.
  const best = new Map<string, number>();
  for (const workout of input.completedWorkouts) {
    // What earlier workouts reached: the sets of this one never count against
    // each other.
    const before = new Map(best);
    for (const analysis of workout.analyses) {
      const set = analysis.set;
      if (analysis.bucket !== "working" || set.load_basis !== "bodyweight_only")
        continue;
      const reps = analysis.one_rm_reps ?? analysis.total_reps;
      if (reps === null || reps < 1) continue;
      const key = analysis.comparability.key;
      const previous = before.get(key);
      if (previous !== undefined && reps > previous)
        add(
          Object.freeze({
            key: set.set_id,
            exercise_id: set.exercise_id,
            metric: "max_reps_bodyweight",
            value: reps,
            previous_value: previous,
            load_kg: null,
            reps,
            load_basis: "bodyweight_only",
            achieved_on: analysis.date,
            workout_id: set.workout_id,
          }),
        );
      if (reps > (best.get(key) ?? 0)) best.set(key, reps);
    }
  }
  return [...bySet.values()].sort(
    (a, b) =>
      compareDate(b.achieved_on, a.achieved_on) ||
      (a.key < b.key ? 1 : a.key > b.key ? -1 : 0),
  );
}

function exerciseBests(input: PreparedInput): HomeExerciseBest[] {
  const bests = new Map<string, HomeExerciseBest>();
  for (const workout of input.completedWorkouts)
    for (const analysis of workout.analyses) {
      const set = analysis.set;
      if (analysis.bucket !== "working") continue;
      const exercise = input.exercisesById.get(set.exercise_id);
      const basis = exercise?.default_load_basis ?? set.load_basis;
      const current = bests.get(set.exercise_id) ?? {
        exercise_id: set.exercise_id,
        best_load_kg: null,
        best_load_reps: null,
        load_basis: basis,
        best_reps: null,
      };
      let next = current;
      if (
        set.load_basis === basis &&
        set.load_kg !== null &&
        basis !== "bodyweight_only" &&
        basis !== "assistance" &&
        (current.best_load_kg === null ||
          set.load_kg > current.best_load_kg ||
          (set.load_kg === current.best_load_kg &&
            set.reps > (current.best_load_reps ?? 0)))
      )
        next = { ...next, best_load_kg: set.load_kg, best_load_reps: set.reps };
      if (next.best_reps === null || set.reps > next.best_reps)
        next = { ...next, best_reps: set.reps };
      bests.set(set.exercise_id, next);
    }
  return [...bests.values()]
    .map((b) => Object.freeze(b))
    .sort((a, b) => (a.exercise_id < b.exercise_id ? -1 : 1));
}

const isoWeekdayOf = (date: string): number =>
  new Date(`${date}T00:00:00Z`).getUTCDay() || 7;

type CalendarSession = {
  name: string;
  order: number;
  weekday: number | null;
  exercises: Set<string>;
};

/**
 * The sessions the calendar reading goes by: those of the active plan, in
 * plan order. An adjustment for a while keeps no weekdays, so they come from
 * the plan it stands in for, by session id. An adjustment of one day
 * holds the unit of that day; once that day is trained, the plan itself counts again.
 */
function calendarPlan(
  dataset: Pick<PreparedInput["dataset"], "plans" | "planItems" | "workouts"> &
    Partial<Pick<PreparedInput["dataset"], "planAdjustments">>,
  /** The user's zone, for the day the plan began; null: its UTC day. */
  timezone: string | null = null,
) {
  const active = dataset.plans.find((p) => p.status === "active");
  if (!active) return null;
  const sessionsOf = (plan_version_id: string) => {
    const sessions = new Map<string, CalendarSession>();
    for (const item of dataset.planItems) {
      if (item.plan_version_id !== plan_version_id || item.status !== "active")
        continue;
      const entry = sessions.get(item.session_id) ?? {
        name: item.session_name,
        order: item.session_order,
        weekday: null,
        exercises: new Set<string>(),
      };
      // The first position that names a day, as the watch reads it.
      entry.weekday ??= item.preferred_weekday ?? null;
      entry.exercises.add(item.exercise_id);
      sessions.set(item.session_id, entry);
    }
    return new Map(
      [...sessions].sort(
        ([a, x], [b, y]) => x.order - y.order || (a < b ? -1 : 1),
      ),
    );
  };

  const adjustment = (dataset.planAdjustments ?? []).find(
    (a) => a.plan_version_id === active.plan_version_id,
  );
  const base =
    (adjustment &&
      dataset.plans.find(
        (p) => p.plan_version_id === adjustment.base_plan_version_id,
      )) ||
    active;
  let plan_version_id = active.plan_version_id;
  let sessions = sessionsOf(plan_version_id);
  let then: {
    from: string;
    plan_version_id: string;
    sessions: ReturnType<typeof sessionsOf>;
  } | null = null;
  if (adjustment && base !== active) {
    const planned = sessionsOf(base.plan_version_id);
    const today = isSingleDayAdjustment(adjustment);
    const trained =
      today &&
      dataset.workouts.some(
        (w) =>
          isStrengthWorkout(w) &&
          w.status === "completed" &&
          w.workout_date_local === adjustment.start_date_local,
      );
    if (trained) {
      plan_version_id = base.plan_version_id;
      sessions = planned;
    } else if ([...planned.values()].every((s) => s.weekday !== null)) {
      for (const [id, session] of sessions)
        session.weekday = today
          ? isoWeekdayOf(adjustment.start_date_local)
          : (planned.get(id)?.weekday ?? null);
      // After its last day the plan itself counts again.
      then = {
        from: addDays(adjustment.end_date_local, 1),
        plan_version_id: base.plan_version_id,
        sessions: planned,
      };
    }
  }
  // The day the plan family began: a small change starts no new plan.
  const since = dataset.plans
    .filter((p) => p.plan_family_id === base.plan_family_id)
    .flatMap((p) => (p.activated_at_utc ? [p.activated_at_utc] : []))
    .sort()[0];
  return {
    plan_version_id,
    sessions,
    since: since ? localDateOf(since, timezone) : null,
    then,
  };
}

export function nextSession(
  input: PreparedInput,
  /**
   * The user's local day. With it, a plan with fixed weekdays answers by the
   * calendar; without it the order of the sessions decides.
   */
  today: string | null = null,
  /** The zone `today` was read in. */
  timezone: string | null = null,
): HomeNextSession | null {
  const plan = calendarPlan(input.dataset, timezone);
  if (!plan) return null;
  const ordered = [...plan.sessions];
  if (!ordered.length) return null;
  // The last completed session that still exists in this plan. A session
  // keeps its id across versions of a plan, so a small change to the plan
  // (one more set) does not send the rotation back to the first session.
  // Older workouts are matched by id first, then by name; workouts of a
  // session the plan no longer has (another plan, an adjustment for a while)
  // are skipped.
  const done = [...input.dataset.workouts]
    .filter(
      (w) =>
        w.status === "completed" &&
        (w.session_id !== null || !!w.session_name_snapshot),
    )
    // Oldest first, as stored; on a tie the one stored later is the later.
    .sort(
      (a, b) =>
        compareDate(a.workout_date_local, b.workout_date_local) ||
        (a.created_at_utc < b.created_at_utc ? -1 : 1),
    )
    .reverse();
  let index = -1;
  for (const workout of done) {
    index =
      workout.session_id === null
        ? -1
        : ordered.findIndex(([id]) => id === workout.session_id);
    if (index < 0 && workout.session_name_snapshot)
      index = ordered.findIndex(
        ([, s]) => s.name === workout.session_name_snapshot,
      );
    if (index >= 0) break;
  }
  const due =
    today === null
      ? null
      : scheduledSession(strengthScheduleOf(input.dataset, timezone), today);
  /** The session of a calendar pick, from the plan that counts on its day. */
  const entry = (pick: { session_id: string; date: string }) => {
    const later =
      plan.then && compareDate(pick.date, plan.then.from) >= 0
        ? plan.then
        : null;
    const found = later
      ? later.sessions.get(pick.session_id)
      : plan.sessions.get(pick.session_id);
    return found ? { id: pick.session_id, session: found, later } : null;
  };
  // A missed session stands first on a day without one; the next planned one
  // follows it.
  const offered = due?.missed ?? due?.next;
  const rotation = ordered[(index + 1) % ordered.length];
  const chosen = (offered && entry(offered)) || {
    id: rotation[0],
    session: rotation[1],
    later: null,
  };
  const after = due?.missed ? entry(due.next) : null;
  return Object.freeze({
    plan_version_id: chosen.later?.plan_version_id ?? plan.plan_version_id,
    session_id: chosen.id,
    session_name: chosen.session.name,
    exercise_count: chosen.session.exercises.size,
    date: offered?.date ?? null,
    ...(chosen.later ? { after_adjustment: true as const } : {}),
    ...(after
      ? {
          following: Object.freeze({
            session_id: after.id,
            session_name: after.session.name,
            date: due!.next.date,
            ...(after.later ? { after_adjustment: true as const } : {}),
          }),
        }
      : {}),
  });
}

/**
 * The sessions of the calendar plan with their weekdays, and the strength
 * trainings done, as the calendar reading needs them.
 */
export function strengthScheduleOf(
  dataset: Parameters<typeof calendarPlan>[0],
  timezone: string | null = null,
): StrengthSchedule {
  const plan = calendarPlan(dataset, timezone);
  const adjusted = adjustedDaysOf(dataset);
  const listed = (sessions: ReadonlyMap<string, CalendarSession>) =>
    [...sessions].map(([session_id, s]) => ({
      session_id,
      session_name: s.name,
      weekday: s.weekday,
    }));
  return {
    sessions: listed(plan?.sessions ?? new Map()),
    ...(plan?.then
      ? {
          then: {
            from: plan.then.from,
            sessions: listed(plan.then.sessions),
          },
        }
      : {}),
    since: plan?.since ?? null,
    ...(adjusted.length ? { adjusted } : {}),
    done: dataset.workouts
      .filter((w) => isStrengthWorkout(w) && w.status === "completed")
      .map((w) => ({
        date_local: w.workout_date_local,
        session_id: w.session_id,
        session_name: w.session_name_snapshot,
      })),
  };
}

function openTrainingsOf(input: PreparedInput): HomeOpenTraining[] {
  const sets = new Map<string, number>();
  for (const set of input.dataset.sets)
    if (set.status === "active")
      sets.set(set.workout_id, (sets.get(set.workout_id) ?? 0) + 1);
  return input.dataset.workouts
    .filter(
      (w) =>
        w.status === "in_progress" &&
        isStrengthWorkout(w) &&
        sets.has(w.workout_id),
    )
    .sort((a, b) => b.created_at_utc.localeCompare(a.created_at_utc))
    .map((w) =>
      Object.freeze({
        workout_id: w.workout_id,
        session_id: w.session_id,
        name: w.session_name_snapshot,
        date: w.workout_date_local,
        sets: sets.get(w.workout_id)!,
      }),
    );
}

/** Completed strength workouts and runs between two calendar days. */
function doneBetween(
  input: PreparedInput,
  runs: readonly HomeRunDay[],
  from: string,
  to: string,
): HomeDoneSession[] {
  const inside = (date: string) =>
    compareDate(date, from) >= 0 && compareDate(date, to) <= 0;
  const workingSets = new Map(
    input.completedWorkouts.map((w) => [
      w.workout.workout_id,
      w.analyses.filter((a) => a.bucket === "working").length,
    ]),
  );
  const strength = input.dataset.workouts
    .filter(
      (w) =>
        isStrengthWorkout(w) &&
        w.status === "completed" &&
        inside(w.workout_date_local),
    )
    .sort((a, b) => (a.created_at_utc < b.created_at_utc ? -1 : 1))
    .map((w): HomeDoneSession =>
      Object.freeze({
        kind: "strength",
        workout_id: w.workout_id,
        date: w.workout_date_local,
        name: w.session_name_snapshot?.trim() || null,
        working_sets: workingSets.get(w.workout_id) ?? null,
        timer_s: null,
        distance_m: null,
      }),
    );
  const completedRuns = runs
    .filter((r) => r.status === "completed" && inside(r.date))
    .map((r): HomeDoneSession =>
      Object.freeze({
        kind: "run",
        workout_id: r.workout_id,
        date: r.date,
        name: r.name,
        working_sets: null,
        timer_s: r.timer_s,
        distance_m: r.distance_m,
      }),
    );
  // Stable: by day; within a day strength first, as stored.
  return [...strength, ...completedRuns].sort((a, b) =>
    compareDate(a.date, b.date),
  );
}

/**
 * The own cardio of a day. A unit is to do on its weekday, or on any day when
 * the plan names none, until it was done in that week. Free cardio of the day
 * stands for a unit of the plan, unless it came on top.
 */
function cardioOf(cardio: HomeCardio, date: string, weekday: number) {
  const ids = new Set(cardio.units.map((u) => u.session_id));
  const doneIds = new Set(
    cardio.done
      .filter((d) => weekStart(d.date) === weekStart(date))
      .map((d) => d.session_id),
  );
  const today = cardio.done.filter((d) => d.date === date);
  const free = today.filter(
    (d) => !d.extra && (d.session_id === null || !ids.has(d.session_id)),
  ).length;
  const due = cardio.units
    .filter(
      (u) =>
        (u.weekday === null || u.weekday === weekday) &&
        !doneIds.has(u.session_id),
    )
    .slice(free);
  return {
    fixedDue: due.some((u) => u.weekday !== null),
    rows: Object.freeze([
      ...today.map(({ workout_id, session_id, name, minutes }): HomeCardioDay =>
        Object.freeze({ done: true, workout_id, session_id, name, minutes }),
      ),
      ...due.map(({ weekday: _day, ...unit }): HomeCardioDay =>
        Object.freeze({ done: false, ...unit }),
      ),
    ]),
  };
}

function todayOf(
  input: PreparedInput,
  runs: HomeRunInputs,
  date: string,
  next: HomeNextSession | null,
): HomeToday {
  const planned = runs.runs
    .filter((r) => r.status === "planned")
    .sort(
      (a, b) =>
        compareDate(a.date, b.date) || (a.workout_id < b.workout_id ? -1 : 1),
    );
  const done = doneBetween(input, runs.runs, date, date);
  const plannedToday = planned.filter((r) => r.date === date);
  const monday = weekStart(date);
  const sunday = addDays(monday, 6);
  const inWeek = (d: string) =>
    compareDate(d, monday) >= 0 && compareDate(d, sunday) <= 0;
  const weekday = new Date(`${date}T00:00:00Z`).getUTCDay() || 7;
  // Saved runs of the week say on which days the running is; without any, the
  // plan's run days do.
  const runDue =
    plannedToday.length > 0 ||
    (!runs.runs.some((r) => inWeek(r.date)) &&
      (runs.plan_weekdays ?? []).includes(weekday));
  const own = runs.own_cardio && cardioOf(runs.own_cardio, date, weekday);
  const cardioDone = own
    ? own.rows.some((c) => c.done)
    : (runs.cardio?.done_dates.includes(date) ?? false);
  const cardioPlanned = own
    ? own.fixedDue
    : !cardioDone && (runs.cardio?.weekdays.includes(weekday) ?? false);
  return Object.freeze({
    date,
    done: Object.freeze(done),
    planned_runs: Object.freeze(plannedToday),
    next_run: planned.find((r) => compareDate(r.date, date) > 0) ?? null,
    week_planned_runs: Object.freeze(planned.filter((r) => inWeek(r.date))),
    free:
      !!next?.date &&
      next.date !== date &&
      !done.length &&
      !runDue &&
      !cardioPlanned &&
      !cardioDone &&
      // Cardio without a weekday is offered today too.
      !own?.rows.some((c) => !c.done),
    cardio_planned: cardioPlanned,
    cardio: own?.rows ?? null,
    has_run_plan: runs.has_run_plan,
    plan_run_weekdays: Object.freeze(
      [...new Set(runs.plan_weekdays ?? [])].sort((a, b) => a - b),
    ),
  });
}

export function computeHome(
  input: PreparedInput,
  weeklyGoal: number | null,
  runs?: RunDays,
  /** Completed runs, for running records and running goals. */
  runInputs: readonly RunInput[] = [],
  /** Planned and completed runs, for "today" and the week. */
  dayRuns: HomeRunInputs = { has_run_plan: false, runs: [] },
  /** The day the caller asks about; null: no day is "today". */
  askedDay: string | null = null,
  /** The zone of that day; null when it is not known. */
  timezone: string | null = null,
): HomeAnalytics {
  const reference = input.referenceDate ?? input.dataLastDate;
  const completed = input.completedWorkouts;
  const groupOf = (exerciseId: string) =>
    input.exercisesById.get(exerciseId)?.primary_muscle.trim() ||
    OTHER_MUSCLE_GROUP;

  // Strength since the start, and per muscle group over the last weeks.
  const series = oneRmSeries(input);
  const overall: number[] = [];
  let since: string | null = null;
  const gainByGroup = new Map<string, number[]>();
  const gainFrom =
    reference === null
      ? null
      : addDays(reference, -(MUSCLE_GAIN_WINDOW_DAYS - 1));
  for (const [exerciseId, days] of [...series].sort(([a], [b]) =>
    a < b ? -1 : 1,
  )) {
    const all = changePct(days, null);
    if (all) {
      overall.push(all.pct);
      if (since === null || compareDate(all.since, since) < 0)
        since = all.since;
    }
    const recent = changePct(days, gainFrom);
    if (recent) {
      const group = groupOf(exerciseId);
      gainByGroup.set(group, [...(gainByGroup.get(group) ?? []), recent.pct]);
    }
  }

  const records = recordsOf(input);
  const recordsByGroup = new Map<string, number>();
  for (const record of records) {
    const group = groupOf(record.exercise_id);
    recordsByGroup.set(group, (recordsByGroup.get(group) ?? 0) + 1);
  }

  const setsFrom =
    reference === null
      ? null
      : addDays(reference, -(MUSCLE_SETS_WINDOW_DAYS - 1));
  const setsByGroup = new Map<string, number>();
  const trainedGroups = new Set<string>();
  for (const workout of completed)
    for (const analysis of workout.analyses) {
      if (analysis.bucket !== "working") continue;
      const group = groupOf(analysis.set.exercise_id);
      trainedGroups.add(group);
      if (
        setsFrom !== null &&
        compareDate(analysis.date, setsFrom) >= 0 &&
        compareDate(analysis.date, reference!) <= 0
      )
        setsByGroup.set(group, (setsByGroup.get(group) ?? 0) + 1);
    }
  const weeksInWindow = MUSCLE_SETS_WINDOW_DAYS / 7;
  const muscle_groups = [...trainedGroups]
    .sort((a, b) => a.localeCompare(b, "de"))
    .map((name) =>
      Object.freeze({
        name,
        strength_change_pct: average(gainByGroup.get(name) ?? []),
        records: recordsByGroup.get(name) ?? 0,
        sets_per_week: round((setsByGroup.get(name) ?? 0) / weeksInWindow),
      }),
    );

  const months = new Map<string, number>();
  for (const workout of completed)
    months.set(
      monthKey(workout.date),
      (months.get(monthKey(workout.date)) ?? 0) + 1,
    );
  let best_month: HomeAnalytics["best_month"] = null;
  for (const [month, workouts] of [...months].sort(([a], [b]) =>
    a < b ? -1 : 1,
  ))
    if (!best_month || workouts >= best_month.workouts)
      best_month = Object.freeze({ month, workouts });

  const year = reference?.slice(0, 4) ?? null;
  const byExercise = new Map<string, HomeRecord[]>();
  for (const record of records)
    byExercise.set(record.exercise_id, [
      ...(byExercise.get(record.exercise_id) ?? []),
      record,
    ]);

  const dataset = input.dataset;
  const weights = dataset.bodyWeights
    .filter((w) => w.status === "active")
    .sort((a, b) => compareDate(a.measured_on, b.measured_on));
  const lastWeight = weights.at(-1);

  // Only a day someone asked for counts as today, never the last data day.
  const next = nextSession(input, askedDay, timezone);
  return Object.freeze({
    reference_date: input.referenceDate,
    today:
      input.referenceDate === null
        ? null
        : todayOf(input, dayRuns, input.referenceDate, next),
    week_sessions: Object.freeze(
      reference === null
        ? []
        : doneBetween(
            input,
            dayRuns.runs,
            weekStart(reference),
            addDays(weekStart(reference), 6),
          ),
    ),
    next_session: next,
    open_trainings: Object.freeze(openTrainingsOf(input)),
    streak: streakOf(input, weeklyGoal, runs),
    workouts_this_year:
      year === null
        ? completed.length
        : completed.filter((w) => w.date.startsWith(year)).length,
    strength_change: Object.freeze({
      percent: average(overall),
      since,
      exercises: overall.length,
    }),
    best_month,
    muscle_groups: Object.freeze(muscle_groups),
    records: Object.freeze(records),
    records_by_exercise: Object.freeze(
      [...byExercise.entries()]
        .map(([exercise_id, history]) =>
          Object.freeze({
            exercise_id,
            latest: history[0],
            count: history.length,
            history: Object.freeze(history),
          }),
        )
        .sort(
          (a, b) =>
            compareDate(b.latest.achieved_on, a.latest.achieved_on) ||
            (a.exercise_id < b.exercise_id ? -1 : 1),
        ),
    ),
    run_records: computeRunRecords(runInputs),
    goals: Object.freeze(
      dataset.goals
        .filter((goal) => goal.status === "active")
        .map((goal) => goalProgress(dataset, goal, runInputs)),
    ),
    exercise_bests: Object.freeze(exerciseBests(input)),
    latest_body_weight: lastWeight
      ? Object.freeze({
          body_weight_id: lastWeight.body_weight_id,
          row_revision: lastWeight.row_revision,
          date: lastWeight.measured_on,
          weight_kg: lastWeight.weight_kg,
        })
      : null,
  });
}
