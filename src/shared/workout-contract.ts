import { z } from "zod";
import { toolErrorSchema } from "./write-recovery.js";
import { ProgressionSchema } from "../analytics/progression.js";
import { CardioModalitySchema } from "./planner-contract.js";
import {
  ReadinessOfferViewSchema,
  RestHintViewSchema,
} from "./recap-contract.js";
import { StrengthAdviceSchema } from "../analytics/strength-advice.js";
import {
  EXERCISE_KINDS,
  EXERCISE_MECHANICS,
  MUSCLES,
} from "./exercise-starter-catalog.js";
import {
  ArnoldBodyWeightSchema,
  ArnoldGoalKindSchema,
  ArnoldGoalSchema,
  GOAL_TARGET_MAX,
  GoalRunDistanceSchema,
  ArnoldExerciseSchema,
  ArnoldWorkoutSchema,
  ArnoldSetSchema,
  ArnoldPlanItemSchema,
  ArnoldPlanVersionSchema,
  ArnoldIdSchema,
  ArnoldLoadBasisSchema,
  ArnoldExecutionModeSchema,
} from "./arnold-schema-v1.js";

/**
 * The movements of the catalog (`family_key`): what an own exercise is
 * described with, so the planner and the swaps read it like any other.
 */
export const OWN_MOVEMENTS = [
  "press",
  "fly",
  "raise",
  "extension",
  "curl",
  "pull",
  "row",
  "shrug",
  "squat",
  "lunge",
  "hinge",
  "abduction",
  "adduction",
  "flexion",
  "rotation",
  "stability",
  "hold",
  "carry",
  "jump",
  "throw",
  "olympic",
] as const;
export type OwnMovement = (typeof OWN_MOVEMENTS)[number];

const request = { request_id: z.string().min(1).max(128) };
/** Session RPE, 0 to 10 (ARN-WP). Only what the user said, never estimated. */
const SessionRpeSchema =
  ArnoldWorkoutSchema.unwrap().shape.session_rpe.unwrap();
const id = ArnoldIdSchema;
const text = z.string().min(1).max(4000);
const source = z.enum(["chat", "ui"]).optional();
const s = ArnoldSetSchema.unwrap().shape;
export const SetMeasurementsSchema = z.strictObject({
  set_type: s.set_type,
  reps: s.reps,
  reps_basis: s.reps_basis,
  load_kg: s.load_kg,
  load_basis: s.load_basis,
  implement_count: s.implement_count,
  execution_mode: s.execution_mode,
  side: s.side,
  rpe: s.rpe.optional(),
  rir: s.rir.optional(),
  notes: text.nullable().optional(),
  /**
   * ARN-WP, all optional: held seconds of a hold exercise (the set then has
   * reps 0), and when the set began and ended. Unknown stays absent.
   */
  duration_s: s.duration_s,
  started_at_utc: s.started_at_utc,
  ended_at_utc: s.ended_at_utc,
});
export const LogSetSchema = SetMeasurementsSchema.extend({
  exercise_id: id,
  plan_item_id: id.nullable().optional(),
  set_number: s.set_number.optional(),
  exercise_order: s.exercise_order.optional(),
});
/**
 * Values Arnold does not store without an explicit yes from the user (B13):
 * a load above this or more repetitions than this in one set.
 */
export const UNUSUAL_SET_LIMITS = Object.freeze({
  load_kg: 500,
  reps: 100,
  /** Held seconds of one set (a hold above ten minutes is a typo until confirmed). */
  duration_s: 600,
});
/**
 * The same question asked earlier where the way a weight is counted says
 * more: 500 kg on a leg press display can be real, 120 kg per dumbbell or
 * 400 kg on a bar almost never is. Without a known load basis the general
 * limit applies.
 */
export const UNUSUAL_LOAD_BY_BASIS: Readonly<Record<string, number>> =
  Object.freeze({
    per_implement: 100,
    total: 350,
    added: 150,
    assistance: 150,
    machine_display: UNUSUAL_SET_LIMITS.load_kg,
  });
