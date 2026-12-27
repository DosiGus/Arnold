/**
 * The run week (RUN-008): the data the week planner needs, its proposal and
 * the views of a week. Pure functions over the user's dataset; no I/O.
 *
 * Arnold decides what is planned (`scheduleRunWeek` in src/analytics/running);
 * this module only feeds it from the stored data and turns the answer into the
 * shapes of the tools. A value that is not known stays null, never 0. Calendar
 * days always come from `workout_date_local` and the user's time zone.
 */
import {
  addDays,
  compareDate,
  daysBetween,
  weekStart,
  isSingleDayAdjustment,
} from "../../analytics/period.js";
import {
  BEGINNER_UNDER_MONTHS,
  isHardRun,
  openPlanUnits,
  planStartMinutes,
  referenceTempoZones,
  runExperience,
  runSteps,
  scheduleRunWeek,
  strengthDays,
  weekdayOf,
  type AdaptationRun,
  type FixedRunInput,
  type PlanWeekUnit,
  type RunWeekSchedule,
  type ScheduleRunWeekInput as WeekPlannerInput,
  type ScheduledRun,
  type StrengthDay,
  type TrainingFocus,
  type WeekRunProfile,
  type WeekSessionInput,
} from "../../analytics/running/index.js";
import { CARDIO_AFTER_STRENGTH } from "../../shared/watch-contract.js";
import {
  isCardioWorkout,
  isStrengthWorkout,
  type ArnoldDataset,
  type ArnoldPlanRunSession,
  type ArnoldPlanVersion,
  type ArnoldRunProfile,
  type ArnoldWorkout,
} from "../../shared/arnold-schema-v1.js";
import type {
  RunWeekPlanUnit,
  RunWeekRun,
  ScheduleRunWeekResult,
} from "../../shared/run-contract.js";
import { runCardName } from "../../shared/run-card-text.js";
import { sessionsOfVersion } from "../plan/adjustment-rules.js";
import {
  MAX_HARD_RUNS_STRENGTH_FOCUS,
  POST_RACE_NO_HARD_DAYS,
} from "../../analytics/planner/constants.js";
import type { PlannerProfile } from "../../analytics/planner/types.js";
import { fingerprint, WriteError } from "../workout/infrastructure.js";
import { runInputs } from "./analysis.js";
import { localDay, plannedTotals, referenceOf } from "./views.js";

/** Days of a planning window: today and the six days after it. */
export const WINDOW_DAYS = 7;

/** The active plan version that has run sessions; null without one. */
export function activeRunPlan(data: ArnoldDataset): {
  plan: ArnoldPlanVersion;
  sessions: ArnoldPlanRunSession[];
} | null {
  const plans = [...data.plans]
    .filter((p) => p.status === "active" && p.activated_at_utc !== null)
    .sort((a, b) => b.activated_at_utc!.localeCompare(a.activated_at_utc!));
  for (const plan of plans) {
    const sessions = data.planRunSessions
      .filter(
        (s) =>
          s.plan_version_id === plan.plan_version_id && s.status === "active",
      )
      .sort(
        (a, b) =>
          a.session_order - b.session_order ||
          (a.session_id < b.session_id ? -1 : 1),
      );
    if (sessions.length) return { plan, sessions };
  }
  return null;
}

export const weekProfile = (row: ArnoldRunProfile): WeekRunProfile => ({
  goal: row.goal,
  race_date: row.race_date,
  running_experience_months: row.running_experience_months,
  runs_per_week: row.runs_per_week,
  long_run_weekday: row.long_run_weekday,
  preferred_environment: row.preferred_environment,
  base_minutes_per_week: row.base_minutes_per_week,
  longest_run_4w_min: row.longest_run_4w_min,
  long_run_minutes_max: row.long_run_minutes_max ?? null,
});

/**
 * What the setup said about running, kept with the active plan's week
 * scaffold. Null for a plan without one (own, imported, older plans).
 */
export function runSetupOf(data: ArnoldDataset) {
  const plan = data.plans
    .filter((p) => p.status === "active" && p.activated_at_utc !== null)
    .sort((a, b) => b.activated_at_utc!.localeCompare(a.activated_at_utc!))[0];
  const scaffold = plan?.week_scaffold;
  return scaffold?.kind === "planned" ? scaffold.profile.run : null;
}

