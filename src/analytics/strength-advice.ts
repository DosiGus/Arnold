import { z } from "zod";
import { addDays, daysBetween } from "./period.js";
import type { Progression } from "./progression.js";

/**
 * Advice on the strength plan as a whole (Stufe 2). The progression decides
 * weight and repetitions of one exercise; this looks across the exercises of
 * the active plan and answers two questions:
 *
 *   - Lighter week? When at least half of the recently trained exercises are
 *     strained at once (Arnold already takes weight off, or the last session
 *     was at the limit without progress), the cause is probably fatigue, not
 *     one exercise. Then a lighter week is worth offering.
 *   - One more set? When a single exercise is stuck although the user is not
 *     at the limit, and its muscle group gets fewer than about ten direct
 *     sets a week, more volume is the likelier way forward.
 *
 * Both are offers. Nothing here changes a plan: a lighter week is an
 * adjustment for a while the user confirms, one more set is a plan change
 * the user confirms.
 *
 * Why on demand and not by calendar: a planned week off in the middle of a
 * programme did not help muscle growth and cost some strength (Coleman et
 * al. 2024); lighter weeks when fatigue shows are coaching practice (Bell et
 * al. 2023, expert consensus), not a tested rule. Why ten sets: muscle growth
 * benefits from about ten weekly sets on (ACSM 2026), with diminishing
 * returns beyond (Pelland et al. 2025). The thresholds below are Arnold's
 * product decisions.
 *
 * Pure and deterministic. No clock: "recently" is counted from the user's
 * newest training day, which the caller passes as `as_of`.
 */

export const STRENGTH_ADVICE_VERSION = "1.0.0";

/** An exercise counts when it was trained this many days before `as_of`. */
export const ADVICE_RECENT_DAYS = 21;
/** A lighter week needs at least this many exercises to judge. */
export const LIGHTER_MIN_JUDGED = 3;
/** ... at least this many of them strained ... */
export const LIGHTER_MIN_STRAINED = 2;
/** ... and at least this share of them. */
export const LIGHTER_STRAINED_SHARE = 0.5;
/** After a lighter week, no new one is offered for this many days. */
export const LIGHTER_PAUSE_DAYS = 28;
/** One more set is offered below this many direct weekly sets of the group. */
export const MORE_SETS_BELOW_WEEKLY = 10;
/** An exercise is never raised above this many sets. */
export const MORE_SETS_MAX_PER_EXERCISE = 5;
/** At most this many exercises get the offer at once. */
export const MORE_SETS_MAX_OFFERS = 2;

type Verdict = Pick<
  Progression,
  "decision" | "reason" | "effort" | "stalled_sessions"
>;

/** One strength position of the active plan, in plan order. */
export interface AdviceExercise {
  plan_item_id: string;
  exercise_id: string;
  exercise_name: string;
  /** The catalog's muscle group; null when the exercise has none. */
  muscle_group: string | null;
  /** Planned sets; null when the plan states none. */
  target_sets: number | null;
  /** Day of the last normal session with this exercise; null without one. */
  last_date: string | null;
  /** Arnold's recommendation for next time; null when there is none. */
  progression: Verdict | null;
}

/** A lighter week the user has or had, whatever its state. */
export interface AdviceLighterWeek {
  status: "draft" | "confirmed" | "cancelled";
  end_date_local: string;
}

export interface StrengthAdviceInput {
  /** The user's newest training day (local calendar day). */
  as_of: string;
  exercises: readonly AdviceExercise[];
  lighter_weeks: readonly AdviceLighterWeek[];
}

export const StrengthAdviceSchema = z.strictObject({
  version: z.literal(STRENGTH_ADVICE_VERSION),
  /** The training day the advice was counted from. */
  as_of: z.iso.date(),
  lighter_week: z.strictObject({
    /** True: offer a lighter week. Never start one without the user's yes. */
    suggested: z.boolean(),
    /** Exercises trained recently that have a recommendation. */
    judged: z.number().int().nonnegative(),
    /** Of those: Arnold takes weight off, or at the limit without progress. */
    strained: z.number().int().nonnegative(),
    /**
     * Why no lighter week is offered although the exercises are strained:
     * one is already planned or running, or one ended less than four weeks
     * ago (then fatigue from training is unlikely to be the whole story).
     */
    blocked_by: z.enum(["lighter_week_open", "lighter_week_recent"]).nullable(),
  }),
  /** Exercises that could take one more set; empty when none qualifies. */
  more_sets: z.array(
    z.strictObject({
      plan_item_id: z.string().min(1),
      exercise_id: z.string().min(1),
      exercise_name: z.string().min(1),
      muscle_group: z.string().min(1),
      target_sets: z.number().int().positive(),
      suggested_sets: z.number().int().positive(),
      /** Direct weekly sets of the muscle group in the plan, as it is. */
      weekly_sets: z.number().int().nonnegative(),
    }),
  ),
});
export type StrengthAdvice = z.infer<typeof StrengthAdviceSchema>;

