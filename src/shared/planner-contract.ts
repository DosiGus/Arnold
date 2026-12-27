/**
 * Zod mirror of the planner interface types v1 (ARN-WP, W1-01; Handbuch 4.1 to 4.4 and 4.8).
 * The TypeScript types live in analytics/planner/types.ts; every schema here
 * is checked against its type with `expectTypeOf` (tests/analytics-planner-types.test.ts).
 * Frozen after W1-01: a change is a contract change (Handbuch 7.1).
 *
 * Imports: only planner/types and planner/constants (architecture test).
 * Not mirrored: the function inputs of 4.5 (time, shortening, load, rests,
 * readiness) and RuleInput/PlanRule; they are plain TypeScript until a tool uses them.
 */
import { z } from "zod";
import {
  BODY_AREAS,
  CARDIO_MODALITIES,
  DELT_HEADS,
  LEG_DAMAGE,
  PATTERNS,
  PLAN_RULE_CODES,
  PUSH_ANGLES,
} from "../analytics/planner/constants.js";
import type {
  AssumptionReason,
  DecisionReason,
  FeasibilityCode,
  LegLoadReason,
  PriorityReason,
} from "../analytics/planner/types.js";

/* ------------------------------------------------------------------- basics */

export const IsoWeekdaySchema = z.union([
  z.literal(1),
  z.literal(2),
  z.literal(3),
  z.literal(4),
  z.literal(5),
  z.literal(6),
  z.literal(7),
]);
export const LevelSchema = z.enum(["beginner", "intermediate", "advanced"]);
export const PrioritySchema = z.enum(["strength", "running", "balanced"]);
export const PlannerModeSchema = z.enum(["onboarding", "rebuild", "analysis"]);
export const LegLoadLevelSchema = z.enum(["none", "light", "heavy"]);
export const LegDamageSchema = z.enum(LEG_DAMAGE);
export const RuleClassSchema = z.enum(["hard", "overridable", "hint"]);
export const EvidenceSchema = z.enum([
  "belegt",
  "fachkonsens",
  "faustregel",
  "produkt",
]);
export const PatternSchema = z.enum(PATTERNS);
export const CoreTypeSchema = z.enum([
  "flexion",
  "anti_extension",
  "anti_rotation",
  "lateral",
  "posterior",
]);
export const DeltHeadSchema = z.enum(DELT_HEADS);
export const PushAngleSchema = z.enum(PUSH_ANGLES);
export const RunnerSlotTypeSchema = z.union([
  z.literal(1),
  z.literal(2),
  z.literal(3),
  z.literal(4),
  z.literal(5),
  z.literal(6),
  z.literal(7),
]);
export const StrengthRunnerSlotTypeSchema = z.union([
  z.literal(1),
  z.literal(2),
  z.literal(3),
  z.literal(4),
  z.literal(6),
]);
export const BodyAreaSchema = z.enum(BODY_AREAS);
export const SlotRoleSchema = z.enum(["main", "secondary", "accessory"]);
export const RunPlacementSchema = z.enum(["split", "combine", "extra"]);
export const IntensityClassSchema = z.enum(["easy", "moderate", "hard"]);
export const VolumeGroupSchema = z.enum([
  "chest",
  "back",
  "shoulders",
  "legs",
  "legs_front",
  "legs_back",
  "arms",
  "core",
  "calves",
]);
export const SessionTemplateKeySchema = z.enum([
  "fb_a",
  "fb_b",
  "fb_c",
  "fb_light",
  "upper",
  "lower_heavy",
  "lower_light",
  "push",
  "pull",
  "legs_heavy",
  "legs_light",
  "runner_strength",
]);
export const PlaceSchema = z.enum(["gym", "home", "outdoor"]);
export const PlyoContactClassSchema = z.enum(["low", "high", "drop"]);
export const SafetyStateSchema = z.enum(["none", "stop_and_check"]);
export const PrimaryGoalSchema = z.enum([
  "muscle_gain",
  "strength",
  "fat_loss",
  "general_fitness",
  "endurance_running",
]);
export const PlannerRunGoalSchema = z.enum([
  "fitness",
  "5k",
  "10k",
  "half_marathon",
]);
export const CardioModalitySchema = z.enum(CARDIO_MODALITIES);