/**
 * The run profile the engine reads. A profile without "how long you run"
 * (written by an earlier setup) takes it from the setup's answer: the planner
 * knows two stages, and "advanced" means at least a year. "Under a year" has
 * no number and reads as a beginner anyway.
 */
export function effectiveRunProfile(
  data: ArnoldDataset,
): ArnoldRunProfile | null {
  const row = data.runProfiles[0] ?? null;
  if (!row || row.running_experience_months !== null) return row;
  return runSetupOf(data)?.run_level === "advanced"
    ? { ...row, running_experience_months: BEGINNER_UNDER_MONTHS }
    : row;
}

/** Three months or more without a run, as said in the setup. */
const isLongRunBreak = (
  gap: NonNullable<PlannerProfile["run"]>["run_gap"],
): boolean => gap === "3to12m" || gap === "gt12m";

/** The runs of the history as the week rules and the adaptation read them. */
export function historyOf(data: ArnoldDataset): AdaptationRun[] {
  const stored = new Map(data.runs.map((r) => [r.workout_id, r]));
  return runInputs(data).map((run) => {
    const prescription = stored.get(run.workout_id)?.prescription;
    const totals = prescription ? plannedTotals(prescription) : null;
    return {
      ...run,
      planned_minutes: totals?.total_s != null ? totals.total_s / 60 : null,
    };
  });
}

/**
 * Main goal when the user did not say: running for a race goal, otherwise
 * strength when the user trains strength, else running.
 */
export function defaultFocus(
  profile: Pick<ArnoldRunProfile, "goal"> | null,
  strengthDayCount: number,
): TrainingFocus {
  if (profile && profile.goal !== "fitness") return "running";
  return strengthDayCount > 0 ? "strength" : "running";
}

/**
 * Route v2 (W4-04, E5 W4-5 Fehler 3): the focus of a plan built from the
 * week scaffold is the scaffold's priority (`priorityOf`, F2), not the run
 * goal: muscle gain with the run goal "fit bleiben" is `strength` even
 * before the first strength workout. `balanced` has no focus of its own in
 * the run week; it takes the side of the scaffold's own limit of hard runs
 * (one hard run like a strength focus, more like a running focus). A plan
 * without a planned scaffold gives null: `defaultFocus`
 * stays there.
 */
export function scaffoldFocus(
  plan: Pick<ArnoldPlanVersion, "week_scaffold">,
): TrainingFocus | null {
  const scaffold = plan.week_scaffold;
  if (scaffold?.kind !== "planned") return null;
  const { priority, max_hard_runs } = scaffold.template;
  if (priority !== "balanced") return priority;
  return max_hard_runs > MAX_HARD_RUNS_STRENGTH_FOCUS ? "running" : "strength";
}

/** Leg working sets of one workout; null counts when an exercise is unknown. */
function legLoadOfWorkout(data: ArnoldDataset, workoutId: string) {
  const day = strengthDays({
    workouts: data.workouts.filter((w) => w.workout_id === workoutId),
    sets: data.sets.filter((s) => s.workout_id === workoutId),
    exercises: data.exercises,
  })[0];
  const working = data.sets.filter(
    (s) =>
      s.workout_id === workoutId &&
      s.status === "active" &&
      s.set_type !== "warmup",
  ).length;
  return {
    working_sets: working,
    leg_sets: day?.leg_sets ?? null,
    heavy_legs: day?.heavy_legs ?? null,
  };
}

/**
 * Planner v2 (tester round 2): the run sessions whose stored minutes are still
 * the start the planner gave their run slot, with the slot's time budget. The
 * week lengthens them with their level (`grownMinutesMax`). Not for
 * a plan without a planned scaffold, a race, a run after strength (its minutes
 * belong to the combined unit) or a range the user changed: those stay fixed.
 */
