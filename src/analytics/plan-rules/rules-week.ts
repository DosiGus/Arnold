/**
 * Check rules: inputs, week, days, units against the scaffold, hard runs and
 * hard units (ARN-WP W3-02; Handbuch 5.3; E6 2.1, 2.2: G-3, G-7, U-a-17,
 * U-a-18; 2.7: U-a-13, G-5, U-b-29, G-13; R-F77-04, R-F80-01/-02, L-06,
 * AB-60; OR-55 F3/F5, OR-61). Pure and deterministic: no clock, dates only
 * from `context.week_state` and the checked week.
 *
 * Counting conventions (one place, used by every rule here):
 * - A training day is a weekday with a strength session, a run or an own
 *   cardio unit (G-3, AB-60). Mobility never counts (D-020). A day with
 *   nothing but a race does not count either: a race may lie outside the
 *   training days (E5 B27a) and race notes trigger no block rule (OR-55 F3).
 * - A run after the strength work of a session (`after_strength`) is on that
 *   session's day (A-2, AB-23), never on its own stored weekday.
 * - A unit without weekday counts cautiously as a training day of its own
 *   (A-1, G-15, R-F79-02): for the day limits, the rest day, the beginner
 *   days and the fixed days (it fills the free fixed days first);
 *   `fewer_days_than_skeleton` then only reports a sure shortfall, and the
 *   chain of U-a-17 only knows the placed days.
 * - Units are compared with the stored template (the plan is built from it);
 *   training days with the stored standard week (OR-55 F3: the planner's
 *   own caps `days_capped_fixed_weekdays`, `beginner_days_capped`,
 *   `modules_exceed_days`, and `strength_days_wish_raised` of OR-61, never
 *   trigger `fewer_days_than_skeleton` or `days_total_exceeded`).
 * - Limits of the week (hard runs, hard units, locks) come from the checked
 *   week (`RuleInput.week`, G-22). A race never counts as a hard run or
 *   hard unit (G-13); an unknown run type counts as hard (OR-58 Nr. 3).
 * - Analysis mode has no scaffold: comparisons with the scaffold fall away
 *   (OR-55 F5).
 */
import { RUN_TYPES, type RunType } from "../../shared/run-contract.js";
import {
  BEGINNER_DAYS_OVERRIDABLE_ABOVE,
  BEGINNER_END_MIN_SESSIONS,
  BEGINNER_END_MIN_WEEK,
  BEGINNER_FIRST_WEEKS_DAYS,
  BEGINNER_MAX_STRENGTH_DAYS_WISH,
  BEGINNER_PHASE_WEEKS,
  CARDIO_HARD_UNITS_MAX,
  EXTRA_MAX_DAYS,
  FIRST_WEEK_COUNTS_SHARE,
  HARD_RUNS_ABSOLUTE_MAX,
  MAX_DAYS_IN_ROW_HINT,
  MAX_DAYS_IN_ROW_HINT_BEGINNER,
  MIN_AGE_YEARS,
  REENTRY_NO_HARD_ABOVE_DAYS,
} from "../planner/constants.js";
import { countsAsHard } from "../planner/run-classes.js";
import type {
  IsoWeekday,
  PlannerProfile,
  PlanRule,
  PlanUnderCheck,
  RuleInput,
} from "../planner/types.js";

type RawFinding = ReturnType<PlanRule["check"]>[number];
type Run = PlanUnderCheck["runs"][number];
type Cardio = PlanUnderCheck["cardio"][number];
type Planned = NonNullable<RuleInput["scaffold"]>;

/**
 * Longest race Arnold plans, in km (R-F75-12). The planner keeps the same
 * value privately (`template.ts` HALF_MARATHON_KM); there is no shared
 * constant yet (see the W3-02 report).
 */
const HALF_MARATHON_KM = 21.1;

const WEEK: readonly IsoWeekday[] = [1, 2, 3, 4, 5, 6, 7];

/** A raw finding; texts come from the register (empty here). */
const finding = (
  code: RawFinding["code"],
  data: RawFinding["data"] = {},
  scope: RawFinding["scope"] = {},
): RawFinding => ({
  code,
  message_de: "",
  fix_hint_de: null,
  drawback_de: null,
  scope,
  data,
});

