/**
 * The training plan contract: domain objects, typed edit operations and the
 * input/output schemas of every plan MCP tool.
 *
 * Three rules shape everything here.
 *
 * First, a plan is never a fixed split. `split_key` and `session_name` are free
 * text, the number of sessions is unbounded, and no identifier, label or code
 * path depends on "Push", "Pull" or "Legs". A plan with one recurring session is
 * as valid as one with seven.
 *
 * Second, the domain objects are a *projection* of the six Arnold tables, never
 * a second source of truth. A `TrainingSession` exists because PLAN_ITEMS rows
 * share a `session_id`; it is not a row of its own. That is why the schema below
 * carries `persisted` and why an empty session cannot be stored — see
 * `PLAN_SCHEMA_LIMITS`.
 *
 * Third, every write names the exact version and revision it expects. There is
 * no "save the plan" operation that takes whatever the client currently holds:
 * the client states which revision it edited, and the server refuses anything
 * else.
 */
import {
  EXERCISE_KINDS,
  EXERCISE_LEVELS,
  EXERCISE_MECHANICS,
  MUSCLES,
  EQUIPMENT,
} from "./exercise-starter-catalog.js";
import { PlanExplanationSchema } from "./plan-explanation.js";
import { z } from "zod";
import { toolErrorSchema } from "./write-recovery.js";
import {
  ArnoldExecutionModeSchema,
  ArnoldExerciseRoleSchema,
  ArnoldSetSchemeSchema,
  ArnoldTargetRirSchema,
  ArnoldIdSchema,
  ArnoldLoadBasisSchema,
  ArnoldPlanItemSchema,
  ArnoldPlanVersionSchema,
  ArnoldUtcTimestampSchema,
  ARNOLD_SCHEMA_ID,
  ArnoldSchemaVersionSchema,
} from "./arnold-schema-v1.js";
import { RunSessionTemplateSchema, RunTypeSchema } from "./run-contract.js";
import { MobilityExerciseIdSchema } from "./mobility-catalog.js";
import {
  MobilityKindSchema,
  MobilityTemplateSchema,
  PlanMobilityPlacementSchema,
  checkMobilitySessionShape,
  type PlanMobilityPlacement,
} from "./mobility-contract.js";

export {
  PlanMobilityPlacementSchema,
  checkMobilitySessionShape,
  type PlanMobilityPlacement,
};
import { WatchDeliverySchema } from "./watch-contract.js";
import {
  CandidateSchema,
  CardioModalitySchema,
  FindingSchema,
  IsoWeekdaySchema,
  LegLoadLevelSchema,
  OverrideSchema,
  OverrideScopeSchema,
  PatternSchema,
  PlanRuleCodeSchema,
  PlannerProfilePatchSchema,
  SlotPickSchema,
  SlotRoleSchema,
} from "./planner-contract.js";

export const PLAN_CONTRACT = "arnold.plan/1";

const id = ArnoldIdSchema;
const positiveInt = z.number().int().positive();
const nonnegativeInt = z.number().int().nonnegative();
const name = z
  .string()
  .min(1)
  .max(120)
  .refine((v) => v.trim().length > 0, "Name darf nicht leer sein.");
const notes = z.string().max(2000);
const request = { request_id: z.string().min(1).max(128) };
const planRow = ArnoldPlanVersionSchema.unwrap().shape;
const itemRow = ArnoldPlanItemSchema.unwrap().shape;

/**
 * What the current data model cannot represent.
 *
 * These are product-visible limits, not implementation details, so they travel
 * with the contract and are surfaced in tool output rather than discovered by a
 * user whose change silently vanished.
 */
export const PLAN_SCHEMA_LIMITS = [
  "EMPTY_SESSION_NOT_PERSISTABLE",
  "NO_SESSION_TABLE",
  "NO_PLAN_ITEM_TIMESTAMPS",
  "SINGLE_ACTIVE_PLAN_ONLY",
] as const;
export const PlanSchemaLimitSchema = z.enum(PLAN_SCHEMA_LIMITS);
export type PlanSchemaLimit = z.infer<typeof PlanSchemaLimitSchema>;

export const PLAN_SCHEMA_LIMIT_TEXT: Record<PlanSchemaLimit, string> = {
  EMPTY_SESSION_NOT_PERSISTABLE:
    "Eine Trainingseinheit ohne Übung kann nicht gespeichert werden, weil eine Einheit nur über ihre Planpositionen existiert. Sie wird nicht gespeichert.",
  NO_SESSION_TABLE:
    "Es gibt keine SESSIONS-Tabelle. Name und Reihenfolge einer Einheit liegen auf jeder ihrer Planpositionen und werden gemeinsam geändert.",
  NO_PLAN_ITEM_TIMESTAMPS:
    "PLAN_ITEMS führt keine Zeitstempel. Der Änderungszeitpunkt einer Planposition wird über updated_at_utc der Planversion abgebildet.",
  SINGLE_ACTIVE_PLAN_ONLY:
    "Je Tracker ist genau eine aktive Planversion zulässig. Mehrere parallel aktive Pläne sind in V1 ausgeschlossen.",
};

