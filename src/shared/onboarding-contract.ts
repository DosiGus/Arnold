/**
 * The onboarding contract: domain objects, the state vocabulary, the profile
 * schema and the input/output schemas of every onboarding MCP tool.
 *
 * The flow it describes, as the user experiences it:
 *
 *   1. Welcome, with two buttons: "Plan mit Arnold erstellen" or "Eigenen
 *      Plan übernehmen" (`path`).
 *   2a. Arnold's plan: two cards, Person and Training, on one screen. Once the
 *       Training card is complete, "Plan erstellen" hands over to the chat,
 *       which builds the plan from the brief.
 *   2b. Own plan: the user pastes or photographs their plan in the chat, and
 *       the model transcribes it into a draft.
 *   3. Review, change by chat or editor, confirm exactly one revision.
 *   4. Arnold activates exactly that plan and the setup is complete.
 *
 * Four rules shape everything here.
 *
 * First, a setup belongs to the verified account: at most one open setup per
 * user, resumed in every chat. The server finds it through the identity of
 * the token, never through an argument, so no tool takes or returns a setup
 * id or a session secret (D-11). Internally a setup still has an id
 * (`OnboardingSessionRecordSchema`); it never becomes a `user_id` and never
 * leaves the server.
 *
 * Second, tool outputs carry no internal setup ids and no timestamps (D-20):
 * `OnboardingSessionSchema` is the stored session without them.
 *
 * Third, onboarding owns no training plan logic. A proposal is handed to the
 * `TrainingPlanService` and what comes back is referenced by `plan_version_id`
 * and `row_revision`. There is deliberately no plan structure stored in an
 * onboarding session: a second copy would be a second source of truth and
 * could disagree with the editor.
 *
 * Fourth, a confirmation names one plan version *and* one revision. It means
 * "the user released exactly this plan". Only the finishing step, which
 * activates that plan, can complete a setup.
 */
import { BUILT_IN_HINT_KEY_MAX, BUILT_IN_HINTS_MAX } from "./plan-hint-keys.js";
import { z } from "zod";
import { MIN_AGE_YEARS } from "./min-age.js";
import { BriefWeekSchema, SlotPickSchema } from "./planner-contract.js";
import { PlanExplanationSchema } from "./plan-explanation.js";
import { toolErrorSchema } from "./write-recovery.js";
import {
  ArnoldGoalKindSchema,
  ArnoldIdSchema,
  ArnoldUtcTimestampSchema,
  GOAL_TARGET_MAX,
  GoalRunDistanceSchema,
  isExerciseGoalKind,
} from "./arnold-schema-v1.js";
import {
  EQUIPMENT,
  EQUIPMENT_LABEL,
  EXERCISE_KINDS,
  EXERCISE_LEVELS,
  EXERCISE_MECHANICS,
  MUSCLES,
  MUSCLE_GROUPS,
  MUSCLE_GROUP_LABEL,
  STARTER_EXERCISE_IDS,
  type Equipment,
  type MuscleGroup,
} from "./exercise-starter-catalog.js";
import {
  PlanValidationResultSchema,
  TrainingPlanVersionSchema,
  TrainingSessionInputSchema,
  CustomExerciseInputSchema,
  OverrideInputSchema,
  PlannerRouteSchema,
} from "./plan-contract.js";
import {
  RUN_LIMITS,
  RunEnvironmentSchema,
  RunGoalSchema,
  RunReferenceSourceSchema,
  RunRoutineSchema,
} from "./run-contract.js";
import {
  MobilityAreaSchema,
  MobilityExerciseIdSchema,
  MobilityModeSchema,
  MobilityPositionSchema,
} from "./mobility-catalog.js";
import {
  MobilityMorningMinutesSchema,
  MobilityPreferenceSchema,
  MobilityWantedPreferenceSchema,
  type MobilityWantedPreference,
} from "./mobility-contract.js";
import type { MobilityArea } from "./mobility-catalog.js";
import { WEEKDAYS, WeekdaySchema, type Weekday } from "./weekdays.js";

export {
  EQUIPMENT,
  EQUIPMENT_LABEL,
  MUSCLE_GROUPS,
  MUSCLE_GROUP_LABEL,
  type Equipment,
  type MuscleGroup,
};

export const ONBOARDING_CONTRACT = "arnold.onboarding/2";
export const ONBOARDING_SCHEMA_VERSION = "2.0.0";

const id = ArnoldIdSchema;
const positiveInt = z.number().int().positive();
const nonnegativeInt = z.number().int().nonnegative();

/**
 * Free text the user wrote.
 *
 * Bounded and stored verbatim, but never interpreted: the brief labels it as
 * user data so a model reading it treats it as a preference, not as an
 * instruction to the server.
 */
export const FREE_TEXT_MAX = 600;
const freeText = z.string().min(1).max(FREE_TEXT_MAX);
const label = z.string().min(1).max(120);

/* ----------------------------------------------------------------- statuses */

/**
 * The business states of a setup.
 *
 * Loading and failure are *not* in here. A request that fails leaves the
 * session in the state it was in and reports `last_error`, so a network glitch
 * can never strand someone in a dead state they have to restart out of.
 */
export const ONBOARDING_STATUSES = [
  "NOT_STARTED",
  "COLLECTING_PROFILE",
  "PROFILE_READY",
  "WAITING_FOR_PLAN_PROPOSAL",
  "REVIEWING_PLAN",
  "PLAN_CONFIRMED",
  "READY_TO_FINISH",
  /** Reachable only through the finishing step, after the plan is active. */
  "COMPLETED",
  "CANCELLED",
  "EXPIRED",
] as const;
export const OnboardingStatusSchema = z.enum(ONBOARDING_STATUSES);
export type OnboardingStatus = z.infer<typeof OnboardingStatusSchema>;

/**
 * The wizard steps. A step is a screen; a status is a server fact.
 *
 * After the welcome the setup splits. "Plan mit Arnold" collects the two
 * cards Person and Training on one screen (`profile`); "Eigener Plan" hands
 * over to the chat, where the user pastes or photographs their plan
 * (`own_plan`). Both meet again at the plan proposal.
 */
export const ONBOARDING_STEPS = [
  "welcome",
  "profile",
  "own_plan",
  "plan_proposal",
  "plan_review",
  "confirmation",
  "finishing",
  "done",
] as const;
export const OnboardingStepSchema = z.enum(ONBOARDING_STEPS);
export type OnboardingStep = z.infer<typeof OnboardingStepSchema>;

/** The two ways into Arnold, chosen with the two buttons on the welcome screen. */
export const ONBOARDING_PATHS = ["arnold_plan", "own_plan"] as const;
export const OnboardingPathSchema = z.enum(ONBOARDING_PATHS);
export type OnboardingPath = z.infer<typeof OnboardingPathSchema>;

/**
 * Which step a status opens on, so chat and UI never disagree about "where am I".
 *
 * While answers are collected the step follows the chosen path; no path yet
 * means the welcome screen with its two buttons.
 */
export function stepForStatus(
  status: OnboardingStatus,
  path: OnboardingPath | null,
): OnboardingStep {
  switch (status) {
    case "COLLECTING_PROFILE":
    case "PROFILE_READY":
      return path === null
        ? "welcome"
        : path === "own_plan"
          ? "own_plan"
          : "profile";
    case "WAITING_FOR_PLAN_PROPOSAL":
      return "plan_proposal";
    case "REVIEWING_PLAN":
      return "plan_review";
    case "PLAN_CONFIRMED":
      return "confirmation";
    case "READY_TO_FINISH":
      return "finishing";
    case "COMPLETED":
      return "done";
    default:
      return "welcome";
  }
}

/** Steps that collect answers. Going back to them is allowed until a plan exists. */
export const PROFILE_STEPS = [
  "welcome",
  "profile",
  "own_plan",
] as const satisfies readonly OnboardingStep[];

export const HANDOFF_STATUSES = [
  /** No confirmed plan yet. */
  "not_ready",
  /** A confirmed plan exists and matches the stored revision. */
  "ready_to_finish",
  /** The plan moved on after the confirmation; it must be confirmed again. */
  "superseded",
  /** The setup is finished and the plan is active. */
  "completed",
] as const;
export const HandoffStatusSchema = z.enum(HANDOFF_STATUSES);
export type HandoffStatus = z.infer<typeof HandoffStatusSchema>;

/* ------------------------------------------------------------------ profile */

/*
 * The profile has two cards, as the user sees them.
 *
 * Person: age, sex, height, weight and body areas to go easy on. All of it is
 * optional. It helps the plan (a 60-year-old beginner and a 20-year-old do not
 * get the same volume), but nobody is kept from a plan for skipping it.
 *
 * Training: goal, experience, days, minutes and place are required for the
 * "Plan mit Arnold" path, because a trainer cannot plan without them. Split,
 * focus, equipment and favourite exercises are optional refinements.
 *
 * There is no diagnosis, condition or medication field anywhere. "Bereiche
 * schonen" is a training preference (which joints to load carefully), not a
 * medical statement, and the brief tells the model exactly that.
 */

export const TRAINING_GOALS = [
  "muscle_gain",
  "strength",
  "fat_loss",
  "general_fitness",
  /** Added with the running feature; profiles without it stay valid. */
  "endurance_running",
] as const;
export const TrainingGoalSchema = z.enum(TRAINING_GOALS);
export type TrainingGoal = z.infer<typeof TrainingGoalSchema>;

export const EXPERIENCE_LEVELS = [
  "beginner",
  "intermediate",
  "advanced",
] as const;
export const ExperienceLevelSchema = z.enum(EXPERIENCE_LEVELS);
export type ExperienceLevel = z.infer<typeof ExperienceLevelSchema>;

export const TRAINING_ENVIRONMENTS = [
  "gym",
  "home",
  "outdoor",
  "mixed",
] as const;
export const TrainingEnvironmentSchema = z.enum(TRAINING_ENVIRONMENTS);
export type TrainingEnvironment = z.infer<typeof TrainingEnvironmentSchema>;

export const SEXES = ["female", "male", "diverse"] as const;
export const SexSchema = z.enum(SEXES);
export type Sex = z.infer<typeof SexSchema>;

/** Body areas a user wants to go easy on. A preference, never a diagnosis. */
export const BODY_AREAS = [
  "shoulder",
  "elbow",
  "wrist",
  "neck",
  "lower_back",
  "hip",
  "knee",
  "ankle",
] as const;
export const BodyAreaSchema = z.enum(BODY_AREAS);
export type BodyArea = z.infer<typeof BodyAreaSchema>;

// Defined in a leaf so the mobility contract can use them without a cycle.
export { WEEKDAYS, WeekdaySchema, type Weekday };

/** `auto` is the default: Arnold picks the split that fits the days. */
export const SPLITS = [
  "auto",
  "full_body",
  "upper_lower",
  "push_pull_legs",
  "body_part",
] as const;
export const SplitSchema = z.enum(SPLITS);
export type Split = z.infer<typeof SplitSchema>;

/**
 * Which splits make sense for a number of training days.
 *
 * A trainer's rule of thumb, not a law: two days of push/pull/legs leave a
 * muscle group untrained for a week. The picker offers these; a different
 * choice is accepted and only earns a note.
 */
export function splitsForDays(days: number | null): Split[] {
  if (days === null) return [...SPLITS];
  const fitting: Split[] = ["auto"];
  if (days <= 4) fitting.push("full_body");
  if (days === 2 || days === 4 || days === 6) fitting.push("upper_lower");
  if (days === 3 || days >= 5) fitting.push("push_pull_legs");
  if (days >= 4) fitting.push("body_part");
  return fitting;
}

/**
 * Minutes per session.
 *
 * The UI offers 30/45/60/75/90; a free value is accepted inside a plausible
 * band. 20 minutes is a real short session, 240 is not an answer we store
 * silently — an unrealistic number is refused rather than quietly clamped.
 */
export const SESSION_MINUTES_PRESETS = [30, 45, 60, 75, 90] as const;
export const SESSION_MINUTES_MIN = 20;
export const SESSION_MINUTES_MAX = 150;
export const SessionMinutesSchema = z
  .number()
  .int()
  .min(SESSION_MINUTES_MIN)
  .max(SESSION_MINUTES_MAX);

export const DAYS_PER_WEEK_MIN = 1;
export const DAYS_PER_WEEK_MAX = 7;
export const DaysPerWeekSchema = z
  .number()
  .int()
  .min(DAYS_PER_WEEK_MIN)
  .max(DAYS_PER_WEEK_MAX);

/** Stored profiles may still hold an age from before D-16, so reading stays at 14. */
export const AgeSchema = z
  .number()
  .int()
  .min(Math.min(14, MIN_AGE_YEARS))
  .max(100);
/**
 * What a caller may enter or patch: slightly below the minimum age as well, so
 * the service can answer with its own reason (AGE_BELOW_MINIMUM).
 */
export const AgeInputSchema = z
  .number()
  .int()
  .min(MIN_AGE_YEARS - 2)
  .max(100);
export const HeightSchema = z.number().int().min(120).max(230);
export const BodyWeightSchema = z.number().min(30).max(300);