/* ------------------------------------------------------------ helpers */

const isKnownRunType = (value: string): value is RunType =>
  (RUN_TYPES as readonly string[]).includes(value);

/** A hard run: no race (G-13); an unknown run type is hard (OR-58 Nr. 3). */
export const isHardRun = (run: Run): boolean =>
  run.is_race !== true &&
  (isKnownRunType(run.run_type)
    ? countsAsHard({
        run_type: run.run_type,
        is_race: run.is_race,
        minutes: run.minutes,
      })
    : true);

/**
 * Weekday of a run (A-2, O1, AB-23): a run after the strength work of a known
 * session (`after_strength`) is on that session's day, whatever its own
 * stored weekday says (moving the session moves the run); null when that
 * session has no weekday. Every other run has its own weekday.
 */
export function weekdayOfRun(
  run: Run,
  plan: PlanUnderCheck,
): IsoWeekday | null {
  if (run.placement === "after_strength" && run.after_session_id !== null) {
    const session = plan.sessions.find(
      (s) => s.session_id === run.after_session_id,
    );
    if (session !== undefined) return session.weekday;
  }
  return run.weekday;
}

/** A run that is part of a strength session of the plan (`after_strength`). */
const inSession = (run: Run, plan: PlanUnderCheck): boolean =>
  run.placement === "after_strength" &&
  run.after_session_id !== null &&
  plan.sessions.some((s) => s.session_id === run.after_session_id);

/**
 * Training days of the plan (see the conventions above) and unplaced units:
 * strength sessions, runs (no race) and own cardio units without weekday. A
 * run after a session without weekday is part of that session, not a unit of
 * its own.
 */
export function planDays(plan: PlanUnderCheck): {
  days: Set<IsoWeekday>;
  unplaced: number;
} {
  const days = new Set<IsoWeekday>();
  let unplaced = 0;
  const put = (day: IsoWeekday | null) => {
    if (day === null) unplaced += 1;
    else days.add(day);
  };
  for (const s of plan.sessions) put(s.weekday);
  for (const r of plan.runs) {
    if (r.is_race === true) continue;
    const day = weekdayOfRun(r, plan);
    if (day === null && inSession(r, plan)) continue;
    put(day);
  }
  for (const c of plan.cardio) put(c.weekday);
  return { days, unplaced };
}

/**
 * Training days counted cautiously (A-1, G-15, R-F79-02): every unit without
 * a weekday is a training day of its own, at most seven in all.
 */
export function cautiousDayCount(plan: PlanUnderCheck): number {
  const { days, unplaced } = planDays(plan);
  return Math.min(WEEK.length, days.size + unplaced);
}

/** Training days of the stored standard week, counted like the plan's. */
function standardDays(scaffold: Planned): Set<IsoWeekday> {
  const days = new Set<IsoWeekday>();
  for (const d of scaffold.standard_week.days)
    if (
      !d.skipped &&
      (d.strength !== null ||
        d.runs.some((r) => r.is_race !== true) ||
        d.cardio.length > 0)
    )
      days.add(d.weekday);
  return days;
}

/** Longest run of consecutive days in the cyclic week (7 = every day). */
export function longestChain(days: ReadonlySet<IsoWeekday>): number {
  if (days.size === 7) return 7;
  let best = 0;
  for (const start of WEEK) {
    let n = 0;
    while (n < 7 && days.has((((start - 1 + n) % 7) + 1) as IsoWeekday)) n++;
    best = Math.max(best, n);
  }
  return best;
}

/** Shortest longest chain any choice of `n` days out of `allowed` can reach. */
export function shortestPossibleChain(
  n: number,
  allowed: readonly IsoWeekday[],
): number {
  const pool = allowed.length >= n ? [...allowed] : [...WEEK];
  let best = Number.POSITIVE_INFINITY;
  const pick = (from: number, chosen: IsoWeekday[]) => {
    if (chosen.length === n) {
      best = Math.min(best, longestChain(new Set(chosen)));
      return;
    }
    for (let i = from; i < pool.length; i++)
      pick(i + 1, [...chosen, pool[i] as IsoWeekday]);
  };
  pick(0, []);
  return best === Number.POSITIVE_INFINITY ? n : best;
}

