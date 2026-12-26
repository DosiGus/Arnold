import type { RunEnvironment, RunType } from "../../shared/run-contract.js";
import {
  addDays,
  compareDate,
  daysBetween,
  isCalendarDate,
  weekStart,
} from "../period.js";
import {
  POST_RACE_EASED_DAYS,
  POST_RACE_FIRST_RUN_MAX_MIN,
  POST_RACE_NO_HARD_DAYS,
  POST_RACE_VOLUME_FACTOR,
  RACE_EVE_RUN_MIN,
  RACE_LAST_DAYS_RUN_MAX_MIN,
  TAPER,
  TAPER_LAST_HARD_DAYS_BEFORE,
  TOLERANCE_SHARE,
} from "../planner/constants.js";
import { weekVolumeCap } from "../planner/template-runs.js";
import { runWalkShortestMinutes } from "./prescription.js";
import {
  CONTINUOUS_MINUTES,
  runExperience,
  type RunExperience,
} from "./catalog.js";

/**
 * Context of a planning week (ARN-RUN, spec "Wochenplanung"): everything the
 * week rules need that follows from the profile, the run history and today's
 * date — experience, pause and re-entry, block phase and tapering, the 3:1
 * cycle, the volume cap, the long-run cap and the number of hard runs
 * allowed. Pure: no I/O, no clock; today is an argument.
 *
 * The planning week is the window of seven days from today (what
 * `schedule_run_week` plans); "Vorwoche" is the seven days before it. Hard
 * runs are also counted per calendar week (Monday to Sunday). Calendar days
 * come only from `workout_date_local`.
 */

/* ---------------------------------------------------------------- values */

/** Share of the planned running time that is easy (zone 1–2), at least. */
export const EASY_SHARE_MIN = 0.8;
/** Hard runs per week, at most (spec: two; beginners one). */
export const MAX_HARD_RUNS = 2;
export const MAX_HARD_RUNS_BEGINNER = 1;
/** With strength as the main goal (spec "Interferenz"). */
export const MAX_HARD_RUNS_STRENGTH_FOCUS = 1;
/** In the base phase of a race block (engine decision). */
export const MAX_HARD_RUNS_BASE_PHASE = 1;
/** Beginners: the first four weeks only strides, no hard run. */
export const BEGINNER_FIRST_WEEKS_DAYS = 28;
/**
 * Long run: share of the week's running time, at most — depending on how many
 * runs the week has (RUN-013). A flat 30 % made the long run impossible for
 * hybrid athletes with three runs (it would have to be a 45-minute run next to
 * two 20-minute runs, so it always became an easy run). The fewer the runs,
 * the larger the share a long run has to take; from five runs on the
 * classic 30 % rule holds. One run is the whole week: no meaningful share.
 * Planner and checker both read the limit here, so they never disagree.
 */
export const LONG_SHARE_MAX_BY_RUNS = {
  1: 1,
  2: 0.5,
  3: 0.4,
  4: 0.35,
  5: 0.3,
} as const;
/**
 * Long run share limit for a week with `runCount` runs (planned runs in the
 * window). With two runs an experienced runner gets the tolerance the planner
 * gives (`template-runs.ts`): at half of the week the long run could never be
 * longer than the other one.
 */
export function longShareMax(
  runCount: number,
  experience: RunExperience = "beginner",
): number {
  const n = Math.max(1, Math.min(5, Math.floor(runCount)));
  if (n === 2 && experience !== "beginner")
    return LONG_SHARE_MAX_BY_RUNS[2] * (1 + TOLERANCE_SHARE);
  return LONG_SHARE_MAX_BY_RUNS[n as 1 | 2 | 3 | 4 | 5];
}
/** Long run: minutes longer than the longest run of the last four weeks, at most. */
export const LONG_GROWTH_MAX_MIN = 15;
/** Weekly volume (time) over the week before, at most. */
export const VOLUME_GROWTH_MAX = 0.1;
/** Build weeks before a deload week (3:1). */
export const BUILD_WEEKS = 3;
/** Volume of a deload week relative to the week before (−25 %). */
export const DELOAD_FACTOR = 0.75;
/** A week at or under this share of the week before counts as easier (deload, pause). */
export const DELOAD_DETECT_SHARE = 0.8;
/** Hard runs need at least this many calendar days between them (48 h). */
export const HARD_SPACING_DAYS = 2;
/** Re-entry after a pause (full days without a run before today). */
export const REENTRY = {
  short: { over_days: 7, factor: 0.8 },
  long: { over_days: 14, factor: 0.65 },
  restart: { over_days: 28 },
} as const;
/** Block phases: weeks of peak and build before the taper. */
export const PEAK_WEEKS = 2;
export const BUILD_PHASE_WEEKS = {
  "5k": 4,
  "10k": 4,
  half_marathon: 5,
} as const;
/** Under this many weeks a block has only build and taper (with a hint). */
export const SHORT_BLOCK_WEEKS = 6;
/** Weekly minutes when neither history nor profile knows the volume. */
export const DEFAULT_START_MINUTES: Readonly<Record<RunExperience, number>> = {
  beginner: 60,
  intermediate: 120,
  advanced: 180,
};

/* ----------------------------------------------------------------- input */

export type RunGoal = "fitness" | "5k" | "10k" | "half_marathon";
export type RaceGoal = Exclude<RunGoal, "fitness">;
export type TrainingFocus = "running" | "strength";

/** The run profile fields the week rules read (`run_profiles`). */
export interface WeekRunProfile {
  readonly goal: RunGoal;
  readonly race_date: string | null;
  readonly running_experience_months: number | null;
  readonly runs_per_week: number;
  /** 1 = Monday … 7 = Sunday. */
  readonly long_run_weekday: number | null;
  readonly preferred_environment: RunEnvironment;
  readonly base_minutes_per_week: number | null;
  readonly longest_run_4w_min: number | null;
  /** The user's upper limit of the long run in minutes; absent or null = none. */
  readonly long_run_minutes_max?: number | null;
}