/** Targets and execution of one planned exercise. All fields are optional. */
export const PlannedExerciseTargetsSchema = z.strictObject({
  target_sets: itemRow.target_sets,
  rep_min: itemRow.rep_min,
  rep_max: itemRow.rep_max,
  target_load_kg: itemRow.target_load_kg,
  target_load_basis: itemRow.target_load_basis,
  target_execution_mode: itemRow.target_execution_mode,
  target_implement_count: itemRow.target_implement_count,
  rest_seconds: itemRow.rest_seconds,
  notes: notes.nullable(),
  /** main, secondary or accessory; null when not stated. */
  exercise_role: ArnoldExerciseRoleSchema.nullable(),
  /** Repetitions in reserve the working sets aim for; null when not stated. */
  target_rir: ArnoldTargetRirSchema.nullable(),
  /** top_backoff: a heavy first set, then lighter sets; null: one weight. */
  set_scheme: ArnoldSetSchemeSchema.nullable(),
  /**
   * Hold time in seconds instead of repetitions (016, W1-03); absent or null
   * when none. Never together with rep_min/rep_max (data contract). `slot_id`
   * is deliberately not here: it is a server field the model never sets.
   */
  target_seconds: itemRow.target_seconds.nullish(),
  /** Superset group 1 to 20 (016, W1-03); absent or null when none. */
  superset_group: itemRow.superset_group.nullish(),
});
export type PlannedExerciseTargets = z.infer<
  typeof PlannedExerciseTargetsSchema
>;
const partialTargets = PlannedExerciseTargetsSchema.partial();

/** One exercise inside one session, with the catalog label resolved for display. */
export const PlannedExerciseSchema = z.strictObject({
  plan_item_id: id,
  session_id: id,
  exercise_id: id,
  /** Resolved from EXERCISES; display only. Never an identity. */
  exercise_name: z.string(),
  exercise_equipment: z.string(),
  exercise_primary_muscle: z.string(),
  /** False when the catalog entry is retired, so the UI can mark it. */
  exercise_active: z.boolean(),
  exercise_order: positiveInt,
  ...PlannedExerciseTargetsSchema.shape,
  /** The user stated or trained this weight (018). Absent: not stated. */
  load_confirmed: itemRow.load_confirmed,
  status: itemRow.status,
  row_revision: positiveInt,
});
export type PlannedExercise = z.infer<typeof PlannedExerciseSchema>;

/** A planned training day or session type. Its name is free text. */
export const TrainingSessionSchema = z.strictObject({
  session_id: id,
  session_name: z.string(),
  session_order: positiveInt,
  exercises: z.array(PlannedExerciseSchema),
  /** Tombstoned positions, counted but not listed. */
  removed_exercise_count: nonnegativeInt,
  /** Usual ISO weekday of the session, 1 = Monday; null or absent = none. */
  preferred_weekday: z.number().int().min(1).max(7).nullable().optional(),
  /**
   * Minutes of easy cardio after the strength part (fat loss, OBP-001);
   * null or absent = none. The watch does not show it yet.
   */
  cardio_finisher_min: z.number().int().min(5).max(30).nullable().optional(),
  /**
   * False only for a session the editor holds locally that has no storable
   * position yet. A session read back from storage is always persisted.
   */
  persisted: z.boolean(),
});
export type TrainingSession = z.infer<typeof TrainingSessionSchema>;

/**
 * A run session of a plan version ("Laufeinheit", RUN-008): what kind of run
 * on which usual weekday, with the starting bounds of the run engine. It
 * shares the session_id space of the version with the strength sessions.
 */
export const PlanRunSessionSchema = z.strictObject({
  plan_run_session_id: id,
  session_id: id,
  session_name: z.string(),
  session_order: positiveInt,
  run_type: RunTypeSchema,
  template: RunSessionTemplateSchema,
  /** ISO weekday, 1 = Monday; null = no preference. */
  preferred_weekday: z.number().int().min(1).max(7).nullable(),
  status: z.enum(["active", "removed"]),
  row_revision: positiveInt,
  /** Own day or right after a strength session (016); absent: not stated. */
  placement: z.enum(["own_day", "after_strength"]).optional(),
  /** The strength session the run follows; only with `after_strength`. */
  after_session_id: id.optional(),
  /** A race (016); absent: no race. */
  is_race: z.boolean().optional(),
});
export type PlanRunSession = z.infer<typeof PlanRunSessionSchema>;

/** ISO weekday, 1 = Monday. */
const isoWeekday = z.number().int().min(1).max(7);

/**
 * A mobility routine of a plan version (ARN-MOB): the morning routine on
 * chosen weekdays, or a mobility session on its own day or after a strength
 * session. It shares the session_id space of the version with the strength
 * and run sessions. The seconds of `template` are always Arnold's.
 */
export const PlanMobilitySessionSchema = z
  .strictObject({
    plan_mobility_session_id: id,
    session_id: id,
    session_name: z.string(),
    session_order: positiveInt,
    kind: MobilityKindSchema,
    placement: PlanMobilityPlacementSchema,
    weekdays: z.array(isoWeekday).max(7),
    after_session_id: id.nullable(),
    minutes: positiveInt,
    template: MobilityTemplateSchema,
    status: z.enum(["active", "removed"]),
    row_revision: positiveInt,
  })
  .superRefine(checkMobilitySessionShape);
export type PlanMobilitySession = z.infer<typeof PlanMobilitySessionSchema>;

/**
 * An own cardio session of a plan version (016, AB-60, W1-03). Arnold builds
 * it from the week scaffold; the user may move or resize it by edit. It shares
 * the session_id space of the version with the other session kinds.
 */
export const TrainingPlanCardioSessionSchema = z.strictObject({
  plan_cardio_session_id: id,
  session_id: id,
  session_name: z.string(),
  session_order: positiveInt,
  /** ISO weekday, 1 = Monday; null or absent = no fixed day. */
  preferred_weekday: isoWeekday.nullable().optional(),
  minutes: z.number().int().min(10).max(90),
  intensity: z.enum(["easy", "moderate", "hard"]),
  modality: CardioModalitySchema,
  status: z.enum(["active", "removed"]),
  row_revision: positiveInt,
});
export type TrainingPlanCardioSession = z.infer<
  typeof TrainingPlanCardioSessionSchema
>;

/**
 * What a plan says about the week scaffold it came from, for display: days,
 * leg load and places without a candidate. Never the profile (W1-03).
 */
