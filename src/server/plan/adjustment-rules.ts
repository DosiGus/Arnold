/**
 * Adjustment for a while (UX-008): the pure rules. No clock, no I/O, no IDs.
 *
 * An adjustment replaces the active plan for training on a range of local
 * calendar days, in the zone stored with it. It never changes the active
 * plan. This module answers four questions:
 *
 *   - which days a request means ("today", "this week", "this month", a
 *     range), counted in the user's zone and capped at 56 days;
 *   - which confirmed adjustment applies at an instant (`runningAdjustment`);
 *   - what the training readers see while it applies (`trainingView`, the
 *     ONE place the adjustment is laid over the active plan);
 *   - what the sessions of the adjustment look like (`adjustedSessions`):
 *     shortened to a time budget, fewer days, short full-body sessions to hold
 *     the level, exercises swapped for the equipment at hand, or a lighter
 *     week with about half the sets.
 *
 * Everything else (plan list, drafts, comparison, activation, editor) keeps
 * reading the real plans and never sees a temporary version as a draft.
 */
import {
  PLAN_ADJUSTMENT_MAX_DAYS,
  type ArnoldDataset,
  type ArnoldExercise,
  type ArnoldPlanAdjustment,
  type ArnoldPlanItem,
  type ArnoldPlanVersion,
} from "../../shared/arnold-schema-v1.js";
import { exerciseBudget } from "../../shared/onboarding-profile.js";
import { TRAINING_GOALS } from "../../shared/onboarding-contract.js";
import { addDays, daysBetween, weekStart } from "../../analytics/period.js";
import {
  SHORTEN_MIN_STRENGTH_MIN,
  UNLOADED_REPS,
  WARMUP_BASE_MIN,
  WARMUP_SHORT_MIN,
} from "../../analytics/planner/constants.js";
import { traitsOf } from "../../analytics/planner/exercise-traits.js";
import { fractionalSets } from "../../analytics/planner/set-count.js";
import { estimateSessionTime } from "../../analytics/planner/session-time.js";
import { shorten } from "../../analytics/planner/shorten.js";
import {
  storedPlacesOf,
  planTemplate,
} from "../../analytics/planner/template.js";
import { takesUnloadedReps } from "../../analytics/planner/template-slots.js";
import type { PlannedScaffold } from "./scaffold.js";
import type {
  PlannerExercise,
  PrimaryGoal,
  SessionTimeInput,
  ShortenResult,
  VolumeGroup,
} from "../../analytics/planner/types.js";
import { localDayOf } from "../reference-day.js";

export type AdjustmentKind = ArnoldPlanAdjustment["kind"];

export interface AdjustmentPeriod {
  start: string;
  end: string;
  /** True when the natural end lay beyond the 56-day limit. */
  capped: boolean;
}

/** Last day of the month that contains `date` (YYYY-MM-DD). */
function monthEnd(date: string): string {
  const [y, m] = date.split("-").map(Number) as [number, number];
  const next = new Date(Date.UTC(y, m, 1)); // month m (1-based) + 1, day 1
  return addDays(next.toISOString().slice(0, 10), -1);
}

/**
 * The days a request means, from the local day `today` on. `today` and
 * `week` and `month` start today; a range is taken as given and checked by
 * the caller. Every end is capped at 56 days including the first.
 */
export function adjustmentPeriod(
  kind: Exclude<AdjustmentKind, "range">,
  today: string,
): AdjustmentPeriod {
  const natural =
    kind === "today"
      ? today
      : kind === "week"
        ? addDays(weekStart(today), 6)
        : monthEnd(today);
  const limit = addDays(today, PLAN_ADJUSTMENT_MAX_DAYS - 1);
  return natural > limit
    ? { start: today, end: limit, capped: true }
    : { start: today, end: natural, capped: false };
}

/** The local calendar day of `now` in the adjustment's own zone. */
export function adjustmentDay(adjustment: ArnoldPlanAdjustment, now: Date) {
  return localDayOf(now, adjustment.timezone);
}

/** True when `now` falls on one of the adjustment's days, in its zone. */
export function appliesAt(adjustment: ArnoldPlanAdjustment, now: Date) {
  const day = adjustmentDay(adjustment, now);
  return (
    adjustment.status === "confirmed" &&
    adjustment.start_date_local <= day &&
    day <= adjustment.end_date_local
  );
}