/**
 * A run from the history. Only completed runs count; `timer_s` null means the
 * duration is unknown (never 0).
 */
export interface WeekHistoryRun {
  readonly workout_date_local: string;
  readonly run_type: RunType;
  readonly status:
    "planned" | "in_progress" | "completed" | "cancelled" | "voided";
  readonly timer_s: number | null;
  /** Only read for a test or race: which distance it was. */
  readonly distance_m?: number | null;
  /** Minutes Arnold prescribed; null or absent = the user's own run. */
  readonly planned_minutes?: number | null;
}

/** A run of the plan, as far as the shortest possible week needs it. */
export interface PlanRunShape {
  readonly run_type: RunType;
  readonly level: number;
}

export interface WeekContextInput {
  /** Today in the user's time zone (`YYYY-MM-DD`), the first day of the window. */
  readonly today: string;
  readonly profile: WeekRunProfile;
  readonly history: readonly WeekHistoryRun[];
  /** Main goal; null = running for a race goal, else strength if strength days exist. */
  readonly focus?: TrainingFocus | null;
  /** True when the user also trains strength (decides the default focus). */
  readonly has_strength?: boolean;
  /** First day of the race block (e.g. when the goal was set); null = today. */
  readonly block_start?: string | null;
  /**
   * The user said the last months held no running (setup: a break of three
   * months or more). Without any run yet that is a re-entry, not a fresh
   * start; once runs exist the history says it.
   */
  readonly returning?: boolean;
  /**
   * The run sessions of the plan: how short a deload week can get. Absent =
   * every run can be a beginner's shortest easy run.
   */
  readonly plan_runs?: readonly PlanRunShape[];
  /**
   * Minutes of the plan's own week as it starts (`planStartMinutes`). Where
   * nobody named a weekly volume the first week is that week, so the plan
   * card and the first week say the same. Null = unknown: the cautious default.
   */
  readonly plan_minutes?: number | null;
}

/* ---------------------------------------------------------------- output */

export type WeekPhase =
  "none" | "base" | "build" | "peak" | "taper" | "race_over";
export type Reentry = "none" | "short" | "long" | "restart" | "new";

export type VolumeBasis =
  | "previous_week"
  | "before_deload"
  | "before_pause"
  | "before_taper"
  | "before_race"
  | "profile"
  | "plan"
  | "default";

export interface WeekNote {
  readonly code: WeekNoteCode;
  readonly text: string;
  readonly date?: string;
  readonly session_id?: string;
}

export const WEEK_NOTE_CODES = [
  "assumed_volume",
  "partly_unknown_volume",
  "unknown_longest_run",
  "reentry",
  "deload",
  "return_after_deload",
  "phase",
  "short_block",
  "taper",
  "race_day",
  "race_over",
  "post_race",
  "beginner_first_weeks",
  "strength_focus",
  "hard_on_leg_day",
  "easy_on_leg_day",
  "unknown_leg_load",
  "session_dropped",
  "session_converted",
  "session_shortened",
  "level_lowered",
  "adaptation",
  "slow_down",
  "fixed_run",
  "environment_changed",
] as const;
export type WeekNoteCode = (typeof WEEK_NOTE_CODES)[number];

export interface VolumeCap {
  /** Planned minutes of the window, at most. */
  readonly minutes: number;
  /** Volume the cap is derived from, with its source. */
  readonly reference_minutes: number;
  readonly basis: VolumeBasis;
  /** True when some completed runs had no duration (the known part is used). */
  readonly partly_unknown: boolean;
  /** Why the cap is what it is, in German. */
  readonly reasons: readonly string[];
}

/** The days after a race or test (F103): nothing hard and no long run. */
export interface RaceRecovery {
  /** Day of the race. */
  readonly date: string;
  readonly distance: RaceGoal;
  /** Last day without a hard or long run. */
  readonly until: string;
}

export interface WeekContext {
  readonly today: string;
  /** The seven days from today. */
  readonly window: readonly string[];
  readonly experience: RunExperience;
  /** Whose run lengths apply: a beginner's while coming back from a break. */
  readonly length_experience: RunExperience;
  /** Whose run-walk rhythm applies: as above, but a deload never changes it. */
  readonly walk_experience: RunExperience;
  /** Shortest easy run while coming back from a break; null = the usual one. */
  readonly short_run_minutes: number | null;
  readonly beginner_first_weeks: boolean;
  readonly focus: TrainingFocus;
  /** Full days without a run before today; null without any run. */
  readonly pause_days: number | null;
  readonly reentry: Reentry;
  readonly phase: WeekPhase;
  readonly race_date: string | null;
  /** Distance of the race ahead; null without one. */
  readonly race_goal: RaceGoal | null;
  readonly deload: boolean;
  /** Races and tests whose recovery reaches into the window. */
  readonly recoveries: readonly RaceRecovery[];
  /** True when a race behind the user lowers the volume of this week. */
  readonly after_race: boolean;
  readonly volume: VolumeCap;
  /** Longest run of the last four weeks; null = unknown. */
  readonly longest_4w_min: number | null;
  /** Minutes of a long run, at most (growth rule and the user's limit). */
  readonly long_cap_min: number;
  /** True when the user's upper limit sets `long_cap_min`, not the growth rule. */
  readonly long_cap_by_user: boolean;
  /** Hard runs in the window and in each calendar week, at most. */
  readonly max_hard: number;
  readonly max_hard_reasons: readonly string[];
  readonly notes: readonly WeekNote[];
}

/* --------------------------------------------------------------- helpers */

/** Fail closed: a date that is not a real calendar day is an error, never a guess. */
export function day(date: string): string {
  if (!isCalendarDate(date))
    throw new RangeError(`Kein Kalenderdatum: ${date}`);
  return date;
}

/** 1 = Monday … 7 = Sunday. */
export const weekdayOf = (date: string) =>
  daysBetween(weekStart(date), date) + 1;