export function runGrowthOf(
  plan: Pick<ArnoldPlanVersion, "week_scaffold">,
  sessions: readonly Pick<
    ArnoldPlanRunSession,
    "session_id" | "run_type" | "template"
  >[],
): Map<string, { budget_min: number }> {
  const out = new Map<string, { budget_min: number }>();
  const scaffold = plan.week_scaffold;
  if (scaffold?.kind !== "planned") return out;
  for (const slot of scaffold.template.runs) {
    const id = scaffold.bindings[`r:${slot.run_slot_id}`];
    const session = sessions.find((s) => s.session_id === id);
    const range = session?.template.minutes;
    if (
      !session ||
      !range ||
      slot.is_race ||
      slot.placement !== "own_day" ||
      slot.run_type !== session.run_type ||
      range[0] !== slot.minutes_min ||
      range[1] !== slot.minutes_max ||
      !(slot.budget_min > range[1])
    )
      continue;
    out.set(session.session_id, { budget_min: slot.budget_min });
  }
  return out;
}

/** Run sessions of a plan as the week planner reads them. */
export const weekSessionInputs = (
  sessions: readonly Pick<
    ArnoldPlanRunSession,
    | "session_id"
    | "session_order"
    | "session_name"
    | "run_type"
    | "template"
    | "preferred_weekday"
  >[],
  growth: ReadonlyMap<string, { budget_min: number }> = new Map(),
): WeekSessionInput[] =>
  sessions.map((s) => ({
    session_id: s.session_id,
    session_order: s.session_order,
    session_name: s.session_name,
    run_type: s.run_type,
    template: s.template,
    preferred_weekday: s.preferred_weekday,
    // The stored level is the current one (written back with every plan).
    level: s.template.level,
    growth: growth.get(s.session_id) ?? null,
  }));

/**
 * The first day the active plan holds: the earliest activation of its family,
 * so a new version during the block does not start the block again. Null
 * without an active plan.
 */
function planSince(
  data: ArnoldDataset,
  timezone: string,
  version_id?: string,
): string | null {
  const plan = activePlan(data);
  if (!plan) return null;
  const first = data.plans
    .filter(
      (p) =>
        p.plan_family_id === plan.plan_family_id &&
        p.activated_at_utc !== null &&
        p.status !== "temporary" &&
        (version_id === undefined || p.plan_version_id === version_id),
    )
    .map((p) => p.activated_at_utc!)
    .sort()[0];
  return first === undefined ? null : localDay(first, timezone);
}

/** Below this share of the plan's minutes the shorter first week is worth a word. */
const RETURN_WEEK_WORTH_SAYING = 0.9;

/**
 * Minutes of the first run week of someone who comes back from a break and has
 * no run with Arnold yet, as the week planner will build it. Null when it is
 * about as long as the runs of the plan, or when the plan leaves minutes open.
 */
export function returnWeekMinutes(
  run: PlannerProfile["run"],
  sessions: Parameters<typeof weekSessionInputs>[0],
  today: string,
  focus: TrainingFocus,
): number | null {
  if (!run || !isLongRunBreak(run.run_gap) || sessions.length === 0)
    return null;
  let planned = 0;
  for (const { template } of sessions) {
    if (!template.minutes) return null;
    planned += template.minutes[0];
  }
  const profile: WeekRunProfile = {
    goal: run.goal,
    race_date: run.race_date,
    running_experience_months: run.experience_months ?? null,
    runs_per_week: sessions.length,
    long_run_weekday: run.long_run_weekday,
    preferred_environment: "outdoor",
    base_minutes_per_week: run.base_minutes_per_week,
    longest_run_4w_min: run.longest_run_4w_min,
    long_run_minutes_max: run.long_run_minutes_max,
  };
  const week = scheduleRunWeek({
    today,
    profile,
    history: [],
    focus,
    returning: true,
    sessions: weekSessionInputs(sessions),
    plan_minutes: planStartMinutes(sessions, runExperience(profile)),
  });
  const first = week.runs.reduce((sum, r) => sum + (r.minutes ?? 0), 0);
  return first > 0 && first < planned * RETURN_WEEK_WORTH_SAYING
    ? Math.round(first / 5) * 5
    : null;
}

