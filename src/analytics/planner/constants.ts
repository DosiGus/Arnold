/**
 * Constants of the weekly planner (ARN-WP, W1-01; Handbuch 5.4 = E6 4).
 * One source for all numbers of the rules. Pure: no clock, no randomness, no I/O.
 * Frozen after W1-01: a change is a contract change (Handbuch 7.1).
 *
 * Every constant carries its unit and source as a comment and its evidence
 * grade in `CONSTANT_META` (E6: a number without a source is at most a
 * "faustregel"). Only created here, not yet wired in (Handbuch W1-01, "Fallen").
 *
 * Not here on purpose: HARD_RUN_TYPES (single source: shared/run-contract.ts),
 * the storage limit TARGET_RIR_MAX = 5 (arnold-schema-v1.ts) and the
 * constants of plan-insights.ts (plans without a week scaffold).
 */
import { MAX_TRAINING_WEEKDAYS } from "../../shared/weekdays.js";
import type {
  BodyArea,
  DeltHead,
  Evidence,
  LegDamage,
  Level,
  Pattern,
  PrimaryGoal,
  Priority,
  PushAngle,
} from "./types.js";

/** Weekly set range of a goal and level (F19). */
export interface SetRange {
  readonly min: number;
  readonly max: number;
  readonly start: number;
}
/** Whole-number range [low, high]. */
export type NumberPair = readonly [number, number];
/** Rep ranges of a goal by slot role (F34). */
export interface RepRangeRow {
  readonly main: NumberPair;
  readonly main_beginner?: NumberPair;
  readonly main_upper?: NumberPair;
  readonly secondary: NumberPair;
  readonly secondary_alt?: NumberPair;
  readonly accessory: NumberPair;
}
/** Roles of the RIR table (F35). */
export type RirRole = "main" | "secondary" | "accessory" | "power_plyo";
/** A target RIR: one value, a range or none ("-" in F35). */
export type RirValue = number | NumberPair | null;
export interface RirRow {
  readonly standard: number;
  readonly beginner: RirValue;
  readonly strength: RirValue;
  readonly light_leg_day: RirValue;
  readonly protect_area: RirValue;
}
/** Rest by role (F36); a pair is a range. */
export interface RestRow {
  readonly main: number | NumberPair;
  /** Upper body main lift of endurance_running (main = legs there). */
  readonly main_upper?: number;
  readonly secondary: number | NumberPair;
  readonly accessory: number | NumberPair;
}
export interface SlotCountRange {
  readonly min: number;
  readonly max: number;
}

/** Evidence, unit and source of a constant (E6: "evidence"). */
export interface ConstantMeta {
  readonly unit: string;
  readonly source: string;
  readonly evidence: Evidence;
}

/**
 * Rounding (G-16): set counts and tolerances round half up, so 0.5 becomes 1
 * and 1.5 becomes 2. Minute caps use Math.floor instead. Not for negatives.
 */
export function roundHalfUp(value: number): number {
  return Math.floor(value + 0.5);
}

/** Leg factor by runs per week (F21, LEG_FACTOR_BY_RUNS); 5 or more use the last step. */
export function legFactorByRuns(runsPerWeek: number): number {
  const runs = Math.max(0, Math.floor(runsPerWeek));
  return runs >= 5
    ? LEG_FACTOR_BY_RUNS_FROM_5
    : LEG_FACTOR_BY_RUNS[runs as 0 | 1 | 2 | 3 | 4];
}

/* ----------------------------------------------------------------- 4.1 Week and days */

/** days/week. Source: F10, E5. */
export const REST_DAYS_MIN = 1;

/** days/week. Source: F10, E14. */
export const REST_DAYS_MIN_BEGINNER = 2;

/** weeks. Source: F14. */
export const BEGINNER_PHASE_WEEKS = 4;

/** days (default, soft). Source: F14, G-7. */
export const BEGINNER_MAX_DAYS_TOTAL = 4;

/** days. Source: E14. */
export const BEGINNER_DAYS_OVERRIDABLE_ABOVE = 5;

/** days. Source: E14. */
export const BEGINNER_MAX_STRENGTH_DAYS_DEFAULT = 3;

/** days. Source: E14. */
export const BEGINNER_MAX_STRENGTH_DAYS_WISH = 4;

/** runs/week. Source: F14. */
export const BEGINNER_MAX_RUNS = 3;

/** Runs a week a beginner without runs in the last three months starts with (R-F14-05). */
export const BEGINNER_MAX_RUNS_NO_RECENT = 2;

/** week. Source: F14-06. */
export const BEGINNER_END_MIN_WEEK = 5;

/** sessions. Source: F14-06. */
export const BEGINNER_END_MIN_SESSIONS = 8;

/** days. Source: F104-01. */
export const EXTRA_MAX_DAYS = MAX_TRAINING_WEEKDAYS;

/** days. Source: U-a-17. */
export const MAX_DAYS_IN_ROW_HINT = 5;

/** days. Source: U-a-17. */
export const MAX_DAYS_IN_ROW_HINT_BEGINNER = 4;

/** points. Source: F11, E40. */
export const PENALTY_HARD_BEFORE_HEAVY = 20;

/** points (priority running). Source: F11, E40. */
export const PENALTY_HARD_BEFORE_HEAVY_RUNNING = 0;

/** points. Source: F11. */
export const PENALTY_HEAVY_AFTER_LONG = 20;

/** points. Source: F11. */
export const PENALTY_HEAVY_AFTER_HEAVY = 50;

/** points. Source: F11. */
export const PENALTY_SAME_SESSION_BACK_TO_BACK = 30;

/** points. Source: U-a-37. */
export const PENALTY_HARD_X2_BEGINNER = 15;

/** points. Source: F11. */
export const PENALTY_PLYO_BEFORE_HARD = 10;

/** points (long run off its named day, or on a workday although the user may run at the weekend; above two runs in a row plus a chain of days, below a run next to heavy legs). Source: F11, R-F11-02, 26.12.2026. */
export const PENALTY_LONG_RUN_WEEKDAY_MISSED = 40;

/** points per run off the user's running weekdays (05.12.2026): above every soft cost, below the guard rails (forbidden pairs). Source: Kevin. */
export const PENALTY_RUN_WEEKDAY_MISSED = 200;

/** points per pair of runs on consecutive days (05.12.2026). Source: Kevin. */
export const PENALTY_RUNS_BACK_TO_BACK = 15;

/** points per run (any intensity) on the day before or after heavy legs (05.12.2026): a run between two heavy leg days costs twice. Above "heavy after heavy" (50), so a week with one heavy day less wins. Source: Kevin. */
export const PENALTY_RUN_NEXT_TO_HEAVY = 60;

/** points off a week with running priority that keeps a heavy leg day (06.12.2026): between a run on back-to-back days (15) and a run next to heavy legs (60), so the heavy day lands where no run is next to it instead of being dropped. Source: Kevin, Opus review. */
export const BONUS_HEAVY_DAY_RUNNING_PRIORITY = 30;

/** share. Source: F102, G-19. */
export const FIRST_WEEK_COUNTS_SHARE = 0.5;

/* ----------------------------------------------------------------- 4.2 Leg load and spacing */

/** -. Source: D-041. */
export const LEG_MUSCLES = [
  "quads",
  "hamstrings",
  "glutes",
  "adductors",
  "abductors",
] as const;

/** sets/day. Source: F27. */
export const LIGHT_LEG_SETS_MAX = 5;

/** sets/day. Source: F27, Ist. */
export const HEAVY_LEG_MIN_WORKING_SETS = 6;

/** RIR. Source: F27. */
export const LIGHT_LEG_RIR_MIN = 3;

/** RIR. Source: F27. */
export const HIGH_DAMAGE_HEAVY_RIR_MAX = 2;

/** contacts/day. Source: F27, F90. */
export const LIGHT_PLYO_CONTACTS_MAX = 40;

/** calendar days. Source: F50. */
export const HARD_AFTER_HEAVY_MIN_DAYS = 2;

/** calendar days. Source: F50. */
export const HARD_AFTER_HEAVY_BEGINNER_PREF_DAYS = 3;

/** calendar days. Source: F44, Ist. */
export const HARD_SPACING_DAYS = 2;

/** min. Source: F50. */
export const HEAVY_AFTER_LONG_BLOCK_MIN = 90;

/** min. Source: F51. */
export const EASY_AFTER_HEAVY_MAX_MIN = 45;

/** min (beginner or leg_block_week <= 2). Source: F51. */
export const EASY_AFTER_HEAVY_MAX_MIN_BEGINNER = 30;

/** min. Source: D-047. */
export const LEG_DEMANDING_EASY_RUN_MIN = 75;

/** min. Source: F54-05. */
export const STRENGTH_PRIORITY_EASY_BEFORE_HEAVY_MAX_MIN = 45;

/** weeks. Source: F21, F50. */
export const LEG_BLOCK_EARLY_WEEKS = 2;

/* ----------------------------------------------------------------- 4.3 Strength volume */

/** sets/week. Source: F19. */
// Kevin 05.12.2026: experienced users start in the middle of the range,
// not at its lower end (two stages, every experienced level is advanced).
export const WEEKLY_SET_RANGES = {
  muscle_gain: {
    beginner: { min: 6, max: 10, start: 8 },
    intermediate: { min: 10, max: 16, start: 12 },
    advanced: { min: 12, max: 20, start: 16 },
  },
  fat_loss: {
    beginner: { min: 6, max: 10, start: 8 },
    intermediate: { min: 10, max: 14, start: 10 },
    advanced: { min: 12, max: 16, start: 14 },
  },
  strength: {
    beginner: { min: 6, max: 10, start: 6 },
    intermediate: { min: 8, max: 14, start: 10 },
    advanced: { min: 10, max: 16, start: 13 },
  },
  general_fitness: {
    beginner: { min: 6, max: 8, start: 6 },
    intermediate: { min: 8, max: 12, start: 10 },
    advanced: { min: 10, max: 14, start: 12 },
  },
  endurance_running: {
    beginner: { min: 4, max: 8, start: 6 },
    intermediate: { min: 6, max: 10, start: 8 },
    advanced: { min: 8, max: 12, start: 10 },
  },
} as const satisfies Record<PrimaryGoal, Record<Level, SetRange>>;

/**
 * min. Source: Kevin 09.12.2026 (tester round): from this session length the
 * planner fills the time with optional places (`SlotSpec.from_min`) and lifts
 * the weekly targets of experienced users from the start of their F19 range
 * towards its upper end (`LONG_SESSION_FULL_MIN`), never above it or 20.
 */
export const LONG_SESSION_FROM_MIN = 75;

/**
 * min. Source: Kevin 23.12.2026 (click test: three days of 60 minutes left
 * four of five main groups under their F19 range while arm, calf and core
 * places stayed). From this session length the compound places of a long
 * session come in for experienced users; when the time is short, isolation
 * without focus goes before them.
 */
export const LONG_COMPOUND_FROM_MIN = 60;

/** min. Source: as LONG_SESSION_FROM_MIN; from here the upper end of the F19 range. */
export const LONG_SESSION_FULL_MIN = 90;

/**
 * share of the session time. Source: Kevin 22.12.2026 ("90 minutes are 90
 * minutes of strength"): below it `planTemplate` adds sets and places as far
 * as the weekly and session limits allow (template-fill.ts).
 */
export const FILL_FROM_RATIO = 0.95;

/**
 * strength days/week. Source: owner 22.12.2026: up to here the week holds
 * every basic movement (knee, hip, push, pull), also next to runs.
 */
export const FULL_WEEK_MAX_DAYS = 2;

/**
 * share of the session time. Source: owner 22.12.2026: a strength session
 * below it is filled another way, or the card says why it is shorter.
 */
export const SESSION_SHORT_BELOW_RATIO = 0.85;

/** steps. Loop guard of the fill, no training value. */
export const FILL_MAX_ROUNDS = 40;

/** -. Source: terms, F106. */
export const MAIN_GROUPS = ["chest", "back", "shoulders", "legs"] as const;

/** -. Source: terms, F106. */
export const MAIN_GROUPS_LEG_SPLIT = [
  "chest",
  "back",
  "shoulders",
  "legs_front",
  "legs_back",
] as const;

/** set. Source: F22, Ist. */
export const SECONDARY_SET_WEIGHT = 0.5;

/**
 * set. Source: Kevin 25.12.2026, 27.12.2026: only presses give it, for the
 * front part; side and rear delts count their own exercises. At half a set
 * each they filled the shoulders' week
 * and pushed the direct side and rear delt work out of the plan.
 */
export const SHOULDER_HELP_SET_WEIGHT = 1 / 3;

/** RIR. Source: terms. */
export const WORKING_SET_RIR_MAX = 4;

