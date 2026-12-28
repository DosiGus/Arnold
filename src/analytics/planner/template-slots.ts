/**
 * Slots of a strength session (ARN-WP, W2-05; Handbuch 4.3, 6.3, E3 3.1).
 *
 * `sessionSlots` builds one `SessionTemplate` from one of the twelve
 * templates (R-F26-01): sets, reps, RIR, rest, hold time and filter per slot
 * (F26, F34–F38, U-b-42), drops slots without candidates
 * (`slot_dropped_no_candidate` + hint `pattern_uncovered`, E3-6), and
 * shortens to the time budget after F28/F64 using only `budget_ratio`/`band`
 * of `estimateSessionTime` (OR-22, OR-27). Supersets only under time
 * pressure or below 30 minutes (U-a-25), never with the main lift for the
 * strength goal (R-F36-06). Warm-up, morning and session mobility slots
 * read `timing_use` here (OR-20).
 *
 * Budget, combined-run, cardio-finisher and mobility minutes are inputs
 * (W2-06 sets them from W2-04, OR-27). Pure: no clock, no randomness, no I/O.
 */
import {
  candidatesFor,
  FEW_CANDIDATES_BELOW,
  NO_JUMP_AREAS,
  protectedAreasOf,
  onlyTooHard,
  rankedCandidates,
  type RankedCandidate,
  type PlannedSlot,
  type SlotFilterExtra,
} from "./candidates.js";
import {
  HEAVY_RAMP,
  HOLD_MAX_CARRY_S,
  HOLD_MAX_CORE_S,
  HOLD_SECONDS_CARRY,
  HOLD_SECONDS_CORE,
  MOBILITY_AREAS_MAX,
  MODERATE_RAMP,
  MORNING_HOLD_MAX_S,
  PLANNER_TARGET_RIR_MAX,
  PREFERRED_MAIN_PER_SESSION,
  PROTECT_AREA_MEDIUM_REPS_MIN,
  REP_RANGE_BEGINNER,
  REP_RANGES,
  REST_BONUS_HIGH_DAMAGE_LEG_S,
  REST_MIN_S,
  SESSION_SHORT_BELOW_RATIO,
  REST_SECONDS,
  RUNNER_FOOT_MIN,
  SHORT_SESSION_MAX_MIN,
  SHORT_SESSION_MAX_RATIO,
  RUNNER_MOBILITY_MIN_ART7,
  SUPERSET_DEFAULT_BELOW_MIN,
  SUPERSET_INTRA_REST_S,
  SUPERSET_MIN_PER_EXERCISE_S,
  SUPERSET_REST_STEP_S,
  TARGET_RIR,
  LEG_MUSCLES,
  JUMP_REPS,
  LIGHT_LEG_RIR_MIN,
  TIME_OVERRIDABLE_ABOVE,
  TIME_PLANNER_MAX_FOR_MINIMUM,
  TIME_PLANNER_TARGET,
  LONG_SESSION_FROM_MIN,
  LONG_COMPOUND_FROM_MIN,
  SESSION_WORKING_SETS_MAX,
  WARMUP_BASE_MIN,
  WARMUP_BONUS_ABOVE_SESSION_MIN,
  WARMUP_BONUS_HIGH_MAIN_MIN,
  WARMUP_SHORT_MIN,
  WARMUP_STATIC_HOLD_MAX_S,
  type NumberPair,
  type RirValue,
  REP_WIDTH_BODYWEIGHT,
  UNLOADED_REPS,
} from "./constants.js";
import { estimateSessionTime } from "./session-time.js";
import { runnerSpec, type RunnerPlace } from "./template-runner.js";
import type {
  CoreType,
  DeltHead,
  ExerciseTraits,
  IsoWeekday,
  LegDamage,
  LegLoadLevel,
  Level,
  MobilitySlot,
  Pattern,
  Place,
  PlannerExercise,
  PlannerNoticeCode,
  PlannerProfile,
  Priority,
  SessionSlot,
  SessionTemplate,
  SessionTemplateKey,
  SessionTimeEstimate,
  SessionTimeInput,
  SlotRole,
  StrengthRunnerSlotType,
} from "./types.js";

/* ----------------------------------------------------------------- Templates */

/** One row of a template table (F26, E3 3.1, E3-8). */
export interface SlotSpec {
  patterns: Pattern[];
  role: SlotRole;
  sets: readonly [number, number];
  optional?: boolean;
  main_ok?: boolean;
  /** Leg slot of a light day or runner slot: `leg_damage` low/medium. */
  leg_low_medium?: boolean;
  core_types?: CoreType[];
  delt_heads?: DeltHead[];
  runner_slot_type?: StrengthRunnerSlotType;
  /** Push slot 3: angle differs from slot 1. */
  other_angle_than_first?: boolean;
  extra?: SlotFilterExtra;
  /**
   * Stresstest r2 (C): a focus place without a fitting exercise. Absent =
   * dropped with a notice; null = not created; a spec = the place it
   * replaced comes back.
   */
  fallback?: SlotSpec | null;
  /**
   * Stresstest r2 (C): the core place an arm focus left in the week; from
   * this session time on, time never drops it.
   */
  keep_for_week_from_min?: number;
  /**
   * Kevin 09.12.2026: an optional place that exists only from this session
   * length on (`LONG_SESSION_FROM_MIN`); it fills a long session and is the
   * first to go when the time is short. Without a fitting exercise it is not
   * created (no notice).
   */
  from_min?: number;
  /** Opens only for a weekly movement no other place of the week trains. */
  only_if_needed?: boolean;
  /** Own id of a place the table does not have (`runner_places`). */
  slot_id?: string;
}

/** Leg patterns of the slot tables (VA-4: exported, OR-47). */
export const LEG_PATTERNS: readonly Pattern[] = [
  "squat",
  "hinge",
  "hip_extension",
  "knee_flexion",
  "knee_extension",
];
/**
 * Patterns whose slot carries leg sets (W2-09a, A-10): the leg patterns plus
 * `isolation_lower` (abductors, adductors). A slot's `pattern` is the pattern
 * of its representative candidate, which trains its pattern
 * (`trainsItsPattern`), so these are the slots with a leg muscle in
 * `primary_muscles` (R-F27-01).
 */
export const LEG_SET_PATTERNS: readonly Pattern[] = [
  ...LEG_PATTERNS,
  "isolation_lower",
];
/** Leg place of a light full-body day: the front thigh leads (candidates.ts). */
const LIGHT_DAY_LEGS: readonly Pattern[] = [
  "knee_extension",
  "squat",
  "hip_extension",
  "knee_flexion",
  "hinge",
];
/** Runner slots take any strength pattern of their runner type (E3 3.1). */
const RUNNER_PATTERNS: readonly Pattern[] = [
  ...LEG_PATTERNS,
  "calves",
  "core",
  "carry",
  "isolation_lower",
  "isolation_upper",
  "push_horizontal",
  "push_vertical",
  "pull_horizontal",
  "pull_vertical",
];
const SHOULDER: SlotFilterExtra = { isolation_groups: ["shoulder"] };
const ARMS: SlotFilterExtra = { isolation_groups: ["arms"] };
const SHOULDER_ARMS: SlotFilterExtra = {
  isolation_groups: ["shoulder", "arms"],
};

const FLOOR_DEADLIFTS: readonly string[] = [
  "deadlift",
  "sumo-deadlift",
  "trap-bar-deadlift",
];

const LOWER_HEAVY: SlotSpec[] = [
  { patterns: ["squat"], role: "main", sets: [3, 4], main_ok: true },
  { patterns: ["hinge"], role: "secondary", sets: [3, 3] },
  {
    patterns: ["squat", "hip_extension"],
    role: "secondary",
    sets: [2, 3],
    extra: { squat_unilateral_only: true },
  },
  { patterns: ["knee_flexion"], role: "accessory", sets: [2, 3] },
  { patterns: ["calves"], role: "accessory", sets: [2, 3] },
  {
    patterns: ["knee_extension"],
    role: "accessory",
    sets: [2, 2],
    optional: true,
  },
];
const LOWER_LIGHT: SlotSpec[] = [
  {
    patterns: ["hip_extension"],
    role: "secondary",
    sets: [3, 3],
    leg_low_medium: true,
  },
  {
    patterns: ["squat"],
    role: "secondary",
    sets: [2, 3],
    extra: { leg_damage_in: ["medium"] },
  },
  {
    patterns: ["knee_flexion"],
    role: "accessory",
    sets: [2, 2],
    leg_low_medium: true,
    extra: { exclude_ids: ["nordic-curl"] },
  },
  { patterns: ["calves"], role: "accessory", sets: [2, 3] },
  { patterns: ["core"], role: "accessory", sets: [2, 3] },
];

/**
 * Kevin 09.12.2026 (tester round): a place a long session (from
 * LONG_SESSION_FROM_MIN) adds after the table's own places. Two to three sets,
 * a group the day trains least or not at all, so a two- or three-day week
 * gets near its F19 range and the asked time is used. The fit still holds
 * every group at its weekly target (fitWeekSets), and time drops these first.
 */
const long = (spec: SlotSpec): SlotSpec => ({
  ...spec,
  from_min: LONG_SESSION_FROM_MIN,
  fallback: null,
});
/**
 * Kevin 22.12.2026: a place that no session starts with. `planTemplate`
 * opens it (`nextFill`) where a session stays below the asked time although
 * its own places are full: small groups the day trains little.
 */
const filler = (spec: SlotSpec): SlotSpec => ({
  ...spec,
  from_min: Number.POSITIVE_INFINITY,
  fallback: null,
});
const fillArm = (muscle: "biceps" | "triceps"): SlotSpec =>
  filler({
    patterns: ["isolation_upper"],
    role: "accessory",
    sets: [2, 3],
    extra: { ...ARMS, primary_muscles_any: [muscle] },
  });
const fillDelt = (head: DeltHead): SlotSpec =>
  filler({
    patterns: ["isolation_upper"],
    role: "accessory",
    sets: [2, 3],
    delt_heads: [head],
    extra: SHOULDER,
  });
const fillOne = (pattern: Pattern): SlotSpec =>
  filler({ patterns: [pattern], role: "accessory", sets: [2, 3] });
/** Only for a hip to protect (`balanceNeedsOf`). */
const fillAbductors: SlotSpec = {
  ...filler({
    patterns: ["isolation_lower"],
    role: "accessory",
    sets: [2, 3],
    extra: { primary_muscles_any: ["abductors"] },
  }),
};
// R-F79: no core or shoulder isolation on a heavy leg day, and no further
// leg place: a lighter week (F71) must still bring the day down to a light
// one (at most 5 leg sets). Both arm muscles instead. Shared by lower_heavy
// and legs_heavy.
const LOWER_HEAVY_DAY: SlotSpec[] = [
  ...LOWER_HEAVY,
  long({
    patterns: ["isolation_upper"],
    role: "accessory",
    sets: [2, 3],
    extra: { ...ARMS, primary_muscles_any: ["biceps"] },
  }),
  long({
    patterns: ["isolation_upper"],
    role: "accessory",
    sets: [2, 3],
    extra: { ...ARMS, primary_muscles_any: ["triceps"] },
  }),
];

// A light leg day holds at most five leg sets, so its time goes to the arms
// and shoulders.
const LOWER_LIGHT_DAY: SlotSpec[] = [
  ...LOWER_LIGHT,
  fillArm("biceps"),
  fillArm("triceps"),
  fillDelt("side"),
  fillDelt("rear"),
];

/** The twelve templates (R-F26-01); slot 1 is the main slot where one exists. */
export const TEMPLATE_SLOTS: Readonly<
  Record<SessionTemplateKey, readonly SlotSpec[]>