/** The planner input for a window starting today, from the stored data. */
export function plannerInput(
  data: ArnoldDataset,
  profile: ArnoldRunProfile,
  today: string,
  sessions: readonly WeekSessionInput[],
  fixed_runs: readonly FixedRunInput[],
  focus?: TrainingFocus,
  timezone?: string,
): WeekPlannerInput {
  const strength = strengthDays(data);
  const active = activeRunPlan(data);
  const zones = referenceTempoZones(referenceOf(profile), today);
  return {
    today,
    profile: weekProfile(profile),
    history: historyOf(data),
    focus: focus ?? defaultFocus(profile, strength.length),
    has_strength: strength.length > 0,
    sessions,
    strength_days: strength,
    fixed_runs,
    paces: zones.value,
    hr_zones: null,
    block_start: timezone === undefined ? null : planSince(data, timezone),
    plan_minutes: planStartMinutes(
      active?.sessions ?? [],
      runExperience(profile),
    ),
    plan_runs: (active?.sessions ?? []).map((s) => ({
      run_type: s.run_type,
      level: s.template.level,
    })),
    returning: isLongRunBreak(runSetupOf(data)?.run_gap ?? null),
  };
}

/**
 * The usual strength days of the given dates: the strength days of the last 28
 * days laid onto them by weekday (what the user does on a Tuesday is expected
 * again). A day with any heavy leg day is heavy, otherwise an unknown one stays
 * unknown. Dates with no usual strength day are left out.
 */
export function projectStrength(
  data: ArnoldDataset,
  today: string,
  dates: readonly string[],
): StrengthDay[] {
  const past = strengthDays(data).filter((d) => {
    const age = daysBetween(d.date, today);
    return age >= 0 && age < 28;
  });
  const projected: StrengthDay[] = [];
  for (const date of dates) {
    const same = past.filter((d) => weekdayOf(d.date) === weekdayOf(date));
    if (!same.length) continue;
    projected.push({
      date,
      leg_sets: same.some((d) => d.leg_sets === null)
        ? null
        : Math.max(...same.map((d) => d.leg_sets ?? 0)),
      heavy_legs: same.some((d) => d.heavy_legs === true)
        ? true
        : same.some((d) => d.heavy_legs === null)
          ? null
          : false,
      planned: true,
    });
  }
  return projected;
}

/** What is known about the strength days at `dates`: done ones up to today, usual ones after. */
export function strengthAround(
  data: ArnoldDataset,
  today: string,
  dates: readonly string[],
): StrengthDay[] {
  const done = strengthDays(data);
  return dates.flatMap((date) =>
    compareDate(date, today) <= 0
      ? done.filter((d) => d.date === date)
      : projectStrength(data, today, [date]),
  );
}

export interface WeekSetup {
  readonly today: string;
  readonly plan: ArnoldPlanVersion;
  readonly profile: ArnoldRunProfile;
  /** Sessions of the plan; the ones planned in the window already are not in `todo`. */
  readonly sessions: readonly ArnoldPlanRunSession[];
  readonly todo: readonly WeekSessionInput[];
  readonly strength: readonly StrengthDay[];
  readonly input: WeekPlannerInput;
}

/**
 * Everything `scheduleRunWeek` needs, from the stored data. Fails closed with
 * a clear message when the plan or the profile is missing: Arnold never plans
 * a week on guesses. A plan from the week scaffold uses its priority.
 */
