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
import { addDays, weekStart } from "../../analytics/period.js";
import { estimateSessionMinutes } from "../../analytics/session-duration.js";
import {
  SHORTEN_MIN_STRENGTH_MIN,
  WARMUP_BASE_MIN,
  WARMUP_SHORT_MIN,
} from "../../analytics/planner/constants.js";
import { traitsOf } from "../../analytics/planner/exercise-traits.js";
import { fractionalSets } from "../../analytics/planner/set-count.js";
import { estimateSessionTime } from "../../analytics/planner/session-time.js";
import { shorten } from "../../analytics/planner/shorten.js";
import { planTemplate } from "../../analytics/planner/template.js";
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
  /** Set by the planner's `shorten` (route v2); absent: the source's value. */
  superset_group?: number | null;
}

export interface AdjustedSession {
  session_id: string;
  session_name: string;
  items: AdjustedItem[];
}

const minutesOf = (items: readonly AdjustedItem[]) =>
  estimateSessionMinutes(
    items.map((i) => ({ sets: i.target_sets, rest_seconds: i.rest_seconds })),
  );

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

/**
 * A session cut to `minutes`: at most `exerciseBudget(minutes).max`
 * exercises (the same rule as the plan check of UX-012), basic exercises
 * kept first, fewer sets and shorter rests, then exercises and sets dropped
 * until the estimate (analytics/session-duration) fits.
 *
 * What is left of the time is then given back, most important first: the
 * planned rest of the basic exercises (a heavy lift needs it), then the
 * planned sets, one at a time. So "30 minutes" means about 30 minutes, not
 * 18, and never more than asked. An unknown set count stays unknown. The
 * result keeps plan order.
 */
export function shortenSession(
  items: readonly AdjustedItem[],
  exercises: ReadonlyMap<string, ArnoldExercise>,
  minutes: number,
): AdjustedItem[] {
  const short = minutes < 30;
  const maxSets = short ? 2 : 3;
  const maxRest = short ? 60 : 90;
  const kept = byImportance(items, exercises).slice(
    0,
    exerciseBudget(minutes).max,
  );
  const ranked = kept.map((item) => ({
    ...item,
    target_sets:
      item.target_sets === null ? null : Math.min(item.target_sets, maxSets),
    rest_seconds: Math.min(item.rest_seconds ?? maxRest, maxRest),
  }));
  const planned = new Map(ranked.map((item, i) => [item, kept[i]!]));
  const fits = () => {
    const estimate = minutesOf(ranked);
    return estimate === null || estimate <= minutes;
  };
  while (!fits()) {
    // Drop the least important exercise while more than two remain, then
    // take a set from the exercise with the most sets (last one first).
    if (ranked.length > 2) {
      ranked.pop();
      continue;
    }
    const most = [...ranked]
      .reverse()
      .find(
        (i) =>
          i.target_sets !== null &&
          i.target_sets ===
            Math.max(...ranked.map((r) => r.target_sets ?? 0)) &&
          i.target_sets > 1,
      );
    if (!most) break;
    most.target_sets = most.target_sets! - 1;
  }
  if (minutesOf(ranked) !== null && fits()) {
    for (const item of ranked) {
      const rest = planned.get(item)!.rest_seconds;
      if (
        rest === null ||
        rest <= item.rest_seconds ||
        !isBasicExercise(exercises.get(item.exercise_id))
      )
        continue;
      const before = item.rest_seconds;
      item.rest_seconds = rest;
      if (!fits()) item.rest_seconds = before;
    }
    for (let added = true; added;) {
      added = false;
      for (const item of ranked) {
        const sets = planned.get(item)!.target_sets;
        if (sets === null || item.target_sets === null) continue;
        if (item.target_sets >= sets) continue;
        item.target_sets += 1;
        if (fits()) added = true;
        else item.target_sets -= 1;
      }
    }
  }
  return ranked.sort(
    (a, b) => a.source.exercise_order - b.source.exercise_order,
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
): AdjustedSession[] {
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
          return to ? { ...item, exercise_id: to, replaced: true } : item;
        }),
    }))
    .filter((session) => session.items.length > 0);
}