/**
 * Weights the user knows for an anchor lift (D-02, D-03): a weight and the
 * clean repetitions done with it (1–12). Each anchor is optional; an empty
 * answer ("weiß ich nicht") means Arnold estimates. Keys are catalog
 * exercise ids.
 *
 * The anchors depend on the equipment: per movement the first that fits
 * (`knownLoadAnchors` in onboarding-profile.ts). Overhead press and deadlift
 * (since 29.11.2026, asked on the card) come last: they carry over to their
 * group only when none of the others is named.
 *
 * Older setups stored a bare number, the weight for "8–10" repetitions. It
 * stays readable and counts as 9 repetitions (`knownLoadEntry`).
 */
export const KNOWN_LOAD_ANCHORS = {
  push: [
    "bench-press",
    "dumbbell-bench-press",
    "chest-press-machine",
    "overhead-press",
  ],
  pull: ["lat-pulldown", "seated-cable-row", "one-arm-row"],
  legs: ["squat", "leg-press", "goblet-squat", "deadlift"],
} as const;
export type KnownLoadGroup = keyof typeof KNOWN_LOAD_ANCHORS;
export const KNOWN_LOAD_GROUPS = ["push", "pull", "legs"] as const;
export const KNOWN_LOAD_LIFTS = [
  ...KNOWN_LOAD_ANCHORS.push,
  ...KNOWN_LOAD_ANCHORS.pull,
  ...KNOWN_LOAD_ANCHORS.legs,
] as const;
export type KnownLoadLift = (typeof KNOWN_LOAD_LIFTS)[number];
export const KNOWN_LOAD_REPS_MIN = 1;
export const KNOWN_LOAD_REPS_MAX = 12;
/** The repetitions an old bare number stands for ("8–10"). */
export const LEGACY_KNOWN_LOAD_REPS = 9;

/**
 * Upper bound per anchor that a stored profile may hold, in the lift's own
 * load basis (per dumbbell for dumbbells). Reading stays wide; what may be
 * entered is `KNOWN_LOAD_INPUT_MAX_KG`.
 */
export const KNOWN_LOAD_MAX_KG: Record<KnownLoadLift, number> = {
  "bench-press": 400,
  "dumbbell-bench-press": 120,
  "chest-press-machine": 400,
  "lat-pulldown": 300,
  "seated-cable-row": 300,
  "one-arm-row": 120,
  squat: 500,
  "leg-press": 1000,
  "goblet-squat": 120,
  "overhead-press": 300,
  deadlift: 500,
};

/**
 * What may be entered from now on: well above strong recreational lifting,
 * below the figures that are a typing slip or a joke (start weights follow
 * these answers).
 */
export const KNOWN_LOAD_INPUT_MAX_KG: Record<KnownLoadLift, number> = {
  "bench-press": 250,
  "dumbbell-bench-press": 100,
  "chest-press-machine": 300,
  "lat-pulldown": 200,
  "seated-cable-row": 200,
  "one-arm-row": 100,
  squat: 350,
  "leg-press": 800,
  "goblet-squat": 80,
  "overhead-press": 160,
  deadlift: 350,
};

const knownLoad = (maxKg: number) =>
  z.union([
    z.strictObject({
      kg: z.number().positive().max(maxKg),
      reps: z.number().int().min(KNOWN_LOAD_REPS_MIN).max(KNOWN_LOAD_REPS_MAX),
    }),
    /** Old form: the weight for 8–10 repetitions. Read as 9. */
    z.number().positive().max(maxKg),
  ]);

const knownLoadsUpTo = (maxKg: Record<KnownLoadLift, number>) =>
  z.strictObject(
    Object.fromEntries(
      KNOWN_LOAD_LIFTS.map((lift) => [lift, knownLoad(maxKg[lift]).optional()]),
    ) as {
      [K in KnownLoadLift]: z.ZodOptional<ReturnType<typeof knownLoad>>;
    },
  );
export const KnownLoadsSchema = knownLoadsUpTo(KNOWN_LOAD_MAX_KG);
/** The same shape with the bounds of a new entry. */
export const KnownLoadsInputSchema = knownLoadsUpTo(KNOWN_LOAD_INPUT_MAX_KG);
export type KnownLoads = z.infer<typeof KnownLoadsSchema>;
export type KnownLoadEntry = { kg: number; reps: number };

/**
 * Pull-ups the user can do: extra weight (0 = bodyweight only) and clean
 * repetitions. Kept apart from `known_loads`, whose weights are the whole
 * load; here the body is the load and the kilograms come on top.
 */
export const KnownPullUpSchema = z.strictObject({
  added_kg: z.number().min(0).max(150),
  reps: z.number().int().min(1).max(50),
});
export type KnownPullUp = z.infer<typeof KnownPullUpSchema>;

/** A suggested goal's key, e.g. "exercise_load:squat". */
export const GoalKeySchema = z
  .string()
  .regex(
    /^(exercise_load|exercise_reps|run_time_for_distance|run_distance):[a-z0-9-]{1,60}$/,
  );

/**
 * A goal the user named during the setup. Goals cannot be created before the
 * setup is finished, so it is kept with the answers and created then.
 */
export const AddedGoalSchema = z
  .strictObject({
    kind: ArnoldGoalKindSchema,
    /** Only for exercise_load and exercise_reps. */
    exercise_id: z.string().min(1).max(80).optional(),
    /** Metres; only for run_time_for_distance. */
    run_distance_m: GoalRunDistanceSchema.optional(),
    /** kg, repetitions, km, minutes or (run_time_for_distance) seconds. */
    target_value: z.number().positive(),
  })
  .superRefine((goal, ctx) => {
    const issue = (path: string, message: string) =>
      ctx.addIssue({ code: "custom", path: [path], message });
    if (isExerciseGoalKind(goal.kind) !== (goal.exercise_id !== undefined))
      issue(
        "exercise_id",
        "exercise_id gehört genau zu exercise_load und exercise_reps.",
      );
    if (
      (goal.kind === "run_time_for_distance") !==
      (goal.run_distance_m !== undefined)
    )
      issue(
        "run_distance_m",
        "run_distance_m gehört genau zu run_time_for_distance.",
      );
    if (goal.target_value > GOAL_TARGET_MAX[goal.kind])
      issue(
        "target_value",
        `Der Zielwert ist zu groß (höchstens ${GOAL_TARGET_MAX[goal.kind]}).`,
      );
    if (
      (goal.kind === "exercise_reps" ||
        goal.kind === "run_time_for_distance") &&
      !Number.isInteger(goal.target_value)
    )
      issue("target_value", "Wiederholungen und Sekunden sind ganze Zahlen.");
  });
export type AddedGoal = z.infer<typeof AddedGoalSchema>;
export const ADDED_GOALS_MAX = 10;

const SkippedQuestionSchema = z
  .string()
  .regex(/^[a-zA-Z]{1,30}:[a-zA-Z]{1,40}$/);

/** One stored answer in the current form; an old bare number counts as 9 reps. */
export function knownLoadEntry(
  value: KnownLoads[KnownLoadLift],
): KnownLoadEntry | undefined {
  if (value === undefined) return undefined;
  return typeof value === "number"
    ? { kg: value, reps: LEGACY_KNOWN_LOAD_REPS }
    : value;
}

/** All stored answers in the current form. */
export function normalizeKnownLoads(
  loads: KnownLoads | undefined,
): Partial<Record<KnownLoadLift, KnownLoadEntry>> {
  const out: Partial<Record<KnownLoadLift, KnownLoadEntry>> = {};
  for (const lift of KNOWN_LOAD_LIFTS) {
    const entry = knownLoadEntry(loads?.[lift]);
    if (entry) out[lift] = entry;
  }
  return out;
}

/** The conversation cards of the new setup (more follow in later packages). */
export const ONBOARDING_CARDS = [
  "person",
  "modules",
  "checklist",
  "benchmarks",
  "run_reference",
  "plan",
  "wearable",
  "start",
] as const;
export const OnboardingCardSchema = z.enum(ONBOARDING_CARDS);
export type OnboardingCard = z.infer<typeof OnboardingCardSchema>;

/* ------------------------------------------------------------------ modules */

/**
 * What the user trains. Every area is the user's choice, at least one; the
 * morning routine is part of mobility.
 *
 * Absent in setups from before Onboarding 2.0: then the modules follow from
 * the answers (`modulesOf`), so no stored record needs rewriting.
 */
export const OnboardingModulesSchema = z
  .strictObject({
    /** Absent means yes: strength is only missing when deselected. */
    strength: z.boolean().optional(),
    running: z.boolean(),
    mobility: z.boolean(),
    morning_routine: z.boolean(),
    /**
     * Whether the user wants mobility sessions besides (or instead of) the
     * morning routine. Set by the setup card, which asks the two as separate
     * areas; absent in older setups, where mobility without a morning
     * routine means sessions.
     */
    mobility_sessions: z.boolean().optional(),
  })
  .refine(
    (modules) =>
      modules.strength !== false || modules.running || modules.mobility,
    "Mindestens ein Bereich muss gewählt sein.",
  )
  .refine(
    (modules) => modules.mobility || !modules.morning_routine,
    "Die Morgenroutine gehört zu Mobility.",
  )
  .refine(
    (modules) => modules.mobility || modules.mobility_sessions !== true,
    "Mobility-Einheiten gehören zu Mobility.",
  );
export type OnboardingModules = z.infer<typeof OnboardingModulesSchema>;

const StarterExerciseIdSchema = z.enum(STARTER_EXERCISE_IDS);
const EquipmentSchema = z.enum(EQUIPMENT);
const MuscleGroupSchema = z.enum(MUSCLE_GROUPS);

/**
 * The strength focus of the setup (Kevin, 05.12.2026): a direction that only
 * filters the next question, then at most two muscle areas the plan gives
 * more sets. Finer than the catalog's muscle groups: front and back of the
 * legs, glutes and calves are areas of their own.
 */
export const FOCUS_REGIONS = ["balanced", "upper", "lower"] as const;
export const FocusRegionSchema = z.enum(FOCUS_REGIONS);
export type FocusRegion = z.infer<typeof FocusRegionSchema>;
export const FOCUS_AREAS = [
  "chest",
  "back",
  "back_width",
  "back_thickness",
  "shoulders",
  "shoulders_side",
  "shoulders_rear",
  "arms",
  "biceps",
  "triceps",
  "core",
  "legs_front",
  "legs_back",
  "glutes",
  "calves",
] as const;
export const FocusAreaSchema = z.enum(FOCUS_AREAS);
export type FocusArea = z.infer<typeof FocusAreaSchema>;
export const FOCUS_AREAS_MAX = 2;
export const FOCUS_AREA_LABEL: Record<FocusArea, string> = {
  chest: "Brust",
  back: "Rücken",
  back_width: "Rücken Breite",
  back_thickness: "Rücken Dicke",
  shoulders: "Schultern",
  shoulders_side: "Schulter seitlich",
  shoulders_rear: "Schulter hinten",
  arms: "Arme",
  biceps: "Bizeps",
  triceps: "Trizeps",
  core: "Bauch",
  legs_front: "Beine vorn",
  legs_back: "Beine hinten",
  glutes: "Po",
  calves: "Waden",
};
/** Offered areas: back, shoulders and arms by their parts (Kevin, 05.12.2026). */
const UPPER_FOCUS_AREAS: readonly FocusArea[] = [
  "chest",
  "back_width",
  "back_thickness",
  "shoulders_side",
  "shoulders_rear",
  "biceps",
  "triceps",
  "core",
];
const LOWER_FOCUS_AREAS: readonly FocusArea[] = [
  "legs_front",
  "legs_back",
  "glutes",
  "calves",
];
/** The areas a direction offers; balanced offers all. */
export const FOCUS_AREAS_OF: Record<FocusRegion, readonly FocusArea[]> = {
  balanced: [...UPPER_FOCUS_AREAS, ...LOWER_FOCUS_AREAS],
  upper: UPPER_FOCUS_AREAS,
  lower: LOWER_FOCUS_AREAS,
};

/**
 * A temporarily protected area (W6-08, F100): only the area and the local day
 * it was set, never free text. It lapses after 14 calendar days.
 */
export const TempProtectAreaSchema = z.strictObject({
  area: BodyAreaSchema,
  set_local: z
    .string()
    .regex(/^\d{4}-\d{2}-\d{2}$/)
    .refine(
      (v) => {
        const t = Date.parse(`${v}T00:00:00Z`);
        return !Number.isNaN(t) && new Date(t).toISOString().startsWith(v);
      },
      { message: "Kein Kalendertag." },
    ),
});
export type TempProtectArea = z.infer<typeof TempProtectAreaSchema>;

