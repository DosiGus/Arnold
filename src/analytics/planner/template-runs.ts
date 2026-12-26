/**
 * Runs and cardio of the week template (ARN-WP, W2-04; Handbuch 4.3, 5.4 4.6
 * and 4.9, F43–F48, F57, F94, F96, F101, F103, F109-03; E6 2.7, G-9 in the
 * reading of PB-05, U-b-5, U-a-42; AB-60).
 *
 * `planTemplateRuns` builds the run slots without weekdays: run type, class,
 * long run, minutes, budget and `max_hard_runs`. `planTemplateCardio` counts
 * the cardio week (runs first, then the cardio finisher, then own cardio
 * sessions, R-F94-02) and builds `CardioSlot`s only when runs and finisher do
 * not reach the target. `raceSlot` and `taperWeek` serve the race week of
 * `planWeek` (W2-07). The distribution on weekdays is W2-06; this file only
 * names the constraints it needs (`not_adjacent`).
 *
 * Runs have their own budget: `session_minutes` is the budget of a normal run
 * (R-F101-01), never of the long run (R-F101-02) and never of the race
 * (R-F101-06). Standard durations come from the running prescription (the
 * same tables as `schedule_run_week`); VDOT and zones stay untouched.
 * Pure and deterministic: no I/O, no clock, no randomness.
 */
import type { RunType } from "../../shared/run-contract.js";
import {
  ASSUMED_EASY_PACE_S_PER_KM,
  BEGINNER_UNDER_MONTHS,
  CONTINUOUS_MINUTES,
  runExperience,
} from "../running/catalog.js";
import { standardRunPlan } from "../running/prescription.js";
import { intenseMinutes } from "../running/week-check.js";
import {
  BUILD_PHASE_WEEKS,
  CARDIO_FINISHER_DEFAULT_MIN,
  CARDIO_FINISHER_SHORT_MIN,
  CARDIO_HARD_MINUTES_WEIGHT,
  CARDIO_HARD_UNITS_MAX,
  CARDIO_SESSION_MIN,
  CARDIO_START_LOW_ACTIVITY,
  CARDIO_TARGET_FAT_LOSS,
  CARDIO_TARGET_FAT_LOSS_SECONDARY,
  CARDIO_WEEKLY_INCREASE_MAX,
  COMBINE_RUN_RANGE_MIN,
  COMBINE_RUN_SHARE,
  COMBINE_RUN_WISH_MAX_MIN,
  COMBINE_TRANSITION_MIN,
  EASY_SHARE_MIN,
  HM_PEAK_LONG_MAX_MIN,
  LONG_RUN_BUDGET_DEFAULT_MIN,
  LONG_RUN_MIN_RUNS,
  LONG_RUN_MIN_RUNS_HALF_MARATHON,
  LONG_SHARE_MAX_BY_RUNS,
  LONG_SHARE_MAX_FROM_5_RUNS,
  PEAK_WEEKS,
  RUN_WALK_BLOCK_MIN_REPS,
  RUN_WALK_BUFFER_S,
  BEGINNER_MAX_RUNS,
  RUN_WALK_SESSIONS_PER_WEEK,
  RUN_WALK_START,
  SINGLE_RUN_GROWTH,
  SINGLE_RUN_GROWTH_MAX_ADD,
  SINGLE_RUN_GROWTH_MIN_ADD,
  STRENGTH_PRIORITY_RUN_MIN_WEEK_HINT,
  EASY_RUN_FROM_MIN_EXPERIENCED,
  LONG_RUN_FROM_MIN_EXPERIENCED,
  TOLERANCE_SHARE,
  TAPER,
  EASY_RUN_USUAL_MAX_MIN,
  TAPER_LAST_LONG_DAYS_BEFORE,
  TAPER_MIN_RUN_SHARE,
  VOLUME_GROWTH_LOW_BASE_BELOW_MIN,
  VOLUME_GROWTH_LOW_BASE_MAX_ADD,
  VOLUME_GROWTH_LOW_BASE_SHARE,
  VOLUME_GROWTH_MAX,
} from "./constants.js";
import {
  countsAsHard,
  intensityClassOf,
  isLegDemandingRun,
  maxHardRuns,
} from "./run-classes.js";
import type {
  BodyArea,
  CardioSlot,
  FeasibilityCode,
  IsoWeekday,
  Level,
  Place,
  PlannerProfile,
  PrimaryGoal,
  Priority,
  RunGoal,
  RunPlacement,
  RunSlot,
  WeekTemplate,
} from "./types.js";

/* ------------------------------------------------------------ small rules */

export type RaceDistance = "5k" | "10k" | "half_marathon";
/** Phase of a race block (F47); `none` without a race. */
export type RunPhase = "none" | "base" | "build" | "peak" | "taper";

const RACE_KM: Readonly<Record<RaceDistance, number>> = {
  "5k": 5,
  "10k": 10,
  half_marathon: 21.1,
};

/** Rounds to the nearest 5 minutes, half up (PB-05 `round5`). */
export const round5 = (minutes: number): number =>
  Math.floor(minutes / 5 + 0.5) * 5;

const clamp = (value: number, min: number, max: number) =>
  Math.min(max, Math.max(min, value));

/**
 * Single run cap (R-F46-01, G-16): `min(max(longest × 1.10, longest + 3),
 * longest + 15)`, rounded down. 60 → 66, 20 → 23, 150 → 165. `null` when the
 * longest run is unknown or 0: then no formula applies (U-a-31), the run type
 * defaults rule instead.
 */
export function singleRunCap(longestRunMin: number | null): number | null {
  if (longestRunMin === null || longestRunMin <= 0) return null;
  return Math.floor(
    Math.min(
      Math.max(
        longestRunMin * (1 + SINGLE_RUN_GROWTH),
        longestRunMin + SINGLE_RUN_GROWTH_MIN_ADD,
      ),
      longestRunMin + SINGLE_RUN_GROWTH_MAX_ADD,
    ),
  );
}