/** `sessions` rotated so that `firstId` comes first (the next one due). */
function fromNext(sessions: AdjustedSession[], firstId: string | null) {
  const at = sessions.findIndex((s) => s.session_id === firstId);
  return at <= 0 ? sessions : [...sessions.slice(at), ...sessions.slice(0, at)];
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
  finish: (items: AdjustedItem[]) => AdjustedItem[] = (items) =>
    shortenSession(items, exercises, minutes),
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
  "NO_SESSION_TODAY" | "NOTHING_TO_ADJUST" | "NO_SESSION_LEFT";

/**
 * The sessions of an adjustment, from the base plan's sessions.
 *
 * today: the next session due, shortened to the minutes.
 * week:  the next `sessions_per_week` sessions (or all), each shortened.
 * month: `sessions_per_week` (default 2) short full-body sessions of
 *        `minutes_per_session` (default 30) that hold the level.
 * range: the plan with fewer days and/or shorter sessions, as asked.
 * Equipment swaps and removals apply first in every case; a lighter week
 * halves the sets before anything is shortened (never with month, which
 * already holds the level with short sessions).
 */
export function adjustedSessions(
  base: AdjustedSession[],
  exercises: ReadonlyMap<string, ArnoldExercise>,
  request: AdjustmentRequest,
  nextSessionId: string | null,
): AdjustedSession[] | AdjustmentContentError {
  const sessions = withEquipment(fromNext(base, nextSessionId), request).map(
    (s) => (request.lighter ? { ...s, items: lightenSession(s.items) } : s),
  );
  if (!sessions.length) return "NO_SESSION_LEFT";
  const shorten = (list: AdjustedSession[]) =>
    request.minutes_per_session === null
      ? list
      : list.map((s) => ({
          ...s,
          items: shortenSession(
            s.items,
            exercises,
            request.minutes_per_session!,
          ),
        }));
  if (request.kind === "today") {
    if (!nextSessionId || sessions[0]!.session_id !== nextSessionId)
      return "NO_SESSION_TODAY";
    return shorten([sessions[0]!]);
  }
  if (request.kind === "month")
    return maintenanceSessions(
      sessions,
      exercises,
      Math.min(request.sessions_per_week ?? 2, sessions.length),
      request.minutes_per_session ?? 30,
    );
  const changed =
    request.minutes_per_session !== null ||
    request.sessions_per_week !== null ||
    request.replacements.length > 0 ||
    request.remove_exercise_ids.length > 0 ||
    request.lighter === true;
  if (!changed) return "NOTHING_TO_ADJUST";
  return shorten(
    request.sessions_per_week === null
      ? sessions
      : sessions.slice(0, request.sessions_per_week),
  );
}

/* ------------------------------------------------------- route v2: shorten */

/** What route v2 needs besides the sessions: the plan's goal and the catalog. */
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
 * Errors of route v2 on top of the content errors. `TOO_SHORT_FOR_STRENGTH`:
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
 * Minutes of a session from the time model (route v2); null while unknown.
 * With a budget (the adjustment's minutes), the short warm-up of F64 step 2
 * applies when the full one would not fit: `shorten` shortens it only as a
 * recommendation, it is not stored, so the view reads it the same way.
 */
export function sessionMinutesV2(
  items: readonly AdjustedItem[],
  catalog: ReadonlyMap<string, PlannerExercise>,
  budgetMin: number | null = null,
): number | null {
  const input = sessionTimeInput(items, catalog, null);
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
 * The sessions of an adjustment on route v2: the same selection as
 * `adjustedSessions`, but every session is cut by `shorten` (W6-01), the only
 * shortening calculation. `week_sets_other` comes from the other sessions of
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
  const sessions = withEquipment(fromNext(base, nextSessionId), request).map(
    (s) => (request.lighter ? { ...s, items: lightenSession(s.items) } : s),
  );
  if (!sessions.length) return "NO_SESSION_LEFT";
  const minutes =
    request.minutes_per_session ?? (request.kind === "month" ? 30 : null);
  let list: AdjustedSession[];
  let maintenanceSource: "template" | "pool" | undefined;
  if (request.kind === "today") {
    if (sessionId !== null) {
      const chosen = sessions.find((s) => s.session_id === sessionId);
      if (!chosen)
        return base.some((s) => s.session_id === sessionId)
          ? "NO_SESSION_LEFT"
          : "SESSION_NOT_FOUND";
      list = [chosen];
    } else {
      if (!nextSessionId || sessions[0]!.session_id !== nextSessionId)
        return "NO_SESSION_TODAY";
      list = [sessions[0]!];
    }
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
    list =
      request.sessions_per_week === null
        ? sessions
        : sessions.slice(0, request.sessions_per_week);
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
  // Today: the rest of the active plan stays as it is. Otherwise the other
  // sessions of the period, as already cut or still to be cut.
  const rest =
    request.kind === "today"
      ? sessions.filter((s) => s.session_id !== list[0]!.session_id)
      : null;
  const current = list.map((s) => s.items);
  const shortened: ShortenedSession[] = [];
  const cutSessions: AdjustedSession[] = [];
  for (const [i, session] of list.entries()) {
    const others = rest
      ? rest.map((s) => s.items)
      : current.filter((_, j) => j !== i);
    const cut = shorten({
      scope: request.kind,
      available_min: minutes,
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