export const ScaffoldSummarySchema = z.strictObject({
  kind: z.enum(["planned", "analysis"]),
  planner_version: z.string(),
  days: z
    .array(
      z.strictObject({
        weekday: IsoWeekdaySchema,
        leg_load: LegLoadLevelSchema,
        session_key: z.string().nullable(),
      }),
    )
    .optional(),
  slots_without_candidates: z.array(z.string()).optional(),
});
export type ScaffoldSummary = z.infer<typeof ScaffoldSummarySchema>;

/** One recorded exception as the user sees it (no internals). */
export const OverrideViewSchema = OverrideSchema.pick({
  code: true,
  scope: true,
  user_wording: true,
  drawback_de: true,
  created_at: true,
});
export type OverrideView = z.infer<typeof OverrideViewSchema>;

/**
 * An exception as a caller states it (create_training_plan, set_plan_override).
 * The server validates wording length, class and limit with its own codes
 * (OVERRIDE_*), not with Zod, and fills `drawback_de`, `created_at` and
 * `plan_version`.
 */
export const OverrideInputSchema = z.strictObject({
  code: PlanRuleCodeSchema,
  scope: OverrideScopeSchema.optional(),
  user_wording: z.string().max(2000),
  value: z.number().optional(),
});
export type OverrideInput = z.infer<typeof OverrideInputSchema>;

/** The route a server runs: tells the surface which cards and fields apply. */
export const PlannerRouteSchema = z.enum(["v1", "v2"]);

/** One place of the week template with its candidates, for the editor. */
export const EditorSlotSchema = z.strictObject({
  slot_id: z.string(),
  session_key: z.string().nullable(),
  pattern: PatternSchema,
  role: SlotRoleSchema,
  required: z.boolean(),
  sets: z.number(),
  reps: z.tuple([z.number(), z.number()]).nullable(),
  target_seconds: z.number().nullable(),
  /** At most 8, best first. */
  candidates: z.array(CandidateSchema).max(8),
});
export type EditorSlot = z.infer<typeof EditorSlotSchema>;

/** One immutable-once-activated state of a plan. */
export const TrainingPlanVersionSchema = z.strictObject({
  plan_version_id: id,
  plan_family_id: id,
  version_no: positiveInt,
  name: z.string(),
  split_key: planRow.split_key,
  status: planRow.status,
  goal_key: planRow.goal_key,
  days_per_week: planRow.days_per_week,
  activated_at_utc: planRow.activated_at_utc,
  retired_at_utc: planRow.retired_at_utc,
  created_at_utc: ArnoldUtcTimestampSchema,
  updated_at_utc: ArnoldUtcTimestampSchema,
  row_revision: positiveInt,
  sessions: z.array(TrainingSessionSchema),
  /** Run sessions; absent while the version has none. */
  run_sessions: z.array(PlanRunSessionSchema).optional(),
  /** Mobility routines; absent while the version has none. */
  mobility_sessions: z.array(PlanMobilitySessionSchema).optional(),
  /** Own cardio sessions (AB-60); absent while the version has none. */
  cardio_sessions: z.array(TrainingPlanCardioSessionSchema).optional(),
  /** The week scaffold in short; absent for a plan without one. */
  scaffold: ScaffoldSummarySchema.optional(),
  /** Recorded exceptions; absent while there are none. */
  overrides: z.array(OverrideViewSchema).optional(),
  /** Why the plan looks the way it does; absent when none was written. */
  explanation: PlanExplanationSchema.optional(),
  session_count: nonnegativeInt,
  exercise_count: nonnegativeInt,
  /** True while content may still be edited, i.e. exactly for a draft. */
  editable: z.boolean(),
  /** Completed workouts already bound to this version; never changed by an edit. */
  workout_count: nonnegativeInt,
});
export type TrainingPlanVersion = z.infer<typeof TrainingPlanVersionSchema>;

/** Compact row for listings and history. */
export const TrainingPlanVersionSummarySchema = z.strictObject({
  plan_version_id: id,
  plan_family_id: id,
  version_no: positiveInt,
  name: z.string(),
  split_key: planRow.split_key,
  status: planRow.status,
  goal_key: planRow.goal_key,
  days_per_week: planRow.days_per_week,
  activated_at_utc: planRow.activated_at_utc,
  retired_at_utc: planRow.retired_at_utc,
  created_at_utc: ArnoldUtcTimestampSchema,
  updated_at_utc: ArnoldUtcTimestampSchema,
  row_revision: positiveInt,
  session_count: nonnegativeInt,
  exercise_count: nonnegativeInt,
  workout_count: nonnegativeInt,
  session_names: z.array(z.string()),
});
export type TrainingPlanVersionSummary = z.infer<
  typeof TrainingPlanVersionSummarySchema
>;

/** The logical plan family: one routine across all of its versions. */
export const TrainingPlanSchema = z.strictObject({
  plan_family_id: id,
  /** Name of the newest version; a family has no name of its own in the schema. */
  name: z.string(),
  active_plan_version_id: id.nullable(),
  latest_version_no: positiveInt,
  draft_plan_version_ids: z.array(id),
  versions: z.array(TrainingPlanVersionSummarySchema),
});
export type TrainingPlan = z.infer<typeof TrainingPlanSchema>;

/**
 * A plan version together with its provenance.
 *
 * Used for the version an editor is working on and for the one a write
 * produced, so a caller always learns what a change was derived from.
 */
export const PlanDraftSchema = z.strictObject({
  version: TrainingPlanVersionSchema,
  /** The version this draft was derived from, when it was. */
  based_on_plan_version_id: id.nullable(),
  /** Schema limits that currently affect this draft. */
  schema_limits: z.array(PlanSchemaLimitSchema),
});
export type PlanDraft = z.infer<typeof PlanDraftSchema>;