/**
 * Weekly volume cap (R-F46-03, U-a-32, G-16): `prev × 1.10`; below 90 minutes
 * `min(prev × 1.20, prev + 15)`; rounded down. `null` when unknown.
 */
export function weekVolumeCap(previousWeekMin: number | null): number | null {
  if (previousWeekMin === null || previousWeekMin <= 0) return null;
  if (previousWeekMin < VOLUME_GROWTH_LOW_BASE_BELOW_MIN)
    return Math.floor(
      Math.min(
        previousWeekMin * (1 + VOLUME_GROWTH_LOW_BASE_SHARE),
        previousWeekMin + VOLUME_GROWTH_LOW_BASE_MAX_ADD,
      ),
    );
  return Math.floor(previousWeekMin * (1 + VOLUME_GROWTH_MAX));
}

/**
 * Largest share of the long run in the week (F48): 2 → 0.5 … ≥ 5 → 0.3. With
 * two runs an experienced runner gets the tolerance of F80 on top: at half
 * of the week the long run could never be longer than the other one (Kevin
 * 22.12.2026).
 */
export function longShareMax(runs: number, level?: Level): number {
  if (runs === 2 && level !== undefined && level !== "beginner")
    return LONG_SHARE_MAX_BY_RUNS[2] * (1 + TOLERANCE_SHARE);
  if (runs >= 5) return LONG_SHARE_MAX_FROM_5_RUNS;
  if (runs <= 2) return LONG_SHARE_MAX_BY_RUNS[2];
  return LONG_SHARE_MAX_BY_RUNS[runs as 3 | 4];
}

/**
 * A long run only from 3 runs a week; with a half marathon goal from 2
 * (R-F48-07), and so with the wish to run longer (stresstest 14).
 */
export function hasLongRun(
  runs: number,
  raceDistance: RaceDistance | null,
  distanceFocus = false,
) {
  return (
    runs >=
    (raceDistance === "half_marathon" || distanceFocus
      ? LONG_RUN_MIN_RUNS_HALF_MARATHON
      : LONG_RUN_MIN_RUNS)
  );
}

/**
 * What the running goal asks for besides a race (stresstest 14): "faster"
 * or a 5k/10k goal without a date wants tempo work, "longer" or a half
 * marathon goal without a date wants the long run early.
 */
export interface RunFocus {
  speed: boolean;
  distance: boolean;
}

export function runFocusOf(
  goal: RunGoal | null,
  aims: readonly string[] | undefined,
): RunFocus {
  const wished = aims ?? [];
  return {
    speed: goal === "5k" || goal === "10k" || wished.includes("faster"),
    distance: goal === "half_marathon" || wished.includes("longer"),
  };
}

/**
 * Whose run lengths a plan gets (26.12.2026): the way the run week reads the
 * profile (`runExperience`), so the plan card and the first week name the
 * same minutes. The planner's two stages stay for everything else. After a
 * break of more than three months a beginner's lengths, as the run week
 * starts then. A profile without `experience_months` (a plan built before)
 * keeps the lengths of its stage.
 */
export function runLengthLevelOf(
  run:
    | Pick<
        NonNullable<PlannerProfile["run"]>,
        "base_minutes_per_week" | "run_gap" | "experience_months"
      >
    | null
    | undefined,
  run_level: Level,
): Level {
  if (run?.experience_months === undefined || run_level === "beginner")
    return run_level;
  if (run.run_gap === "3to12m" || run.run_gap === "gt12m") return "beginner";
  return runExperience({
    // "Experienced" means at least a year (`effectiveRunProfile`).
    running_experience_months: run.experience_months ?? BEGINNER_UNDER_MONTHS,
    base_minutes_per_week: run.base_minutes_per_week,
  });
}

/**
 * Longest a normal run on its own day may get. The minutes per training are
 * the strength block's (owner, 05.12.2026), so they never cap a run: up to
 * an hour (short runs last about 40 to 60 minutes), or the minutes if they
 * are more.
 */
export const ownRunBudget = (sessionMinutes: number, level: Level): number =>
  Math.max(
    sessionMinutes,
    Math.min(EASY_RUN_USUAL_MAX_MIN, CONTINUOUS_MINUTES.base.span[level].max),
  );

/** Budget of the long run (R-F101-02, U-b-5): the user's limit, else `max(session_minutes, 90)`. */
export const longRunBudget = (
  sessionMinutes: number,
  longRunMinutesMax: number | null,
): number =>
  longRunMinutesMax ?? Math.max(sessionMinutes, LONG_RUN_BUDGET_DEFAULT_MIN);

/**
 * Minutes of the run in a combined unit and of its strength part (PB-05, G-9):
 * `run = clamp(round5(0.3 × session_minutes), 20, 30)`; a wish raises it up
 * to 45, never more; always within the single run cap (F46). Strength gets
 * `session_minutes − run − 5`. 90 → 25 + 60; 120 → 30 + 85; 60 → 20 + 35.
 *
 * A-14 (W2-09a): E6 G-9/4.5 still name `COMBINE_RUN_DEFAULT_MIN = 25`; the
 * handbook decided PB-05 (share 0.3, clamped to 20–30) instead, so 25 is only
 * the 90-minute value here and E6 follows PB-05 (orchestrator). The single run
 * cap may take the run below 20 (stays a reading of OR-36). The template keeps
 * `budget_min = session_minutes` and counts run + 5 once in the estimate (A-03).
 */
export function combineMinutes(
  sessionMinutes: number,
  wishMin: number | null = null,
  singleCap: number | null = null,
): { run_min: number; strength_min: number } {
  const [low, high] = COMBINE_RUN_RANGE_MIN;
  let run = clamp(round5(COMBINE_RUN_SHARE * sessionMinutes), low, high);
  if (wishMin !== null && wishMin > run)
    run = clamp(round5(wishMin), low, COMBINE_RUN_WISH_MAX_MIN);
  if (singleCap !== null) run = Math.min(run, singleCap);
  return {
    run_min: run,
    strength_min: sessionMinutes - run - COMBINE_TRANSITION_MIN,
  };
}