/** RIR (planner limit; storage limit TARGET_RIR_MAX = 5 stays in arnold-schema-v1). Source: K (chain of lighter weeks). */
export const PLANNER_TARGET_RIR_MAX = 4;

/** sets/group/session. Source: F23. */
export const SESSION_CAP_FRACTIONAL = {
  beginner: 6,
  intermediate: 8,
  advanced: 10,
} as const satisfies Record<Level, number>;

/** sets/group/session. Source: F23. */
export const SESSION_GROUP_OVERLOAD_HINT = 12;

/** sets/session. Source: F23. */
export const SESSION_WORKING_SETS_MAX = 30;

/** leg sets/day. Source: F21, F23. */
export const LEG_DAY_CAP_HEAVY = 16;

/** leg sets/day (priority running). Source: F21, F23. */
export const LEG_DAY_CAP_HEAVY_RUNNING = 9;

/** leg sets/day (beginner). Source: F21, F23. */
export const LEG_DAY_CAP_HEAVY_BEGINNER = 10;

/** leg sets/day. Source: F21. */
export const LEG_DAY_CAP_LIGHT = 5;

/** sets/week (at most day_caps_sum). Source: F21, G-24. */
export const LEG_SETS_MIN = 6;

/** sets/week. Source: U-a-7. */
export const LEG_SETS_MIN_MODIFIED_WEEK = 3;

/** factor by runs/week. Source: F21. */
export const LEG_FACTOR_BY_RUNS = {
  0: 1.0,
  1: 1.0,
  2: 0.9,
  3: 0.8,
  4: 0.7,
} as const;

/** factor (5 or more runs/week). Source: F21. */
export const LEG_FACTOR_BY_RUNS_FROM_5 = 0.6;

/** min/week. Source: F21. */
export const LEG_FACTOR_RUN_MIN_THRESHOLD = 150;

/** factor. Source: F21. */
export const LEG_FACTOR_RUN_MIN_PENALTY = 0.1;

/** factor. Source: F21. */
export const LEG_FACTOR_RUN_MIN_FLOOR = 0.5;

/** min. Source: F21. */
export const RUN_MINUTES_ASSUMED_PER_RUN = 40;

/** share per chain. Source: F106, G-1. */
export const LEG_CHAIN_SHARE = 0.75;

/** sets. Source: F55. */
export const CALF_SETS_PER_WEEK = { min: 4, max: 8 } as const;

/** sets. Source: F89. */
export const CORE_SETS_PER_WEEK = { min: 4, max: 6 } as const;

/** sets. Source: F89. */
export const CORE_SETS_PER_WEEK_BEGINNER = { min: 2, max: 4 } as const;

/** sets/week. Source: F64, E-AEB 12. */
export const SETS_BELOW_MINIMUM_HINT = 4;

/** sets/week. Source: F19, F80. */
export const WEEKLY_SETS_HARD_CAP_NO_WISH = 20;

/** sets/week of a chosen focus group (fractional, 05.12.2026): the focus is the wish that lifts the cap of 20. Source: Kevin. */
export const WEEKLY_SETS_CAP_FOCUS = 32;

/**
 * sets/week. Source: expert review 25.12.2026: direct arm work of a beginner
 * without an arm focus; before, arms filled a week whose back had four sets.
 */
export const ARM_SETS_BEGINNER_MAX = 10;

/**
 * sets/week: least direct sets per small muscle, by strength days (three or
 * more, two) and minutes (from 75, 60, 45, below). Someone new gets two less.
 * Source: Kevin 25.12.2026 (side and rear delts and triceps on their own),
 * numbers from the expert review of the same day.
 */
export const BALANCE_MIN_SETS = {
  many: {
    long: {
      "delt:side": 6,
      triceps: 4,
      "delt:rear": 4,
      biceps: 4,
      knee_flexion: 2,
      core: 2,
    },
    hour: {
      "delt:side": 4,
      triceps: 3,
      "delt:rear": 2,
      biceps: 2,
      knee_flexion: 2,
      core: 2,
    },
    short: { "delt:side": 2, triceps: 2, "delt:rear": 2 },
    tiny: { "delt:side": 2 },
  },
  two: {
    long: {
      chest: 6,
      "delt:side": 2,
      triceps: 2,
      "delt:rear": 2,
      knee_flexion: 2,
      biceps: 2,
      core: 2,
    },
    hour: {
      chest: 6,
      "delt:side": 2,
      triceps: 2,
      "delt:rear": 2,
      knee_flexion: 2,
    },
    short: { chest: 5, "delt:side": 2, knee_flexion: 2 },
    tiny: { chest: 5 },
  },
} as const;
/** share of the weekly minimum a group keeps when it gives sets away. */
export const BALANCE_FLOOR_SHARE = {
  many: 1,
  short: 0.8,
  two: 0.65,
  two_long: 1,
} as const;
/** years. Source: expert review 25.12.2026: calf raises in every week from here. */
export const CALVES_FROM_AGE = 60;
/**
 * sets/week: direct sets side and rear delts may each reach in time that is
 * left (few: someone new, or strength as the goal). Source: rule of thumb for the
 * own work Kevin asked for on 27.12.2026; the numbers are not his.
 */
export const DELT_FREE_TIME_SETS = { few: 4, many: 8 } as const;
/**
 * sets/week: least sets of exercises that train the hamstrings themselves (leg
 * curls and hip hinges). A hip thrust trains the glutes and counts nothing
 * here. `few`: someone new, a week with runs, or days under an hour. Source:
 * Kevin 27.12.2026 (6); `few` is a rule of thumb, runs load the hamstrings too.
 */
export const HAMSTRING_MIN_SETS = {
  one_day: 2,
  few: 4,
  many: 6,
  /** Added when the user chose the back of the legs as focus. */
  focus: 2,
} as const;
/**
 * sets/week: direct sets of a small muscle the user chose as focus (from two
 * strength days; one day). Source: stress test with invented users 27.12.2026:
 * a chosen calf focus could end without one calf exercise. Rule of thumb.
 */
export const FOCUS_SMALL_MIN_SETS = { many: 4, one: 2 } as const;
/** exercises/session: no small muscle adds one beyond this. Source: rule of thumb. */
export const EXERCISES_PER_SESSION_MAX = 10;
/** builds. Source: loop guard. */
export const BALANCE_MAX_BUILDS = 60;
/** sets/week without a focus on the arms. Source: expert review 25.12.2026. */
export const ARM_MUSCLE_DIRECT_SETS_MAX = 8;

/** sets/exercise. Source: expert review 25.12.2026: curls, raises, calves. */
export const SMALL_SETS_BEGINNER_MAX = 3;

/** share. Source: F80. */
export const TOLERANCE_SHARE = 0.15;

/** sets. Source: F80. */
export const TOLERANCE_MIN = 2;

/** share. Source: F20. */
export const FOCUS_BONUS_SHARE = 0.33;

/** sets. Source: F20. */
export const FOCUS_BONUS_MIN = 2;

/** sets (at most granted bonus). Source: F20, Ist, U-a-10. */
export const FOCUS_MARGIN_SETS = 2;

/** groups. Source: F20. */
export const FOCUS_GROUPS_AUTO_MAX = 2;

/** sets/group. Source: F3. */
export const SECONDARY_GOAL_MUSCLE_BONUS = 2;

/** weeks. Source: F24. */
export const RAMP_WEEKS = 2;

/** sets. Source: F24. */
export const BEGINNER_SETS_INCREASE = {
  step: 2,
  every_weeks: 4,
  max: 10,
} as const;

/** weeks. Source: F24. */
export const BEGINNER_PROMOTE_WEEKS = 26;

/** sessions/week. Source: F24. */
export const BEGINNER_PROMOTE_MIN_SESSIONS_PER_WEEK = 2;

/** days/week. Source: F16, F83. */
export const HEAVY_DAYS_MAX_WITH_RUNS = 2;

/** days/week (priority running). Source: F16, F83. */
export const HEAVY_DAYS_MAX_WITH_RUNS_RUNNING = 1;

/* ----------------------------------------------------------------- 4.4 Reps, RIR, rest, warm-up */

/** reps (main of endurance_running: legs; main_upper: upper body). Source: F34. */
export const REP_RANGES = {
  muscle_gain: {
    main: [6, 10],
    secondary: [6, 10],
    secondary_alt: [8, 12],
    accessory: [10, 15],
  },
  strength: {
    main: [4, 6],
    main_beginner: [6, 8],
    secondary: [6, 10],
    accessory: [8, 12],
  },
  fat_loss: { main: [8, 12], secondary: [8, 12], accessory: [12, 15] },
  general_fitness: { main: [8, 12], secondary: [8, 12], accessory: [12, 15] },
  endurance_running: {
    main: [4, 6],
    main_beginner: [6, 10],
    main_upper: [8, 12],
    secondary: [8, 12],
    accessory: [12, 15],
  },
} as const satisfies Record<PrimaryGoal, RepRangeRow>;

/** reps. Source: F34, R-F34-02. */
export const REP_RANGE_BEGINNER = [8, 12] as const;

/** reps. Source: F39, U-a-22. */
export const REP_WIDTH_WEIGHTED = [2, 5] as const;

/** reps. Source: F39, U-a-22. */
export const REP_WIDTH_BODYWEIGHT = [4, 10] as const;

/**
 * reps. Source: expert review 25.12.2026: large movements without any weight
 * for experienced users.
 */
export const UNLOADED_REPS: NumberPair = [10, 20];

/** reps. Source: F34. */
export const REP_EXTREME_MIN = 3;

/** reps. Source: F34. */
export const REP_EXTREME_MAX = 20;

/** s. Source: F89. */
export const HOLD_SECONDS_CORE = [20, 45] as const;

/** s (guide 40, overhead 30). Source: D-125. */
export const HOLD_SECONDS_CARRY = [30, 45] as const;

/** s. Source: U-b-41. */
export const HOLD_STEP_S = 5;

/** s. Source: U-b-41. */
export const HOLD_MAX_CORE_S = 45;

/** s. Source: U-b-41. */
export const HOLD_MAX_CARRY_S = 60;

/** share. Source: U-b-42. */
export const HOLD_WORKING_SET_SHARE = 0.8;

/** RIR (null = no value; a pair is a range). Source: F35. */
export const TARGET_RIR = {
  main: {
    standard: 2,
    beginner: [2, 3],
    strength: [2, 3],
    light_leg_day: null,
    protect_area: 3,
  },
  secondary: {
    standard: 2,
    beginner: [2, 3],
    strength: 2,
    light_leg_day: 3,
    protect_area: 3,
  },
  accessory: {
    standard: 1,
    beginner: 2,
    strength: [1, 2],
    light_leg_day: 3,
    protect_area: 2,
  },
  power_plyo: {
    standard: 3,
    beginner: null,
    strength: 3,
    light_leg_day: null,
    protect_area: null,
  },
} as const satisfies Record<RirRole, RirRow>;

/** RIR. Source: F35, F87. */
export const RIR_BONUS_NO_HISTORY = 1;

/** weeks. Source: F35, F87. */
export const RIR_BONUS_NO_HISTORY_WEEKS = 2;

/** s (main of endurance_running: legs; main_upper: upper body). Source: F36. */
export const REST_SECONDS = {
  muscle_gain: { main: 150, secondary: 120, accessory: 90 },
  strength: { main: 180, secondary: 150, accessory: [90, 120] },
  fat_loss: { main: 120, secondary: [90, 120], accessory: 75 },
  general_fitness: { main: 120, secondary: [90, 120], accessory: 75 },
  endurance_running: {
    main: 150,
    main_upper: 120,
    secondary: [90, 120],
    accessory: 75,
  },
} as const satisfies Record<PrimaryGoal, RestRow>;

/** s. Source: F36, F64. */
export const REST_MIN_S = 60;

/** s. Source: F36. */
export const REST_BONUS_HIGH_DAMAGE_LEG_S = 30;

/** s. Source: F36. */
export const SUPERSET_INTRA_REST_S = 60;

/** s. Source: F36. */
export const SUPERSET_MIN_PER_EXERCISE_S = 120;

/** s. Step in which a pair gets rest back, no training value. */
export const SUPERSET_REST_STEP_S = 15;

/** min. Source: E16. */
export const SUPERSET_DEFAULT_BELOW_MIN = 30;

/** min. Source: F38. */
export const WARMUP_BASE_MIN = 5;

/** sets. Source: F38. */
export const WARMUP_SETS_MAIN = [2, 3] as const;

/** min. Source: F38. */
export const WARMUP_BONUS_HIGH_MAIN_MIN = 2;

/** min. Source: F38. */
export const WARMUP_BONUS_ABOVE_SESSION_MIN = 60;

/** min. Source: F64. */
export const WARMUP_SHORT_MIN = 2;

/** s/side. Source: F59, F93. */
export const WARMUP_STATIC_HOLD_MAX_S = 30;

