import { describe, expect, test } from "vitest";
import * as constants from "../src/analytics/planner/constants";
import {
  PLANNER_VERSION,
  PLAN_RULES_VERSION,
  SESSION_TIME_VERSION,
} from "../src/analytics/planner/version";
import { HARD_RUN_TYPES } from "../src/shared/run-contract";

const { roundHalfUp, legFactorByRuns, CONSTANT_META } = constants;
const values = constants as unknown as Record<string, unknown>;

/** Scalars of Handbuch 5.4 (= E6 4): name and value. */
const SCALARS: Array<[string, number]> = [
  ["REST_DAYS_MIN", 1],
  ["REST_DAYS_MIN_BEGINNER", 2],
  ["BEGINNER_PHASE_WEEKS", 4],
  ["BEGINNER_MAX_DAYS_TOTAL", 4],
  ["BEGINNER_DAYS_OVERRIDABLE_ABOVE", 5],
  ["BEGINNER_MAX_STRENGTH_DAYS_DEFAULT", 3],
  ["BEGINNER_MAX_STRENGTH_DAYS_WISH", 4],
  ["BEGINNER_MAX_RUNS", 3],
  ["BEGINNER_END_MIN_WEEK", 5],
  ["BEGINNER_END_MIN_SESSIONS", 8],
  ["EXTRA_MAX_DAYS", 6],
  ["MAX_DAYS_IN_ROW_HINT", 5],
  ["MAX_DAYS_IN_ROW_HINT_BEGINNER", 4],
  ["PENALTY_HARD_BEFORE_HEAVY", 20],
  ["PENALTY_HARD_BEFORE_HEAVY_RUNNING", 0],
  ["PENALTY_HEAVY_AFTER_LONG", 20],
  ["PENALTY_HEAVY_AFTER_HEAVY", 50],
  ["PENALTY_SAME_SESSION_BACK_TO_BACK", 30],
  ["PENALTY_HARD_X2_BEGINNER", 15],
  ["PENALTY_PLYO_BEFORE_HARD", 10],
  ["PENALTY_LONG_RUN_WEEKDAY_MISSED", 10],
  ["FIRST_WEEK_COUNTS_SHARE", 0.5],
  ["LIGHT_LEG_SETS_MAX", 5],
  ["HEAVY_LEG_MIN_WORKING_SETS", 6],
  ["LIGHT_LEG_RIR_MIN", 3],
  ["HIGH_DAMAGE_HEAVY_RIR_MAX", 2],
  ["LIGHT_PLYO_CONTACTS_MAX", 40],
  ["HARD_AFTER_HEAVY_MIN_DAYS", 2],
  ["HARD_AFTER_HEAVY_BEGINNER_PREF_DAYS", 3],
  ["HARD_SPACING_DAYS", 2],
  ["HEAVY_AFTER_LONG_BLOCK_MIN", 90],
  ["EASY_AFTER_HEAVY_MAX_MIN", 45],
  ["EASY_AFTER_HEAVY_MAX_MIN_BEGINNER", 30],
  ["LEG_DEMANDING_EASY_RUN_MIN", 75],
  ["STRENGTH_PRIORITY_EASY_BEFORE_HEAVY_MAX_MIN", 45],
  ["LEG_BLOCK_EARLY_WEEKS", 2],
  ["SECONDARY_SET_WEIGHT", 0.5],
  ["WORKING_SET_RIR_MAX", 4],
  ["PLANNER_TARGET_RIR_MAX", 4],
  ["SESSION_GROUP_OVERLOAD_HINT", 12],
  ["SESSION_WORKING_SETS_MAX", 30],
  ["LONG_SESSION_FROM_MIN", 75],
  ["LONG_SESSION_FULL_MIN", 90],
  ["FILL_FROM_RATIO", 0.95],
  ["EASY_RUN_FROM_MIN_EXPERIENCED", 40],
  ["LONG_RUN_FROM_MIN_EXPERIENCED", 60],
  ["FILL_MAX_ROUNDS", 40],
  ["LEG_DAY_CAP_HEAVY", 16],
  ["LEG_DAY_CAP_HEAVY_RUNNING", 9],
  ["LEG_DAY_CAP_HEAVY_BEGINNER", 10],
  ["LEG_DAY_CAP_LIGHT", 5],
  ["LEG_SETS_MIN", 6],
  ["LEG_SETS_MIN_MODIFIED_WEEK", 3],
  ["LEG_FACTOR_BY_RUNS_FROM_5", 0.6],
  ["LEG_FACTOR_RUN_MIN_THRESHOLD", 150],
  ["LEG_FACTOR_RUN_MIN_PENALTY", 0.1],
  ["LEG_FACTOR_RUN_MIN_FLOOR", 0.5],
  ["RUN_MINUTES_ASSUMED_PER_RUN", 40],
  ["LEG_CHAIN_SHARE", 0.75],
  ["SETS_BELOW_MINIMUM_HINT", 4],
  ["WEEKLY_SETS_HARD_CAP_NO_WISH", 20],
  ["TOLERANCE_SHARE", 0.15],
  ["TOLERANCE_MIN", 2],
  ["FOCUS_BONUS_SHARE", 0.33],
  ["FOCUS_BONUS_MIN", 2],
  ["FOCUS_MARGIN_SETS", 2],
  ["FOCUS_GROUPS_AUTO_MAX", 2],
  ["SECONDARY_GOAL_MUSCLE_BONUS", 2],
  ["RAMP_WEEKS", 2],
  ["BEGINNER_PROMOTE_WEEKS", 26],
  ["BEGINNER_PROMOTE_MIN_SESSIONS_PER_WEEK", 2],
  ["HEAVY_DAYS_MAX_WITH_RUNS", 2],
  ["HEAVY_DAYS_MAX_WITH_RUNS_RUNNING", 1],
  ["REP_EXTREME_MIN", 3],
  ["REP_EXTREME_MAX", 20],
  ["HOLD_STEP_S", 5],
  ["HOLD_MAX_CORE_S", 45],
  ["HOLD_MAX_CARRY_S", 60],
  ["HOLD_WORKING_SET_SHARE", 0.8],
  ["RIR_BONUS_NO_HISTORY", 1],
  ["RIR_BONUS_NO_HISTORY_WEEKS", 2],
  ["REST_MIN_S", 60],
  ["REST_BONUS_HIGH_DAMAGE_LEG_S", 30],
  ["SUPERSET_INTRA_REST_S", 60],
  ["SUPERSET_MIN_PER_EXERCISE_S", 120],
  ["SUPERSET_DEFAULT_BELOW_MIN", 30],
  ["WARMUP_BASE_MIN", 5],
  ["WARMUP_BONUS_HIGH_MAIN_MIN", 2],
  ["WARMUP_BONUS_ABOVE_SESSION_MIN", 60],
  ["WARMUP_SHORT_MIN", 2],
  ["WARMUP_STATIC_HOLD_MAX_S", 30],
  ["TOP_BACKOFF_DROP", 0.1],
  ["WORK_S_PER_REP", 4],
  ["WORK_S_MIN", 30],
  ["WORK_S_MAX", 60],
  ["UNILATERAL_WORK_FACTOR", 2],
  ["HOLD_WORK_EXTRA_S", 10],
  ["FALLBACK_SET_MIN_COMPOUND", 3],
  ["FALLBACK_SET_MIN_ISOLATION", 2],
  ["CHANGEOVER_MIN_BARBELL", 1.5],
  ["CHANGEOVER_MIN_OTHER", 1.0],
  ["COMBINE_TRANSITION_MIN", 5],
  ["TIME_PLANNER_TARGET", 1.0],
  ["TIME_PLANNER_MAX_FOR_MINIMUM", 1.2],
  ["TIME_HINT_ABOVE", 1.2],
  ["TIME_OVERRIDABLE_ABOVE", 1.35],
  ["SHORT_SESSION_MAX_MIN", 30],
  ["SHORT_SESSION_MAX_RATIO", 1.4],
  ["SECONDARY_GOAL_MAX_COST_MIN", 15],
  ["SHORTEN_MIN_STRENGTH_MIN", 15],
  ["CARDIO_FINISHER_DEFAULT_MIN", 15],
  ["CARDIO_FINISHER_SHORT_MIN", 10],
  ["LONG_RUN_BUDGET_DEFAULT_MIN", 90],
  ["COMBINE_RUN_DEFAULT_MIN", 25],
  ["COMBINE_RUN_WISH_MAX_MIN", 45],
  ["COMBINE_RUN_SHARE", 0.3],
  ["LARGE_BUDGET_MIN", 90],
  ["LARGE_BUDGET_STRENGTH_SHARE", 0.7],
  ["STRENGTH_PRIORITY_RUN_MIN_WEEK", 120],
  ["STRENGTH_PRIORITY_RUN_MIN_WEEK_HINT", 150],
  ["MAX_HARD_RUNS_STRENGTH_FOCUS", 1],
  ["MAX_HARD_RUNS_BALANCED", 1],
  ["MAX_HARD_RUNS_BALANCED_ADVANCED", 2],
  ["MAX_HARD_RUNS_BEGINNER", 1],
  ["MAX_HARD_RUNS_BASE_PHASE", 1],
  ["HARD_RUNS_ABSOLUTE_MAX", 3],
  ["HARD_RUNS_OVERRIDE_MAX_EXTRA", 1],
  ["BEGINNER_FIRST_WEEKS_DAYS", 28],
  ["REENTRY_NO_HARD_ABOVE_DAYS", 14],
  ["HARD_SHARE_TARGET", 0.1],
  ["HARD_SHARE_HINT", 0.15],
  ["HARD_SHARE_STRONG_HINT", 0.2],
  ["EASY_SHARE_MIN", 0.8],
  ["SINGLE_RUN_GROWTH", 0.1],
  ["SINGLE_RUN_GROWTH_MIN_ADD", 3],
  ["SINGLE_RUN_GROWTH_MAX_ADD", 15],
  ["VOLUME_GROWTH_MAX", 0.1],
  ["VOLUME_GROWTH_LOW_BASE_BELOW_MIN", 90],
  ["VOLUME_GROWTH_LOW_BASE_SHARE", 0.2],
  ["VOLUME_GROWTH_LOW_BASE_MAX_ADD", 15],
  ["BUILD_WEEKS", 3],
  ["RUN_DELOAD_FACTOR", 0.75],
  ["LONG_SHARE_MAX_FROM_5_RUNS", 0.3],
  ["LONG_RUN_MIN_RUNS", 3],
  ["LONG_RUN_MIN_RUNS_HALF_MARATHON", 2],
  ["HM_PEAK_LONG_MAX_MIN", 90],
  ["HM_PEAK_LONG_SHARE_OF_RACE", 0.8],
  ["TAPER_MIN_RUN_SHARE", 0.8],
  ["TAPER_LAST_HARD_DAYS_BEFORE", 3],
  ["TAPER_LAST_EASY_DAYS_BEFORE", 2],
  ["TAPER_STRENGTH_SETS", 0.6],
  ["TAPER_LEG_SETS", 0.5],
  ["LAST_HEAVY_LEGS_BEFORE_RACE_DAYS", 5],
  ["POST_RACE_FIRST_RUN_MAX_MIN", 30],
  ["POST_RACE_VOLUME_FACTOR", 0.8],
  ["RACE_BLOCK_MIN_WEEKS_HM_SMALL_BASE", 14],
  ["SHORT_BLOCK_WEEKS", 6],
  ["PEAK_WEEKS", 2],
  ["EASY_HR_MAX_PCT_DEFAULT", 78],
  ["RUN_TYPE_RPE_FARTLEK_PROGRESSION_GUIDE", 5],
  ["RUN_WALK_STEP_RUN_S", 30],
  ["RUN_WALK_STEP_WALK_S", 15],
  ["RUN_WALK_BLOCK_MAX_S", 1440],
  ["RUN_WALK_BLOCK_MIN_REPS", 4],
  ["RUN_WALK_BUFFER_S", 300],
  ["RUN_WALK_SESSIONS_PER_WEEK", 3],
  // VA-4 (OR-47, OR-50) and K3 (W2-09a).
  ["RAMP_SETS_PER_EXERCISE", 2],
  ["COMBINE_SESSION_MIN_MIN", 40],
  ["TAPER_WEEK_MIN_DAYS", 4],
  ["SLOT_SETS_FLOOR", 2],
  ["FOCUS_FIT_MAX_STEPS", 200],
  ["RUN_WALK_ADVANCE_FULFILMENT", 0.9],
  ["RUN_WALK_ADVANCE_RPE_MAX", 5],
  ["FIRST_CONTINUOUS_RUN_STEP_MAX", 3],
  ["FIRST_CONTINUOUS_RUN_TARGET", 30],
  ["PLYO_BLOCK_WEEKS", 12],
  ["PLYO_PAUSE_WEEKS", 4],
  ["MOBILITY_AREA_SECONDS_WEEK_USEFUL", 600],
  ["MOBILITY_AREA_SECONDS_WEEK_HINT", 300],
  ["PRE_TRAINING_STATIC_HINT_S", 60],
  ["MORNING_HOLD_MAX_S", 45],
  ["MORNING_MOVING_SHARE_MIN", 0.5],
  ["RUNNER_MOBILITY_MIN_ART7", 1],
  ["RUNNER_FOOT_MIN", 1],
  ["MOBILITY_TRAINING_LOAD", 0],
  ["STRENGTH_LOAD_REST_WEIGHT", 0.5],
  ["STRENGTH_LOAD_NO_DETAIL_SHARE", 0.5],
  ["WEEK_LOAD_HINT_ABOVE", 1.2],
  ["WEEK_LOAD_LOW_BELOW", 0.6],
  ["WEEK_LOAD_LOW_WEEKS", 2],
  ["WATCH_BAND_SD", 1],
  ["WATCH_BASELINE_MIN_NIGHTS", 14],
  ["WATCH_BASELINE_RECENT_NIGHTS", 4],
  ["BACKFILL_DAYS", 35],
  ["SLEEP_SHORT_LAST_NIGHT_H", 5],
  ["SLEEP_SHORT_MEAN3_H", 6],
  ["READINESS_OFFERS_PER_WEEK_MAX", 2],
  ["READINESS_OFFERS_PER_DAY_MAX", 1],
  ["READINESS_LIGHTER_SETS_FACTOR", 0.67],
  ["READINESS_LIGHTER_RIR_ADD", 1],
  ["READINESS_LONG_RUN_FACTOR", 0.75],
  ["OVERLOAD_L2_EFFICIENCY_DROP", 0.03],
  ["OVERLOAD_L2_MIN_RUNS", 3],
  ["LIGHTER_STRAINED_SHARE", 0.5],
  ["LIGHTER_MIN_STRAINED", 2],
  ["LIGHTER_MIN_JUDGED", 3],
  ["LIGHTER_PAUSE_DAYS", 28],
  ["LIGHTER_ASK_ADVANCED_WEEKS", 10],
  ["LIGHTER_SETS_FACTOR", 0.5],
  ["LIGHTER_RIR_ADD", 2],
  ["RUN_DELOAD_LEG_SETS_FACTOR", 0.7],
  ["REST_ACTUAL_MIN_S", 10],
  ["REST_ACTUAL_MAX_S", 900],
  ["SHORT_RESTS_RATIO", 0.6],
  ["SHORT_RESTS_SESSIONS", 3],
  ["SHORT_RESTS_MIN_MEASURED", 2],
  ["LONG_RESTS_RATIO", 1.5],
  ["REST_HINT_COOLDOWN_DAYS", 28],
  ["STEP_INCREASE", 1000],
  ["STEP_INCREASE_INTERVAL_DAYS", 14],
  ["CARDIO_HARD_MINUTES_WEIGHT", 2],
  ["CARDIO_HARD_UNITS_MAX", 1],
  ["FAT_LOSS_MIN_STRENGTH_SESSIONS", 2],
  ["INACTIVE_NO_HARD_WEEKS", 4],
  ["OLDER_AGE_YEARS", 65],
  ["MIN_AGE_YEARS", 18],
  ["PLAN_REBUILD_WEEKS", 12],
  ["MAX_EXERCISE_SWAP_SHARE", 0.33],
  ["DECLINED_OFFER_PAUSE_WEEKS", 4],
  ["PLATEAU_WINDOW_WEEKS", 6],
  ["PLATEAU_MIN_ADHERENCE", 0.75],
  ["PLATEAUS_FOR_REBUILD", 3],
  ["PREFERRED_MAIN_PER_SESSION", 1],
  ["PREFERRED_FORCED_PER_WEEK", 4],
  ["OVERRIDES_MAX_PER_VERSION", 5],
  ["DECISIONS_PRIORITY1_MAX", 5],
  ["DECISION_TEXT_MAX", 140],
  ["PROTECT_AREA_TEMP_DAYS", 14],
  ["PROTECT_AREA_MEDIUM_RIR_MIN", 3],
  ["PROTECT_AREA_MEDIUM_REPS_MIN", 8],
  ["PROTECT_AREA_OVERRIDE_RIR_MIN", 3],
  ["PROTECT_AREA_OVERRIDE_REPS_MIN", 10],
];