/* ------------------------------------------------------------------ changes */

export const PLAN_CHANGE_KINDS = [
  "plan_renamed",
  "plan_metadata_changed",
  "session_added",
  "session_removed",
  "session_renamed",
  "session_reordered",
  "exercise_added",
  "exercise_removed",
  "exercise_replaced",
  "exercise_reordered",
  "targets_changed",
  "execution_changed",
  "override_recorded",
  "override_removed",
  "superset_changed",
] as const;
export const PlanChangeKindSchema = z.enum(PLAN_CHANGE_KINDS);
export type PlanChangeKind = z.infer<typeof PlanChangeKindSchema>;

/**
 * One traceable difference between two plan states.
 *
 * Both machine-readable (`kind`, ids, `field`, `before`, `after`) and
 * ready for a compact UI (`label`), so a change summary needs no second
 * interpretation layer in React.
 */
export const PlanChangeSchema = z.strictObject({
  kind: PlanChangeKindSchema,
  session_id: id.nullable(),
  session_name: z.string().nullable(),
  plan_item_id: id.nullable(),
  exercise_id: id.nullable(),
  exercise_name: z.string().nullable(),
  field: z.string().nullable(),
  before: z.string().nullable(),
  after: z.string().nullable(),
  label: z.string(),
  /** What a new exercise or unit brings, in words: "3 × 40 s". */
  detail: z.string().optional(),
});
export type PlanChange = z.infer<typeof PlanChangeSchema>;

/**
 * What taking a version over does to a confirmed adjustment for a while
 * (UX-008): it follows the change, falls away, or goes on without it.
 */
export const PlanAdjustmentEffectSchema = z.strictObject({
  outcome: z.enum(["carried", "ended", "unchanged"]),
  /** True while the adjustment applies today. */
  running: z.boolean(),
  start_date_local: z.iso.date(),
  end_date_local: z.iso.date(),
  /** For the user, true before and after the yes. */
  message: z.string(),
});
export type PlanAdjustmentEffect = z.infer<typeof PlanAdjustmentEffectSchema>;

export const PlanVersionComparisonSchema = z.strictObject({
  from: TrainingPlanVersionSummarySchema,
  to: TrainingPlanVersionSummarySchema,
  same_family: z.boolean(),
  changes: z.array(PlanChangeSchema),
  summary: z.strictObject({
    sessions_added: nonnegativeInt,
    sessions_removed: nonnegativeInt,
    sessions_renamed: nonnegativeInt,
    sessions_reordered: nonnegativeInt,
    exercises_added: nonnegativeInt,
    exercises_removed: nonnegativeInt,
    exercises_replaced: nonnegativeInt,
    exercises_reordered: nonnegativeInt,
    targets_changed: nonnegativeInt,
    execution_changed: nonnegativeInt,
    total: nonnegativeInt,
  }),
  /** Plain-language lines, already ordered for display. */
  headline: z.array(z.string()),
  /** A new build: which of the user's days it kept and which not; absent for none. */
  kept_days: z.array(z.string()).optional(),
  /** Draft against active plan: what taking it over does to adjustments for a while. */
  adjustments: z.array(PlanAdjustmentEffectSchema).optional(),
  /** The units of `to`, each with its usual weekday (1 = Monday) or null. */
  week: z
    .array(
      z.strictObject({
        weekday: z.number().int().min(1).max(7).nullable(),
        name: z.string(),
      }),
    )
    .optional(),
});
export type PlanVersionComparison = z.infer<typeof PlanVersionComparisonSchema>;

/* --------------------------------------------------------------- validation */

export const PLAN_VALIDATION_CODES = [
  "PLAN_VERSION_NOT_FOUND",
  "PLAN_NOT_A_DRAFT",
  "NO_SESSION",
  "NO_ACTIVE_EXERCISE",
  "EMPTY_SESSION",
  "UNKNOWN_EXERCISE",
  "RETIRED_EXERCISE",
  "INCONSISTENT_SESSION",
  "DUPLICATE_SESSION_ORDER",
  "DUPLICATE_EXERCISE_ORDER",
  "DUPLICATE_PLAN_ITEM_ID",
  "INVALID_SET_COUNT",
  "INVALID_REP_RANGE",
  "INVALID_REST",
  "INVALID_TARGET_LOAD",
  "INVALID_EXECUTION",
  "LOAD_BASIS_MISMATCH",
  "UNSUPPORTED_STRUCTURE",
  "SCHEMA_VERSION_MISMATCH",
  "DUPLICATE_EXERCISE_IN_SESSION",
  "DAYS_PER_WEEK_MISMATCH",
  "MISSING_TARGET_SETS",
  "WIDE_REP_RANGE",
  // Run sessions (RUN-008): hints with a reason, never a block.
  "RUN_WEEK_RULE",
  "RUN_INTERFERENCE",
  "RUN_PROFILE_MISSING",
  // Mobility (ARN-MOB): hints with a reason, never a block.
  "MOBILITY_STIFF_AREA_UNCOVERED",
  "MOBILITY_PROTECTED_AREA",
  "MOBILITY_PROFILE_MISSING",
  // Planner v2 (W1-03): findings of the rule check and hold/superset targets.
  "PLAN_RULE_VIOLATION",
  "PLAN_RULE_HINT",
  "INVALID_HOLD",
  "INVALID_SUPERSET",
  // An area spared today: high load in a plan without a scaffold, own
  // exercises Arnold cannot judge. A hint, never a block.
  "SPARED_AREA_HINT",
] as const;
export const PlanValidationCodeSchema = z.enum(PLAN_VALIDATION_CODES);
export type PlanValidationCode = z.infer<typeof PlanValidationCodeSchema>;