/** % of working weight x reps. Source: Ist. */
export const HEAVY_RAMP = [
  { percent: 50, reps: 5 },
  { percent: 70, reps: 3 },
  { percent: 85, reps: 1 },
] as const;

/** % of working weight x reps. Source: Ist. */
export const MODERATE_RAMP = [
  { percent: 50, reps: 8 },
  { percent: 75, reps: 3 },
] as const;

/** share. Source: F37. */
export const TOP_BACKOFF_DROP = 0.1;

/* ----------------------------------------------------------------- 4.5 Time budget */

/** s. Source: F63. */
export const WORK_S_PER_REP = 4;

/** s. Source: F63. */
export const WORK_S_MIN = 30;

/** s. Source: F63. */
export const WORK_S_MAX = 60;

/** factor. Source: F63. */
export const UNILATERAL_WORK_FACTOR = 2;

/** s. Source: F63. */
export const HOLD_WORK_EXTRA_S = 10;

/** min per set (total). Source: F63, U-b-24. */
export const FALLBACK_SET_MIN_COMPOUND = 3;

/** min per set (total). Source: F63, U-b-24. */
export const FALLBACK_SET_MIN_ISOLATION = 2;

/** min. Source: F63. */
export const CHANGEOVER_MIN_BARBELL = 1.5;

/** min. Source: F63. */
export const CHANGEOVER_MIN_OTHER = 1.0;

/** min. Source: F63. */
export const COMBINE_TRANSITION_MIN = 5;

/** share. Source: F63. */
export const TIME_PLANNER_TARGET = 1.0;

/** share. Source: F63, K-C. */
export const TIME_PLANNER_MAX_FOR_MINIMUM = 1.2;

/** share. Source: K-C, E15. */
export const TIME_HINT_ABOVE = 1.2;

/** share. Source: K-C, E15. */
export const TIME_OVERRIDABLE_ABOVE = 1.35;

/** min (sessions up to this length may reach SHORT_SESSION_MAX_RATIO). Source: OR-56 Nr. 3 (Kevin). */
export const SHORT_SESSION_MAX_MIN = 30;

/** share (upper bound of the budget share for sessions up to SHORT_SESSION_MAX_MIN, reported as session_time_tight). Source: OR-56 Nr. 3 (Kevin). */
export const SHORT_SESSION_MAX_RATIO = 1.4;

/** min/session. Source: F3. */
export const SECONDARY_GOAL_MAX_COST_MIN = 15;

/** min. Source: F65, G-18. */
export const SHORTEN_MIN_STRENGTH_MIN = 15;

/** min. Source: F94, Ist. */
export const CARDIO_FINISHER_DEFAULT_MIN = 15;

/** min. Source: F64. */
export const CARDIO_FINISHER_RANGE_MIN = [10, 20] as const;

/** min. Source: F64. */
export const CARDIO_FINISHER_SHORT_MIN = 10;

/** min (long run budget = max(session_minutes, this value)). Source: F101. */
export const LONG_RUN_BUDGET_DEFAULT_MIN = 90;

/** min. Source: F8, F52, G-9. */
export const COMBINE_RUN_DEFAULT_MIN = 25;

/** min. Source: F8, F52, G-9. */
export const COMBINE_RUN_RANGE_MIN = [20, 30] as const;

/** min. Source: F8, F52, G-9. */
export const COMBINE_RUN_WISH_MAX_MIN = 45;

/** share (of the combined unit). Source: PB-05. */
export const COMBINE_RUN_SHARE = 0.3;

/** min. Source: F52, E39. */
export const LARGE_BUDGET_MIN = 90;

/** share (0.67 to 0.75, only with reason). Source: F52, E39. */
export const LARGE_BUDGET_STRENGTH_SHARE = 0.7;

/** min. Source: E42. */
export const RUNNER_STRENGTH_MIN = [20, 30] as const;

/** min/week. Source: F54, Ist. */
export const STRENGTH_PRIORITY_RUN_MIN_WEEK = 120;

/** min/week. Source: F54, Ist. */
export const STRENGTH_PRIORITY_RUN_MIN_WEEK_HINT = 150;

/**
 * min. Source: Kevin 22.12.2026 ("kurze Läufe 40 bis 60 Minuten, lange 60 bis
 * 90"): an easy run and the long run of an experienced runner do not start
 * shorter where time, growth cap (F46) and the week allow it.
 */
export const EASY_RUN_FROM_MIN_EXPERIENCED = 40;
export const LONG_RUN_FROM_MIN_EXPERIENCED = 60;

/* ----------------------------------------------------------------- 4.6 Running */

/** runs. Source: F44, Ist. */
export const MAX_HARD_RUNS_STRENGTH_FOCUS = 1;

/** runs. Source: F44, Ist. */
export const MAX_HARD_RUNS_BALANCED = 1;

/** runs (advanced and 4 or more runs). Source: F44, Ist. */
export const MAX_HARD_RUNS_BALANCED_ADVANCED = 2;

/** runs. Source: F44, Ist. */
export const MAX_HARD_RUNS_BEGINNER = 1;

/** runs. Source: F44, Ist. */
export const MAX_HARD_RUNS_BASE_PHASE = 1;

/** runs/week. Source: F44, U-a-13. */
export const HARD_RUNS_ABSOLUTE_MAX = 3;

/** runs. Source: F76. */
export const HARD_RUNS_OVERRIDE_MAX_EXTRA = 1;

/** days. Source: F44, Ist. */
export const BEGINNER_FIRST_WEEKS_DAYS = 28;

/** days. Source: F44. */
export const REENTRY_NO_HARD_ABOVE_DAYS = 14;

/** units (minus 1 in lighter week, taper, re-entry, at least 1). Source: E11, F83. */
export const MAX_HARD_UNITS_WEEK = {
  beginner: 2,
  intermediate: 3,
  advanced: 4,
} as const satisfies Record<Level, number>;

/** share. Source: E41, F45. */
export const HARD_SHARE_TARGET = 0.1;

/** share. Source: E41, F45. */
export const HARD_SHARE_HINT = 0.15;

/** share (2 weeks). Source: E41, F45. */
export const HARD_SHARE_STRONG_HINT = 0.2;

/** share. Source: F45, Ist. */
export const EASY_SHARE_MIN = 0.8;

/** share of the run (fallback only). Source: U-a-30. */
export const RUN_WORK_SHARE = {
  tempo: 0.5,
  threshold_intervals: 0.45,
  intervals: 0.35,
  repetitions: 0.25,
  hills: 0.3,
  fartlek: 0.4,
  progression: 0.33,
  test: 0.8,
} as const;

/** share. Source: E9. */
export const SINGLE_RUN_GROWTH = 0.1;

/** min. Source: E9. */
export const SINGLE_RUN_GROWTH_MIN_ADD = 3;

/** min. Source: E9. */
export const SINGLE_RUN_GROWTH_MAX_ADD = 15;

/** share. Source: F46, Ist. */
export const VOLUME_GROWTH_MAX = 0.1;

/** min. Source: F46. */
export const VOLUME_GROWTH_LOW_BASE_BELOW_MIN = 90;

/** share. Source: F46. */
export const VOLUME_GROWTH_LOW_BASE_SHARE = 0.2;

/** min. Source: F46. */
export const VOLUME_GROWTH_LOW_BASE_MAX_ADD = 15;

/** weeks. Source: F46, Ist. */
export const BUILD_WEEKS = 3;

/** factor (run volume; not the weight DELOAD_FACTOR 0.9). Source: F46, Ist. */
export const RUN_DELOAD_FACTOR = 0.75;

/** days / factor. Source: F46, Ist. */
export const REENTRY = {
  over_7_days_factor: 0.8,
  over_14_days_factor: 0.65,
  restart_over_days: 28,
  run_walk_over_days: 56,
} as const;

/** share. Source: F48, Ist. */
export const LONG_SHARE_MAX_BY_RUNS = { 2: 0.5, 3: 0.4, 4: 0.35 } as const;

/** share (5 or more runs). Source: F48, Ist. */
export const LONG_SHARE_MAX_FROM_5_RUNS = 0.3;

/** runs. Source: F48. */
export const LONG_RUN_MIN_RUNS = 3;

/** runs. Source: F48. */
export const LONG_RUN_MIN_RUNS_HALF_MARATHON = 2;

/** min. Source: F47. */
export const HM_PEAK_LONG_MAX_MIN = 90;

/** share. Source: F47. */
export const HM_PEAK_LONG_SHARE_OF_RACE = 0.8;

/** days / factor. Source: E10, F47. */
export const TAPER = {
  "5k": { days: 7, factor: 0.6 },
  "10k": { days: 10, factor: 0.55 },
  half_marathon: { days: 14, factor: 0.7, factor_last_week: 0.5 },
  low_volume: { below_min_per_week: 90, days: 7, factor: 0.7 },
} as const;

/** share. Source: F47. */
export const TAPER_MIN_RUN_SHARE = 0.8;

/** days. Source: F47. */
export const TAPER_LAST_HARD_DAYS_BEFORE = 3;

/** days. Source: F47. */
export const TAPER_LAST_EASY_DAYS_BEFORE = 2;

/** min (a normal run on its own day in the plan). Source: Kevin 22.12.2026 (short runs about 40 to 60 minutes). */
export const EASY_RUN_USUAL_MAX_MIN = 60;

/** days (the last long run lies at least this far before a race, a shorter taper sets it). Source: R-F47-06 (10–14 days). */
export const TAPER_LAST_LONG_DAYS_BEFORE = 10;

/** share (repetitions of the one hard run that stays in the taper). Source: R-F47-04. */
export const TAPER_HARD_REPS_SHARE = 0.5;

/** min (longest easy run two days before a race). Source: 26.12.2026, R-F47-04. */
export const RACE_LAST_DAYS_RUN_MAX_MIN = 30;

/** factor. Source: F40. */
export const TAPER_STRENGTH_SETS = 0.6;

/** factor. Source: F40. */
export const TAPER_LEG_SETS = 0.5;

/** days. Source: F40. */
export const LAST_HEAVY_LEGS_BEFORE_RACE_DAYS = 5;

/** days. Source: F103. */
export const POST_RACE_NO_HARD_DAYS = {
  "5k": 3,
  "10k": 5,
  half_marathon: 7,
} as const;

/** min. Source: F103. */
export const POST_RACE_FIRST_RUN_MAX_MIN = 30;

/** factor. Source: F103. */
export const POST_RACE_VOLUME_FACTOR = 0.8;

/** days after a race until the usual volume is back: twice the days without hard runs; between the two 10 % more than POST_RACE_VOLUME_FACTOR and one hard run. Source: R-F103-04, 26.12.2026. */
export const POST_RACE_EASED_DAYS = {
  "5k": 6,
  "10k": 10,
  half_marathon: 14,
} as const;

/** weeks. Source: F47. */
export const RACE_BLOCK_MIN_WEEKS = {
  "5k": 8,
  "10k": 10,
  half_marathon: 12,
} as const;

/** weeks (half marathon with longest < 45 min). Source: F47. */
export const RACE_BLOCK_MIN_WEEKS_HM_SMALL_BASE = 14;

/** weeks. Source: Ist. */
export const SHORT_BLOCK_WEEKS = 6;

/** weeks. Source: Ist. */
export const PEAK_WEEKS = 2;

/** weeks. Source: Ist. */
export const BUILD_PHASE_WEEKS = {
  "5k": 4,
  "10k": 4,
  half_marathon: 5,
} as const;

/** % HFmax. Source: E22. */
export const EASY_HR_MAX_PCT_DEFAULT = 78;

/** % HFmax. Source: F49. */
export const TEMPO_HR_PCT_DEFAULT = [85, 92] as const;

/** RPE (fartlek/progression guide 5). Source: F91. */
export const RUN_TYPE_RPE = {
  long: [2, 4],
  base: [2, 4],
  recovery: [1, 2],
  fartlek: [4, 6],
  progression: [4, 6],
} as const;

/** RPE. Source: F91. */
export const RUN_TYPE_RPE_FARTLEK_PROGRESSION_GUIDE = 5;

/** count x s. Source: F43, F90. */
export const STRIDES = { count: [4, 8], seconds: [15, 20] } as const;

/** s / reps. Source: F96. */
export const RUN_WALK_START = { run_s: 60, walk_s: 90, reps: 8 } as const;

/** sessions / week. Source: R-F96-02 (OR-37). */
export const RUN_WALK_SESSIONS_PER_WEEK = 3;

/** sets per exercise in ramp weeks 1–2. Source: R-F24-01, OR-47 (VA-4). */
export const RAMP_SETS_PER_EXERCISE = 2;

/** min, easy run on the day before a race (K1, OR-51). Source: R-F103-02, OR-47 (VA-4). */
export const RACE_EVE_RUN_MIN = [15, 20] as const;