> = {
  fb_a: [
    { patterns: ["squat"], role: "main", sets: [3, 4], main_ok: true },
    { patterns: ["push_horizontal"], role: "secondary", sets: [3, 3] },
    { patterns: ["pull_horizontal"], role: "secondary", sets: [3, 3] },
    // The leg curl first (25.12.2026): squat, deadlift and hip thrust leave
    // the short head of the hamstrings out, and the glutes had twice the sets
    // of the front thigh. Without a machine the hip extension stays first
    // (`unloadedCurl` in candidates.ts).
    {
      patterns: ["knee_flexion", "hip_extension"],
      role: "secondary",
      sets: [2, 3],
    },
    {
      patterns: ["isolation_upper"],
      role: "accessory",
      sets: [2, 2],
      extra: SHOULDER_ARMS,
    },
    // Long session (time drops the last first): a second chest press, the
    // other pull plane, back and front thigh, side delts.
    // Another angle than the day's first press: not flat bench twice.
    long({
      patterns: ["push_horizontal"],
      role: "secondary",
      sets: [2, 3],
      other_angle_than_first: true,
    }),
    long({ patterns: ["pull_vertical"], role: "secondary", sets: [2, 3] }),
    long({ patterns: ["knee_flexion"], role: "accessory", sets: [2, 3] }),
    long({ patterns: ["knee_extension"], role: "accessory", sets: [2, 3] }),
    long({
      patterns: ["isolation_upper"],
      role: "accessory",
      sets: [2, 3],
      delt_heads: ["side"],
      extra: SHOULDER,
    }),
    fillOne("core"),
    fillOne("calves"),
    fillArm("biceps"),
    fillOne("squat"),
    fillOne("hip_extension"),
    fillArm("triceps"),
    fillDelt("rear"),
    fillAbductors,
  ],
  fb_b: [
    { patterns: ["hinge"], role: "main", sets: [3, 4], main_ok: true },
    { patterns: ["push_vertical"], role: "secondary", sets: [3, 3] },
    { patterns: ["pull_vertical"], role: "secondary", sets: [3, 3] },
    {
      patterns: ["squat"],
      role: "secondary",
      sets: [2, 3],
      extra: { unilateral_or_machine: true },
    },
    {
      patterns: ["core", "isolation_upper"],
      role: "accessory",
      sets: [2, 2],
      extra: ARMS,
    },
    // Long session: chest press and row, back thigh, calves.
    // Another angle than the day's first press: not flat bench twice.
    long({
      patterns: ["push_horizontal"],
      role: "secondary",
      sets: [2, 3],
      other_angle_than_first: true,
    }),
    long({ patterns: ["pull_horizontal"], role: "secondary", sets: [2, 3] }),
    long({ patterns: ["knee_flexion"], role: "accessory", sets: [2, 3] }),
    long({ patterns: ["calves"], role: "accessory", sets: [2, 3] }),
    fillOne("knee_extension"),
    fillDelt("side"),
    fillOne("core"),
    fillOne("hip_extension"),
    fillOne("squat"),
    fillArm("triceps"),
    fillArm("biceps"),
    fillDelt("rear"),
    fillAbductors,
  ],
  // E3-8: five slots after the pattern of fb_a/fb_b.
  fb_c: [
    {
      patterns: ["push_horizontal"],
      role: "main",
      sets: [3, 4],
      main_ok: true,
    },
    { patterns: ["squat"], role: "secondary", sets: [3, 3] },
    { patterns: ["pull_vertical"], role: "secondary", sets: [3, 3] },
    {
      patterns: ["hip_extension", "knee_flexion"],
      role: "secondary",
      sets: [2, 3],
    },
    {
      patterns: ["isolation_upper", "core"],
      role: "accessory",
      sets: [2, 2],
      extra: SHOULDER_ARMS,
    },
    // Long session: row, overhead press, calves, arms.
    long({ patterns: ["pull_horizontal"], role: "secondary", sets: [2, 3] }),
    long({ patterns: ["push_vertical"], role: "secondary", sets: [2, 3] }),
    long({ patterns: ["calves"], role: "accessory", sets: [2, 3] }),
    long({
      patterns: ["isolation_upper"],
      role: "accessory",
      sets: [2, 3],
      extra: ARMS,
    }),
    fillOne("core"),
    fillDelt("side"),
    fillOne("knee_extension"),
    fillOne("hip_extension"),
    fillOne("squat"),
    fillArm("triceps"),
    fillArm("biceps"),
    fillDelt("rear"),
    fillOne("knee_flexion"),
  ],
  fb_light: [
    {
      patterns: ["push_horizontal"],
      role: "main",
      sets: [3, 4],
      main_ok: true,
    },
    {
      patterns: ["pull_vertical", "pull_horizontal"],
      role: "secondary",
      sets: [3, 3],
    },
    { patterns: ["push_vertical"], role: "secondary", sets: [3, 3] },
    {
      patterns: [...LEG_PATTERNS],
      role: "accessory",
      sets: [2, 3],
      leg_low_medium: true,
    },
    {
      patterns: ["isolation_upper", "core"],
      role: "accessory",
      sets: [2, 2],
      extra: SHOULDER_ARMS,
    },
    // Long session: upper body and trunk only (a light day stays light on
    // the legs): chest press at another angle, the other pull plane (it
    // swaps with place 2 on day B), arms, trunk.
    long({
      patterns: ["push_horizontal"],
      role: "secondary",
      sets: [2, 3],
      other_angle_than_first: true,
    }),
    long({
      patterns: ["pull_horizontal", "pull_vertical"],
      role: "secondary",
      sets: [2, 3],
    }),
    long({
      patterns: ["isolation_upper"],
      role: "accessory",
      sets: [2, 3],
      extra: ARMS,
    }),
    long({ patterns: ["core"], role: "accessory", sets: [2, 3] }),
    filler({
      patterns: ["squat"],
      role: "accessory",
      sets: [2, 3],
      leg_low_medium: true,
    }),
    fillDelt("side"),
    fillDelt("rear"),
    fillArm("triceps"),
    // Only for a week without another place for it (one or two strength days).
    {
      ...filler({
        patterns: ["hinge", "hip_extension"],
        role: "accessory",
        sets: [2, 3],
        leg_low_medium: true,
      }),
      only_if_needed: true,
    },
    fillArm("biceps"),
    filler({
      patterns: ["knee_flexion"],
      role: "accessory",
      sets: [2, 3],
      leg_low_medium: true,
    }),
  ],
  // Kevin 05.12.2026: a second chest press at another angle, so two upper
  // days reach the weekly range (one press alone capped chest at 8).
  upper: [
    {
      patterns: ["push_horizontal"],
      role: "main",
      sets: [3, 4],
      main_ok: true,
    },
    {
      patterns: ["pull_horizontal", "pull_vertical"],
      role: "secondary",
      sets: [3, 4],
    },
    { patterns: ["push_vertical"], role: "secondary", sets: [3, 4] },
    {
      patterns: ["pull_vertical", "pull_horizontal"],
      role: "secondary",
      sets: [3, 4],
    },
    // Fifth place, so slots 2 and 4 keep their plane swap (specsOf).
    {
      patterns: ["push_horizontal"],
      role: "secondary",
      sets: [3, 4],
      other_angle_than_first: true,
    },
    {
      patterns: ["isolation_upper"],
      role: "accessory",
      sets: [2, 3],
      extra: SHOULDER,
    },
    {
      patterns: ["isolation_upper"],
      role: "accessory",
      sets: [2, 3],
      extra: ARMS,
    },
    // Long session: the other arm muscle and the trunk.
    long({
      patterns: ["isolation_upper"],
      role: "accessory",
      sets: [2, 3],
      extra: ARMS,
    }),
    long({ patterns: ["core"], role: "accessory", sets: [2, 3] }),
    filler({
      patterns: ["isolation_upper"],
      role: "accessory",
      sets: [2, 3],
      extra: {
        isolation_groups: ["chest_back"],
        primary_muscles_any: ["chest"],
      },
    }),
    fillDelt("side"),
    fillDelt("rear"),
    fillOne("calves"),
    fillArm("triceps"),
    fillArm("biceps"),
  ],
  lower_heavy: LOWER_HEAVY_DAY,
  lower_light: LOWER_LIGHT_DAY,
  push: [
    {
      patterns: ["push_horizontal"],
      role: "main",
      sets: [3, 4],
      main_ok: true,
    },
    { patterns: ["push_vertical"], role: "secondary", sets: [3, 3] },
    {
      patterns: ["push_horizontal"],
      role: "secondary",
      sets: [3, 3],
      other_angle_than_first: true,
    },
    {
      patterns: ["isolation_upper"],
      role: "accessory",
      sets: [3, 3],
      delt_heads: ["side"],
      extra: SHOULDER,
    },
    {
      patterns: ["isolation_upper"],
      role: "accessory",
      sets: [2, 3],
      extra: { ...ARMS, primary_muscles_any: ["triceps"] },
    },
    // Long session: a chest isolation and the trunk.
    long({
      patterns: ["isolation_upper"],
      role: "accessory",
      sets: [2, 3],
      extra: {
        isolation_groups: ["chest_back"],
        primary_muscles_any: ["chest"],
      },
    }),
    long({ patterns: ["core"], role: "accessory", sets: [2, 3] }),
    fillOne("calves"),
    fillDelt("rear"),
  ],
  pull: [
    { patterns: ["pull_vertical"], role: "main", sets: [3, 4], main_ok: true },
    { patterns: ["pull_horizontal"], role: "secondary", sets: [3, 4] },
    { patterns: ["pull_horizontal", "hinge"], role: "secondary", sets: [3, 3] },
    {
      patterns: ["isolation_upper"],
      role: "accessory",
      sets: [2, 3],
      delt_heads: ["rear"],
      extra: SHOULDER,
    },
    {
      patterns: ["isolation_upper"],
      role: "accessory",
      sets: [2, 3],
      extra: { ...ARMS, primary_muscles_any: ["biceps"] },
    },
    { patterns: ["core"], role: "accessory", sets: [2, 2], optional: true },
    // Long session: a second vertical pull and the side delts.
    long({ patterns: ["pull_vertical"], role: "secondary", sets: [2, 3] }),
    long({
      patterns: ["isolation_upper"],
      role: "accessory",
      sets: [2, 3],
      delt_heads: ["side"],
      extra: SHOULDER,
    }),
    fillOne("calves"),
    fillOne("core"),
  ],
  legs_heavy: LOWER_HEAVY_DAY,
  legs_light: LOWER_LIGHT_DAY,
  // R-F26-03, E3 3.1: four runner slots of two sets each.
  runner_strength: [
    {
      patterns: [...RUNNER_PATTERNS],
      role: "accessory",
      sets: [2, 2],
      runner_slot_type: 3,
      leg_low_medium: true,
    },
    {
      patterns: [...RUNNER_PATTERNS],
      role: "accessory",
      sets: [2, 2],
      runner_slot_type: 2,
    },
    {
      patterns: [...RUNNER_PATTERNS],
      role: "accessory",
      sets: [2, 2],
      runner_slot_type: 4,
      leg_low_medium: true,
    },
    {
      patterns: ["core", "carry"],
      role: "accessory",
      sets: [2, 2],
      runner_slot_type: 6,
      core_types: ["anti_extension", "anti_rotation"],
    },
  ],
};

/** From this session time the core place a full-body day keeps stays (`CORE_KEEP_FROM_MIN`). */
const CORE_KEEP_FULL_BODY_FROM_MIN = 45;
/**
 * The only strength day of a week that is there for running (27.12.2026,
 * live test: such a day was nearly all upper body). It stays a light leg day
 * for the runs, but starts with the legs: one leg at a time, the back of the
 * hip, calves, shin and a trunk that holds still. One press and one pull keep
 * the upper body.
 */
const RUNNER_DAY: SlotSpec[] = [
  {
    patterns: ["squat"],
    role: "main",
    sets: [3, 3],
    leg_low_medium: true,
    runner_slot_type: 3,
    fallback: {
      patterns: ["squat", "knee_extension"],
      role: "secondary",
      sets: [2, 3],
      leg_low_medium: true,
    },
  },
  {
    patterns: ["hip_extension", "hinge", "knee_flexion"],
    role: "secondary",
    sets: [2, 2],
    leg_low_medium: true,
  },
  {
    patterns: ["calves"],
    role: "accessory",
    sets: [3, 3],
    runner_slot_type: 1,
    keep_for_week_from_min: CORE_KEEP_FULL_BODY_FROM_MIN,
    fallback: { patterns: ["calves"], role: "accessory", sets: [2, 3] },
  },
  {
    patterns: ["pull_horizontal", "pull_vertical"],
    role: "secondary",
    sets: [2, 3],
  },
  { patterns: ["push_horizontal"], role: "secondary", sets: [2, 3] },
  {
    patterns: ["core"],
    role: "accessory",
    sets: [2, 3],
    core_types: ["lateral", "anti_extension", "anti_rotation"],
    keep_for_week_from_min: CORE_KEEP_FULL_BODY_FROM_MIN,
    fallback: { patterns: ["core"], role: "accessory", sets: [2, 3] },
  },
  long({
    patterns: ["calves"],
    role: "accessory",
    sets: [2, 2],
    runner_slot_type: 2,
  }),
  filler({
    patterns: ["isolation_lower"],
    role: "accessory",
    sets: [2, 2],
    extra: { primary_muscles_any: ["tibialis"] },
  }),
  filler({ patterns: ["push_vertical"], role: "secondary", sets: [2, 3] }),
  filler({
    patterns: ["pull_vertical", "pull_horizontal"],
    role: "secondary",
    sets: [2, 3],
  }),
  fillOne("core"),
  fillDelt("side"),
  fillDelt("rear"),
  fillArm("triceps"),
  fillArm("biceps"),
];

const LIGHT_TEMPLATES: ReadonlySet<SessionTemplateKey> = new Set([
  "fb_light",
  "lower_light",
  "legs_light",
  "runner_strength",
]);
const LEG_HEAVY_MAIN: ReadonlySet<Pattern> = new Set(["squat", "hinge"]);
const FULL_BODY_TEMPLATES: ReadonlySet<SessionTemplateKey> = new Set([
  "fb_a",
  "fb_b",
  "fb_c",
  "fb_light",
]);

/**
 * German session names (OR-65 W2-09e a, R-F75-14): no letter or number at
 * the end; the three heavy full-body days are named after the body part of
 * their main slot, not after an exercise: a spared knee or back can take the
 * squat or the hinge out, and the name must not promise it (tester 09.12.).
 */
const DE_NAMES: Record<SessionTemplateKey, string> = {
  fb_a: "Ganzkörper Beine vorn",
  fb_b: "Ganzkörper Beine hinten",
  fb_c: "Ganzkörper Drücken",
  fb_light: "Ganzkörper leicht",
  upper: "Oberkörper",
  lower_heavy: "Unterkörper",
  lower_light: "Unterkörper leicht",
  push: "Drücken",
  pull: "Ziehen",
  legs_heavy: "Beine",
  legs_light: "Beine leicht",
  runner_strength: "Läuferkraft",
};

const DE_WEEKDAYS: Record<IsoWeekday, string> = {
  1: "Montag",
  2: "Dienstag",
  3: "Mittwoch",
  4: "Donnerstag",
  5: "Freitag",
  6: "Samstag",
  7: "Sonntag",
};

/**
 * B-01 (W3-09c, R-F75-14): every session of the week has its own name. A
 * template name the week uses more than once takes the session's weekday
 * ("Oberkörper Montag", "Oberkörper Donnerstag"), never a letter or number,
 * so the server has nothing to number ("Oberkörper 2") and the check finds
 * no `session_names_numbered`. A name used once stays as it is. Every
 * strength session of the template has its weekday; one without keeps its
 * name (the server then decides).
 */
export function distinctSessionNames<
  T extends { name_de: string; weekday: IsoWeekday | null },
>(sessions: readonly T[]): T[] {
  const key = (name: string) => name.trim().toLowerCase();
  const count = new Map<string, number>();
  for (const s of sessions)
    count.set(key(s.name_de), (count.get(key(s.name_de)) ?? 0) + 1);
  return sessions.map((s) =>
    (count.get(key(s.name_de)) ?? 0) > 1 && s.weekday !== null
      ? { ...s, name_de: `${s.name_de} ${DE_WEEKDAYS[s.weekday]}` }
      : s,
  );
}

/* ----------------------------------------------------------------- Input/Output */