/**
 * Run-walk start (R-F96-01): a beginner without runs in the last 3 months, a
 * pause over 56 days, a pause over 28 days for a beginner, or the user's wish.
 */
export function needsRunWalk(input: {
  readonly run_level: Level;
  /** Runs in the last 3 months; null = unknown (counts as none for a beginner). */
  readonly ran_last_3m: boolean | null;
  readonly pause_days: number | null;
  readonly wish: boolean;
}): boolean {
  if (input.wish) return true;
  const beginner = input.run_level === "beginner";
  if (beginner && input.ran_last_3m !== true) return true;
  if (input.pause_days !== null && input.pause_days > 56) return true;
  return beginner && input.pause_days !== null && input.pause_days > 28;
}

/**
 * Phase of a race block from the days to the race (F47, R-F47-02/-03): taper
 * days of the distance, then `PEAK_WEEKS`, then `BUILD_PHASE_WEEKS`, before
 * that the base phase. `none` without a race.
 */
export function racePhaseOf(
  distance: RaceDistance | null,
  daysToRace: number | null,
): RunPhase {
  if (distance === null || daysToRace === null || daysToRace < 0) return "none";
  const taperDays = TAPER[distance].days;
  if (daysToRace <= taperDays) return "taper";
  if (daysToRace <= taperDays + PEAK_WEEKS * 7) return "peak";
  if (daysToRace <= taperDays + (PEAK_WEEKS + BUILD_PHASE_WEEKS[distance]) * 7)
    return "build";
  return "base";
}

/**
 * Taper of one week (R-F47-03/-04/-08, U-a-33, G-13): the volume factor on
 * the week and the runs, at least 80 % of the usual ones (rounded up). The
 * race counts as a run for the 80 % rule. `null` outside the taper.
 */
export function taperWeek(input: {
  readonly distance: RaceDistance;
  readonly days_to_race: number;
  readonly usual_runs: number;
  readonly usual_week_min: number | null;
}): { factor: number; min_runs: number } | null {
  const low =
    input.usual_week_min !== null &&
    input.usual_week_min < TAPER.low_volume.below_min_per_week;
  const days = low ? TAPER.low_volume.days : TAPER[input.distance].days;
  if (input.days_to_race < 0 || input.days_to_race > days) return null;
  let factor: number = low
    ? TAPER.low_volume.factor
    : TAPER[input.distance].factor;
  if (!low && input.distance === "half_marathon" && input.days_to_race <= 7)
    factor = TAPER.half_marathon.factor_last_week;
  return { factor, min_runs: taperMinRuns(input.usual_runs) };
}

/** Days before a race from which on no long run lies (R-F47-06); a shorter taper sets it. */
export const lastLongDaysBefore = (distance: RaceDistance): number =>
  Math.min(TAPER_LAST_LONG_DAYS_BEFORE, TAPER[distance].days);

/** At least 80 % of the usual runs, rounded up (R-F47-04, U-a-33). */
export const taperMinRuns = (usualRuns: number): number =>
  Math.ceil(TAPER_MIN_RUN_SHARE * usualRuns - 1e-9);

/* ------------------------------------------------------------------ runs */

export interface TemplateRunsInput {
  /** Planned runs per week (W2-06 from F9/F104); 0 without running. */
  readonly runs: number;
  /** Resolved placement (missing → `split`, R-F1-04, decided by W2-06). */
  readonly run_placement: RunPlacement;
  readonly priority: Priority;
  /** Resolved run level (unknown → beginner, R-F1-08). */
  readonly run_level: Level;
  /** Whose lengths the runs get (`runLengthLevelOf`); absent = `run_level`. */
  readonly length_level?: Level;
  /**
   * Longest normal run on its own day (`ownRunBudget`); absent = the session
   * minutes, as in plans built before 26.12.2026.
   */
  readonly own_run_budget_min?: number;
  readonly run_goal: RunGoal | null;
  /** Stresstest 14: the goal's focus without a race; absent = none. */
  readonly run_focus?: RunFocus;
  readonly race_distance: RaceDistance | null;
  readonly phase: RunPhase;
  /** Budget of a normal run (R-F101-01) and source of the combined run (PB-05). */
  readonly session_minutes: number;
  readonly long_run_minutes_max: number | null;
  readonly long_run_minutes_firm: boolean | null;
  /** Longest run of the last 30 days (or of the setup); null = unknown. */
  readonly longest_run_min: number | null;
  /** Run minutes of the week before (or the setup's base); null = unknown. */
  readonly base_minutes_per_week: number | null;
  /** Run-walk stage (`needsRunWalk`). */
  readonly run_walk: boolean;
  /** Wish for a longer combined run (up to 45, G-9). */
  readonly combine_run_wish_min?: number | null;
  /**
   * Stresstest r2 (A): runs of an `extra` week that go after strength on a
   * day that is both a strength day and a running day, because the running
   * days outside the strength days are too few. Easy runs with the minutes
   * of PB-05; only without `combine` (there every run is after strength).
   */
  readonly combined_runs?: number;
  /**
   * Tester round 2: more than 10 runs in the last three months; false =
   * fewer, null or absent = unknown. Without regular running the hard run
   * stays moderate (fartlek, progression), never at threshold or above.
   */
  readonly regular_runner?: boolean | null;
  /* Week flags for `planWeek` (W2-07); the standard week leaves them unset. */
  readonly beginner_days_since_start?: number | null;
  readonly pause_days?: number | null;
  readonly physical_job_early?: boolean;
  /** F109-03: inactive before, first 4 weeks: no hard run, no hard cardio. */
  readonly inactive_first_weeks?: boolean;
}