/** sets: lowest sets of a non-main slot when the week fit lowers it, and of a restored slot (OR-53 Nr. 6, W2-09b). Source: R-F26-02, R-F23-03. */
export const SLOT_SETS_FLOOR = 2;

/** sets: a new place for running takes this many (R-F26-03: runner slots of two sets). Source: owner 23.12.2026, R-F26-03. */
export const RUNNER_PLACE_SETS = 2;

/** min: from this session time a muscle group may fall one set below its minimum for the side of the hip (without priority on running) or for wished jumps. Source: owner 23.12.2026. */
export const RUNNER_GIVE_SET_FROM_MIN = 45;

/** min: a session with at least this much time left takes a new place for running before another place gives way; two short sets need about that. Source: owner 23.12.2026. */
export const RUNNER_ROOM_FROM_MIN = 3;

/** reps of a planned jump exercise by contact class; two sets stay far below LIGHT_PLYO_CONTACTS_MAX. Source: owner 23.12.2026, F90. */
export const JUMP_REPS = { low: [10, 15], high: [4, 8] } as const;

/** steps: upper bound of the focus loop in the week fit (OR-53 Nr. 6, W2-09b); a loop guard, no training value. Source: W2-09a. */
export const FOCUS_FIT_MAX_STEPS = 200;

/** days of a week inside the taper window that make it a taper week (B-05, W2-09b). Source: E6 2.13 Taper, TAPER. */
export const TAPER_WEEK_MIN_DAYS = 4;

/** min: below this, combine has no combined run (K3, OR-51). Source: GUTACHTEN-W2 K3, A-04 (W2-09a). */
export const COMBINE_SESSION_MIN_MIN = 40;

/** s (+). Source: F96. */
export const RUN_WALK_STEP_RUN_S = 30;

/** s (-). Source: F96. */
export const RUN_WALK_STEP_WALK_S = 15;

/** s. Source: U-b-19. */
export const RUN_WALK_BLOCK_MAX_S = 1440;

/** reps. Source: U-b-19. */
export const RUN_WALK_BLOCK_MIN_REPS = 4;

/** s. Source: F96, Ist. */
export const RUN_WALK_BUFFER_S = 300;

/** share. Source: F96. */
export const RUN_WALK_ADVANCE_FULFILMENT = 0.9;

/** RPE. Source: F96. */
export const RUN_WALK_ADVANCE_RPE_MAX = 5;

/** min. Source: F96. */
export const FIRST_CONTINUOUS_RUN_MIN = [15, 20] as const;

/** min. Source: F96. */
export const FIRST_CONTINUOUS_RUN_STEP_MAX = 3;

/** min. Source: F96. */
export const FIRST_CONTINUOUS_RUN_TARGET = 30;

/** contacts per run (F90). Source: F90. */
export const PLYO_CONTACTS = {
  beginner: { max: 40 },
  intermediate: { min: 40, max: 80 },
  advanced: { min: 60, max: 100 },
} as const;

/** weeks. Source: U-b-40. */
export const PLYO_BLOCK_WEEKS = 12;

/** weeks. Source: U-b-40. */
export const PLYO_PAUSE_WEEKS = 4;

/* ----------------------------------------------------------------- 4.7 Mobility */

/** s/area/week. Source: F61. */
export const MOBILITY_AREA_SECONDS_WEEK_USEFUL = 600;

/** s/area/week. Source: F61. */
export const MOBILITY_AREA_SECONDS_WEEK_HINT = 300;

/** s. Source: F61. */
export const MOBILITY_AREA_SECONDS_ROUTINE = [60, 240] as const;

/** areas. Source: F60. */
export const MOBILITY_AREAS_MAX = { below_15_min: 3, from_15_min: 4 } as const;

/** min. Source: Ist. */
export const MOBILITY_LENGTHS = {
  morning: [5, 10, 15],
  session: [15, 20, 30],
} as const;

/** s/area. Source: F58, F59. */
export const PRE_TRAINING_STATIC_HINT_S = 60;

/** s/side. Source: F92. */
export const MORNING_HOLD_MAX_S = 45;

/** share (build rule only). Source: E29. */
export const MORNING_MOVING_SHARE_MIN = 0.5;

/** exercises per routine/warm-up (calf/ankle and hip flexor each 1). Source: D-103. */
export const RUNNER_MOBILITY_MIN_ART7 = 1;

/** exercises per routine, otherwise per run warm-up. Source: O3, U-b-20. */
export const RUNNER_FOOT_MIN = 1;

/** slots/week (types 1-4, 6; the small shin place comes on top). Source: D-074, O3. */
export const RUNNER_STRENGTH_SLOTS = {
  running: { min: 4, max: 6 },
  balanced: { min: 3, max: 4 },
  strength: { min: 1, max: 2 },
} as const satisfies Record<Priority, SlotCountRange>;

/** AU. Source: O5. */
export const MOBILITY_TRAINING_LOAD = 0;

/* ----------------------------------------------------------------- 4.8 Week load, watch, rests, steps */

/** RPE (mobility 0 AU). Source: F82, U-b-2, O5. */
export const SESSION_RPE_PLANNED = {
  easy_run: 3,
  recovery_run: 3,
  run_walk: 3,
  long_run: 4,
  moderate_run: 5,
  hard_run: 7,
  strength_none_light: 6,
  strength_heavy: 7,
  cardio_finisher: 4,
  mobility: 0,
} as const;

/** factor. Source: E45. */
export const STRENGTH_LOAD_REST_WEIGHT = 0.5;

/** x session_minutes. Source: F82. */
export const STRENGTH_LOAD_NO_DETAIL_SHARE = 0.5;

/** x reference. Source: F82. */
export const WEEK_LOAD_HINT_ABOVE = 1.2;

/** x reference. Source: F82. */
export const WEEK_LOAD_LOW_BELOW = 0.6;

/** weeks. Source: F82. */
export const WEEK_LOAD_LOW_WEEKS = 2;

/** RPE = clamp(base - median(rir), min, max). Source: F82. */
export const COMPLETED_RPE_FROM_RIR = { base: 10, min: 4, max: 9 } as const;

/** days before today (days 8 to 35). Source: U-b-9. */
export const WATCH_BAND_WINDOW_DAYS = {
  from_days_before: 8,
  to_days_before: 35,
} as const;

/** sd. Source: F66. */
export const WATCH_BAND_SD = 1;

/** nights. Source: F66. */
export const WATCH_BASELINE_MIN_NIGHTS = 14;

/** nights of the last 7. Source: F66. */
export const WATCH_BASELINE_RECENT_NIGHTS = 4;

/** days (was 28). Source: U-b-9. */
export const BACKFILL_DAYS = 35;

/** h. Source: F66. */
export const SLEEP_SHORT_LAST_NIGHT_H = 5;

/** h. Source: F66. */
export const SLEEP_SHORT_MEAN3_H = 6;

/** offers. Source: E18, F68. */
export const READINESS_OFFERS_PER_WEEK_MAX = 2;

/** offers. Source: E18, F68. */
export const READINESS_OFFERS_PER_DAY_MAX = 1;

/** factor. Source: F67. */
export const READINESS_LIGHTER_SETS_FACTOR = 0.67;

/** RIR. Source: F67. */
export const READINESS_LIGHTER_RIR_ADD = 1;

/** factor. Source: U-b-11. */
export const READINESS_LONG_RUN_FACTOR = 0.75;

/** share. Source: F69. */
export const OVERLOAD_L2_EFFICIENCY_DROP = 0.03;

/** runs. Source: F69. */
export const OVERLOAD_L2_MIN_RUNS = 3;

/** days. Source: F69. */
export const OVERLOAD_L3_DAYS = { days: 10, of_days: 14 } as const;

/** sessions. Source: F69. */
export const OVERLOAD_L4_MISSED = { missed: 2, in_days: 14 } as const;

/** share. Source: Ist. */
export const LIGHTER_STRAINED_SHARE = 0.5;

/** sessions. Source: Ist. */
export const LIGHTER_MIN_STRAINED = 2;

/** sessions. Source: Ist. */
export const LIGHTER_MIN_JUDGED = 3;

/** days. Source: F41, Ist. */
export const LIGHTER_PAUSE_DAYS = 28;

/** weeks. Source: F41. */
export const LIGHTER_ASK_ADVANCED_WEEKS = 10;

/** factor. Source: F41. */
export const LIGHTER_SETS_FACTOR = 0.5;

/** RIR. Source: F41. */
export const LIGHTER_RIR_ADD = 2;

/** factor. Source: F21, F41. */
export const RUN_DELOAD_LEG_SETS_FACTOR = 0.7;

/** s. Source: F110. */
export const REST_ACTUAL_MIN_S = 10;

/** s. Source: F110. */
export const REST_ACTUAL_MAX_S = 900;

/** share. Source: E33, F110. */
export const SHORT_RESTS_RATIO = 0.6;

/** sessions. Source: E33, F110. */
export const SHORT_RESTS_SESSIONS = 3;

/** rests. Source: E33, F110. */
export const SHORT_RESTS_MIN_MEASURED = 2;

/** share. Source: F110. */
export const LONG_RESTS_RATIO = 1.5;

/** days. Source: F110. */
export const REST_HINT_COOLDOWN_DAYS = 28;

/** steps. Source: E26. */
export const STEP_TARGET = { under_60: 10000, from_60: 8000 } as const;

/** steps. Source: F95. */
export const STEP_INCREASE = 1000;

/** days. Source: F95. */
export const STEP_INCREASE_INTERVAL_DAYS = 14;

/** days. Source: F95. */
export const STEP_HIT_DAYS = { days: 5, of_days: 7 } as const;

/* ----------------------------------------------------------------- 4.9 Cardio, special cases, cycles, overrides */

/** min/week. Source: E12. */
export const CARDIO_TARGET_FAT_LOSS = {
  target: 150,
  min: 150,
  max: 250,
} as const;

/** min/week. Source: F94. */
export const CARDIO_TARGET_FAT_LOSS_SECONDARY = {
  target: 90,
  min: 60,
  max: 150,
} as const;

/** min/week. Source: F94. */
export const CARDIO_START_LOW_ACTIVITY = {
  with_low_activity: 90,
  otherwise: 60,
} as const;

/** share. Source: F94. */
export const CARDIO_WEEKLY_INCREASE_MAX = { min: 0.15, max: 0.2 } as const;

/** factor. Source: E12. */
export const CARDIO_HARD_MINUTES_WEIGHT = 2;

/** units/week (not beginners in the first 4 weeks). Source: E12. */
export const CARDIO_HARD_UNITS_MAX = 1;

/** min. Source: F94. */
export const CARDIO_SESSION_MIN = { min: 30, max: 45 } as const;

/** sessions. Source: E-AEB 13. */
export const FAT_LOSS_MIN_STRENGTH_SESSIONS = 2;

/** weeks. Source: F109. */
export const INACTIVE_NO_HARD_WEEKS = 4;

/** days (<= 7; 8-14; 15-28; 29-90; > 90; > 180). Source: F71. */
export const STRENGTH_GAP_STAGES = {
  stage_1_max: 7,
  stage_2_max: 14,
  stage_3_max: 28,
  stage_4_max: 90,
  stage_5_over: 90,
  stage_6_over: 180,
} as const;

/** stage. Source: U-b-37. */
export const LAST_TRAINING_TO_STAGE = {
  current: 0,
  lt3m: 3,
  "3to12m": 4,
  gt12m: 5,
  never: "beginner",
} as const;

/** years. Source: E27, E44. */
export const OLDER_AGE_YEARS = 65;

/** years. Source: E27. */
export const MIN_AGE_YEARS = 18;

/** weeks. Source: E20. */
export const PLAN_REVIEW_WEEKS = { default: 6, beginner: 4 } as const;

/** weeks. Source: E20. */
export const EXERCISE_REFRESH_WEEKS = { default: 8, beginner: 12 } as const;

/** weeks. Source: E20. */
export const PLAN_REBUILD_WEEKS = 12;

/** share. Source: F33. */
export const MAX_EXERCISE_SWAP_SHARE = 0.33;

/** weeks. Source: F42. */
export const DECLINED_OFFER_PAUSE_WEEKS = 4;

/** weeks. Source: F97. */
export const PLATEAU_WINDOW_WEEKS = 6;

/** share. Source: F97. */
export const PLATEAU_MIN_ADHERENCE = 0.75;

/** exercises. Source: F97. */
export const PLATEAUS_FOR_REBUILD = 3;

/** -. Source: F31. */
export const PREFERRED_MAIN_PER_SESSION = 1;

/** -. Source: F31. */
export const PREFERRED_FORCED_PER_WEEK = 4;

/** overrides. Source: E4. */
export const OVERRIDES_MAX_PER_VERSION = 5;

/** characters. Source: F76. */
export const OVERRIDE_USER_WORDS_LEN = { min: 5, max: 200 } as const;