export interface SessionSlotsInput {
  session_key: string;
  template: SessionTemplateKey;
  profile: PlannerProfile;
  catalog: readonly PlannerExercise[];
  /** Resolved strength level (W2-06); null counts as beginner. */
  level: Level | null;
  /**
   * Full strength sessions of the week (23.12.2026). With fewer than three
   * the main groups need every place: no arm place is held for them.
   */
  strength_sessions?: number;
  /** Another day of the week holds the overhead press. */
  overhead_elsewhere?: boolean;
  /** Heavy leg days of the week. */
  leg_days?: number;
  /** Which of them this day is, from 0; -1 = none. */
  leg_day_no?: number;
  weekday: IsoWeekday | null;
  leg_load: LegLoadLevel;
  place: Place | null;
  wave_day: "A" | "B" | null;
  /** Inputs from W2-06/W2-04 (OR-27). */
  budget_min: number;
  combine_run_min: number | null;
  cardio_finisher_min: number | null;
  mobility_after_min: number | null;
  /** Second upper day: main and slot 2 swap planes (F26). */
  swap_pull_planes?: boolean;
  /** pull slot 3 may take a hinge only without a leg day within 48 h. */
  leg_day_within_48h?: boolean;
  /** Priority of the week (W2-06); decides when runner slots drop (R-F111-05). */
  priority?: Priority;
  /** Runner types already used this week (candidate order, R-F26-04). */
  used_runner_types?: readonly StrengthRunnerSlotType[];
  /**
   * W2-09a (A-01, A-02): sets per slot fitted to the weekly target and the
   * leg sets of the day (`fitWeekSets`); 0 leaves the slot out. Missing ids
   * keep the table value.
   */
  sets_by_slot?: Readonly<Record<string, number>>;
  /** W2-09a (A-07): slots that time shortening never drops (last slot of a weekly pattern). */
  keep_slots?: readonly string[];
  /** W2-09a (A-07): slot_id → pattern its representative should have (a weekly pattern no other slot carries). */
  prefer_patterns?: Readonly<Record<string, Pattern>>;
  /** Places whose exercise trains the hamstrings next to the glutes (Kevin 27.12.2026). */
  hamstring_places?: ReadonlySet<string>;
  /**
   * Places given to strength for running (`template-runner.ts`), by slot id.
   * An id the table does not have opens a place at the end of the session.
   */
  runner_places?: Readonly<Record<string, RunnerPlace>>;
  /**
   * Small places done in turn with another small exercise of the day, so a
   * muscle without sets of its own finds room and no other gives any.
   */
  pair_places?: ReadonlySet<string>;
  /** List the places the session could still open (`offers`). */
  with_offers?: boolean;
  /**
   * Rankings already made for this profile and catalog. `planTemplate` builds
   * a week many times while it fits the sets; a place asks for the same
   * ranking each time. One map per planning, never shared between profiles.
   */
  rank_cache?: Map<string, readonly RankedCandidate[]>;
}

export type SlotHint =
  | {
      code: "pattern_uncovered";
      data: { slot_id: string; pattern: string; suggest: string | null };
    }
  | { code: "few_candidates"; data: { slot_id: string; count: number } };

export interface SessionSlotsResult {
  session: SessionTemplate;
  notices: Array<{
    code: PlannerNoticeCode;
    data: Record<string, string | number | boolean | null>;
  }>;
  hints: SlotHint[];
  /** Time estimate of the final session (ratio/band only, OR-22). */
  time: SessionTimeEstimate;
  /** F64 steps that ran (1–8). */
  steps: number[];
  /** Step 1 ran: mobility after strength goes to its own day. */
  mobility_moved: boolean;
  /** budget_ratio above TIME_PLANNER_MAX_FOR_MINIMUM after all steps: feasibility tight (U-b-23). */
  tight: boolean;
  /** runner_strength that does not fit after dropping the core slot (U-a-16). */
  unit_dropped: boolean;
  /** Representative (first) candidate per kept slot: slot_id → exercise_id (W2-09a). */
  representatives: Record<string, string>;
  /** Slots dropped for time (F64 step 8, E6 2.13 Zeit Schritt 5), with their representative. */
  dropped: Array<{ slot: SessionSlot; exercise_id: string }>;
  /** Places of the template without sets that have a fitting exercise (`with_offers`). */
  offers: Array<{
    slot: SessionSlot;
    exercise_id: string;
    only_if_needed?: boolean;
  }>;
}

/* ----------------------------------------------------------------- Helpers */

const pickRange = (v: RirValue, beginner: boolean): number | null =>
  v === null ? null : typeof v === "number" ? v : beginner ? v[1] : v[0];
const lower = (v: number | NumberPair): number =>
  typeof v === "number" ? v : v[0];
const upper = (v: number | NumberPair): number =>
  typeof v === "number" ? v : v[1];
const isLegPattern = (p: Pattern): boolean => LEG_PATTERNS.includes(p);

function repsOf(
  profile: PlannerProfile,
  role: SlotRole,
  pattern: Pattern,
  beginner: boolean,
): [number, number] {
  const goal = profile.primary_goal;
  const row = REP_RANGES[goal] as {
    main: NumberPair;
    main_beginner?: NumberPair;
    main_upper?: NumberPair;
    secondary: NumberPair;
    accessory: NumberPair;
  };
  if (role === "main") {
    if (
      goal === "endurance_running" &&
      !isLegPattern(pattern) &&
      row.main_upper
    )
      return [...row.main_upper];
    if (beginner) return [...(row.main_beginner ?? REP_RANGE_BEGINNER)];
    return [...row.main];
  }
  // A leg curl is no heavy lift, whichever place it stands on.
  if (pattern === "knee_flexion") return [...row.accessory];
  if (beginner && role === "secondary") return [...REP_RANGE_BEGINNER];
  return [...row[role]];
}

function rirOf(
  profile: PlannerProfile,
  role: SlotRole,
  pattern: Pattern,
  beginner: boolean,
  lightLeg: boolean,
  mediumProtected: boolean,
): number {
  const row = TARGET_RIR[role];
  let rir = row.standard as number;
  if (beginner) rir = pickRange(row.beginner, true) ?? rir;
  else if (profile.primary_goal === "strength")
    rir = pickRange(row.strength, false) ?? rir;
  // U-a-23: the light-day column applies to leg exercises only.
  if (lightLeg && isLegPattern(pattern))
    rir = Math.max(rir, pickRange(row.light_leg_day, false) ?? rir);
  if (mediumProtected)
    rir = Math.max(rir, pickRange(row.protect_area, false) ?? rir);
  return Math.min(rir, PLANNER_TARGET_RIR_MAX);
}

function restOf(
  profile: PlannerProfile,
  role: SlotRole,
  pattern: Pattern,
): number {
  const row = REST_SECONDS[profile.primary_goal] as {
    main: number | NumberPair;
    main_upper?: number;
    secondary: number | NumberPair;
    accessory: number | NumberPair;
  };
  if (
    role === "main" &&
    profile.primary_goal === "endurance_running" &&
    !isLegPattern(pattern)
  )
    return row.main_upper ?? upper(row.main);
  return upper(row[role]);
}

function restFloorOf(profile: PlannerProfile, role: SlotRole): number {
  const row = REST_SECONDS[profile.primary_goal] as Record<
    string,
    number | NumberPair
  >;
  return Math.max(REST_MIN_S, lower(row[role] as number | NumberPair));
}

const holdOf = (traits: ExerciseTraits): number => {
  const [lo, hi] =
    traits.pattern === "carry" ? HOLD_SECONDS_CARRY : HOLD_SECONDS_CORE;
  const max = traits.pattern === "carry" ? HOLD_MAX_CARRY_S : HOLD_MAX_CORE_S;
  return Math.min(max, Math.max(lo, Math.min(hi, traits.hold_s ?? lo)));
};

/** Strength goal for the main lift (R-F36-06, R-F37-01). */
const strengthGoal = (p: PlannerProfile): boolean =>
  p.primary_goal === "strength";

/* ----------------------------------------------------------------- Slot building */

interface Built {
  slot: PlannedSlot;
  top: RankedCandidate;
  spec: SlotSpec;
}

/**
 * Delt heads of a shoulder focus (Kevin, 05.12.2026): the parts chosen in the
 * setup (side, rear), both when only "shoulders" was named. The shoulder
 * place of an upper day takes the first, the free isolation place the other.
 */
function deltHeadsOf(
  profile: Partial<Pick<PlannerProfile, "focus_detail">>,
  place: "shoulder" | "extra",
  template?: SessionTemplateKey,
): DeltHead[] {
  const detail = profile.focus_detail ?? [];
  const side = detail.includes("shoulders_side");
  const rear = detail.includes("shoulders_rear");
  // A full-body day has this one place only: it goes to the chosen head, and
  // to both in turn without a choice.
  if (template !== undefined && FULL_BODY_TEMPLATES.has(template)) {
    if (side !== rear) return [side ? "side" : "rear"];
    return [template === "fb_a" ? "side" : "rear"];
  }
  // One head chosen: the shoulder place takes it, the free isolation place
  // the other head, so a session never holds two lateral raises (Kevin).
  if (side && !rear) return place === "shoulder" ? ["side"] : ["rear"];
  if (rear && !side) return place === "shoulder" ? ["rear"] : ["side"];
  return place === "shoulder" ? ["side"] : ["rear"];
}

/**
 * Stresstest r2 (C): from this session time the core place an arm focus
 * adds to an upper day is kept against time; below it the main work comes first.
 */
const CORE_KEEP_FROM_MIN = 60;
/** Side and rear delt places are kept against time from this session time. */
const SMALL_KEEP_FROM_MIN = 60;