export const WEEKDAY_NAMES = [
  "Montag",
  "Dienstag",
  "Mittwoch",
  "Donnerstag",
  "Freitag",
  "Samstag",
  "Sonntag",
] as const;

/** "Mittwoch, 18.11." */
export function dayLabel(date: string): string {
  return `${WEEKDAY_NAMES[weekdayOf(date) - 1]}, ${date.slice(8, 10)}.${date.slice(5, 7)}.`;
}

export const floor5 = (minutes: number) => Math.floor(minutes / 5) * 5;

const completedBefore = (history: readonly WeekHistoryRun[], today: string) =>
  history.filter(
    (run) =>
      run.status === "completed" &&
      compareDate(day(run.workout_date_local), today) < 0,
  );

/** Minutes of completed runs in [from, to]; null when none of them has a duration. */
export function minutesBetween(
  runs: readonly WeekHistoryRun[],
  from: string,
  to: string,
): { minutes: number; runs: number; unknown: number } {
  let minutes = 0;
  let count = 0;
  let unknown = 0;
  for (const run of runs) {
    const date = run.workout_date_local;
    if (compareDate(date, from) < 0 || compareDate(date, to) > 0) continue;
    count += 1;
    if (run.timer_s === null) unknown += 1;
    else minutes += run.timer_s / 60;
  }
  return { minutes, runs: count, unknown };
}

/**
 * Longest easy run on a day right before a race (F47, F103): short two days
 * before, 15 to 20 minutes the day before. Null on every other day.
 */
export function raceEveMinutes(
  race_date: string | null,
  date: string,
): number | null {
  if (race_date === null) return null;
  const left = daysBetween(date, race_date);
  if (left <= 0 || left >= TAPER_LAST_HARD_DAYS_BEFORE) return null;
  return left === 1 ? RACE_EVE_RUN_MIN[1] : RACE_LAST_DAYS_RUN_MAX_MIN;
}

const isRace = (goal: RunGoal): goal is RaceGoal => goal !== "fitness";

/* ----------------------------------------------------------------- phase */

export interface PhaseInfo {
  readonly phase: WeekPhase;
  readonly days_to_race: number | null;
  readonly short_block: boolean;
}

/**
 * Block phase on `date` (spec: Grundlage, Aufbau, Spitze, Tapering). The
 * phases count back from the race: taper days, then the peak weeks, then the
 * build weeks, everything earlier is base. A block under six weeks (from
 * `block_start`) has only build and taper.
 */
export function blockPhase(
  profile: Pick<WeekRunProfile, "goal" | "race_date">,
  date: string,
  block_start: string | null = null,
): PhaseInfo {
  day(date);
  if (!isRace(profile.goal) || profile.race_date === null)
    return { phase: "none", days_to_race: null, short_block: false };
  const race = day(profile.race_date);
  const toRace = daysBetween(date, race);
  if (toRace < 0)
    return { phase: "race_over", days_to_race: toRace, short_block: false };
  const taper = TAPER[profile.goal].days;
  const start = block_start === null ? date : day(block_start);
  const blockDays = daysBetween(
    compareDate(start, date) < 0 ? start : date,
    race,
  );
  const short = blockDays < SHORT_BLOCK_WEEKS * 7;
  if (toRace <= taper)
    return { phase: "taper", days_to_race: toRace, short_block: short };
  if (short) return { phase: "build", days_to_race: toRace, short_block: true };
  const beforeTaper = toRace - taper;
  if (beforeTaper <= PEAK_WEEKS * 7)
    return { phase: "peak", days_to_race: toRace, short_block: false };
  if (beforeTaper <= (PEAK_WEEKS + BUILD_PHASE_WEEKS[profile.goal]) * 7)
    return { phase: "build", days_to_race: toRace, short_block: false };
  return { phase: "base", days_to_race: toRace, short_block: false };
}

const PHASE_NAMES: Record<WeekPhase, string> = {
  none: "ohne Wettkampf",
  base: "Grundlage",
  build: "Aufbau",
  peak: "Spitze",
  taper: "Tapering",
  race_over: "nach dem Wettkampf",
};
export const phaseName = (phase: WeekPhase) => PHASE_NAMES[phase];

/* --------------------------------------------------------------- context */

/** Start volume from the profile, else the plan's own week, else the default of the experience. */
function profileVolume(
  profile: WeekRunProfile,
  experience: RunExperience,
  plan_minutes: number | null,
) {
  const minutes = profile.base_minutes_per_week;
  if (minutes !== null && Number.isFinite(minutes) && minutes > 0)
    return { minutes, basis: "profile" as const };
  return plan_minutes !== null && plan_minutes > 0
    ? { minutes: plan_minutes, basis: "plan" as const }
    : { minutes: DEFAULT_START_MINUTES[experience], basis: "default" as const };
}

/**
 * Share of the usual volume in the window before a race, day by day (F47):
 * a day before the taper counts in full, a day in it with the taper's
 * factor, a day after the race with that of the recovery. The race itself
 * is not part of the volume.
 */
function taperShare(
  goal: RaceGoal,
  race_date: string,
  window: readonly string[],
  usual_minutes: number,
): number {
  const { days } = taperOf(goal, usual_minutes);
  const factor = (date: string) => {
    const left = daysBetween(date, race_date);
    if (left < 0) return POST_RACE_VOLUME_FACTOR;
    return left > days ? 1 : taperOf(goal, usual_minutes, left).factor;
  };
  return window.reduce((sum, date) => sum + factor(date), 0) / window.length;
}

/** Taper days and factor of a distance (F47); little volume tapers shorter (R-F47-08). */
function taperOf(goal: RaceGoal, usual_minutes: number, days_left = Infinity) {
  if (usual_minutes < TAPER.low_volume.below_min_per_week)
    return TAPER.low_volume;
  const taper = TAPER[goal];
  // The race week is the race day and the six days before it.
  return "factor_last_week" in taper && days_left < 7
    ? { days: taper.days, factor: taper.factor_last_week }
    : taper;
}