/** The confirmed adjustment that applies at `now`, if any (at most one). */
export function runningAdjustment(
  dataset: Pick<ArnoldDataset, "planAdjustments">,
  now: Date,
): ArnoldPlanAdjustment | null {
  return (dataset.planAdjustments ?? []).find((a) => appliesAt(a, now)) ?? null;
}

/** Confirmed adjustments that have not ended yet at `now`, by start. */
export function currentAdjustments(
  dataset: Pick<ArnoldDataset, "planAdjustments">,
  now: Date,
): ArnoldPlanAdjustment[] {
  return (dataset.planAdjustments ?? [])
    .filter(
      (a) =>
        a.status === "confirmed" && adjustmentDay(a, now) <= a.end_date_local,
    )
    .sort((a, b) => (a.start_date_local < b.start_date_local ? -1 : 1));
}

/** A confirmed adjustment sharing at least one day with [start, end]. */
export function overlapping(
  dataset: Pick<ArnoldDataset, "planAdjustments">,
  start: string,
  end: string,
  exceptId?: string,
): ArnoldPlanAdjustment | null {
  return (
    (dataset.planAdjustments ?? []).find(
      (a) =>
        a.status === "confirmed" &&
        a.plan_adjustment_id !== exceptId &&
        a.start_date_local <= end &&
        start <= a.end_date_local,
    ) ?? null
  );
}

/**
 * THE one place an adjustment is laid over the active plan.
 *
 * While a confirmed adjustment applies at `now`, the training readers (next
 * session, today's proposals, the watch, the overview) see its temporary
 * version as the active plan and the real active plan as retired. Pure: the
 * stored data is untouched, so the day after the last day this returns the
 * dataset unchanged and the normal plan applies again without any write.
 * Never pass the result to a write or to the plan service.
 */
export function trainingView<T extends ArnoldDataset>(
  dataset: T,
  now: Date,
): T {
  const running = runningAdjustment(dataset, now);
  if (!running) return dataset;
  const since = running.confirmed_at_utc!;
  const plans = dataset.plans.map((plan): ArnoldPlanVersion => {
    if (plan.plan_version_id === running.plan_version_id)
      return { ...plan, status: "active", activated_at_utc: since };
    if (plan.status === "active")
      return {
        ...plan,
        status: "archived",
        retired_at_utc:
          plan.activated_at_utc && plan.activated_at_utc > since
            ? plan.activated_at_utc
            : since,
      };
    return plan;
  });
  return Object.freeze({ ...dataset, plans: Object.freeze(plans) });
}

/* ---------------------------------------------------------------- content */

/** Movement families that count as basic (multi-joint) exercises. */
const BASIC_FAMILIES = new Set([
  "squat",
  "hinge",
  "press",
  "pull",
  "row",
  "lunge",
]);

export function isBasicExercise(exercise: ArnoldExercise | undefined) {
  return !!exercise && BASIC_FAMILIES.has(exercise.family_key);
}

/** One position of an adjusted session, built from a position of the base plan. */
export interface AdjustedItem {
  source: ArnoldPlanItem;
  exercise_id: string;
  target_sets: number | null;
  rest_seconds: number | null;
  /** True when the exercise was swapped: the planned load no longer applies. */
  replaced: boolean;
  /** Set by the planner's `shorten`; absent: the source's value. */
  superset_group?: number | null;
}

export interface AdjustedSession {
  session_id: string;
  session_name: string;
  items: AdjustedItem[];
}

/**
 * Basic exercises first, then the rest, each in plan order. The order of
 * the plan already puts the main lifts first; the family makes it explicit.
 */
function byImportance(
  items: readonly AdjustedItem[],
  exercises: ReadonlyMap<string, ArnoldExercise>,
): AdjustedItem[] {
  return [...items].sort(
    (a, b) =>
      Number(isBasicExercise(exercises.get(b.exercise_id))) -
        Number(isBasicExercise(exercises.get(a.exercise_id))) ||
      a.source.exercise_order - b.source.exercise_order,
  );
}