/** Load bases that name an outside weight; body weight and extra weight do not. */
const EXTERNAL_LOAD_BASES: ReadonlySet<string> = new Set([
  "total",
  "per_implement",
  "machine_display",
]);
/**
 * 0 kg on a barbell, dumbbell or machine: almost always a weight nobody
 * named. Stored only after the user's yes, and never the base of a proposal
 * (an unknown load is unknown, not 0).
 */
export function isZeroExternalLoad(set: {
  load_kg?: number | null;
  load_basis?: string | null;
}): boolean {
  return (
    set.load_kg === 0 &&
    typeof set.load_basis === "string" &&
    EXTERNAL_LOAD_BASES.has(set.load_basis)
  );
}
/** True for a weight or repetition count that needs the user's yes. */
export function isUnusualSet(set: {
  load_kg?: number | null;
  reps?: number | null;
  duration_s?: number | null;
  load_basis?: string | null;
}): boolean {
  const limit =
    (set.load_basis ? UNUSUAL_LOAD_BY_BASIS[set.load_basis] : undefined) ??
    UNUSUAL_SET_LIMITS.load_kg;
  return (
    (set.load_kg ?? 0) > limit ||
    (set.reps ?? 0) > UNUSUAL_SET_LIMITS.reps ||
    (set.duration_s ?? 0) > UNUSUAL_SET_LIMITS.duration_s
  );
}
/** Sent only after the user confirmed an unusual value in the chat. */
const unusual = { confirm_unusual_values: z.literal(true).optional() };
const correction = {
  correct_completed: z.boolean().optional(),
  correction_reason: text.optional(),
};
/** How the sets of one exercise are measured; shared by all its sets. */
export const SetConventionsSchema = z.strictObject({
  load_basis: ArnoldLoadBasisSchema,
  execution_mode: ArnoldExecutionModeSchema,
  implement_count: z.number().int().positive(),
  reps_basis: s.reps_basis,
});
export type SetConventions = z.infer<typeof SetConventionsSchema>;
export const ProposedSetSchema = z.strictObject({
  reps: s.reps,
  /** null for bodyweight, or while the weight is still unknown. */
  load_kg: s.load_kg,
  side: s.side,
  /** ARN-WP (optional): held seconds of a hold exercise; reps is then 0. */
  duration_s: s.duration_s,
});
export type ProposedSet = z.infer<typeof ProposedSetSchema>;
/**
 * One exercise of a session as "so gemacht" would save it: Arnold's
 * recommendation from the last working sets (`progression`), else the last
 * working sets as they were, else the plan target. `missing` names what is
 * unknown; such an exercise is not saved until it is filled in.
 */
export const ProposedExerciseSchema = z.strictObject({
  plan_item_id: id.nullable(),
  exercise_id: id,
  exercise_name: z.string().min(1),
  conventions: SetConventionsSchema,
  sets: z.array(ProposedSetSchema),
  source: z.enum(["progression", "last_time", "plan"]),
  last_date: z.iso.date().nullable(),
  /** Why the values differ from last time; only with source `progression`. */
  progression: ProgressionSchema.optional(),
  target_sets: z.number().int().positive().nullable(),
  rep_min: z.number().int().nonnegative().nullable(),
  rep_max: z.number().int().nonnegative().nullable(),
  /** ARN-WP (optional): hold time target in seconds of a hold exercise. */
  target_seconds: z.number().int().min(5).max(600).optional(),
  /** The plan's effort target (repetitions in reserve); absent without one. */
  target_rir: z.number().int().nonnegative().optional(),
  /**
   * `top_backoff`: the first set is the heavy one, the others are lighter;
   * the effort question then belongs to the first set. Absent: one weight.
   */
  set_scheme: z.enum(["top_backoff"]).optional(),
  /**
   * Warm-up sets before the first working set (lighter, few repetitions),
   * computed by Arnold. They are not stored as training. Absent without any.
   */
  warmup: z
    .array(
      z.strictObject({
        reps: z.number().int().positive(),
        load_kg: z.number().positive(),
      }),
    )
    .optional(),
  /** True in a lighter week: fewer sets, nothing stepped up. Else absent. */
  lighter: z.literal(true).optional(),
  missing: z.array(z.enum(["sets", "reps", "load"])),
});
export type ProposedExercise = z.infer<typeof ProposedExerciseSchema>;
export const SessionProposalSchema = z.strictObject({
  plan_version_id: id,
  session_id: id,
  session_name: z.string().min(1),
  session_order: z.number().int().positive(),
  exercises: z.array(ProposedExerciseSchema),
});
export type SessionProposal = z.infer<typeof SessionProposalSchema>;