/** Specs of a template for this session, with plane swap and the 48-h rule. */
export function specsOf(
  template: SessionTemplateKey,
  options: {
    swap_pull_planes?: boolean;
    leg_day_within_48h?: boolean;
    leg_load?: LegLoadLevel;
    wave_day?: "A" | "B" | null;
    /** Full strength sessions of the week. */
    strength_sessions?: number;
    /** Another day of the week holds the overhead press. */
    overhead_elsewhere?: boolean;
    profile?: Pick<PlannerProfile, "focus_muscle_groups" | "focus_detail"> &
      Partial<
        Pick<
          PlannerProfile,
          | "protect_areas"
          | "environment"
          | "primary_goal"
          | "preferred_exercise_ids"
        >
      >;
    /** Heavy leg days of the week. */
    leg_days?: number;
    /** Which of them this day is, from 0; -1 = none. */
    leg_day_no?: number;
    priority?: Priority;
  } = {},
): SlotSpec[] {
  // A focus of the user keeps the table that carries it.
  if (
    template === "fb_light" &&
    options.priority === "running" &&
    options.strength_sessions === 1 &&
    (options.profile?.focus_muscle_groups ?? []).length === 0
  )
    return RUNNER_DAY.map((s) => ({ ...s, patterns: [...s.patterns] }));
  // E3 3.1 "/": one of both, alternating between sessions of the same kind
  // (A/B). Day B leads with the second pattern (B24: the unilateral squat and
  // the hip extension of lower_heavy slot 3 alternate between the chains).
  const swapAB = options.wave_day === "B" && template !== "upper";
  const specs = TEMPLATE_SLOTS[template].map((s) => ({
    ...s,
    patterns:
      swapAB && s.patterns.length === 2 && s.runner_slot_type === undefined
        ? [s.patterns[1]!, s.patterns[0]!]
        : [...s.patterns],
  }));
  // 05.12.2026: a shoulder focus gives the shoulder isolation place of an
  // upper day to the side delts (lateral raise), with up to four sets.
  if (
    (options.profile?.focus_muscle_groups ?? []).includes("shoulders") &&
    template === "upper"
  )
    for (const [i, spec] of specs.entries())
      if (
        spec.role === "accessory" &&
        (spec.extra?.isolation_groups ?? []).join() === "shoulder"
      )
        specs[i] = {
          ...spec,
          delt_heads: deltHeadsOf(options.profile ?? {}, "shoulder"),
          sets: [3, 4],
        };
  // Kevin 06.12.2026: without a shoulder focus the shoulder isolation place
  // of the two upper days alternates: rear delts on day A (a single upper day keeps them), side delts on day B.
  if (
    !(options.profile?.focus_muscle_groups ?? []).includes("shoulders") &&
    template === "upper"
  )
    for (const [i, spec] of specs.entries())
      if (
        spec.role === "accessory" &&
        // A place with a head of its own (the fillers) keeps it.
        spec.delt_heads === undefined &&
        (spec.extra?.isolation_groups ?? []).join() === "shoulder"
      )
        specs[i] = {
          ...spec,
          delt_heads: [options.swap_pull_planes ? "side" : "rear"],
        };
  const focusNames = options.profile?.focus_muscle_groups ?? [];
  const isoFocus = ["chest", "back", "shoulders"].some((g) =>
    focusNames.includes(g),
  );
  // 05.12.2026: a back focus by its parts. Width (pull-ups, pulldowns) gives
  // the vertical pulls of the upper day four sets and the rows three,
  // thickness (rows) the other way round; both chosen = no difference.
  // Stresstest 15: full-body days carry an arm focus too (was: upper days
  // only, so a full-body week kept its arms as they were).
  const fullBody = FULL_BODY_TEMPLATES.has(template);
  if (template === "upper" || fullBody) {
    const detail = options.profile?.focus_detail ?? [];
    // Stresstest 15: "Arme" without a part means both arms.
    const armsOnly =
      focusNames.includes("arms") &&
      !detail.includes("biceps") &&
      !detail.includes("triceps");
    // A biceps or triceps focus gives the free arms place of the upper day
    // that arm (both chosen: one on each upper day), with up to four sets.
    const biceps = armsOnly || detail.includes("biceps");
    const triceps = armsOnly || detail.includes("triceps");
    if (biceps || triceps) {
      const second = fullBody
        ? template === "fb_b" || template === "fb_c"
        : options.swap_pull_planes === true;
      const muscle =
        biceps && triceps
          ? second
            ? "triceps"
            : "biceps"
          : biceps
            ? "biceps"
            : "triceps";
      const armsSpec = (extra: SlotFilterExtra | undefined): SlotSpec => ({
        patterns: ["isolation_upper"],
        role: "accessory",
        sets: [3, 4],
        extra: { ...extra, primary_muscles_any: [muscle] },
      });
      const armIdx = specs.findIndex(isArmsSlot);
      const replaced = armIdx >= 0 ? specs[armIdx]! : null;
      // The free arms place belongs to the isolation of another focus
      // (fly, rear delt): then the arm gets a place of its own.
      // Stresstest r2 (C): a place that leads with the core stays the core's
      // (the arm focus took the week's only core place); the arm gets a
      // place of its own. Without a fitting arm exercise the arm place is
      // not created, or the place it replaced comes back.
      // Stresstest r3: also next to a chest, back or shoulder focus, whose
      // isolation would take it and leave the week without any core.
      const coreLed = replaced !== null && replaced.patterns[0] === "core";
      if (replaced !== null && !isoFocus && !coreLed)
        specs[armIdx] = { ...armsSpec(replaced.extra), fallback: replaced };
      else {
        if (coreLed) {
          const { extra: _extra, ...core } = replaced;
          specs[armIdx] = {
            ...core,
            patterns: ["core"],
            keep_for_week_from_min: CORE_KEEP_FULL_BODY_FROM_MIN,
          };
        }
        specs.push({ ...armsSpec(ARMS), fallback: null });
      }
      // Stresstest r2 (C): the arm focus turns a week into upper/lower days,
      // whose upper days have no core place: the first upper day gets one.
      if (
        template === "upper" &&
        !options.swap_pull_planes &&
        // A core place of a long session does not count: time drops it first.
        !specs.some(
          (sp) => sp.patterns.includes("core") && sp.from_min === undefined,
        )
      )
        specs.push({
          patterns: ["core"],
          role: "accessory",
          sets: [2, 3],
          fallback: null,
          keep_for_week_from_min: CORE_KEEP_FROM_MIN,
        });
    }
  }
  // 05.12.2026: a core focus gives every strength day a core place with up to
  // four sets: it replaces the arm isolation place of an upper or full-body
  // day, and comes after the last place of a leg day. The second upper day
  // trains the other core types (flexion, lateral), so the core is varied.
  if ((options.profile?.focus_muscle_groups ?? []).includes("core")) {
    const types: CoreType[] = options.swap_pull_planes
      ? ["flexion", "lateral", "anti_rotation"]
      : ["anti_extension", "anti_rotation", "flexion"];
    const coreSpec: SlotSpec = {
      patterns: ["core"],
      role: "accessory",
      sets: [2, 3],
      core_types: types,
    };
    const armIdx = specs.findIndex(isArmsSlot);
    const armsDetail = (options.profile?.focus_detail ?? []).some(
      (d) => d === "biceps" || d === "triceps",
    );
    const hasCore = specs.some((sp) => sp.patterns[0] === "core");
    // The arms place goes to the core only when no other focus wants it.
    if (armIdx >= 0 && !isoFocus && !armsDetail) specs[armIdx] = coreSpec;
    else if (hasCore)
      specs[specs.findIndex((sp) => sp.patterns[0] === "core")] = coreSpec;
    else specs.push(coreSpec);
  }
  // 05.12.2026: the leg place of the light full-body day follows the chosen
  // leg focus (front chain, calves, back chain); without it the place
  // would fall to the hip extension and the front legs would get nothing.
  // 25.12.2026: with a hinge day in the week the light day trains the front
  // thigh; one or two days keep every leg movement open.
  if (template === "fb_light" && (options.strength_sessions ?? 0) >= 3)
    for (const [i, spec] of specs.entries())
      if (spec.leg_low_medium && spec.patterns.length > 2)
        specs[i] = { ...spec, patterns: [...LIGHT_DAY_LEGS] };
  // One single day needs its hip hinge more than a curl.
  if (template === "fb_a" && options.strength_sessions === 1)
    specs[3] = { ...specs[3]!, patterns: ["hinge", "hip_extension"] };
  else if (template === "fb_a" && focusNames.includes("glutes"))
    specs[3] = { ...specs[3]!, patterns: ["hip_extension", "knee_flexion"] };
  // Without a focus the free places of a full-body week share the small
  // muscles: side delts on the first day, arms on the light one.
  if (focusNames.length === 0)
    for (const [i, spec] of specs.entries())
      if (
        spec.extra?.isolation_groups?.join() === "shoulder,arms" &&
        (template === "fb_a" || template === "fb_light")
      )
        specs[i] = {
          ...spec,
          extra: template === "fb_a" ? SHOULDER : ARMS,
          ...(template === "fb_a" ? { delt_heads: ["side"] } : {}),
          ...(template === "fb_a" && (options.strength_sessions ?? 0) >= 3
            ? { keep_for_week_from_min: SMALL_KEEP_FROM_MIN }
            : {}),
          fallback: spec,
        };
  // A back focus on a full-body day is one more row or pulldown, no shrug
  // (25.12.2026: the week had fewer rows with the focus than without it).
  if (fullBody && focusNames.length === 1 && focusNames[0] === "back") {
    const at = specs.findIndex(
      (sp) =>
        sp.role === "accessory" &&
        sp.from_min === undefined &&
        (sp.patterns.includes("isolation_upper") || sp.patterns[0] === "core"),
    );
    if (at >= 0)
      specs[at] = {
        patterns: [template === "fb_a" ? "pull_vertical" : "pull_horizontal"],
        role: "secondary",
        sets: [3, 4],
        fallback: specs[at]!,
      };
  }
  // Two heavy full-body days have no light leg place for a calves focus.
  if (
    focusNames.includes("calves") &&
    (options.strength_sessions ?? 3) <= 2 &&
    (template === "fb_a" || template === "fb_b")
  ) {
    const at = specs.findIndex(
      (sp) =>
        sp.role === "accessory" &&
        sp.from_min === undefined &&
        !sp.patterns.includes("calves"),
    );
    const calves: SlotSpec = {
      patterns: ["calves"],
      role: "accessory",
      sets: [3, 4],
      keep_for_week_from_min: 0,
    };
    if (at >= 0) specs[at] = calves;
  }
  if (!(options.profile?.protect_areas ?? []).includes("hip"))
    for (const [i, spec] of specs.entries())
      if (spec.extra?.primary_muscles_any?.join() === "abductors")
        specs[i] = { ...spec, only_if_needed: true };
  // Deadlifts from the floor once a week: the other hinge day is a lighter
  // hinge (expert review 25.12.2026). With the goal strength the second leg
  // day leads with the deadlift, which came tired after the squat before.
  const strengthGoal = options.profile?.primary_goal === "strength";
  const legDay = template === "lower_heavy" || template === "legs_heavy";
  // Two leg days may come from two templates (lower and legs), each its first.
  const secondLegDay =
    options.wave_day === "B" || (legDay && (options.leg_day_no ?? 0) > 0);
  if (
    !(options.profile?.preferred_exercise_ids ?? []).some((id) =>
      FLOOR_DEADLIFTS.includes(id),
    ) &&
    (strengthGoal && legDay
      ? !secondLegDay && (options.leg_days ?? 1) > 1
      : secondLegDay)
  )
    for (const [i, spec] of specs.entries())
      if (spec.patterns[0] === "hinge")
        specs[i] = {
          ...spec,
          extra: { ...spec.extra, exclude_ids: [...FLOOR_DEADLIFTS] },
        };
  if (strengthGoal && legDay && secondLegDay) {
    specs[0] = { ...specs[0]!, patterns: ["hinge"] };
    specs[1] = { ...specs[1]!, patterns: ["squat"] };
  }
  // A lower back to protect: hip thrust or pull through before a hinge.
  if ((options.profile?.protect_areas ?? []).includes("lower_back"))
    for (const [i, spec] of specs.entries())
      if (spec.patterns.join() === "hinge")
        specs[i] = {
          ...spec,
          patterns: ["hip_extension", "hinge"],
          // In a gym with weight: a bridge without any is no lift next to a
          // loaded leg press; the hip thrust loads the back only medium.
          ...(spec.role === "main" && options.profile?.environment === "gym"
            ? {
                extra: {
                  ...spec.extra,
                  exclude_ids: ["elevated-single-leg-bridge"],
                },
              }
            : {}),
        };
  // A protected back or hip: the trunk place that holds still stays in every
  // week (expert review 25.12.2026: sparing alone builds nothing up).
  if (
    template === "fb_b" &&
    (options.profile?.protect_areas ?? []).some(
      (a) => a === "lower_back" || a === "hip",
    )
  ) {
    const at = specs.findIndex((sp) => sp.patterns[0] === "core");
    if (at >= 0)
      specs[at] = {
        patterns: ["core"],
        role: "accessory",
        sets: [2, 3],
        core_types: ["anti_extension", "anti_rotation", "lateral"],
        fallback: specs[at]!,
        keep_for_week_from_min: 30,
      };
  }
  // Kevin 25.12.2026: side and rear delts get their own exercise in a week of
  // three days or more; the presses and rows do not stand in for them. One
  // overhead press a week is enough for the front, so the second one makes
  // room.
  if (
    (options.strength_sessions ?? 0) >= 3 &&
    !focusNames.includes("shoulders") &&
    (template === "upper" || template === "fb_light")
  ) {
    const headOf = (head: DeltHead, sets: [number, number]): SlotSpec => ({
      patterns: ["isolation_upper"],
      role: "accessory",
      sets,
      extra: SHOULDER,
      delt_heads: [head],
      keep_for_week_from_min: SMALL_KEEP_FROM_MIN,
    });
    const press = specs.findIndex((sp) => sp.patterns[0] === "push_vertical");
    // A shoulder to protect gets no overhead press on these days either.
    const second =
      press >= 0 &&
      (options.overhead_elsewhere === true ||
        (options.profile?.protect_areas ?? []).includes("shoulder"));
    if (template === "upper") {
      const own = specs.findIndex(
        (sp) => sp.extra === SHOULDER && sp.from_min === undefined,
      );
      if (own >= 0)
        specs[own] = {
          ...specs[own]!,
          ...(second ? { delt_heads: ["rear"] } : {}),
          keep_for_week_from_min: SMALL_KEEP_FROM_MIN,
        };
    }
    if (second)
      specs[press] = {
        ...headOf(template === "upper" ? "side" : "rear", [2, 3]),
        fallback: specs[press]!,
      };
  }
  if (template === "fb_light") {
    const legFocus = options.profile?.focus_muscle_groups ?? [];
    const legPatterns: Pattern[] | null = legFocus.includes("calves")
      ? ["calves"]
      : legFocus.includes("legs_front")
        ? ["squat", "knee_extension"]
        : legFocus.some((g) => g === "legs_back" || g === "glutes")
          ? ["hip_extension", "knee_flexion"]
          : null;
    if (legPatterns)
      for (const [i, spec] of specs.entries())
        if (spec.leg_low_medium && spec.patterns.length > 2)
          specs[i] = { ...spec, patterns: legPatterns };
    // Rows or pulls first, as the back focus chose (width = vertical).
    const detail = options.profile?.focus_detail ?? [];
    const width = detail.includes("back_width");
    if (width !== detail.includes("back_thickness"))
      for (const [i, spec] of specs.entries())
        if (
          spec.patterns.length === 2 &&
          spec.patterns.includes("pull_vertical") &&
          spec.patterns.includes("pull_horizontal")
        )
          specs[i] = {
            ...spec,
            patterns: width
              ? ["pull_vertical", "pull_horizontal"]
              : ["pull_horizontal", "pull_vertical"],
          };
  }
  // Stresstest 15: a calves focus gives the calves place of a leg day up to
  // four sets, and a full-body day without one gets a calves place (was:
  // only the light full-body day changed, so most weeks stayed the same).
  if (focusNames.includes("calves")) {
    const calfIdx = specs.findIndex((sp) => sp.patterns.join() === "calves");
    // A calves place of a long session becomes a place of every session.
    if (calfIdx >= 0) {
      const { from_min: _long, ...calves } = specs[calfIdx]!;
      specs[calfIdx] = { ...calves, sets: [3, 4] };
    } else if (fullBody)
      specs.push({ patterns: ["calves"], role: "accessory", sets: [2, 3] });
  }
  // 05.12.2026: a focus on the back of the legs or the glutes leads the
  // "squat or hip extension" place of a heavy leg day with the hip extension.
  const backFocus = (options.profile?.focus_muscle_groups ?? []).some(
    (g) => g === "legs_back" || g === "glutes",
  );
  if (backFocus && (template === "lower_heavy" || template === "legs_heavy"))
    for (const [i, spec] of specs.entries())
      if (
        spec.patterns.length === 2 &&
        spec.patterns.includes("hip_extension") &&
        spec.patterns.includes("squat")
      )
        specs[i] = { ...spec, patterns: ["hip_extension", "squat"] };
  if (template === "upper") {
    // E3 3.1: slot 4 is the other plane of slot 2; day 2 swaps the planes.
    const first: Pattern = options.swap_pull_planes
      ? "pull_vertical"
      : "pull_horizontal";
    const second: Pattern =
      first === "pull_horizontal" ? "pull_vertical" : "pull_horizontal";
    specs[1] = { ...(specs[1] as SlotSpec), patterns: [first, second] };
    specs[3] = { ...(specs[3] as SlotSpec), patterns: [second, first] };
    // 05.12.2026: a back focus by its parts, after the planes are swapped
    // (the first pattern of a place decides). Width (pull-ups, pulldowns)
    // gives the vertical pulls four sets and the rows three, thickness the
    // other way round; both chosen = no difference.
    const backDetail = options.profile?.focus_detail ?? [];
    const width = backDetail.includes("back_width");
    if (width !== backDetail.includes("back_thickness"))
      for (const i of [1, 3]) {
        const spec = specs[i]!;
        const vertical = spec.patterns[0] === "pull_vertical";
        specs[i] = { ...spec, sets: vertical === width ? [4, 4] : [3, 3] };
      }
  }
  // A-06 (W2-09a): a hinge makes a pull day a leg day (F27); on a K-0 day
  // (the pull family is always K-0) slot 3 stays a row, so no hard run next
  // to it meets hidden heavy legs (R-F50-01, R-F80-07).
  if (
    template === "pull" &&
    (options.leg_day_within_48h || (options.leg_load ?? "none") === "none")
  ) {
    specs[2] = { ...(specs[2] as SlotSpec), patterns: ["pull_horizontal"] };
  }
  return specs;
}

function slotOf(
  input: SessionSlotsInput,
  spec: SlotSpec,
  index: number,
  firstAngleSlot: string | null,
): PlannedSlot {
  const { profile, template } = input;
  const beginner = (input.level ?? "beginner") === "beginner";
  const light = LIGHT_TEMPLATES.has(template) || input.leg_load === "light";
  const protectedAreas = protectedAreasOf(profile);
  const [smin, smax] = spec.sets;
  // R-F26-02: beginners one set less per slot, at least 2.
  const setsMin = beginner ? Math.max(2, smin - 1) : smin;
  const setsMax = beginner ? Math.max(2, smax - 1) : smax;
  const pattern = spec.patterns[0] as Pattern;
  const reps = repsOf(profile, spec.role, pattern, beginner);
  const holdAllowed = spec.role === "accessory";
  return {
    slot_id: spec.slot_id ?? slotIdOf(input, index),
    required: spec.role !== "accessory",
    optional: spec.role === "accessory",
    pattern,
    role: spec.role,
    sets_min: setsMin,
    sets_max: setsMax,
    sets_target: setsMax,
    reps_min: reps[0],
    reps_max: reps[1],
    target_seconds: null,
    target_rir: rirOf(profile, spec.role, pattern, beginner, light, false),
    rest_s: restOf(profile, spec.role, pattern),
    set_scheme: "straight",
    warmup_sets: 0,
    leg_damage_max: light ? "medium" : "high",
    runner_slot_type: spec.runner_slot_type ?? null,
    filter: {
      patterns: [...spec.patterns],
      roles_ok:
        spec.role === "main"
          ? ["main"]
          : spec.role === "secondary"
            ? ["main", "secondary"]
            : ["main", "secondary", "accessory"],
      core_types: spec.core_types ? [...spec.core_types] : null,
      delt_heads: spec.delt_heads ? [...spec.delt_heads] : null,
      push_angle_differs_from: spec.other_angle_than_first
        ? firstAngleSlot
        : null,
      measure: holdAllowed ? null : "reps",
      exclude_high_area: protectedAreas,
      exclude_jumps_and_fast_lifts: protectedAreas.some((a) =>
        NO_JUMP_AREAS.includes(a),
      ),
      place: input.place,
      unilateral: null,
      main_ok: spec.main_ok === true ? true : null,
      level_max: input.level ?? "beginner",
      ...(spec.leg_low_medium
        ? { leg_damage_in: ["low", "medium"] as LegDamage[] }
        : {}),
      ...(spec.extra ?? {}),
    },
    superset_with: null,
  };
}