/** Fixed weekdays of the profile; null = free (an empty list is free too). */
function fixedDays(profile: PlannerProfile | null): IsoWeekday[] | null {
  const list = (profile?.training_days ?? []).filter(
    (d) => Number.isInteger(d) && d >= 1 && d <= 7,
  );
  return list.length === 0 ? null : [...new Set(list)].sort((a, b) => a - b);
}

/** Levels: the scaffold's (planner assumptions included), else the profile's. */
function levelsOf(input: RuleInput): {
  strengthBeginner: boolean;
  runBeginner: boolean;
} {
  const { scaffold, profile } = input;
  if (scaffold !== null)
    return {
      strengthBeginner: scaffold.template.levels.strength === "beginner",
      runBeginner: scaffold.template.levels.run === "beginner",
    };
  if (profile === null) return { strengthBeginner: false, runBeginner: false };
  // Like the planner (R-F1-08, U-b-37): unknown or "never" is a beginner.
  return {
    strengthBeginner:
      profile.modules.strength &&
      (profile.strength_level === null ||
        profile.strength_level === "beginner" ||
        profile.strength_last_training === "never"),
    runBeginner:
      profile.modules.running &&
      (profile.run?.run_level ?? "beginner") === "beginner",
  };
}

/** Local date → day number (UTC calendar arithmetic, no clock). */
function dayNumberOf(date: string): number | null {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(date);
  if (m === null) return null;
  return Math.round(
    Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3])) / 86_400_000,
  );
}

/** Monday on or before a day number (day 0 = Thursday 1970-01-01). */
const mondayOf = (day: number): number => day - ((day + 3) % 7);

/**
 * Calendar week of the checked week since the plan start (1 = the week of
 * the plan start); null without a week state. With a scaffold the count is
 * the planner's (G-19, `planner/week.ts`): `weeksSince` plus one when the
 * first week still holds at least `FIRST_WEEK_COUNTS_SHARE` of the template
 * units from the plan start on, at least 1. Without a scaffold (analysis)
 * the share is unknown and the lower count `max(1, weeksSince)` is used, so
 * a lock never reaches a week the planner leaves open.
 */
function weekNumberOf(input: RuleInput): number | null {
  const state = input.context.week_state;
  if (state === null) return null;
  const startDay = dayNumberOf(state.plan_start_date);
  const weekDay = dayNumberOf(state.week_start_local);
  if (startDay === null || weekDay === null) return null;
  const startMonday = mondayOf(startDay);
  const weeksSince = Math.round((mondayOf(weekDay) - startMonday) / 7);
  const { scaffold } = input;
  if (scaffold === null) return Math.max(1, weeksSince);
  let planned = 0;
  let possible = 0;
  for (let i = 0; i < 7; i++) {
    const td = scaffold.template.days[i];
    if (td === undefined) continue;
    const units =
      (td.session_key !== null ? 1 : 0) +
      td.run_slot_ids.length +
      td.cardio_slot_ids.length;
    planned += units;
    if (startMonday + i >= startDay) possible += units;
  }
  const firstCounts = possible >= FIRST_WEEK_COUNTS_SHARE * planned;
  return Math.max(1, weeksSince + (firstCounts ? 1 : 0));
}

/* ------------------------------------------------------------ inputs */

/** Required inputs of R-F1-02/-07 that the profile can lack (as the planner). */
function missingInputs(profile: PlannerProfile): string[] {
  const { strength, running } = profile.modules;
  const missing: string[] = [];
  if (!strength && !running) missing.push("training.modules");
  if (!Number.isFinite(profile.days_per_week) || profile.days_per_week < 1)
    missing.push("training.days_per_week");
  if (!Number.isFinite(profile.session_minutes) || profile.session_minutes <= 0)
    missing.push("training.session_minutes");
  if (running && profile.run === null) missing.push("training.run");
  if (profile.health_notice === null) missing.push("person.health_notice");
  return missing;
}

