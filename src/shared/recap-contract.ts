import { z } from "zod";
import { ArnoldIdSchema, ArnoldLoadBasisSchema } from "./arnold-schema-v1.js";

/**
 * Rückblick nach dem Training (UX-006).
 *
 * The overview card shows it once, at the top, after a new workout. Every
 * field comes from the server; the card shows and computes nothing. A part the
 * server does not deliver (`records` empty, `week_goal` and `suggestion` null)
 * is not shown at all.
 */
const count = z.number().int().nonnegative();

export const RecapRecordSchema = z.strictObject({
  exercise_id: ArnoldIdSchema,
  exercise_name: z.string().min(1),
  metric: z.enum(["max_load", "max_reps_at_load", "max_reps_bodyweight"]),
  /** kg for max_load, repetitions otherwise. */
  value: z.number().finite(),
  previous_value: z.number().finite(),
  load_kg: z.number().finite().nullable(),
  reps: count.nullable(),
  load_basis: ArnoldLoadBasisSchema,
});

/** The server's own progression for one exercise, for next time. */
export const RecapSuggestionSchema = z.strictObject({
  exercise_id: ArnoldIdSchema,
  exercise_name: z.string().min(1),
  decision: z.enum(["increase", "more_reps", "reduce"]),
  load_basis: ArnoldLoadBasisSchema,
  /** Working weight of the first set next time and last time; null without weight. */
  next_load_kg: z.number().finite().nullable(),
  last_load_kg: z.number().finite().nullable(),
  /** Repetitions of the first set next time and last time. */
  next_reps: count,
  last_reps: count,
});

/** Facts of a new run (UX-014); a value the server does not know is left out. */
export const RecapRunSchema = z.strictObject({
  distance_m: z.number().positive().finite().nullable(),
  duration_s: z.number().positive().finite().nullable(),
  pace_s_per_km: z.number().positive().finite().nullable(),
});

/**
 * Views of the planner's read-only results (ARN-WP, W5-01). Every field of
 * them is optional where it sits (recap, overview, `get_workout`): an old
 * server leaves it out, a new one only sets it when there is something to
 * say. They mirror `WeekLoad`, `RestAdherence` and `ReadinessOffer` of
 * `src/analytics/planner/types.ts`; the interface shows them and computes
 * nothing. They are read from the data every time, never stored.
 */
export const RestHintViewSchema = z.strictObject({
  exercise_id: ArnoldIdSchema,
  kind: z.enum(["short_rests", "long_rests"]),
  message_de: z.string().min(1),
});
export type RestHintView = z.infer<typeof RestHintViewSchema>;

const SessionLoadViewSchema = z.strictObject({
  date_local: z.iso.date(),
  kind: z.enum(["strength", "run", "mobility", "cardio"]),
  status: z.enum(["planned", "done"]),
  minutes: count.nullable(),
  minutes_source: z.enum(["set_times", "duration", "planned"]).nullable(),
  rpe: z.number().min(0).max(10).nullable(),
  rpe_source: z
    .enum(["session_rpe", "run_rpe", "rir", "planned", "none"])
    .nullable(),
  /** Unknown stays null, never 0. */
  load_au: z.number().finite().nonnegative().nullable(),
});
export const WeekLoadViewSchema = z.strictObject({
  week_start_local: z.iso.date(),
  sessions: z.array(SessionLoadViewSchema),
  week_load_au: z.number().finite().nonnegative().nullable(),
  known_share: z.number().min(0).max(1),
  reference_load_au: z.number().finite().nonnegative().nullable(),
  ratio: z.number().finite().nonnegative().nullable(),
  finding: z.enum(["week_load_above_reference"]).nullable(),
  low_weeks_in_row: count,
});
export type WeekLoadView = z.infer<typeof WeekLoadViewSchema>;

export const ReadinessOfferViewSchema = z.strictObject({
  /** `${today_local}:${session_id}:${kind}`. */
  offer_id: z.string().min(1),
  kind: z.enum(["swap", "lighter", "move"]),
  groups: z.array(z.enum(["heart", "sleep", "self"])).min(1),
  message_de: z.string().min(1),
  /** Null for "move": moving is offered in the conversation. */
  apply: z
    .strictObject({
      tool: z.literal("create_plan_adjustment"),
      input: z.strictObject({
        kind: z.literal("today"),
        lighter: z.literal(true).optional(),
        session_id: ArnoldIdSchema.optional(),
      }),
    })
    .nullable(),
});
export type ReadinessOfferView = z.infer<typeof ReadinessOfferViewSchema>;

/**
 * A review offer (ARN-WP, W6-07): a ladder step, a plateau answer or a
 * cadence offer. Always an offer, never a plan change; "yes" goes through an
 * existing plan edit (`replace_plan_exercise` with `swap`), the offer carries
 * only the data that edit needs. `kind` is a closed list that later packages
 * extend additively (W6-10: `step_goal`, `lighter_week`, `missed_move`).
 */