/** Ranked candidates of a slot, honouring "other angle than slot 1". */
function rankedFor(
  slot: PlannedSlot,
  input: SessionSlotsInput,
  firstTop: ExerciseTraits | null,
  usedIds: ReadonlySet<string> = new Set(),
): Built["top"][] {
  const used = input.used_runner_types ?? [];
  // Everything of the place `rankedCandidates` reads; profile and catalog are
  // the same for the whole map.
  const key = JSON.stringify([
    slot.slot_id,
    slot.role,
    slot.filter,
    slot.leg_damage_max,
    slot.runner_slot_type,
    slot.reps_max ?? slot.reps_min,
    used,
  ]);
  let all = input.rank_cache?.get(key);
  if (all === undefined) {
    all = rankedCandidates(slot, input.profile, input.catalog, used);
    input.rank_cache?.set(key, all);
  }
  // W2-09a: an exercise represents one slot of the session; a later slot
  // takes the next candidate (two pull slots are not the same pull-up).
  // Stresstest r2 (D): a place whose every candidate already leads another
  // place of the session has no choice of its own and falls away (was: the
  // same exercise twice, a proposal the check then refused).
  let ranked = all.filter((c) => !usedIds.has(c.exercise.exercise_id));
  // The slot's filter keeps only that pattern, so every later candidate
  // list (candidatesFor) agrees with the representative.
  const wanted = input.prefer_patterns?.[slot.slot_id];
  if (wanted && ranked.some((c) => c.traits.pattern === wanted)) {
    ranked = ranked.filter((c) => c.traits.pattern === wanted);
    slot.filter.patterns = [wanted];
  }
  const both = (c: RankedCandidate) =>
    c.exercise.primary_muscles.includes("hamstrings") &&
    c.exercise.primary_muscles.includes("glutes");
  if (input.hamstring_places?.has(slot.slot_id) && ranked.some(both)) {
    ranked = ranked.filter(both);
    slot.filter.primary_muscles_any = ["hamstrings"];
    // A cable or machine loads like the thrust did, a band only without them.
    const banded = (c: RankedCandidate) =>
      c.exercise.needs.includes("resistance_bands");
    ranked = [...ranked.filter((c) => !banded(c)), ...ranked.filter(banded)];
    // Two legs at once: one leg at a time takes twice the time of a thrust.
    if (ranked.some((c) => !c.traits.unilateral)) {
      ranked = ranked.filter((c) => !c.traits.unilateral);
      slot.filter.unilateral = false;
    }
  }
  if (slot.filter.push_angle_differs_from === null || firstTop === null)
    return ranked;
  return ranked.filter((c) => c.traits.push_angle !== firstTop.push_angle);
}

/** Equipment that only carries the body (as the check counts bodyweight, U-a-22). */
const BODY_ONLY_NEEDS: ReadonlySet<string> = new Set([
  "pull_up_bar",
  "dip_bars",
  "bench",
  "box",
]);

/** Large movements a body alone loads too little for six to ten repetitions. */
const UNLOADED_REPS_PATTERNS: ReadonlySet<Pattern> = new Set([
  "squat",
  "hinge",
  "hip_extension",
  "push_horizontal",
]);
/** Single-leg squats and archer push-ups are hard enough as they are. */
const levelIsOpen = (exercise: PlannerExercise): boolean =>
  exercise.level !== "advanced";

/**
 * 25.12.2026: six to ten lunges or push-ups without weight are no work for
 * someone with a year of training; more repetitions are (R-F39). True when
 * such an exercise, planned up to `repsMax`, takes `UNLOADED_REPS` instead.
 * The caller asks only for users who are no beginners.
 */
export const takesUnloadedReps = (
  exercise: PlannerExercise,
  pattern: Pattern | null,
  repsMax: number | null,
): boolean =>
  repsMax !== null &&
  repsMax < UNLOADED_REPS[1] &&
  pattern !== null &&
  UNLOADED_REPS_PATTERNS.has(pattern) &&
  levelIsOpen(exercise) &&
  exercise.needs.every((need) => need === "bench" || need === "box");

/** Sets values that depend on the representative (first) candidate. */
function finishSlot(input: SessionSlotsInput, b: Built): void {
  const { profile } = input;
  const { slot, top } = b;
  const beginner = (input.level ?? "beginner") === "beginner";
  const protectedAreas = protectedAreasOf(profile);
  const medium = protectedAreas.some(
    (a) => top.traits.area_load[a]?.level === "medium",
  );
  const lightLeg = slot.leg_damage_max !== "high";
  // A-05 (W2-09a): F27 asks RIR >= 3 of every exercise with a leg muscle in
  // `primary_muscles` on a light day, whatever its pattern (runner slot 4:
  // abductors as isolation_lower).
  const legMuscle = top.exercise.primary_muscles.some((m) =>
    (LEG_MUSCLES as readonly string[]).includes(m),
  );
  if (top.traits.measure === "seconds") {
    // U-b-42: hold row, no reps, no RIR target.
    slot.reps_min = null;
    slot.reps_max = null;
    slot.target_rir = null;
    slot.target_seconds = holdOf(top.traits);
  } else {
    slot.target_rir = rirOf(
      profile,
      slot.role,
      top.traits.pattern,
      beginner,
      lightLeg,
      medium,
    );
    if (lightLeg && legMuscle)
      slot.target_rir = Math.min(
        Math.max(slot.target_rir, LIGHT_LEG_RIR_MIN),
        PLANNER_TARGET_RIR_MAX,
      );
    // R-F72-03: medium load in a protected area needs reps >= 8.
    if (
      medium &&
      slot.reps_min !== null &&
      slot.reps_max !== null &&
      slot.reps_min < PROTECT_AREA_MEDIUM_REPS_MIN
    ) {
      const width = slot.reps_max - slot.reps_min;
      slot.reps_min = PROTECT_AREA_MEDIUM_REPS_MIN;
      slot.reps_max = PROTECT_AREA_MEDIUM_REPS_MIN + width;
    }
    if (
      !beginner &&
      slot.reps_min !== null &&
      takesUnloadedReps(top.exercise, top.traits.pattern, slot.reps_max)
    )
      [slot.reps_min, slot.reps_max] = UNLOADED_REPS;
    // OR-65 W2-09e (f), R-F80-10, U-a-22: a bodyweight exercise (nothing
    // but bar, dip bars, bench or box) progresses by repetitions, so its
    // range is at least REP_WIDTH_BODYWEIGHT[0] wide (at most [1]). It
    // widens around its middle (the time model counts the middle), never
    // below 1 or the protected-area floor (R-F72-03).
    if (
      slot.reps_min !== null &&
      slot.reps_max !== null &&
      top.exercise.needs.every((need) => BODY_ONLY_NEEDS.has(need))
    ) {
      const [lo, hi] = REP_WIDTH_BODYWEIGHT;
      const width = slot.reps_max - slot.reps_min;
      if (width < lo) {
        const floor = medium ? PROTECT_AREA_MEDIUM_REPS_MIN : 1;
        const min = Math.max(
          floor,
          Math.min(slot.reps_min, slot.reps_min - Math.ceil((lo - width) / 2)),
        );
        slot.reps_max = Math.max(slot.reps_max, min + lo);
        slot.reps_min = min;
      } else if (width > hi) slot.reps_max = slot.reps_min + hi;
    }
  }
  // Jumps: few and fresh, never near failure.
  if (top.traits.plyo !== null) {
    const [lo, hi] =
      JUMP_REPS[top.traits.plyo.contact_class === "low" ? "low" : "high"];
    slot.reps_min = lo;
    slot.reps_max = hi;
    slot.target_rir = TARGET_RIR.power_plyo.standard;
  }
  // R-F36-03: leg compound with high leg damage rests 30 s longer.
  if (
    top.traits.compound &&
    top.traits.leg_damage === "high" &&
    isLegPattern(top.traits.pattern)
  )
    slot.rest_s += REST_BONUS_HIGH_DAMAGE_LEG_S;
  if (slot.role === "main") {
    const heavy = (slot.reps_max ?? 99) <= 6;
    slot.warmup_sets = heavy ? HEAVY_RAMP.length : MODERATE_RAMP.length;
    // R-F37-01..04, U-a-26.
    const strengthMain =
      strengthGoal(profile) ||
      (profile.primary_goal === "muscle_gain" &&
        profile.secondary_goals.includes("strength"));
    if (
      strengthMain &&
      !beginner &&
      heavy &&
      input.wave_day !== "B" &&
      !lightLeg &&
      !medium &&
      top.exercise.needs.length > 0
    )
      slot.set_scheme = "top_backoff";
  }
  if (input.template === "runner_strength" && slot.slot_id.endsWith("-1"))
    slot.warmup_sets = 1;
}

/* ----------------------------------------------------------------- Time */

function timeInput(
  input: SessionSlotsInput,
  built: Built[],
  generalWarmup: number,
  cardio: number | null,
  mobility: number | null,
): SessionTimeInput {
  const groups = new Map<string, number>();
  let next = 1;
  for (const b of built) {
    const partner = b.slot.superset_with;
    if (partner === null) continue;
    const key = [b.slot.slot_id, partner].sort().join("|");
    if (!groups.has(key)) groups.set(key, next++);
  }
  const main = built.find((b) => b.slot.role === "main");
  return {
    items: built.map((b, i) => ({
      plan_item_id: b.slot.slot_id,
      traits: b.top.traits,
      role: b.slot.role,
      sets: b.slot.sets_target,
      reps_min: b.slot.reps_min,
      reps_max: b.slot.reps_max,
      target_seconds: b.slot.target_seconds,
      rest_seconds: b.slot.rest_s,
      superset_group:
        b.slot.superset_with === null
          ? null
          : (groups.get(
              [b.slot.slot_id, b.slot.superset_with].sort().join("|"),
            ) ?? null),
      exercise_order: i + 1,
    })),
    warmup_sets_main: main
      ? main.slot.warmup_sets
      : input.template === "runner_strength"
        ? 1
        : 0,
    general_warmup_min: generalWarmup,
    cardio_finisher_min: cardio,
    mobility_after_min: mobility,
    combine_run_min: input.combine_run_min,
    budget_min: input.budget_min,
  };
}

/**
 * Isolation filter of an upper focus group (B18, W2-09a): chest first (one
 * compound slot per upper day), then back, then shoulders.
 */
function focusIsolationOf(profile: PlannerProfile): SlotFilterExtra | null {
  // 05.12.2026: shoulders first. Chest and back get plenty from their
  // compound lifts; the shoulders need isolation (see focusDeltOf).
  const order = ["shoulders", "chest", "back"];
  for (const g of order.filter((x) =>
    profile.focus_muscle_groups.includes(x),
  )) {
    if (g === "chest")
      return {
        isolation_groups: ["chest_back"],
        primary_muscles_any: ["chest"],
      };
    if (g === "back") {
      // Width comes from the lats (straight-arm pulldown, pullover); shrugs
      // train the neck side of the traps and add none.
      const detail = profile.focus_detail ?? [];
      const width =
        detail.includes("back_width") && !detail.includes("back_thickness");
      return {
        isolation_groups: ["chest_back"],
        primary_muscles_any: width ? ["lats"] : ["lats", "upper_back", "traps"],
      };
    }
    if (g === "shoulders") return { isolation_groups: ["shoulder"] };
  }
  return null;
}

/** A free arms slot (not the triceps/biceps slot of push/pull). */
const isArmsSlot = (spec: SlotSpec): boolean =>
  spec.role === "accessory" &&
  spec.patterns.includes("isolation_upper") &&
  (spec.extra?.isolation_groups ?? []).includes("arms") &&
  !spec.extra?.primary_muscles_any;

const isFocus = (profile: PlannerProfile, top: Built["top"]): boolean =>
  profile.focus_muscle_groups.includes(top.exercise.muscle_group);

/** Antagonist pairs for F64 step 4. */
function antagonists(a: Pattern, b: Pattern): boolean {
  const push = (p: Pattern) => p === "push_horizontal" || p === "push_vertical";
  const pull = (p: Pattern) => p === "pull_horizontal" || p === "pull_vertical";
  if ((push(a) && pull(b)) || (pull(a) && push(b))) return true;
  const knee = new Set<Pattern>(["knee_extension", "knee_flexion"]);
  return knee.has(a) && knee.has(b) && a !== b;
}

/**
 * Two exercises that share no muscle: one rests while the other works. Both
 * small; with `lift` the first may be a big one next to the main lift.
 */
function canTakeTurns(a: Built, b: Built, lift = false): boolean {
  const free = (x: Built) =>
    x.slot.superset_with === null &&
    !x.top.traits.long_setup &&
    x.top.traits.plyo === null;
  const small = (x: Built) =>
    free(x) &&
    x.slot.role === "accessory" &&
    (!x.top.traits.compound || x.slot.pattern === "core");
  const muscles = (x: Built) => [
    ...x.top.exercise.primary_muscles,
    ...x.top.exercise.secondary_muscles,
  ];
  const other = new Set(muscles(b));
  const first = lift ? free(a) && a.slot.role === "secondary" : small(a);
  return first && small(b) && !muscles(a).some((m) => other.has(m));
}

/** The rows of the session with the places given to running. */
function withRunnerPlaces(
  specs: SlotSpec[],
  input: SessionSlotsInput,
): SlotSpec[] {
  if (input.runner_places === undefined) return specs;
  const out = [...specs];
  for (const [id, place] of Object.entries(input.runner_places)) {
    if (!id.startsWith(`${input.session_key}-`)) continue;
    const own = specs.findIndex((_, i) => slotIdOf(input, i) === id);
    const at = own >= 0 ? own : out.length;
    if (own >= 0) {
      out[at] = runnerSpec(place, specs[at]);
    } else out.push({ ...runnerSpec(place), slot_id: id });
  }
  return out;
}

/** What takes a beginner's place whose own movement is too hard so far. */
const EASIER_MOVEMENT: Partial<Record<Pattern, Pattern>> = {
  push_vertical: "push_horizontal",
  pull_vertical: "pull_horizontal",
  hinge: "hip_extension",
};

/* ----------------------------------------------------------------- Main entry */

const slotIdOf = (input: { session_key: string }, index: number): string =>
  `${input.session_key}-${index + 1}`;