export interface TemplateRuns {
  /** Slots without weekday (W2-06 places them), in order hard, easy, long. */
  runs: RunSlot[];
  /** Planned minutes of the standard week per `run_slot_id`. */
  planned_min: Record<string, number>;
  /** Minutes above zone 2 per `run_slot_id` (work parts, R-F45-01, U-a-30). */
  intense_min: Record<string, number>;
  /** Σ planned minutes; input `run_minutes_week` of W2-03. */
  run_minutes_week: number;
  /** F44 after the phase (race never counted, G-13); 0 for combine and run-walk. */
  max_hard_runs: WeekTemplate["max_hard_runs"];
  /** Long run budget (U-b-5). */
  long_run_budget_min: number;
  /** PB-05; null without a combined run. Input of W2-05 (OR-27). */
  combine_run_min: number | null;
  /** Strength minutes of a combined unit (PB-05). */
  combine_strength_min: number | null;
  run_walk: boolean;
  /** Slot ids that never lie on two consecutive days, cyclic (R-F96-02). */
  not_adjacent: string[];
  /** R-F101-03, R-F5-07: the needed long run is above the user's limit. */
  feasibility_codes: FeasibilityCode[];
  /** Weekly limit applied (F46 growth, U-a-42 strength priority); null = none known. */
  week_limit_min: number | null;
  /**
   * The runs stay above `week_limit_min` although every run is at its type's
   * minimum (U-a-42: never shorter): W2-06 plans fewer runs or keeps the
   * excess with a decision.
   */
  over_week_limit: boolean;
}

/** Hard types by goal and phase (R-F45-04, R-F45-05, R-F45-06, G-10). */
function hardTypesFor(
  goal: RunGoal | null,
  distance: RaceDistance | null,
  phase: RunPhase,
  speed = false,
  level: Level = "intermediate",
  regular: boolean | null = null,
): RunType[] {
  // Stresstest r2 (E), tester round 2 (09.12.2026): a running beginner, or
  // somebody who ran 10 times or fewer in the last three months, gets only
  // the moderate types (fartlek, progression), never a tempo run, threshold
  // or interval work in zone 4 or 5 ("Anfänger laufen zu Beginn überwiegend
  // locker", trainingswissenschaft.md 7). Also in a race block.
  if (level === "beginner" || regular === false)
    return ["fartlek", "progression"];
  if (distance === null || goal === "fitness" || goal === null)
    return speed ? ["tempo", "progression"] : ["fartlek", "hills"];
  if (phase === "build" || phase === "peak" || phase === "taper")
    return distance === "half_marathon"
      ? ["threshold_intervals", "intervals"]
      : ["intervals", "threshold_intervals"];
  return ["tempo", "progression"];
}

type Continuous = keyof typeof CONTINUOUS_MINUTES;
const isContinuous = (type: RunType): type is Continuous =>
  type in CONTINUOUS_MINUTES;

/** Standard total and work minutes of a run type (prescription tables). */
function standardOf(
  type: RunType,
  level: Level,
): { total: number; work: number | null } {
  const plan = standardRunPlan(type, level, "outdoor");
  if (!plan.ok || plan.summary.total_s === null)
    throw new Error(`No standard duration for ${type}`);
  return {
    total: Math.round(plan.summary.total_s / 60),
    work: plan.summary.work_s === null ? null : plan.summary.work_s / 60,
  };
}

interface Draft {
  id: string;
  type: RunType;
  long: boolean;
  placement: RunSlot["placement"];
  min: number;
  max: number;
  planned: number;
  budget: number;
  work: number | null;
}

/**
 * Lowers the drafts in `order` evenly towards their minimum until the sum is
 * at most `limit` (U-a-42: evenly, never under the run type's minimum).
 */
function lowerTo(drafts: Draft[], limit: number, order: Draft[][]) {
  for (const group of order) {
    let over = drafts.reduce((s, d) => s + d.planned, 0) - limit;
    while (over > 0) {
      const open = group.filter((d) => d.planned > d.min);
      if (open.length === 0) break;
      const step = Math.max(1, Math.ceil(over / open.length));
      for (const d of open) {
        const cut = Math.min(step, d.planned - d.min, over);
        d.planned -= cut;
        over -= cut;
        if (over <= 0) break;
      }
    }
  }
}

/**
 * The run slots of the week template. Run-walk: only `run_walk`, at most 3,
 * never on consecutive days, no hard run (R-F96-02, R-F96-07). Combine: only
 * easy `base` runs after strength, minutes after PB-05, no hard run (R-F104-03).
 * Otherwise hard runs up to `max_hard_runs`, a long run from 3 runs (HM: 2)
 * and easy `base` runs; minutes within the single run cap (F46), the budget
 * (F101), the long share (F48), the weekly growth (F46) and, for strength
 * priority, 120 minutes a week (U-a-42).
 */