export const REVIEW_OFFER_KINDS = [
  "ladder_step",
  "plateau",
  "plan_review",
  "exercise_refresh",
  "plan_rebuild",
  "declared_mismatch",
  "step_goal",
  "lighter_week",
  "missed_move",
] as const;
export const ReviewOfferViewSchema = z.strictObject({
  kind: z.enum(REVIEW_OFFER_KINDS),
  /** The key of a "no" (`offer-declined:<offer_id>`). */
  offer_id: z.string().min(1).max(200),
  message_de: z.string().min(1),
  /** The exercise the offer is about. */
  exercise_id: ArnoldIdSchema.optional(),
  /** Plateau answer: which stage or kind of answer. */
  finding: z
    .enum([
      "reduce_weight",
      "add_set",
      "lighter_week",
      "swap_variant",
      "change_rep_range",
      "technique_hint",
      "short_rests_note",
    ])
    .optional(),
  /** Cadence offers: weeks since the plan began. */
  weeks_since: count.optional(),
  /** `lighter_week`: what is said (offer, note without change, or advice to see a doctor) and the content. */
  signal: z.enum(["lighter_week", "note", "check_up"]).optional(),
  variant: z.enum(["strength", "overload"]).optional(),
  /** `step_goal`: a target in steps per day, never a limit. */
  step_target: z.number().int().positive().optional(),
  /** `missed_move`: where a missed unit can go (null = it falls away this week). */
  move: z
    .strictObject({
      unit_id: z.string().min(1).max(200),
      from_local: z.iso.date(),
      to_local: z.iso.date().nullable(),
    })
    .optional(),
  /** Data for `replace_plan_exercise`; absent when the offer is not a swap. */
  swap: z
    .strictObject({
      plan_item_id: ArnoldIdSchema,
      from_exercise_id: ArnoldIdSchema,
      to_exercise_id: ArnoldIdSchema,
    })
    .optional(),
});
export type ReviewOfferView = z.infer<typeof ReviewOfferViewSchema>;

/** One session the adjustment shortened (`create_plan_adjustment`, W6-02). */
export const ShortenedViewSchema = z.strictObject({
  session_id: ArnoldIdSchema,
  dropped: z.array(ArnoldIdSchema),
  steps: z.array(z.number().int()),
  fits: z.boolean(),
  /** Where a session that is too short for strength can go (OR-89); absent without one. */
  offer: z.enum(["mobility", "easy_run", "postpone"]).optional(),
});
export type ShortenedView = z.infer<typeof ShortenedViewSchema>;

export const ArnoldRecapSchema = z.strictObject({
  /** Absent means a strength workout (before UX-014). */
  kind: z.enum(["strength", "run"]).optional(),
  /** Only for kind "run"; strength fields are then empty and not shown. */
  run: RecapRunSchema.optional(),
  workout_id: ArnoldIdSchema,
  date: z.iso.date(),
  title: z.string().min(1),
  from_watch: z.boolean(),
  exercise_count: count,
  working_set_count: count,
  /** New records of exactly this workout, best first; at most three. */
  records: z.array(RecapRecordSchema).max(3),
  /** Set only when this workout is the one that reached the weekly goal. */
  week_goal: z
    .strictObject({
      goal: z.number().int().positive(),
      training_days: count,
    })
    .nullable(),
  /** At most one; null without a progression from the server. */
  suggestion: RecapSuggestionSchema.nullable(),
  /** Session the suggestion belongs to, so the card can open it. */
  next_session_id: ArnoldIdSchema.nullable(),
  /** ARN-WP (optional): rest times far off the plan. Absent without a finding. */
  rest_hint: RestHintViewSchema.optional(),
  /** ARN-WP (optional): load of the calendar week. Absent without data. */
  week_load: WeekLoadViewSchema.optional(),
  /** ARN-WP (optional, W6-07): ladder, plateau and cadence offers. Absent without one. */
  review_offers: z.array(ReviewOfferViewSchema).max(5).optional(),
});
export type ArnoldRecap = z.infer<typeof ArnoldRecapSchema>;

/** Receipt key of "seen": one per workout, the same on every device. */
export const recapSeenRequestId = (workoutId: string) =>
  `recap-seen:${workoutId}`;

/** Input of `mark_recap_seen`: only the workout; user and key come from the server. */
export const MarkRecapSeenInputSchema = z.strictObject({
  workout_id: ArnoldIdSchema,
});
export type MarkRecapSeenInput = z.infer<typeof MarkRecapSeenInputSchema>;

export const MarkRecapSeenOutputSchema = z.strictObject({
  ok: z.boolean(),
  workout_id: z.string(),
  /** True when it was marked before; nothing was written again. */
  replayed: z.boolean(),
  error: z
    .strictObject({
      code: z.string(),
      message: z.string(),
      retryable: z.boolean(),
    })
    .nullable(),
});
export type MarkRecapSeenOutput = z.infer<typeof MarkRecapSeenOutputSchema>;