/**
 * Effort of one exercise: repetitions in reserve after its last working set.
 * The training card sends the lower end of its three answers.
 */
export const EffortRirSchema = z.number().int().min(0).max(10);
/** The card's answers to "Wie viele wären noch gegangen?" and what they store. */
export const EFFORT_ANSWERS = Object.freeze({
  /** Keine mehr. */
  none: 0,
  /** 1 bis 2. */
  some: 1,
  /** 3 oder mehr. */
  plenty: 3,
});
export type EffortAnswer = keyof typeof EFFORT_ANSWERS;

/** A set given in `log_workout`; conventions come from the exercise. */
const QuickSetSchema = z.strictObject({
  reps: s.reps,
  load_kg: s.load_kg
    .optional()
    .describe(
      "Gewicht in kg in der Lastdefinition der Übung (z. B. pro Hantel); bei Körpergewicht weglassen.",
    ),
  side: s.side
    .optional()
    .describe("Nur bei einseitigen Übungen: left oder right."),
  duration_s: s.duration_s.describe(
    "Nur bei Halteübungen: gehaltene Sekunden dieses Satzes (Wiederholungen dann 0).",
  ),
});
export const LogWorkoutExerciseSchema = z
  .strictObject({
    plan_item_id: id
      .optional()
      .describe(
        "Planposition aus dem Vorschlag, die geändert wird. Ohne plan_item_id wird die Übung zusätzlich angehängt.",
      ),
    exercise_id: id
      .optional()
      .describe(
        "Andere Übung an dieser Planposition (Tausch) oder die zusätzliche Übung.",
      ),
    skip: z
      .boolean()
      .optional()
      .describe("true: diese Planposition heute nicht gemacht."),
    sets: z
      .array(QuickSetSchema)
      .min(1)
      .max(30)
      .optional()
      .describe("Alle Sätze einzeln, wenn sie sich unterscheiden."),
    set_count: z
      .number()
      .int()
      .positive()
      .max(30)
      .optional()
      .describe("Anzahl der Sätze, wenn alle gleich sind."),
    reps: s.reps.optional().describe("Wiederholungen für jeden Satz."),
    duration_s: s.duration_s.describe(
      "Nur bei Halteübungen: gehaltene Sekunden für jeden Satz (Wiederholungen dann 0).",
    ),
    load_kg: s.load_kg
      .optional()
      .describe("Gewicht für jeden Satz, in der Lastdefinition der Übung."),
    load_basis: ArnoldLoadBasisSchema.optional().describe(
      "Nur wenn die Last anders gemeint ist als bei der Übung üblich, z. B. added für Zusatzgewicht bei Klimmzügen oder Dips („mit 10 kg Zusatz“), assistance für Unterstützung an der Maschine.",
    ),
    effort_rir: EffortRirSchema.optional().describe(
      "Anstrengung: wie viele Wiederholungen nach dem letzten Satz dieser Übung noch gegangen wären (0 = keine mehr). Nur wenn der Nutzer es sagt, nie schätzen. Geht auch allein mit plan_item_id, ohne andere Werte.",
    ),
  })
  .refine((v) => v.plan_item_id || v.exercise_id, {
    message: "plan_item_id oder exercise_id erforderlich.",
  });
export type LogWorkoutExercise = z.infer<typeof LogWorkoutExerciseSchema>;