export interface AdjustmentRequest {
  kind: AdjustmentKind;
  /** Minutes per session; shortens every session. */
  minutes_per_session: number | null;
  /** Training days per week; fewer sessions. */
  sessions_per_week: number | null;
  /** Equipment at hand: swap an exercise of the plan for another. */
  replacements: readonly { from_exercise_id: string; to_exercise_id: string }[];
  /** Leave these exercises out (e.g. no machine on holiday). */
  remove_exercise_ids: readonly string[];
  /** A lighter week: about half the sets of every exercise. */
  lighter?: boolean;
  /**
   * The user is known to be no beginner: a large movement swapped for one
   * without weight takes more repetitions (`takesUnloadedReps`). Absent: the
   * range of the plan stays.
   */
  unloaded_reps?: boolean;
  /**
   * The days of a week or range: only the sessions that fall on them are
   * adjusted. Absent: every session.
   */
  period?: AdjustmentPeriodDays;
}

export interface AdjustmentPeriodDays {
  start: string;
  end: string;
  /** Already trained in a week (`trainedInWeek`): not due again in it. */
  done?: TrainedInWeek;
}

/** A lighter week keeps this share of an exercise's sets, rounded up. */
export const LIGHTER_SET_SHARE = 0.5;
/** A lighter week leaves this many more repetitions in reserve. */
export const LIGHTER_EXTRA_RIR = 2;

/** The sets of one exercise in a lighter week; unknown stays unknown. */
export function lighterSets(sets: number | null): number | null {
  return sets === null
    ? null
    : Math.max(1, Math.ceil(sets * LIGHTER_SET_SHARE));
}

/**
 * A lighter week (Stufe 2): every exercise stays, with about half its sets.
 * The weights stay too; the proposal for such a session takes last time's
 * weight at the bottom of the repetition range (workout/proposal.ts).
 */
export function lightenSession(items: readonly AdjustedItem[]): AdjustedItem[] {
  return items.map((item) => ({
    ...item,
    target_sets: lighterSets(item.target_sets),
  }));
}

/** The sessions of a plan version as positions, in session order. */
export function sessionsOfVersion(
  planItems: readonly ArnoldPlanItem[],
  planVersionId: string,
): AdjustedSession[] {
  const groups = new Map<string, ArnoldPlanItem[]>();
  for (const item of planItems) {
    if (item.plan_version_id !== planVersionId || item.status !== "active")
      continue;
    const bucket = groups.get(item.session_id);
    if (bucket) bucket.push(item);
    else groups.set(item.session_id, [item]);
  }
  return [...groups.values()]
    .sort(
      (a, b) =>
        a[0]!.session_order - b[0]!.session_order ||
        (a[0]!.session_id < b[0]!.session_id ? -1 : 1),
    )
    .map((items) => ({
      session_id: items[0]!.session_id,
      session_name: items[0]!.session_name,
      items: items
        .sort((a, b) => a.exercise_order - b.exercise_order)
        .map((source) => ({
          source,
          exercise_id: source.exercise_id,
          target_sets: source.target_sets,
          rest_seconds: source.rest_seconds,
          replaced: false,
        })),
    }));
}

/** Swaps and removals for the equipment at hand, applied to every session. */
function withEquipment(
  sessions: AdjustedSession[],
  request: AdjustmentRequest,
  catalog: ReadonlyMap<string, PlannerExercise>,
): AdjustedSession[] {
  const repsFor = (source: ArnoldPlanItem, id: string): ArnoldPlanItem => {
    const exercise = catalog.get(id);
    if (
      !request.unloaded_reps ||
      !exercise ||
      source.rep_min === null ||
      source.target_seconds !== undefined
    )
      return source;
    const traits = traitsOf(exercise);
    if (
      traits.measure === "seconds" ||
      !takesUnloadedReps(exercise, traits.pattern, source.rep_max)
    )
      return source;
    const [rep_min, rep_max] = UNLOADED_REPS;
    return { ...source, rep_min, rep_max };
  };
  const swap = new Map(
    request.replacements.map((r) => [r.from_exercise_id, r.to_exercise_id]),
  );
  const removed = new Set(request.remove_exercise_ids);
  return sessions
    .map((session) => ({
      ...session,
      items: session.items
        .filter((item) => !removed.has(item.exercise_id))
        .map((item) => {
          const to = swap.get(item.exercise_id);
          return to
            ? {
                ...item,
                source: repsFor(item.source, to),
                exercise_id: to,
                replaced: true,
              }
            : item;
        }),
    }))
    .filter((session) => session.items.length > 0);
}