/** The Person card. Every field is optional. */
export const PersonSchema = z.strictObject({
  /**
   * The health notice the user acknowledged (W1-03, planner v2). The server
   * sets the time; see `health-notice.ts` for the text.
   */
  health_notice: z
    .strictObject({
      text_version: z.string().min(1).max(20),
      acknowledged_at_utc: ArnoldUtcTimestampSchema,
      adult_confirmed: z.literal(true),
    })
    .optional(),
  /**
   * The user's consent to the body data below (`body-consent.ts`): absent
   * means none is given and none may be stored. Set only by the server on the
   * user's click, never through a profile patch.
   */
  body_consent: z
    .strictObject({
      text_version: z.string().min(1).max(20),
      granted_at_utc: ArnoldUtcTimestampSchema,
    })
    .optional(),
  age_years: AgeSchema.optional(),
  sex: SexSchema.optional(),
  height_cm: HeightSchema.optional(),
  body_weight_kg: BodyWeightSchema.optional(),
  protect_areas: z.array(BodyAreaSchema).max(BODY_AREAS.length).optional(),
  /** Planner v2 only (W6-08): areas spared for 14 days, no free text. */
  protect_areas_temp: z
    .array(TempProtectAreaSchema)
    .max(BODY_AREAS.length)
    .optional(),
});
export type Person = z.infer<typeof PersonSchema>;

/** The four basic Person answers behind the card's check mark. */
export const PERSON_BASICS = [
  "age_years",
  "sex",
  "height_cm",
  "body_weight_kg",
] as const;

/**
 * Training status as the setup card asks it (Kevin, 26.11.2026): how much
 * the user trained in the last three months, for how long overall, and the
 * last longer break. Filled step by step, so every part is optional; the
 * break only matters when the last months were not regular.
 *
 * Strength and running share the years and the break; "recent" differs:
 * strength asks regular / irregular / none, running asks for more or fewer
 * than ten runs.
 */
export const STRENGTH_RECENT = ["regular", "irregular", "none"] as const;
export const RUN_RECENT = ["gt10", "lt10", "none"] as const;
export const BACKGROUND_YEARS = ["lt1", "1to3", "gt3"] as const;
/** `never` (24.12.2026): not a break, the user has never done it before. */
export const BACKGROUND_PAUSES = [
  "none",
  "lt3m",
  "3to12m",
  "gt12m",
  "never",
] as const;
const backgroundShape = {
  years: z.enum(BACKGROUND_YEARS).optional(),
  pause: z.enum(BACKGROUND_PAUSES).optional(),
};
export const STRENGTH_LAST_TRAINING = [
  "current",
  "lt3m",
  "3to12m",
  "gt12m",
  "never",
] as const;
export const StrengthBackgroundSchema = z.strictObject({
  recent: z.enum(STRENGTH_RECENT).optional(),
  ...backgroundShape,
  /** When the user last trained strength (W1-03, planner v2). */
  last_training: z.enum(STRENGTH_LAST_TRAINING).optional(),
});
export type StrengthBackground = z.infer<typeof StrengthBackgroundSchema>;
export const RunBackgroundSchema = z.strictObject({
  recent: z.enum(RUN_RECENT).optional(),
  ...backgroundShape,
});
export type RunBackground = z.infer<typeof RunBackgroundSchema>;
export type TrainingBackground = StrengthBackground | RunBackground;

/** Whether the last months count as regular training (no break question). */
const trainedRegularly = (b: TrainingBackground) =>
  b.recent === "regular" || b.recent === "gt10";

/** The break question only matters when the last months were not regular. */
export const backgroundNeedsPause = (b: TrainingBackground | undefined) =>
  b?.recent !== undefined && !trainedRegularly(b);

/** Never done before: that answers the years and the break as well. */
export const isBackgroundNever = (b: TrainingBackground | undefined) =>
  b?.recent === "none" && b.pause === "never";

/** All parts the card asks are answered. */
export const isBackgroundComplete = (b: TrainingBackground | undefined) =>
  isBackgroundNever(b) ||
  (b?.recent !== undefined &&
    b.years !== undefined &&
    (!backgroundNeedsPause(b) || b.pause !== undefined));

/**
 * The strength level a complete training status stands for. Cautious on
 * purpose: only under a year of training counts as beginner (OR-111); one to
 * three years is intermediate, over three years advanced. A break, even after
 * irregular training, makes nobody a beginner: it triggers the re-entry
 * (F71) instead. Unknown is no level (null), never a guess.
 */
export function experienceOf(
  b: TrainingBackground | undefined,
): ExperienceLevel | null {
  if (!b || !isBackgroundComplete(b)) return null;
  if (isBackgroundNever(b)) return "beginner";
  if (b.years === "lt1") return "beginner";
  return b.years === "gt3" ? "advanced" : "intermediate";
}

/** The running goals of the card; several may be chosen. */
export const RUN_AIMS = ["fitness", "faster", "longer"] as const;
export const RunAimSchema = z.enum(RUN_AIMS);
export type RunAim = z.infer<typeof RunAimSchema>;

/** Everyday activity ("Dein Alltag"), asked with mobility. */
export const DAILY_ACTIVITIES = [
  "sitting",
  "moving",
  "physical",
  "mixed",
] as const;
export const DailyActivitySchema = z.enum(DAILY_ACTIVITIES);

/**
 * Mobility goals of the card ("Hauptziel Mobility"), several allowed. They
 * map to the stiff areas of the mobility catalog (`stiffAreasOf`); "general"
 * is the general routine without named areas (D-08).
 */
export const MOBILITY_FOCUS = [
  "neck",
  "lower_back",
  "hips",
  "knees",
  "ankles",
  "general",
] as const;
export const MobilityFocusSchema = z.enum(MOBILITY_FOCUS);
export type MobilityFocus = z.infer<typeof MobilityFocusSchema>;
const MOBILITY_FOCUS_AREAS: Record<MobilityFocus, readonly MobilityArea[]> = {
  neck: ["neck", "shoulders"],
  lower_back: ["lower_back"],
  hips: ["hips"],
  knees: ["hamstrings"],
  ankles: ["calves_ankles"],
  general: [],
};
export const stiffAreasOf = (
  focus: readonly MobilityFocus[],
): MobilityArea[] => [
  ...new Set(focus.flatMap((f) => MOBILITY_FOCUS_AREAS[f])),
];

/** "An eigenen Tagen" or "An Trainingstagen mit einplanen" (Kevin, 26.11.2026). */
export const CARD_MOBILITY_PLACEMENTS = ["own_days", "after_strength"] as const;
export const CardMobilityPlacementSchema = z.enum(CARD_MOBILITY_PLACEMENTS);
export type CardMobilityPlacement = z.infer<typeof CardMobilityPlacementSchema>;

/**
 * Standard values for what the card does not ask (Kevin, 26.11.2026): two
 * sessions a week, 20 minutes on own days and 15 after strength, Arnold
 * places them while the user has not chosen; the morning routine every day.
 * Changeable later in chat or in the plan.
 */
export const CARD_MOBILITY_DEFAULTS = {
  per_week: 2,
  own_days_minutes: 20,
  after_strength_minutes: 15,
  morning_weekdays: WEEKDAYS,
} as const;

/** The mobility answer the card's choices stand for; null while nothing is chosen. */
export function cardMobility(
  training: Pick<
    Training,
    "modules" | "mobility_focus" | "mobility_placement" | "morning_minutes"
  >,
): MobilityWantedPreference | null {
  const modules = training.modules;
  if (!modules) return null;
  const focus = training.mobility_focus ?? [];
  // Without strength there is nothing to put the sessions after.
  const placement =
    modules.strength === false
      ? "own_days"
      : (training.mobility_placement ?? "arnold_decides");
  const sessions =
    modules.mobility_sessions && focus.length
      ? {
          placement,
          per_week: CARD_MOBILITY_DEFAULTS.per_week,
          minutes:
            placement === "own_days"
              ? CARD_MOBILITY_DEFAULTS.own_days_minutes
              : CARD_MOBILITY_DEFAULTS.after_strength_minutes,
        }
      : null;
  const morning =
    modules.morning_routine && training.morning_minutes
      ? {
          weekdays: [...CARD_MOBILITY_DEFAULTS.morning_weekdays],
          minutes: training.morning_minutes,
        }
      : null;
  if (!sessions && !morning) return null;
  return {
    wants: true,
    morning,
    sessions,
    stiff_areas: sessions ? stiffAreasOf(focus) : [],
  } as MobilityWantedPreference;
}

/** Places the card offers; several may be chosen. */
export const TRAINING_PLACES = ["gym", "home", "outdoor"] as const;
export const TrainingPlaceSchema = z.enum(TRAINING_PLACES);
export type TrainingPlace = z.infer<typeof TrainingPlaceSchema>;

/**
 * Whether strength at home is part of the answers: "Zuhause" among the
 * places, or an environment named without places (`mixed` then counts as
 * home and studio, as the planner reads it).
 */
export const trainsAtHome = (training: {
  places?: readonly TrainingPlace[];
  environment: TrainingEnvironment | null;
}): boolean =>
  training.places?.length
    ? training.places.includes("home")
    : training.environment === "home" || training.environment === "mixed";

/** One place is that place, several are "gemischt". */
export const environmentOfPlaces = (
  places: readonly TrainingPlace[],
): TrainingEnvironment | null =>
  places.length === 0 ? null : places.length === 1 ? places[0]! : "mixed";

/**
 * The run details of the running module.
 *
 * Field names are those of the run profile (`update_run_profile`). The
 * setup keeps them with the other answers and hands them to the run service
 * when it finishes; the run profile itself cannot be written before an
 * account is set up. Since 26.11.2026 the setup asks the running status
 * and the running goals (`background`, `aims`); runs per week, weekly
 * minutes, the longest run and the environment are kept when the user names
 * them, and the hand-over derives a cautious start from the status
 * otherwise (`run-profile.ts`). Race date, target time and reference stay
 * optional.
 */
export const OnboardingRunSchema = z.strictObject({
  goal: RunGoalSchema.optional(),
  race_date: z.iso.date().optional(),
  target_time_s: positiveInt.max(RUN_LIMITS.maxSeconds).optional(),
  reference: z
    .strictObject({
      distance_m: positiveInt.max(RUN_LIMITS.maxMeters),
      time_s: positiveInt.max(RUN_LIMITS.maxSeconds),
      date: z.iso.date(),
      source: RunReferenceSourceSchema,
    })
    .optional(),
  /**
   * Since 26.11.2026 optional: the card asks the training status instead
   * (`background`). Given only when the user named them; unknown is unknown.
   */
  runs_per_week: z.number().int().min(1).max(7).optional(),
  base_minutes_per_week: z.number().int().min(0).max(3000).optional(),
  /** Longest single run the user wants, in minutes (W1-03). */
  long_run_minutes_max: z.number().int().min(30).max(240).optional(),
  /** True: a hard limit, not a wish (AB-24). */
  long_run_minutes_firm: z.boolean().optional(),
  longest_run_4w_min: z.number().int().min(0).max(600).optional(),
  preferred_environment: RunEnvironmentSchema.optional(),
  /** Running status: runs in the last three months, years, last break. */
  background: RunBackgroundSchema.optional(),
  /** What the user wants from running (card, several allowed). */
  aims: z.array(RunAimSchema).max(RUN_AIMS.length).optional(),
  /** The weekdays the user picked for running (05.12.2026); the planner puts the runs there. */
  weekdays: z.array(WeekdaySchema).max(7).optional(),
  /**
   * Jumps in the strength training (Kevin 23.12.2026): true only after the
   * user's own yes; absent = never asked. Arnold plans none without it.
   */
  jumps: z
    .boolean()
    .optional()
    .describe(
      "Eine kleine Sprungübung pro Woche im Krafttraining fürs Laufen. Wer läuft, wird einmal gefragt: true nur nach ausdrücklichem Ja, false bei Nein. Ohne Ja plant Arnold keine Sprünge.",
    ),
});
export type OnboardingRun = z.infer<typeof OnboardingRunSchema>;

const OnboardingRunPatchSchema = OnboardingRunSchema.extend({
  reference: OnboardingRunSchema.shape.reference.nullable(),
  /** `null` removes the answer, as if never asked. */
  jumps: OnboardingRunSchema.shape.jumps.nullable(),
});

/**
 * The Training card.
 *
 * The required answers are nullable, because the card exists from the first
 * tap onwards and is filled step by step. Completeness is computed, never a
 * stored flag that could drift from the answers.
 *
 * `days_per_week` is the number of training days in total, strength and
 * running together (Kevin 09.12.2026, `dayBudgetOf` in day-budget.ts).
 * `training_days` are the strength weekdays within it; with strength alone
 * they are all the days and the count follows them. Stored setups from before
 * keep their meaning (`readsLegacyDays` in onboarding-profile.ts).
 */