/**
 * Input of `rate_workout` (W5-02): the session RPE of a completed strength or
 * cardio workout, added afterwards. The first value needs no reason; another
 * value than the saved one needs the actor `correct_completed`.
 */
export const RateWorkoutInputSchema = z.strictObject({
  ...request,
  workout_id: id,
  session_rpe: SessionRpeSchema,
  expected_row_revision: z.number().int().positive().optional(),
});
export type RateWorkoutInput = z.infer<typeof RateWorkoutInputSchema>;

export const WriteInputs = {
  start_workout: z.strictObject({
    ...request,
    workout_date_local: z.iso.date(),
    timezone: ArnoldWorkoutSchema.unwrap().shape.timezone,
    session_name: text,
    plan_version_id: id.optional(),
    session_id: id.optional(),
    notes: text.optional(),
    started_at_utc: z.iso
      .datetime()
      .refine((v) => v.endsWith("Z"))
      .optional(),
    confirm_duplicate: z
      .literal(true)
      .optional()
      .describe(
        "Nur nach ausdrücklichem Ja: ein zweites laufendes Training derselben Einheit am selben Tag.",
      ),
    source,
  }),
  log_workout_sets: z.strictObject({
    ...request,
    workout_id: id,
    sets: z.array(LogSetSchema).min(1).max(100),
    source,
    ...unusual,
  }),
  update_set: z.strictObject({
    ...request,
    set_id: id,
    expected_row_revision: z.number().int().positive(),
    changes: SetMeasurementsSchema.partial().refine(
      (v) => Object.keys(v).length > 0,
      "Mindestens eine Änderung erforderlich.",
    ),
    ...correction,
    ...unusual,
  }),
  void_set: z.strictObject({
    ...request,
    set_id: id,
    expected_row_revision: z.number().int().positive(),
    ...correction,
  }),
  complete_workout: z.strictObject({
    ...request,
    workout_id: id,
    expected_row_revision: z.number().int().positive(),
    ended_at_utc: z.iso
      .datetime()
      .refine((v) => v.endsWith("Z"))
      .optional(),
    session_rpe: SessionRpeSchema.optional(),
    confirm_duplicate: z
      .literal(true)
      .optional()
      .describe(
        "Nur nach ausdrücklichem Ja: dieselbe Einheit ist für den Tag schon gespeichert und wird zusätzlich abgeschlossen.",
      ),
  }),
  cancel_workout: z.strictObject({
    ...request,
    workout_id: id,
    expected_row_revision: z.number().int().positive(),
  }),
  log_workout: z
    .strictObject({
      ...request,
      workout_date_local: z.iso.date(),
      timezone: ArnoldWorkoutSchema.unwrap().shape.timezone,
      plan_version_id: id.optional(),
      session_id: id
        .optional()
        .describe(
          "Trainingstag des Plans; ohne Änderungen werden die Sätze aus dem Vorschlag gespeichert (Arnolds Empfehlung aus dem letzten Training, sonst letztes Mal, sonst Planziel).",
        ),
      same_as_last_time: z
        .literal(true)
        .optional()
        .describe(
          "Nur wenn der Nutzer ausdrücklich genau die Werte vom letzten Mal gemacht hat („alles wie letztes Mal“): speichert die Sätze des letzten Trainings statt Arnolds Empfehlung.",
        ),
      session_name: text
        .optional()
        .describe("Name des Trainings; Pflicht ohne session_id."),
      exercises: z
        .array(LogWorkoutExerciseSchema)
        .max(30)
        .optional()
        .describe(
          "Nur Abweichungen vom Vorschlag: Tausch, Weglassen, andere Werte oder zusätzliche Übungen. Ohne session_id die vollständige Liste.",
        ),
      replaces_workout_id: id
        .optional()
        .describe(
          "Ersetzt ein bereits gespeichertes Training desselben Tages (Bearbeiten); das alte wird verworfen.",
        ),
      expected_row_revision: z
        .number()
        .int()
        .positive()
        .optional()
        .describe("Revision des ersetzten Trainings."),
      notes: text.optional(),
      started_at_utc: z.iso
        .datetime()
        .refine((v) => v.endsWith("Z"))
        .optional()
        .describe(
          "Beginn in UTC, nur wenn bekannt; muss am Trainingstag liegen.",
        ),
      ended_at_utc: z.iso
        .datetime()
        .refine((v) => v.endsWith("Z"))
        .optional()
        .describe("Ende in UTC, nur wenn bekannt; nicht vor dem Beginn."),
      confirm_duplicate: z
        .literal(true)
        .optional()
        .describe(
          "Nur nach ausdrücklichem Ja: dasselbe Training am selben Tag ein weiteres Mal speichern.",
        ),
      session_rpe: SessionRpeSchema.optional().describe(
        "Anstrengung der ganzen Einheit von 0 bis 10; nur wenn der Nutzer sie nennt, nie schätzen.",
      ),
      kind: z
        .literal("cardio")
        .optional()
        .describe(
          "Nur für eine erledigte eigene Cardio-Einheit (Rad, Crosstrainer, Rudern, Gehen): kind cardio mit minutes, intensity und modality. Ohne kind ist es Krafttraining.",
        ),
      minutes: z
        .number()
        .int()
        .min(1)
        .max(600)
        .optional()
        .describe("Nur kind cardio: Dauer in Minuten, wenn bekannt."),
      intensity: z
        .enum(["easy", "moderate", "hard"])
        .optional()
        .describe("Nur kind cardio: easy, moderate oder hard, wenn bekannt."),
      modality: CardioModalitySchema.optional().describe(
        "Nur kind cardio: Gerät oder Art, wenn bekannt.",
      ),
      source,
      ...unusual,
    })
    .superRefine((v, ctx) => {
      const issue = (path: string, message: string) =>
        ctx.addIssue({ code: "custom", path: [path], message });
      if (v.kind === "cardio") {
        if (v.exercises !== undefined)
          issue("exercises", "Eine Cardio-Einheit hat keine Übungen.");
        if (v.same_as_last_time !== undefined)
          issue(
            "same_as_last_time",
            "Eine Cardio-Einheit hat kein letztes Mal mit Sätzen.",
          );
      } else
        for (const key of ["minutes", "intensity", "modality"] as const)
          if (v[key] !== undefined)
            issue(key, `${key} gibt es nur bei kind cardio.`);
    }),
  rate_workout: RateWorkoutInputSchema,
  void_workout: z.strictObject({
    ...request,
    workout_id: id,
    expected_row_revision: z.number().int().positive(),
    correction_reason: text,
    replaced_by_workout_id: id
      .optional()
      .describe(
        "Nur beim Ersetzen: dasselbe Training, das es ersetzt (gleiche Einheit, gleicher Tag, abgeschlossen). Es übernimmt die Messwerte der Uhr.",
      ),
  }),
  create_exercise: z.strictObject({
    ...request,
    name_de: text,
    name_en: text.nullable().optional(),
    equipment: text.describe(
      "Gerät mit diesen Wörtern: Körpergewicht, Kurzhanteln, Langhantel, Hantelbank, Kettlebell, Klimmzugstange, Dip-Barren, Widerstandsbänder, Box, Medizinball, Maschine, Kabelzug; mehrere mit Komma.",
    ),
    primary_muscles: z
      .array(z.enum(MUSCLES))
      .min(1)
      .max(4)
      .optional()
      .describe(
        "Hauptmuskeln, der wichtigste zuerst. Nötig, damit die Übung in einen Arnold-Plan kann und ihre Sätze zählen. Ist es nicht eindeutig, den Nutzer fragen, nie raten.",
      ),
    secondary_muscles: z
      .array(z.enum(MUSCLES))
      .max(8)
      .optional()
      .describe("Deutlich mittrainierte Muskeln; sie zählen halb."),
    movement: z
      .enum(OWN_MOVEMENTS)
      .optional()
      .describe(
        "Bewegung: press Drücken, fly Fliegende, raise Heben (Seitheben, Wadenheben), extension Strecken, curl Beugen, pull Ziehen von oben, row Rudern, squat Kniebeuge, lunge Ausfallschritt, hinge Hüftbeuge, flexion Crunch, stability Rumpf stabil, hold Halten, carry Tragen, jump Sprung, throw Wurf, olympic schneller Lift.",
      ),
    measure: z
      .enum(["reps", "seconds"])
      .optional()
      .describe("seconds nur bei Halteübungen; sonst Wiederholungen."),
    unilateral: z
      .boolean()
      .optional()
      .describe("true: jede Seite einzeln, Wiederholungen pro Seite."),
    kind: z
      .enum(EXERCISE_KINDS)
      .optional()
      .describe("Ohne Angabe strength, bei Sprung und Wurf plyometric."),
    mechanic: z
      .enum(EXERCISE_MECHANICS)
      .optional()
      .describe("Nur nötig, wenn movement es nicht sagt."),
    default_load_basis: ArnoldExerciseSchema.unwrap()
      .shape.default_load_basis.optional()
      .describe(
        "Wie das Gewicht zählt; ohne Angabe nach dem Gerät (Kurzhanteln pro Hantel, Maschine und Kabel wie angezeigt).",
      ),
    // Older calls name these; the fields above say the same more clearly.
    family_key: text.optional(),
    variant_key: text.optional(),
    primary_muscle: text.optional(),
    default_execution_mode:
      ArnoldExerciseSchema.unwrap().shape.default_execution_mode.optional(),
    default_implement_count: z.number().int().positive().optional(),
  }),
  create_training_goal: z.strictObject({
    ...request,
    kind: ArnoldGoalKindSchema,
    exercise_id: id
      .optional()
      .describe("Übungs-ID; nur für exercise_load und exercise_reps."),
    target_value: z
      .number()
      .positive()
      .max(GOAL_TARGET_MAX.run_time_for_distance)
      .describe(
        "Zielwert: kg für body_weight und exercise_load, Wiederholungen für exercise_reps, Kilometer am Stück für run_distance, Minuten am Stück für run_duration, Sekunden für die Strecke bei run_time_for_distance (5 km unter 25 Minuten = 1500).",
      ),
    run_distance_m: GoalRunDistanceSchema.optional().describe(
      "Nur für run_time_for_distance: die Strecke in Metern, z. B. 5000 oder 10000.",
    ),
    load_basis: ArnoldGoalSchema.unwrap()
      .shape.load_basis.unwrap()
      .optional()
      .describe(
        "Nur für exercise_load: Lastdefinition des Ziels; ohne Angabe die der Übung.",
      ),
    source,
  }),
  update_training_goal: z.strictObject({
    ...request,
    goal_id: id,
    expected_row_revision: z.number().int().positive(),
    target_value: z
      .number()
      .positive()
      .max(GOAL_TARGET_MAX.run_time_for_distance)
      .describe("Neuer Zielwert in der Einheit der Zielart."),
  }),
  archive_training_goal: z.strictObject({
    ...request,
    goal_id: id,
    expected_row_revision: z.number().int().positive(),
  }),
  log_body_weight: z.strictObject({
    ...request,
    measured_on: z.iso
      .date()
      .describe("Lokales Kalenderdatum der Messung, YYYY-MM-DD."),
    timezone: ArnoldWorkoutSchema.unwrap().shape.timezone,
    weight_kg: ArnoldBodyWeightSchema.unwrap().shape.weight_kg,
    source,
  }),
  void_body_weight: z.strictObject({
    ...request,
    body_weight_id: id,
    expected_row_revision: z.number().int().positive(),
  }),
} as const;
/**
 * Input of `decline_training_offer` (W6-04b): a no to an offer (watch values,
 * old-plan offer "plan-rules-offer"); stored as the receipt
 * `offer-declined:<offer_id>`.
 */