export function planTemplateRuns(input: TemplateRunsInput): TemplateRuns {
  const level = input.run_level;
  const lengths = input.length_level ?? level;
  const ownBudget = input.own_run_budget_min ?? input.session_minutes;
  const cap = singleRunCap(input.longest_run_min);
  const longBudget = longRunBudget(
    input.session_minutes,
    input.long_run_minutes_max,
  );
  const feasibility: FeasibilityCode[] = [];
  if (
    input.runs > 0 &&
    input.race_distance === "half_marathon" &&
    !input.run_walk &&
    input.run_placement !== "combine" &&
    longBudget < HM_PEAK_LONG_MAX_MIN
  )
    feasibility.push("long_run_above_max");

  const empty: TemplateRuns = {
    runs: [],
    planned_min: {},
    intense_min: {},
    run_minutes_week: 0,
    max_hard_runs: 0,
    long_run_budget_min: longBudget,
    combine_run_min: null,
    combine_strength_min: null,
    run_walk: false,
    not_adjacent: [],
    feasibility_codes: [],
    week_limit_min: null,
    over_week_limit: false,
  };
  const runs = Math.max(0, Math.floor(input.runs));
  if (runs === 0) return empty;

  const combine = input.run_placement === "combine";
  const combined = combine
    ? combineMinutes(
        input.session_minutes,
        input.combine_run_wish_min ?? null,
        cap,
      )
    : null;
  // Stresstest r2 (A): the last runs of an extra week after strength.
  const tail = combine
    ? 0
    : Math.max(0, Math.min(runs, Math.floor(input.combined_runs ?? 0)));
  const tailMinutes =
    tail > 0
      ? combineMinutes(
          input.session_minutes,
          input.combine_run_wish_min ?? null,
          cap,
        )
      : null;
  // More runs than the handbook advises a beginner (F14, R-F96-02): the
  // number stays, the week gets no hard run and only the minutes of the
  // advised number (owner, 22.12.2026).
  const advisedRuns = input.run_walk
    ? RUN_WALK_SESSIONS_PER_WEEK
    : level === "beginner"
      ? BEGINNER_MAX_RUNS
      : Number.POSITIVE_INFINITY;
  const aboveAdvised = runs > advisedRuns;
  const placement: RunSlot["placement"] = combine
    ? "after_strength"
    : "own_day";
  const drafts: Draft[] = [];
  let maxHard = 0;
  let weekLimit: number | null = null;

  if (input.run_walk) {
    // R-F96-02 names three sessions a week. The user's number holds; with
    // more of them the week keeps the minutes of the recommended number.
    const count = runs;
    const advised = Math.min(runs, advisedRuns);
    const own = count - Math.min(tail, count);
    for (let i = 0; i < count; i++) {
      const after = i >= own && tailMinutes !== null;
      const minutes = after
        ? tailMinutes.run_min
        : (combined?.run_min ??
          runWalkMinutes(
            advised < count
              ? (runWalkMinutes(input.session_minutes) * advised) / count
              : input.session_minutes,
          ));
      drafts.push({
        id: `R${i + 1}`,
        type: "run_walk",
        long: false,
        placement: after ? "after_strength" : placement,
        min: minutes,
        max: minutes,
        planned: minutes,
        budget: input.session_minutes,
        work: null,
      });
    }
  } else if (combined !== null) {
    for (let i = 0; i < runs; i++)
      drafts.push(
        easyDraft(`R${i + 1}`, level, cap, input.session_minutes, {
          placement,
          fixed: combined.run_min,
        }),
      );
  } else {
    // Stresstest r2 (A): runs after strength are easy; hard and long runs
    // stay on the own days.
    const own = runs - tail;
    // Click test 23.12.2026: with one run on a day of its own and the rest
    // fixed short after strength, the share rule (R-F46, R-F48) would cut the
    // "long" run under what the user already runs. Then it is a plain easy
    // run of the usual length, not a long run in name only.
    const share = longShareMax(runs, level);
    const longCut =
      own === 1 &&
      tail > 0 &&
      tailMinutes !== null &&
      input.race_distance !== "half_marathon" &&
      Math.floor((share / (1 - share)) * tail * tailMinutes.run_min) <
        (input.longest_run_min ?? 0);
    const long =
      own >= 1 &&
      !longCut &&
      hasLongRun(runs, input.race_distance, input.run_focus?.distance ?? false);
    maxHard = maxHardRuns({
      runs_per_week: runs,
      priority: input.priority,
      run_level: level,
      fitness_goal: input.race_distance === null,
      base_phase:
        input.race_distance !== null &&
        (input.phase === "base" || input.phase === "none"),
      beginner_days_since_start: input.beginner_days_since_start ?? null,
      pause_days: input.pause_days ?? null,
      physical_job_early: input.physical_job_early ?? false,
    });
    if (input.phase === "taper") maxHard = Math.min(maxHard, 1);
    if (input.inactive_first_weeks === true || aboveAdvised) maxHard = 0;
    // Stresstest r2 (E): "longer" without "faster" (and no race) builds
    // the endurance base: always one easy run besides the long one, and one
    // hard run fewer than the week allows from three runs on.
    const enduranceFocus =
      input.race_distance === null &&
      (input.run_focus?.distance ?? false) &&
      !(input.run_focus?.speed ?? false);
    const hard = Math.max(
      0,
      Math.min(
        enduranceFocus && runs >= 3 ? maxHard - 1 : maxHard,
        own - (long || longCut ? 1 : 0) - (enduranceFocus ? 1 : 0),
      ),
    );
    const hardTypes = hardTypesFor(
      input.run_goal,
      input.race_distance,
      input.phase,
      input.run_focus?.speed ?? false,
      level,
      input.regular_runner ?? null,
    );
    // Stresstest r3: the user's limit of the long run holds for every run,
    // so the long run is never the shortest of the week.
    const longMax = input.long_run_minutes_max;
    const otherBudget = Math.min(
      ownBudget,
      longMax ?? Number.POSITIVE_INFINITY,
    );
    let n = 0;
    for (let i = 0; i < hard; i++) {
      const type = hardTypes[i % hardTypes.length]!;
      const std = standardOf(type, lengths);
      const span = isContinuous(type)
        ? CONTINUOUS_MINUTES[type].span[lengths]
        : null;
      const max = Math.min(
        span?.max ?? std.total,
        cap ?? std.total,
        otherBudget,
      );
      const min = Math.min(span?.min ?? std.total, max);
      drafts.push({
        id: `R${++n}`,
        type,
        long: false,
        placement,
        min,
        max,
        planned: clamp(std.total, min, max),
        budget: ownBudget,
        work: std.work,
      });
    }
    for (let i = hard + (long ? 1 : 0); i < own; i++)
      drafts.push(
        easyDraft(`R${++n}`, lengths, cap, otherBudget, {
          placement,
          // Without a hard run the easy runs may grow to their span, so the
          // long run keeps its length (long share, F48).
          ...(enduranceFocus && long ? { roomy: true } : {}),
        }),
      );
    if (tailMinutes !== null)
      for (let i = 0; i < tail; i++)
        drafts.push(
          easyDraft(`R${++n}`, level, cap, input.session_minutes, {
            placement: "after_strength",
            fixed: tailMinutes.run_min,
          }),
        );
    if (long) {
      const span = CONTINUOUS_MINUTES.long.span[lengths];
      // Ten runs or fewer in three months: the shortest long run first.
      const start =
        input.length_level !== undefined && input.regular_runner === false
          ? span.min
          : span.def;
      const max = Math.min(
        cap ?? start,
        longBudget,
        Math.max(span.max, HM_PEAK_LONG_MAX_MIN),
      );
      drafts.push({
        id: `R${++n}`,
        type: "long",
        long: true,
        placement,
        min: Math.min(span.min, max),
        max,
        planned: max,
        budget: longBudget,
        work: 0,
      });
    }
    weekLimit = fitMinutes(drafts, input, runs, advisedRuns);
  }

  const result: TemplateRuns = {
    ...empty,
    runs: drafts.map((d) => slotOf(d)),
    max_hard_runs: maxHard,
    combine_run_min: (combined ?? tailMinutes)?.run_min ?? null,
    combine_strength_min: (combined ?? tailMinutes)?.strength_min ?? null,
    run_walk: input.run_walk,
    not_adjacent: input.run_walk ? drafts.map((d) => d.id) : [],
    feasibility_codes: feasibility,
  };
  for (const d of drafts) {
    result.planned_min[d.id] = d.planned;
    result.intense_min[d.id] = intenseOf(d);
  }
  result.run_minutes_week = drafts.reduce((s, d) => s + d.planned, 0);
  result.week_limit_min = weekLimit;
  result.over_week_limit =
    weekLimit !== null && result.run_minutes_week > weekLimit;
  return result;
}