/** Structured constants of Handbuch 5.4. */
const STRUCTURES: Array<[string, unknown]> = [
  ["RACE_EVE_RUN_MIN", [15, 20]],
  ["LEG_MUSCLES", ["quads", "hamstrings", "glutes", "adductors", "abductors"]],
  [
    "WEEKLY_SET_RANGES",
    {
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
    },
  ],
  ["MAIN_GROUPS", ["chest", "back", "shoulders", "legs"]],
  [
    "MAIN_GROUPS_LEG_SPLIT",
    ["chest", "back", "shoulders", "legs_front", "legs_back"],
  ],
  ["SESSION_CAP_FRACTIONAL", { beginner: 6, intermediate: 8, advanced: 10 }],
  ["LEG_FACTOR_BY_RUNS", { 0: 1.0, 1: 1.0, 2: 0.9, 3: 0.8, 4: 0.7 }],
  ["CALF_SETS_PER_WEEK", { min: 4, max: 8 }],
  ["CORE_SETS_PER_WEEK", { min: 4, max: 6 }],
  ["CORE_SETS_PER_WEEK_BEGINNER", { min: 2, max: 4 }],
  ["BEGINNER_SETS_INCREASE", { step: 2, every_weeks: 4, max: 10 }],
  [
    "REP_RANGES",
    {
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
      general_fitness: {
        main: [8, 12],
        secondary: [8, 12],
        accessory: [12, 15],
      },
      endurance_running: {
        main: [4, 6],
        main_beginner: [6, 10],
        main_upper: [8, 12],
        secondary: [8, 12],
        accessory: [12, 15],
      },
    },
  ],
  ["REP_RANGE_BEGINNER", [8, 12]],
  ["REP_WIDTH_WEIGHTED", [2, 5]],
  ["REP_WIDTH_BODYWEIGHT", [4, 10]],
  ["HOLD_SECONDS_CORE", [20, 45]],
  ["HOLD_SECONDS_CARRY", [30, 45]],
  [
    "TARGET_RIR",
    {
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
    },
  ],
  [
    "REST_SECONDS",
    {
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
    },
  ],
  ["WARMUP_SETS_MAIN", [2, 3]],
  [
    "HEAVY_RAMP",
    [
      { percent: 50, reps: 5 },
      { percent: 70, reps: 3 },
      { percent: 85, reps: 1 },
    ],
  ],
  [
    "MODERATE_RAMP",
    [
      { percent: 50, reps: 8 },
      { percent: 75, reps: 3 },
    ],
  ],
  ["CARDIO_FINISHER_RANGE_MIN", [10, 20]],
  ["COMBINE_RUN_RANGE_MIN", [20, 30]],
  ["RUNNER_STRENGTH_MIN", [20, 30]],
  ["MAX_HARD_UNITS_WEEK", { beginner: 2, intermediate: 3, advanced: 4 }],
  [
    "RUN_WORK_SHARE",
    {
      tempo: 0.5,
      threshold_intervals: 0.45,
      intervals: 0.35,
      repetitions: 0.25,
      hills: 0.3,
      fartlek: 0.4,
      progression: 0.33,
      test: 0.8,
    },
  ],
  [
    "REENTRY",
    {
      over_7_days_factor: 0.8,
      over_14_days_factor: 0.65,
      restart_over_days: 28,
      run_walk_over_days: 56,
    },
  ],
  ["LONG_SHARE_MAX_BY_RUNS", { 2: 0.5, 3: 0.4, 4: 0.35 }],
  [
    "TAPER",
    {
      "5k": { days: 7, factor: 0.6 },
      "10k": { days: 10, factor: 0.55 },
      half_marathon: { days: 14, factor: 0.7, factor_last_week: 0.5 },
      low_volume: { below_min_per_week: 90, days: 7, factor: 0.7 },
    },
  ],
  ["POST_RACE_NO_HARD_DAYS", { "5k": 3, "10k": 5, half_marathon: 7 }],
  ["RACE_BLOCK_MIN_WEEKS", { "5k": 8, "10k": 10, half_marathon: 12 }],
  ["BUILD_PHASE_WEEKS", { "5k": 4, "10k": 4, half_marathon: 5 }],
  ["TEMPO_HR_PCT_DEFAULT", [85, 92]],
  [
    "RUN_TYPE_RPE",
    {
      long: [2, 4],
      base: [2, 4],
      recovery: [1, 2],
      fartlek: [4, 6],
      progression: [4, 6],
    },
  ],
  ["STRIDES", { count: [4, 8], seconds: [15, 20] }],
  ["RUN_WALK_START", { run_s: 60, walk_s: 90, reps: 8 }],
  ["FIRST_CONTINUOUS_RUN_MIN", [15, 20]],
  [
    "PLYO_CONTACTS",
    {
      beginner: { max: 40 },
      intermediate: { min: 40, max: 80 },
      advanced: { min: 60, max: 100 },
    },
  ],
  ["MOBILITY_AREA_SECONDS_ROUTINE", [60, 240]],
  ["MOBILITY_AREAS_MAX", { below_15_min: 3, from_15_min: 4 }],
  ["MOBILITY_LENGTHS", { morning: [5, 10, 15], session: [15, 20, 30] }],
  [
    "RUNNER_STRENGTH_SLOTS",
    {
      running: { min: 4, max: 6 },
      balanced: { min: 3, max: 4 },
      strength: { min: 1, max: 2 },
    },
  ],
  [
    "SESSION_RPE_PLANNED",
    {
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
    },
  ],
  ["COMPLETED_RPE_FROM_RIR", { base: 10, min: 4, max: 9 }],
  ["WATCH_BAND_WINDOW_DAYS", { from_days_before: 8, to_days_before: 35 }],
  ["OVERLOAD_L3_DAYS", { days: 10, of_days: 14 }],
  ["OVERLOAD_L4_MISSED", { missed: 2, in_days: 14 }],
  ["STEP_TARGET", { under_60: 10000, from_60: 8000 }],
  ["STEP_HIT_DAYS", { days: 5, of_days: 7 }],
  ["CARDIO_TARGET_FAT_LOSS", { target: 150, min: 150, max: 250 }],
  ["CARDIO_TARGET_FAT_LOSS_SECONDARY", { target: 90, min: 60, max: 150 }],
  ["CARDIO_START_LOW_ACTIVITY", { with_low_activity: 90, otherwise: 60 }],
  ["CARDIO_WEEKLY_INCREASE_MAX", { min: 0.15, max: 0.2 }],
  ["CARDIO_SESSION_MIN", { min: 30, max: 45 }],
  [
    "STRENGTH_GAP_STAGES",
    {
      stage_1_max: 7,
      stage_2_max: 14,
      stage_3_max: 28,
      stage_4_max: 90,
      stage_5_over: 90,
      stage_6_over: 180,
    },
  ],
  [
    "LAST_TRAINING_TO_STAGE",
    { current: 0, lt3m: 3, "3to12m": 4, gt12m: 5, never: "beginner" },
  ],
  ["PLAN_REVIEW_WEEKS", { default: 6, beginner: 4 }],
  ["EXERCISE_REFRESH_WEEKS", { default: 8, beginner: 12 }],
  ["OVERRIDE_USER_WORDS_LEN", { min: 5, max: 200 }],
  [
    "BODY_AREAS",
    [
      "shoulder",
      "elbow",
      "wrist",
      "neck",
      "lower_back",
      "hip",
      "knee",
      "ankle",
    ],
  ],
  [
    "PATTERNS",
    [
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
    ],
  ],
  ["LEG_DAMAGE", ["none", "low", "medium", "high"]],
  ["DELT_HEADS", ["front", "side", "rear"]],
  ["PUSH_ANGLES", ["flat", "incline", "decline", "vertical"]],
  [
    "CARDIO_MODALITIES",
    ["bike", "cross_trainer", "rowing", "walking", "other"],
  ],
];