/** The four data rules of the profile (fall away without a profile). */
const inputRule: PlanRule = {
  codes: [
    "missing_required_input",
    "age_below_minimum",
    "warning_sign_active",
    "race_beyond_half_marathon",
  ],
  check({ profile }) {
    if (profile === null) return [];
    const out: RawFinding[] = [];
    const missing = missingInputs(profile);
    if (missing.length > 0)
      out.push(
        finding("missing_required_input", {
          missing: missing.join(","),
          value: missing.length,
        }),
      );
    const age = profile.age_years;
    const notConfirmed =
      profile.health_notice !== null &&
      (profile.health_notice.adult_confirmed as boolean) !== true;
    if ((age !== null && age < MIN_AGE_YEARS) || notConfirmed)
      out.push(
        finding("age_below_minimum", {
          value: age,
          adult_confirmed: !notConfirmed,
        }),
      );
    // L-06: the stop state of F100 (safety_state) locks every plan change.
    if (profile.safety_state === "stop_and_check")
      out.push(finding("warning_sign_active", { state: profile.safety_state }));
    const km = profile.modules.running
      ? (profile.run?.race_distance_km ?? null)
      : null;
    if (km !== null && km > HALF_MARATHON_KM)
      out.push(finding("race_beyond_half_marathon", { value: km }));
    return out;
  },
};

/* ------------------------------------------------------------ days */

/** Planner notices that explain a standard week above the wish (OR-55 F3, OR-61). */
const DAY_CAP_NOTICES: readonly string[] = [
  "days_capped_fixed_weekdays",
  "beginner_days_capped",
  "modules_exceed_days",
  "strength_days_wish_raised",
];

/**
 * Days the user allows (G-3): `days_per_week`; with `extra` strength days
 * plus runs (`runs_per_week`, else the template's runs), at most
 * `EXTRA_MAX_DAYS`. Planned mode: never below the standard week (the
 * planner's own decisions are not a violation, OR-55 F3, only with a
 * notice, OR-62 F4). Null = unknown.
 */
function allowedDays(input: RuleInput): number | null {
  const profile = input.profile ?? input.scaffold?.profile ?? null;
  if (profile === null || !Number.isFinite(profile.days_per_week)) return null;
  const both = profile.modules.strength && profile.modules.running;
  let allowed: number | null = Math.floor(profile.days_per_week);
  if (both && profile.run_placement === "extra") {
    const runs =
      profile.run?.runs_per_week ??
      input.scaffold?.template.runs.filter((r) => !r.is_race).length ??
      null;
    allowed = runs === null ? null : Math.min(allowed + runs, EXTRA_MAX_DAYS);
  }
  if (allowed === null) return null;
  // Kevin 09.12.2026: the days in total are the user's own number. A plan
  // within it never has "more days than you said", even where strength days
  // and runs were fewer (22.12.2026: such a week was refused as a whole).
  if (profile.days_total !== undefined && Number.isFinite(profile.days_total))
    allowed = Math.max(
      allowed,
      Math.min(Math.floor(profile.days_total), EXTRA_MAX_DAYS),
    );
  // Only a planner notice lifts the days to the standard week (OR-62 F4).
  if (
    input.scaffold !== null &&
    input.scaffold.template.notices.some((n) =>
      DAY_CAP_NOTICES.includes(n.code),
    )
  )
    allowed = Math.max(allowed, standardDays(input.scaffold).size);
  return allowed;
}

/** Is the beginner phase (first four weeks, F14-06) still on? */
function inBeginnerPhase(input: RuleInput): boolean {
  const state = input.context.week_state;
  // Without a state the plan is checked as it starts (cautious).
  if (state === null) return true;
  const week = weekNumberOf(input);
  const done = state.completed.strength + state.completed.runs;
  return (
    week === null ||
    week < BEGINNER_END_MIN_WEEK ||
    done < BEGINNER_END_MIN_SESSIONS
  );
}