export const DeclineTrainingOfferInputSchema = z.strictObject({
  ...request,
  offer_id: z.string().min(1).max(200),
});
export type DeclineTrainingOfferInput = z.infer<
  typeof DeclineTrainingOfferInputSchema
>;
export type WriteOperation = keyof typeof WriteInputs;
export type WriteInput<K extends WriteOperation> = z.infer<
  (typeof WriteInputs)[K]
>;
export const WriteErrorCodeSchema = z.enum([
  "VALIDATION_ERROR",
  "EXERCISE_NOT_FOUND",
  "WORKOUT_NOT_FOUND",
  "SET_NOT_FOUND",
  "GOAL_NOT_FOUND",
  "BODY_WEIGHT_NOT_FOUND",
  /** An active goal of that kind for that exercise exists already. */
  "GOAL_EXISTS",
  "INVALID_STATUS_TRANSITION",
  "REVISION_CONFLICT",
  "DUPLICATE_OPERATION",
  "SCHEMA_MISMATCH",
  "TEMPLATE_WRITE_FORBIDDEN",
  "AUTH_REQUIRED",
  "PERMISSION_DENIED",
  "STORAGE_UNAVAILABLE",
  "EXERCISE_MATCH_FOUND",
  /** An unusual value needs the user's explicit yes (B13). */
  "CONFIRMATION_REQUIRED",
  /** The workout date is after today in the workout's time zone (B13). */
  "DATE_IN_FUTURE",
  /** The same session is already saved for that day; ask before a second. */
  "DUPLICATE_WORKOUT",
]);
export type WriteErrorCode = z.infer<typeof WriteErrorCodeSchema>;
export const WriteResultSchema = z.strictObject({
  workout: ArnoldWorkoutSchema.nullable(),
  sets: z.array(ArnoldSetSchema),
  exercise: ArnoldExerciseSchema.nullable(),
  // Added with goals; older stored receipts have neither field.
  goal: ArnoldGoalSchema.nullable().optional(),
  body_weight: ArnoldBodyWeightSchema.nullable().optional(),
  warnings: z.array(z.string()),
});
export type WriteResult = z.infer<typeof WriteResultSchema>;
export const WriteResponseSchema = z
  .strictObject({
    ok: z.boolean(),
    operation: z.enum(
      Object.keys(WriteInputs) as [WriteOperation, ...WriteOperation[]],
    ),
    request_id: z.string(),
    replayed: z.boolean(),
    result: WriteResultSchema.nullable(),
    error: toolErrorSchema(WriteErrorCodeSchema).nullable(),
  })
  .superRefine((value, ctx) => {
    if (
      value.ok
        ? value.result === null || value.error !== null
        : value.result !== null || value.error === null || value.replayed
    )
      ctx.addIssue({
        code: "custom",
        message:
          "Ergebnis und Fehler widersprechen dem bestätigten Operationsstatus.",
      });
  });