/**
 * Builds one session from its template. Slots without candidates drop out
 * (`slot_dropped_no_candidate`, hint `pattern_uncovered`); 1–2 candidates give
 * the hint `few_candidates` (E3 3.3). Then F64 runs until `budget_ratio`
 * reaches TIME_PLANNER_TARGET; compounds go (step 8) only while the ratio is
 * above TIME_PLANNER_MAX_FOR_MINIMUM (U-b-23).
 */
export function sessionSlots(input: SessionSlotsInput): SessionSlotsResult {
  const { profile, template } = input;
  const notices: SessionSlotsResult["notices"] = [];
  const hints: SlotHint[] = [];
  const specs = withRunnerPlaces(specsOf(template, input), input);
  let built: Built[] = [];
  let firstTop: ExerciseTraits | null = null;
  let preferredMains = 0;
  const focusIso = focusIsolationOf(profile);
  let focusSlotUsed = false;
  // Kevin 23.12.2026: the compound places of a long session come in from
  // LONG_COMPOUND_FROM_MIN for experienced users; time then takes isolation
  // without focus before them (below).
  const compoundEarly = (spec: SlotSpec) =>
    spec.from_min === LONG_SESSION_FROM_MIN &&
    spec.role === "secondary" &&
    (input.level ?? "beginner") !== "beginner" &&
    input.budget_min >= LONG_COMPOUND_FROM_MIN;
  specs.forEach((plainSpec, index) => {
    // Kevin 09.12.2026: a long-session place only in a long session.
    if (
      plainSpec.from_min !== undefined &&
      input.budget_min < plainSpec.from_min &&
      !compoundEarly(plainSpec) &&
      !(
        (input.sets_by_slot?.[plainSpec.slot_id ?? slotIdOf(input, index)] ??
          0) > 0
      )
    )
      return;
    let spec = plainSpec;
    let slot = slotOf(input, spec, index, built[0]?.slot.slot_id ?? null);
    const usedIds = new Set(built.map((b) => b.top.exercise.exercise_id));
    let ranked = rankedFor(slot, input, firstTop, usedIds);
    // A second press of the day takes another angle than the presses the
    // day already has (flat and incline, not flat bench twice), where the
    // place has such an exercise.
    if (
      plainSpec.from_min === LONG_SESSION_FROM_MIN &&
      plainSpec.other_angle_than_first
    ) {
      const angles = new Set(
        built
          .filter((b) => b.top.traits.pattern === "push_horizontal")
          .map((b) => b.top.traits.push_angle),
      );
      const other = ranked.filter((c) => !angles.has(c.traits.push_angle));
      if (other.length > 0) ranked = other;
    }
    // B18 (W2-09a, R-F20-01, R-F80-06): an upper focus group takes the arms
    // slot of the session as its own isolation slot ("other": fly, pullover),
    // so the focus gets more than the slot table's one compound slot.
    if (focusIso && !focusSlotUsed && isArmsSlot(plainSpec)) {
      const focusSpec: SlotSpec = {
        ...plainSpec,
        patterns: ["isolation_upper"],
        extra: focusIso,
        // A shoulder focus takes the rear delts here (reverse fly, face
        // pull); the shoulder slot takes the side delts (lateral raise).
        ...(profile.focus_muscle_groups.includes("shoulders")
          ? { delt_heads: deltHeadsOf(profile, "extra", template) }
          : {}),
      };
      const focusSlot = slotOf(
        input,
        focusSpec,
        index,
        built[0]?.slot.slot_id ?? null,
      );
      const focusRanked = rankedFor(focusSlot, input, firstTop, usedIds);
      if (focusRanked.length > 0) {
        spec = focusSpec;
        slot = focusSlot;
        ranked = focusRanked;
        focusSlotUsed = true;
      }
    }
    // R-F31-04: at most one preferred exercise as main per session.
    if (slot.role === "main" && preferredMains >= PREFERRED_MAIN_PER_SESSION)
      ranked = [
        ...ranked.filter((c) => !c.preferred),
        ...ranked.filter((c) => c.preferred),
      ];
    // Every exercise of the movement is too hard for this beginner (pike
    // push-ups, pull-ups): the neighbouring movement keeps the place.
    const near = EASIER_MOVEMENT[spec.patterns[0]!];
    if (
      ranked.length === 0 &&
      spec.patterns.length === 1 &&
      near !== undefined &&
      // Without free weights no machine bends the hip: a hip extension does.
      (profile.machines_only === true ||
        onlyTooHard(slot, profile, input.catalog))
    ) {
      const nearSpec = { ...spec, patterns: [near] };
      const nearSlot = slotOf(
        input,
        nearSpec,
        index,
        built[0]?.slot.slot_id ?? null,
      );
      const nearRanked = rankedFor(nearSlot, input, firstTop, usedIds);
      if (nearRanked.length > 0) {
        spec = nearSpec;
        slot = nearSlot;
        ranked = nearRanked;
      }
    }
    // Stresstest r2 (C): a focus place without a fitting exercise.
    if (ranked.length === 0 && plainSpec.fallback === null) return;
    if (ranked.length === 0 && plainSpec.fallback) {
      spec = plainSpec.fallback;
      slot = slotOf(input, spec, index, built[0]?.slot.slot_id ?? null);
      ranked = rankedFor(slot, input, firstTop, usedIds);
    }
    const top = ranked[0];
    if (!top) {
      notices.push({
        code: "slot_dropped_no_candidate",
        data: { slot_id: slot.slot_id, pattern: slot.pattern },
      });
      hints.push({
        code: "pattern_uncovered",
        data: {
          slot_id: slot.slot_id,
          pattern: slot.pattern,
          suggest: slot.pattern.startsWith("pull_") ? "band_or_bar" : null,
        },
      });
      return;
    }
    if (ranked.length < FEW_CANDIDATES_BELOW)
      hints.push({
        code: "few_candidates",
        data: { slot_id: slot.slot_id, count: ranked.length },
      });
    // A slot missing from the fit was dropped in the first pass: it stays out.
    const fitted = input.sets_by_slot
      ? (input.sets_by_slot[slot.slot_id] ?? 0)
      : undefined;
    if (fitted === 0) return;
    if (slot.role === "main" && top.preferred) preferredMains += 1;
    if (index === 0) firstTop = top.traits;
    const b: Built = { slot, top, spec };
    finishSlot(input, b);
    // A-10 (W2-09a): the slot is named after its representative, so a runner
    // slot is no longer a "squat" and counts where its exercise counts.
    slot.pattern = top.traits.pattern;
    if (fitted !== undefined) {
      slot.sets_target = fitted;
      slot.sets_min = Math.min(slot.sets_min, fitted);
      slot.sets_max = Math.max(slot.sets_max, fitted);
    }
    built.push(b);
  });

  const main = built.find((b) => b.slot.role === "main");
  let generalWarmup =
    template === "runner_strength"
      ? 0
      : WARMUP_BASE_MIN +
        (main &&
        main.top.traits.leg_damage === "high" &&
        LEG_HEAVY_MAIN.has(main.top.traits.pattern) &&
        input.budget_min > WARMUP_BONUS_ABOVE_SESSION_MIN
          ? WARMUP_BONUS_HIGH_MAIN_MIN
          : 0);
  const cardio = input.cardio_finisher_min;
  const mobility = input.mobility_after_min;
  const steps: number[] = [];
  let unitDropped = false;
  const estimate = () =>
    estimateSessionTime(
      timeInput(input, built, generalWarmup, cardio, mobility),
    );
  // A-04 (W2-09a): a budget of 0 or less never fits; it must not switch the
  // shortening off.
  const over = (limit: number) => {
    if (input.budget_min <= 0) return true;
    const r = estimate().budget_ratio;
    return r !== null && r > limit;
  };
  const keep = new Set(input.keep_slots ?? []);
  // F27 (W2-09a, known 6): a light day keeps its first leg slot, or it would
  // be a `none` day with 0 leg sets (B11: K-l + easy run). Only step 5 above
  // 1.35 may still take it (the day then says `none`).
  const lightKeep = new Set<string>();
  if (input.leg_load === "light" && template !== "runner_strength") {
    const firstLeg = built.find((b) =>
      b.top.exercise.primary_muscles.some((m) =>
        (LEG_MUSCLES as readonly string[]).includes(m),
      ),
    );
    if (firstLeg) lightKeep.add(firstLeg.slot.slot_id);
  }
  const kept = (b: Built) =>
    keep.has(b.slot.slot_id) ||
    lightKeep.has(b.slot.slot_id) ||
    (b.spec.keep_for_week_from_min !== undefined &&
      input.budget_min >= b.spec.keep_for_week_from_min);
  const dropped: SessionSlotsResult["dropped"] = [];
  const drop = (b: Built) => {
    built = built.filter((x) => x !== b);
    dropped.push({ slot: b.slot, exercise_id: b.top.exercise.exercise_id });
    if (b.slot.superset_with !== null) {
      const partner = built.find(
        (x) => x.slot.slot_id === b.slot.superset_with,
      );
      if (partner) partner.slot.superset_with = null;
    }
  };
  const supersetsOk = profile.supersets_allowed;
  /** Pairs antagonists while `wanted` says so; every pair by default. */
  const pairSupersets = (wanted: () => boolean = () => true): boolean => {
    let paired = false;
    const free = built.filter(
      (b) =>
        b.slot.superset_with === null &&
        !(b.slot.role === "main" && strengthGoal(profile)),
    );
    for (let i = 0; i < free.length; i += 1) {
      const a = free[i] as Built;
      if (a.slot.superset_with !== null) continue;
      if (!wanted()) break;
      for (let j = i + 1; j < free.length; j += 1) {
        const c = free[j] as Built;
        if (c.slot.superset_with !== null) continue;
        if (!antagonists(a.slot.pattern, c.slot.pattern)) continue;
        if (a.top.traits.long_setup && c.top.traits.long_setup) continue;
        a.slot.superset_with = c.slot.slot_id;
        c.slot.superset_with = a.slot.slot_id;
        a.slot.rest_s = SUPERSET_INTRA_REST_S;
        c.slot.rest_s = SUPERSET_INTRA_REST_S;
        paired = true;
        break;
      }
    }
    return paired;
  };

  if (
    supersetsOk &&
    built.some((b) => input.pair_places?.has(b.slot.slot_id))
  ) {
    // The named places first, then further small ones while time is short.
    const first = built.filter((b) => input.pair_places!.has(b.slot.slot_id));
    const others = built.filter((b) => !first.includes(b)).reverse();
    let paired = false;
    for (const b of [...first, ...others]) {
      if (b.slot.superset_with !== null) continue;
      if (!first.includes(b) && !over(TIME_PLANNER_TARGET)) break;
      const rest = [...built].reverse().filter((x) => x !== b);
      // A big lift only for a named place, and never with the goal strength:
      // there it needs its whole rest.
      const partner =
        rest.find((x) => canTakeTurns(x, b)) ??
        (first.includes(b) && !strengthGoal(profile)
          ? rest.find((x) => canTakeTurns(x, b, true))
          : undefined);
      if (partner === undefined) continue;
      b.slot.superset_with = partner.slot.slot_id;
      partner.slot.superset_with = b.slot.slot_id;
      b.slot.rest_s = SUPERSET_INTRA_REST_S;
      partner.slot.rest_s = SUPERSET_INTRA_REST_S;
      paired = true;
    }
    if (paired)
      notices.push({
        code: "superset_for_time",
        data: { session_key: input.session_key, reason: "time" },
      });
  }

  if (template === "runner_strength") {
    // U-a-16: drop the core slot first, then the unit.
    if (over(TIME_PLANNER_TARGET)) {
      built = built.filter((b) => b.spec.runner_slot_type !== 6);
      steps.push(3);
    }
    if (over(TIME_PLANNER_MAX_FOR_MINIMUM)) unitDropped = true;
  } else {
    if (
      profile.session_minutes < SUPERSET_DEFAULT_BELOW_MIN &&
      supersetsOk &&
      pairSupersets()
    ) {
      notices.push({
        code: "superset_for_time",
        data: { session_key: input.session_key, reason: "below_30_min" },
      });
    }
    const run = (step: number, action: () => boolean) => {
      if (!over(TIME_PLANNER_TARGET)) return;
      if (action()) steps.push(step);
    };
    // OR-108: steps 1 (mobility after strength) and 6 (cardio finisher) are
    // gone: the extras are voluntary, sit on top of the budget and are never
    // cut to save time.
    // Kevin 09.12.2026: a long session stays within the working sets of one
    // session (F23); then its places go first for time, last first,
    // before anything of the table itself is cut (no step of its own: the
    // session is as it would have been without them).
    const working = () => built.reduce((n, b) => n + b.slot.sets_target, 0);
    // Which main group a compound place trains first: of two early compound
    // places the one stays whose group the session's own places train less
    // (three days then do not all add the same and leave a group behind).
    const sideOf = (b: Built) =>
      b.slot.pattern === "push_horizontal"
        ? "chest"
        : b.slot.pattern === "push_vertical"
          ? "shoulders"
          : b.slot.pattern.startsWith("pull")
            ? "back"
            : null;
    const ownSideSets = (b: Built) =>
      sideOf(b) === null
        ? 0
        : built
            .filter((x) => x.spec.from_min === undefined)
            .filter((x) => sideOf(x) === sideOf(b))
            .reduce((n, x) => n + x.slot.sets_target, 0);
    // Below a long session its compound places stay ahead of isolation
    // without focus: calves, core and further arm places go first, last
    // first. The first of them (the arms in most tables) stays while an
    // early compound place at two sets makes room for it: main groups
    // first, but not a plan without any direct arm work (Kevin 23.12.2026).
    if (
      input.budget_min < LONG_SESSION_FROM_MIN &&
      built.some((b) => compoundEarly(b.spec))
    ) {
      const loose = built.filter(
        (b) =>
          b.slot.role === "accessory" &&
          b.spec.from_min === undefined &&
          !isFocus(profile, b.top) &&
          !kept(b),
      );
      // One early compound place a session: the one whose side the
      // session's own places train less (the later one on a tie).
      const early = built.filter((b) => compoundEarly(b.spec) && !kept(b));
      // On a tie the chest: the tables give it the fewest places a week. With
      // one or two days the pull, which otherwise fell behind the presses.
      const onTie = (input.strength_sessions ?? 3) <= 2 ? "back" : "chest";
      const rank = (b: Built) =>
        ownSideSets(b) * 2 + (sideOf(b) === onTie ? 0 : 1);
      const stay = early.reduce<Built | null>(
        (best, b) => (best === null || rank(b) < rank(best) ? b : best),
        null,
      );
      for (const b of early) if (b !== stay) drop(b);
      // Two strength days cannot reach the range of the main groups: there
      // no isolation place is held back.
      const hold = (input.strength_sessions ?? 3) >= 3 ? 1 : 0;
      const first = hold ? loose[0] : undefined;
      const rest = loose.slice(hold);
      for (const b of rest.reverse()) if (over(TIME_PLANNER_TARGET)) drop(b);
      for (const b of built)
        if (
          compoundEarly(b.spec) &&
          b.slot.sets_target > 2 &&
          over(TIME_PLANNER_TARGET)
        ) {
          b.slot.sets_target = 2;
          b.slot.sets_min = Math.min(b.slot.sets_min, 2);
        }
      if (first && over(TIME_PLANNER_TARGET)) drop(first);
    }
    const longPlaces = [...built].reverse();
    if (input.budget_min < LONG_SESSION_FROM_MIN)
      longPlaces.sort((x, y) => ownSideSets(y) - ownSideSets(x));
    for (const b of longPlaces)
      if (
        b.spec.from_min !== undefined &&
        !kept(b) &&
        (working() > SESSION_WORKING_SETS_MAX || over(TIME_PLANNER_TARGET))
      )
        drop(b);
    run(2, () => {
      if (generalWarmup <= WARMUP_SHORT_MIN) return false;
      generalWarmup = WARMUP_SHORT_MIN;
      return true;
    });
    run(3, () => {
      // Isolation without focus, last first; preferred at the end; runner
      // slots last when running has priority (R-F111-05).
      const runnerLast =
        (input.priority ?? profile.priority_override) === "running";
      const droppable = built
        .map((b, i) => ({ b, i }))
        .filter(
          ({ b }) =>
            b.slot.role === "accessory" && !isFocus(profile, b.top) && !kept(b),
        );
      const rank = ({ b, i }: { b: Built; i: number }) =>
        (b.top.preferred ? 2000 : 0) +
        (runnerLast && b.top.traits.runner_slot_types.some((t) => t !== 5)
          ? 1000
          : 0) -
        i;
      droppable.sort((x, y) => rank(x) - rank(y));
      let any = false;
      for (const { b } of droppable) {
        if (!over(TIME_PLANNER_TARGET)) break;
        built = built.filter((x) => x !== b);
        any = true;
      }
      return any;
    });
    run(4, () => {
      if (!supersetsOk) return false;
      // 22.12.2026: pair by pair, only until it fits. Every pair at once took
      // a session of 60 minutes down to 35.
      const before = built.map((b) => b.slot.rest_s);
      const paired = pairSupersets(() => over(TIME_PLANNER_TARGET));
      // Where a pair saves more than the session was over, its members get
      // longer rests again: a set less is no gain, an own rest is.
      for (
        let rest = SUPERSET_INTRA_REST_S + SUPERSET_REST_STEP_S;
        paired &&
        rest <= SUPERSET_MIN_PER_EXERCISE_S &&
        (estimate().budget_ratio ?? 1) < SESSION_SHORT_BELOW_RATIO;
        rest += SUPERSET_REST_STEP_S
      )
        built.forEach((b, i) => {
          if (b.slot.superset_with !== null)
            b.slot.rest_s = Math.min(rest, before[i]!);
        });
      if (paired)
        notices.push({
          code: "superset_for_time",
          data: { session_key: input.session_key, reason: "time" },
        });
      return paired;
    });
    run(5, () => {
      let any = false;
      for (const b of built) {
        if (b.slot.superset_with !== null) continue;
        const floor = restFloorOf(profile, b.slot.role);
        if (b.slot.rest_s > floor) {
          b.slot.rest_s = floor;
          any = true;
        }
      }
      return any;
    });
    run(7, () => {
      let any = false;
      for (const b of built) {
        if (
          b.slot.role === "main" ||
          !b.top.traits.compound ||
          isFocus(profile, b.top)
        )
          continue;
        if (b.slot.sets_target > 2) {
          b.slot.sets_target -= 1;
          b.slot.sets_min = Math.min(b.slot.sets_min, b.slot.sets_target);
          any = true;
        }
      }
      return any;
    });
    if (over(TIME_PLANNER_MAX_FOR_MINIMUM)) {
      // Step 8: compounds go only above the leeway; never the main lift.
      const order = built
        .filter((b) => b.slot.role === "secondary" && !kept(b))
        .sort(
          (x, y) =>
            Number(isFocus(profile, x.top)) - Number(isFocus(profile, y.top)) ||
            built.indexOf(y) - built.indexOf(x),
        );
      let any = false;
      for (const b of order) {
        if (!over(TIME_PLANNER_MAX_FOR_MINIMUM)) break;
        drop(b);
        any = true;
      }
      if (any) steps.push(8);
    }
    if (over(TIME_PLANNER_MAX_FOR_MINIMUM)) {
      // R-F20-03, E5 P15 (W2-09a): when the time is still short, the focus
      // bonus sinks last: focus accessories down to two sets, then out.
      const focusAccessories = [...built]
        .reverse()
        .filter(
          (b) =>
            b.slot.role === "accessory" && isFocus(profile, b.top) && !kept(b),
        );
      for (const b of focusAccessories)
        while (b.slot.sets_target > 2 && over(TIME_PLANNER_MAX_FOR_MINIMUM)) {
          b.slot.sets_target -= 1;
          b.slot.sets_min = Math.min(b.slot.sets_min, b.slot.sets_target);
        }
      for (const b of focusAccessories)
        if (over(TIME_PLANNER_MAX_FOR_MINIMUM)) drop(b);
    }
    if (over(TIME_OVERRIDABLE_ABOVE)) {
      // E6 2.13 Zeit, Schritt 5 (A-04, W2-09a): above 1.35 keep cutting, even
      // below four weekly sets: accessories (focus too),
      // then sets down to two (main: its minimum), then secondary slots; never
      // the main lift and its warm-up sets. The planner never yields
      // time_budget_exceeded.
      for (const b of [...built].reverse())
        if (
          b.slot.role === "accessory" &&
          !keep.has(b.slot.slot_id) &&
          over(TIME_OVERRIDABLE_ABOVE)
        )
          drop(b);
      for (const b of [...built].reverse()) {
        // R-F74-01: up to 30 min the minimum template has 2 sets per lift,
        // the main lift too (R-F23-03: 2–4 working sets).
        const floor =
          b.slot.role === "main" && profile.session_minutes > 30
            ? b.slot.sets_min
            : 2;
        while (b.slot.sets_target > floor && over(TIME_OVERRIDABLE_ABOVE)) {
          b.slot.sets_target -= 1;
          b.slot.sets_min = Math.min(b.slot.sets_min, b.slot.sets_target);
        }
      }
      for (const b of [...built].reverse())
        if (
          b.slot.role === "secondary" &&
          !keep.has(b.slot.slot_id) &&
          over(TIME_OVERRIDABLE_ABOVE)
        )
          drop(b);
      // B-05 (W3-09c, OR-56 Nr. 3, R-F81-03): still above the block limit
      // of the budget (1.40 up to 30 min, else 1.35), the slots kept for a
      // weekly pattern or R-F70-04 go too, last first; never the main lift.
      // The time wins (as OR-67 W2-09f c): the week says what is missing
      // (`pattern_week_uncovered`, `group_frequency_unreachable`).
      const limit =
        input.budget_min <= SHORT_SESSION_MAX_MIN
          ? SHORT_SESSION_MAX_RATIO
          : TIME_OVERRIDABLE_ABOVE;
      if (input.budget_min > 0)
        for (const b of [...built].reverse())
          if (b.slot.role !== "main" && over(limit)) drop(b);
    }
  }

  // Jumps come first, while the legs are fresh; the main lift follows.
  if (built.some((b) => b.top.traits.plyo !== null))
    built = [
      ...built.filter((b) => b.top.traits.plyo !== null),
      ...built.filter((b) => b.top.traits.plyo === null),
    ];
  const time = estimate();
  const slots: SessionSlot[] = built.map((b) => b.slot);
  const offers: SessionSlotsResult["offers"] = [];
  if (input.with_offers && template !== "runner_strength") {
    const usedIds = new Set(built.map((b) => b.top.exercise.exercise_id));
    specs.forEach((spec, index) => {
      const id = spec.slot_id ?? slotIdOf(input, index);
      if (built.some((b) => b.slot.slot_id === id)) return;
      const slot = slotOf(input, spec, index, built[0]?.slot.slot_id ?? null);
      const top = rankedFor(slot, input, firstTop, usedIds)[0];
      if (!top) return;
      usedIds.add(top.exercise.exercise_id);
      offers.push({
        slot,
        exercise_id: top.exercise.exercise_id,
        ...(spec.only_if_needed ? { only_if_needed: true } : {}),
      });
    });
  }
  // A-13 (W2-09a): no superset notice when shortening removed the partner.
  if (!slots.some((x) => x.superset_with !== null))
    for (let i = notices.length - 1; i >= 0; i -= 1)
      if (notices[i]!.code === "superset_for_time") notices.splice(i, 1);
  const pairs: Array<[string, string]> = [];
  for (const s of slots) {
    if (s.superset_with !== null && s.slot_id < s.superset_with)
      pairs.push([s.slot_id, s.superset_with]);
  }
  const session: SessionTemplate = {
    session_key: input.session_key,
    template,
    name_de: DE_NAMES[template],
    weekday: input.weekday,
    leg_load: input.leg_load,
    supplementary: template === "runner_strength",
    wave_day: input.wave_day,
    slots,
    general_warmup_min: generalWarmup,
    budget_min: input.budget_min,
    planned_min: time.minutes,
    cardio_finisher_min: cardio,
    mobility_after_min: mobility,
    combine_run_min: input.combine_run_min,
    superset_pairs: pairs,
  };
  return {
    session,
    notices,
    hints,
    time,
    steps,
    mobility_moved: steps.includes(1),
    tight:
      input.budget_min <= 0 ||
      (time.budget_ratio ?? 0) > TIME_PLANNER_MAX_FOR_MINIMUM,
    unit_dropped: unitDropped,
    representatives: Object.fromEntries(
      built.map((b) => [b.slot.slot_id, b.top.exercise.exercise_id]),
    ),
    dropped,
    offers,
  };
}