/**
 * Minutes of a run-walk session at the start stage (R-F96-02, U-b-19): 5 min
 * walking before and after, `60 s / 90 s × 8`; within the run budget fewer
 * repetitions, never under `RUN_WALK_BLOCK_MIN_REPS`. 60 min → 30, 20 → 20.
 */
export function runWalkMinutes(budgetMin: number): number {
  const rep = RUN_WALK_START.run_s + RUN_WALK_START.walk_s;
  const reps = clamp(
    Math.floor((budgetMin * 60 - 2 * RUN_WALK_BUFFER_S) / rep),
    RUN_WALK_BLOCK_MIN_REPS,
    RUN_WALK_START.reps,
  );
  return Math.ceil((2 * RUN_WALK_BUFFER_S + reps * rep) / 60);
}

function easyDraft(
  id: string,
  level: Level,
  cap: number | null,
  budget: number,
  opts: { placement: RunSlot["placement"]; fixed?: number; roomy?: boolean },
): Draft {
  const span = CONTINUOUS_MINUTES.base.span[level];
  if (opts.fixed !== undefined)
    return {
      id,
      type: "base",
      long: false,
      placement: opts.placement,
      min: opts.fixed,
      max: opts.fixed,
      planned: opts.fixed,
      budget,
      work: 0,
    };
  const max = Math.min(
    span.max,
    cap ?? (opts.roomy === true ? span.max : span.def),
    budget,
  );
  const min = Math.min(span.min, max);
  return {
    id,
    type: "base",
    long: false,
    placement: opts.placement,
    min,
    max,
    planned: clamp(span.def, min, max),
    budget,
    work: 0,
  };
}

/** Long share, weekly growth and the strength-priority week (F48, F46, U-a-42). */
function fitMinutes(
  drafts: Draft[],
  input: TemplateRunsInput,
  runs: number,
  advised: number,
): number | null {
  const long = drafts.find((d) => d.long);
  const easy = drafts.filter((d) => !d.long && d.type === "base");
  const hard = drafts.filter((d) => !d.long && d.type !== "base");
  const share = longShareMax(runs, input.run_level);
  const experienced = input.run_level !== "beginner";
  const wished = new Map(drafts.map((d) => [d, d.planned] as const));
  const others = () =>
    drafts.filter((d) => !d.long).reduce((s, d) => s + d.planned, 0);
  // Long share (R-F48-06): first raise the easy runs within their limits.
  if (long !== undefined) {
    let need = Math.ceil((long.planned * (1 - share)) / share) - others();
    for (const d of easy) {
      if (need <= 0) break;
      const add = Math.min(need, d.max - d.planned);
      d.planned += add;
      need -= add;
    }
  }
  const limits = [weekVolumeCap(input.base_minutes_per_week)];
  // F54: about 120 minutes are the standard, from 150 on the check hints.
  // Kevin 22.12.2026: runs of a sensible length come first, so up to there.
  if (input.priority === "strength")
    limits.push(STRENGTH_PRIORITY_RUN_MIN_WEEK_HINT);
  // Beginner above the advised number of runs: the minutes of that number.
  if (runs > advised)
    limits.push(
      Math.round(
        (drafts.reduce((sum, d) => sum + d.planned, 0) * advised) / runs,
      ),
    );
  const limit = Math.min(
    ...limits.filter((v): v is number => v !== null),
    Number.POSITIVE_INFINITY,
  );
  if (Number.isFinite(limit)) {
    // First down to the shortest sensible length, below it only if needed.
    const floors = new Map(drafts.map((d) => [d, d.min] as const));
    if (experienced) {
      for (const d of easy)
        d.min = Math.max(
          d.min,
          Math.min(EASY_RUN_FROM_MIN_EXPERIENCED, d.planned),
        );
      if (long !== undefined)
        long.min = Math.min(
          long.min,
          Math.max(
            LONG_RUN_FROM_MIN_EXPERIENCED,
            Math.floor((share / (1 - share)) * others()),
          ),
        );
      lowerTo(drafts, limit, [long ? [long] : [], easy, hard]);
      for (const [d, min] of floors) d.min = Math.min(min, d.planned);
    }
    lowerTo(drafts, limit, [easy, long ? [long] : [], hard]);
  }
  if (long !== undefined) {
    const allowed = Math.floor((share / (1 - share)) * others());
    if (long.planned > allowed) long.planned = Math.max(allowed, 0);
    long.min = Math.min(long.min, long.planned);
    // Minutes the share took from the long run go to the easy runs, and the
    // long run follows, up to what each was planned with.
    for (let guard = 0; guard < 600; guard += 1) {
      if (drafts.reduce((s, d) => s + d.planned, 0) >= limit) break;
      if (
        long.planned < wished.get(long)! &&
        long.planned + 1 <= (share / (1 - share)) * others()
      ) {
        long.planned += 1;
        continue;
      }
      const next = easy
        .filter((d) => d.planned < wished.get(d)!)
        .sort((a, b) => a.planned - b.planned)[0];
      if (next === undefined) break;
      next.planned += 1;
    }
  }
  // The range of an experienced runner starts at a sensible length.
  if (experienced)
    for (const d of easy)
      if (d.min < d.max)
        d.min = Math.max(
          d.min,
          Math.min(EASY_RUN_FROM_MIN_EXPERIENCED, d.planned),
        );
  return Number.isFinite(limit) ? limit : null;
}