/** Arnold takes weight off, or the last session was at the limit and stuck. */
const strained = (p: Verdict) =>
  p.decision === "reduce" || (p.effort === "limit" && p.stalled_sessions >= 1);

/** Stuck at the same weight although the user was not at the limit. */
const stuckWithReserve = (p: Verdict) =>
  p.decision === "reduce" && p.reason === "stalled" && p.effort !== "limit";

export function strengthAdvice(input: StrengthAdviceInput): StrengthAdvice {
  const recent = (e: AdviceExercise) =>
    e.last_date !== null &&
    e.last_date <= input.as_of &&
    daysBetween(e.last_date, input.as_of) <= ADVICE_RECENT_DAYS;

  // One verdict per exercise, also when it is planned in two sessions.
  const judged = new Map<string, Verdict>();
  for (const e of input.exercises)
    if (e.progression && recent(e) && !judged.has(e.exercise_id))
      judged.set(e.exercise_id, e.progression);
  const strainedCount = [...judged.values()].filter(strained).length;
  const fatigued =
    judged.size >= LIGHTER_MIN_JUDGED &&
    strainedCount >= LIGHTER_MIN_STRAINED &&
    strainedCount >= judged.size * LIGHTER_STRAINED_SHARE;

  const open = input.lighter_weeks.some(
    (w) => w.status !== "cancelled" && w.end_date_local >= input.as_of,
  );
  const justHad = input.lighter_weeks.some(
    (w) =>
      w.status === "confirmed" &&
      w.end_date_local < input.as_of &&
      addDays(w.end_date_local, LIGHTER_PAUSE_DAYS) >= input.as_of,
  );
  const blocked_by = !fatigued
    ? null
    : open
      ? ("lighter_week_open" as const)
      : justHad
        ? ("lighter_week_recent" as const)
        : null;

  // Direct weekly sets per group; a group with an unknown set count is unknown.
  const weekly = new Map<string, number | null>();
  for (const e of input.exercises) {
    if (e.muscle_group === null) continue;
    const sum = weekly.get(e.muscle_group);
    weekly.set(
      e.muscle_group,
      sum === null || e.target_sets === null
        ? null
        : (sum ?? 0) + e.target_sets,
    );
  }

  const more_sets: StrengthAdvice["more_sets"] = [];
  const offered = new Set<string>();
  if (!fatigued && !open)
    for (const e of input.exercises) {
      if (more_sets.length >= MORE_SETS_MAX_OFFERS) break;
      if (!e.progression || !recent(e) || !stuckWithReserve(e.progression))
        continue;
      if (e.muscle_group === null || e.target_sets === null) continue;
      if (offered.has(e.muscle_group)) continue;
      const sets = weekly.get(e.muscle_group);
      if (sets === null || sets === undefined) continue;
      if (sets >= MORE_SETS_BELOW_WEEKLY) continue;
      if (e.target_sets >= MORE_SETS_MAX_PER_EXERCISE) continue;
      offered.add(e.muscle_group);
      more_sets.push({
        plan_item_id: e.plan_item_id,
        exercise_id: e.exercise_id,
        exercise_name: e.exercise_name,
        muscle_group: e.muscle_group,
        target_sets: e.target_sets,
        suggested_sets: e.target_sets + 1,
        weekly_sets: sets,
      });
    }

  return StrengthAdviceSchema.parse({
    version: STRENGTH_ADVICE_VERSION,
    as_of: input.as_of,
    lighter_week: {
      suggested: fatigued && blocked_by === null,
      judged: judged.size,
      strained: strainedCount,
      blocked_by,
    },
    more_sets,
  });
}