/**
 * R-F70-04 (W3-09c2, OR-79): the groups below `required` sessions that the
 * week notes (`group_frequency_unreachable`): only those already below
 * before the planner's own 20-set cap (structural). A group the cap took
 * below is the planner's to keep, never a notice.
 */
export function structuralFrequencyGaps<G extends string>(
  groups: readonly G[],
  beforeCap: ReadonlyMap<G, number>,
  after: ReadonlyMap<G, number>,
  required: number,
): Array<{ group: G; sessions: number }> {
  return groups
    .filter(
      (g) =>
        (after.get(g) ?? 0) < required && (beforeCap.get(g) ?? 0) < required,
    )
    .map((g) => ({ group: g, sessions: after.get(g) ?? 0 }));
}

/**
 * B-05 (W3-09c, I-16): the two places of a superset are neighbours. A pair
 * whose places a dropped or kept slot separates ("S1-1" with "S1-4") would
 * be stored without its superset (`buildPlanFromPicks` leaves a broken pair
 * out), and the filled session would take longer than the planned one. The
 * later partner moves right behind the earlier one; the main lift stays
 * first, the order of all other slots stays.
 */
export function adjacentSupersets(session: SessionTemplate): SessionTemplate {
  if (session.superset_pairs.length === 0) return session;
  const slots = [...session.slots];
  for (const [a, b] of session.superset_pairs) {
    const ia = slots.findIndex((x) => x.slot_id === a);
    const ib = slots.findIndex((x) => x.slot_id === b);
    if (ia < 0 || ib < 0 || Math.abs(ia - ib) === 1) continue;
    const [first, second] = ia < ib ? [ia, ib] : [ib, ia];
    const [moved] = slots.splice(second, 1);
    slots.splice(first + 1, 0, moved!);
  }
  return { ...session, slots };
}

const LEG_DAMAGE_RANK: Record<string, number> = {
  none: 0,
  low: 1,
  medium: 2,
  high: 3,
};

/**
 * Candidates the final template still offers per slot (B-04, B-08, W3-09c):
 * every exercise the model may pick from the list keeps the planner's plan
 * inside its own check. The filter only narrows the candidate list (the
 * check matches positions by `patterns` and `roles_ok`, so a user's own
 * exercise is judged as before); the representative always stays.
 *
 * - The slot keeps the measure of its representative (a hold slot lists
 *   holds, a reps slot reps): no position without a target (B-03, planner
 *   side) and no hold counted as unknown leg load (`leg_load_above_skeleton`).
 * - A main or secondary slot with two patterns lists only its own pattern
 *   when its representative has it: the fallback plane stays the fallback,
 *   so two picks never leave a weekly plane out (`pattern_week_missing`,
 *   R-F26-05).
 * - A carrier of a weekly pattern (`locked`, from the week) lists only
 *   exercises that carry it (R-F26-05, E6 2.13 Zeit Nr. 3).
 * - On a day below heavy, a slot without leg work lists no leg exercise
 *   (`leg_load_above_skeleton`, F27).
 * - The only compound slot of a session lists only compounds
 *   (`no_compound`, R-F26-09).
 * - A slot without leg work lists none with leg work (leg muscle or high
 *   leg damage), on any day: the week may lower a heavy day. On a day below
 *   heavy a leg slot lists none with higher leg damage than its
 *   representative (W3-09e, `leg_load_above_skeleton`).
 * - A candidate that on its own (the other slots at their representative)
 *   puts the session above its block limit (1.40 up to 30 min, else 1.35)
 *   is left out (`time_budget_exceeded`, R-F81-03).
 */