/** -. Source: F99. */
export const DECISIONS_PRIORITY1_MAX = 5;

/** characters. Source: F99. */
export const DECISION_TEXT_MAX = 140;

/** days. Source: F100. */
export const PROTECT_AREA_TEMP_DAYS = 14;

/** RIR. Source: F72. */
export const PROTECT_AREA_MEDIUM_RIR_MIN = 3;

/** reps. Source: F72. */
export const PROTECT_AREA_MEDIUM_REPS_MIN = 8;

/** RIR. Source: F72. */
export const PROTECT_AREA_OVERRIDE_RIR_MIN = 3;

/** reps. Source: F72. */
export const PROTECT_AREA_OVERRIDE_REPS_MIN = 10;

/** -. Source: E28, G-17, E3-9. */
export const BODY_AREAS = [
  "shoulder",
  "elbow",
  "wrist",
  "neck",
  "lower_back",
  "hip",
  "knee",
  "ankle",
] as const satisfies readonly BodyArea[];

/** -. Source: E3-1. */
export const PATTERNS = [
  "squat",
  "hinge",
  "hip_extension",
  "push_horizontal",
  "push_vertical",
  "pull_horizontal",
  "pull_vertical",
  "knee_flexion",
  "knee_extension",
  "calves",
  "core",
  "carry",
  "plyo",
  "power",
  "isolation_upper",
  "isolation_lower",
] as const satisfies readonly Pattern[];

/** - (own exercise without table entry: high, only after AB-01). Source: E3-2. */
export const LEG_DAMAGE = [
  "none",
  "low",
  "medium",
  "high",
] as const satisfies readonly LegDamage[];

/** -. Source: E3-8. */
export const DELT_HEADS = [
  "front",
  "side",
  "rear",
] as const satisfies readonly DeltHead[];

/** -. Source: E3-8. */
export const PUSH_ANGLES = [
  "flat",
  "incline",
  "decline",
  "vertical",
] as const satisfies readonly PushAngle[];

/** -. Source: AB-60. */
export const CARDIO_MODALITIES = [
  "bike",
  "cross_trainer",
  "rowing",
  "walking",
  "other",
] as const;

/* ------------------------------------------------------------ check codes */

/** Thrown error codes of overrides (E6 3.1); not check codes. */
export const OVERRIDE_ERROR_CODES = [
  "OVERRIDE_NOT_ALLOWED",
  "OVERRIDE_REASON_MISSING",
  "OVERRIDE_LIMIT_EXCEEDED",
] as const;

export {
  PLAN_RULE_CODES,
  PLAN_RULE_CODES_HARD,
  PLAN_RULE_CODES_HINT,
  PLAN_RULE_CODES_OVERRIDABLE,
} from "./types.js";

/** Names that were dropped as duplicates (E6 3, "Entfallen"); must never come back. */
export const REMOVED_RULE_CODES = [
  "main_secondary_slots_unfilled",
  "week_pattern_missing",
  "pattern_no_substitute",
  "avoided_exercise_planned",
  "protect_area_high",
  "hard_run_beginner_first_28d",
  "hard_spacing_days",
  "heavy_and_hard_run_same_day",
  "heavy_legs_before_long_run",
  "heavy_and_long_run_same_day",
  "heavy_legs_after_long_run_90",
  "long_run_before_heavy_legs_90",
  "long_run_vs_heavy",
  "heavy_legs_after_long_run",
  "heavy_days_adjacent",
  "heavy_after_heavy",
  "plyo_light_before_hard_run",
  "beginner_days_over_4",
  "volume_above_20",
  "weekly_sets_out_of_range",
  "group_frequency_low",
  "strength_focus",
  "hypertrophy_run_volume_high",
  "mobility_hold_before_hard",
  "running_placement_rules",
  "hard_cardio_forbidden",
  "own_plan_sets_low",
  "hard_run_after_leg_day",
  "hard_after_heavy_legs",
  "too_many_sessions",
  "weekly_sets_low",
  "weekly_sets_high",
  "consecutive_hard_days_exceeded",
] as const;

/* ---------------------------------------------------------- evidence table */