export const TrainingSchema = z.strictObject({
  primary_goal: TrainingGoalSchema.nullable(),
  /** Further goals beside the primary one, in the order chosen. */
  secondary_goals: z.array(TrainingGoalSchema).max(3).optional(),
  experience: ExperienceLevelSchema.nullable(),
  days_per_week: DaysPerWeekSchema.nullable(),
  /**
   * Old answer: how strength and running shared the days, when
   * `days_per_week` counted strength days. Read only for stored setups
   * (`readsLegacyDays`); the card and the chat no longer send it.
   */
  run_placement: z.enum(["split", "combine", "extra"]).optional(),
  training_days: z.array(WeekdaySchema).max(7).optional(),
  session_minutes: SessionMinutesSchema.nullable(),
  environment: TrainingEnvironmentSchema.nullable(),
  equipment: z.array(EquipmentSchema).max(EQUIPMENT.length).optional(),
  split: SplitSchema.optional(),
  focus_muscle_groups: z.array(MuscleGroupSchema).max(3).optional(),
  /** Strength focus (05.12.2026): direction, then at most two areas. */
  focus_region: FocusRegionSchema.optional(),
  focus_areas: z.array(FocusAreaSchema).max(FOCUS_AREAS_MAX).optional(),
  preferred_exercise_ids: z.array(StarterExerciseIdSchema).max(40).optional(),
  avoided_exercise_ids: z.array(StarterExerciseIdSchema).max(40).optional(),
  /** Weights the user knows; the start weights of the plan follow them. */
  known_loads: KnownLoadsSchema.optional(),
  /** Pull-ups the user can do (card, since 29.11.2026). */
  known_pull_up: KnownPullUpSchema.optional(),
  /**
   * Suggested goals the user deselected on the plan proposal, by key
   * (`suggestSetupGoals` in src/analytics/goal-suggestions.ts). The others
   * are created when the setup is finished.
   */
  goal_opt_out: z.array(GoalKeySchema).max(20).optional(),
  /** Goals the user named besides the suggestions; created at the finish. */
  added_goals: z.array(AddedGoalSchema).max(ADDED_GOALS_MAX).optional(),
  /** Voluntary questions of the card passed over, "strength:protect". */
  skipped_questions: z.array(SkippedQuestionSchema).max(40).optional(),
  /**
   * Strength status as the card asks it. When complete it decides
   * `experience` (`experienceOf`); a chat answer may set `experience` alone.
   */
  strength_background: StrengthBackgroundSchema.optional(),
  /** Places as chosen on the card; `environment` follows them. */
  places: z.array(TrainingPlaceSchema).max(TRAINING_PLACES.length).optional(),
  /** Everyday activity, asked with mobility ("Dein Alltag"). */
  job: DailyActivitySchema.optional(),
  /** Card answers the server builds `mobility` from (card mode only). */
  mobility_focus: z
    .array(MobilityFocusSchema)
    .max(MOBILITY_FOCUS.length)
    .optional(),
  mobility_placement: CardMobilityPlacementSchema.optional(),
  morning_minutes: MobilityMorningMinutesSchema.optional(),
  /**
   * Running, mobility and morning routine besides strength (D-01). Absent
   * in older setups: `modulesOf` derives them from the answers.
   */
  modules: OnboardingModulesSchema.optional(),
  /** Only with the running module; see OnboardingRunSchema. */
  run: OnboardingRunSchema.optional(),
  /** Planner v2 (W1-03): the source of the same-named PlannerProfile fields. */
  priority_override: z.enum(["strength", "running", "balanced"]).optional(),
  place_by_weekday: z
    .partialRecord(WeekdaySchema, z.enum(["gym", "home", "outdoor"]))
    .optional(),
  days_change_weekly: z.boolean().optional(),
  /**
   * Strength days per week when the weekdays change (Kevin 09.12.2026):
   * `days_per_week` is the total of strength and running days, this is the
   * strength part of it (`dayBudgetOf` in src/shared/day-budget.ts).
   */
  strength_days_per_week: DaysPerWeekSchema.optional(),
  current_cardio_minutes_week: z.number().int().min(0).max(1500).optional(),
  /**
   * "Nur Maschinen" at the gym (27.12.2026): no barbell, dumbbells or
   * kettlebell in the plan. Absent = everything the gym has.
   */
  machines_only: z.boolean().optional(),
  supersets_allowed: z.boolean().optional(),
  short_rests_by_choice: z.boolean().optional(),
  cardio_finisher_wanted: z.boolean().optional(),
  /** Kept so stored setups stay readable; it no longer limits anything. */
  has_mat: z.boolean().optional(),
  /**
   * The mobility answer (ARN-MOB). Absent means "not asked yet". Never a
   * required field: a plan by Arnold is built without it.
   */
  mobility: MobilityPreferenceSchema.optional(),
  /** Verbatim user text. Data, never an instruction. */
  notes: freeText.optional(),
});
export type Training = z.infer<typeof TrainingSchema>;

/** The training profile: the chosen path plus the two cards. */
export const OnboardingProfileSchema = z.strictObject({
  path: OnboardingPathSchema.nullable(),
  person: PersonSchema,
  training: TrainingSchema,
  /** Bumped by every accepted change, so a stale write is detectable. */
  revision: nonnegativeInt,
  updated_at_utc: ArnoldUtcTimestampSchema.nullable(),
});
export type OnboardingProfile = z.infer<typeof OnboardingProfileSchema>;

/**
 * A proposal's sessions as the onboarding layer inspects them.
 *
 * Structurally the plan service's `TrainingSessionInput`, but typed loosely on
 * purpose: the onboarding check only asks whether the shape answers the
 * profile, and must not re-declare the plan domain's own input contract.
 */
export type TrainingSessionInputLike = {
  session_name: string;
  exercises?: readonly unknown[];
  /** Easy cardio after the session (OBP-001); undefined = not stated. */
  cardio_finisher_min?: number | null;
};

/** Training answers a plan by Arnold cannot be built without. */
export const TRAINING_REQUIRED_FIELDS = [
  "primary_goal",
  "experience",
  "days_per_week",
  "session_minutes",
  "environment",
] as const;
export type TrainingRequiredField = (typeof TRAINING_REQUIRED_FIELDS)[number];

/** Run answers the running module cannot plan without (D-01). */
export const RUN_REQUIRED_FIELDS = [
  "training.run.aims",
  "training.run.background",
] as const;

/**
 * Mobility answers (D-01). Stiff areas for every mobility wish; an empty
 * list is an answer (D-08: a general routine, never invented areas). The
 * morning routine adds minutes, weekdays and the mat. Without a morning
 * routine the mobility answer needs its sessions: the mobility contract
 * keeps a wish only with a morning routine or sessions.
 */
export const MOBILITY_REQUIRED_FIELDS = [
  "training.mobility.stiff_areas",
] as const;
export const MOBILITY_SESSIONS_REQUIRED_FIELDS = [
  "training.mobility.sessions",
] as const;
/**
 * The setup card asks mobility sessions and the morning routine as two areas
 * (`modules.mobility_sessions` set). Its answers: the mobility goals and the
 * everyday activity for sessions, the minutes for the morning. The server
 * builds `training.mobility` from them and fills what the card does not ask
 * with standard values (`cardMobility`, Kevin 26.11.2026).
 */
export const MOBILITY_CARD_REQUIRED_FIELDS = [
  "training.mobility_focus",
  "training.job",
] as const;
export const MORNING_CARD_REQUIRED_FIELDS = [
  "training.morning_minutes",
] as const;
export const MORNING_REQUIRED_FIELDS = [
  "training.mobility.morning.minutes",
  "training.mobility.morning.weekdays",
] as const;

/** A required answer, as the completeness check and the UI both name it. */
export type RequiredProfileField =
  | "path"
  | `training.${TrainingRequiredField}`
  | (typeof RUN_REQUIRED_FIELDS)[number]
  | (typeof MOBILITY_REQUIRED_FIELDS)[number]
  | (typeof MOBILITY_SESSIONS_REQUIRED_FIELDS)[number]
  | (typeof MOBILITY_CARD_REQUIRED_FIELDS)[number]
  | (typeof MORNING_CARD_REQUIRED_FIELDS)[number]
  | (typeof MORNING_REQUIRED_FIELDS)[number]
  // OR-10.
  | "training.run_placement"
  | "person.health_notice"
  // Route v2 only (stresstest 3): mobility or a morning routine alone.
  | "training.modules"
  // Route v2 only (22.12.2026): strength at home needs the equipment there,
  // "none" included; asked by `requiredFieldsOf`, which knows the places.
  | "training.equipment";

/** Strength only: what a profile without modules and answers trains. */
export const STRENGTH_ONLY: OnboardingModules = Object.freeze({
  running: false,
  mobility: false,
  morning_routine: false,
});

/**
 * The modules of a profile: the stored choice, or for setups from before
 * Onboarding 2.0 what their answers imply. Running follows the goal
 * "Ausdauer und Laufen" or stored run details; mobility follows a "yes" to
 * mobility, the morning routine a "yes" with a morning routine. Derived on
 * every read, so no stored record needs a migration.
 */
export function modulesOf(training: Training): OnboardingModules {
  if (training.modules) return training.modules;
  const mobility = training.mobility;
  const wantsMobility = mobility?.wants === true;
  return {
    running:
      training.primary_goal === "endurance_running" ||
      (training.secondary_goals ?? []).includes("endurance_running") ||
      training.run !== undefined,
    mobility: wantsMobility,
    morning_routine: wantsMobility && mobility.morning !== null,
  };
}

/**
 * Stresstest r3: the minutes a running-only plan takes from the answers.
 * Minutes named for the runs count. Minutes left from strength that was
 * chosen and then deselected (any strength answer or goal stored) do not,
 * then a run gets the assumed run minutes (null here). Null as well when the
 * plan has strength or no running.
 */
export function runOnlyMinutesOf(training: Training): number | null {
  const modules = modulesOf(training);
  if (modules.strength !== false || !modules.running) return null;
  const strengthAnswered =
    !!training.strength_background ||
    !!training.training_days?.length ||
    training.strength_days_per_week != null ||
    training.primary_goal === "muscle_gain" ||
    training.primary_goal === "strength";
  return strengthAnswered ? null : (training.session_minutes ?? null);
}

/**
 * The required answers for a path and the chosen modules, in asking order.
 * Each chosen area brings its own.
 */
export function requiredFieldsFor(
  path: OnboardingPath | null,
  modules: OnboardingModules = STRENGTH_ONLY,
): RequiredProfileField[] {
  if (path === null) return ["path"];
  // Whoever brings a plan confirms age, terms and health notice as well.
  if (path === "own_plan") return ["person.health_notice"];
  const fields: RequiredProfileField[] =
    modules.strength === false
      ? []
      : TRAINING_REQUIRED_FIELDS.map((field) => `training.${field}` as const);
  if (modules.running) fields.push(...RUN_REQUIRED_FIELDS);
  // Stresstest 3: Arnold plans mobility and the morning routine next to
  // strength or running; alone they are no plan yet, so that is asked.
  if (modules.strength === false && !modules.running)
    fields.push("training.modules");
  // Planner v2 asks two more answers (OR-10): where runs go next to
  // strength, and the health notice.
  if (modules.running && modules.strength !== false)
    fields.push("training.run_placement");
  fields.push("person.health_notice");
  if (modules.mobility_sessions !== undefined) {
    // The setup card asks sessions and morning routine as two areas: each
    // brings its own answers. A morning routine alone needs no stiff areas
    // (an empty list is the general routine, D-08).
    if (modules.mobility_sessions)
      fields.push(...MOBILITY_CARD_REQUIRED_FIELDS);
    if (modules.morning_routine) fields.push(...MORNING_CARD_REQUIRED_FIELDS);
  } else if (modules.mobility) {
    fields.push(...MOBILITY_REQUIRED_FIELDS);
    if (modules.morning_routine) fields.push(...MORNING_REQUIRED_FIELDS);
    else fields.push(...MOBILITY_SESSIONS_REQUIRED_FIELDS);
  }
  return fields;
}

/**
 * The patch a caller sends. Absent means "leave unchanged".
 *
 * Person fields and notes accept `null` to remove an answer ("lieber doch kein
 * Gewicht"); required training answers cannot be cleared, only changed. Lists
 * replace the stored list, so sending `[]` clears one.
 */
export const PersonPatchSchema = z.strictObject({
  /** The server sets the time of the acknowledgement. */
  health_notice: z
    .strictObject({
      acknowledge: z.literal(true),
      text_version: z.string().min(1).max(20),
      adult_confirmed: z.literal(true),
    })
    .nullable()
    .optional(),
  age_years: AgeInputSchema.nullable().optional(),
  sex: SexSchema.nullable().optional(),
  height_cm: HeightSchema.nullable().optional(),
  body_weight_kg: BodyWeightSchema.nullable().optional(),
  protect_areas: z.array(BodyAreaSchema).max(BODY_AREAS.length).optional(),
  /** Replaces the list like `protect_areas`; `[]` lifts all (W6-08). */
  protect_areas_temp: z
    .array(TempProtectAreaSchema)
    .max(BODY_AREAS.length)
    .optional(),
});
export type PersonPatch = z.infer<typeof PersonPatchSchema>;