/** Data bag of notices, decisions and findings. */
export const PlannerDataSchema = z.record(
  z.string(),
  z.union([z.string(), z.number(), z.boolean(), z.null()]),
);

/* ------------------------------------------------------------ closed lists */

export const PriorityReasonSchema = z.enum([
  "single_module_strength",
  "single_module_running",
  "goal_strength_no_race",
  "goal_strength_with_race",
  "goal_running_alone",
  "goal_running_with_strength",
  "goal_general_both_no_race",
  "goal_general_both_race",
  "user_override",
] as const satisfies readonly PriorityReason[]);
export const AssumptionReasonSchema = z.enum([
  "run_placement_missing",
  "runs_per_week_default",
  "run_level_unknown",
  "strength_level_unknown",
  "equipment_bodyweight_default",
  "training_days_free",
  "run_minutes_assumed",
] as const satisfies readonly AssumptionReason[]);
export const DecisionReasonSchema = z.enum([
  "daily_sitting",
  "physical_job",
  "hard_run_gap_heavy_legs",
  "priority_balanced",
  "feasibility_limited",
  "assumption_made",
  "override_applied",
  "cardio_gap",
  "modules_exceed_days",
  "beginner_days_capped",
  "secondary_goal_dropped_time",
  "superset_for_time",
  "leg_split",
  "run_deload_week",
  "taper_before_race",
] as const satisfies readonly DecisionReason[]);
export const FeasibilityCodeSchema = z.enum([
  "no_strength_session",
  "strength_single_session",
  "strength_sets_below_minimum",
  "race_5k_few_runs",
  "race_5k_short_prep",
  "race_10k_few_runs",
  "race_10k_short_prep",
  "race_half_few_runs",
  "race_half_short_prep",
  "race_half_small_base",
  "long_run_above_max",
  "session_time_tight",
] as const satisfies readonly FeasibilityCode[]);
export const LegLoadReasonSchema = z.enum([
  "no_leg_work",
  "leg_sets_le_5",
  "leg_sets_ge_6",
  "high_damage_rir",
  "plyo_low_gt_40",
  "plyo_high",
  "unknown_sets",
  "unknown_rir",
  "unknown_exercise",
  "leg_rir_below_light",
] as const satisfies readonly LegLoadReason[]);
export const PlannerNoticeCodeSchema = z.enum([
  "assumed_run_placement_split",
  "modules_exceed_days",
  "beginner_days_capped",
  "secondary_goal_dropped_time",
  "superset_for_time",
  "slot_dropped_no_candidate",
  "run_dropped_no_light_day",
  "downgraded_for_spacing",
  "unit_dropped_for_spacing",
  "focus_bonus_halved",
  "run_walk_capped",
  "runs_over_week_limit",
  "runner_strength_dropped_time",
  "days_capped_fixed_weekdays",
  "combine_run_moved_short_session",
  "race_day_units_dropped",
  "race_eve_strength_dropped",
  "post_race_run_dropped",
  "taper_strength_dropped",
  "taper_run_dropped",
  "pattern_week_uncovered",
  "split_wish_fallback",
  "focus_margin_unreachable",
  "strength_days_wish_raised",
  "ramp_below_range",
  "group_frequency_unreachable",
  "preferred_exercise_not_placed",
]);
export const PlanRuleCodeSchema = z.enum(PLAN_RULE_CODES);
export const OverrideErrorCodeSchema = z.enum([
  "OVERRIDE_NOT_ALLOWED",
  "OVERRIDE_REASON_MISSING",
  "OVERRIDE_LIMIT_EXCEEDED",
]);

/* --------------------------------------------------------------- 4.1 profile */