function intenseOf(d: Draft): number {
  const value = intenseMinutes({
    run_type: d.type,
    total_s: d.planned * 60,
    work_s: d.work === null ? null : d.work * 60,
  });
  return value === null ? 0 : Math.min(d.planned, value);
}

function slotOf(d: Draft): RunSlot {
  return {
    run_slot_id: d.id,
    weekday: null,
    run_type: d.type,
    intensity_class: intensityClassOf(d.type),
    counts_as_hard: countsAsHard({ run_type: d.type }),
    long: d.long,
    is_race: false,
    leg_demanding: isLegDemandingRun({ run_type: d.type, minutes: d.planned }),
    minutes_min: Math.min(d.min, d.planned),
    minutes_max: Math.max(d.max, d.planned),
    budget_min: d.budget,
    placement: d.placement,
    after_session_key: null,
  };
}

/**
 * The race as a run slot for the race week (G-13, R-F103-01, R-F101-06): a
 * fixed day, hard for the distances, never counted in `hard_runs` or
 * `hard_units`; its minutes from the distance at the assumed easy pace (an
 * upper bound), outside every budget.
 */
export function raceSlot(
  distance: RaceDistance,
  level: Level,
  weekday: IsoWeekday | null = null,
): RunSlot {
  const minutes = Math.ceil(
    (RACE_KM[distance] * ASSUMED_EASY_PACE_S_PER_KM[level]) / 60,
  );
  return {
    run_slot_id: "RACE",
    weekday,
    run_type: "test",
    intensity_class: intensityClassOf("test"),
    counts_as_hard: countsAsHard({ run_type: "test", is_race: true }),
    long: false,
    is_race: true,
    leg_demanding: true,
    minutes_min: minutes,
    minutes_max: minutes,
    budget_min: minutes,
    placement: "own_day",
    after_session_key: null,
  };
}

/** Hard units of runs and cardio (F83, AB-60); a race never counts (G-13). */
export function hardUnitsOf(
  runs: readonly Pick<RunSlot, "counts_as_hard" | "is_race">[],
  cardio: readonly Pick<CardioSlot, "counts_as_hard">[] = [],
): number {
  return (
    runs.filter((r) => r.counts_as_hard && !r.is_race).length +
    cardio.filter((c) => c.counts_as_hard).length
  );
}

/** Do no two of these weekdays follow each other, Sunday next to Monday (R-F96-02)? */
export function noConsecutiveDays(weekdays: readonly IsoWeekday[]): boolean {
  const set = new Set(weekdays);
  if (set.size < weekdays.length) return false;
  return weekdays.every((d) => !set.has(((d % 7) + 1) as IsoWeekday));
}

/* ---------------------------------------------------------------- cardio */

export interface TemplateCardioInput {
  readonly primary_goal: PrimaryGoal;
  readonly secondary_goals: readonly PrimaryGoal[];
  /** F94 start: no runs in the last months and a sitting job. */
  readonly low_activity_start: boolean;
  readonly cardio_finisher_wanted: boolean | null;
  readonly session_minutes: number;
  /** Full strength sessions of the week (not `runner_strength`). */
  readonly strength_sessions: number;
  /** Calendar days with a strength session. */
  readonly strength_days: number;
  readonly days_per_week: number;
  readonly run_placement: RunPlacement | null;
  /** Calendar days allowed in total; default `extra` 6, else `min(days_per_week, 6)`. */
  readonly training_days_cap?: number;
  /** Place of the cardio days (mixed resolved by the caller); null = unknown. */
  readonly place: Place | null;
  readonly protect_areas: readonly BodyArea[];
  /** The caller has a free hard unit and spacing for a hard cardio session. */
  readonly allow_hard_cardio: boolean;
  /** R-F94-03: beginners in the first 4 weeks get no hard cardio. */
  readonly beginner_first_weeks?: boolean;
  /** F109-03: inactive before, first 4 weeks. */
  readonly inactive_first_weeks?: boolean;
}

export interface TemplateCardio {
  cardio: CardioSlot[];
  cardio_minutes_week: WeekTemplate["cardio_minutes_week"];
  /** Minutes of the finisher per eligible strength session; input of W2-05 (OR-27). */
  cardio_finisher_min: number | null;
  /** Strength sessions with a finisher (not those with a combined run). */
  finisher_sessions: number;
  /** Share of easy minutes in all cardio minutes (R-F94-03); null without cardio target. */
  easy_share: number | null;
}

/**
 * The cardio target of the week (F94): fat loss as main goal 150, as a
 * secondary goal 90; at a low-activity start 90 or 60 (the ramp of 15–20 % a
 * week is `cardioTargetForWeek`). `null` without fat loss.
 */
export function cardioTarget(
  primary: PrimaryGoal,
  secondary: readonly PrimaryGoal[],
  lowActivityStart: boolean,
): number | null {
  if (primary === "fat_loss")
    return lowActivityStart
      ? CARDIO_START_LOW_ACTIVITY.with_low_activity
      : CARDIO_TARGET_FAT_LOSS.target;
  if (secondary.includes("fat_loss"))
    return lowActivityStart
      ? CARDIO_START_LOW_ACTIVITY.otherwise
      : CARDIO_TARGET_FAT_LOSS_SECONDARY.target;
  return null;
}

/** Target after `weeks` weeks of ramp from the start (+15 % a week, the cautious end). */
export function cardioTargetForWeek(
  start: number,
  target: number,
  weeks: number,
): number {
  let value = start;
  for (let i = 0; i < weeks && value < target; i++)
    value = Math.floor(value * (1 + CARDIO_WEEKLY_INCREASE_MAX.min));
  return Math.min(value, target);
}