describe("planner constants (Handbuch 5.4)", () => {
  test.each(SCALARS)("%s = %s", (name, value) => {
    expect(values[name]).toBe(value);
  });

  test.each(STRUCTURES)("%s has the table value", (name, value) => {
    expect(values[name]).toEqual(value);
  });

  test("every constant has unit, source and evidence, and no extra meta exists", () => {
    const meta = CONSTANT_META as Record<
      string,
      { unit: string; source: string; evidence: string }
    >;
    const names = [...SCALARS, ...STRUCTURES].map(([name]) => name).sort();
    expect(Object.keys(meta).sort()).toEqual(names);
    for (const entry of Object.values(meta)) {
      expect(entry.unit.length).toBeGreaterThan(0);
      expect(entry.source.length).toBeGreaterThan(0);
      expect(["belegt", "fachkonsens", "faustregel", "produkt"]).toContain(
        entry.evidence,
      );
    }
  });

  test("the planner limit of the target RIR is 4", () => {
    expect(constants.PLANNER_TARGET_RIR_MAX).toBe(4);
    expect(values.TARGET_RIR_MAX).toBeUndefined();
  });

  test("the cardio and combine constants of the decisions exist", () => {
    expect(constants.COMBINE_RUN_SHARE).toBe(0.3);
    expect(constants.CARDIO_SESSION_MIN).toEqual({ min: 30, max: 45 });
    expect(constants.CARDIO_HARD_UNITS_MAX).toBe(1);
    expect(constants.CARDIO_HARD_MINUTES_WEIGHT).toBe(2);
    expect(constants.CARDIO_MODALITIES).toEqual([
      "bike",
      "cross_trainer",
      "rowing",
      "walking",
      "other",
    ]);
  });

  test("HARD_RUN_TYPES has a single source (run-contract), not constants.ts", () => {
    expect(values.HARD_RUN_TYPES).toBeUndefined();
    expect(HARD_RUN_TYPES.length).toBeGreaterThan(0);
  });

  test("versions", () => {
    expect([PLANNER_VERSION, PLAN_RULES_VERSION, SESSION_TIME_VERSION]).toEqual(
      ["pl-1", "pr-1", "st-1"],
    );
  });
});