/**
 * The usual week up to and including `last_day`: the seven days, or the ones
 * before them when these were easier (a deload week is not the usual one).
 */
function usualWeek(runs: readonly WeekHistoryRun[], last_day: string) {
  const week = (ago: number) =>
    minutesBetween(
      runs,
      addDays(last_day, -7 * ago - 6),
      addDays(last_day, -7 * ago),
    );
  const [last, before] = [week(0), week(1)];
  return last.minutes <= DELOAD_DETECT_SHARE * before.minutes ? before : last;
}

/** Seven-day blocks before today: block 1 is the seven days right before it. */
function blocks(runs: readonly WeekHistoryRun[], today: string, count: number) {
  return Array.from({ length: count }, (_, i) =>
    minutesBetween(
      runs,
      addDays(today, -7 * (i + 1)),
      addDays(today, -7 * i - 1),
    ),
  );
}

/**
 * Build weeks since the last deload, before the week that is being planned.
 * Calendar weeks, so that the answer stays the same during a week; from
 * Friday on the coming week is the one being planned. A deload ends the
 * count when the week really was easier, or when it was due in a week with
 * runs Arnold prescribed: then it was proposed and the user ran on in full,
 * and it must not come back every week. A week without a prescription was
 * never offered one, so there it stays due (imported runs).
 */
function buildWeeks(
  runs: readonly WeekHistoryRun[],
  history: readonly WeekHistoryRun[],
  today: string,
  canEase: (before: number) => boolean,
): { built: number; before: number } {
  const next = weekStart(addDays(today, 3));
  const minutes: number[] = [];
  const add = (index: number, value: number) => {
    while (minutes.length <= index) minutes.push(0);
    minutes[index]! += value;
  };
  const indexOf = (date: string) => daysBetween(weekStart(date), next) / 7 - 1;
  for (const run of runs) {
    const index = indexOf(run.workout_date_local);
    if (index >= 0 && run.timer_s !== null) add(index, run.timer_s / 60);
  }
  // The running week is not over yet: the last seven days stand for it.
  if (compareDate(next, today) > 0 && minutes.length > 0)
    minutes[0] = minutesBetween(
      runs,
      addDays(today, -7),
      addDays(today, -1),
    ).minutes;
  const prescribed = new Set(
    history
      .filter((run) => run.planned_minutes != null && run.status !== "voided")
      .map((run) => indexOf(run.workout_date_local)),
  );
  let built = 0;
  for (let i = minutes.length - 1; i >= 0; i -= 1) {
    const before = minutes[i + 1] ?? 0;
    if (minutes[i]! <= DELOAD_DETECT_SHARE * before || minutes[i] === 0)
      built = 0;
    else if (built >= BUILD_WEEKS && canEase(before) && prescribed.has(i))
      built = 0;
    else built += 1;
  }
  return { built, before: minutes[0] ?? 0 };
}

/** Up to this distance (warm-up included) a test counts as a 5 km race. */
const TEST_5K_MAX_M = 9000;
const TEST_10K_MAX_M = 18_000;
/** The same without a distance (treadmill), in seconds. */
const TEST_5K_MAX_S = 50 * 60;
const TEST_10K_MAX_S = 90 * 60;

/** The race distance of a test run; unknown = the longest (cautious). */
function testDistance(run: WeekHistoryRun): RaceGoal {
  const of = (value: number, short: number, middle: number): RaceGoal =>
    value <= short ? "5k" : value <= middle ? "10k" : "half_marathon";
  if (run.distance_m) return of(run.distance_m, TEST_5K_MAX_M, TEST_10K_MAX_M);
  if (run.timer_s !== null)
    return of(run.timer_s, TEST_5K_MAX_S, TEST_10K_MAX_S);
  return "half_marathon";
}

/**
 * Does the taper begin on one of these days? Then it is the easier week, and
 * a deload right before it would only cost a week of the race block.
 */
function taperStartsWithin(
  profile: WeekRunProfile,
  usual_minutes: number,
  window: readonly string[],
): boolean {
  if (!isRace(profile.goal) || profile.race_date === null) return false;
  const start = addDays(
    day(profile.race_date),
    -taperOf(profile.goal, usual_minutes).days,
  );
  return (
    compareDate(start, window[0]!) >= 0 &&
    // Also on the day after the window: the taper is the very next week.
    daysBetween(window[window.length - 1]!, start) <= 1
  );
}

/** Races and tests up to today, the newest first (the race day also without a stored run). */
function pastRaces(
  profile: WeekRunProfile,
  history: readonly WeekHistoryRun[],
  today: string,
): { date: string; distance: RaceGoal }[] {
  const races = history
    .filter(
      (run) =>
        run.run_type === "test" &&
        run.status === "completed" &&
        compareDate(day(run.workout_date_local), today) < 0,
    )
    .map((run) => ({
      date: run.workout_date_local,
      distance: testDistance(run),
    }));
  if (
    isRace(profile.goal) &&
    profile.race_date !== null &&
    compareDate(profile.race_date, today) < 0
  )
    races.push({ date: profile.race_date, distance: profile.goal });
  return races.sort((a, b) => compareDate(b.date, a.date));
}

/**
 * Races whose recovery reaches into the window: the race day of the profile
 * (as the planner reads it, also without a stored run) and completed tests.
 * One per day, the longer recovery.
 */