const daysRule: PlanRule = {
  codes: [
    "days_total_exceeded",
    "fixed_day_violated",
    "no_rest_day",
    "fewer_days_than_skeleton",
    "beginner_days_exceeded",
    "max_days_in_row_exceeded",
  ],
  check(input) {
    const { plan, scaffold, profile } = input;
    const out: RawFinding[] = [];
    const { days, unplaced } = planDays(plan);
    // A-1: a unit without weekday is a training day of its own (cautious).
    const count = cautiousDayCount(plan);

    const allowed = allowedDays(input);
    if (allowed !== null && count > allowed)
      out.push(
        finding("days_total_exceeded", { value: count, allowed, unplaced }),
      );

    const fixedProfile = profile ?? scaffold?.profile ?? null;
    const fixed = fixedDays(fixedProfile);
    if (fixed !== null) {
      // Stresstest 2: own-day runs may also lie on the picked running days.
      // Stresstest r2 (A): runs on extra days without picked running days
      // may lie on any day besides the strength days.
      const picked = fixedProfile?.run?.run_weekdays ?? [];
      const runDays = !fixedProfile?.modules.running
        ? []
        : picked.length === 0 &&
            fixedProfile.modules.strength &&
            fixedProfile.run_placement === "extra"
          ? ([1, 2, 3, 4, 5, 6, 7] as IsoWeekday[])
          : picked;
      const runOnly = new Set<IsoWeekday>();
      for (const r of plan.runs) {
        const day = r.is_race === true ? null : weekdayOfRun(r, plan);
        if (day !== null && runDays.includes(day)) runOnly.add(day);
      }
      const nonRun = new Set<IsoWeekday>();
      for (const s of plan.sessions)
        if (s.weekday !== null) nonRun.add(s.weekday);
      for (const c of plan.cardio)
        if (c.weekday !== null) nonRun.add(c.weekday);
      const outside = [...days].filter(
        (d) => !fixed.includes(d) && (nonRun.has(d) || !runOnly.has(d)),
      );
      // A-1: units without weekday fill the free fixed days first; the rest
      // lies outside them.
      const freeFixed = fixed.filter((d) => !days.has(d)).length;
      const loose = Math.max(0, unplaced - freeFixed);
      if (outside.length + loose > 0)
        out.push(
          finding("fixed_day_violated", {
            value: outside.length + loose,
            weekday: outside.length > 0 ? Math.min(...outside) : null,
            unplaced: loose,
          }),
        );
    }

    if (count === 7)
      out.push(finding("no_rest_day", { value: count, unplaced }));

    // With units without weekday: fewer days only when even every one of
    // them on a day of its own stays below the scaffold (a sure shortfall).
    if (scaffold !== null) {
      const expected = standardDays(scaffold).size;
      if (count < expected)
        out.push(
          finding("fewer_days_than_skeleton", { value: count, expected }),
        );
    }

    const { strengthBeginner, runBeginner } = levelsOf(input);
    const beginner = strengthBeginner || runBeginner;
    if (
      beginner &&
      count > BEGINNER_DAYS_OVERRIDABLE_ABOVE &&
      inBeginnerPhase(input)
    )
      out.push(finding("beginner_days_exceeded", { value: count }));

    // U-a-17: only an avoidable chain; never with six days or more. Units
    // without weekday have no place in a chain.
    const chain = longestChain(days);
    const limit =
      beginner &&
      count <= MAX_DAYS_IN_ROW_HINT_BEGINNER &&
      chain >= MAX_DAYS_IN_ROW_HINT_BEGINNER
        ? MAX_DAYS_IN_ROW_HINT_BEGINNER
        : count <= MAX_DAYS_IN_ROW_HINT && chain >= MAX_DAYS_IN_ROW_HINT
          ? MAX_DAYS_IN_ROW_HINT
          : null;
    // Days the user picked for running are as fixed as the strength days:
    // a chain over days chosen by the user is not avoidable (23.12.2026).
    const pickedRuns = fixedProfile?.modules.running
      ? (fixedProfile.run?.run_weekdays ?? [])
      : [];
    const pool = fixed ? [...new Set([...fixed, ...pickedRuns])] : WEEK;
    if (limit !== null && shortestPossibleChain(count, pool) < limit)
      out.push(finding("max_days_in_row_exceeded", { value: chain }));
    return out;
  },
};