export function buildWeekSetup(
  data: ArnoldDataset,
  today: string,
  focus?: TrainingFocus,
  timezone?: string,
): WeekSetup {
  const profile = effectiveRunProfile(data);
  if (!profile)
    throw new WriteError(
      "VALIDATION_ERROR",
      "Es gibt noch kein Laufprofil. Erst mit update_run_profile Ziel, Erfahrung und Läufe pro Woche festhalten (Angaben des Nutzers, nie schätzen).",
    );
  const active = activeRunPlan(data);
  if (!active)
    throw new WriteError(
      "VALIDATION_ERROR",
      "Der aktive Plan hat keine Laufeinheiten. Erst im Planentwurf Laufeinheiten ergänzen (update_plan_draft mit add_run_session) und den Plan aktivieren.",
    );
  const window = Array.from({ length: WINDOW_DAYS }, (_, i) =>
    addDays(today, i),
  );
  const inWindow = new Set(window);
  const sessionIds = new Set(active.sessions.map((s) => s.session_id));
  // Planned runs in the window stay as they are (they count in the week) and
  // a session that already has one is not planned a second time.
  const planned = data.workouts.filter(
    (w) =>
      w.activity_type === "run" &&
      w.status === "planned" &&
      inWindow.has(w.workout_date_local),
  );
  const runOf = new Map(data.runs.map((r) => [r.workout_id, r]));
  const covered = new Set(
    planned
      .filter(
        (w) =>
          w.plan_version_id === active.plan.plan_version_id &&
          w.session_id !== null &&
          sessionIds.has(w.session_id),
      )
      .map((w) => w.session_id!),
  );
  const fixed_runs: FixedRunInput[] = planned.flatMap((w) => {
    const run = runOf.get(w.workout_id);
    if (!run) return [];
    const totals = run.prescription ? plannedTotals(run.prescription) : null;
    return [
      {
        workout_id: w.workout_id,
        date: w.workout_date_local,
        run_type: run.run_type,
        minutes: totals?.total_s != null ? totals.total_s / 60 : null,
      },
    ];
  });
  const todo = weekSessionInputs(
    active.sessions.filter((s) => !covered.has(s.session_id)),
    runGrowthOf(active.plan, active.sessions),
  );
  const strength = strengthDays(data);
  // The user's stated focus first; route v2: the scaffold's priority.
  const input = plannerInput(
    data,
    profile,
    today,
    todo,
    fixed_runs,
    focus ?? scaffoldFocus(active.plan) ?? undefined,
    timezone,
  );
  return {
    today,
    plan: active.plan,
    profile,
    sessions: active.sessions,
    todo,
    strength,
    input,
  };
}

/**
 * `pain_next_day` is the user's answer in this very call (W6-09): it only
 * decides the step up of a run-walk level and is never stored or logged.
 */
export const proposeWeek = (
  setup: WeekSetup,
  pain_next_day?: boolean,
): RunWeekSchedule =>
  scheduleRunWeek(
    pain_next_day === undefined
      ? setup.input
      : { ...setup.input, pain_next_day },
  );

/** Names exactly what the user is shown, so a confirmation cannot be for another plan. */
export function previewHash(
  setup: WeekSetup,
  schedule: RunWeekSchedule,
): string {
  return fingerprint({
    plan_version_id: setup.plan.plan_version_id,
    today: setup.today,
    runs: schedule.runs.map((r) => [
      r.date,
      r.session_id,
      r.run_type,
      r.level,
      r.environment,
      Math.round(r.minutes * 100),
    ]),
    levels: levelChanges(setup, schedule).map((l) => [
      l.session_id,
      l.from,
      l.to,
    ]),
  });
}

/** The levels the sessions get after this planning (only unchanged-type runs move them). */
export function levelChanges(setup: WeekSetup, schedule: RunWeekSchedule) {
  const rows = new Map(setup.sessions.map((s) => [s.session_id, s]));
  return schedule.runs.flatMap((run: ScheduledRun) => {
    const row = rows.get(run.session_id);
    // A run converted this week (another type) leaves the progression alone.
    if (!row || run.run_type !== run.session_run_type) return [];
    return [
      {
        session_id: run.session_id,
        session_name: run.session_name,
        from: row.template.level,
        to: run.level,
      },
    ];
  });
}

const minutesOf = (seconds: number | null) =>
  seconds === null ? null : seconds / 60;

/** A run of the proposal for the tool answer. */
export function proposedRun(
  run: ScheduledRun,
  sessions: readonly ArnoldPlanRunSession[],
): RunWeekRun {
  const row = sessions.find((s) => s.session_id === run.session_id);
  return {
    workout_id: null,
    session_id: run.session_id,
    name: run.session_name,
    run_type: run.run_type,
    environment: run.environment,
    status: "proposed",
    level: run.level,
    minutes: run.minutes,
    minutes_reserved: run.minutes_reserved,
    intense_minutes: run.intense_minutes,
    timer_s: null,
    distance_m: null,
    rpe: null,
    changed:
      run.run_type !== run.session_run_type ||
      (row?.template.minutes != null &&
        (run.minutes < row.template.minutes[0] ||
          run.minutes > row.template.minutes[1])),
    steps: runSteps(run.plan.prescription),
  };
}