describe("roundHalfUp (G-16)", () => {
  test.each([
    [0.5, 1],
    [1.5, 2],
    [2.5, 3],
    [0.49, 0],
    [2.4, 2],
    [7.6, 8],
    [0, 0],
  ])("roundHalfUp(%s) = %s", (input, expected) => {
    expect(roundHalfUp(input)).toBe(expected);
  });
});

describe("legFactorByRuns (F21)", () => {
  test.each([
    [0, 1],
    [1, 1],
    [2, 0.9],
    [3, 0.8],
    [4, 0.7],
    [5, 0.6],
    [9, 0.6],
  ])("%s runs -> %s", (runs, factor) => {
    expect(legFactorByRuns(runs)).toBe(factor);
  });
});

describe("PlanRuleCode register (E6 3, decision 38)", () => {
  const all = constants.PLAN_RULE_CODES as readonly string[];

  test("has exactly 93 codes: 22 hard, 1 overridable, 70 hint", () => {
    expect(constants.PLAN_RULE_CODES_HARD).toHaveLength(22);
    expect(constants.PLAN_RULE_CODES_OVERRIDABLE).toHaveLength(1);
    expect(constants.PLAN_RULE_CODES_HINT).toHaveLength(70);
    expect(all).toHaveLength(93);
    expect(new Set(all).size).toBe(93);
  });

  test("run_inside_heavy_leg_session is hard, only protected areas are overridable (OR-01)", () => {
    expect(constants.PLAN_RULE_CODES_HARD).toContain(
      "run_inside_heavy_leg_session",
    );
    expect(constants.PLAN_RULE_CODES_OVERRIDABLE).toEqual([
      "protect_area_high_load",
    ]);
  });

  test("no dropped name from E6 3 is used", () => {
    for (const removed of constants.REMOVED_RULE_CODES)
      expect(all).not.toContain(removed);
  });

  test("the three override errors are not check codes", () => {
    expect(constants.OVERRIDE_ERROR_CODES).toEqual([
      "OVERRIDE_NOT_ALLOWED",
      "OVERRIDE_REASON_MISSING",
      "OVERRIDE_LIMIT_EXCEEDED",
    ]);
    for (const code of constants.OVERRIDE_ERROR_CODES)
      expect(all).not.toContain(code);
    expect(all.length + constants.OVERRIDE_ERROR_CODES.length).toBe(96);
  });
});