export type WriteResponse = z.infer<typeof WriteResponseSchema>;
export const WorkoutContextSchema = z.strictObject({
  tracker_id: ArnoldIdSchema,
  workout: ArnoldWorkoutSchema.nullable(),
  sets: z.array(ArnoldSetSchema),
  workouts: z.array(ArnoldWorkoutSchema),
  exercises: z.array(ArnoldExerciseSchema),
  plans: z.array(ArnoldPlanVersionSchema),
  plan_items: z.array(ArnoldPlanItemSchema),
  /** "So gemacht" for every session of the active plan, in session order. */
  proposals: z.array(SessionProposalSchema),
  /**
   * Arnold's advice on the strength plan as a whole: whether a lighter week
   * is worth offering, and exercises that could take one more set. Null or
   * absent when there is nothing to judge.
   */
  advice: StrengthAdviceSchema.nullable().optional(),
  /**
   * ARN-WP (optional): next to `advice`, never inside it (its schema is
   * strict and stays as it is). Recomputed on every read, never stored.
   */
  readiness_offer: ReadinessOfferViewSchema.nullable().optional(),
  rest_hint: RestHintViewSchema.nullable().optional(),
  write_mode: z.enum(["disabled", "fixture", "database"]),
  can_write: z.boolean(),
  can_correct_completed: z.boolean(),
});
export type WorkoutContext = z.infer<typeof WorkoutContextSchema>;