export const PlannerProfileSchema = z.object({
  path: z.enum(["arnold_plan", "own_plan"]),
  modules: z.object({
    strength: z.boolean(),
    running: z.boolean(),
    mobility: z.boolean(),
    morning_routine: z.boolean(),
    mobility_sessions: z.boolean(),
  }),
  primary_goal: PrimaryGoalSchema,
  secondary_goals: z.array(PrimaryGoalSchema).max(3),
  strength_level: LevelSchema.nullable(),
  /**
   * Kevin 23.12.2026: the weekly sets alone follow the finer level (one to
   * three years: 10 to 16 sets, not 12 to 20). Everything else plans with
   * the two stages of `strength_level`. Absent = `strength_level`.
   */
  volume_level: LevelSchema.optional(),
  strength_last_training: z
    .enum(["current", "lt3m", "3to12m", "gt12m", "never"])
    .nullable(),
  inactive_3m: z.boolean().nullable(),
  days_per_week: z.number(),
  training_days: z.array(IsoWeekdaySchema).nullable(),
  days_change_weekly: z.boolean().nullable(),
  session_minutes: z.number(),
  run_placement: RunPlacementSchema.nullable(),
  days_total: z.number().optional(),
  runs_with_strength: z.number().optional(),
  strength_at_gym_for_bare_home: z.literal(true).optional(),
  priority_override: PrioritySchema.nullable(),
  environment: z.enum(["gym", "home", "outdoor", "mixed"]),
  place_by_weekday: z.partialRecord(IsoWeekdaySchema, PlaceSchema).nullable(),
  equipment: z.array(z.string()),
  split: z.enum([
    "auto",
    "full_body",
    "upper_lower",
    "push_pull_legs",
    "body_part",
  ]),
  focus_muscle_groups: z.array(z.string()).max(3),
  focus_detail: z.array(z.string()).max(4).optional(),
  variation_seed: z.string().min(1).max(64).optional(),
  strength_days_wish: z.number().nullable().optional(),
  preferred_exercise_ids: z.array(z.string()),
  avoided_exercise_ids: z.array(z.string()),
  protect_areas: z.array(BodyAreaSchema),
  protect_areas_temp: z.array(BodyAreaSchema),
  safety_state: SafetyStateSchema,
  job: z.enum(["sitting", "moving", "physical", "mixed"]).nullable(),
  age_years: z.number().nullable(),
  start_load_reach: z.record(z.string(), z.number()).optional(),
  /** A beginner who can do pull-ups; absent = not known. */
  pull_ups_known: z.literal(true).optional(),
  health_notice: z
    .object({ text_version: z.string(), adult_confirmed: z.literal(true) })
    .nullable(),
  /** Only machines and cables at the gym; absent = everything. */
  machines_only: z.literal(true).optional(),
  supersets_allowed: z.boolean(),
  short_rests_by_choice: z.boolean().nullable(),
  cardio_finisher_wanted: z.boolean().nullable(),
  current_cardio_minutes_week: z.number().nullable(),
  run: z
    .object({
      goal: PlannerRunGoalSchema,
      race_date: z.string().nullable(),
      race_distance_km: z.number().nullable(),
      runs_per_week: z.number().nullable(),
      long_run_weekday: IsoWeekdaySchema.nullable(),
      /** The user's running weekdays (05.12.2026); absent or null = free. */
      run_weekdays: z.array(IsoWeekdaySchema).max(7).nullable().optional(),
      base_minutes_per_week: z.number().nullable(),
      longest_run_4w_min: z.number().nullable(),
      long_run_minutes_max: z.number().nullable(),
      long_run_minutes_firm: z.boolean().nullable(),
      run_level: LevelSchema.nullable(),
      run_gap: z.enum(["none", "lt3m", "3to12m", "gt12m", "never"]).nullable(),
      /** Stresstest 14: the card's running goals; absent = none named. */
      aims: z
        .array(z.enum(["fitness", "faster", "longer"]))
        .max(3)
        .optional(),
      /** More than 10 runs in the last three months; absent or null = unknown. */
      runs_regularly: z.boolean().nullable().optional(),
      /** Months of running at least; absent = a plan from before 26.12.2026. */
      experience_months: z.number().nullable().optional(),
      /** The user's yes to jumps; absent = not asked or no. */
      jumps: z.boolean().optional(),
    })
    .nullable(),
  mobility: z
    .object({
      stiff_areas: z.array(z.string()).max(10),
      morning_minutes: z
        .union([z.literal(5), z.literal(10), z.literal(15)])
        .nullable(),
      morning_weekdays: z.array(IsoWeekdaySchema).nullable(),
      sessions_per_week: z.number().nullable(),
      sessions_minutes: z
        .union([z.literal(15), z.literal(20), z.literal(30)])
        .nullable(),
      placement: z
        .enum(["own_days", "after_strength", "arnold_decides"])
        .nullable(),
    })
    .nullable(),
});