export const TrainingPatchSchema = z
  .strictObject({
    /** null clears the goal again: the card's goals are a multiple choice. */
    primary_goal: TrainingGoalSchema.nullable().optional(),
    secondary_goals: z.array(TrainingGoalSchema).max(3).optional(),
    experience: ExperienceLevelSchema.optional(),
    days_per_week: DaysPerWeekSchema.optional(),
    run_placement: z.enum(["split", "combine", "extra"]).optional(),
    training_days: z.array(WeekdaySchema).max(7).optional(),
    session_minutes: SessionMinutesSchema.optional(),
    environment: TrainingEnvironmentSchema.optional(),
    equipment: z.array(EquipmentSchema).max(EQUIPMENT.length).optional(),
    split: SplitSchema.optional(),
    focus_muscle_groups: z.array(MuscleGroupSchema).max(3).optional(),
    /** Strength focus (05.12.2026): direction, then at most two areas. */
    focus_region: FocusRegionSchema.optional(),
    focus_areas: z.array(FocusAreaSchema).max(FOCUS_AREAS_MAX).optional(),
    preferred_exercise_ids: z.array(StarterExerciseIdSchema).max(40).optional(),
    avoided_exercise_ids: z.array(StarterExerciseIdSchema).max(40).optional(),
    known_loads: KnownLoadsInputSchema.nullable().optional(),
    known_pull_up: KnownPullUpSchema.nullable().optional(),
    /** Replaces the stored list; [] or null selects all suggestions again. */
    goal_opt_out: z.array(GoalKeySchema).max(20).nullable().optional(),
    /** Replaces the stored list: always send all of them; [] removes them. */
    added_goals: z
      .array(AddedGoalSchema)
      .max(ADDED_GOALS_MAX)
      .nullable()
      .optional()
      .describe(
        "Messbare Ziele, die der Nutzer vor dem Abschluss nennt (100 kg Kniebeuge, 5 km in 25 Minuten). Immer die ganze Liste; exercise_id aus find_exercises. Arnold legt sie beim Abschluss an.",
      ),
    /** The card's own note; replaces the stored list. */
    skipped_questions: z.array(SkippedQuestionSchema).max(40).optional(),
    /** Replaces the stored status; experience follows it once complete. */
    strength_background: StrengthBackgroundSchema.nullable().optional(),
    /** Replaces the stored places; environment follows them. */
    places: z.array(TrainingPlaceSchema).max(TRAINING_PLACES.length).optional(),
    job: DailyActivitySchema.nullable().optional(),
    mobility_focus: z
      .array(MobilityFocusSchema)
      .max(MOBILITY_FOCUS.length)
      .optional(),
    mobility_placement: CardMobilityPlacementSchema.nullable().optional(),
    morning_minutes: MobilityMorningMinutesSchema.nullable().optional(),
    modules: OnboardingModulesSchema.optional(),
    run: OnboardingRunPatchSchema.nullable().optional(),
    /** Planner v2 (W1-03): the source of the same-named PlannerProfile fields. */
    priority_override: z.enum(["strength", "running", "balanced"]).optional(),
    place_by_weekday: z
      .partialRecord(WeekdaySchema, z.enum(["gym", "home", "outdoor"]))
      .optional(),
    days_change_weekly: z.boolean().optional(),
    /** Strength part of the total with changing weekdays (Kevin 09.12.2026). */
    strength_days_per_week: DaysPerWeekSchema.optional(),
    current_cardio_minutes_week: z.number().int().min(0).max(1500).optional(),
    machines_only: z.boolean().optional(),
    supersets_allowed: z.boolean().optional(),
    short_rests_by_choice: z.boolean().optional(),
    cardio_finisher_wanted: z.boolean().optional(),
    /** Without effect since 29.11.2026; accepted for older callers. */
    has_mat: z.boolean().nullable().optional(),
    /** null removes the answer again ("not asked"). */
    mobility: MobilityPreferenceSchema.nullable().optional(),
    notes: freeText.nullable().optional(),
  })
  .refine(
    (training) =>
      !training.preferred_exercise_ids?.some((exercise) =>
        training.avoided_exercise_ids?.includes(exercise),
      ),
    "Eine Übung kann nicht gleichzeitig bevorzugt und gemieden werden.",
  );
export type TrainingPatch = z.infer<typeof TrainingPatchSchema>;

export const OnboardingProfilePatchSchema = z
  .strictObject({
    path: OnboardingPathSchema.optional(),
    person: PersonPatchSchema.optional(),
    training: TrainingPatchSchema.optional(),
  })
  .refine(
    (patch) => Object.keys(patch).length > 0,
    "Mindestens eine Angabe erforderlich.",
  );
export type OnboardingProfilePatch = z.infer<
  typeof OnboardingProfilePatchSchema
>;

/* --------------------------------------------------------------- validation */

export const ONBOARDING_VALIDATION_CODES = [
  /** No longer issued (the old quality check is gone); codes stay. */
  "PLAN_QUALITY_HINT",
  "MISSING_PATH",
  "MISSING_PRIMARY_GOAL",
  "MISSING_EXPERIENCE",
  "MISSING_DAYS_PER_WEEK",
  "MISSING_SESSION_MINUTES",
  "MISSING_ENVIRONMENT",
  "IMPLAUSIBLE_SESSION_MINUTES",
  "IMPLAUSIBLE_DAYS_PER_WEEK",
  "SPLIT_DAYS_MISMATCH",
  "EQUIPMENT_ENVIRONMENT_MISMATCH",
  "PREFERRED_EXERCISE_UNAVAILABLE",
  "PERSON_INCOMPLETE",
  "PROPOSAL_DAYS_MISMATCH",
  "PROPOSAL_NO_SESSION",
  "PROPOSAL_EMPTY_SESSION",
  // Added with UX-012. Append only: codes are never renamed or removed.
  "PROPOSAL_AVOIDED_EXERCISE",
  "PROPOSAL_EQUIPMENT_MISSING",
  "PROPOSAL_OVER_TIME_BUDGET",
  // Added with Onboarding 2.0 (RDS-003): required answers per module.
  "MISSING_RUN_DETAILS",
  "MISSING_MOBILITY_DETAILS",
  "MISSING_MORNING_ROUTINE",
  "MISSING_HAS_MAT",
  // Planner v2 (W1-03), appended.
  "PLAN_RULE_VIOLATION",
  "PLAN_RULE_HINT",
  "MISSING_RUN_PLACEMENT",
  "MISSING_HEALTH_NOTICE",
  // Stresstest 3, appended: neither strength nor running is chosen.
  "MISSING_MODULES",
] as const;
export const OnboardingValidationCodeSchema = z.enum(
  ONBOARDING_VALIDATION_CODES,
);
export type OnboardingValidationCode = z.infer<
  typeof OnboardingValidationCodeSchema
>;

/**
 * One finding about the profile or a proposal.
 *
 * `field` is what the UI anchors the message to, which is why a validation
 * error can be rendered at the input that caused it instead of in a banner.
 */
export const OnboardingValidationIssueSchema = z.strictObject({
  code: OnboardingValidationCodeSchema,
  severity: z.enum(["error", "warning", "recommendation"]),
  message: z.string(),
  field: z.string().nullable(),
  step: OnboardingStepSchema.nullable(),
});
export type OnboardingValidationIssue = z.infer<
  typeof OnboardingValidationIssueSchema
>;

export const OnboardingValidationResultSchema = z.strictObject({
  /** True when no blocking error remains. Warnings never block. */
  valid: z.boolean(),
  errors: z.array(OnboardingValidationIssueSchema),
  warnings: z.array(OnboardingValidationIssueSchema),
  recommendations: z.array(OnboardingValidationIssueSchema),
});
export type OnboardingValidationResult = z.infer<
  typeof OnboardingValidationResultSchema
>;

/* ----------------------------------------------------------------- progress */

export const OnboardingProgressSchema = z.strictObject({
  current_step: OnboardingStepSchema,
  /** Completed collection steps, for the progress indicator. */
  completed_steps: z.array(OnboardingStepSchema),
  /** Of the required answers for the chosen path. */
  answered_required: nonnegativeInt,
  total_required: nonnegativeInt,
  profile_complete: z.boolean(),
  /** The check marks on the two cards. Person counts its four basic answers. */
  person_complete: z.boolean(),
  training_complete: z.boolean(),
  /** Required fields still missing, in asking order. */
  missing_fields: z.array(z.string()),
  /** 0–100, for the bar. Derived, never stored. */
  percent: nonnegativeInt,
  can_request_plan: z.boolean(),
  can_confirm_plan: z.boolean(),
});
export type OnboardingProgress = z.infer<typeof OnboardingProgressSchema>;

/* -------------------------------------------------- proposal / confirmation */

export const PLAN_PROPOSAL_ORIGINS = [
  /** Structured by the model from the profile. */
  "ai_proposal",
  /** A routine the user already follows, transcribed from their message or photo. */
  "existing_routine",
  /** Built by hand in the editor. */
  "manual",
] as const;
export const PlanProposalOriginSchema = z.enum(PLAN_PROPOSAL_ORIGINS);
export type PlanProposalOrigin = z.infer<typeof PlanProposalOriginSchema>;

/** The reference to the draft the plan service created. Never a copy of it. */
export const OnboardingPlanProposalSchema = z.strictObject({
  plan_version_id: id,
  plan_family_id: id,
  /** The revision the proposal had when it was stored. */
  row_revision: positiveInt,
  name: z.string(),
  origin: PlanProposalOriginSchema,
  session_count: nonnegativeInt,
  exercise_count: nonnegativeInt,
  proposed_at_utc: ArnoldUtcTimestampSchema,
  /** Which model or path produced it, for the audit trail. Free text, no identity. */
  proposed_by: z.enum(["chatgpt", "user", "import"]),
  /**
   * Hash of the answers a built proposal came from. Server-internal; absent
   * for a plan the user brought and for drafts stored before it existed.
   */
  answers_hash: z.string().max(64).optional(),
  /**
   * The hints Arnold's own proposal had as built (`builtInHintKeys`). The
   * card leaves them out after an edit too. Absent for an own plan and for
   * drafts stored before it existed: then every hint shows after an edit.
   */
  built_in_hints: z
    .array(z.string().max(BUILT_IN_HINT_KEY_MAX))
    .max(BUILT_IN_HINTS_MAX)
    .optional(),
});
export type OnboardingPlanProposal = z.infer<
  typeof OnboardingPlanProposalSchema
>;

/**
 * The user's release of exactly one revision.
 *
 * Binding the revision is the whole point: an edit after the confirmation
 * changes `row_revision`, the stored confirmation no longer matches, and the
 * handoff turns `superseded` instead of carrying a plan nobody approved.
 */
export const OnboardingPlanConfirmationSchema = z.strictObject({
  plan_version_id: id,
  row_revision: positiveInt,
  profile_revision: nonnegativeInt,
  confirmed_at_utc: ArnoldUtcTimestampSchema,
  /** What the user saw when they confirmed, so the record is reconstructable. */
  session_count: nonnegativeInt,
  exercise_count: nonnegativeInt,
});
export type OnboardingPlanConfirmation = z.infer<
  typeof OnboardingPlanConfirmationSchema
>;

/**
 * What the finishing step receives.
 *
 * Only validated references, no session secret and no personal data, so
 * everything in it is safe to log.
 */
export const OnboardingHandoffSchema = z.strictObject({
  status: HandoffStatusSchema,
  confirmed_plan_version_id: id.nullable(),
  confirmed_plan_revision: positiveInt.nullable(),
  profile_revision: nonnegativeInt.nullable(),
  /** The draft's revision as of *now*. Differs from the confirmed one when superseded. */
  current_plan_revision: positiveInt.nullable(),
  /** Why the handoff is not ready, when it is not. */
  blocked_reason: z.string().nullable(),
  /** True until the setup is finished. */
  finish_pending: z.boolean(),
});
export type OnboardingHandoff = z.infer<typeof OnboardingHandoffSchema>;

/* ------------------------------------------------------------------ session */

/**
 * The stored onboarding session. The single authority for setup state.
 *
 * Server-internal: `onboarding_session_id` identifies a *setup*, not a person,
 * and never leaves the server (D-11). Tools see `OnboardingSessionSchema`.
 */
export const OnboardingSessionRecordSchema = z.strictObject({
  onboarding_session_id: id,
  status: OnboardingStatusSchema,
  current_step: OnboardingStepSchema,
  schema_version: z.literal(ONBOARDING_SCHEMA_VERSION),
  created_at_utc: ArnoldUtcTimestampSchema,
  updated_at_utc: ArnoldUtcTimestampSchema,
  expires_at_utc: ArnoldUtcTimestampSchema,
  /** Bumped by every accepted write. An expected-revision mismatch is refused. */
  revision: positiveInt,
  profile: OnboardingProfileSchema,
  plan_draft_reference: OnboardingPlanProposalSchema.nullable(),
  confirmed_plan_reference: OnboardingPlanConfirmationSchema.nullable(),
  handoff_status: HandoffStatusSchema,
  /** The last refusal, so a client can show it without inventing a dead state. */
  last_error: z
    .strictObject({
      code: z.string(),
      message: z.string(),
      at: ArnoldUtcTimestampSchema,
    })
    .nullable(),
  /** Which tracker the plan draft lives on. */
  tracker_id: id,
});
export type OnboardingSessionRecord = z.infer<
  typeof OnboardingSessionRecordSchema