function raceRecoveries(
  profile: WeekRunProfile,
  history: readonly WeekHistoryRun[],
  window: readonly string[],
): RaceRecovery[] {
  const today = window[0]!;
  const byDay = new Map<string, RaceRecovery>();
  const add = (date: string, distance: RaceGoal) => {
    const until = addDays(date, POST_RACE_NO_HARD_DAYS[distance]);
    if (compareDate(until, today) < 0) return;
    if (compareDate(date, window[window.length - 1]!) >= 0) return;
    const known = byDay.get(date);
    if (!known || compareDate(known.until, until) < 0)
      byDay.set(date, { date, distance, until });
  };
  if (isRace(profile.goal) && profile.race_date !== null)
    add(day(profile.race_date), profile.goal);
  for (const run of history)
    if (
      run.run_type === "test" &&
      run.status === "completed" &&
      compareDate(day(run.workout_date_local), today) <= 0
    )
      add(run.workout_date_local, testDistance(run));
  return [...byDay.values()].sort((a, b) => compareDate(a.date, b.date));
}

/** True on a day without hard and long runs after a race. */
export const inRecovery = (
  recoveries: readonly RaceRecovery[],
  date: string,
): boolean =>
  recoveries.some(
    (r) => compareDate(date, r.date) > 0 && compareDate(date, r.until) <= 0,
  );

/** A break is over after this long; then the usual lengths apply in any case. */
const SHORT_RUNS_MAX_DAYS = 84;
/** Weeks of running after a break with the shorter runs in any case. */
const SHORT_RUNS_DAYS = 28;

/**
 * The first day of running after the last break: today while the break lasts,
 * else the run that ended it. A break named in the setup counts from the
 * first run Arnold knows. Null without a break.
 */
function returnedOn(
  runs: readonly WeekHistoryRun[],
  today: string,
  paused: boolean,
  returning: boolean,
): string | null {
  if (paused) return today;
  const days = [...new Set(runs.map((r) => day(r.workout_date_local)))].sort(
    compareDate,
  );
  for (let i = days.length - 1; i > 0; i--)
    if (daysBetween(days[i - 1]!, days[i]!) - 1 > REENTRY.short.over_days)
      return days[i]!;
  return returning ? (days[0] ?? today) : null;
}

/** A beginner's shortest easy run: the shortest Arnold plans. */
const SHORTEST_EASY_MIN = CONTINUOUS_MINUTES.base.span.beginner.min;

/**
 * Minutes of the shortest week that keeps all runs: easy runs at a beginner's
 * shortest, run-walk units with the fewest repetitions of their level.
 */
function shortestWeek(
  runs_per_week: number,
  experience: RunExperience,
  plan_runs: readonly PlanRunShape[],
): number {
  let minutes = 0;
  for (let i = 0; i < runs_per_week; i += 1) {
    const run = plan_runs[i];
    minutes +=
      run?.run_type === "run_walk"
        ? runWalkShortestMinutes(experience, run.level)
        : SHORTEST_EASY_MIN;
  }
  return minutes;
}

/**
 * The shortest easy run while coming back from a break or in a deload week:
 * as much of the week's volume as each run can take, from a beginner's
 * shortest up to the usual one, so it grows only as the volume grows. After a
 * break it ends as soon as the volume carries the usual length, or after four
 * weeks of running at that length. Null = the usual one.
 */
function shortRunMinutes(input: {
  runs: readonly WeekHistoryRun[];
  today: string;
  returned: string | null;
  volume: number;
  runs_per_week: number;
  experience: RunExperience;
  /** A deload or taper week. */
  eased: boolean;
}): number | null {
  const usual = CONTINUOUS_MINUTES.base.span[input.experience].min;
  const each = Math.floor(input.volume / input.runs_per_week);
  if (usual <= SHORTEST_EASY_MIN || each >= usual) return null;
  // Else a deload or taper week of usual lengths would not ease anything.
  if (input.eased) return Math.max(SHORTEST_EASY_MIN, each);
  if (input.returned === null) return null;
  const since = daysBetween(input.returned, input.today);
  if (since >= SHORT_RUNS_MAX_DAYS) return null;
  if (since >= SHORT_RUNS_DAYS) {
    const week = minutesBetween(
      input.runs,
      addDays(input.today, -7),
      addDays(input.today, -1),
    );
    const timed = week.runs - week.unknown;
    // Back at the usual length already: it stays.
    if (timed > 0 && week.minutes / timed >= usual) return null;
  }
  return Math.max(SHORTEST_EASY_MIN, each);
}