export const PlannerProfilePatchSchema = z.object({
  days_per_week: z.number().optional(),
  /** Strength days within `days_per_week`, with strength and running. */
  strength_days_per_week: z.number().int().min(1).max(7).optional(),
  training_days: z.array(IsoWeekdaySchema).nullable().optional(),
  session_minutes: z.number().optional(),
  run_placement: RunPlacementSchema.optional(),
  priority_override: PrioritySchema.nullable().optional(),
  split: PlannerProfileSchema.shape.split.optional(),
  place_by_weekday: PlannerProfileSchema.shape.place_by_weekday.optional(),
  supersets_allowed: z.boolean().optional(),
  run: z
    .object({
      runs_per_week: z.number().nullable().optional(),
      long_run_weekday: IsoWeekdaySchema.nullable().optional(),
      long_run_minutes_max: z.number().nullable().optional(),
      long_run_minutes_firm: z.boolean().nullable().optional(),
    })
    .optional(),
});

export const PlannerStateSchema = z.object({
  week_start_local: z.string(),
  today_local: z.string(),
  plan_start_date: z.string(),
  completed: z.object({
    strength: z.number(),
    runs: z.number(),
    mobility: z.number(),
  }),
  days_to_race: z.number().nullable(),
  days_since_race: z.number().nullable(),
  last_race_distance: z.enum(["5k", "10k", "half_marathon"]).nullable(),
  longest_30d_min: z.number().nullable(),
  last_week_run_minutes: z.number().nullable(),
  strength_gap_days: z.number().nullable(),
  run_gap_days: z.number().nullable(),
  run_block_start_date: z.string().nullable(),
  run_build_week: z.number().nullable(),
  weeks_since_lighter_week: z.number().nullable(),
  days_since_lighter_week: z.number().nullable(),
  leg_block_week: z.number().nullable(),
  plyo_block_week: z.number().nullable(),
  lighter_week: z.enum(["strength", "overload"]).nullable(),
});

/* -------------------------------------------------------------- 4.2 traits */

export const ExerciseTraitsSchema = z.object({
  exercise_id: z.string(),
  pattern: PatternSchema,
  leg_damage: LegDamageSchema,
  area_load: z.partialRecord(
    BodyAreaSchema,
    z.object({ level: z.enum(["medium", "high"]), reviewed: z.boolean() }),
  ),
  core_type: CoreTypeSchema.nullable(),
  runner_slot_types: z.array(RunnerSlotTypeSchema),
  measure: z.enum(["reps", "seconds"]),
  hold_s: z.number().nullable(),
  plyo: z
    .object({
      contact_class: PlyoContactClassSchema,
      contacts_per_rep: z.number(),
    })
    .nullable(),
  delt_head: DeltHeadSchema.nullable(),
  push_angle: PushAngleSchema.nullable(),
  isolation_group: z.enum(["shoulder", "arms", "chest_back"]).nullable(),
  main_ok: z.boolean(),
  compound: z.boolean(),
  unilateral: z.boolean(),
  long_setup: z.boolean(),
  derived: z.boolean(),
});

export const PlannerExerciseSchema = z.object({
  exercise_id: z.string(),
  name_de: z.string(),
  status: z.enum(["active", "retired"]),
  family_key: z.string(),
  muscle_group: z.string(),
  primary_muscles: z.array(z.string()),
  secondary_muscles: z.array(z.string()),
  mechanic: z.enum(["compound", "isolation"]).nullable(),
  kind: z.string().nullable(),
  level: z.string().nullable(),
  needs: z.array(z.string()),
  default_execution_mode: z.string().nullable(),
});

