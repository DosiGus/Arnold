import { describe, expect, expectTypeOf, test } from "vitest";
import { z } from "zod";
import {
  BODY_AREAS,
  CARDIO_MODALITIES,
  DELT_HEADS,
  LEG_DAMAGE,
  PATTERNS,
  PLAN_RULE_CODES,
  PUSH_ANGLES,
} from "../src/analytics/planner/constants";
import type {
  AssumptionReason,
  BodyArea,
  BriefWeek,
  Candidate,
  CardioSlot,
  CheckContext,
  CountedItem,
  DayPlan,
  DecisionReason,
  DeltHead,
  EvaluationResult,
  Evidence,
  ExerciseTraits,
  FeasibilityCode,
  Finding,
  IntensityClass,
  IsoWeekday,
  LegDamage,
  LegLoad,
  LegLoadLevel,
  LegLoadReason,
  Level,
  MobilitySlot,
  Override,
  OverrideErrorCode,
  OverrideScope,
  Pattern,
  PlanRuleCode,
  PlanRuleSpec,
  PlannerExercise,
  PlannerMode,
  PlannerNoticeCode,
  PlannerProfile,
  PlannerProfilePatch,
  PlannerState,
  PrimaryGoal,
  Priority,
  PriorityReason,
  PushAngle,
  RuleClass,
  RunGoal,
  RunSlot,
  SessionSlot,
  SessionTemplate,
  SlotPick,
  SlotRole,
  StoredScaffold,
  StrengthRunnerSlotType,
  TemplateDay,
  VolumeGroup,
  WeekScaffold,
  WeekTemplate,
} from "../src/analytics/planner/types";
import {
  AssumptionReasonSchema,
  BodyAreaSchema,
  BriefWeekSchema,
  CandidateSchema,
  CardioSlotSchema,
  CheckContextSchema,
  CountedItemSchema,
  DayPlanSchema,
  DecisionReasonSchema,
  DeltHeadSchema,
  EvaluationResultSchema,
  EvidenceSchema,
  ExerciseTraitsSchema,
  FeasibilityCodeSchema,
  FindingSchema,
  IntensityClassSchema,
  IsoWeekdaySchema,
  LegDamageSchema,
  LegLoadLevelSchema,
  LegLoadReasonSchema,
  LegLoadSchema,
  LevelSchema,
  MobilitySlotSchema,
  OverrideErrorCodeSchema,
  OverrideSchema,
  OverrideScopeSchema,
  PatternSchema,
  PlanRuleCodeSchema,
  PlanRuleSpecSchema,
  PlannerExerciseSchema,
  PlannerModeSchema,
  PlannerNoticeCodeSchema,
  PlannerProfilePatchSchema,
  PlannerProfileSchema,
  PlannerRunGoalSchema,
  PlannerStateSchema,
  PrimaryGoalSchema,
  PrioritySchema,
  PriorityReasonSchema,
  PushAngleSchema,
  RuleClassSchema,
  RunSlotSchema,
  SessionSlotSchema,
  SessionTemplateSchema,
  SlotPickSchema,
  SlotRoleSchema,
  StoredScaffoldSchema,
  StrengthRunnerSlotTypeSchema,
  TemplateDaySchema,
  VolumeGroupSchema,
  WeekScaffoldSchema,
  WeekTemplateSchema,
} from "../src/shared/planner-contract";