/** `sessions` rotated so that `firstId` comes first (the next one due). */
function fromNext(sessions: AdjustedSession[], firstId: string | null) {
  const at = sessions.findIndex((s) => s.session_id === firstId);
  return at <= 0 ? sessions : [...sessions.slice(at), ...sessions.slice(0, at)];
}

/** The usual ISO weekday of a session (1 = Monday), or null. */
const weekdayOfSession = (session: AdjustedSession): number | null =>
  session.items.find((i) => i.source.preferred_weekday != null)?.source
    .preferred_weekday ?? null;

/** True when every session has its usual weekday (plans from the planner). */
export const hasWeekdays = (sessions: readonly AdjustedSession[]) =>
  sessions.every((s) => weekdayOfSession(s) !== null);

export interface TrainedInWeek {
  /** Monday of that week. */
  week: string;
  session_ids: ReadonlySet<string>;
}

/**
 * The sessions of `sessions` that the week of `day` needs no more: trained up
 * to that day, as often as the plan has them in a week. Only workouts stored by
 * `asOf` count, so a card reads the same after later training.
 */
export function trainedInWeek(
  workouts: ArnoldDataset["workouts"],
  sessions: readonly AdjustedSession[],
  daysPerWeek: number | null,
  day: string,
  asOf: string,
): TrainedInWeek {
  const week = weekStart(day);
  // With usual weekdays each session comes once; else the rotation may repeat.
  const perWeek = hasWeekdays(sessions)
    ? 1
    : Math.max(1, Math.ceil((daysPerWeek ?? 0) / sessions.length));
  const times = new Map<string, number>();
  for (const w of workouts)
    if (
      (w.activity_type ?? "strength") === "strength" &&
      w.status === "completed" &&
      w.session_id !== null &&
      w.workout_date_local <= day &&
      weekStart(w.workout_date_local) === week &&
      w.created_at_utc <= asOf
    )
      times.set(w.session_id, (times.get(w.session_id) ?? 0) + 1);
  return {
    week,
    session_ids: new Set(
      sessions
        .map((s) => s.session_id)
        .filter((id) => (times.get(id) ?? 0) >= perWeek),
    ),
  };
}

/**
 * The sessions that fall on the days of a period, at most one week of them.
 * With usual weekdays: those on one of the days, in the order of the days.
 * Without (own and old plans): as many as the days hold at the plan's pace,
 * from the front of `sessions` (the caller puts the next one due first).
 * A session already trained takes no place in the week it was trained.
 */
export function sessionsInPeriod(
  sessions: AdjustedSession[],
  period: AdjustmentPeriodDays,
): AdjustedSession[] {
  const days = daysBetween(period.start, period.end) + 1;
  const trained = (id: string, date: string) =>
    period.done?.week === weekStart(date) && period.done.session_ids.has(id);
  if (!hasWeekdays(sessions))
    return sessions
      .filter((s) => !trained(s.session_id, period.end))
      .slice(
        0,
        Math.max(1, Math.ceil((sessions.length * Math.min(days, 7)) / 7)),
      );
  const picked: AdjustedSession[] = [];
  for (let i = 0; i < days; i++) {
    const date = addDays(period.start, i);
    const weekday = daysBetween(weekStart(date), date) + 1;
    for (const s of sessions)
      if (
        weekdayOfSession(s) === weekday &&
        !picked.includes(s) &&
        !trained(s.session_id, date)
      )
        picked.push(s);
  }
  return picked;
}

/**
 * Short full-body sessions that hold the level ("diesen Monat keine Zeit"):
 * `count` sessions, each with up to the time budget's exercises, picking
 * basic exercises first and a new muscle group first, so each session covers
 * the body and the sessions differ where the plan allows.
 */