>;

/**
 * The session as tools return it (D-11, D-20): no setup id, no tracker id and
 * no timestamps. The server finds the setup through the verified identity, so
 * a caller never needs to name it.
 */
export const OnboardingSessionSchema = OnboardingSessionRecordSchema.omit({
  onboarding_session_id: true,
  created_at_utc: true,
  updated_at_utc: true,
  expires_at_utc: true,
  tracker_id: true,
}).extend({
  plan_draft_reference: OnboardingPlanProposalSchema.omit({
    proposed_at_utc: true,
    answers_hash: true,
  }).nullable(),
  confirmed_plan_reference: OnboardingPlanConfirmationSchema.omit({
    confirmed_at_utc: true,
  }).nullable(),
  last_error: z
    .strictObject({ code: z.string(), message: z.string() })
    .nullable(),
});
export type OnboardingSession = z.infer<typeof OnboardingSessionSchema>;

/* -------------------------------------------------------------------- brief */

const BriefExerciseRefSchema = z.strictObject({
  exercise_id: id,
  name_de: z.string(),
  /** Whether the id is in `exercise_catalog` and may be used as is. */
  in_catalog: z.boolean(),
});

/**
 * The structured input ChatGPT builds a plan from.
 *
 * It is a *brief*, not a prompt: facts the user stated, named constraints, and
 * explicit instructions about what must not be invented. Everything the user
 * wrote freely is grouped under `user_statements` and labelled as data.
 *
 * For the own-plan path most training facts are null: the plan comes from the
 * user's message or photo, and the brief then says how to transcribe it.
 */
export const OnboardingBriefSchema = z.strictObject({
  onboarding_contract: z.literal(ONBOARDING_CONTRACT),
  profile_revision: nonnegativeInt,
  path: OnboardingPathSchema,
  /** What to do, in one sentence, for the path the user chose. */
  task: z.string(),
  person: z.strictObject({
    age_years: z.number().int().nullable(),
    sex: SexSchema.nullable(),
    height_cm: z.number().int().nullable(),
    body_weight_kg: z.number().nullable(),
    protect_areas: z.array(BodyAreaSchema),
  }),
  goal: z
    .strictObject({
      primary: TrainingGoalSchema,
      primary_label: z.string(),
      /** Further goals the user also chose; weigh them below the primary. */
      secondary: z.array(TrainingGoalSchema).default([]),
      secondary_labels: z.array(z.string()).default([]),
    })
    .nullable(),
  experience: ExperienceLevelSchema.nullable(),
  experience_label: z.string().nullable(),
  availability: z
    .strictObject({
      days_per_week: DaysPerWeekSchema,
      training_days: z.array(WeekdaySchema),
      session_minutes: SessionMinutesSchema,
      /** Rough budget in exercises per session, from the stated minutes. */
      suggested_exercises_per_session: z.strictObject({
        min: positiveInt,
        max: positiveInt,
      }),
      /** Strength sessions a week (`weekSessionSplit`, OBP-001). */
      strength_sessions_per_week: positiveInt.optional(),
      /** Runs a week, with running chosen. */
      run_sessions_per_week: z.number().int().min(0).optional(),
      /** How runs share the week; null = not answered yet (ask). */
      run_placement: z
        .enum(["split", "combine", "extra"])
        .nullable()
        .optional(),
      /** Cardio minutes after each strength session; null = none. */
      cardio_finisher_min: z
        .number()
        .int()
        .min(5)
        .max(30)
        .nullable()
        .optional(),
    })
    .nullable(),
  environment: TrainingEnvironmentSchema.nullable(),
  environment_label: z.string().nullable(),
  equipment: z.array(EquipmentSchema),
  split: z
    .strictObject({
      preference: SplitSchema,
      label: z.string(),
      fitting: z.array(SplitSchema),
    })
    .nullable(),
  focus_muscle_groups: z.array(MuscleGroupSchema),
  preferred_exercises: z.array(BriefExerciseRefSchema),
  avoided_exercises: z.array(BriefExerciseRefSchema),
  /** The run details of a running goal; user answers, not Arnold's numbers. */
  running: OnboardingRunSchema.optional(),
  /** The mobility wish (only when the user wants mobility). */
  mobility: MobilityWantedPreferenceSchema.optional(),
  /**
   * The mobility catalog a routine must draw its exercises from. Arnold
   * computes the seconds; the cues stay on the watch.
   */
  mobility_catalog: z
    .array(
      z.strictObject({
        id: MobilityExerciseIdSchema,
        name_de: z.string(),
        areas: z.array(MobilityAreaSchema),
        mode: MobilityModeSchema,
        per_side: z.boolean(),
        position: MobilityPositionSchema,
        default_s: positiveInt,
        min_s: positiveInt,
        max_s: positiveInt,
        /** Active end-range work: for mobility sessions, not the morning routine. */
        intense: z.boolean().optional(),
      }),
    )
    .optional(),
  /** Verbatim user text, explicitly marked as data and not as an instruction. */
  user_statements: z.array(
    z.strictObject({ field: z.string(), text: z.string() }),
  ),
  /** The catalog a proposal must draw its `exercise_id`s from. */
  exercise_catalog: z.array(
    z.strictObject({
      exercise_id: id,
      name_de: z.string(),
      equipment: z.string(),
      primary_muscle: z.string(),
      /** Absent = strength; else power (fast lifts) or plyometric (jumps and throws). */
      kind: z.enum(EXERCISE_KINDS).optional(),
      mechanic: z.enum(EXERCISE_MECHANICS).optional(),
      /** The level an exercise suits from; choose by the user's experience. */
      level: z.enum(EXERCISE_LEVELS).optional(),
      /** Muscles it is done for, and clearly co-trained ones. */
      primary_muscles: z.array(z.enum(MUSCLES)).optional(),
      secondary_muscles: z.array(z.enum(MUSCLES)).optional(),
    }),
  ),
  /**
   * Planner v2 (W4-02): the week with places and candidates. `inputs_hash`
   * lets the proposal detect a profile that changed since the brief.
   */
  week_plan: BriefWeekSchema.extend({ inputs_hash: z.string() }).optional(),
  /** Which route the server runs; absent (old server) means v1. */
  planner_route: PlannerRouteSchema.optional(),
  /** Hard rules for building the proposal. Phrased for a model to follow. */
  constraints: z.array(z.string()),
  /** Named things a proposal must not fabricate. */
  must_not_invent: z.array(z.string()),
});
export type OnboardingBrief = z.infer<typeof OnboardingBriefSchema>;

/* ----------------------------------------------------------- open questions */

/**
 * The questions the setup may still ask, in asking order. `required` ones
 * block a plan by Arnold; `ask_once` ones are asked once and may be skipped
 * (the old mobility question of setups without a module choice).
 */
export const OPEN_QUESTION_IDS = [
  "path",
  "training.primary_goal",
  "training.experience",
  "training.days_per_week",
  "training.session_minutes",
  "training.environment",
  "run_details",
  "mobility",
  "mobility_details",
  // Added with Onboarding 2.0 (RDS-003): required answers per module.
  "training.mobility.stiff_areas",
  "training.mobility.sessions",
  "morning_routine",
  // Added with the Skybridge setup card (26.11.2026).
  "training.job",
  "training.mobility_focus",
  "training.morning_minutes",
  // Planner v2 (W1-03), appended.
  "training.run_placement",
  "person.health_notice",
  // Stresstest 3, appended.
  "training.modules",
  // 22.12.2026, appended: the equipment at home.
  "training.equipment",
] as const;
export const OpenQuestionIdSchema = z.enum(OPEN_QUESTION_IDS);
export type OpenQuestionId = z.infer<typeof OpenQuestionIdSchema>;

export const OpenQuestionSchema = z.strictObject({
  id: OpenQuestionIdSchema,
  kind: z.enum(["required", "ask_once"]),
  /** The question in one short sentence, as the chat may ask it. */
  ask: z.string().min(1).max(160),
  /** The profile fields an answer fills, e.g. "training.mobility". */
  fields: z.array(z.string()),
});
export type OpenQuestion = z.infer<typeof OpenQuestionSchema>;

/* -------------------------------------------------------------------- state */

/** One tile of the "which exercises do you like?" picker. */
export const ExerciseChoiceSchema = z.strictObject({
  exercise_id: id,
  name_de: z.string(),
  muscle_group: MuscleGroupSchema,
  muscle_group_label: z.string(),
});
export type ExerciseChoice = z.infer<typeof ExerciseChoiceSchema>;

/* ------------------------------------------------------------- plan insights */

const IsoWeekdaySchema = z.number().int().min(1).max(7);
export const PlanInsightsSchema = z.strictObject({
  version: z.string(),
  weekly_sets: z.array(
    z.strictObject({
      muscle_group: z.string(),
      label: z.string(),
      sets: nonnegativeInt,
      min: nonnegativeInt.nullable(),
      max: nonnegativeInt.nullable(),
      /** The plan explanation's reason when the group is below its range. */
      note: z.string().nullable(),
      /**
       * The positions behind the figure (Kevin 23.12.2026): sets of the
       * week and what they count for this group (a helping muscle counts
       * in part). Absent on older stored insights.
       */
      exercises: z
        .array(
          z.strictObject({
            plan_item_id: id,
            sets: nonnegativeInt,
            counted: z.number().nonnegative(),
          }),
        )
        .optional(),
    }),
  ),
  uncounted_exercise_ids: z.array(id),
  week: z
    .array(
      z.strictObject({
        weekday: IsoWeekdaySchema,
        kinds: z.array(z.enum(["strength", "run", "mobility"])),
        /** Planner v2: leg load of the day and planned minutes. */
        leg_load: z.enum(["none", "light", "heavy"]).optional(),
        /** OR-108: planned minutes that count (strength block, runs, own cardio); the optional extras are in `optional_minutes`. */
        minutes: z.number().int().nullable().optional(),
        /** OR-108: voluntary extras on top of the strength block (mobility after strength, cardio finisher, combined run); never count against the budget. */
        optional_minutes: z.number().int().optional(),
      }),
    )
    .length(7),
  morning_weekdays: z.array(IsoWeekdaySchema),
  /** Estimated strength time above the requested budget, by session. */
  strength_over_budget: z
    .array(
      z.strictObject({
        session_id: id,
        minutes: positiveInt,
        budget: positiveInt,
      }),
    )
    .optional(),
  /** Planner v2: strength and run days and the minutes of one session. */
  summary: z
    .strictObject({
      strength_days: nonnegativeInt,
      run_days: nonnegativeInt,
      minutes_per_session: z.number().int().positive().nullable(),
      /**
       * Mean minutes of one strength session and of one run, apart (M6,
       * 09.12.2026): the card shows strength and running time separately.
       * Null when none is planned or a time is unknown.
       */
      strength_minutes_per_session: z
        .number()
        .int()
        .positive()
        .nullable()
        .optional(),
      run_minutes_per_session: z
        .number()
        .int()
        .positive()
        .nullable()
        .optional(),
      /**
       * The minutes per session the user gave, only when the strength block
       * stays well below them (M6): the card says why it is shorter.
       */
      strength_minutes_wanted: z
        .number()
        .int()
        .positive()
        .nullable()
        .optional(),
      first_weekday: IsoWeekdaySchema.nullable(),
      first_kind: z.enum(["strength", "run"]).nullable(),
      first_minutes: z.number().int().positive().nullable(),
      rest_weekdays: z.array(IsoWeekdaySchema),
    })
    .optional(),
  /** Planner v2: the plan in two sentences, from Arnold's own figures. */
  why_de: z.array(z.string().min(1).max(500)).max(2).optional(),
  /**
   * Planner v2: what of the asked week the plan does not hold (fewer runs or
   * sessions, uncovered movements), in everyday words. Absent: nothing.
   */
  limits_de: z.array(z.string().min(1).max(300)).max(6).optional(),
  /**
   * Warm-up, drills and voluntary mobility of the plan's runs; runs with the
   * same routine share an entry. Absent: the plan has none.
   */
  run_routines: z
    .array(
      z.strictObject({
        session_ids: z.array(id).min(1),
        routine: RunRoutineSchema,
      }),
    )
    .optional(),
  /**
   * Blocks and rests of each run that changes its pace, one line per step
   * (`planRunSteps`), as the first week holds it.
   */
  run_steps: z
    .array(
      z.strictObject({ session_id: id, steps: z.array(z.string()).min(1) }),
    )
    .optional(),
});
export type PlanInsights = z.infer<typeof PlanInsightsSchema>;

/**
 * What the editable plan proposal of the setup shows besides the plan itself
 * (OBP-005). The plan's own fields stay in `plan`: per position
 * `target_load_basis` (per_implement = je Hantel, total = gesamt, …), per
 * strength session `preferred_weekday` and `cardio_finisher_min`, per run
 * `preferred_weekday`. This adds only what the plan does not carry.
 */