/** Unit, source and evidence grade of every constant above (name to meta). */
export const CONSTANT_META = {
  REST_DAYS_MIN: {
    unit: "days/week",
    source: "F10, E5",
    evidence: "fachkonsens",
  },
  REST_DAYS_MIN_BEGINNER: {
    unit: "days/week",
    source: "F10, E14",
    evidence: "fachkonsens",
  },
  BEGINNER_PHASE_WEEKS: {
    unit: "weeks",
    source: "F14",
    evidence: "faustregel",
  },
  BEGINNER_MAX_DAYS_TOTAL: {
    unit: "days (default, soft)",
    source: "F14, G-7",
    evidence: "faustregel",
  },
  BEGINNER_DAYS_OVERRIDABLE_ABOVE: {
    unit: "days",
    source: "E14",
    evidence: "produkt",
  },
  BEGINNER_MAX_STRENGTH_DAYS_DEFAULT: {
    unit: "days",
    source: "E14",
    evidence: "produkt",
  },
  BEGINNER_MAX_STRENGTH_DAYS_WISH: {
    unit: "days",
    source: "E14",
    evidence: "produkt",
  },
  BEGINNER_MAX_RUNS: {
    unit: "runs/week",
    source: "F14",
    evidence: "faustregel",
  },
  BEGINNER_MAX_RUNS_NO_RECENT: {
    unit: "runs/week",
    source: "F14-05",
    evidence: "faustregel",
  },
  BEGINNER_END_MIN_WEEK: {
    unit: "week",
    source: "F14-06",
    evidence: "faustregel",
  },
  BEGINNER_END_MIN_SESSIONS: {
    unit: "sessions",
    source: "F14-06",
    evidence: "faustregel",
  },
  EXTRA_MAX_DAYS: { unit: "days", source: "F104-01", evidence: "faustregel" },
  MAX_DAYS_IN_ROW_HINT: { unit: "days", source: "U-a-17", evidence: "produkt" },
  MAX_DAYS_IN_ROW_HINT_BEGINNER: {
    unit: "days",
    source: "U-a-17",
    evidence: "produkt",
  },
  PENALTY_HARD_BEFORE_HEAVY: {
    unit: "points",
    source: "F11, E40",
    evidence: "faustregel",
  },
  PENALTY_HARD_BEFORE_HEAVY_RUNNING: {
    unit: "points (priority running)",
    source: "F11, E40",
    evidence: "faustregel",
  },
  PENALTY_HEAVY_AFTER_LONG: {
    unit: "points",
    source: "F11",
    evidence: "faustregel",
  },
  PENALTY_HEAVY_AFTER_HEAVY: {
    unit: "points",
    source: "F11",
    evidence: "faustregel",
  },
  PENALTY_SAME_SESSION_BACK_TO_BACK: {
    unit: "points",
    source: "F11",
    evidence: "faustregel",
  },
  PENALTY_HARD_X2_BEGINNER: {
    unit: "points",
    source: "U-a-37",
    evidence: "produkt",
  },
  PENALTY_PLYO_BEFORE_HARD: {
    unit: "points",
    source: "F11",
    evidence: "faustregel",
  },
  PENALTY_LONG_RUN_WEEKDAY_MISSED: {
    unit: "points",
    source: "F11",
    evidence: "faustregel",
  },
  PENALTY_RUN_WEEKDAY_MISSED: {
    unit: "points",
    source: "Kevin",
    evidence: "produkt",
  },
  PENALTY_RUNS_BACK_TO_BACK: {
    unit: "points",
    source: "Kevin",
    evidence: "produkt",
  },
  PENALTY_RUN_NEXT_TO_HEAVY: {
    unit: "points",
    source: "Kevin",
    evidence: "produkt",
  },
  BONUS_HEAVY_DAY_RUNNING_PRIORITY: {
    unit: "points",
    source: "Kevin",
    evidence: "produkt",
  },
  FIRST_WEEK_COUNTS_SHARE: {
    unit: "share",
    source: "F102, G-19",
    evidence: "faustregel",
  },
  LEG_MUSCLES: { unit: "-", source: "D-041", evidence: "fachkonsens" },
  LIGHT_LEG_SETS_MAX: {
    unit: "sets/day",
    source: "F27",
    evidence: "faustregel",
  },
  HEAVY_LEG_MIN_WORKING_SETS: {
    unit: "sets/day",
    source: "F27, Ist",
    evidence: "faustregel",
  },
  LIGHT_LEG_RIR_MIN: { unit: "RIR", source: "F27", evidence: "faustregel" },
  HIGH_DAMAGE_HEAVY_RIR_MAX: {
    unit: "RIR",
    source: "F27",
    evidence: "faustregel",
  },
  LIGHT_PLYO_CONTACTS_MAX: {
    unit: "contacts/day",
    source: "F27, F90",
    evidence: "faustregel",
  },
  HARD_AFTER_HEAVY_MIN_DAYS: {
    unit: "calendar days",
    source: "F50",
    evidence: "faustregel",
  },
  HARD_AFTER_HEAVY_BEGINNER_PREF_DAYS: {
    unit: "calendar days",
    source: "F50",
    evidence: "faustregel",
  },
  HARD_SPACING_DAYS: {
    unit: "calendar days",
    source: "F44, Ist",
    evidence: "faustregel",
  },
  HEAVY_AFTER_LONG_BLOCK_MIN: {
    unit: "min",
    source: "F50",
    evidence: "faustregel",
  },
  EASY_AFTER_HEAVY_MAX_MIN: {
    unit: "min",
    source: "F51",
    evidence: "faustregel",
  },
  EASY_AFTER_HEAVY_MAX_MIN_BEGINNER: {
    unit: "min (beginner or leg_block_week <= 2)",
    source: "F51",
    evidence: "faustregel",
  },
  LEG_DEMANDING_EASY_RUN_MIN: {
    unit: "min",
    source: "D-047",
    evidence: "produkt",
  },
  STRENGTH_PRIORITY_EASY_BEFORE_HEAVY_MAX_MIN: {
    unit: "min",
    source: "F54-05",
    evidence: "faustregel",
  },
  LEG_BLOCK_EARLY_WEEKS: {
    unit: "weeks",
    source: "F21, F50",
    evidence: "faustregel",
  },
  WEEKLY_SET_RANGES: {
    unit: "sets/week",
    source: "F19",
    evidence: "faustregel",
  },
  MAIN_GROUPS: { unit: "-", source: "terms, F106", evidence: "produkt" },
  MAIN_GROUPS_LEG_SPLIT: {
    unit: "-",
    source: "terms, F106",
    evidence: "produkt",
  },
  SECONDARY_SET_WEIGHT: { unit: "set", source: "F22, Ist", evidence: "belegt" },
  SHOULDER_HELP_SET_WEIGHT: {
    unit: "set",
    source: "Kevin 25.12.2026",
    evidence: "faustregel",
  },
  WORKING_SET_RIR_MAX: { unit: "RIR", source: "terms", evidence: "produkt" },
  PLANNER_TARGET_RIR_MAX: {
    unit: "RIR (planner limit; storage limit TARGET_RIR_MAX = 5 stays in arnold-schema-v1)",
    source: "K (chain of lighter weeks)",
    evidence: "produkt",
  },
  LONG_SESSION_FROM_MIN: {
    unit: "min",
    source: "Kevin 09.12.2026, F19",
    evidence: "produkt",
  },
  LONG_COMPOUND_FROM_MIN: {
    unit: "min",
    source: "Kevin 23.12.2026, F19",
    evidence: "produkt",
  },
  LONG_SESSION_FULL_MIN: {
    unit: "min",
    source: "Kevin 09.12.2026, F19",
    evidence: "produkt",
  },
  FILL_FROM_RATIO: {
    unit: "share of the session time",
    source: "Kevin 22.12.2026",
    evidence: "produkt",
  },
  FULL_WEEK_MAX_DAYS: {
    unit: "strength days/week",
    source: "Owner 22.12.2026",
    evidence: "produkt",
  },
  SESSION_SHORT_BELOW_RATIO: {
    unit: "share of the session time",
    source: "Owner 22.12.2026",
    evidence: "produkt",
  },
  FILL_MAX_ROUNDS: { unit: "steps", source: "loop guard", evidence: "produkt" },
  SESSION_CAP_FRACTIONAL: {
    unit: "sets/group/session",
    source: "F23",
    evidence: "faustregel",
  },
  SESSION_GROUP_OVERLOAD_HINT: {
    unit: "sets/group/session",
    source: "F23",
    evidence: "faustregel",
  },
  SESSION_WORKING_SETS_MAX: {
    unit: "sets/session",
    source: "F23",
    evidence: "faustregel",
  },
  LEG_DAY_CAP_HEAVY: {
    unit: "leg sets/day",
    source: "F21, F23",
    evidence: "faustregel",
  },
  LEG_DAY_CAP_HEAVY_RUNNING: {
    unit: "leg sets/day (priority running)",
    source: "F21, F23",
    evidence: "faustregel",
  },
  LEG_DAY_CAP_HEAVY_BEGINNER: {
    unit: "leg sets/day (beginner)",
    source: "F21, F23",
    evidence: "faustregel",
  },
  LEG_DAY_CAP_LIGHT: {
    unit: "leg sets/day",
    source: "F21",
    evidence: "faustregel",
  },
  LEG_SETS_MIN: {
    unit: "sets/week (at most day_caps_sum)",
    source: "F21, G-24",
    evidence: "faustregel",
  },
  LEG_SETS_MIN_MODIFIED_WEEK: {
    unit: "sets/week",
    source: "U-a-7",
    evidence: "produkt",
  },
  LEG_FACTOR_BY_RUNS: {
    unit: "factor by runs/week",
    source: "F21",
    evidence: "faustregel",
  },
  LEG_FACTOR_BY_RUNS_FROM_5: {
    unit: "factor (5 or more runs/week)",
    source: "F21",
    evidence: "faustregel",
  },
  LEG_FACTOR_RUN_MIN_THRESHOLD: {
    unit: "min/week",
    source: "F21",
    evidence: "faustregel",
  },
  LEG_FACTOR_RUN_MIN_PENALTY: {
    unit: "factor",
    source: "F21",
    evidence: "faustregel",
  },
  LEG_FACTOR_RUN_MIN_FLOOR: {
    unit: "factor",
    source: "F21",
    evidence: "faustregel",
  },
  RUN_MINUTES_ASSUMED_PER_RUN: {
    unit: "min",
    source: "F21",
    evidence: "faustregel",
  },
  LEG_CHAIN_SHARE: {
    unit: "share per chain",
    source: "F106, G-1",
    evidence: "faustregel",
  },
  CALF_SETS_PER_WEEK: { unit: "sets", source: "F55", evidence: "faustregel" },
  CORE_SETS_PER_WEEK: { unit: "sets", source: "F89", evidence: "faustregel" },
  CORE_SETS_PER_WEEK_BEGINNER: {
    unit: "sets",
    source: "F89",
    evidence: "faustregel",
  },
  SETS_BELOW_MINIMUM_HINT: {
    unit: "sets/week",
    source: "F64, E-AEB 12",
    evidence: "faustregel",
  },
  WEEKLY_SETS_HARD_CAP_NO_WISH: {
    unit: "sets/week",
    source: "F19, F80",
    evidence: "faustregel",
  },
  WEEKLY_SETS_CAP_FOCUS: {
    unit: "sets/week",
    source: "Kevin",
    evidence: "produkt",
  },
  BALANCE_MIN_SETS: {
    unit: "sets/week",
    source: "Kevin 25.12.2026, Fachprüfung",
    evidence: "produkt",
  },
  HAMSTRING_MIN_SETS: {
    unit: "sets/week",
    source: "Kevin 27.12.2026",
    evidence: "faustregel",
  },
  FOCUS_SMALL_MIN_SETS: {
    unit: "sets/week",
    source: "Faustregel, 27.12.2026",
    evidence: "faustregel",
  },
  EXERCISES_PER_SESSION_MAX: {
    unit: "exercises",
    source: "Faustregel, 27.12.2026",
    evidence: "faustregel",
  },
  DELT_FREE_TIME_SETS: {
    unit: "sets/week",
    source: "Faustregel, 27.12.2026",
    evidence: "faustregel",
  },
  BALANCE_FLOOR_SHARE: {
    unit: "ratio",
    source: "Fachprüfung 25.12.2026",
    evidence: "faustregel",
  },
  CALVES_FROM_AGE: {
    unit: "years",
    source: "Fachprüfung 25.12.2026",
    evidence: "faustregel",
  },
  BALANCE_MAX_BUILDS: {
    unit: "steps",
    source: "loop guard",
    evidence: "produkt",
  },
  ARM_MUSCLE_DIRECT_SETS_MAX: {
    unit: "sets/week",
    source: "Fachprüfung 25.12.2026",
    evidence: "faustregel",
  },
  SMALL_SETS_BEGINNER_MAX: {
    unit: "sets/exercise",
    source: "Fachprüfung 25.12.2026",
    evidence: "faustregel",
  },
  ARM_SETS_BEGINNER_MAX: {
    unit: "sets/week",
    source: "Fachprüfung 25.12.2026",
    evidence: "faustregel",
  },
  TOLERANCE_SHARE: { unit: "share", source: "F80", evidence: "faustregel" },
  TOLERANCE_MIN: { unit: "sets", source: "F80", evidence: "faustregel" },
  FOCUS_BONUS_SHARE: { unit: "share", source: "F20", evidence: "faustregel" },
  FOCUS_BONUS_MIN: { unit: "sets", source: "F20", evidence: "faustregel" },
  FOCUS_MARGIN_SETS: {
    unit: "sets (at most granted bonus)",
    source: "F20, Ist, U-a-10",
    evidence: "faustregel",
  },
  FOCUS_GROUPS_AUTO_MAX: {
    unit: "groups",
    source: "F20",
    evidence: "faustregel",
  },
  SECONDARY_GOAL_MUSCLE_BONUS: {
    unit: "sets/group",
    source: "F3",
    evidence: "faustregel",
  },
  RAMP_WEEKS: { unit: "weeks", source: "F24", evidence: "faustregel" },
  BEGINNER_SETS_INCREASE: {
    unit: "sets",
    source: "F24",
    evidence: "faustregel",
  },
  BEGINNER_PROMOTE_WEEKS: {
    unit: "weeks",
    source: "F24",
    evidence: "faustregel",
  },
  BEGINNER_PROMOTE_MIN_SESSIONS_PER_WEEK: {
    unit: "sessions/week",
    source: "F24",
    evidence: "faustregel",
  },
  HEAVY_DAYS_MAX_WITH_RUNS: {
    unit: "days/week",
    source: "F16, F83",
    evidence: "faustregel",
  },
  HEAVY_DAYS_MAX_WITH_RUNS_RUNNING: {
    unit: "days/week (priority running)",
    source: "F16, F83",
    evidence: "faustregel",
  },
  REP_RANGES: {
    unit: "reps (main of endurance_running: legs; main_upper: upper body)",
    source: "F34",
    evidence: "fachkonsens",
  },
  REP_RANGE_BEGINNER: {
    unit: "reps",
    source: "F34, R-F34-02",
    evidence: "fachkonsens",
  },
  REP_WIDTH_WEIGHTED: {
    unit: "reps",
    source: "F39, U-a-22",
    evidence: "faustregel",
  },
  UNLOADED_REPS: {
    unit: "reps",
    source: "Fachprüfung 25.12.2026, F39",
    evidence: "faustregel",
  },
  REP_WIDTH_BODYWEIGHT: {
    unit: "reps",
    source: "F39, U-a-22",
    evidence: "faustregel",
  },
  REP_EXTREME_MIN: { unit: "reps", source: "F34", evidence: "faustregel" },
  REP_EXTREME_MAX: { unit: "reps", source: "F34", evidence: "faustregel" },
  HOLD_SECONDS_CORE: { unit: "s", source: "F89", evidence: "faustregel" },
  HOLD_SECONDS_CARRY: {
    unit: "s (guide 40, overhead 30)",
    source: "D-125",
    evidence: "produkt",
  },
  HOLD_STEP_S: { unit: "s", source: "U-b-41", evidence: "produkt" },
  HOLD_MAX_CORE_S: { unit: "s", source: "U-b-41", evidence: "produkt" },
  HOLD_MAX_CARRY_S: { unit: "s", source: "U-b-41", evidence: "produkt" },
  HOLD_WORKING_SET_SHARE: {
    unit: "share",
    source: "U-b-42",
    evidence: "produkt",
  },
  TARGET_RIR: {
    unit: "RIR (null = no value; a pair is a range)",
    source: "F35",
    evidence: "faustregel",
  },
  RIR_BONUS_NO_HISTORY: {
    unit: "RIR",
    source: "F35, F87",
    evidence: "faustregel",
  },
  RIR_BONUS_NO_HISTORY_WEEKS: {
    unit: "weeks",
    source: "F35, F87",
    evidence: "faustregel",
  },
  REST_SECONDS: {
    unit: "s (main of endurance_running: legs; main_upper: upper body)",
    source: "F36",
    evidence: "faustregel",
  },
  REST_MIN_S: { unit: "s", source: "F36, F64", evidence: "belegt" },
  REST_BONUS_HIGH_DAMAGE_LEG_S: {
    unit: "s",
    source: "F36",
    evidence: "faustregel",
  },
  SUPERSET_INTRA_REST_S: { unit: "s", source: "F36", evidence: "faustregel" },
  SUPERSET_MIN_PER_EXERCISE_S: {
    unit: "s",
    source: "F36",
    evidence: "faustregel",
  },
  SUPERSET_REST_STEP_S: { unit: "s", source: "rounding", evidence: "produkt" },
  SUPERSET_DEFAULT_BELOW_MIN: {
    unit: "min",
    source: "E16",
    evidence: "produkt",
  },
  WARMUP_BASE_MIN: { unit: "min", source: "F38", evidence: "faustregel" },
  WARMUP_SETS_MAIN: { unit: "sets", source: "F38", evidence: "faustregel" },
  WARMUP_BONUS_HIGH_MAIN_MIN: {
    unit: "min",
    source: "F38",
    evidence: "faustregel",
  },
  WARMUP_BONUS_ABOVE_SESSION_MIN: {
    unit: "min",
    source: "F38",
    evidence: "faustregel",
  },
  WARMUP_SHORT_MIN: { unit: "min", source: "F64", evidence: "faustregel" },
  WARMUP_STATIC_HOLD_MAX_S: {
    unit: "s/side",
    source: "F59, F93",
    evidence: "faustregel",
  },
  HEAVY_RAMP: {
    unit: "% of working weight x reps",
    source: "Ist",
    evidence: "produkt",
  },
  MODERATE_RAMP: {
    unit: "% of working weight x reps",
    source: "Ist",
    evidence: "produkt",
  },
  TOP_BACKOFF_DROP: { unit: "share", source: "F37", evidence: "faustregel" },
  WORK_S_PER_REP: { unit: "s", source: "F63", evidence: "faustregel" },
  WORK_S_MIN: { unit: "s", source: "F63", evidence: "faustregel" },
  WORK_S_MAX: { unit: "s", source: "F63", evidence: "faustregel" },
  UNILATERAL_WORK_FACTOR: {
    unit: "factor",
    source: "F63",
    evidence: "faustregel",
  },
  HOLD_WORK_EXTRA_S: { unit: "s", source: "F63", evidence: "faustregel" },
  FALLBACK_SET_MIN_COMPOUND: {
    unit: "min per set (total)",
    source: "F63, U-b-24",
    evidence: "faustregel",
  },
  FALLBACK_SET_MIN_ISOLATION: {
    unit: "min per set (total)",
    source: "F63, U-b-24",
    evidence: "faustregel",
  },
  CHANGEOVER_MIN_BARBELL: {
    unit: "min",
    source: "F63",
    evidence: "faustregel",
  },
  CHANGEOVER_MIN_OTHER: { unit: "min", source: "F63", evidence: "faustregel" },
  COMBINE_TRANSITION_MIN: {
    unit: "min",
    source: "F63",
    evidence: "faustregel",
  },
  TIME_PLANNER_TARGET: { unit: "share", source: "F63", evidence: "faustregel" },
  TIME_PLANNER_MAX_FOR_MINIMUM: {
    unit: "share",
    source: "F63, K-C",
    evidence: "faustregel",
  },
  TIME_HINT_ABOVE: { unit: "share", source: "K-C, E15", evidence: "produkt" },
  TIME_OVERRIDABLE_ABOVE: {
    unit: "share",
    source: "K-C, E15",
    evidence: "produkt",
  },
  SHORT_SESSION_MAX_MIN: {
    unit: "min",
    source: "OR-56 Nr. 3",
    evidence: "produkt",
  },
  SHORT_SESSION_MAX_RATIO: {
    unit: "share",
    source: "OR-56 Nr. 3",
    evidence: "produkt",
  },
  SECONDARY_GOAL_MAX_COST_MIN: {
    unit: "min/session",
    source: "F3",
    evidence: "faustregel",
  },
  SHORTEN_MIN_STRENGTH_MIN: {
    unit: "min",
    source: "F65, G-18",
    evidence: "faustregel",
  },
  CARDIO_FINISHER_DEFAULT_MIN: {
    unit: "min",
    source: "F94, Ist",
    evidence: "faustregel",
  },
  CARDIO_FINISHER_RANGE_MIN: {
    unit: "min",
    source: "F64",
    evidence: "faustregel",
  },
  CARDIO_FINISHER_SHORT_MIN: {
    unit: "min",
    source: "F64",
    evidence: "faustregel",
  },
  LONG_RUN_BUDGET_DEFAULT_MIN: {
    unit: "min (long run budget = max(session_minutes, this value))",
    source: "F101",
    evidence: "faustregel",
  },
  COMBINE_RUN_DEFAULT_MIN: {
    unit: "min",
    source: "F8, F52, G-9",
    evidence: "faustregel",
  },
  COMBINE_RUN_RANGE_MIN: {
    unit: "min",
    source: "F8, F52, G-9",
    evidence: "faustregel",
  },
  COMBINE_RUN_WISH_MAX_MIN: {
    unit: "min",
    source: "F8, F52, G-9",
    evidence: "faustregel",
  },
  COMBINE_RUN_SHARE: {
    unit: "share (of the combined unit)",
    source: "PB-05",
    evidence: "produkt",
  },
  LARGE_BUDGET_MIN: { unit: "min", source: "F52, E39", evidence: "faustregel" },
  LARGE_BUDGET_STRENGTH_SHARE: {
    unit: "share (0.67 to 0.75, only with reason)",
    source: "F52, E39",
    evidence: "faustregel",
  },
  RUNNER_STRENGTH_MIN: { unit: "min", source: "E42", evidence: "produkt" },
  STRENGTH_PRIORITY_RUN_MIN_WEEK: {
    unit: "min/week",
    source: "F54, Ist",
    evidence: "faustregel",
  },
  EASY_RUN_FROM_MIN_EXPERIENCED: {
    unit: "min",
    source: "Kevin 22.12.2026",
    evidence: "produkt",
  },
  LONG_RUN_FROM_MIN_EXPERIENCED: {
    unit: "min",
    source: "Kevin 22.12.2026",
    evidence: "produkt",
  },
  STRENGTH_PRIORITY_RUN_MIN_WEEK_HINT: {
    unit: "min/week",
    source: "F54, Ist",
    evidence: "faustregel",
  },
  MAX_HARD_RUNS_STRENGTH_FOCUS: {
    unit: "runs",
    source: "F44, Ist",
    evidence: "faustregel",
  },
  MAX_HARD_RUNS_BALANCED: {
    unit: "runs",
    source: "F44, Ist",
    evidence: "faustregel",
  },
  MAX_HARD_RUNS_BALANCED_ADVANCED: {
    unit: "runs (advanced and 4 or more runs)",
    source: "F44, Ist",
    evidence: "faustregel",
  },
  MAX_HARD_RUNS_BEGINNER: {
    unit: "runs",
    source: "F44, Ist",
    evidence: "faustregel",
  },
  MAX_HARD_RUNS_BASE_PHASE: {
    unit: "runs",
    source: "F44, Ist",
    evidence: "faustregel",
  },
  HARD_RUNS_ABSOLUTE_MAX: {
    unit: "runs/week",
    source: "F44, U-a-13",
    evidence: "faustregel",
  },
  HARD_RUNS_OVERRIDE_MAX_EXTRA: {
    unit: "runs",
    source: "F76",
    evidence: "faustregel",
  },
  BEGINNER_FIRST_WEEKS_DAYS: {
    unit: "days",
    source: "F44, Ist",
    evidence: "faustregel",
  },
  REENTRY_NO_HARD_ABOVE_DAYS: {
    unit: "days",
    source: "F44",
    evidence: "faustregel",
  },
  MAX_HARD_UNITS_WEEK: {
    unit: "units (minus 1 in lighter week, taper, re-entry, at least 1)",
    source: "E11, F83",
    evidence: "produkt",
  },
  HARD_SHARE_TARGET: {
    unit: "share",
    source: "E41, F45",
    evidence: "fachkonsens",
  },
  HARD_SHARE_HINT: { unit: "share", source: "E41, F45", evidence: "produkt" },
  HARD_SHARE_STRONG_HINT: {
    unit: "share (2 weeks)",
    source: "E41, F45",
    evidence: "produkt",
  },
  EASY_SHARE_MIN: {
    unit: "share",
    source: "F45, Ist",
    evidence: "fachkonsens",
  },
  RUN_WORK_SHARE: {
    unit: "share of the run (fallback only)",
    source: "U-a-30",
    evidence: "produkt",
  },
  SINGLE_RUN_GROWTH: { unit: "share", source: "E9", evidence: "produkt" },
  SINGLE_RUN_GROWTH_MIN_ADD: { unit: "min", source: "E9", evidence: "produkt" },
  SINGLE_RUN_GROWTH_MAX_ADD: { unit: "min", source: "E9", evidence: "produkt" },
  VOLUME_GROWTH_MAX: {
    unit: "share",
    source: "F46, Ist",
    evidence: "faustregel",
  },
  VOLUME_GROWTH_LOW_BASE_BELOW_MIN: {
    unit: "min",
    source: "F46",
    evidence: "faustregel",
  },
  VOLUME_GROWTH_LOW_BASE_SHARE: {
    unit: "share",
    source: "F46",
    evidence: "faustregel",
  },
  VOLUME_GROWTH_LOW_BASE_MAX_ADD: {
    unit: "min",
    source: "F46",
    evidence: "faustregel",
  },
  BUILD_WEEKS: { unit: "weeks", source: "F46, Ist", evidence: "faustregel" },
  RUN_DELOAD_FACTOR: {
    unit: "factor (run volume; not the weight DELOAD_FACTOR 0.9)",
    source: "F46, Ist",
    evidence: "faustregel",
  },
  REENTRY: {
    unit: "days / factor",
    source: "F46, Ist",
    evidence: "faustregel",
  },
  LONG_SHARE_MAX_BY_RUNS: {
    unit: "share",
    source: "F48, Ist",
    evidence: "faustregel",
  },
  LONG_SHARE_MAX_FROM_5_RUNS: {
    unit: "share (5 or more runs)",
    source: "F48, Ist",
    evidence: "faustregel",
  },
  LONG_RUN_MIN_RUNS: { unit: "runs", source: "F48", evidence: "faustregel" },
  LONG_RUN_MIN_RUNS_HALF_MARATHON: {
    unit: "runs",
    source: "F48",
    evidence: "faustregel",
  },
  HM_PEAK_LONG_MAX_MIN: { unit: "min", source: "F47", evidence: "faustregel" },
  HM_PEAK_LONG_SHARE_OF_RACE: {
    unit: "share",
    source: "F47",
    evidence: "faustregel",
  },
  TAPER: { unit: "days / factor", source: "E10, F47", evidence: "produkt" },
  TAPER_MIN_RUN_SHARE: { unit: "share", source: "F47", evidence: "faustregel" },
  TAPER_LAST_HARD_DAYS_BEFORE: {
    unit: "days",
    source: "F47",
    evidence: "faustregel",
  },
  TAPER_LAST_EASY_DAYS_BEFORE: {
    unit: "days",
    source: "F47",
    evidence: "faustregel",
  },
  EASY_RUN_USUAL_MAX_MIN: {
    unit: "min (a normal run on its own day in the plan)",
    source: "Kevin 22.12.2026",
    evidence: "produkt",
  },
  TAPER_LAST_LONG_DAYS_BEFORE: {
    unit: "days (the last long run lies at least this far before a race, a shorter taper sets it)",
    source: "R-F47-06",
    evidence: "faustregel",
  },
  TAPER_HARD_REPS_SHARE: {
    unit: "share (repetitions of the one hard run that stays in the taper)",
    source: "R-F47-04",
    evidence: "faustregel",
  },
  RACE_LAST_DAYS_RUN_MAX_MIN: {
    unit: "min (longest easy run two days before a race)",
    source: "26.12.2026, R-F47-04",
    evidence: "faustregel",
  },
  TAPER_STRENGTH_SETS: {
    unit: "factor",
    source: "F40",
    evidence: "faustregel",
  },
  TAPER_LEG_SETS: { unit: "factor", source: "F40", evidence: "faustregel" },
  LAST_HEAVY_LEGS_BEFORE_RACE_DAYS: {
    unit: "days",
    source: "F40",
    evidence: "faustregel",
  },
  POST_RACE_NO_HARD_DAYS: {
    unit: "days",
    source: "F103",
    evidence: "faustregel",
  },
  POST_RACE_FIRST_RUN_MAX_MIN: {
    unit: "min",
    source: "F103",
    evidence: "faustregel",
  },
  POST_RACE_VOLUME_FACTOR: {
    unit: "factor",
    source: "F103",
    evidence: "faustregel",
  },
  POST_RACE_EASED_DAYS: {
    unit: "days after a race until the usual volume is back",
    source: "R-F103-04, 26.12.2026",
    evidence: "faustregel",
  },
  RACE_BLOCK_MIN_WEEKS: {
    unit: "weeks",
    source: "F47",
    evidence: "faustregel",
  },
  RACE_BLOCK_MIN_WEEKS_HM_SMALL_BASE: {
    unit: "weeks (half marathon with longest < 45 min)",
    source: "F47",
    evidence: "faustregel",
  },
  SHORT_BLOCK_WEEKS: { unit: "weeks", source: "Ist", evidence: "produkt" },
  PEAK_WEEKS: { unit: "weeks", source: "Ist", evidence: "produkt" },
  BUILD_PHASE_WEEKS: { unit: "weeks", source: "Ist", evidence: "produkt" },
  EASY_HR_MAX_PCT_DEFAULT: {
    unit: "% HFmax",
    source: "E22",
    evidence: "produkt",
  },
  TEMPO_HR_PCT_DEFAULT: {
    unit: "% HFmax",
    source: "F49",
    evidence: "faustregel",
  },
  RUN_TYPE_RPE: {
    unit: "RPE (fartlek/progression guide 5)",
    source: "F91",
    evidence: "faustregel",
  },
  RUN_TYPE_RPE_FARTLEK_PROGRESSION_GUIDE: {
    unit: "RPE",
    source: "F91",
    evidence: "faustregel",
  },
  STRIDES: { unit: "count x s", source: "F43, F90", evidence: "faustregel" },
  RUN_WALK_START: { unit: "s / reps", source: "F96", evidence: "faustregel" },
  RAMP_SETS_PER_EXERCISE: {
    unit: "sets",
    source: "R-F24-01, OR-47",
    evidence: "faustregel",
  },
  RACE_EVE_RUN_MIN: {
    unit: "min",
    source: "R-F103-02, OR-47, K1",
    evidence: "faustregel",
  },
  SLOT_SETS_FLOOR: {
    unit: "sets",
    source: "R-F26-02, R-F23-03",
    evidence: "faustregel",
  },
  RUNNER_PLACE_SETS: {
    unit: "sets",
    source: "owner 23.12.2026, R-F26-03",
    evidence: "faustregel",
  },
  RUNNER_GIVE_SET_FROM_MIN: {
    unit: "min",
    source: "owner 23.12.2026",
    evidence: "faustregel",
  },
  RUNNER_ROOM_FROM_MIN: {
    unit: "min",
    source: "owner 23.12.2026",
    evidence: "produkt",
  },
  JUMP_REPS: {
    unit: "reps",
    source: "owner 23.12.2026, F90",
    evidence: "faustregel",
  },
  FOCUS_FIT_MAX_STEPS: {
    unit: "steps",
    source: "W2-09a, OR-53",
    evidence: "produkt",
  },
  TAPER_WEEK_MIN_DAYS: {
    unit: "days",
    source: "E6 2.13, GUTACHTEN-W2 B-05",
    evidence: "produkt",
  },
  COMBINE_SESSION_MIN_MIN: {
    unit: "min",
    source: "GUTACHTEN-W2 K3, A-04",
    evidence: "produkt",
  },
  RUN_WALK_SESSIONS_PER_WEEK: {
    unit: "sessions / week",
    source: "R-F96-02",
    evidence: "faustregel",
  },
  RUN_WALK_STEP_RUN_S: { unit: "s (+)", source: "F96", evidence: "faustregel" },
  RUN_WALK_STEP_WALK_S: {
    unit: "s (-)",
    source: "F96",
    evidence: "faustregel",
  },
  RUN_WALK_BLOCK_MAX_S: { unit: "s", source: "U-b-19", evidence: "produkt" },
  RUN_WALK_BLOCK_MIN_REPS: {
    unit: "reps",
    source: "U-b-19",
    evidence: "produkt",
  },
  RUN_WALK_BUFFER_S: { unit: "s", source: "F96, Ist", evidence: "faustregel" },
  RUN_WALK_ADVANCE_FULFILMENT: {
    unit: "share",
    source: "F96",
    evidence: "faustregel",
  },
  RUN_WALK_ADVANCE_RPE_MAX: {
    unit: "RPE",
    source: "F96",
    evidence: "faustregel",
  },
  FIRST_CONTINUOUS_RUN_MIN: {
    unit: "min",
    source: "F96",
    evidence: "faustregel",
  },
  FIRST_CONTINUOUS_RUN_STEP_MAX: {
    unit: "min",
    source: "F96",
    evidence: "faustregel",
  },
  FIRST_CONTINUOUS_RUN_TARGET: {
    unit: "min",
    source: "F96",
    evidence: "faustregel",
  },
  PLYO_CONTACTS: {
    unit: "contacts per run (F90)",
    source: "F90",
    evidence: "faustregel",
  },
  PLYO_BLOCK_WEEKS: { unit: "weeks", source: "U-b-40", evidence: "produkt" },
  PLYO_PAUSE_WEEKS: { unit: "weeks", source: "U-b-40", evidence: "produkt" },
  MOBILITY_AREA_SECONDS_WEEK_USEFUL: {
    unit: "s/area/week",
    source: "F61",
    evidence: "faustregel",
  },
  MOBILITY_AREA_SECONDS_WEEK_HINT: {
    unit: "s/area/week",
    source: "F61",
    evidence: "faustregel",
  },
  MOBILITY_AREA_SECONDS_ROUTINE: {
    unit: "s",
    source: "F61",
    evidence: "faustregel",
  },
  MOBILITY_AREAS_MAX: { unit: "areas", source: "F60", evidence: "faustregel" },
  MOBILITY_LENGTHS: { unit: "min", source: "Ist", evidence: "produkt" },
  PRE_TRAINING_STATIC_HINT_S: {
    unit: "s/area",
    source: "F58, F59",
    evidence: "faustregel",
  },
  MORNING_HOLD_MAX_S: { unit: "s/side", source: "F92", evidence: "faustregel" },
  MORNING_MOVING_SHARE_MIN: {
    unit: "share (build rule only)",
    source: "E29",
    evidence: "produkt",
  },
  RUNNER_MOBILITY_MIN_ART7: {
    unit: "exercises per routine/warm-up (calf/ankle and hip flexor each 1)",
    source: "D-103",
    evidence: "produkt",
  },
  RUNNER_FOOT_MIN: {
    unit: "exercises per routine, otherwise per run warm-up",
    source: "O3, U-b-20",
    evidence: "produkt",
  },
  RUNNER_STRENGTH_SLOTS: {
    unit: "slots/week (types 1-4, 6)",
    source: "D-074, O3",
    evidence: "produkt",
  },
  MOBILITY_TRAINING_LOAD: { unit: "AU", source: "O5", evidence: "produkt" },
  SESSION_RPE_PLANNED: {
    unit: "RPE (mobility 0 AU)",
    source: "F82, U-b-2, O5",
    evidence: "faustregel",
  },
  STRENGTH_LOAD_REST_WEIGHT: {
    unit: "factor",
    source: "E45",
    evidence: "produkt",
  },
  STRENGTH_LOAD_NO_DETAIL_SHARE: {
    unit: "x session_minutes",
    source: "F82",
    evidence: "faustregel",
  },
  WEEK_LOAD_HINT_ABOVE: {
    unit: "x reference",
    source: "F82",
    evidence: "faustregel",
  },
  WEEK_LOAD_LOW_BELOW: {
    unit: "x reference",
    source: "F82",
    evidence: "faustregel",
  },
  WEEK_LOAD_LOW_WEEKS: { unit: "weeks", source: "F82", evidence: "faustregel" },
  COMPLETED_RPE_FROM_RIR: {
    unit: "RPE = clamp(base - median(rir), min, max)",
    source: "F82",
    evidence: "faustregel",
  },
  WATCH_BAND_WINDOW_DAYS: {
    unit: "days before today (days 8 to 35)",
    source: "U-b-9",
    evidence: "produkt",
  },
  WATCH_BAND_SD: { unit: "sd", source: "F66", evidence: "faustregel" },
  WATCH_BASELINE_MIN_NIGHTS: {
    unit: "nights",
    source: "F66",
    evidence: "faustregel",
  },
  WATCH_BASELINE_RECENT_NIGHTS: {
    unit: "nights of the last 7",
    source: "F66",
    evidence: "faustregel",
  },
  BACKFILL_DAYS: {
    unit: "days (was 28)",
    source: "U-b-9",
    evidence: "produkt",
  },
  SLEEP_SHORT_LAST_NIGHT_H: {
    unit: "h",
    source: "F66",
    evidence: "faustregel",
  },
  SLEEP_SHORT_MEAN3_H: { unit: "h", source: "F66", evidence: "faustregel" },
  READINESS_OFFERS_PER_WEEK_MAX: {
    unit: "offers",
    source: "E18, F68",
    evidence: "produkt",
  },
  READINESS_OFFERS_PER_DAY_MAX: {
    unit: "offers",
    source: "E18, F68",
    evidence: "produkt",
  },
  READINESS_LIGHTER_SETS_FACTOR: {
    unit: "factor",
    source: "F67",
    evidence: "faustregel",
  },
  READINESS_LIGHTER_RIR_ADD: {
    unit: "RIR",
    source: "F67",
    evidence: "faustregel",
  },
  READINESS_LONG_RUN_FACTOR: {
    unit: "factor",
    source: "U-b-11",
    evidence: "produkt",
  },
  OVERLOAD_L2_EFFICIENCY_DROP: {
    unit: "share",
    source: "F69",
    evidence: "faustregel",
  },
  OVERLOAD_L2_MIN_RUNS: { unit: "runs", source: "F69", evidence: "faustregel" },
  OVERLOAD_L3_DAYS: { unit: "days", source: "F69", evidence: "faustregel" },
  OVERLOAD_L4_MISSED: {
    unit: "sessions",
    source: "F69",
    evidence: "faustregel",
  },
  LIGHTER_STRAINED_SHARE: { unit: "share", source: "Ist", evidence: "produkt" },
  LIGHTER_MIN_STRAINED: {
    unit: "sessions",
    source: "Ist",
    evidence: "produkt",
  },
  LIGHTER_MIN_JUDGED: { unit: "sessions", source: "Ist", evidence: "produkt" },
  LIGHTER_PAUSE_DAYS: {
    unit: "days",
    source: "F41, Ist",
    evidence: "faustregel",
  },
  LIGHTER_ASK_ADVANCED_WEEKS: {
    unit: "weeks",
    source: "F41",
    evidence: "faustregel",
  },
  LIGHTER_SETS_FACTOR: {
    unit: "factor",
    source: "F41",
    evidence: "faustregel",
  },
  LIGHTER_RIR_ADD: { unit: "RIR", source: "F41", evidence: "faustregel" },
  RUN_DELOAD_LEG_SETS_FACTOR: {
    unit: "factor",
    source: "F21, F41",
    evidence: "faustregel",
  },
  REST_ACTUAL_MIN_S: { unit: "s", source: "F110", evidence: "faustregel" },
  REST_ACTUAL_MAX_S: { unit: "s", source: "F110", evidence: "faustregel" },
  SHORT_RESTS_RATIO: {
    unit: "share",
    source: "E33, F110",
    evidence: "produkt",
  },
  SHORT_RESTS_SESSIONS: {
    unit: "sessions",
    source: "E33, F110",
    evidence: "produkt",
  },
  SHORT_RESTS_MIN_MEASURED: {
    unit: "rests",
    source: "E33, F110",
    evidence: "produkt",
  },
  LONG_RESTS_RATIO: { unit: "share", source: "F110", evidence: "faustregel" },
  REST_HINT_COOLDOWN_DAYS: {
    unit: "days",
    source: "F110",
    evidence: "faustregel",
  },
  STEP_TARGET: { unit: "steps", source: "E26", evidence: "produkt" },
  STEP_INCREASE: { unit: "steps", source: "F95", evidence: "faustregel" },
  STEP_INCREASE_INTERVAL_DAYS: {
    unit: "days",
    source: "F95",
    evidence: "faustregel",
  },
  STEP_HIT_DAYS: { unit: "days", source: "F95", evidence: "faustregel" },
  CARDIO_TARGET_FAT_LOSS: {
    unit: "min/week",
    source: "E12",
    evidence: "produkt",
  },
  CARDIO_TARGET_FAT_LOSS_SECONDARY: {
    unit: "min/week",
    source: "F94",
    evidence: "faustregel",
  },
  CARDIO_START_LOW_ACTIVITY: {
    unit: "min/week",
    source: "F94",
    evidence: "faustregel",
  },
  CARDIO_WEEKLY_INCREASE_MAX: {
    unit: "share",
    source: "F94",
    evidence: "faustregel",
  },
  CARDIO_HARD_MINUTES_WEIGHT: {
    unit: "factor",
    source: "E12",
    evidence: "produkt",
  },
  CARDIO_HARD_UNITS_MAX: {
    unit: "units/week (not beginners in the first 4 weeks)",
    source: "E12",
    evidence: "produkt",
  },
  CARDIO_SESSION_MIN: { unit: "min", source: "F94", evidence: "faustregel" },
  FAT_LOSS_MIN_STRENGTH_SESSIONS: {
    unit: "sessions",
    source: "E-AEB 13",
    evidence: "produkt",
  },
  INACTIVE_NO_HARD_WEEKS: {
    unit: "weeks",
    source: "F109",
    evidence: "faustregel",
  },
  STRENGTH_GAP_STAGES: {
    unit: "days (<= 7; 8-14; 15-28; 29-90; > 90; > 180)",
    source: "F71",
    evidence: "faustregel",
  },
  LAST_TRAINING_TO_STAGE: {
    unit: "stage",
    source: "U-b-37",
    evidence: "produkt",
  },
  OLDER_AGE_YEARS: {
    unit: "years",
    source: "E27, E44",
    evidence: "fachkonsens",
  },
  MIN_AGE_YEARS: { unit: "years", source: "E27", evidence: "produkt" },
  PLAN_REVIEW_WEEKS: { unit: "weeks", source: "E20", evidence: "produkt" },
  EXERCISE_REFRESH_WEEKS: { unit: "weeks", source: "E20", evidence: "produkt" },
  PLAN_REBUILD_WEEKS: { unit: "weeks", source: "E20", evidence: "produkt" },
  MAX_EXERCISE_SWAP_SHARE: {
    unit: "share",
    source: "F33",
    evidence: "faustregel",
  },
  DECLINED_OFFER_PAUSE_WEEKS: {
    unit: "weeks",
    source: "F42",
    evidence: "faustregel",
  },
  PLATEAU_WINDOW_WEEKS: {
    unit: "weeks",
    source: "F97",
    evidence: "faustregel",
  },
  PLATEAU_MIN_ADHERENCE: {
    unit: "share",
    source: "F97",
    evidence: "faustregel",
  },
  PLATEAUS_FOR_REBUILD: {
    unit: "exercises",
    source: "F97",
    evidence: "faustregel",
  },
  PREFERRED_MAIN_PER_SESSION: {
    unit: "-",
    source: "F31",
    evidence: "faustregel",
  },
  PREFERRED_FORCED_PER_WEEK: {
    unit: "-",
    source: "F31",
    evidence: "faustregel",
  },
  OVERRIDES_MAX_PER_VERSION: {
    unit: "overrides",
    source: "E4",
    evidence: "produkt",
  },
  OVERRIDE_USER_WORDS_LEN: {
    unit: "characters",
    source: "F76",
    evidence: "produkt",
  },
  DECISIONS_PRIORITY1_MAX: { unit: "-", source: "F99", evidence: "produkt" },
  DECISION_TEXT_MAX: { unit: "characters", source: "F99", evidence: "produkt" },
  PROTECT_AREA_TEMP_DAYS: {
    unit: "days",
    source: "F100",
    evidence: "faustregel",
  },
  PROTECT_AREA_MEDIUM_RIR_MIN: {
    unit: "RIR",
    source: "F72",
    evidence: "faustregel",
  },
  PROTECT_AREA_MEDIUM_REPS_MIN: {
    unit: "reps",
    source: "F72",
    evidence: "faustregel",
  },
  PROTECT_AREA_OVERRIDE_RIR_MIN: {
    unit: "RIR",
    source: "F72",
    evidence: "faustregel",
  },
  PROTECT_AREA_OVERRIDE_REPS_MIN: {
    unit: "reps",
    source: "F72",
    evidence: "faustregel",
  },
  BODY_AREAS: { unit: "-", source: "E28, G-17, E3-9", evidence: "produkt" },
  PATTERNS: { unit: "-", source: "E3-1", evidence: "produkt" },
  LEG_DAMAGE: {
    unit: "- (own exercise without table entry: high, only after AB-01)",
    source: "E3-2",
    evidence: "produkt",
  },
  DELT_HEADS: { unit: "-", source: "E3-8", evidence: "produkt" },
  PUSH_ANGLES: { unit: "-", source: "E3-8", evidence: "produkt" },
  CARDIO_MODALITIES: { unit: "-", source: "AB-60", evidence: "produkt" },
} as const satisfies Record<string, ConstantMeta>;