/**
 * One finding. `severity` separates what blocks activation from what is merely
 * worth knowing: training-science advice is never a storage error.
 */
export const PlanValidationIssueSchema = z.strictObject({
  code: PlanValidationCodeSchema,
  severity: z.enum(["error", "warning", "recommendation"]),
  message: z.string(),
  session_id: id.nullable(),
  plan_item_id: id.nullable(),
  exercise_id: id.nullable(),
  field: z.string().nullable(),
});
export type PlanValidationIssue = z.infer<typeof PlanValidationIssueSchema>;

export const PlanValidationResultSchema = z.strictObject({
  /** True only when no blocking error remains; warnings do not block. */
  valid: z.boolean(),
  plan_version_id: id,
  row_revision: positiveInt,
  status: planRow.status,
  schema_id: z.literal(ARNOLD_SCHEMA_ID),
  schema_version: ArnoldSchemaVersionSchema,
  errors: z.array(PlanValidationIssueSchema),
  warnings: z.array(PlanValidationIssueSchema),
  recommendations: z.array(PlanValidationIssueSchema),
  /** True when a confirmation for exactly this revision may be issued. */
  activatable: z.boolean(),
  /** Findings of the rule check. */
  findings: z.array(FindingSchema).optional(),
  /** Which check ran; "v1" only stands in old stored answers. */
  rule_mode: z.enum(["v1", "planned", "analysis"]).optional(),
});
export type PlanValidationResult = z.infer<typeof PlanValidationResultSchema>;

export const PlanActivationResultSchema = z.strictObject({
  plan_version_id: id,
  plan_family_id: id,
  version_no: positiveInt,
  activated_at_utc: ArnoldUtcTimestampSchema,
  row_revision: positiveInt,
  archived_plan_version_id: id.nullable(),
  archived_at_utc: ArnoldUtcTimestampSchema.nullable(),
  /** Only ever true once both rows are stored in one transaction. */
  verified: z.literal(true),
  /** What became of the confirmed adjustments for a while; absent for none. */
  adjustments: z.array(PlanAdjustmentEffectSchema).optional(),
});
export type PlanActivationResult = z.infer<typeof PlanActivationResultSchema>;

/* --------------------------------------------------------------- operations */

/** A new planned exercise as supplied by a caller. */
export const PlannedExerciseInputSchema = z.strictObject({
  exercise_id: id,
  exercise_order: positiveInt.optional(),
  ...partialTargets.shape,
});
export type PlannedExerciseInput = z.infer<typeof PlannedExerciseInputSchema>;

/** Minutes of easy cardio after a strength session, 5 to 30 (OBP-001). */
export const CardioFinisherMinSchema = z.number().int().min(5).max(30);

/** A session as supplied when a whole plan is proposed at once. */
export const TrainingSessionInputSchema = z.strictObject({
  session_name: name,
  session_order: positiveInt.optional(),
  exercises: z.array(PlannedExerciseInputSchema).min(1).max(60),
  /** Usual ISO weekday, 1 = Monday; null = none. */
  preferred_weekday: z.number().int().min(1).max(7).nullable().optional(),
  /** Easy cardio after the strength part in minutes; null = none. */
  cardio_finisher_min: CardioFinisherMinSchema.nullable().optional(),
});
export type TrainingSessionInput = z.infer<typeof TrainingSessionInputSchema>;

/**
 * The typed draft edits.
 *
 * Preferring these over "write back the whole table" is what makes a conflict
 * detectable and an audit event meaningful. `replace_draft_sessions` exists for
 * a genuinely wholesale redesign, and is still checked field by field against
 * the expected revision before anything is written.
 */