/**
 * Default modality (AB-60, R-F94-04): in the gym the bike, with a protected
 * lower back (and no knee, hip or ankle) the cross trainer; at home, outdoors
 * or unknown brisk walking (no devices in the equipment list, R-F57-07).
 */
export function cardioModalityFor(
  place: Place | null,
  protect: readonly BodyArea[],
): CardioSlot["modality"] {
  if (place !== "gym") return "walking";
  const legs = protect.some(
    (a) => a === "knee" || a === "hip" || a === "ankle",
  );
  if (!legs && protect.includes("lower_back")) return "cross_trainer";
  return "bike";
}

/** Counted minutes of runs: whole run plus its work parts again (F94, E12). */
export function countedRunMinutes(runs: TemplateRuns): number {
  return runs.runs.reduce(
    (sum, r) =>
      sum +
      (runs.planned_min[r.run_slot_id] ?? 0) +
      (r.counts_as_hard ? (runs.intense_min[r.run_slot_id] ?? 0) : 0),
    0,
  );
}

/**
 * Cardio of the week in the order of R-F94-02: runs count first, then the
 * cardio finisher (15 min, 10 at a budget up to 30, only on strength sessions
 * without a combined run), then own cardio sessions of 30–45 minutes on free
 * days only (K-H, AB-60). Hard minutes count twice; at most one hard session,
 * never for beginners or the formerly inactive in their first 4 weeks, and
 * only when 80 % of the minutes stay easy (R-F94-03). Strength is never cut.
 */
export function planTemplateCardio(
  input: TemplateCardioInput,
  runs: TemplateRuns,
): TemplateCardio {
  const target = cardioTarget(
    input.primary_goal,
    input.secondary_goals,
    input.low_activity_start,
  );
  const combined = runs.runs.filter(
    (r) => r.placement === "after_strength",
  ).length;
  const ownDayRuns = runs.runs.length - combined;
  const eligible = Math.max(0, input.strength_sessions - combined);
  const fromRuns = countedRunMinutes(runs);

  const finisherMin =
    input.session_minutes <= 30
      ? CARDIO_FINISHER_SHORT_MIN
      : CARDIO_FINISHER_DEFAULT_MIN;
  const wantsFinisher =
    input.cardio_finisher_wanted === true ||
    (input.cardio_finisher_wanted === null &&
      target !== null &&
      fromRuns < target);
  const finishers = wantsFinisher ? eligible : 0;
  const fromFinishers = finishers * finisherMin;

  const cardio: CardioSlot[] = [];
  if (target !== null) {
    const gap = target - fromRuns - fromFinishers;
    const cap =
      input.training_days_cap ??
      (input.run_placement === "extra" ? 6 : Math.min(input.days_per_week, 6));
    const free = Math.max(0, cap - input.strength_days - ownDayRuns);
    if (gap > 0 && free > 0) {
      const count = Math.min(free, Math.ceil(gap / CARDIO_SESSION_MIN.max));
      const minutes = clamp(
        Math.ceil(gap / count / 5) * 5,
        CARDIO_SESSION_MIN.min,
        CARDIO_SESSION_MIN.max,
      );
      const modality = cardioModalityFor(input.place, input.protect_areas);
      for (let i = 0; i < count; i++)
        cardio.push({
          cardio_slot_id: `C${i + 1}`,
          weekday: null,
          minutes,
          intensity: "easy",
          counts_as_hard: false,
          modality,
        });
      maybeHardSession(cardio, input, runs, fromFinishers);
    }
  }

  const planned =
    fromRuns + fromFinishers + cardio.reduce((s, c) => s + countedCardio(c), 0);
  return {
    cardio,
    cardio_minutes_week:
      target === null
        ? null
        : { target, planned, gap: Math.max(0, target - planned) },
    cardio_finisher_min: finishers > 0 ? finisherMin : null,
    finisher_sessions: finishers,
    easy_share: target === null ? null : easyShare(runs, fromFinishers, cardio),
  };
}

const countedCardio = (c: CardioSlot) =>
  c.counts_as_hard ? c.minutes * CARDIO_HARD_MINUTES_WEIGHT : c.minutes;

/** Easy minutes over all cardio minutes (actual minutes, R-F94-03). */
export function easyShare(
  runs: TemplateRuns,
  finisherMinutes: number,
  cardio: readonly CardioSlot[],
): number | null {
  const runTotal = runs.run_minutes_week;
  const runHard = runs.runs.reduce(
    (s, r) =>
      s + (r.counts_as_hard ? (runs.intense_min[r.run_slot_id] ?? 0) : 0),
    0,
  );
  const cardioTotal = cardio.reduce((s, c) => s + c.minutes, 0);
  const cardioHard = cardio
    .filter((c) => c.counts_as_hard)
    .reduce((s, c) => s + c.minutes, 0);
  const total = runTotal + finisherMinutes + cardioTotal;
  if (total === 0) return null;
  return (total - runHard - cardioHard) / total;
}

/** Turns the last session hard when allowed and 80 % stay easy (R-F94-03, F109-03). */
function maybeHardSession(
  cardio: CardioSlot[],
  input: TemplateCardioInput,
  runs: TemplateRuns,
  finisherMinutes: number,
) {
  if (
    !input.allow_hard_cardio ||
    input.beginner_first_weeks === true ||
    input.inactive_first_weeks === true ||
    CARDIO_HARD_UNITS_MAX < 1 ||
    cardio.length === 0
  )
    return;
  const last = cardio[cardio.length - 1]!;
  const trial: CardioSlot = {
    ...last,
    intensity: "hard",
    counts_as_hard: true,
  };
  const next = [...cardio.slice(0, -1), trial];
  const share = easyShare(runs, finisherMinutes, next);
  if (share !== null && share >= EASY_SHARE_MIN)
    cardio[cardio.length - 1] = trial;
}