function maintenanceSessions(
  sessions: AdjustedSession[],
  exercises: ReadonlyMap<string, ArnoldExercise>,
  count: number,
  minutes: number,
  finish: (items: AdjustedItem[]) => AdjustedItem[],
): AdjustedSession[] {
  const seen = new Set<string>();
  const pool = byImportance(
    sessions.flatMap((s) => s.items),
    exercises,
  ).filter((item) => {
    if (seen.has(item.exercise_id)) return false;
    seen.add(item.exercise_id);
    return true;
  });
  const budget = exerciseBudget(minutes).max;
  const used = new Set<string>();
  const result: AdjustedSession[] = [];
  for (let k = 0; k < count; k++) {
    const picked: AdjustedItem[] = [];
    const groups = new Set<string>();
    const muscle = (i: AdjustedItem) =>
      exercises.get(i.exercise_id)?.primary_muscle ?? i.exercise_id;
    // New exercise of a new group, then any of a new group, then anything.
    for (const pass of [0, 1, 2] as const)
      for (const item of pool) {
        if (picked.length >= budget) break;
        if (picked.includes(item)) continue;
        if (pass < 2 && groups.has(muscle(item))) continue;
        if (pass === 0 && used.has(item.exercise_id)) continue;
        picked.push(item);
        groups.add(muscle(item));
      }
    picked.forEach((item) => used.add(item.exercise_id));
    if (!picked.length) break;
    result.push({
      session_id: `full-body-${k + 1}`,
      session_name: `Ganzkörper kurz ${String.fromCharCode(65 + k)}`,
      items: finish(
        picked.map((item, i) => ({
          ...item,
          source: { ...item.source, exercise_order: i + 1 },
        })),
      ),
    });
  }
  return result;
}

/**
 * The month's short full-body sessions from `planTemplate` (W6-02b, OR-88):
 * the stored profile with the time budget and the number of days gives the
 * template; each slot takes an exercise of the active plan (the slot's
 * representative first, else one with the slot's pattern), so nothing outside
 * the plan is introduced. null when it cannot be built: the caller falls back
 * to the pool of the plan.
 */
function templateMaintenance(
  sessions: AdjustedSession[],
  exercises: ReadonlyMap<string, ArnoldExercise>,
  count: number,
  minutes: number,
  context: PlannerShortenContext,
  finish: (items: AdjustedItem[]) => AdjustedItem[],
): AdjustedSession[] | null {
  const scaffold = context.scaffold ?? null;
  if (!scaffold) return null;
  let template;
  try {
    template = planTemplate(
      {
        ...scaffold.profile,
        session_minutes: minutes,
        days_per_week: count,
        training_days: null,
        strength_days_wish: count,
      },
      "rebuild",
      [...context.catalog.values()],
      // A plan from before the places for running stays without them.
      storedPlacesOf(scaffold.template),
    );
  } catch {
    return null;
  }
  if (template.status !== "ok") return null;
  const seen = new Set<string>();
  const pool = byImportance(
    sessions.flatMap((s) => s.items),
    exercises,
  ).filter((item) => {
    if (seen.has(item.exercise_id)) return false;
    seen.add(item.exercise_id);
    return true;
  });
  const patternOf = (item: AdjustedItem) => {
    const e = context.catalog.get(item.exercise_id);
    return e ? traitsOf(e).pattern : null;
  };
  const budget = exerciseBudget(minutes).max;
  const used = new Set<string>();
  const result: AdjustedSession[] = [];
  const templateSessions = template.sessions
    .filter((s) => !s.supplementary && s.slots.length > 0)
    .slice(0, count);
  for (const [k, t] of templateSessions.entries()) {
    const picked: AdjustedItem[] = [];
    for (const slot of t.slots) {
      if (picked.length >= budget) break;
      const free = pool.filter((i) => !picked.includes(i));
      const fits = (i: AdjustedItem) => {
        const pattern = patternOf(i);
        return pattern !== null && slot.filter.patterns.includes(pattern);
      };
      const item =
        free.find(
          (i) =>
            i.exercise_id === slot.representative_id &&
            !used.has(i.exercise_id),
        ) ??
        free.find((i) => fits(i) && !used.has(i.exercise_id)) ??
        free.find((i) => i.exercise_id === slot.representative_id) ??
        free.find(fits);
      if (item) picked.push(item);
    }
    if (!picked.length) return null;
    picked.forEach((item) => used.add(item.exercise_id));
    result.push({
      session_id: `full-body-${k + 1}`,
      session_name: `Ganzkörper kurz ${String.fromCharCode(65 + k)}`,
      items: finish(
        picked.map((item, i) => ({
          ...item,
          source: { ...item.source, exercise_order: i + 1 },
        })),
      ),
    });
  }
  return result.length ? result : null;
}