export const PlanEditSchema = z.discriminatedUnion("type", [
  z.strictObject({
    type: z.literal("update_plan_metadata"),
    name: name.optional(),
    split_key: z.string().min(1).max(60).nullable().optional(),
    goal_key: z.string().min(1).max(60).nullable().optional(),
    days_per_week: positiveInt.max(7).nullable().optional(),
  }),
  z.strictObject({
    type: z.literal("add_session"),
    session_name: name,
    session_order: positiveInt.optional(),
    /** At least one exercise: an empty session has no storable row. */
    exercises: z.array(PlannedExerciseInputSchema).min(1).max(60),
    /**
     * W3-09a (A-1), appended: ISO weekday of the new session, 1 = Monday.
     *
     */
    preferred_weekday: z.number().int().min(1).max(7).optional(),
  }),
  z.strictObject({
    type: z.literal("rename_session"),
    session_id: id,
    session_name: name,
  }),
  z.strictObject({
    type: z.literal("reorder_sessions"),
    /** Every active session exactly once; the array order is the new order. */
    session_ids: z.array(id).min(1).max(30),
  }),
  z.strictObject({
    type: z.literal("duplicate_session"),
    session_id: id,
    session_name: name.optional(),
    /**
     * W3-09a (A-1), appended: ISO weekday of the copy, 1 = Monday (the copy
     * never takes its original's day).
     */
    preferred_weekday: z.number().int().min(1).max(7).optional(),
  }),
  z.strictObject({ type: z.literal("remove_session"), session_id: id }),
  z.strictObject({
    type: z.literal("set_session_weekday"),
    /** A strength or a run session of the draft. */
    session_id: id,
    /** ISO weekday, 1 = Monday; null removes the day. */
    preferred_weekday: z.number().int().min(1).max(7).nullable(),
  }),
  z.strictObject({
    type: z.literal("set_cardio_finisher"),
    /** Minutes for every strength session of the draft; null removes it. */
    cardio_finisher_min: CardioFinisherMinSchema.nullable(),
  }),
  z.strictObject({
    type: z.literal("add_plan_exercise"),
    session_id: id,
    exercise_id: id,
    exercise_order: positiveInt.optional(),
    ...partialTargets.shape,
  }),
  z.strictObject({
    type: z.literal("replace_plan_exercise"),
    plan_item_id: id,
    new_exercise_id: id,
    ...partialTargets.shape,
  }),
  z.strictObject({
    /**
     * Fills every position without a weight with the one last trained, else
     * Arnold's start-weight estimate ("Arnold schätzen lassen", OBP-005).
     * Needs the answers of a setup; positions Arnold cannot estimate stay
     * without a weight.
     */
    type: z.literal("estimate_plan_loads"),
  }),
  z.strictObject({
    type: z.literal("remove_plan_exercise"),
    plan_item_id: id,
  }),
  z.strictObject({
    type: z.literal("reorder_plan_exercises"),
    session_id: id,
    /** Every active position of the session exactly once. */
    plan_item_ids: z.array(id).min(1).max(60),
  }),
  z.strictObject({
    type: z.literal("update_plan_exercise_targets"),
    plan_item_id: id,
    targets: partialTargets.refine(
      (v) => Object.keys(v).length > 0,
      "Mindestens ein Zielwert erforderlich.",
    ),
  }),
  z.strictObject({
    type: z.literal("update_plan_exercise_execution"),
    plan_item_id: id,
    target_execution_mode: ArnoldExecutionModeSchema.nullable(),
    target_implement_count: positiveInt.nullable().optional(),
    target_load_basis: ArnoldLoadBasisSchema.nullable().optional(),
  }),
  z.strictObject({
    type: z.literal("add_run_session"),
    session_name: name,
    run_type: RunTypeSchema,
    session_order: positiveInt.optional(),
    /** Usual weekday, 1 = Monday. */
    preferred_weekday: z.number().int().min(1).max(7).nullable().optional(),
    /** Starting level and bounds; without it the run engine's standard (level 0). */
    template: RunSessionTemplateSchema.optional(),
  }),
  z.strictObject({
    type: z.literal("update_run_session"),
    session_id: id,
    session_name: name.optional(),
    run_type: RunTypeSchema.optional(),
    preferred_weekday: z.number().int().min(1).max(7).nullable().optional(),
    template: RunSessionTemplateSchema.optional(),
  }),
  z.strictObject({ type: z.literal("remove_run_session"), session_id: id }),
  // Mobility routines (ARN-MOB). No seconds: Arnold computes the timing.
  z.strictObject({
    type: z.literal("add_mobility_session"),
    kind: MobilityKindSchema,
    session_name: name,
    minutes: positiveInt,
    exercise_ids: z.array(MobilityExerciseIdSchema).min(1).max(15),
    /** ISO weekdays, 1 = Monday. */
    weekdays: z.array(isoWeekday).max(7).optional(),
    placement: PlanMobilityPlacementSchema.optional(),
    after_session_id: id.nullable().optional(),
    session_order: positiveInt.optional(),
  }),
  z.strictObject({
    type: z.literal("update_mobility_session"),
    session_id: id,
    session_name: name.optional(),
    minutes: positiveInt.optional(),
    exercise_ids: z.array(MobilityExerciseIdSchema).min(1).max(15).optional(),
    weekdays: z.array(isoWeekday).max(7).optional(),
    placement: PlanMobilityPlacementSchema.optional(),
    after_session_id: id.nullable().optional(),
  }),
  z.strictObject({
    type: z.literal("remove_mobility_session"),
    session_id: id,
  }),
  z.strictObject({
    type: z.literal("replace_draft_sessions"),
    sessions: z.array(TrainingSessionInputSchema).min(1).max(30),
  }),
  // Planner v2 (W1-03): until the services of W3-07 take them, the draft
  // service refuses these with VALIDATION_ERROR, never silently.
  z.strictObject({
    type: z.literal("set_plan_override"),
    code: PlanRuleCodeSchema,
    scope: OverrideScopeSchema.optional(),
    user_wording: z.string().max(2000),
    value: z.number().optional(),
  }),
  z.strictObject({
    type: z.literal("remove_plan_override"),
    code: PlanRuleCodeSchema,
    scope: OverrideScopeSchema.optional(),
  }),
  z.strictObject({
    type: z.literal("add_cardio_session"),
    session_name: name.optional(),
    session_order: positiveInt.optional(),
    preferred_weekday: isoWeekday.nullable().optional(),
    minutes: z.number().int().min(10).max(90),
    intensity: z.enum(["easy", "moderate", "hard"]),
    modality: CardioModalitySchema,
  }),
  z.strictObject({
    type: z.literal("update_cardio_session"),
    session_id: id,
    session_name: name.optional(),
    preferred_weekday: isoWeekday.nullable().optional(),
    minutes: z.number().int().min(10).max(90).optional(),
    intensity: z.enum(["easy", "moderate", "hard"]).optional(),
    modality: CardioModalitySchema.optional(),
  }),
  z.strictObject({ type: z.literal("remove_cardio_session"), session_id: id }),
]);
export type PlanEdit = z.infer<typeof PlanEditSchema>;
export type PlanEditType = PlanEdit["type"];

/**
 * An exercise the user trains that is not in the catalog (B11).
 *
 * The sessions of the same call refer to it by `key` in place of an
 * exercise_id. Arnold creates it as the user's own exercise in the same write
 * as the plan, or reuses an existing exercise with the same name. Unknown
 * defaults are filled conservatively and can be edited later.
 */