/** A stored run workout of the week. */
export function storedRun(
  data: ArnoldDataset,
  workout: ArnoldWorkout,
  today: string,
  sessions: readonly ArnoldPlanRunSession[],
): RunWeekRun | null {
  if (workout.status === "voided" || workout.status === "in_progress")
    return null;
  const run = data.runs.find((r) => r.workout_id === workout.workout_id);
  if (!run) return null;
  const totals = run.prescription ? plannedTotals(run.prescription) : null;
  const session = sessions.find((s) => s.session_id === workout.session_id);
  const done = workout.status === "completed";
  const missed =
    workout.status === "planned" &&
    compareDate(workout.workout_date_local, today) < 0;
  return {
    workout_id: workout.workout_id,
    session_id: workout.session_id,
    name: workout.session_name_snapshot ?? run.prescription?.n ?? run.run_type,
    run_type: run.run_type,
    environment: run.environment,
    status: done
      ? "completed"
      : workout.status === "cancelled"
        ? "cancelled"
        : missed
          ? "missed"
          : "planned",
    level:
      workout.status === "planned" && session ? session.template.level : null,
    minutes: minutesOf(done ? null : (totals?.total_s ?? null)),
    minutes_reserved: false,
    intense_minutes: null,
    timer_s: done ? run.timer_s : null,
    distance_m: done ? run.distance_m : null,
    rpe: done ? run.rpe : null,
    changed: false,
    ...(workout.status === "planned" && !missed && run.prescription
      ? { steps: runSteps(run.prescription) }
      : {}),
  };
}

/** Strength workouts of the days [from, to], with their leg load. */
export function strengthOfDays(data: ArnoldDataset, from: string, to: string) {
  return data.workouts
    .filter(
      (w) =>
        isStrengthWorkout(w) &&
        (w.status === "completed" ||
          w.status === "planned" ||
          w.status === "in_progress") &&
        compareDate(w.workout_date_local, from) >= 0 &&
        compareDate(w.workout_date_local, to) <= 0,
    )
    .map((w) => ({
      date: w.workout_date_local,
      workout: {
        workout_id: w.workout_id,
        name: w.session_name_snapshot ?? null,
        // Started, not finished: still to do, and the same session.
        status:
          w.status === "completed"
            ? ("completed" as const)
            : ("planned" as const),
        ...(w.status === "in_progress" ? { started: true } : {}),
        ...(w.status === "completed"
          ? legLoadOfWorkout(data, w.workout_id)
          : { working_sets: null, leg_sets: null, heavy_legs: null }),
      },
    }));
}

/** The newest active plan version; null without one. */
function activePlan(data: ArnoldDataset): ArnoldPlanVersion | null {
  return (
    data.plans
      .filter((p) => p.status === "active" && p.activated_at_utc !== null)
      .sort((a, b) =>
        b.activated_at_utc!.localeCompare(a.activated_at_utc!),
      )[0] ?? null
  );
}

/** The strength sessions of a plan version with their usual weekday. */
function strengthUnits(
  data: ArnoldDataset,
  planVersionId: string,
): PlanWeekUnit[] {
  return sessionsOfVersion(data.planItems, planVersionId).map((s, i) => {
    const days = new Set(s.items.map((x) => x.source.preferred_weekday));
    return {
      kind: "strength",
      session_id: s.session_id,
      name: s.session_name,
      weekday: days.size === 1 ? ([...days][0] ?? null) : null,
      order: i + 1,
    };
  });
}