/** The Zod mirror and the TypeScript type say the same (Handbuch W1-01). */
describe("planner-contract mirrors types.ts", () => {
  test("simple unions", () => {
    expectTypeOf<
      z.infer<typeof IsoWeekdaySchema>
    >().toEqualTypeOf<IsoWeekday>();
    expectTypeOf<z.infer<typeof LevelSchema>>().toEqualTypeOf<Level>();
    expectTypeOf<z.infer<typeof PrioritySchema>>().toEqualTypeOf<Priority>();
    expectTypeOf<
      z.infer<typeof PlannerModeSchema>
    >().toEqualTypeOf<PlannerMode>();
    expectTypeOf<
      z.infer<typeof LegLoadLevelSchema>
    >().toEqualTypeOf<LegLoadLevel>();
    expectTypeOf<z.infer<typeof LegDamageSchema>>().toEqualTypeOf<LegDamage>();
    expectTypeOf<z.infer<typeof RuleClassSchema>>().toEqualTypeOf<RuleClass>();
    expectTypeOf<z.infer<typeof EvidenceSchema>>().toEqualTypeOf<Evidence>();
    expectTypeOf<z.infer<typeof PatternSchema>>().toEqualTypeOf<Pattern>();
    expectTypeOf<z.infer<typeof DeltHeadSchema>>().toEqualTypeOf<DeltHead>();
    expectTypeOf<z.infer<typeof PushAngleSchema>>().toEqualTypeOf<PushAngle>();
    expectTypeOf<z.infer<typeof BodyAreaSchema>>().toEqualTypeOf<BodyArea>();
    expectTypeOf<z.infer<typeof SlotRoleSchema>>().toEqualTypeOf<SlotRole>();
    expectTypeOf<
      z.infer<typeof VolumeGroupSchema>
    >().toEqualTypeOf<VolumeGroup>();
    expectTypeOf<
      z.infer<typeof IntensityClassSchema>
    >().toEqualTypeOf<IntensityClass>();
    expectTypeOf<
      z.infer<typeof PrimaryGoalSchema>
    >().toEqualTypeOf<PrimaryGoal>();
    expectTypeOf<
      z.infer<typeof PlannerRunGoalSchema>
    >().toEqualTypeOf<RunGoal>();
    expectTypeOf<
      z.infer<typeof StrengthRunnerSlotTypeSchema>
    >().toEqualTypeOf<StrengthRunnerSlotType>();
    expectTypeOf<
      z.infer<typeof PlanRuleCodeSchema>
    >().toEqualTypeOf<PlanRuleCode>();
    expectTypeOf<
      z.infer<typeof OverrideErrorCodeSchema>
    >().toEqualTypeOf<OverrideErrorCode>();
    expectTypeOf<
      z.infer<typeof PlannerNoticeCodeSchema>
    >().toEqualTypeOf<PlannerNoticeCode>();
  });

  test("closed lists of 4.3 Nr. 5", () => {
    expectTypeOf<
      z.infer<typeof PriorityReasonSchema>
    >().toEqualTypeOf<PriorityReason>();
    expectTypeOf<
      z.infer<typeof AssumptionReasonSchema>
    >().toEqualTypeOf<AssumptionReason>();
    expectTypeOf<
      z.infer<typeof DecisionReasonSchema>
    >().toEqualTypeOf<DecisionReason>();
    expectTypeOf<
      z.infer<typeof FeasibilityCodeSchema>
    >().toEqualTypeOf<FeasibilityCode>();
    expectTypeOf<
      z.infer<typeof LegLoadReasonSchema>
    >().toEqualTypeOf<LegLoadReason>();
  });

  test("constant lists have exactly the union members", () => {
    expectTypeOf<(typeof PATTERNS)[number]>().toEqualTypeOf<Pattern>();
    expectTypeOf<(typeof BODY_AREAS)[number]>().toEqualTypeOf<BodyArea>();
    expectTypeOf<(typeof LEG_DAMAGE)[number]>().toEqualTypeOf<LegDamage>();
    expectTypeOf<(typeof DELT_HEADS)[number]>().toEqualTypeOf<DeltHead>();
    expectTypeOf<(typeof PUSH_ANGLES)[number]>().toEqualTypeOf<PushAngle>();
    expectTypeOf<
      (typeof PLAN_RULE_CODES)[number]
    >().toEqualTypeOf<PlanRuleCode>();
    expectTypeOf<(typeof CARDIO_MODALITIES)[number]>().toEqualTypeOf<
      CardioSlot["modality"]
    >();
  });

  test("objects", () => {
    expectTypeOf<
      z.infer<typeof PlannerProfileSchema>
    >().toEqualTypeOf<PlannerProfile>();
    expectTypeOf<
      z.infer<typeof PlannerProfilePatchSchema>
    >().toEqualTypeOf<PlannerProfilePatch>();
    expectTypeOf<
      z.infer<typeof PlannerStateSchema>
    >().toEqualTypeOf<PlannerState>();
    expectTypeOf<
      z.infer<typeof ExerciseTraitsSchema>
    >().toEqualTypeOf<ExerciseTraits>();
    expectTypeOf<
      z.infer<typeof PlannerExerciseSchema>
    >().toEqualTypeOf<PlannerExercise>();
    expectTypeOf<
      z.infer<typeof CountedItemSchema>
    >().toEqualTypeOf<CountedItem>();
    expectTypeOf<z.infer<typeof LegLoadSchema>>().toEqualTypeOf<LegLoad>();
    expectTypeOf<
      z.infer<typeof SessionSlotSchema>
    >().toEqualTypeOf<SessionSlot>();
    expectTypeOf<
      z.infer<typeof SessionTemplateSchema>
    >().toEqualTypeOf<SessionTemplate>();
    expectTypeOf<z.infer<typeof RunSlotSchema>>().toEqualTypeOf<RunSlot>();
    expectTypeOf<
      z.infer<typeof CardioSlotSchema>
    >().toEqualTypeOf<CardioSlot>();
    expectTypeOf<
      z.infer<typeof MobilitySlotSchema>
    >().toEqualTypeOf<MobilitySlot>();
    expectTypeOf<
      z.infer<typeof TemplateDaySchema>
    >().toEqualTypeOf<TemplateDay>();
    expectTypeOf<
      z.infer<typeof WeekTemplateSchema>
    >().toEqualTypeOf<WeekTemplate>();
    expectTypeOf<z.infer<typeof DayPlanSchema>>().toEqualTypeOf<DayPlan>();
    expectTypeOf<
      z.infer<typeof WeekScaffoldSchema>
    >().toEqualTypeOf<WeekScaffold>();
    expectTypeOf<
      z.infer<typeof StoredScaffoldSchema>
    >().toEqualTypeOf<StoredScaffold>();
    expectTypeOf<z.infer<typeof CandidateSchema>>().toEqualTypeOf<Candidate>();
    expectTypeOf<
      z.infer<typeof OverrideScopeSchema>
    >().toEqualTypeOf<OverrideScope>();
    expectTypeOf<
      z.infer<typeof PlanRuleSpecSchema>
    >().toEqualTypeOf<PlanRuleSpec>();
    expectTypeOf<z.infer<typeof FindingSchema>>().toEqualTypeOf<Finding>();
    expectTypeOf<z.infer<typeof OverrideSchema>>().toEqualTypeOf<Override>();
    expectTypeOf<
      z.infer<typeof CheckContextSchema>
    >().toEqualTypeOf<CheckContext>();
    expectTypeOf<
      z.infer<typeof EvaluationResultSchema>
    >().toEqualTypeOf<EvaluationResult>();
    expectTypeOf<z.infer<typeof BriefWeekSchema>>().toEqualTypeOf<BriefWeek>();
    expectTypeOf<z.infer<typeof SlotPickSchema>>().toEqualTypeOf<SlotPick>();
  });
});