/* ------------------------------------------------------------ units */

/** Strength days of the plan without `runner_strength` (F15/F18, G-12). */
function strengthDays(input: RuleInput): number {
  const { plan, scaffold } = input;
  const supplementary = new Set<string>();
  if (scaffold !== null)
    for (const [key, sessionId] of Object.entries(scaffold.bindings)) {
      if (!key.startsWith("s:")) continue;
      const template = scaffold.template.sessions.find(
        (s) => s.session_key === key.slice(2),
      );
      if (template?.supplementary === true) supplementary.add(sessionId);
    }
  const days = new Set<IsoWeekday>();
  let unplaced = 0;
  for (const s of plan.sessions) {
    if (supplementary.has(s.session_id)) continue;
    if (s.weekday === null) unplaced += 1;
    else days.add(s.weekday);
  }
  return days.size + unplaced;
}

const unitsRule: PlanRule = {
  codes: [
    "strength_sessions_mismatch",
    "run_sessions_mismatch",
    "beginner_strength_sessions_exceeded",
  ],
  check(input) {
    const { plan, scaffold } = input;
    const out: RawFinding[] = [];
    if (scaffold !== null) {
      // R-F80-01, R-F77-04: exact numbers of the scaffold.
      const expectedStrength = scaffold.template.sessions.length;
      if (plan.sessions.length !== expectedStrength)
        out.push(
          finding("strength_sessions_mismatch", {
            value: plan.sessions.length,
            expected: expectedStrength,
          }),
        );
      const expectedRuns = scaffold.template.runs.filter(
        (r) => !r.is_race,
      ).length;
      const runs = plan.runs.filter((r) => r.is_race !== true).length;
      if (runs !== expectedRuns)
        out.push(
          finding("run_sessions_mismatch", {
            value: runs,
            expected: expectedRuns,
          }),
        );
    }
    if (levelsOf(input).strengthBeginner) {
      const n = strengthDays(input);
      if (n > BEGINNER_MAX_STRENGTH_DAYS_WISH)
        out.push(finding("beginner_strength_sessions_exceeded", { value: n }));
    }
    return out;
  },
};

/* ------------------------------------------------------------ hard runs */

/**
 * The runs as the checked week has them (OR-62 F1, W3-01c): a run bound to a
 * template run slot that the user left as the template has it (same type,
 * minutes and day) counts as the week holds it: with the week's type and
 * minutes where `planWeek` downgrades it, not at all where the week drops it
 * (skipped day of a partial week, `post_race_run_dropped`,
 * `run_walk_capped`, race and taper drops). A run the user changed, or one
 * without binding or without a week, counts with its stored type (cautious:
 * own changes stay locked).
 */
export function effectiveRuns(
  input: Pick<RuleInput, "plan" | "scaffold" | "week">,
): Run[] {
  const { plan, scaffold, week } = input;
  if (scaffold === null || week === null) return plan.runs;
  const slotOfRun = new Map<string, string>();
  for (const [key, sessionId] of Object.entries(scaffold.bindings))
    if (key.startsWith("r:")) slotOfRun.set(sessionId, key.slice(2));
  const weekRuns = new Map(
    week.days.flatMap((d) =>
      d.skipped ? [] : d.runs.map((r) => [r.run_slot_id, r] as const),
    ),
  );
  const slots = new Map(
    scaffold.template.runs.map((r) => [r.run_slot_id, r] as const),
  );
  return plan.runs.flatMap((run) => {
    const slotId = slotOfRun.get(run.session_id);
    const slot = slotId === undefined ? undefined : slots.get(slotId);
    // A-9: a run moved to another day is an own change as well.
    if (
      slot === undefined ||
      run.run_type !== slot.run_type ||
      run.minutes !== slot.minutes_max ||
      weekdayOfRun(run, plan) !== slot.weekday
    )
      return [run];
    const inWeek = weekRuns.get(slot.run_slot_id);
    if (inWeek === undefined) return [];
    if (!inWeek.downgraded) return [run];
    return [{ ...run, run_type: inWeek.run_type, minutes: inWeek.minutes }];
  });
}