export const CountedItemSchema = z.object({
  exercise_id: z.string(),
  sets: z.number().nullable(),
  target_rir: z.number().nullable(),
  reps_max: z.number().nullable(),
  target_seconds: z.number().nullable(),
  warmup_drill: z.boolean(),
});

export const LegLoadSchema = z.object({
  level: LegLoadLevelSchema,
  leg_sets: z.number().nullable(),
  plyo_contacts: z
    .object({ low: z.number(), high: z.number(), drop: z.number() })
    .nullable(),
  high_damage_low_rir: z.boolean(),
  unknown: z.boolean(),
  reasons: z.array(LegLoadReasonSchema),
});

/* ---------------------------------------------------------- 4.3 week template */

export const SessionSlotSchema = z.object({
  slot_id: z.string(),
  required: z.boolean(),
  optional: z.boolean(),
  pattern: PatternSchema,
  role: SlotRoleSchema,
  sets_min: z.number(),
  sets_max: z.number(),
  sets_target: z.number(),
  reps_min: z.number().nullable(),
  reps_max: z.number().nullable(),
  target_seconds: z.number().nullable(),
  target_rir: z.number().nullable(),
  rest_s: z.number(),
  set_scheme: z.enum(["straight", "top_backoff"]),
  warmup_sets: z.number(),
  leg_damage_max: LegDamageSchema,
  runner_slot_type: StrengthRunnerSlotTypeSchema.nullable(),
  filter: z.object({
    patterns: z.array(PatternSchema),
    roles_ok: z.array(SlotRoleSchema),
    core_types: z.array(CoreTypeSchema).nullable(),
    delt_heads: z.array(DeltHeadSchema).nullable(),
    push_angle_differs_from: z.string().nullable(),
    measure: z.enum(["reps", "seconds"]).nullable(),
    exclude_high_area: z.array(BodyAreaSchema),
    exclude_jumps_and_fast_lifts: z.boolean(),
    place: PlaceSchema.nullable(),
    unilateral: z.boolean().nullable(),
    main_ok: z.boolean().nullable(),
    level_max: LevelSchema.nullable(),
    // OR-38 (VA-3): optional filter fields of the slot templates.
    isolation_groups: z
      .array(z.enum(["shoulder", "arms", "chest_back"]))
      .nullable()
      .optional(),
    primary_muscles_any: z.array(z.string()).nullable().optional(),
    unilateral_or_machine: z.boolean().optional(),
    squat_unilateral_only: z.boolean().optional(),
    leg_damage_in: z.array(LegDamageSchema).nullable().optional(),
    exclude_ids: z.array(z.string()).optional(),
  }),
  superset_with: z.string().nullable(),
  representative_id: z.string().nullable().optional(),
  group_credits: z.partialRecord(VolumeGroupSchema, z.number()).optional(),
});

export const SessionTemplateSchema = z.object({
  session_key: z.string(),
  template: SessionTemplateKeySchema,
  name_de: z.string(),
  weekday: IsoWeekdaySchema.nullable(),
  leg_load: LegLoadLevelSchema,
  supplementary: z.boolean(),
  wave_day: z.enum(["A", "B"]).nullable(),
  slots: z.array(SessionSlotSchema),
  general_warmup_min: z.number(),
  budget_min: z.number(),
  planned_min: z.number().nullable(),
  cardio_finisher_min: z.number().nullable(),
  mobility_after_min: z.number().nullable(),
  combine_run_min: z.number().nullable(),
  superset_pairs: z.array(z.tuple([z.string(), z.string()])),
});

export const RunSlotSchema = z.object({
  run_slot_id: z.string(),
  weekday: IsoWeekdaySchema.nullable(),
  run_type: z.string(),
  intensity_class: IntensityClassSchema,
  counts_as_hard: z.boolean(),
  long: z.boolean(),
  is_race: z.boolean(),
  leg_demanding: z.boolean(),
  minutes_min: z.number(),
  minutes_max: z.number(),
  budget_min: z.number(),
  placement: z.enum(["own_day", "after_strength"]),
  after_session_key: z.string().nullable(),
});