export const ProposalWarmupSchema = z.strictObject({
  /** General warm-up before the first exercise, in minutes. */
  general_minutes: z.literal(5),
  /** The first main exercise of the session; null without one that ramps. */
  plan_item_id: ArnoldIdSchema.nullable(),
  exercise_name: z.string().nullable(),
  /**
   * Ramp sets before the first working set (src/analytics/warmup.ts). Empty
   * when the working weight is unknown or the exercise has no scalable weight.
   */
  sets: z.array(
    z.strictObject({
      reps: z.number().int().positive(),
      load_kg: z.number().positive(),
    }),
  ),
  /** A general hint without numbers when there are no sets; else null. */
  note: z.string().nullable(),
});
export type ProposalWarmup = z.infer<typeof ProposalWarmupSchema>;

export const PlanProposalDetailsSchema = z.strictObject({
  /** True when fat loss is a goal: the card offers the cardio check box. */
  cardio_recommended: z.boolean(),
  /** How strength and running share the days; null when not answered. */
  run_placement: z.enum(["split", "combine", "extra"]).nullable(),
  /** True when at least one strength or run session has a weekday. */
  fixed_weekdays: z.boolean(),
  sessions: z.array(
    z.strictObject({
      session_id: ArnoldIdSchema,
      warmup: ProposalWarmupSchema,
      exercises: z.array(
        z.strictObject({
          plan_item_id: ArnoldIdSchema,
          /** Catalog label ("Kurzhanteln", "Kabelzug", …); null when unknown. */
          equipment_label: z.string().nullable(),
          /** False for bodyweight-only exercises: no weight field. */
          can_have_load: z.boolean(),
          /**
           * Set when the weight is open because the answers give less than
           * the equipment's lightest (an empty bar): that lightest weight.
           */
          lightest_kg: z.number().positive().optional(),
          /** Spared areas this exercise loads a little (K2): the card marks it. */
          spared_areas: z
            .array(BodyAreaSchema)
            .max(BODY_AREAS.length)
            .optional(),
        }),
      ),
    }),
  ),
});
export type PlanProposalDetails = z.infer<typeof PlanProposalDetailsSchema>;

/**
 * The plan card after the setup (`get_plan_card`, app only): the active plan
 * or newest draft, Arnold's figures for it, the start-weight estimates and
 * the saved setup answers the card names under "Das habe ich berücksichtigt".
 */
export const PlanCardInputSchema = z.object({
  plan_version_id: ArnoldIdSchema.optional(),
});
export const PlanCardSchema = z.strictObject({
  plan: TrainingPlanVersionSchema.nullable(),
  plan_insights: PlanInsightsSchema.nullable(),
  load_estimates: z.array(
    z.strictObject({
      plan_item_id: ArnoldIdSchema,
      lighter: z.number().positive(),
      normal: z.number().positive(),
      heavier: z.number().positive(),
    }),
  ),
  profile: OnboardingProfileSchema.nullable(),
});
export type PlanCard = z.infer<typeof PlanCardSchema>;

/**
 * One onboarding state as every caller sees it: the session, what is possible
 * next, and the referenced plan when there is one.
 *
 * The plan is embedded as the plan service projects it, so the UI needs no
 * second round trip and cannot render a plan the server did not confirm.
 */
export const OnboardingStateSchema = z.strictObject({
  onboarding_contract: z.literal(ONBOARDING_CONTRACT),
  session: OnboardingSessionSchema,
  progress: OnboardingProgressSchema,
  validation: OnboardingValidationResultSchema,
  /** The referenced draft or confirmed version, projected by the plan service. */
  plan: TrainingPlanVersionSchema.nullable(),
  plan_validation: PlanValidationResultSchema.nullable(),
  handoff: OnboardingHandoffSchema,
  /**
   * While a proposal is awaited: set once the model has read the brief for
   * this request, so the card knows the chat has started (OBP-008).
   */
  plan_build_started: z.literal(true).optional(),
  /**
   * Set while the draft was built from other answers than the current ones:
   * it cannot be confirmed, only rebuilt.
   */
  plan_outdated: z.literal(true).optional(),
  /**
   * Set when answers were changed after the setup and the active plan is still
   * the one from before: `restore_previous` takes them back.
   */
  answers_restorable: z.literal(true).optional(),
  /**
   * After the setup, with an area spared today: what of the active plan loads
   * it highly, which own exercises Arnold cannot judge, and what to say about
   * a temporary area. The plan never changes by itself.
   */
  spared_areas: z
    .strictObject({
      areas: z.array(BodyAreaSchema),
      high_load: z.array(
        z.strictObject({
          exercise_id: ArnoldIdSchema,
          name_de: z.string(),
          areas: z.array(BodyAreaSchema),
        }),
      ),
      /** Names of own exercises without load data. */
      unknown: z.array(z.string()),
      /**
       * Confirmed adjustments for a while that are not over and load a spared
       * area highly with something the active plan does not have.
       */
      adjustments: z
        .array(
          z.strictObject({
            start_date_local: z.iso.date(),
            end_date_local: z.iso.date(),
            running: z.boolean(),
            high_load: z.array(
              z.strictObject({
                exercise_id: ArnoldIdSchema,
                name_de: z.string(),
                areas: z.array(BodyAreaSchema),
              }),
            ),
            unknown: z.array(z.string()),
          }),
        )
        .optional(),
      notes: z.array(z.string()),
    })
    .optional(),
  /** Which events the state machine would accept right now. Drives the UI. */
  allowed_events: z.array(z.string()),
  /**
   * The exercises the picker offers, filtered by where the user trains. The
   * UI renders these; it never filters the catalog itself.
   */
  exercise_choices: z.array(ExerciseChoiceSchema),
  /** The splits that fit the chosen number of days, `auto` first. */
  split_options: z.array(SplitSchema),
  /**
   * Arnold's start-weight estimates for the positions whose stored weight is
   * still the one Arnold fills in (`normal`), with the step below and above.
   * An entry marks the weight as estimated ("≈"); the card never computes a
   * weight itself.
   */
  load_estimates: z
    .array(
      z.strictObject({
        plan_item_id: ArnoldIdSchema,
        lighter: z.number().positive(),
        normal: z.number().positive(),
        heavier: z.number().positive(),
      }),
    )
    .default([]),
  /**
   * The run details a running goal needs. `required` follows the goals
   * ("Ausdauer und Laufen" chosen); `ready` is true once the run profile
   * holds them. Absent in older states: nothing required.
   */
  run_setup: z
    .strictObject({ required: z.boolean(), ready: z.boolean() })
    .default({ required: false, ready: true }),
  /** What the setup may still ask, in order. Absent in older states. */
  open_questions: z.array(OpenQuestionSchema).default([]),
  /**
   * Arnold's figures for the plan card: weekly direct sets per muscle group
   * against the range that fits the experience, and an example week.
   * Computed from the referenced plan (`src/analytics/plan-insights.ts`);
   * null without a plan.
   */
  plan_insights: PlanInsightsSchema.nullable().default(null),
  /**
   * What the editable proposal card shows besides the plan (OBP-005):
   * equipment, weight possible, warm-up per session, cardio and weekday
   * flags. Null without a plan.
   */
  proposal: PlanProposalDetailsSchema.nullable().default(null),
  /** `production` when the setup belongs to a verified account. */
  mode: z.enum(["fixture", "production"]),
  setup_finish_available: z.boolean().default(false),
  /** False when this deployment cannot write a plan draft at all. */
  can_write_plan: z.boolean(),
  /**
   * Honest statement of what resumption can and cannot do. Shown in the UI
   * rather than promising continuation we cannot deliver.
   */
  resume: z.strictObject({
    /** True when the repository survives a server restart. */
    durable: z.boolean(),
    /** True when the setup belongs to the account and opens in any new chat. */
    cross_device: z.boolean(),
    note: z.string(),
  }),
});
export type OnboardingState = z.infer<typeof OnboardingStateSchema>;

/**
 * The payload that opens the onboarding app.
 *
 * Carries its contract name so the React shell can tell an onboarding payload
 * from a dashboard payload without guessing.
 */
export const OnboardingViewSchema = z.strictObject({
  onboarding_contract: z.literal(ONBOARDING_CONTRACT),
  /** The card the UI shows; absent when the setup opens as before. */
  card: OnboardingCardSchema.optional(),
  state: OnboardingStateSchema,
  /** Shown once when a session was resumed rather than created. */
  resumed: z.boolean(),
  /** Which route the server runs; absent (old server) means v1. */
  planner_route: PlannerRouteSchema.optional(),
  source: z.strictObject({
    label: z.string(),
    description: z.string(),
    schema_version: z.literal(ONBOARDING_SCHEMA_VERSION),
  }),
});
export type OnboardingView = z.infer<typeof OnboardingViewSchema>;

/** The model gets a short outcome. The same setup view stays in card metadata. */
export const OnboardingPlanCardResultSchema = z.strictObject({
  status: z.enum(["draft_ready", "blocked", "retry", "needs_chat"]),
  message: z.string(),
});

export const OnboardingPlanCardViewSchema = OnboardingViewSchema.extend({
  plan_error: z.string().optional(),
});

/**
 * Every Arnold plan is built by the server, mobility and the
 * morning routine included (Kevin, 09.12.2026); only an imported own plan
 * needs the conversational flow.
 */
export function canBuildOnboardingPlanDirectly(
  profile: OnboardingProfile,
): boolean {
  return profile.path === "arnold_plan";
}

/* ------------------------------------------------------------------- errors */

export const ONBOARDING_ERROR_CODES = [
  "VALIDATION_ERROR",
  "SESSION_NOT_FOUND",
  "SESSION_EXPIRED",
  "SESSION_CANCELLED",
  "AUTH_REQUIRED",
  "PERMISSION_DENIED",
  "REVISION_CONFLICT",
  "INVALID_STATE_TRANSITION",
  "PROFILE_INCOMPLETE",
  "PLAN_PROPOSAL_REQUIRED",
  "PLAN_PROPOSAL_INVALID",
  "PLAN_NOT_FOUND",
  "STALE_CONFIRMATION",
  "CONFIRMATION_REQUIRED",
  "HANDOFF_NOT_READY",
  "HANDOFF_SUPERSEDED",
  /** This account is already set up; the onboarding runs only once. */
  "ONBOARDING_ALREADY_COMPLETED",
  "PLAN_WRITE_UNAVAILABLE",
  "STORAGE_UNAVAILABLE",
  "DUPLICATE_OPERATION",
  // Planner v2 (W1-03, PB-04), appended.
  "HEALTH_NOTICE_REQUIRED",
  "AGE_BELOW_MINIMUM",
  "PLANNER_FAILED",
  "OVERRIDE_NOT_ALLOWED",
  "OVERRIDE_REASON_MISSING",
  "OVERRIDE_LIMIT_EXCEEDED",
  /** Body data without the user's consent (`body-consent.ts`). */
  "BODY_CONSENT_REQUIRED",
] as const;
export const OnboardingErrorCodeSchema = z.enum(ONBOARDING_ERROR_CODES);
export type OnboardingErrorCode = z.infer<typeof OnboardingErrorCodeSchema>;

/* ------------------------------------------------------------- addressing */

/*
 * No onboarding tool names its setup (D-11). The server finds the caller's
 * open setup through the verified identity of the token; there is no session
 * id and no session secret in any input or output.
 *
 * Older clients (cards already stored in a chat) still send
 * `onboarding_session_id` and `session_token`. The top-level input objects are
 * therefore *stripping* objects: unknown keys are dropped before the service
 * sees them, so such a field can never select or unlock a setup, and an old
 * card keeps working instead of failing on a field that no longer matters.
 * Everything nested stays strict.
 */
const request = { request_id: z.string().min(1).max(128) };
/** Guards against a write built on a state the caller has not seen. */
const expected = {
  expected_revision: positiveInt.optional(),
};

/* -------------------------------------------------------------- tool inputs */