export type AdjustmentContentError =
  | "NO_SESSION_TODAY"
  | "NO_SESSION_IN_PERIOD"
  | "NOTHING_TO_ADJUST"
  | "NO_SESSION_LEFT";

/* ------------------------------------------------------------- shorten */

/** What it needs besides the sessions: the plan's goal and the catalog. */
export interface PlannerShortenContext {
  /** `goal_key` of the base plan; an unknown key counts as general fitness. */
  goal: string | null;
  /** `catalogForPlanner`, by exercise id. */
  catalog: ReadonlyMap<string, PlannerExercise>;
  /**
   * W6-02b (OR-88): the planned scaffold stored with the base version. Goal,
   * priority, focus groups and leg split come from it, and the month's
   * sessions are built from its profile. Absent (analysis scaffold, own
   * plan, old version): the careful defaults of W6-02.
   */
  scaffold?: PlannedScaffold | null;
}

/** One session as `shorten` (W6-01) cut it, for the view's `shortened`. */
export interface ShortenedSession {
  session_id: string;
  result: ShortenResult;
}

/**
 * Errors on top of the content errors. `TOO_SHORT_FOR_STRENGTH`:
 * under 15 minutes no strength session (G-18). `NOT_SHORTENABLE`: the session
 * is unchanged and does not fit (unknown sets or traits), which must not pass
 * silently (OR-80).
 */
export type AdjustmentV2Error =
  "TOO_SHORT_FOR_STRENGTH" | "NOT_SHORTENABLE" | "SESSION_NOT_FOUND";

export interface AdjustedSessionsV2 {
  /** Month only: the sessions came from `planTemplate` or from the plan's pool. */
  maintenance_source?: "template" | "pool";
  sessions: AdjustedSession[];
  /** Empty without a time budget (e.g. only swaps or a lighter week). */
  shortened: ShortenedSession[];
}

const goalOf = (key: string | null): PrimaryGoal =>
  (TRAINING_GOALS as readonly string[]).includes(key ?? "")
    ? (key as PrimaryGoal)
    : "general_fitness";

const supersetOf = (item: AdjustedItem): number | null =>
  item.superset_group !== undefined
    ? item.superset_group
    : (item.source.superset_group ?? null);

/**
 * The input of the one time model for a session of adjusted positions (the
 * same assembly as the watch's and the plan check's). A position with a hold
 * time is a hold, also for an own exercise. The finisher and the session
 * settings are not carried into a temporary version (register), so they are
 * not part of the time either.
 */
export function sessionTimeInput(
  items: readonly AdjustedItem[],
  catalog: ReadonlyMap<string, PlannerExercise>,
  budgetMin: number | null,
): SessionTimeInput {
  return {
    items: items.map((item) => {
      const exercise = catalog.get(item.exercise_id);
      const traits = exercise ? traitsOf(exercise) : null;
      const src = item.source;
      return {
        plan_item_id: src.plan_item_id,
        traits:
          traits && src.target_seconds !== undefined
            ? { ...traits, measure: "seconds" as const }
            : traits,
        role: src.exercise_role ?? null,
        sets: item.target_sets,
        reps_min: src.rep_min,
        reps_max: src.rep_max,
        target_seconds: src.target_seconds ?? null,
        rest_seconds: item.rest_seconds,
        superset_group: supersetOf(item),
        exercise_order: src.exercise_order,
      };
    }),
    warmup_sets_main: null,
    general_warmup_min: WARMUP_BASE_MIN,
    cardio_finisher_min: null,
    mobility_after_min: null,
    combine_run_min: null,
    budget_min: budgetMin,
  };
}

/**
 * Minutes of a session from the time model; null while unknown.
 * With a budget (the adjustment's minutes), the short warm-up of F64 step 2
 * applies when the full one would not fit: `shorten` shortens it only as a
 * recommendation, it is not stored, so the view reads it the same way.
 */
export function sessionMinutesV2(
  items: readonly AdjustedItem[],
  catalog: ReadonlyMap<string, PlannerExercise>,
  budgetMin: number | null = null,
): number | null {
  return minutesWithin(sessionTimeInput(items, catalog, null), budgetMin);
}

/** The minutes a session of this adjustment was cut to fit; null: no budget. */
export const adjustmentBudget = (
  adjustment: Pick<ArnoldPlanAdjustment, "kind" | "minutes_per_session">,
) =>
  adjustment.minutes_per_session ?? (adjustment.kind === "month" ? 30 : null);