export const CardioSlotSchema = z.object({
  cardio_slot_id: z.string(),
  weekday: IsoWeekdaySchema.nullable(),
  minutes: z.number(),
  intensity: IntensityClassSchema,
  counts_as_hard: z.boolean(),
  modality: CardioModalitySchema,
});

export const MobilitySlotSchema = z.object({
  mobility_slot_id: z.string(),
  kind: z.enum(["morning", "session", "after_strength", "warmup"]),
  before: z.enum(["run", "leg_day", "strength", "hard_run"]).nullable(),
  weekdays: z.array(IsoWeekdaySchema),
  minutes: z.number(),
  require_runner_type_7: z.boolean(),
  require_feet: z.boolean(),
  pre_training: z.boolean(),
  areas: z.array(z.string()),
});

export const TemplateDaySchema = z.object({
  weekday: IsoWeekdaySchema,
  kind: z.enum([
    "rest",
    "strength",
    "run",
    "strength_run",
    "cardio",
    "mobility_only",
  ]),
  leg_load: LegLoadLevelSchema,
  leg_sets: z.number(),
  place: PlaceSchema.nullable(),
  session_key: z.string().nullable(),
  run_slot_ids: z.array(z.string()),
  cardio_slot_ids: z.array(z.string()),
  mobility_slot_ids: z.array(z.string()),
  order: z.enum(["strength_first", "run_first"]).nullable(),
});

const WeeklySetsEntrySchema = z.object({
  target: z.number(),
  allowed_min: z.number(),
  allowed_max: z.number(),
  range_min: z.number(),
  range_max: z.number(),
});

export const WeekTemplateSchema = z.object({
  planner_version: z.string(),
  mode: PlannerModeSchema,
  status: z.enum(["ok", "needs_input", "conflict"]),
  missing: z.array(z.string()),
  conflicts: z.array(
    z.object({
      code: PlanRuleCodeSchema,
      detail_de: z.string(),
      options: z.array(PlannerProfilePatchSchema),
      options_de: z.array(z.string()),
    }),
  ),
  priority: PrioritySchema,
  priority_reason: PriorityReasonSchema,
  levels: z.object({
    strength: LevelSchema.nullable(),
    run: LevelSchema.nullable(),
  }),
  days: z.array(TemplateDaySchema),
  sessions: z.array(SessionTemplateSchema),
  runs: z.array(RunSlotSchema),
  cardio: z.array(CardioSlotSchema),
  mobility: z.array(MobilitySlotSchema),
  leg_split: z.boolean(),
  weekly_sets: z.partialRecord(VolumeGroupSchema, WeeklySetsEntrySchema),
  leg_sets_per_week: z.number().nullable(),
  calf_sets_per_week: z.number().nullable(),
  core_sets_per_week: z.number().nullable(),
  max_hard_runs: z.number(),
  max_hard_units_week: z.number(),
  heavy_days_max: z.number().nullable(),
  cardio_minutes_week: z
    .object({ target: z.number(), planned: z.number(), gap: z.number() })
    .nullable(),
  assumptions: z.array(
    z.object({
      field: z.string(),
      assumed: z.union([z.string(), z.number(), z.boolean()]),
      reason_code: AssumptionReasonSchema,
    }),
  ),
  decisions: z.array(
    z.object({
      reason_code: DecisionReasonSchema,
      priority: z.union([z.literal(1), z.literal(2)]),
      text_de: z.string(),
      data: PlannerDataSchema,
    }),
  ),
  notices: z.array(
    z.object({ code: PlannerNoticeCodeSchema, data: PlannerDataSchema }),
  ),
  feasibility: z.object({
    level: z.enum(["ok", "tight", "unrealistic"]),
    codes: z.array(FeasibilityCodeSchema),
    options_de: z.array(z.string()),
  }),
});