/**
 * Own cardio units as the checked week has them (W3-01c, like the runs): a
 * unit bound to a template cardio slot and left as the template has it (same
 * intensity, minutes and day) counts with the week's intensity where
 * `planWeek` downgrades it (hard units of the week) and not at all where the
 * week drops it; every other unit counts as stored.
 */
export function effectiveCardio(
  input: Pick<RuleInput, "plan" | "scaffold" | "week">,
): Cardio[] {
  const { plan, scaffold, week } = input;
  if (scaffold === null || week === null) return plan.cardio;
  const slotOfUnit = new Map<string, string>();
  for (const [key, sessionId] of Object.entries(scaffold.bindings))
    if (key.startsWith("c:")) slotOfUnit.set(sessionId, key.slice(2));
  const weekUnits = new Map(
    week.days.flatMap((d) =>
      d.skipped ? [] : d.cardio.map((c) => [c.cardio_slot_id, c] as const),
    ),
  );
  const slots = new Map(
    scaffold.template.cardio.map((c) => [c.cardio_slot_id, c] as const),
  );
  return plan.cardio.flatMap((unit) => {
    const slotId = slotOfUnit.get(unit.session_id);
    const slot = slotId === undefined ? undefined : slots.get(slotId);
    // A-9: a unit moved to another day is an own change as well.
    if (
      slot === undefined ||
      unit.intensity !== slot.intensity ||
      unit.minutes !== slot.minutes ||
      unit.weekday !== slot.weekday
    )
      return [unit];
    const inWeek = weekUnits.get(slot.cardio_slot_id);
    if (inWeek === undefined) return [];
    if (!inWeek.downgraded) return [unit];
    return [{ ...unit, intensity: inWeek.intensity, minutes: inWeek.minutes }];
  });
}

/**
 * Why a hard run (or hard cardio) is not allowed at all this week (U-a-13,
 * G-5, U-b-29, G-8, F44-07, F96, F109-03); null = no lock. Only in planned
 * mode, except the absolute cap.
 */
function forbiddenReason(
  input: RuleInput,
  hardRuns: readonly Run[],
  hardCardio: number,
): string | null {
  if (hardRuns.length > HARD_RUNS_ABSOLUTE_MAX) return "absolute_max";
  const { week, scaffold, context } = input;
  if (week === null || scaffold === null) return null;
  if (hardRuns.length > week.max_hard_runs + 1) return "above_max_plus_one";
  const modifiers = week.modifiers;
  if (modifiers.includes("inactive_start") && hardRuns.length + hardCardio > 0)
    return "inactive_start";
  if (hardRuns.length > 0 && modifiers.includes("run_walk")) return "run_walk";
  const state = context.week_state;
  if (
    hardRuns.length > 0 &&
    state !== null &&
    scaffold.template.runs.length > 0 &&
    state.run_gap_days !== null &&
    state.run_gap_days > REENTRY_NO_HARD_ABOVE_DAYS
  )
    return "reentry";
  const { strengthBeginner, runBeginner } = levelsOf(input);
  // G-8: a run beginner's block days 0 to 27 are locked, day by day.
  if (state !== null && runBeginner && modifiers.includes("first_28_days")) {
    const start = dayNumberOf(
      state.run_block_start_date ?? state.plan_start_date,
    );
    for (const run of hardRuns) {
      const day = weekdayOfRun(run, input.plan);
      const date =
        day === null
          ? null
          : (week.days.find((d) => d.weekday === day)?.date_local ?? null);
      const n = date === null ? null : dayNumberOf(date);
      if (start === null || n === null || n < start + BEGINNER_FIRST_WEEKS_DAYS)
        return "first_28_days";
    }
  }
  // Hard cardio: not for beginners in their first four weeks (AB-60).
  const week_no = weekNumberOf(input);
  if (
    hardCardio > 0 &&
    (strengthBeginner || runBeginner) &&
    week_no !== null &&
    week_no <= BEGINNER_PHASE_WEEKS
  )
    return "beginner_hard_cardio";
  return null;
}