export function weekContext(input: WeekContextInput): WeekContext {
  const today = day(input.today);
  const profile = input.profile;
  const experience = runExperience(profile);
  const window = Array.from({ length: 7 }, (_, i) => addDays(today, i));
  const runs = completedBefore(input.history, today);
  const notes: WeekNote[] = [];
  const reasons: string[] = [];

  /* pause and re-entry */
  const last = runs.reduce<string | null>(
    (latest, run) =>
      latest === null || compareDate(run.workout_date_local, latest) > 0
        ? run.workout_date_local
        : latest,
    null,
  );
  const pause = last === null ? null : daysBetween(last, today) - 1;
  const reentry: Reentry =
    pause === null
      ? input.returning
        ? "restart"
        : "new"
      : pause > REENTRY.restart.over_days
        ? "restart"
        : pause > REENTRY.long.over_days
          ? "long"
          : pause > REENTRY.short.over_days
            ? "short"
            : "none";

  /* beginner: the first four weeks only strides */
  const first = runs.reduce<string | null>(
    (earliest, run) =>
      earliest === null || compareDate(run.workout_date_local, earliest) < 0
        ? run.workout_date_local
        : earliest,
    null,
  );
  const months = profile.running_experience_months;
  const beginner_first_weeks =
    experience === "beginner" &&
    (months === null || months < 1) &&
    (first === null || daysBetween(first, today) < BEGINNER_FIRST_WEEKS_DAYS);

  /* focus */
  const focus: TrainingFocus =
    input.focus ??
    (isRace(profile.goal)
      ? "running"
      : input.has_strength
        ? "strength"
        : "running");

  /* phase */
  const phaseInfo = blockPhase(profile, today, input.block_start ?? null);
  const phase = phaseInfo.phase;
  const race_date =
    phase === "none" || phase === "race_over" ? null : profile.race_date;

  /* after a race: F103, the same rule as the planner's week */
  const recoveries = raceRecoveries(profile, input.history, window);
  const pastRace =
    phase === "taper"
      ? undefined
      : [...recoveries].reverse().find((r) => compareDate(r.date, today) <= 0);

  /** The race whose recovery is over, but not yet the way back to the usual volume. */
  const easedRace =
    phase === "taper" || pastRace !== undefined
      ? undefined
      : pastRaces(profile, input.history, today).find(
          (r) =>
            compareDate(
              today,
              addDays(r.date, POST_RACE_EASED_DAYS[r.distance]),
            ) <= 0,
        );

  /* reference volume and cap */
  // The usual volume is the one before the race, and before its taper.
  const beforeRace = (race: Pick<RaceRecovery, "date" | "distance">) => {
    const last = usualWeek(runs, addDays(race.date, -1));
    const untapered = usualWeek(
      runs,
      addDays(race.date, -TAPER[race.distance].days - 1),
    );
    return untapered.minutes > last.minutes ? untapered : last;
  };
  // Back after a break without a run yet: start like a beginner does.
  const returning = last === null && reentry === "restart";
  const fallback = returning
    ? profileVolume(profile, "beginner", null)
    : profileVolume(profile, experience, input.plan_minutes ?? null);
  let partly_unknown = false;
  let reference: { minutes: number; basis: VolumeBasis };
  let cap: number;
  let deload = false;
  const [b1, b2] = blocks(runs, today, 2);
  const known = (b: { minutes: number; runs: number; unknown: number }) =>
    b.runs > b.unknown;

  if (reentry === "new" || reentry === "restart") {
    reference = fallback;
    // The plan was built up to a little over the named volume: it starts there.
    cap =
      reentry === "new" && fallback.basis === "profile"
        ? Math.max(
            fallback.minutes,
            Math.min(
              input.plan_minutes ?? 0,
              weekVolumeCap(fallback.minutes) ?? 0,
            ),
          )
        : fallback.minutes;
    reasons.push(
      reentry === "new"
        ? "Neue Ausgangslage aus dem Laufprofil (noch keine Läufe bei Arnold)."
        : returning
          ? "Du steigst nach einer Pause wieder ein: vorsichtiger Start, eine Woche ohne harte Einheit."
          : `Über ${REENTRY.restart.over_days} Tage ohne Lauf: neue Ausgangslage aus dem Laufprofil, eine Woche ohne harte Einheit.`,
    );
  } else if (reentry === "long" || reentry === "short") {
    const before = minutesBetween(runs, addDays(last!, -6), last!);
    partly_unknown = before.unknown > 0;
    reference = known(before)
      ? { minutes: before.minutes, basis: "before_pause" }
      : fallback;
    const factor = REENTRY[reentry].factor;
    cap = reference.minutes * factor;
    reasons.push(
      `${pause} Tage ohne Lauf: Wiedereinstieg mit ${Math.round((1 - factor) * 100)} % weniger Umfang` +
        (reentry === "long" ? " und ohne harte Einheit." : "."),
    );
  } else {
    // Normal week: the seven days before (or the last block with runs).
    const prev = known(b1) ? b1 : known(b2) ? b2 : null;
    partly_unknown = (prev?.unknown ?? 0) > 0;
    reference = prev
      ? { minutes: prev.minutes, basis: "previous_week" }
      : fallback;
    // Little volume may grow a little faster (F46): 20 %, at most 15 minutes.
    // Not on the way back from a break, and run-walk grows by its own steps.
    const back = returnedOn(runs, today, false, input.returning === true);
    cap =
      (back !== null && daysBetween(back, today) < SHORT_RUNS_MAX_DAYS) ||
      (input.plan_runs ?? []).some((run) => run.run_type === "run_walk")
        ? reference.minutes * (1 + VOLUME_GROWTH_MAX)
        : (weekVolumeCap(reference.minutes) ?? reference.minutes);
    const blockKnown = [b1, b2].map((b) => (known(b) ? b.minutes : 0));
    const lastWasEasier =
      blockKnown[0] > 0 &&
      blockKnown[1] > 0 &&
      blockKnown[0] <= DELOAD_DETECT_SHARE * blockKnown[1];
    // A week that keeps all runs and still cannot come out easier is no
    // deload: it would be asked for again every week and nothing would grow.
    const shortest = shortestWeek(
      profile.runs_per_week,
      experience,
      input.plan_runs ?? [],
    );
    const canEase = (before: number) =>
      shortest <= DELOAD_DETECT_SHARE * before;
    const cycle = buildWeeks(runs, input.history, today, canEase);
    if (phase === "taper") {
      // handled below
    } else if (pastRace) {
      // handled below, and no deload on top
    } else if (
      cycle.built >= BUILD_WEEKS &&
      canEase(cycle.before) &&
      !taperStartsWithin(profile, reference.minutes, window)
    ) {
      deload = true;
      reference = { minutes: cycle.before, basis: "previous_week" };
      cap = reference.minutes * DELOAD_FACTOR;
      reasons.push(
        `Nach ${BUILD_WEEKS} Aufbauwochen folgt eine Entlastungswoche mit ${Math.round((1 - DELOAD_FACTOR) * 100)} % weniger Umfang.`,
      );
      notes.push({
        code: "deload",
        text: `Entlastungswoche: ${Math.round((1 - DELOAD_FACTOR) * 100)} % weniger Umfang nach drei Aufbauwochen, damit der Körper die Belastung verarbeitet.`,
      });
    } else if (lastWasEasier) {
      reference = { minutes: blockKnown[1], basis: "before_deload" };
      partly_unknown = b2.unknown > 0;
      cap = blockKnown[1];
      reasons.push(
        "Nach einer leichteren Woche zurück auf den Umfang davor, ohne weitere Steigerung.",
      );
      notes.push({
        code: "return_after_deload",
        text: "Die Vorwoche war leichter: Arnold plant wieder den Umfang der Woche davor, ohne zusätzliche Steigerung.",
      });
    } else if (phase === "peak") {
      // Also after a peak week that had to be a little shorter.
      cap = reference.minutes;
      reasons.push("Spitzenphase: Umfang halten, keine weitere Steigerung.");
    } else {
      reasons.push(
        reference.minutes > 0 &&
          Math.floor(cap) >
            Math.floor(reference.minutes * (1 + VOLUME_GROWTH_MAX))
          ? "Bei wenig Umfang höchstens 20 % und 15 Minuten mehr als in den sieben Tagen davor."
          : `Höchstens ${Math.round(VOLUME_GROWTH_MAX * 100)} % mehr Umfang als in den sieben Tagen davor.`,
      );
    }
  }

  // The taper (F47). Its factor always acts on the usual week from before the
  // taper, once: never on a week that was already tapered, and not on top of
  // a re-entry (the smaller of the two holds).
  if (race_date !== null && isRace(profile.goal)) {
    const goal = profile.goal;
    const plain = usualWeek(runs, addDays(today, -1));
    const begun = (usual: number) =>
      addDays(race_date, -taperOf(goal, usual).days);
    const start = begun(known(plain) ? plain.minutes : reference.minutes);
    const before =
      compareDate(start, today) < 0
        ? usualWeek(runs, addDays(start, -1))
        : plain;
    const usual = known(before)
      ? before.minutes
      : reference.basis === "previous_week"
        ? // Began inside the taper: undo what last week was already reduced by.
          reference.minutes /
          taperShare(
            goal,
            race_date,
            window.map((date) => addDays(date, -7)),
            reference.minutes,
          )
        : reference.minutes;
    const share = taperShare(goal, race_date, window, usual);
    const taperCap = usual * share;
    // Before the first taper day the week is planned as usual.
    if (phase === "taper" || share < 1 - 1e-9) {
      const resuming = reentry === "short" || reentry === "long";
      if (phase === "taper") {
        if (known(before)) {
          reference = { minutes: before.minutes, basis: "before_taper" };
          partly_unknown = before.unknown > 0;
        }
        cap =
          resuming || reentry === "restart" || reentry === "new"
            ? Math.min(cap, taperCap)
            : taperCap;
        reasons.push(
          `Tapering vor dem Wettkampf: ${Math.round((1 - share) * 100)} % weniger Umfang bei gleicher Intensität.`,
        );
        notes.push({
          code: "taper",
          text: `Tapering: Vor dem Wettkampf läufst du diese Woche ${Math.round((1 - share) * 100)} % weniger als sonst.`,
        });
      } else if (!deload) {
        cap = Math.min(cap, taperCap);
        reasons.push(
          "In dieser Woche beginnt das Tapering vor dem Wettkampf: etwas weniger Umfang.",
        );
      }
    }
  }

  // A pause before today has its own, at least as cautious volume.
  if (pastRace && (reentry === "none" || reentry === "new")) {
    const before = beforeRace(pastRace);
    if (known(before)) {
      reference = { minutes: before.minutes, basis: "before_race" };
      partly_unknown = before.unknown > 0;
    }
    cap = reference.minutes * POST_RACE_VOLUME_FACTOR;
    reasons.length = 0;
    reasons.push(
      `Nach dem Wettkampf: ${Math.round((1 - POST_RACE_VOLUME_FACTOR) * 100)} % weniger Umfang als sonst.`,
    );
  }
  // The week behind the recovery is no full one yet (R-F103-04): 10 % more
  // than in it, one hard run, and no deload on top.
  if (easedRace && (reentry === "none" || reentry === "new")) {
    const before = beforeRace(easedRace);
    if (known(before)) {
      deload = false;
      reference = { minutes: before.minutes, basis: "before_race" };
      partly_unknown = before.unknown > 0;
      cap =
        reference.minutes * POST_RACE_VOLUME_FACTOR * (1 + VOLUME_GROWTH_MAX);
      reasons.length = 0;
      reasons.push(
        "Nach dem Wettkampf steigt der Umfang schrittweise: diese Woche noch etwas weniger als sonst.",
      );
      for (let i = notes.length - 1; i >= 0; i--)
        if (["deload", "return_after_deload"].includes(notes[i]!.code))
          notes.splice(i, 1);
    }
  }
  for (const r of recoveries)
    notes.push({
      code: "post_race",
      date: r.date,
      text: `Nach dem Wettkampf oder Test am ${dayLabel(r.date)} erholst du dich erst: bis ${dayLabel(r.until)} nichts Hartes und kein langer Lauf. Der erste Lauf danach ist locker und höchstens ${POST_RACE_FIRST_RUN_MAX_MIN} Minuten lang.`,
    });

  if (
    reference.basis === "default" ||
    reference.basis === "profile" ||
    reference.basis === "plan"
  )
    notes.push({
      code: "assumed_volume",
      text:
        reference.basis === "profile"
          ? `Ausgangsumfang aus dem Laufprofil: ${Math.round(reference.minutes)} Minuten pro Woche.`
          : reference.basis === "plan"
            ? `Wie viel du bisher läufst, ist nicht bekannt: Arnold beginnt mit den Laufzeiten deines Plans, ${Math.round(reference.minutes)} Minuten pro Woche. Ist dir das zu viel oder zu wenig, sag, wie viele Minuten du sonst läufst.`
            : `Ausgangsumfang unbekannt: Arnold beginnt vorsichtig mit ${reference.minutes} Minuten pro Woche. Trag deinen Umfang im Laufprofil ein.`,
    });
  if (partly_unknown)
    notes.push({
      code: "partly_unknown_volume",
      text: "Bei einigen Läufen fehlt die Dauer: Arnold rechnet nur mit den bekannten Minuten.",
    });
  if (reentry === "short" || reentry === "long" || reentry === "restart")
    notes.push({ code: "reentry", text: reasons[0] });

  const shortRuns = {
    runs,
    today,
    returned: returnedOn(
      runs,
      today,
      reentry !== "none" && reentry !== "new",
      input.returning === true,
    ),
    volume: Math.max(0, Math.floor(cap)),
    runs_per_week: profile.runs_per_week,
    experience,
    eased: deload || phase === "taper",
  };
  const short_run_minutes = shortRunMinutes(shortRuns);
  const length_experience: RunExperience =
    short_run_minutes === null ? experience : "beginner";
  const walk_experience: RunExperience = !shortRuns.eased
    ? length_experience
    : shortRunMinutes({
          ...shortRuns,
          volume: Math.floor(reference.minutes),
          eased: false,
        }) === null
      ? experience
      : "beginner";

  /* longest run of the last four weeks */
  const recent = runs.filter(
    (run) => compareDate(run.workout_date_local, addDays(today, -28)) >= 0,
  );
  const recentKnown = recent.filter((run) => run.timer_s !== null);
  let longest: number | null = recentKnown.length
    ? Math.max(...recentKnown.map((run) => run.timer_s! / 60))
    : null;
  if (
    longest === null &&
    runs.length === 0 &&
    profile.longest_run_4w_min !== null
  )
    longest =
      profile.longest_run_4w_min > 0 ? profile.longest_run_4w_min : null;
  const longDef = CONTINUOUS_MINUTES.long.span[length_experience].def;
  const growthCap =
    longest === null ? longDef : Math.floor(longest + LONG_GROWTH_MAX_MIN);
  // Tester round 2: the user's upper limit of the long run always holds,
  // firm or not; the level progression never takes the long run above it.
  const userMax = profile.long_run_minutes_max ?? null;
  const long_cap_by_user = userMax !== null && userMax < growthCap;
  const long_cap_min = long_cap_by_user ? userMax : growthCap;
  if (longest === null)
    notes.push({
      code: "unknown_longest_run",
      text: `Längster Lauf der letzten vier Wochen unbekannt: der lange Lauf beginnt mit höchstens ${longDef} Minuten.`,
    });

  /* hard runs */
  const hardReasons: string[] = [];
  let max_hard = MAX_HARD_RUNS;
  const limit = (value: number, why: string) => {
    if (value < max_hard) {
      max_hard = value;
      hardReasons.push(why);
    } else if (value === max_hard && value < MAX_HARD_RUNS)
      hardReasons.push(why);
  };
  // Without a number of months the plan is cautious and calls nobody a
  // beginner: the setup may well have said how long, without a number.
  const unknown = months === null;
  if (experience === "beginner")
    limit(
      MAX_HARD_RUNS_BEGINNER,
      unknown
        ? "Arnold plant vorsichtig: höchstens eine harte Einheit pro Woche."
        : "Einsteiger: höchstens eine harte Einheit pro Woche.",
    );
  if (focus === "strength")
    limit(
      MAX_HARD_RUNS_STRENGTH_FOCUS,
      "Hauptziel Kraft: höchstens eine harte Laufeinheit pro Woche.",
    );
  if (phase === "taper") limit(1, "Tapering: eine kurze harte Einheit.");
  if (easedRace)
    limit(1, "Kurz nach dem Wettkampf: höchstens eine harte Einheit.");
  if (phase === "base")
    limit(
      MAX_HARD_RUNS_BASE_PHASE,
      "Grundlagenphase: höchstens eine harte Einheit.",
    );
  if (window.every((date) => inRecovery(recoveries, date)))
    limit(0, "Nach dem Wettkampf erst erholen: keine harte Einheit.");
  if (beginner_first_weeks)
    limit(
      0,
      unknown
        ? "Die ersten vier Wochen: nur Steigerungen, keine harte Einheit."
        : "Die ersten vier Wochen als Einsteiger: nur Steigerungen, keine harte Einheit.",
    );
  if (reentry === "long" || reentry === "restart")
    limit(
      0,
      "Wiedereinstieg nach langer Pause: eine Woche ohne harte Einheit.",
    );
  if (beginner_first_weeks)
    notes.push({
      code: "beginner_first_weeks",
      text: `In den ersten vier Wochen${unknown ? "" : " als Einsteiger"} gibt es statt harter Einheiten nur Steigerungen am Ende lockerer Läufe.`,
    });
  if (focus === "strength" && max_hard >= 1)
    notes.push({
      code: "strength_focus",
      text: "Hauptziel Kraft: höchstens eine harte Laufeinheit pro Woche, damit die Beine für das Krafttraining frisch bleiben.",
    });

  if (phase !== "none")
    notes.push({
      code: phase === "race_over" ? "race_over" : "phase",
      text:
        phase === "race_over"
          ? "Der Wettkampf liegt hinter dir: Arnold plant ohne Blockphasen weiter. Trag ein neues Ziel ein, wenn du eins hast."
          : `Phase: ${phaseName(phase)} (${phaseInfo.days_to_race} Tage bis zum Wettkampf).`,
    });
  if (phaseInfo.short_block)
    notes.push({
      code: "short_block",
      text: `Bis zum Wettkampf sind es weniger als ${SHORT_BLOCK_WEEKS} Wochen: nur Aufbau und Tapering, keine eigene Grundlagenphase. Erwarte keine großen Sprünge.`,
    });

  return {
    today,
    window,
    experience,
    length_experience,
    walk_experience,
    short_run_minutes,
    beginner_first_weeks,
    focus,
    pause_days: pause,
    reentry,
    phase,
    race_date,
    race_goal: race_date !== null && isRace(profile.goal) ? profile.goal : null,
    deload,
    recoveries,
    after_race: pastRace !== undefined,
    volume: {
      minutes: Math.max(0, Math.floor(cap + 1e-6)),
      reference_minutes: Math.round(reference.minutes),
      basis: reference.basis,
      partly_unknown,
      reasons,
    },
    longest_4w_min: longest === null ? null : Math.round(longest),
    long_cap_min,
    long_cap_by_user,
    max_hard,
    max_hard_reasons: hardReasons,
    notes,
  };
}