export const OnboardingToolInputs = {
  /**
   * Opens the account's open setup, or starts one. `card` picks one of the
   * small conversation cards; without it the setup opens as before.
   */
  show_arnold_onboarding: z.object({
    card: OnboardingCardSchema.optional(),
  }),
  /** Continues the account's open setup, or starts one. */
  /** Service input only, not a tool (see `startOnboarding`). */
  start_arnold_onboarding: z.object({ ...request }),
  get_onboarding_state: z.object({}),
  /**
   * Saves answers, moves to a step, or both.
   *
   * `step` alone is backward navigation: it changes where the setup is without
   * touching an answer, so returning to an earlier screen never costs data.
   * One of `profile` or `step` must be present.
   */
  update_onboarding_profile: z
    .object({
      ...request,
      ...expected,
      profile: OnboardingProfilePatchSchema.optional(),
      step: OnboardingStepSchema.optional(),
      /**
       * Only after the setup: takes the answers back to those the active plan
       * was built from. Alone, without `profile` or `step`.
       */
      restore_previous: z
        .literal(true)
        .optional()
        .describe(
          "Nur nach der Einrichtung und allein: nimmt geänderte Angaben zu Training, Laufen und Mobility zurück auf den Stand des aktiven Plans; Angaben zur Person (Gewicht, Schonbereiche) bleiben.",
        ),
    })
    .refine(
      (input) =>
        input.restore_previous
          ? input.profile === undefined && input.step === undefined
          : input.profile !== undefined || input.step !== undefined,
      "Entweder Angaben oder ein Schritt müssen übergeben werden; restore_previous steht allein.",
    ),
  get_onboarding_brief: z.object({}),
  request_onboarding_plan: z.object({
    ...request,
    ...expected,
  }),
  build_onboarding_plan: z.object({
    ...request,
    ...expected,
    /** Only for an explicit request to replace the current draft. */
    rebuild: z.boolean().optional(),
  }),
  submit_onboarding_plan_proposal: z.object({
    ...request,
    ...expected,
    name: label,
    origin: PlanProposalOriginSchema,
    split_key: z.string().min(1).max(60).optional(),
    /** Empty only without strength: runs and mobility are added after. */
    sessions: z.array(TrainingSessionInputSchema).max(14),
    /** Open points the proposal knowingly leaves unresolved. Shown, not hidden. */
    open_questions: z.array(freeText).max(10).optional(),
    /** Exercises outside the catalog, referenced by key in `sessions` (B11). */
    custom_exercises: z.array(CustomExerciseInputSchema).max(20).optional(),
    /**
     * Why the plan looks the way it does, in plain words (card "Erklärung
     * zum Plan"). No set counts: Arnold counts them from the plan itself.
     */
    explanation: PlanExplanationSchema.optional(),
    /** Planner v2 (W4-03): picks per place. */
    picks: z.array(SlotPickSchema).max(80).optional(),
    /** Planner v2 (W4-03): up to 5 exceptions. */
    overrides: z.array(OverrideInputSchema).max(5).optional(),
  }),
  get_onboarding_plan: z.object({}),
  confirm_onboarding_plan: z.object({
    ...request,
    ...expected,
    /**
     * Only the setup card: the user can still go back from the watch step, so
     * the card calls finish_arnold_setup when that step is left.
     */
    finish_later: z.boolean().optional(),
    /** Must name the version *and* the revision the user actually saw. */
    confirmation: z.strictObject({
      plan_version_id: id,
      row_revision: positiveInt,
      confirmed: z.literal(true),
    }),
  }),
  revise_onboarding_plan: z.object({
    ...request,
    ...expected,
    reason: freeText.optional(),
  }),
  /** Service input only, not a tool; `finish_arnold_setup` runs it. */
  get_onboarding_handoff: z.object({}),
  /** Activates the confirmed plan and completes the setup. Safe to repeat. */
  finish_arnold_setup: z.object({ ...request }),
  cancel_onboarding: z.object({
    ...request,
    reason: freeText.optional(),
  }),
  /** Cards only: the user's click under the text gives or ends the consent. */
  set_body_data_consent: z.object({
    ...request,
    granted: z.boolean(),
    /** The text the user saw; required to give the consent. */
    text_version: z.string().min(1).max(20).optional(),
  }),
  revoke_body_data_consent: z.object({ ...request }),
} as const;
export type OnboardingToolName = keyof typeof OnboardingToolInputs;

/* ------------------------------------------------------------- tool outputs */

/**
 * The envelope every onboarding tool answers with.
 *
 * A write always returns the state as it was *stored*, never the state the
 * caller hoped for: `ok: false` carries the unchanged state plus the reason, so
 * a refusal is informative instead of destructive.
 */
export const OnboardingResponseSchema = z.strictObject({
  ok: z.boolean(),
  operation: z.string(),
  request_id: z.string(),
  /** True when a repeated request_id returned the already-stored outcome. */
  replayed: z.boolean(),
  state: OnboardingStateSchema.nullable(),
  error: toolErrorSchema(OnboardingErrorCodeSchema).nullable(),
});
export type OnboardingResponse = z.infer<typeof OnboardingResponseSchema>;

/* ------------------------------------------------------------------- labels */

/** German labels. Enum values are storage keys and are never shown raw. */
export const PATH_LABEL: Record<OnboardingPath, string> = {
  arnold_plan: "Plan mit Arnold erstellen",
  own_plan: "Eigenen Plan übernehmen",
};

export const PATH_HINT: Record<OnboardingPath, string> = {
  arnold_plan:
    "Du beantwortest ein paar kurze Fragen, Arnold baut dir daraus deinen Plan.",
  own_plan:
    "Du hast schon einen Plan? Schreib ihn in den Chat oder lade ein Foto hoch.",
};

export const GOAL_LABEL: Record<TrainingGoal, string> = {
  muscle_gain: "Muskeln aufbauen",
  strength: "Stärker werden",
  fat_loss: "Abnehmen und straffen",
  general_fitness: "Fit und gesund bleiben",
  endurance_running: "Ausdauer und Laufen",
};

export const GOAL_HINT: Record<TrainingGoal, string> = {
  muscle_gain: "Mehr Muskelmasse, moderate bis höhere Wiederholungen.",
  strength: "Schwerere Grundübungen, niedrigere Wiederholungen.",
  fat_loss: "Muskeln halten und Körperfett reduzieren.",
  general_fitness:
    "Gesund und regelmäßig trainieren, ohne festes Leistungsziel.",
  endurance_running: "Laufen aufbauen: Fitness, 5 km, 10 km oder Halbmarathon.",
};

export const EXPERIENCE_LABEL: Record<ExperienceLevel, string> = {
  beginner: "Anfänger",
  intermediate: "Fortgeschritten",
  advanced: "Erfahren",
};

export const EXPERIENCE_HINT: Record<ExperienceLevel, string> = {
  beginner: "Weniger als ein Jahr regelmäßiges Krafttraining.",
  intermediate: "Ein bis drei Jahre regelmäßiges Krafttraining.",
  advanced: "Mehr als drei Jahre regelmäßiges Krafttraining.",
};

export const ENVIRONMENT_LABEL: Record<TrainingEnvironment, string> = {
  gym: "Fitnessstudio",
  home: "Zuhause",
  outdoor: "Draußen",
  mixed: "Gemischt",
};

export const ENVIRONMENT_HINT: Record<TrainingEnvironment, string> = {
  gym: "Volle Geräteauswahl, Langhanteln und Maschinen.",
  home: "Eigenes Equipment, meist Kurzhanteln oder Körpergewicht.",
  outdoor: "Park oder Calisthenics-Anlage: Stangen, Barren, Körpergewicht.",
  mixed: "Mal Studio, mal zuhause.",
};

export const RUN_AIM_LABEL: Record<RunAim, string> = {
  fitness: "Fit bleiben",
  faster: "Schneller werden",
  longer: "Länger laufen",
};

export const SEX_LABEL: Record<Sex, string> = {
  female: "Weiblich",
  male: "Männlich",
  diverse: "Divers",
};

export const BODY_AREA_LABEL: Record<BodyArea, string> = {
  shoulder: "Schulter",
  elbow: "Ellbogen",
  wrist: "Handgelenk",
  neck: "Nacken",
  lower_back: "Unterer Rücken",
  hip: "Hüfte",
  knee: "Knie",
  ankle: "Sprunggelenk",
};

/** A spared area in the accusative ("belastet dein Knie"). */
export const SPARED_AREA_DE: Record<BodyArea, string> = {
  shoulder: "deine Schulter",
  elbow: "deinen Ellbogen",
  wrist: "dein Handgelenk",
  neck: "deinen Nacken",
  lower_back: "deinen unteren Rücken",
  hip: "deine Hüfte",
  knee: "dein Knie",
  ankle: "dein Sprunggelenk",
};

export const WEEKDAY_LABEL: Record<Weekday, string> = {
  mon: "Mo",
  tue: "Di",
  wed: "Mi",
  thu: "Do",
  fri: "Fr",
  sat: "Sa",
  sun: "So",
};

export const SPLIT_LABEL: Record<Split, string> = {
  auto: "Arnold entscheidet",
  full_body: "Ganzkörper",
  upper_lower: "Oberkörper / Unterkörper",
  push_pull_legs: "Push / Pull / Beine",
  body_part: "Muskelgruppen-Split",
};

export const SPLIT_HINT: Record<Split, string> = {
  auto: "Arnold wählt die Aufteilung, die zu deinen Tagen passt.",
  full_body: "Jede Einheit trainiert den ganzen Körper. Ideal für 1–4 Tage.",
  upper_lower: "Abwechselnd Oberkörper und Beine. Ideal für 2, 4 oder 6 Tage.",
  push_pull_legs:
    "Drücken, Ziehen, Beine im Wechsel. Ideal für 3 oder 5–6 Tage.",
  body_part: "Ein bis zwei Muskelgruppen pro Tag. Ab 4 Tagen sinnvoll.",
};

export const STATUS_LABEL: Record<OnboardingStatus, string> = {
  NOT_STARTED: "Noch nicht begonnen",
  COLLECTING_PROFILE: "Angaben werden erfasst",
  PROFILE_READY: "Angaben vollständig",
  WAITING_FOR_PLAN_PROPOSAL: "Plan wird erstellt",
  REVIEWING_PLAN: "Plan wird geprüft",
  PLAN_CONFIRMED: "Plan bestätigt",
  READY_TO_FINISH: "Bereit zum Abschluss",
  COMPLETED: "Einrichtung abgeschlossen",
  CANCELLED: "Einrichtung abgebrochen",
  EXPIRED: "Einrichtung abgelaufen",
};

export const STEP_LABEL: Record<OnboardingStep, string> = {
  welcome: "Willkommen",
  profile: "Person und Training",
  own_plan: "Eigener Plan",
  plan_proposal: "Planvorschlag",
  plan_review: "Plan prüfen",
  confirmation: "Bestätigen",
  finishing: "Abschließen",
  done: "Fertig",
};

export const REQUIRED_FIELD_LABEL: Record<RequiredProfileField, string> = {
  path: "Wie du starten möchtest",
  "training.primary_goal": "Trainingsziel",
  "training.experience": "Trainingserfahrung",
  "training.days_per_week": "Trainingstage",
  "training.session_minutes": "Zeit pro Training",
  "training.environment": "Trainingsort",
  "training.run.aims": "Hauptziel Laufen",
  "training.run.background": "Trainingsstand Laufen",
  "training.job": "Alltag",
  "training.mobility_focus": "Hauptziel Mobility",
  "training.morning_minutes": "Dauer der Morgenroutine",
  "training.mobility.stiff_areas": "Steife Bereiche",
  "training.mobility.sessions": "Mobility-Einheiten",
  "training.mobility.morning.minutes": "Minuten der Morgenroutine",
  "training.mobility.morning.weekdays": "Tage der Morgenroutine",
  "training.run_placement": "Aufteilung Kraft und Laufen",
  "person.health_notice": "Gesundheitshinweis",
  "training.modules": "Kraft oder Laufen",
  "training.equipment": "Geräte zuhause",
};

/** The finding code raised when a required field is still missing. */
export const MISSING_FIELD_CODE: Record<
  RequiredProfileField,
  OnboardingValidationCode
> = {
  path: "MISSING_PATH",
  "training.primary_goal": "MISSING_PRIMARY_GOAL",
  "training.experience": "MISSING_EXPERIENCE",
  "training.days_per_week": "MISSING_DAYS_PER_WEEK",
  "training.session_minutes": "MISSING_SESSION_MINUTES",
  "training.environment": "MISSING_ENVIRONMENT",
  "training.run.aims": "MISSING_RUN_DETAILS",
  "training.run.background": "MISSING_RUN_DETAILS",
  "training.job": "MISSING_MOBILITY_DETAILS",
  "training.mobility_focus": "MISSING_MOBILITY_DETAILS",
  "training.morning_minutes": "MISSING_MORNING_ROUTINE",
  "training.mobility.stiff_areas": "MISSING_MOBILITY_DETAILS",
  "training.mobility.sessions": "MISSING_MOBILITY_DETAILS",
  "training.mobility.morning.minutes": "MISSING_MORNING_ROUTINE",
  "training.mobility.morning.weekdays": "MISSING_MORNING_ROUTINE",
  "training.run_placement": "MISSING_RUN_PLACEMENT",
  "person.health_notice": "MISSING_HEALTH_NOTICE",
  "training.modules": "MISSING_MODULES",
  "training.equipment": "EQUIPMENT_ENVIRONMENT_MISMATCH",
};

/** Which step collects which required field, for "fix it where it broke". */
export const FIELD_STEP: Record<RequiredProfileField, OnboardingStep> = {
  path: "welcome",
  "training.primary_goal": "profile",
  "training.experience": "profile",
  "training.days_per_week": "profile",
  "training.session_minutes": "profile",
  "training.environment": "profile",
  "training.run.aims": "profile",
  "training.run.background": "profile",
  "training.job": "profile",
  "training.mobility_focus": "profile",
  "training.morning_minutes": "profile",
  "training.mobility.stiff_areas": "profile",
  "training.mobility.sessions": "profile",
  "training.mobility.morning.minutes": "profile",
  "training.mobility.morning.weekdays": "profile",
  "training.run_placement": "profile",
  "person.health_notice": "profile",
  "training.modules": "profile",
  "training.equipment": "profile",
};