export const CustomExerciseInputSchema = z.strictObject({
  /** Placeholder used as exercise_id in the sessions, e.g. "custom:1". */
  key: z
    .string()
    .regex(
      /^custom:[a-z0-9-]{1,40}$/,
      'key beginnt mit "custom:" und enthält nur a-z, 0-9 und Bindestriche.',
    ),
  name_de: name,
  equipment: z.string().trim().min(1).max(60).optional(),
  primary_muscle: z.string().trim().min(1).max(60).optional(),
  default_load_basis: ArnoldLoadBasisSchema.optional(),
  default_execution_mode: ArnoldExecutionModeSchema.optional(),
  default_implement_count: positiveInt.max(4).optional(),
  kind: z
    .enum(EXERCISE_KINDS)
    .optional()
    .describe(
      "Art der Übung: strength (Kraft), power (schnelle Lifts mit Gewicht) oder plyometric (Sprünge und Würfe). Immer angeben.",
    ),
  mechanic: z
    .enum(EXERCISE_MECHANICS)
    .optional()
    .describe(
      "compound (mehrere Gelenke) oder isolation (ein Gelenk). Angeben, wenn klar.",
    ),
  primary_muscles: z
    .array(z.enum(MUSCLES))
    .min(1)
    .max(4)
    .optional()
    .describe(
      "Die Muskeln, für die die Übung gemacht wird. Immer angeben: Nur damit zählt Arnold ihre Sätze beim Wochenvolumen mit.",
    ),
  secondary_muscles: z
    .array(z.enum(MUSCLES))
    .max(8)
    .optional()
    .describe("Deutlich mittrainierte Muskeln; sie zählen halb."),
});
export type CustomExerciseInput = z.infer<typeof CustomExerciseInputSchema>;

/* -------------------------------------------------------------- tool inputs */

export const PlanWriteInputs = {
  create_training_plan: z.strictObject({
    ...request,
    name,
    split_key: z.string().min(1).max(60).optional(),
    goal_key: z.string().min(1).max(60).optional(),
    days_per_week: positiveInt.max(7).optional(),
    /**
     * Empty for a plan of runs and mobility only: they are added to the draft
     * afterwards, and an empty draft cannot be activated.
     */
    sessions: z.array(TrainingSessionInputSchema).max(30),
    /** Where the structure came from. A proposal is never activated by itself. */
    origin: z.enum(["manual", "ai_proposal", "imported", "clone"]).optional(),
    /** Continue an existing routine instead of starting a new family. */
    plan_family_id: id.optional(),
    /** Exercises outside the catalog, referenced by key in `sessions`. */
    custom_exercises: z.array(CustomExerciseInputSchema).max(20).optional(),
    /** Why the plan looks the way it does (proposal card). */
    explanation: PlanExplanationSchema.optional(),
    /** Planner v2 (W4-04): picks per place. */
    picks: z.array(SlotPickSchema).max(80).optional(),
    /** Planner v2: up to 5 exceptions. */
    overrides: z.array(OverrideInputSchema).max(5).optional(),
    /** Planner v2: changes to the planner profile. */
    profile_changes: PlannerProfilePatchSchema.extend({
      /** The whole list at home; empty is "no equipment". */
      equipment: z.array(z.enum(EQUIPMENT)).max(EQUIPMENT.length).optional(),
    }).optional(),
  }),
  create_plan_version: z.strictObject({
    ...request,
    source_plan_version_id: id,
    name: name.optional(),
    /** True starts an independent routine; false continues the same family. */
    as_new_family: z.boolean().optional(),
  }),
  update_plan_draft: z.strictObject({
    ...request,
    plan_version_id: id,
    expected_row_revision: positiveInt,
    edits: z.array(PlanEditSchema).min(1).max(50),
  }),
  activate_training_plan: z.strictObject({
    ...request,
    plan_version_id: id,
    expected_row_revision: positiveInt,
    /**
     * The user's explicit consent to exactly this version and revision. A
     * successful validation is not a confirmation, so this cannot be derived
     * server-side.
     */
    confirmation: z.strictObject({
      plan_version_id: id,
      row_revision: positiveInt,
      confirmed: z.literal(true),
    }),
  }),
  archive_plan_draft: z.strictObject({
    ...request,
    plan_version_id: id,
    expected_row_revision: positiveInt,
    reason: z.string().min(1).max(500).optional(),
  }),
} as const;
export type PlanWriteOperation = keyof typeof PlanWriteInputs;
export type PlanWriteInput<K extends PlanWriteOperation> = z.infer<
  (typeof PlanWriteInputs)[K]
>;

export const PlanReadInputs = {
  get_training_plan: z.strictObject({
    plan_version_id: id.optional(),
    /** Without an id: the active version, else the newest draft. */
    include_removed: z.boolean().optional(),
  }),
  list_training_plans: z.strictObject({
    statuses: z.array(planRow.status).min(1).optional(),
    plan_family_id: id.optional(),
  }),
  validate_training_plan: z.strictObject({
    plan_version_id: id,
    /** For "heute" in the run week rules; UTC when omitted. */
    timezone: z.string().min(1).max(64).optional(),
  }),
  compare_plan_versions: z.strictObject({
    from_plan_version_id: id,
    to_plan_version_id: id,
  }),
} as const;

/* ------------------------------------------------------------- tool outputs */

export const PlanWriteResultSchema = z.strictObject({
  /** The version the operation produced or touched, fully projected. */
  plan: PlanDraftSchema.nullable(),
  /** Set only by `activate_training_plan`. */
  activation: PlanActivationResultSchema.nullable(),
  /** Validation of the resulting draft, so the UI needs no second round trip. */
  validation: PlanValidationResultSchema.nullable(),
  /** What this operation changed, for a review step. */
  changes: z.array(PlanChangeSchema),
  warnings: z.array(z.string()),
  /** Named structural limits that applied to this operation. */
  schema_limits: z.array(PlanSchemaLimitSchema),
});
export type PlanWriteResult = z.infer<typeof PlanWriteResultSchema>;