export const DayPlanSchema = z.object({
  date_local: z.string(),
  weekday: IsoWeekdaySchema,
  kind: TemplateDaySchema.shape.kind,
  leg_load: LegLoadLevelSchema,
  strength: z
    .object({
      session_key: z.string(),
      slots: z.array(
        z.object({
          slot_id: z.string(),
          sets_target: z.number(),
          target_rir: z.number().nullable(),
          rest_s: z.number(),
          target_seconds: z.number().nullable(),
          set_scheme: z.enum(["straight", "top_backoff"]),
        }),
      ),
      planned_min: z.number().nullable(),
      combine_run_min: z.number().nullable().optional(),
    })
    .nullable(),
  runs: z.array(
    z.object({
      run_slot_id: z.string(),
      run_type: z.string(),
      minutes: z.number(),
      counts_as_hard: z.boolean(),
      long: z.boolean(),
      is_race: z.boolean(),
      downgraded: z.boolean(),
    }),
  ),
  cardio: z.array(
    z.object({
      cardio_slot_id: z.string(),
      minutes: z.number(),
      intensity: IntensityClassSchema,
      modality: CardioModalitySchema,
      downgraded: z.boolean(),
    }),
  ),
  mobility_slot_ids: z.array(z.string()),
  skipped: z.boolean(),
});

export const WeekScaffoldSchema = z.object({
  planner_version: z.string(),
  week_start_local: z.string(),
  modifiers: z.array(
    z.enum([
      "partial_week",
      "ramp",
      "run_deload",
      "lighter_strength",
      "lighter_overload",
      "taper",
      "reentry_strength",
      "reentry_run",
      "post_race",
      "run_walk",
      "first_28_days",
      "inactive_start",
      "start_low_volume",
    ]),
  ),
  days: z.array(DayPlanSchema),
  max_hard_runs: z.number(),
  max_hard_units_week: z.number(),
  hard_units_planned: z.number(),
  weekly_sets_target: z.partialRecord(VolumeGroupSchema, z.number()),
  leg_sets_week: z.number().nullable(),
  planned_load_au: z.number().nullable(),
  notices: z
    .array(z.object({ code: PlannerNoticeCodeSchema, data: PlannerDataSchema }))
    .optional(),
});

export const StoredScaffoldSchema = z.discriminatedUnion("kind", [
  z.object({
    format: z.literal(1),
    kind: z.literal("planned"),
    planner_version: z.string(),
    rules_version: z.string(),
    session_time_version: z.string(),
    inputs_hash: z.string(),
    profile: PlannerProfileSchema,
    template: WeekTemplateSchema,
    standard_week: WeekScaffoldSchema,
    reference_load_au: z.number().nullable(),
    bindings: z.record(z.string(), z.string()),
    built_in_findings: z.array(z.string()).optional(),
    kept_days: z
      .object({ taken: z.boolean(), notes: z.array(z.string()) })
      .optional(),
    created_at_utc: z.string(),
  }),
  z.object({
    format: z.literal(1),
    kind: z.literal("analysis"),
    reason: z.enum(["own_plan", "imported"]),
    planner_version: z.string(),
    created_at_utc: z.string(),
  }),
]);

export const CandidateSchema = z.object({
  exercise_id: z.string(),
  name_de: z.string(),
  why: z.array(z.string()),
});

/* ------------------------------------------------------ 4.4 findings, overrides */

export const OverrideScopeSchema = z.object({
  session_id: z.string().optional(),
  run_session_id: z.string().optional(),
  weekday: IsoWeekdaySchema.optional(),
  muscle_group: VolumeGroupSchema.optional(),
});

export const PlanRuleSpecSchema = z.object({
  code: PlanRuleCodeSchema,
  class: RuleClassSchema,
  rule_ids: z.array(z.string()),
  text_de: z.string(),
  fix_hint_de: z.string().nullable(),
  overridable_scope: z
    .array(z.enum(["session_id", "run_session_id", "weekday", "muscle_group"]))
    .nullable(),
  source: z.enum(["plan_check", "runtime"]),
  analysis: z.enum(["keep_hard", "hint"]),
  analysis_weight: z
    .union([z.literal(1), z.literal(2), z.literal(3), z.literal(4)])
    .nullable(),
  evidence: EvidenceSchema,
});