const hardRule: PlanRule = {
  codes: ["hard_run_forbidden", "hard_runs_exceeded", "hard_units_exceeded"],
  check(input) {
    const { week, scaffold } = input;
    const out: RawFinding[] = [];
    // Runs, cardio and `hard_units` as the checked week has them (OR-62 F1,
    // W3-01c); evaluate counts `hard_units` with the same runs and cardio.
    const hardRuns = effectiveRuns(input).filter(isHardRun);
    const hardUnits = input.hard_units;
    const hardCardio = effectiveCardio(input).filter(
      (c) => c.intensity === "hard",
    ).length;
    const reason = forbiddenReason(input, hardRuns, hardCardio);
    if (reason !== null)
      out.push(
        finding("hard_run_forbidden", {
          value: hardRuns.length,
          hard_cardio: hardCardio,
          reason,
        }),
      );
    if (week === null || scaffold === null) return out;
    // U-a-13: one above the week's maximum is overridable, more is forbidden.
    if (reason === null && hardRuns.length > week.max_hard_runs)
      out.push(
        finding("hard_runs_exceeded", {
          value: hardRuns.length,
          max: week.max_hard_runs,
        }),
      );
    // F83, R-F94-06: hard units of the plan (no race, G-13), and at most one
    // hard cardio unit per week.
    if (
      hardUnits > week.max_hard_units_week ||
      hardCardio > CARDIO_HARD_UNITS_MAX
    )
      out.push(
        finding("hard_units_exceeded", {
          value: hardUnits,
          max: week.max_hard_units_week,
          hard_cardio: hardCardio,
        }),
      );
    return out;
  },
};

/* ------------------------------------------------------------ planner hints */

/**
 * Two planner outputs reported as hints (planned mode): the beginner cap of
 * G-7 and the feasibility of F5 (R-F5-08). `session_time_tight` alone is
 * left to `time_budget_long` (W3-04), so the time is not reported twice
 * (OR-55 F3, G-11).
 */
const plannerHintRule: PlanRule = {
  codes: ["beginner_days_capped", "feasibility"],
  check({ scaffold }) {
    if (scaffold === null) return [];
    const out: RawFinding[] = [];
    const { template } = scaffold;
    const capped = template.notices.find(
      (n) => n.code === "beginner_days_capped",
    );
    if (capped !== undefined)
      out.push(finding("beginner_days_capped", { ...capped.data }));
    const codes = template.feasibility.codes.filter(
      (c) => c !== "session_time_tight",
    );
    const onlyTime =
      codes.length === 0 && template.feasibility.codes.length > 0;
    if (template.feasibility.level !== "ok" && !onlyTime)
      out.push(
        finding("feasibility", {
          level: template.feasibility.level,
          codes: codes.join(","),
        }),
      );
    return out;
  },
};

/**
 * Stresstest r2 (A, E): the plan has fewer runs than the user asked for, or
 * a run lies off the picked running days. Planned mode only; the planner's
 * notices name the cause for the model, this hint tells the user.
 */
const runWishRule: PlanRule = {
  codes: ["runs_below_wish", "run_off_wished_day"],
  check({ plan, scaffold, profile }) {
    const p = profile ?? scaffold?.profile ?? null;
    if (scaffold === null || p === null || !p.modules.running || p.run === null)
      return [];
    const out: RawFinding[] = [];
    const runs = plan.runs.filter((r) => r.is_race !== true);
    const wished = p.run.runs_per_week;
    if (typeof wished === "number" && runs.length < wished)
      out.push(
        finding("runs_below_wish", { value: runs.length, wished: wished }),
      );
    const picked = p.run.run_weekdays ?? [];
    if (picked.length > 0) {
      const off = runs
        .map((r) => weekdayOfRun(r, plan))
        .filter((d): d is IsoWeekday => d !== null && !picked.includes(d));
      if (off.length > 0)
        out.push(
          finding("run_off_wished_day", {
            value: off.length,
            weekday: Math.min(...off),
          }),
        );
    }
    return out;
  },
};

/** The rules of this file, in a fixed order. */
export const WEEK_RULES: readonly PlanRule[] = [
  inputRule,
  daysRule,
  unitsRule,
  hardRule,
  plannerHintRule,
  runWishRule,
];