/** The units of the plan still open in the week of `week_start`. */
function openUnitsOfWeek(
  data: ArnoldDataset,
  week_start: string,
  today: string,
  timezone: string,
): (RunWeekPlanUnit & { date: string | null })[] {
  const plan = activePlan(data);
  if (!plan) return [];
  const week_end = addDays(week_start, 6);
  // A past week only counts when this very version held it from its start;
  // the running week counts from the day the plan began.
  const past = compareDate(week_end, today) < 0;
  const since = planSince(
    data,
    timezone,
    past ? plan.plan_version_id : undefined,
  )!;
  if (past && compareDate(since, week_start) > 0) return [];

  const runs = activeRunPlan(data)?.sessions ?? [];
  const adjustments = (data.planAdjustments ?? [])
    .filter((a) => a.status === "confirmed")
    .map((a) => {
      // The temporary version keeps no weekdays: they come from the plan it
      // stands in for, by session id.
      const planned = new Map(
        strengthUnits(data, a.base_plan_version_id).map((u) => [
          u.session_id,
          u.weekday,
        ]),
      );
      return {
        start: a.start_date_local,
        end: a.end_date_local,
        today_only: isSingleDayAdjustment(a),
        units: strengthUnits(data, a.plan_version_id).map((u) => ({
          ...u,
          weekday: u.weekday ?? planned.get(u.session_id) ?? null,
        })),
      };
    });
  const inWeek = data.workouts.filter(
    (w) =>
      compareDate(w.workout_date_local, week_start) >= 0 &&
      compareDate(w.workout_date_local, week_end) <= 0,
  );
  const cardio = (data.planCardioSessions ?? []).filter(
    (s) => s.plan_version_id === plan.plan_version_id && s.status === "active",
  );
  const cardioSession = new Map(
    (data.cardioResults ?? []).map((r) => [r.workout_id, r.session_id]),
  );
  const profile = data.runProfiles[0];
  const open = openPlanUnits({
    race:
      profile && profile.goal !== "fitness" && profile.race_date !== null
        ? {
            date: profile.race_date,
            until: addDays(
              profile.race_date,
              POST_RACE_NO_HARD_DAYS[profile.goal],
            ),
          }
        : null,
    week_start,
    today,
    since,
    units: [
      ...strengthUnits(data, plan.plan_version_id),
      ...runs.map((s) => ({
        kind: "run" as const,
        session_id: s.session_id,
        name: runCardName(s.session_name, s.run_type),
        weekday: s.preferred_weekday,
        order: s.session_order,
        demanding: isHardRun(s.run_type) || s.run_type === "long",
      })),
      ...cardio.map((s) => ({
        kind: "cardio" as const,
        session_id: s.session_id,
        name: s.session_name,
        weekday: s.preferred_weekday ?? null,
        order: s.session_order,
      })),
    ],
    adjustments,
    trainings: inWeek.flatMap((w) => {
      const kind = isStrengthWorkout(w)
        ? "strength"
        : w.activity_type === "run" || w.activity_type === "cardio"
          ? w.activity_type
          : null;
      // Cardio right after strength is part of that training, not the
      // plan's own cardio unit.
      const finisher =
        kind === "cardio" &&
        w.session_id === null &&
        w.session_name_snapshot === CARDIO_AFTER_STRENGTH;
      // A discarded strength workout leaves its unit open; a run or cardio
      // called off stays called off.
      const discarded = kind === "strength" && w.status === "cancelled";
      return kind === null || finisher || discarded || w.status === "voided"
        ? []
        : [
            {
              kind,
              session_id:
                w.session_id ?? cardioSession.get(w.workout_id) ?? null,
              name: w.session_name_snapshot ?? null,
              date: w.workout_date_local,
              completed: w.status === "completed",
            } as const,
          ];
    }),
  });
  return open.map((u) => {
    const session =
      u.kind === "run" ? runs.find((s) => s.session_id === u.session_id) : null;
    const fixed =
      u.kind === "cardio"
        ? cardio.find((s) => s.session_id === u.session_id)?.minutes
        : undefined;
    const minutes =
      session?.template.minutes ??
      (fixed === undefined ? null : ([fixed, fixed] as const));
    return {
      ...u,
      run_type: session?.run_type ?? null,
      minutes_min: minutes?.[0] ?? null,
      minutes_max: minutes?.[1] ?? null,
    };
  });
}

/**
 * The open units of the plan per day of [from, to], and those without a day.
 * `kinds` limits them: a run proposal already stands for the plan's runs.
 */
export function planUnits(
  data: ArnoldDataset,
  from: string,
  to: string,
  today: string,
  timezone: string,
  kinds: readonly RunWeekPlanUnit["kind"][] = ["strength", "run", "cardio"],
) {
  const open: RunWeekPlanUnit[] = [];
  const byDate = new Map<string, RunWeekPlanUnit[]>();
  for (
    let week = weekStart(from);
    compareDate(week, to) <= 0;
    week = addDays(week, 7)
  )
    for (const { date, ...unit } of openUnitsOfWeek(
      data,
      week,
      today,
      timezone,
    )) {
      if (!kinds.includes(unit.kind)) continue;
      if (date === null) {
        // Named once, for the week the range starts in.
        if (week === weekStart(from)) open.push(unit);
      } else if (compareDate(date, from) >= 0 && compareDate(date, to) <= 0)
        byDate.set(date, [...(byDate.get(date) ?? []), unit]);
    }
  return { open, byDate };
}