/** The one reading of a session against a budget, for card and watch. */
export function minutesWithin(
  input: SessionTimeInput,
  budgetMin: number | null,
): number | null {
  const full = estimateSessionTime(input).minutes;
  if (budgetMin === null || full === null || full <= budgetMin) return full;
  return estimateSessionTime({ ...input, general_warmup_min: WARMUP_SHORT_MIN })
    .minutes;
}

/** Weekly sets per group of the other sessions; null = unknown (never 0). */
function weekSetsOf(
  sessions: readonly (readonly AdjustedItem[])[],
  catalog: ReadonlyMap<string, PlannerExercise>,
): Partial<Record<VolumeGroup, number | null>> {
  return fractionalSets(
    sessions.flat().map((item) => ({
      exercise_id: item.exercise_id,
      sets: item.target_sets,
      target_rir: item.source.target_rir ?? null,
      reps_max: item.source.rep_max,
      target_seconds: item.source.target_seconds ?? null,
      warmup_drill: false,
    })),
    (id) => {
      const e = catalog.get(id);
      return {
        primary: e ? [...e.primary_muscles] : [],
        secondary: e ? [...e.secondary_muscles] : [],
      };
    },
    false,
  );
}

/** The session's items as `shorten` left them; the rest is dropped. */
function applyShortened(
  items: readonly AdjustedItem[],
  result: ShortenResult,
): AdjustedItem[] {
  const by = new Map(result.items.map((r) => [r.plan_item_id, r]));
  return items
    .filter((item) => by.has(item.source.plan_item_id))
    .map((item) => {
      const r = by.get(item.source.plan_item_id)!;
      return {
        ...item,
        target_sets: r.sets,
        rest_seconds: r.rest_seconds,
        superset_group: r.superset_group,
      };
    })
    .sort((a, b) => a.source.exercise_order - b.source.exercise_order);
}

/**
 * The sessions of an adjustment, from the base plan's sessions.
 *
 * today: the next session due, shortened to the minutes.
 * week:  the sessions of the remaining days (`sessionsInPeriod`), at most
 *        `sessions_per_week` of them, each shortened.
 * month: `sessions_per_week` (default 2) short full-body sessions of
 *        `minutes_per_session` (default 30) that hold the level.
 * range: the sessions on those days, with fewer days and/or shorter sessions,
 *        as asked. A single day may name its session (`sessionId`).
 * Equipment swaps and removals apply first in every case; a lighter week
 * halves the sets before anything is shortened.
 *
 * Every session is cut by `shorten` (W6-01), the only shortening
 * calculation. `week_sets_other` comes from the other sessions of
 * the period (today: the rest of the active plan; unknown sets stay null).
 * `sessionId` (kind today only) names the session to cut instead of the one
 * due. Missed sessions (F86): sessions left out by fewer days are never
 * merged into the others (R-F86-03) and never carried into the next week
 * (R-F86-04); the adjustment ends on its last day and the plan starts anew.
 */