export const FindingSchema = z.object({
  code: PlanRuleCodeSchema,
  class: RuleClassSchema,
  rule_id: z.string(),
  source: z.literal("plan_check"),
  message_de: z.string(),
  fix_hint_de: z.string().nullable(),
  drawback_de: z.string().nullable(),
  scope: OverrideScopeSchema,
  status: z.enum(["open", "overridden_pending", "overridden", "analysis"]),
  data: PlannerDataSchema,
});

export const OverrideSchema = z.object({
  code: PlanRuleCodeSchema,
  scope: OverrideScopeSchema,
  user_wording: z.string(),
  value: z.number().optional(),
  drawback_de: z.string(),
  created_at: z.string(),
  plan_version: z.string(),
});

export const CheckContextSchema = z.object({
  week_state: PlannerStateSchema.nullable(),
  version_state: z.enum(["draft", "active"]),
  hints_already_reported: z.array(PlanRuleCodeSchema),
  user_changed: z.boolean().optional(),
  built_in_findings: z.array(z.string()).readonly().optional(),
  trained_item_ids: z.array(z.string()).readonly().optional(),
});

export const EvaluationResultSchema = z.object({
  mode: z.enum(["planned", "analysis"]),
  findings: z.array(FindingSchema),
  passes: z.boolean(),
  unused_overrides: z.array(z.number()),
  weekly_sets: z.partialRecord(VolumeGroupSchema, z.number().nullable()),
  leg_load_by_weekday: z.partialRecord(IsoWeekdaySchema, LegLoadSchema),
  hard_units: z.number(),
});

/* --------------------------------------------------------- 4.8 brief, picks */

export const BriefWeekSchema = z.object({
  priority: PrioritySchema,
  /** The plan in two sentences, from Arnold's own figures (05.12.2026). */
  why_de: z.array(z.string()).max(2).optional(),
  /** Every further fitting exercise per pattern as [exercise_id, name_de] (05.12.2026). */
  more_exercises: z
    .array(
      z.object({
        pattern: PatternSchema,
        exercises: z.array(z.tuple([z.string(), z.string()])),
      }),
    )
    .optional(),
  days: z.array(
    z.object({
      weekday: IsoWeekdaySchema,
      kind: TemplateDaySchema.shape.kind,
      leg_load: LegLoadLevelSchema,
      session_key: z.string().nullable(),
      runs: z.array(z.string()),
    }),
  ),
  sessions: z.array(
    z.object({
      session_key: z.string(),
      name_de: z.string(),
      weekday: IsoWeekdaySchema.nullable(),
      planned_min: z.number().nullable(),
      supplementary: z.boolean(),
      slots: z.array(
        z.object({
          slot_id: z.string(),
          required: z.boolean(),
          pattern: PatternSchema,
          role: SlotRoleSchema,
          sets: z.number(),
          /** Good range of sets for this place; the model may choose within it (05.12.2026). */
          sets_range: z.tuple([z.number(), z.number()]).optional(),
          reps: z.tuple([z.number(), z.number()]).nullable(),
          target_seconds: z.number().nullable(),
          candidates: z.array(CandidateSchema),
        }),
      ),
    }),
  ),
  runs: z.array(
    z.object({
      run_slot_id: z.string(),
      weekday: IsoWeekdaySchema.nullable(),
      run_type: z.string(),
      minutes: z.tuple([z.number(), z.number()]),
      placement: RunSlotSchema.shape.placement,
    }),
  ),
  cardio: z.array(
    z.object({
      cardio_slot_id: z.string(),
      weekday: IsoWeekdaySchema.nullable(),
      minutes: z.number(),
      intensity: IntensityClassSchema,
      modality: CardioModalitySchema,
    }),
  ),
  assumptions: WeekTemplateSchema.shape.assumptions,
  notices: WeekTemplateSchema.shape.notices,
  feasibility: WeekTemplateSchema.shape.feasibility,
  conflicts: WeekTemplateSchema.shape.conflicts,
});

export const SlotPickSchema = z.object({
  slot_id: z.string(),
  exercise_id: z.string(),
  target_sets: z.number().optional(),
  rep_min: z.number().optional(),
  rep_max: z.number().optional(),
  target_seconds: z.number().optional(),
});