export function guardedCandidates(
  session: SessionTemplate,
  profile: PlannerProfile,
  catalog: readonly PlannerExercise[],
  locked: ReadonlyMap<string, readonly Pattern[]> = new Map(),
): SessionTemplate {
  const ranked = session.slots.map((slot) =>
    rankedCandidates(slot as PlannedSlot, profile, catalog, []),
  );
  const repOf = (i: number) =>
    ranked[i]!.find(
      (c) => c.exercise.exercise_id === session.slots[i]!.representative_id,
    ) ?? null;
  const reps = session.slots.map((_, i) => repOf(i));
  if (reps.some((r) => r === null)) return session;
  const compoundSlots = reps.filter((r) => r!.traits.compound).length;
  const legOf = (e: PlannerExercise) =>
    e.primary_muscles.some((m) =>
      (LEG_MUSCLES as readonly string[]).includes(m),
    );
  // Leg work in the sense of the leg load: a leg muscle or high leg damage.
  const legWorkOf = (c: {
    exercise: PlannerExercise;
    traits: ExerciseTraits;
  }) => legOf(c.exercise) || c.traits.leg_damage === "high";
  const limit =
    session.budget_min <= SHORT_SESSION_MAX_MIN
      ? SHORT_SESSION_MAX_RATIO
      : TIME_OVERRIDABLE_ABOVE;
  const groups = new Map<string, number>();
  session.superset_pairs.forEach(([a, b], k) => {
    groups.set(a, k + 1);
    groups.set(b, k + 1);
  });
  const main = session.slots.find((s) => s.role === "main");
  const ratioOf = (picks: ReadonlyMap<number, ExerciseTraits>): number | null =>
    estimateSessionTime({
      items: session.slots.map((slot, i) => ({
        plan_item_id: slot.slot_id,
        traits: picks.get(i) ?? reps[i]!.traits,
        role: slot.role,
        sets: slot.sets_target,
        reps_min: slot.reps_min,
        reps_max: slot.reps_max,
        target_seconds: slot.target_seconds,
        rest_seconds: slot.rest_s,
        superset_group: groups.get(slot.slot_id) ?? null,
        exercise_order: i + 1,
      })),
      warmup_sets_main: main
        ? main.warmup_sets
        : session.template === "runner_strength"
          ? 1
          : 0,
      general_warmup_min: session.general_warmup_min,
      cardio_finisher_min: session.cardio_finisher_min,
      mobility_after_min: session.mobility_after_min,
      combine_run_min: session.combine_run_min,
      budget_min: session.budget_min,
    }).budget_ratio;
  const ratioWith = (at: number, traits: ExerciseTraits): number | null =>
    ratioOf(new Map([[at, traits]]));
  const measureOf = (i: number) => reps[i]!.traits.measure;
  const excludedAll = session.slots.map((slot, i) => {
    const rep = reps[i]!;
    const measure = rep.traits.measure;
    const own =
      slot.role !== "accessory" &&
      slot.runner_slot_type === null &&
      slot.filter.patterns.length === 2 &&
      rep.traits.pattern === slot.filter.patterns[0]
        ? slot.filter.patterns[0]
        : null;
    const onlyCompound = compoundSlots === 1 && rep.traits.compound;
    const excluded = ranked[i]!.filter((c) => {
      if (c === rep || c.traits.measure !== measure) return false;
      if (own !== null && c.traits.pattern !== own) return true;
      // A slot without leg work on a day below heavy never brings leg sets
      // in (F27: light 1–5, none 0; `leg_load_above_skeleton`).
      // Leg work counts with a leg muscle or high leg damage (W3-09e).
      // Also on a heavy day: the week may lower the day (beginner, taper,
      // runs nearby) and then a leg pick in a non-leg slot is extra leg sets.
      if (!legWorkOf(rep) && legWorkOf(c)) return true;
      // On a light day a leg slot never lists a heavier leg exercise: no
      // higher leg damage than its representative (W3-09e).
      if (
        session.leg_load !== "heavy" &&
        legWorkOf(rep) &&
        LEG_DAMAGE_RANK[c.traits.leg_damage] >
          LEG_DAMAGE_RANK[rep.traits.leg_damage]
      )
        return true;
      const keepPatterns = locked.get(slot.slot_id);
      if (keepPatterns && !keepPatterns.includes(c.traits.pattern)) return true;
      if (onlyCompound && !c.traits.compound) return true;
      if (session.budget_min <= 0) return false;
      const r = ratioWith(i, c.traits);
      return r !== null && r > limit + 1e-9;
    }).map((c) => c.exercise.exercise_id);
    return excluded;
  });
  // Every pick alone fits, but the slowest picks together may not (OR-79):
  // while the slowest allowed pick of every slot overshoots the limit,
  // the slowest one that is not the representative is left out.
  if (session.budget_min > 0) {
    const gone = excludedAll.map((ids) => new Set(ids));
    for (;;) {
      const slowest = ranked.map((list, i) => {
        let best: { c: (typeof list)[number]; r: number } | null = null;
        for (const c of list) {
          if (gone[i]!.has(c.exercise.exercise_id)) continue;
          if (c.traits.measure !== measureOf(i) && c !== reps[i]) continue;
          const r = ratioWith(i, c.traits) ?? 0;
          if (best === null || r > best.r) best = { c, r };
        }
        return best;
      });
      const picks = new Map<number, ExerciseTraits>();
      slowest.forEach((b, i) => {
        if (b) picks.set(i, b.c.traits);
      });
      const all = ratioOf(picks);
      if (all === null || all <= limit + 1e-9) break;
      let worst = -1;
      slowest.forEach((b, i) => {
        if (!b || b.c === reps[i]) return;
        if (worst < 0 || b.r > slowest[worst]!.r) worst = i;
      });
      if (worst < 0) break;
      gone[worst]!.add(slowest[worst]!.c.exercise.exercise_id);
      excludedAll[worst] = [...gone[worst]!];
    }
  }
  const slots = session.slots.map((slot, i) => {
    const excluded = excludedAll[i]!;
    return {
      ...slot,
      filter: {
        ...slot.filter,
        measure: slot.filter.measure ?? measureOf(i),
        ...(excluded.length > 0
          ? {
              exclude_ids: [
                ...new Set([...(slot.filter.exclude_ids ?? []), ...excluded]),
              ].sort(),
            }
          : {}),
      },
    };
  });
  return { ...session, slots };
}

/**
 * Whether the main slot of a template has a candidate here. W2-06 skips a
 * template whose main slot is empty (`pull` without a bar) and only builds
 * it when no other template is left (the slot then drops, never
 * `main_slot_unfilled`).
 */
export function mainSlotCovered(
  input: Pick<
    SessionSlotsInput,
    | "template"
    | "profile"
    | "catalog"
    | "level"
    | "place"
    | "leg_load"
    | "session_key"
  >,
): boolean {
  const spec = TEMPLATE_SLOTS[input.template][0] as SlotSpec;
  if (spec.role !== "main") return true;
  const slot = slotOf(
    {
      ...input,
      weekday: null,
      wave_day: null,
      budget_min: 60,
      combine_run_min: null,
      cardio_finisher_min: null,
      mobility_after_min: null,
    },
    spec,
    0,
    null,
  );
  return candidatesFor(slot, input.profile, input.catalog, []).length > 0;
}

/** First template of `order` whose main slot is covered; else the first. */
export function pickTemplate(
  order: readonly SessionTemplateKey[],
  input: Pick<
    SessionSlotsInput,
    "profile" | "catalog" | "level" | "place" | "leg_load" | "session_key"
  >,
): SessionTemplateKey {
  for (const template of order)
    if (mainSlotCovered({ ...input, template })) return template;
  return order[0] as SessionTemplateKey;
}

/* ----------------------------------------------------------------- Mobility */

/** Structural view of a mobility catalog row (src/shared/mobility-catalog.ts). */
export interface MobilityRow {
  readonly id: string;
  readonly areas: readonly string[];
  readonly mode: "hold" | "reps" | "flow";
  readonly per_side: boolean;
  readonly min_s: number;
  readonly timing_use: "pre" | "post" | "both";
}

const MOBILITY_AREA_ORDER = [
  "neck",
  "shoulders",
  "upper_back",
  "lower_back",
  "hips",
  "hamstrings",
  "calves_ankles",
  "wrists",
  "feet",
  "adductors",
] as const;

/** Protected body areas as mobility areas (R-F60-02). */
const PROTECT_TO_MOBILITY: Partial<Record<string, string>> = {
  shoulder: "shoulders",
  neck: "neck",
  wrist: "wrists",
  lower_back: "lower_back",
  hip: "hips",
  ankle: "calves_ankles",
};

/** Mobility areas by priority (R-F60-01..05, E3-7). */
export function mobilityAreasOf(
  profile: PlannerProfile,
  minutes: number,
): string[] {
  const stiff = (profile.mobility?.stiff_areas ?? []).flatMap((a) =>
    a === "knees" ? ["hips", "calves_ankles"] : [a],
  );
  const runs = profile.run?.runs_per_week ?? 0;
  const both = profile.modules.strength && profile.modules.running;
  const protectedMob = new Set(
    protectedAreasOf(profile)
      .map((a) => PROTECT_TO_MOBILITY[a])
      .filter((a): a is string => !!a),
  );
  const score = new Map<string, number>();
  for (const a of MOBILITY_AREA_ORDER) {
    let s = 0;
    if (!protectedMob.has(a)) {
      if (profile.job === "sitting" && (a === "hips" || a === "upper_back"))
        s += 1;
      if (
        runs >= 2 &&
        ["calves_ankles", "hips", "hamstrings", "feet"].includes(a)
      )
        s += 1;
      if (both && (a === "calves_ankles" || a === "hips")) s += 1;
      if (profile.modules.strength && (a === "calves_ankles" || a === "hips"))
        s += 1;
      if (profile.modules.strength && (a === "shoulders" || a === "upper_back"))
        s += 1;
    }
    if (stiff.includes(a)) s += 3;
    score.set(a, s);
  }
  const max =
    minutes < 15
      ? MOBILITY_AREAS_MAX.below_15_min
      : MOBILITY_AREAS_MAX.from_15_min;
  const stiffFirst = [...new Set(stiff)].filter((a) =>
    (MOBILITY_AREA_ORDER as readonly string[]).includes(a),
  );
  const rest = MOBILITY_AREA_ORDER.filter(
    (a) => !stiffFirst.includes(a) && (score.get(a) ?? 0) > 0,
  ).sort((x, y) => (score.get(y) ?? 0) - (score.get(x) ?? 0));
  return [...stiffFirst, ...rest].slice(0, max);
}

export interface MobilitySlotsInput {
  profile: PlannerProfile;
  /** Weekdays of strength sessions, leg days and runs (W2-06). */
  strength_days: IsoWeekday[];
  leg_days: IsoWeekday[];
  run_days: IsoWeekday[];
  hard_run_days: IsoWeekday[];
}

/** Warm-up, morning and session mobility slots (F58, F59, F92, F93, U-b-20). */
export function mobilitySlots(input: MobilitySlotsInput): MobilitySlot[] {
  const { profile } = input;
  const both = profile.modules.strength && profile.modules.running;
  const mob = profile.mobility;
  const hasRoutine =
    !!mob &&
    ((profile.modules.morning_routine && mob.morning_minutes !== null) ||
      (profile.modules.mobility_sessions && (mob.sessions_per_week ?? 0) > 0));
  const out: MobilitySlot[] = [];
  const sorted = (d: IsoWeekday[]) => [...new Set(d)].sort((a, b) => a - b);
  // R-F58-01: every strength and run session has a warm-up block.
  const warm = (
    id: string,
    before: MobilitySlot["before"],
    days: IsoWeekday[],
    runLike: boolean,
  ) => {
    if (days.length === 0) return;
    out.push({
      mobility_slot_id: id,
      kind: "warmup",
      before,
      weekdays: sorted(days),
      minutes: 3,
      require_runner_type_7: both && runLike,
      require_feet:
        profile.modules.running &&
        !hasRoutine &&
        (before === "run" || before === "hard_run"),
      pre_training: true,
      areas:
        before === "strength"
          ? ["shoulders", "upper_back"]
          : ["hips", "calves_ankles"],
    });
  };
  const legDays = new Set(input.leg_days);
  warm(
    "M-W-STR",
    "strength",
    input.strength_days.filter((d) => !legDays.has(d)),
    false,
  );
  warm("M-W-LEG", "leg_day", input.leg_days, true);
  const hard = new Set(input.hard_run_days);
  warm(
    "M-W-RUN",
    "run",
    input.run_days.filter((d) => !hard.has(d)),
    true,
  );
  warm("M-W-HARD", "hard_run", input.hard_run_days, true);
  if (mob && profile.modules.morning_routine && mob.morning_minutes !== null) {
    // R-F58-02, R-F92-02: only the user's weekdays (null = daily).
    out.push({
      mobility_slot_id: "M-MORNING",
      kind: "morning",
      before: null,
      weekdays: sorted(mob.morning_weekdays ?? [1, 2, 3, 4, 5, 6, 7]),
      minutes: mob.morning_minutes,
      require_runner_type_7: both,
      require_feet: profile.modules.running,
      pre_training: false,
      areas: mobilityAreasOf(profile, mob.morning_minutes),
    });
  }
  if (
    mob &&
    profile.modules.mobility_sessions &&
    (mob.sessions_per_week ?? 0) > 0
  ) {
    const minutes = mob.sessions_minutes ?? 20;
    for (let i = 0; i < (mob.sessions_per_week ?? 0); i += 1) {
      out.push({
        mobility_slot_id: `M-S${i + 1}`,
        kind: mob.placement === "after_strength" ? "after_strength" : "session",
        before: null,
        weekdays: [],
        minutes,
        require_runner_type_7: both,
        require_feet: profile.modules.running,
        pre_training: false,
        areas: mobilityAreasOf(profile, minutes),
      });
    }
  }
  return out;
}

/**
 * Mobility exercises that may fill a mobility slot, read from `timing_use`
 * (OR-20): before training `pre`/`both` and holds only up to 30 s per side
 * (U-b-13); afterwards and in sessions `post`/`both`; morning: any, holds up
 * to 45 s. Ordered: slot areas first, then catalog order. Also says whether
 * the Art-7 and foot duties (R-F111-02, R-F59-06, U-b-20) can be met.
 */
export function mobilityCandidatesFor(
  slot: MobilitySlot,
  catalog: readonly MobilityRow[],
): { ids: string[]; art7_calf: boolean; art7_hip: boolean; feet: boolean } {
  const fits = catalog.filter((m) => {
    if (slot.pre_training) {
      if (m.timing_use === "post") return false;
      if (m.mode === "hold" && m.min_s > WARMUP_STATIC_HOLD_MAX_S) return false;
      return true;
    }
    if (slot.kind === "morning")
      return m.mode !== "hold" || m.min_s <= MORNING_HOLD_MAX_S;
    return m.timing_use !== "pre";
  });
  const inArea = (m: MobilityRow) =>
    slot.areas.length === 0 || m.areas.some((a) => slot.areas.includes(a));
  const ordered = [...fits.filter(inArea), ...fits.filter((m) => !inArea(m))];
  const has = (area: string) => fits.some((m) => m.areas.includes(area));
  return {
    ids: ordered.map((m) => m.id),
    art7_calf:
      !slot.require_runner_type_7 ||
      (RUNNER_MOBILITY_MIN_ART7 > 0 && has("calves_ankles")),
    art7_hip:
      !slot.require_runner_type_7 ||
      (RUNNER_MOBILITY_MIN_ART7 > 0 && has("hips")),
    feet: !slot.require_feet || (RUNNER_FOOT_MIN > 0 && has("feet")),
  };
}