/** Done cardio trainings of the days [from, to]; runs are not among them. */
function cardioOfDays(data: ArnoldDataset, from: string, to: string) {
  const results = new Map(
    (data.cardioResults ?? []).map((r) => [r.workout_id, r]),
  );
  return data.workouts
    .filter(
      (w) =>
        isCardioWorkout(w) &&
        w.status === "completed" &&
        compareDate(w.workout_date_local, from) >= 0 &&
        compareDate(w.workout_date_local, to) <= 0,
    )
    .map((w) => ({
      date: w.workout_date_local,
      workout: {
        workout_id: w.workout_id,
        name: w.session_name_snapshot ?? "Cardio",
        status: "completed" as const,
        modality: results.get(w.workout_id)?.modality ?? null,
        minutes: results.get(w.workout_id)?.minutes ?? null,
      },
    }));
}

/** The days [from, to] with stored runs, strength and cardio, for both week tools. */
export function weekDays(
  data: ArnoldDataset,
  from: string,
  to: string,
  today: string,
  sessions: readonly ArnoldPlanRunSession[],
  extraRuns: readonly { date: string; run: RunWeekRun }[] = [],
  planned: ReadonlyMap<string, RunWeekPlanUnit[]> = new Map(),
) {
  const strength = strengthOfDays(data, from, to);
  const cardio = cardioOfDays(data, from, to);
  const days = [];
  for (let date = from; compareDate(date, to) <= 0; date = addDays(date, 1)) {
    const runs = [
      ...data.workouts
        .filter(
          (w) => w.activity_type === "run" && w.workout_date_local === date,
        )
        .map((w) => storedRun(data, w, today, sessions))
        .filter((r): r is RunWeekRun => r !== null),
      ...extraRuns.filter((e) => e.date === date).map((e) => e.run),
    ];
    days.push({
      date,
      weekday: weekdayOf(date),
      is_today: date === today,
      runs,
      strength: strength.filter((s) => s.date === date).map((s) => s.workout),
      cardio: cardio.filter((c) => c.date === date).map((c) => c.workout),
      planned: planned.get(date) ?? [],
    });
  }
  return days;
}

/** The preview of the proposal in the shape of the tool answer. */
export function previewResult(
  data: ArnoldDataset,
  setup: WeekSetup,
  schedule: RunWeekSchedule,
  timezone: string,
): ScheduleRunWeekResult {
  const to = addDays(setup.today, WINDOW_DAYS - 1);
  const levels = levelChanges(setup, schedule);
  const plan = planUnits(data, setup.today, to, setup.today, timezone, [
    "strength",
    "cardio",
  ]);
  return {
    rules_version: schedule.rules_version,
    from: setup.today,
    to,
    phase: schedule.context.phase,
    deload: schedule.context.deload,
    volume_cap_minutes: schedule.context.volume.minutes,
    max_hard: schedule.context.max_hard,
    preview_hash: previewHash(setup, schedule),
    days: weekDays(
      data,
      setup.today,
      to,
      setup.today,
      setup.sessions,
      schedule.runs.map((run) => ({
        date: run.date,
        run: proposedRun(run, setup.sessions),
      })),
      plan.byDate,
    ),
    open_units: plan.open,
    dropped: schedule.dropped.map((d) => ({
      session_id: d.session_id,
      session_name:
        setup.sessions.find((s) => s.session_id === d.session_id)
          ?.session_name ?? d.session_id,
      reason: d.reason,
    })),
    notes: schedule.notes.map((n) => ({
      code: n.code,
      text: n.text,
      ...(n.date ? { date: n.date } : {}),
      ...(n.session_id ? { session_id: n.session_id } : {}),
    })),
    levels: levels.filter((l) => l.from !== l.to),
    violations: schedule.check.violations.map((v) => v.text),
  };
}