describe("planner-contract at runtime", () => {
  const brief: BriefWeek = {
    priority: "balanced",
    days: [
      {
        weekday: 1,
        kind: "strength",
        leg_load: "heavy",
        session_key: "S1",
        runs: [],
      },
      {
        weekday: 2,
        kind: "cardio",
        leg_load: "none",
        session_key: null,
        runs: [],
      },
    ],
    sessions: [
      {
        session_key: "S1",
        name_de: "Ganzkörper A",
        weekday: 1,
        planned_min: 45,
        supplementary: false,
        slots: [
          {
            slot_id: "S1-1",
            required: true,
            pattern: "squat",
            role: "main",
            sets: 3,
            reps: [6, 10],
            target_seconds: null,
            candidates: [
              {
                exercise_id: "back-squat",
                name_de: "Kniebeuge",
                why: ["main_ok"],
              },
            ],
          },
        ],
      },
    ],
    runs: [
      {
        run_slot_id: "R1",
        weekday: 3,
        run_type: "easy",
        minutes: [30, 40],
        placement: "own_day",
      },
    ],
    cardio: [
      {
        cardio_slot_id: "C1",
        weekday: 2,
        minutes: 30,
        intensity: "easy",
        modality: "bike",
      },
    ],
    assumptions: [],
    notices: [],
    feasibility: { level: "ok", codes: [], options_de: [] },
    conflicts: [],
  };

  test("BriefWeekSchema accepts a brief with cardio", () => {
    expect(BriefWeekSchema.parse(brief)).toEqual(brief);
  });

  test("BriefWeekSchema rejects a brief without cardio and unknown modalities", () => {
    const { cardio: _cardio, ...without } = brief;
    expect(BriefWeekSchema.safeParse(without).success).toBe(false);
    expect(
      BriefWeekSchema.safeParse({
        ...brief,
        cardio: [{ ...brief.cardio[0], modality: "swimming" }],
      }).success,
    ).toBe(false);
  });

  test("closed lists reject unknown reasons", () => {
    expect(
      PriorityReasonSchema.safeParse("goal_strength_no_race").success,
    ).toBe(true);
    expect(PriorityReasonSchema.safeParse("made_up").success).toBe(false);
    expect(LegLoadReasonSchema.safeParse("leg_sets_ge_6").success).toBe(true);
    expect(DecisionReasonSchema.safeParse("daily_sitting").success).toBe(true);
  });

  test("an own_plan analysis scaffold parses", () => {
    expect(
      StoredScaffoldSchema.safeParse({
        format: 1,
        kind: "analysis",
        reason: "own_plan",
        planner_version: "pl-1",
        created_at_utc: "2026-12-03T10:00:00Z",
      }).success,
    ).toBe(true);
  });
});

describe("slot filter fields of VA-3 (OR-38)", () => {
  const base = {
    patterns: ["isolation_upper"],
    roles_ok: ["accessory"],
    core_types: null,
    delt_heads: null,
    push_angle_differs_from: null,
    measure: null,
    exclude_high_area: [],
    exclude_jumps_and_fast_lifts: false,
    place: null,
    unilateral: null,
    main_ok: null,
    level_max: null,
  };
  const filter = SessionSlotSchema.shape.filter;

  test("keeps the optional template filters", () => {
    const extra = {
      isolation_groups: ["shoulder"],
      primary_muscles_any: ["triceps"],
      unilateral_or_machine: true,
      squat_unilateral_only: false,
      leg_damage_in: ["medium"],
      exclude_ids: ["nordic-curl"],
    };
    expect(filter.parse({ ...base, ...extra })).toEqual({ ...base, ...extra });
  });

  test("a filter without them parses as before", () => {
    expect(filter.parse(base)).toEqual(base);
  });
});