export const PlanErrorCodeSchema = z.enum([
  "VALIDATION_ERROR",
  "PLAN_NOT_FOUND",
  "PLAN_VERSION_NOT_FOUND",
  "SESSION_NOT_FOUND",
  "PLAN_ITEM_NOT_FOUND",
  "EXERCISE_NOT_FOUND",
  "EXERCISE_AMBIGUOUS",
  "PLAN_NOT_EDITABLE",
  "PLAN_INVALID",
  "INVALID_STATUS_TRANSITION",
  "REVISION_CONFLICT",
  "VERSION_NUMBER_CONFLICT",
  "CONFIRMATION_REQUIRED",
  "STALE_CONFIRMATION",
  "ACTIVE_PLAN_CONFLICT",
  "DUPLICATE_OPERATION",
  "SCHEMA_MISMATCH",
  "UNSUPPORTED_BY_SCHEMA",
  "TEMPLATE_WRITE_FORBIDDEN",
  "AUTH_REQUIRED",
  "PERMISSION_DENIED",
  "STORAGE_UNAVAILABLE",
  // Planner v2 (W1-03, PB-04/PB-09), appended.
  "OVERRIDE_NOT_ALLOWED",
  "OVERRIDE_REASON_MISSING",
  "OVERRIDE_LIMIT_EXCEEDED",
  "PLANNER_FAILED",
  "CARDIO_EDIT_INVALID",
]);
export type PlanErrorCode = z.infer<typeof PlanErrorCodeSchema>;

export const PlanWriteResponseSchema = z.strictObject({
  ok: z.boolean(),
  operation: z.enum(
    Object.keys(PlanWriteInputs) as [
      PlanWriteOperation,
      ...PlanWriteOperation[],
    ],
  ),
  request_id: z.string(),
  /** True when a repeated request_id returned the already-stored result. */
  replayed: z.boolean(),
  result: PlanWriteResultSchema.nullable(),
  error: toolErrorSchema(PlanErrorCodeSchema).nullable(),
  /**
   * UX-007: after a successful activation, whether the now active plan is on
   * the user's watch. Computed at answer time, not stored with the operation;
   * absent means unknown.
   */
  watch_delivery: WatchDeliverySchema.optional(),
});
export type PlanWriteResponse = z.infer<typeof PlanWriteResponseSchema>;

/** One exercise as offered by the picker. */
export const PlanExerciseOptionSchema = z.strictObject({
  exercise_id: id,
  name_de: z.string(),
  name_en: z.string().nullable(),
  family_key: z.string(),
  variant_key: z.string(),
  equipment: z.string(),
  primary_muscle: z.string(),
  default_load_basis: ArnoldLoadBasisSchema,
  default_execution_mode: ArnoldExecutionModeSchema,
  default_implement_count: positiveInt,
  /** What it is and trains; absent for an unclassified own exercise. */
  kind: z.enum(EXERCISE_KINDS).optional(),
  mechanic: z.enum(EXERCISE_MECHANICS).optional(),
  level: z.enum(EXERCISE_LEVELS).optional(),
  primary_muscles: z.array(z.enum(MUSCLES)).optional(),
  secondary_muscles: z.array(z.enum(MUSCLES)).optional(),
});
export type PlanExerciseOption = z.infer<typeof PlanExerciseOptionSchema>;

/**
 * Everything the plan editor needs for one render: the plan on screen, the
 * families for the history view, the catalog for the picker, and the write
 * capabilities of this connection.
 */
export const PlanContextSchema = z.strictObject({
  plan_contract: z.literal(PLAN_CONTRACT),
  tracker_id: id,
  schema_version: ArnoldSchemaVersionSchema,
  /** The version the editor should show, already projected. */
  plan: TrainingPlanVersionSchema.nullable(),
  active_plan_version_id: id.nullable(),
  /** Open drafts, newest first. */
  drafts: z.array(TrainingPlanVersionSummarySchema),
  families: z.array(TrainingPlanSchema),
  exercises: z.array(PlanExerciseOptionSchema),
  validation: PlanValidationResultSchema.nullable(),
  write_mode: z.enum(["disabled", "fixture", "database"]),
  can_write: z.boolean(),
  schema_limits: z.array(PlanSchemaLimitSchema),
  generated_at: ArnoldUtcTimestampSchema,
  /** Places with up to 8 candidates from the current profile (planner v2). */
  slots: z.array(EditorSlotSchema).optional(),
  /** Which route the server runs; absent (old server) means v1. */
  planner_route: PlannerRouteSchema.optional(),
});
export type PlanContext = z.infer<typeof PlanContextSchema>;

export const TrainingPlanListSchema = z.strictObject({
  plan_contract: z.literal(PLAN_CONTRACT),
  active_plan_version_id: id.nullable(),
  families: z.array(TrainingPlanSchema),
  /**
   * Differences of each listed version to the active one, by version id
   * (without the active version; empty without an active plan). "4 changes"
   * is what makes an old version worth choosing, a bare date is not.
   */
  changes_vs_active: z.record(id, nonnegativeInt),
  total_versions: nonnegativeInt,
});
export type TrainingPlanList = z.infer<typeof TrainingPlanListSchema>;

/** The UI states of the plan editor. The server never infers these. */
export const PLAN_EDITOR_STATES = [
  "NO_PLAN",
  "VIEWING_ACTIVE",
  "EDITING_DRAFT",
  "SAVING_DRAFT",
  "DRAFT_SAVED",
  "VALIDATING_DRAFT",
  "DRAFT_INVALID",
  "READY_FOR_CONFIRMATION",
  "ACTIVATING",
  "ACTIVATION_CONFIRMED",
  "CONFLICT",
  "ERROR",
] as const;
export const PlanEditorStateSchema = z.enum(PLAN_EDITOR_STATES);
export type PlanEditorState = z.infer<typeof PlanEditorStateSchema>;