export function adjustedSessionsV2(
  base: AdjustedSession[],
  exercises: ReadonlyMap<string, ArnoldExercise>,
  request: AdjustmentRequest,
  nextSessionId: string | null,
  context: PlannerShortenContext,
  sessionId: string | null = null,
): AdjustedSessionsV2 | AdjustmentContentError | AdjustmentV2Error {
  const sessions = withEquipment(
    fromNext(base, nextSessionId),
    request,
    context.catalog,
  ).map((s) =>
    request.lighter ? { ...s, items: lightenSession(s.items) } : s,
  );
  if (!sessions.length) return "NO_SESSION_LEFT";
  const minutes =
    request.minutes_per_session ?? (request.kind === "month" ? 30 : null);
  let list: AdjustedSession[];
  let maintenanceSource: "template" | "pool" | undefined;
  if (sessionId !== null) {
    const chosen = sessions.find((s) => s.session_id === sessionId);
    if (!chosen)
      return base.some((s) => s.session_id === sessionId)
        ? "NO_SESSION_LEFT"
        : "SESSION_NOT_FOUND";
    list = [chosen];
  } else if (request.kind === "today") {
    if (!nextSessionId || sessions[0]!.session_id !== nextSessionId)
      return "NO_SESSION_TODAY";
    list = [sessions[0]!];
  } else if (request.kind === "month") {
    // Full-body sessions; each one is cut below. Only one position may stay
    // the main lift of a session.
    const count = Math.min(request.sessions_per_week ?? 2, sessions.length);
    const finish = (items: AdjustedItem[]) => {
      let main = false;
      return items.map((item) => {
        if (item.source.exercise_role !== "main") return item;
        if (!main) {
          main = true;
          return item;
        }
        return {
          ...item,
          source: { ...item.source, exercise_role: "secondary" as const },
        };
      });
    };
    // W6-02b: from the template of the stored profile; when that gives no
    // usable session (no scaffold, no template, nothing matches), the pool of
    // the active plan as before.
    const fromTemplate = templateMaintenance(
      sessions,
      exercises,
      count,
      minutes!,
      context,
      finish,
    );
    maintenanceSource = fromTemplate ? "template" : "pool";
    list =
      fromTemplate ??
      maintenanceSessions(sessions, exercises, count, minutes!, finish);
  } else {
    const changed =
      request.minutes_per_session !== null ||
      request.sessions_per_week !== null ||
      request.replacements.length > 0 ||
      request.remove_exercise_ids.length > 0 ||
      request.lighter === true;
    if (!changed) return "NOTHING_TO_ADJUST";
    const inPeriod = request.period
      ? sessionsInPeriod(sessions, request.period)
      : sessions;
    if (!inPeriod.length) return "NO_SESSION_IN_PERIOD";
    list =
      request.sessions_per_week === null
        ? inPeriod
        : inPeriod.slice(0, request.sessions_per_week);
  }
  if (minutes === null) return { sessions: list, shortened: [] };
  const scaffold = context.scaffold ?? null;

  const muscles: Record<string, { primary: string[]; secondary: string[] }> =
    {};
  for (const e of context.catalog.values())
    muscles[e.exercise_id] = {
      primary: [...e.primary_muscles],
      secondary: [...e.secondary_muscles],
    };
  // Today and a named session: the rest of the active plan stays as it is.
  // Otherwise the other sessions of the period, as already cut or still to be
  // cut, and those outside the period as they are.
  const rest =
    request.kind === "today" || sessionId !== null
      ? sessions.filter((s) => s.session_id !== list[0]!.session_id)
      : null;
  const outside =
    request.kind !== "month" && request.period
      ? sessions.filter(
          (s) =>
            !sessionsInPeriod(sessions, request.period!).some(
              (p) => p.session_id === s.session_id,
            ),
        )
      : [];
  const current = list.map((s) => s.items);
  const shortened: ShortenedSession[] = [];
  const cutSessions: AdjustedSession[] = [];
  for (const [i, session] of list.entries()) {
    const others = rest
      ? rest.map((s) => s.items)
      : [...current.filter((_, j) => j !== i), ...outside.map((s) => s.items)];
    const cut = shorten({
      scope: request.kind,
      available_min: minutes,
      // A time the user named is kept over several days, too.
      time_is_firm: request.minutes_per_session !== null,
      session: sessionTimeInput(session.items, context.catalog, minutes),
      goal: scaffold ? scaffold.profile.primary_goal : goalOf(context.goal),
      priority: scaffold ? scaffold.template.priority : "strength",
      focus_muscle_groups: scaffold
        ? [...scaffold.profile.focus_muscle_groups]
        : [],
      preferred_exercise_ids: [],
      // Never introduces a superset the plan did not have.
      supersets_allowed: session.items.some(
        (item) => supersetOf(item) !== null,
      ),
      week_sets_other: weekSetsOf(others, context.catalog),
      leg_split: scaffold ? scaffold.template.leg_split : false,
      muscles,
    });
    shortened.push({ session_id: session.session_id, result: cut });
    if (
      cut.status === "no_strength_session" ||
      minutes < SHORTEN_MIN_STRENGTH_MIN
    )
      return "TOO_SHORT_FOR_STRENGTH";
    if (cut.status === "unchanged" && !cut.fits) return "NOT_SHORTENABLE";
    const items = applyShortened(session.items, cut);
    current[i] = items;
    cutSessions.push({ ...session, items });
  }
  return {
    ...(maintenanceSource ? { maintenance_source: maintenanceSource } : {}),
    sessions: cutSessions,
    shortened,
  };
}
