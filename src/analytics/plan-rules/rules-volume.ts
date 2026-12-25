/**
 * Check rules: Wochensätze, Beinlast, Schwerpunkt, Einheitsdeckel,
 * Häufigkeit und Aufteilung (ARN-WP W3-04; Handbuch 5.3, E6 2.4, 2.13
 * "Satztoleranz", G-1, G-11, G-20, G-22, G-24, U-a-10, U-b-7, U-b-8, U-b-31;
 * OR-55 F3/F5, OR-58, OR-60 c, OR-61 Nr. 3).
 *
 * The register (`codes.ts`) owns class, rule id, texts and status; a rule
 * only returns its raw findings with numbers in `data.value`. Derived values
 * come from `RuleInput`; the one count done here is the weekly volume with
 * the slots' `group_credits` (OR-60 c: the check counts T the way the
 * planner does; a position without a matched credit falls back to F22 by
 * its muscles, exactly as `RuleInput.weekly_sets`). Pure and deterministic.
 *
 * Gerüstvergleiche (tolerance, focus, leg load, ramp) need the planned mode;
 * in the analysis mode only `volume_below_range` with the fixed threshold
 * `ANALYSIS_VOLUME_MIN_SETS` speaks for the volume (OR-55 F5, U-b-31).
 */
import {
  FOCUS_GROUPS_AUTO_MAX,
  FOCUS_MARGIN_SETS,
  LEG_DAY_CAP_HEAVY,
  LEG_DAY_CAP_HEAVY_BEGINNER,
  MAIN_GROUPS,
  SESSION_GROUP_OVERLOAD_HINT,
  SESSION_WORKING_SETS_MAX,
  SETS_BELOW_MINIMUM_HINT,
  WEEKLY_SETS_HARD_CAP_NO_WISH,
  roundHalfUp,
} from "../planner/constants.js";
import {
  fractionalSets,
  isWorkingItem,
  volumeGroupOf,
} from "../planner/set-count.js";
import { legLoadOfDay } from "../planner/leg-load.js";
import { medianOf, toleranceOf } from "../planner/template-volume.js";
import type {
  CountedItem,
  ExerciseTraits,
  IsoWeekday,
  LegLoad,
  LegLoadLevel,
  PlannerNoticeCode,
  PlanRule,
  PlanUnderCheck,
  RuleInput,
  SessionSlot,
  SessionTemplate,
  VolumeGroup,
  WeekScaffold,
} from "../planner/types.js";

/* ------------------------------------------------------------ local numbers */

/** Analysis mode: fixed lower bound of `volume_below_range` (U-b-31, OR-55 F5). */
export const ANALYSIS_VOLUME_MIN_SETS = 6;
/** Margin of `focus_not_emphasised` with a halved bonus (more than two focus groups): the halved bonus is at least 1 (U-a-10). */
export const FOCUS_MARGIN_HALVED_SETS = 1;
/** Sessions of one cycle of a wished split (F15: upper/lower 2, push/pull/legs 3). */
const SPLIT_CYCLE: Partial<Record<string, number>> = {
  upper_lower: 2,
  push_pull_legs: 3,
};
/** Strength sessions from which a beginner needs every main group twice (R-F70-04). */
export const BEGINNER_FREQUENCY_MIN_SESSIONS = 3;
/** Sessions per main group from two strength sessions on (R-F18-01). */
export const GROUP_FREQUENCY_MIN = 2;
/** Float guard for comparisons of fractional sets (0.5 credits). */
const EPS = 1e-9;

/* ------------------------------------------------------------ shared helpers */

type Raw = ReturnType<PlanRule["check"]>[number];
type Session = PlanUnderCheck["sessions"][number];
type Item = Session["items"][number];
type Credits = Partial<Record<VolumeGroup, number>>;

/** A raw finding; the register fills class, rule id, texts and status. */
export const finding = (
  code: Raw["code"],
  scope: Raw["scope"],
  data: Raw["data"],
): Raw => ({
  code,
  message_de: "",
  fix_hint_de: null,
  drawback_de: null,
  scope,
  data,
});

/** Session template bound to each plan session ("s:<key>" → session_id). */
export function boundTemplates(input: RuleInput): Map<string, SessionTemplate> {
  const out = new Map<string, SessionTemplate>();
  if (input.scaffold === null) return out;
  const { bindings, template } = input.scaffold;
  for (const [key, sessionId] of Object.entries(bindings)) {
    if (!key.startsWith("s:") || out.has(sessionId)) continue;
    const found = template.sessions.find((s) => s.session_key === key.slice(2));
    if (found !== undefined) out.set(sessionId, found);
  }
  return out;
}

/** Codes of the planner notices of template and week (`week.notices` may be undefined, OR-55 F3). */
export function noticesOf(
  input: RuleInput,
): Array<{ code: PlannerNoticeCode; data: Record<string, unknown> }> {
  return [
    ...(input.scaffold?.template.notices ?? []),
    ...(input.week?.notices ?? []),
  ];
}

export const hasNotice = (input: RuleInput, code: PlannerNoticeCode) =>
  noticesOf(input).some((n) => n.code === code);

/** Strength level of the check: scaffold first, then the profile. */
export const strengthLevelOf = (input: RuleInput) =>
  input.scaffold?.template.levels.strength ??
  input.profile?.strength_level ??
  null;

/**
 * Strength sessions that count as strength days: with exercises, without the
 * supplementary `runner_strength` (F15, F18, G-12).
 */
export function strengthSessionsOf(input: RuleInput): Session[] {
  const templates = boundTemplates(input);
  return input.plan.sessions.filter(
    (s) =>
      s.items.length > 0 && templates.get(s.session_id)?.supplementary !== true,
  );
}

/** Sets and RIR a position has in the checked week (W3-01c). */
export interface WeekValues {
  sets: number;
  target_rir: number | null;
}

/**
 * The positions as the checked week has them (W3-01c, like the runs of OR-62
 * F1): a position bound to a template slot (`slot_id` of its own bound
 * session) that the user left as it was created (sets and RIR of the stored
 * standard week or of the template slot) counts with the week's sets and RIR
 * of that slot (ramp, F71 stages, lighter week, taper, `reentry_strength`,
 * `start_low_volume`, the heavy → light cap). A slot or session the week does
 * not hold (skipped day of a partial week, dropped unit) counts 0 sets.
 * Another weekday alone changes no sets (25.12.2026): the reduced first weeks
 * count for it as well. Only the first position of a slot (session order,
 * `exercise_order`) is the slot's own; a duplicate, a changed position, one
 * without binding, a session on another weekday whose own day the week does
 * not hold, and every position without a week keep their stored values
 * (cautious: own changes are measured as stored). Keyed by `plan_item_id`;
 * positions with stored values are absent.
 */
export function weekValuesOf(
  input: Pick<RuleInput, "plan" | "scaffold" | "week">,
): Map<string, WeekValues> {
  const out = new Map<string, WeekValues>();
  const { plan, scaffold, week } = input;
  if (scaffold === null || week === null) return out;
  const { template, standard_week, bindings } = scaffold;
  const keyOf = new Map<string, string>();
  for (const [key, sessionId] of Object.entries(bindings))
    if (key.startsWith("s:") && !keyOf.has(sessionId))
      keyOf.set(sessionId, key.slice(2));
  const standardSlots = new Map(
    standard_week.days.flatMap((d) =>
      (d.strength?.slots ?? []).map((s) => [s.slot_id, s] as const),
    ),
  );
  const claimed = new Set<string>();
  for (const session of plan.sessions) {
    const key = keyOf.get(session.session_id);
    const tpl =
      key === undefined
        ? undefined
        : template.sessions.find((s) => s.session_key === key);
    if (tpl === undefined) continue;
    const tplDay = template.days.find((d) => d.session_key === tpl.session_key);
    const moved = tplDay === undefined || session.weekday !== tplDay.weekday;
    const weekDay = week.days.find(
      (d) => !d.skipped && d.strength?.session_key === tpl.session_key,
    );
    const items = [...session.items].sort(
      (a, b) =>
        a.exercise_order - b.exercise_order ||
        (a.plan_item_id < b.plan_item_id ? -1 : 1),
    );
    for (const item of items) {
      const slot =
        item.slot_id === null
          ? undefined
          : tpl.slots.find((s) => s.slot_id === item.slot_id);
      if (slot === undefined || claimed.has(slot.slot_id)) continue;
      claimed.add(slot.slot_id);
      const asCreated = (x: {
        sets_target: number;
        target_rir: number | null;
      }) => item.sets === x.sets_target && item.target_rir === x.target_rir;
      const standard = standardSlots.get(slot.slot_id);
      if (
        (moved && weekDay === undefined) ||
        !(asCreated(slot) || (standard !== undefined && asCreated(standard)))
      )
        continue;
      const inWeek = weekDay?.strength?.slots.find(
        (s) => s.slot_id === slot.slot_id,
      );
      out.set(
        item.plan_item_id,
        inWeek === undefined
          ? { sets: 0, target_rir: item.target_rir }
          : { sets: inWeek.sets_target, target_rir: inWeek.target_rir },
      );
    }
  }
  return out;
}

/*
 * Leg load of plan sessions as the checked week has them (W3-01c, W3-09b):
 * one counting for `evaluate` (load per weekday, hard units) and the
 * distance rules (a session without weekday, A-1). An unknown exercise has
 * no muscles and high damage (unknown is not 0, G-15).
 */

/** Stand-in traits of an unknown exercise: no jumps, high damage (unknown is not 0). */
export const UNKNOWN_TRAITS: ExerciseTraits = {
  exercise_id: "",
  pattern: "isolation_lower",
  leg_damage: "high",
  area_load: {},
  core_type: null,
  runner_slot_types: [],
  measure: "reps",
  hold_s: null,
  plyo: null,
  delt_head: null,
  push_angle: null,
  isolation_group: null,
  main_ok: false,
  compound: false,
  unilateral: false,
  long_setup: false,
  derived: true,
};

/** Lookups by exercise id; an unknown exercise has no muscles (→ unknown). */
export function lookups(plan: PlanUnderCheck) {
  const traits = new Map<string, ExerciseTraits>();
  const muscles = new Map<string, { primary: string[]; secondary: string[] }>();
  for (const session of plan.sessions)
    for (const item of session.items) {
      const known = item.catalog.known && item.traits !== null;
      if (!traits.has(item.exercise_id) || !known)
        traits.set(item.exercise_id, item.traits ?? UNKNOWN_TRAITS);
      if (!muscles.has(item.exercise_id) || !known)
        muscles.set(
          item.exercise_id,
          known
            ? {
                primary: [...item.primary_muscles],
                secondary: [...item.secondary_muscles],
              }
            : { primary: [], secondary: [] },
        );
    }
  return {
    traits: (id: string) => traits.get(id) ?? UNKNOWN_TRAITS,
    muscles: (id: string) => muscles.get(id) ?? { primary: [], secondary: [] },
  };
}

/** The counting of one check: counted positions (week values) and the load of sessions. */
export function dayLoadCounter(
  input: Pick<RuleInput, "plan" | "scaffold" | "week">,
) {
  const { traits, muscles } = lookups(input.plan);
  const weekValues = weekValuesOf(input);
  const counted = (item: Item): CountedItem =>
    countedOf(item, weekValues.get(item.plan_item_id));
  const loadOf = (sessions: readonly Session[]): LegLoad =>
    legLoadOfDay(
      sessions.flatMap((s) => s.items.map(counted)),
      traits,
      muscles,
    );
  return { traits, muscles, countedOf: counted, loadOf };
}

const countedOf = (item: Item, week?: WeekValues): CountedItem => ({
  exercise_id: item.exercise_id,
  sets: week?.sets ?? item.sets,
  target_rir: week === undefined ? item.target_rir : week.target_rir,
  reps_max: item.reps_max,
  target_seconds: item.target_seconds,
  warmup_drill: false,
});

/** Muscles of a position; an unknown exercise has none (unknown, not 0). */
export const musclesOf = (item: Item) =>
  item.catalog.known && item.traits !== null
    ? {
        primary: [...item.primary_muscles],
        secondary: [...item.secondary_muscles],
      }
    : { primary: [] as string[], secondary: [] as string[] };

/** Leg split exactly when the week's targets split the legs (F106, G-1). */
const legSplitOf = (input: RuleInput): boolean => {
  const target = input.week?.weekly_sets_target ?? {};
  return "legs_front" in target || "legs_back" in target;
};

/** Credit per set and group of the matched slots (OR-60 c). */
function slotCreditsOf(input: RuleInput): Map<string, Credits> {
  const bySlot = new Map<string, SessionSlot>();
  for (const session of input.scaffold?.template.sessions ?? [])
    for (const slot of session.slots) bySlot.set(slot.slot_id, slot);
  const out = new Map<string, Credits>();
  for (const match of input.matches) {
    if (match.slot_id === null) continue;
    const credits = bySlot.get(match.slot_id)?.group_credits;
    if (credits !== undefined && Object.keys(credits).length > 0)
      out.set(match.plan_item_id, credits);
  }
  return out;
}

/**
 * Volume counting of one rule input: credits per set of a position (matched
 * slot credits, else F22 by its muscles) and the sum over positions. A
 * position that is no working set (plyo, RIR above the working limit) counts
 * nothing; unknown sets make the touched groups `null`. The weekly sums
 * (`setsOf`, `primarySetsOf`, `workingSetsOf`) count the positions with the
 * checked week's sets and RIR (`weekValuesOf`, W3-01c), as
 * `RuleInput.weekly_sets` does; the plan's structure (`storedSetsOf` for the
 * focus, `primaryGroupsOf` for frequency and split) stays the stored plan's.
 */
export function volumeCounter(input: RuleInput) {
  const legSplit = legSplitOf(input);
  const slotCredits = slotCreditsOf(input);
  const week = weekValuesOf(input);
  const creditsWith = (item: Item, values: WeekValues | undefined): Credits => {
    const counted = countedOf(item, values);
    if (!isWorkingItem(counted)) return {};
    const fromSlot = slotCredits.get(item.plan_item_id);
    if (fromSlot !== undefined) return fromSlot;
    const one = fractionalSets(
      [{ ...counted, sets: 1 }],
      () => musclesOf(item),
      legSplit,
    );
    return one as Credits;
  };
  /** Credits per set in the checked week. */
  const creditsOf = (item: Item): Credits =>
    creditsWith(item, week.get(item.plan_item_id));
  /** Sets of a position in the checked week; null = unknown. */
  const weekSetsOf = (item: Item): number | null =>
    week.get(item.plan_item_id)?.sets ?? item.sets;
  const sumOf = (items: readonly Item[], stored: boolean) => {
    const out: Partial<Record<VolumeGroup, number | null>> = {};
    for (const item of items) {
      const values = stored ? undefined : week.get(item.plan_item_id);
      const sets = values?.sets ?? item.sets;
      for (const [group, credit] of Object.entries(
        creditsWith(item, values),
      ) as Array<[VolumeGroup, number]>) {
        if (credit <= 0) continue;
        const before = out[group];
        out[group] =
          before === null || sets === null
            ? null
            : (before ?? 0) + credit * sets;
      }
    }
    return out;
  };
  /** Fractional sets per group in the checked week. */
  const setsOf = (items: readonly Item[]) => sumOf(items, false);
  /** Fractional sets per group of the stored plan (its structure: focus). */
  const storedSetsOf = (items: readonly Item[]) => sumOf(items, true);
  const primaryOf = (credits: Credits): VolumeGroup[] =>
    (Object.entries(credits) as Array<[VolumeGroup, number]>)
      .filter(([, credit]) => credit >= 1 - EPS)
      .map(([group]) => group);
  /** Sets per group counting only primary credits (a credit of one full set; OR-64 Nr. 2). */
  const primarySetsOf = (items: readonly Item[]) => {
    const out: Partial<Record<VolumeGroup, number | null>> = {};
    for (const item of items) {
      const sets = weekSetsOf(item);
      if (sets === 0) continue;
      for (const group of primaryOf(creditsOf(item))) {
        const before = out[group];
        out[group] =
          before === null || sets === null ? null : (before ?? 0) + sets;
      }
    }
    return out;
  };
  /** Known working sets of positions in the checked week. */
  const workingSetsOf = (items: readonly Item[]): number =>
    items
      .filter((i) => isWorkingItem(countedOf(i, week.get(i.plan_item_id))))
      .reduce((sum, i) => sum + (weekSetsOf(i) ?? 0), 0);
  /** Groups a position trains as primary muscle (credit of one full set, as the planner counts frequency); the stored plan. */
  const primaryGroupsOf = (item: Item): VolumeGroup[] =>
    item.sets === 0 ? [] : primaryOf(creditsWith(item, undefined));
  return {
    legSplit,
    creditsOf,
    weekSetsOf,
    setsOf,
    storedSetsOf,
    primarySetsOf,
    primaryGroupsOf,
    workingSetsOf,
  };
}

/** Main groups of the check: the week's targets, else the four main groups (analysis). */
const mainGroupsOf = (input: RuleInput): VolumeGroup[] =>
  input.week !== null && Object.keys(input.week.weekly_sets_target).length > 0
    ? (Object.keys(input.week.weekly_sets_target) as VolumeGroup[])
    : [...MAIN_GROUPS];

/** Groups of a focus name (as the planner maps them, template-volume.ts). */
function focusGroupsOf(name: string, legSplit: boolean): VolumeGroup[] {
  switch (name) {
    case "chest":
    case "back":
    case "shoulders":
    case "core":
      return [name];
    case "legs":
      return legSplit ? ["legs_front", "legs_back"] : ["legs"];
    case "glutes": {
      const group = volumeGroupOf("glutes", legSplit);
      return group === null ? [] : [group];
    }
    default:
      return [];
  }
}

/** Race and taper notices never raise a block (OR-55 F3). */
const RACE_NOTICES: readonly PlannerNoticeCode[] = [
  "race_day_units_dropped",
  "race_eve_strength_dropped",
  "post_race_run_dropped",
  "taper_strength_dropped",
  "taper_run_dropped",
];

const LEG_RANK: Record<LegLoadLevel, number> = { none: 0, light: 1, heavy: 2 };

/* ------------------------------------------------------------ rules */

/**
 * Weekly sets against the week's T (G-22, F80, U-b-8): allowed
 * `[T − d, min(T + d, 20)]`, `d = max(2, round_half_up(0.15 × T))`; any group
 * above 20 needs an override with `value` (R-F80-11). `data.value` carries the
 * actual sets only when they exceed the upper bound (OR-58). One volume hint
 * per main group (G-11): below 4 `weekly_sets_below_minimum`, else below the
 * F19 range `volume_below_range`; a ramp week with `ramp_below_range` reports
 * neither for that group while the sets meet the lowered T (OR-61 Nr. 3).
 * Analysis mode: `volume_below_range` below 6 for the main groups (OR-55 F5).
 */
const toleranceRule: PlanRule = {
  codes: [
    "weekly_sets_out_of_tolerance",
    "weekly_sets_below_minimum",
    "volume_below_range",
  ],
  check(input) {
    const out: Raw[] = [];
    const strength = input.plan.sessions.some((s) => s.items.length > 0);
    if (!strength) return out;

    if (input.week === null || input.scaffold === null) {
      for (const group of MAIN_GROUPS) {
        const sets = input.weekly_sets[group] ?? 0;
        if (sets === null) continue;
        if (sets < ANALYSIS_VOLUME_MIN_SETS - EPS)
          out.push(
            finding(
              "volume_below_range",
              { muscle_group: group },
              {
                sets,
                threshold: ANALYSIS_VOLUME_MIN_SETS,
                value: sets,
              },
            ),
          );
      }
      return out;
    }

    const { template } = input.scaffold;
    const counter = volumeCounter(input);
    const weekly = counter.setsOf(input.plan.sessions.flatMap((s) => s.items));
    const raceWeek = noticesOf(input).some((n) =>
      RACE_NOTICES.includes(n.code),
    );
    const ramped = new Set(
      noticesOf(input)
        .filter((n) => n.code === "ramp_below_range")
        .map((n) => String(n.data.group)),
    );
    const bounds = (target: number) => {
      const d = toleranceOf(target);
      return {
        low: target - d,
        // A focus target above 20 (05.12.2026) is the planner's own.
        high: Math.max(
          Math.min(target + d, WEEKLY_SETS_HARD_CAP_NO_WISH),
          target,
        ),
      };
    };

    const targets = input.week.weekly_sets_target;
    for (const group of Object.keys(targets) as VolumeGroup[]) {
      const T = targets[group] as number;
      const sets = weekly[group] ?? 0;
      if (sets === null) continue;
      let { low, high } = bounds(T);
      const standard = template.weekly_sets[group]?.target;
      if (raceWeek && standard !== undefined) {
        const wide = bounds(standard);
        low = Math.min(low, wide.low);
        high = Math.max(high, wide.high);
      }
      // The target is the rounded sum, so thirds and halves above it are no
      // set too many.
      const above = roundHalfUp(sets) > high + EPS;
      if (above || sets < low - EPS)
        out.push(
          finding(
            "weekly_sets_out_of_tolerance",
            { muscle_group: group },
            {
              sets,
              target: T,
              allowed_min: low,
              allowed_max: high,
              ...(above ? { value: sets } : {}),
            },
          ),
        );

      const rampShortfall = ramped.has(group) && sets >= low - EPS;
      if (rampShortfall) continue;
      const rangeMin = template.weekly_sets[group]?.range_min;
      if (sets < SETS_BELOW_MINIMUM_HINT - EPS)
        out.push(
          finding(
            "weekly_sets_below_minimum",
            { muscle_group: group },
            {
              sets,
              value: sets,
            },
          ),
        );
      else if (rangeMin !== undefined && sets < rangeMin - EPS)
        out.push(
          finding(
            "volume_below_range",
            { muscle_group: group },
            {
              sets,
              range_min: rangeMin,
              value: sets,
            },
          ),
        );
    }

    // Groups without a week target (arms, core, calves): only above 20 (R-F80-11),
    // counted by primary credits only: secondary credits never make a block
    // (OR-64 Nr. 2).
    const primary = counter.primarySetsOf(
      input.plan.sessions.flatMap((s) => s.items),
    );
    for (const [group, sets] of Object.entries(primary) as Array<
      [VolumeGroup, number | null]
    >) {
      if (group in targets || sets === null) continue;
      if (sets > WEEKLY_SETS_HARD_CAP_NO_WISH + EPS)
        out.push(
          finding(
            "weekly_sets_out_of_tolerance",
            { muscle_group: group },
            {
              sets,
              allowed_max: WEEKLY_SETS_HARD_CAP_NO_WISH,
              value: sets,
            },
          ),
        );
    }
    return out;
  },
};

/**
 * Margin of a focus group by the bonus the planner actually granted (OR-64
 * Nr. 3, U-a-10): `min(margin, template target - start)`, the start being the
 * target of a main group without focus (not legs), so the cap of range max + 2
 * or 20 is reflected. Not derivable (no scaffold, focus not in the scaffold's
 * profile, legs, no group without focus) → `base`. With the notice
 * `focus_margin_unreachable` the caller keeps `base` (OR-60 b).
 */
function appliedMarginOf(
  input: RuleInput,
  group: VolumeGroup,
  base: number,
  legSplit: boolean,
): number {
  const scaffold = input.scaffold;
  if (scaffold === null || group.startsWith("legs") || group === "core")
    return base;
  const planned = new Set(
    scaffold.profile.focus_muscle_groups.flatMap((n) =>
      focusGroupsOf(n, legSplit),
    ),
  );
  if (!planned.has(group)) return base;
  const table = scaffold.template.weekly_sets;
  const own = table[group]?.target;
  const start = (Object.keys(table) as VolumeGroup[])
    .filter((g) => !planned.has(g) && !g.startsWith("legs"))
    .map((g) => table[g]!.target)[0];
  if (own === undefined || start === undefined) return base;
  return Math.min(base, Math.max(0, own - start));
}

/**
 * Fractional sets of a group in a planner week (OR-69, OR-72 Nr. 2): the
 * credits of the template slots times the week's slot sets. Null without a
 * scaffold or week, or where a slot carries no credits (older templates).
 */
function plannerWeekSetsOf(
  input: RuleInput,
  week: WeekScaffold | null,
  group: VolumeGroup,
): number | null {
  if (input.scaffold === null || week === null) return null;
  let sum = 0;
  for (const day of week.days) {
    if (day.skipped || day.strength === null) continue;
    const session = input.scaffold.template.sessions.find(
      (s) => s.session_key === day.strength!.session_key,
    );
    if (session === undefined) return null;
    for (const slot of day.strength.slots) {
      const credits = session.slots.find(
        (s) => s.slot_id === slot.slot_id,
      )?.group_credits;
      if (credits === undefined) return null;
      sum += (credits[group] ?? 0) * slot.sets_target;
    }
  }
  return sum;
}

/**
 * Focus (R-F20-06, R-F80-06, U-a-10): a focus group needs at least the median
 * of the other main groups plus the margin; the margin is 2, with more than
 * two focus groups (halved bonus) 1, lowered to the bonus the planner
 * actually granted (`appliedMarginOf`, OR-64 Nr. 3). With
 * `focus_margin_unreachable` the full margin counts (OR-60 b), but a plan
 * that keeps at least the planner week's sets of that group, with the other
 * groups not above the planner week's median, gets no blocking finding
 * (OR-69, OR-72 Nr. 2); the planner's `focus_bonus_halved` opens the same
 * way for every focus group (B-07).
 */
const focusRule: PlanRule = {
  codes: ["focus_not_emphasised"],
  check(input) {
    const out: Raw[] = [];
    if (input.week === null || input.profile === null) return out;
    const names = [...new Set(input.profile.focus_muscle_groups)];
    const counter = volumeCounter(input);
    const targets = Object.keys(input.week.weekly_sets_target) as VolumeGroup[];
    const focus = new Set(
      names
        .flatMap((n) => focusGroupsOf(n, counter.legSplit))
        .filter((g) => targets.includes(g)),
    );
    const others = targets.filter((g) => !focus.has(g));
    if (focus.size === 0 || others.length === 0) return out;
    // The emphasis is the plan's structure: a week the planner lowers
    // (ramp, F71, lighter week, taper) scales every group and does not keep
    // the margin, so the focus counts the stored plan (W3-01c).
    const weekly = counter.storedSetsOf(
      input.plan.sessions.flatMap((s) => s.items),
    );
    const otherSets = others.map((g) => weekly[g] ?? 0);
    if (otherSets.some((v) => v === null)) return out;
    const median = medianOf(otherSets as number[]);
    const baseMargin =
      names.length > FOCUS_GROUPS_AUTO_MAX
        ? FOCUS_MARGIN_HALVED_SETS
        : FOCUS_MARGIN_SETS;
    const unreachable = new Set(
      noticesOf(input)
        .filter((n) => n.code === "focus_margin_unreachable")
        .map((n) => String(n.data.group)),
    );
    const halved = hasNotice(input, "focus_bonus_halved");
    // OR-69, OR-72 Nr. 2: the planner's own levels, in the stored standard
    // week (the week the plan is built from) and in the checked week.
    const plannerWeeks = [input.scaffold?.standard_week ?? null, input.week]
      .filter((w): w is WeekScaffold => w !== null)
      .map((w) => {
        const rest = others.map((g) => plannerWeekSetsOf(input, w, g));
        return {
          week: w,
          median: rest.some((v) => v === null)
            ? null
            : medianOf(rest as number[]),
        };
      });
    for (const group of [...focus].sort()) {
      const sets = weekly[group] ?? 0;
      if (sets === null) continue;
      // OR-69, OR-72 Nr. 2: Arnold's own plan never fails at Arnold's own
      // limit. With the planner's `focus_margin_unreachable` for this group
      // in the checked week, the plan at least at the planner week's sets
      // of it and the other groups not above the planner week's median, the
      // shortfall is the planner's and its notice says so: at most a hint
      // (OR-55 F3), so no blocking finding. Otherwise (the user cut the
      // focus or raised the others) the finding stays.
      // B-07: the planner's `focus_bonus_halved` (more than two focus groups,
      // R-F20-02) names the same cause for every focus group: the halved
      // bonus may not reach the margin either.
      const plannerLevel =
        (unreachable.has(group) || halved) &&
        plannerWeeks.some(({ week, median: plannerMedian }) => {
          const own = plannerWeekSetsOf(input, week, group);
          return (
            own !== null &&
            plannerMedian !== null &&
            sets >= own - EPS &&
            median <= plannerMedian + EPS
          );
        });
      if (plannerLevel) continue;
      const margin = unreachable.has(group)
        ? baseMargin
        : appliedMarginOf(input, group, baseMargin, counter.legSplit);
      if (sets < median + margin - EPS)
        out.push(
          finding(
            "focus_not_emphasised",
            { muscle_group: group },
            {
              sets,
              median,
              margin,
              value: sets,
            },
          ),
        );
    }
    return out;
  },
};

/**
 * Leg load per day (R-F75-26, R-F80-07, G-20, G-22): above the day of the
 * checked week (A-6): where the week holds strength on that weekday, its
 * `leg_load` is the limit (the beginner weeks of F6-03 and G-24 are `light`,
 * a lighter or taper week lowers it); positions left as created count with
 * the week's values, so Arnold's own plan stays within. Where the week has
 * no strength on the day (a day the week drops for the race, a skipped day,
 * analysis without a week) the skeleton's day counts (`TemplateDay.leg_load`;
 * race notes trigger no block, OR-55 F3). Lower is allowed. Heavy days above
 * 16 leg sets (beginner 10) get a hint (R-F23-04).
 */
const legLoadRule: PlanRule = {
  codes: ["leg_load_above_skeleton", "heavy_leg_sets_range"],
  check(input) {
    const out: Raw[] = [];
    const beginner = strengthLevelOf(input) === "beginner";
    const cap = beginner ? LEG_DAY_CAP_HEAVY_BEGINNER : LEG_DAY_CAP_HEAVY;
    const days = Object.entries(input.leg_load_by_weekday)
      .map(([d, load]) => [Number(d) as IsoWeekday, load!] as const)
      .sort((a, b) => a[0] - b[0]);
    for (const [weekday, load] of days) {
      if (input.scaffold !== null) {
        const tplDay = input.scaffold.template.days.find(
          (d) => d.weekday === weekday,
        );
        const weekDay = input.week?.days.find(
          (d) => d.weekday === weekday && !d.skipped && d.strength !== null,
        );
        const allowedLevel: LegLoadLevel =
          weekDay !== undefined
            ? weekDay.leg_load
            : (tplDay?.leg_load ?? "none");
        const allowed = LEG_RANK[allowedLevel];
        if (LEG_RANK[load.level] > allowed) {
          const sessions = input.plan.sessions.filter(
            (s) => s.weekday === weekday,
          );
          const withLegs = sessions.find((s) =>
            s.items.some(
              (i) =>
                !i.catalog.known ||
                musclesOf(i).primary.some(
                  (m) => volumeGroupOf(m, false) === "legs",
                ),
            ),
          );
          const session = withLegs ?? sessions[0];
          if (session !== undefined)
            out.push(
              finding(
                "leg_load_above_skeleton",
                { weekday, session_id: session.session_id },
                {
                  level: load.level,
                  allowed: allowedLevel,
                  leg_sets: load.leg_sets,
                  value: LEG_RANK[load.level],
                },
              ),
            );
        }
      }
      if (
        load.level === "heavy" &&
        load.leg_sets !== null &&
        load.leg_sets > cap
      )
        out.push(
          finding(
            "heavy_leg_sets_range",
            { weekday },
            {
              leg_sets: load.leg_sets,
              cap,
              value: load.leg_sets,
            },
          ),
        );
    }
    return out;
  },
};

/**
 * Caps per session (F23): more than 12 fractional sets of one group
 * (R-F23-02) and more than 30 working sets (R-F23-05) are hints.
 */
const sessionCapRule: PlanRule = {
  codes: ["session_group_overload", "session_sets_max"],
  check(input) {
    const out: Raw[] = [];
    const counter = volumeCounter(input);
    for (const session of input.plan.sessions) {
      const sets = counter.setsOf(session.items);
      for (const group of Object.keys(sets).sort() as VolumeGroup[]) {
        const value = sets[group];
        if (value != null && value > SESSION_GROUP_OVERLOAD_HINT + EPS)
          out.push(
            finding(
              "session_group_overload",
              { session_id: session.session_id, muscle_group: group },
              { sets: value, cap: SESSION_GROUP_OVERLOAD_HINT, value },
            ),
          );
      }
      // Known working sets; unknown sets only count when the known ones already exceed.
      const working = counter.workingSetsOf(session.items);
      if (working > SESSION_WORKING_SETS_MAX)
        out.push(
          finding(
            "session_sets_max",
            { session_id: session.session_id },
            {
              sets: working,
              cap: SESSION_WORKING_SETS_MAX,
              value: working,
            },
          ),
        );
    }
    return out;
  },
};

/**
 * Planner notices that explain a beginner's main group below twice a week
 * (R-F70-04, OR-73: too little equipment or too few slots; the planner says
 * so instead of the check blocking). `data.group` names the group. The code
 * is the one W3-09c gives the planner.
 */
export const FREQUENCY_NOTICES: readonly string[] = [
  "group_frequency_unreachable",
];

/**
 * How often the planner trains a group in a week (OR-69 pattern: the
 * planner's level): the full strength sessions of the stored standard week
 * whose slots give the group a full credit. Null when not derivable (no
 * scaffold, a slot without credits).
 */
function plannerFrequencyOf(
  input: RuleInput,
  group: VolumeGroup,
): number | null {
  const scaffold = input.scaffold;
  if (scaffold === null) return null;
  let n = 0;
  for (const day of scaffold.standard_week.days) {
    if (day.skipped || day.strength === null) continue;
    const session = scaffold.template.sessions.find(
      (s) => s.session_key === day.strength!.session_key,
    );
    if (session === undefined) return null;
    if (session.supplementary) continue;
    let trains = false;
    for (const slot of day.strength.slots) {
      const credits = session.slots.find(
        (s) => s.slot_id === slot.slot_id,
      )?.group_credits;
      if (credits === undefined) return null;
      if ((credits[group] ?? 0) >= 1 - EPS && slot.sets_target > 0)
        trains = true;
    }
    if (trains) n += 1;
  }
  return n;
}

/**
 * Frequency and split (F15, F17, F18, R-F70-04): a strength session trains a
 * group when a position has it as primary muscle (one full credit, like the
 * planner). Beginners with at least 3 strength sessions need every main group
 * twice (`beginner_group_frequency_low`, overridable; not with a planner
 * notice of `FREQUENCY_NOTICES` for the group while the plan keeps the
 * planner's frequency of it, OR-69 pattern); otherwise a main group
 * only once with at least 2 sessions is `split_low_frequency`, never trained
 * at all `split_missing_group`. A wished split that does not fit the number of
 * strength sessions, or the planner's fallback from it (`split_wish_fallback`,
 * OR-55 F3: at most a hint), is `split_days_mismatch`.
 */
const frequencyRule: PlanRule = {
  codes: [
    "beginner_group_frequency_low",
    "split_low_frequency",
    "split_missing_group",
    "split_days_mismatch",
  ],
  check(input) {
    const out: Raw[] = [];
    const sessions = strengthSessionsOf(input);
    const n = sessions.length;
    if (n === 0) return out;
    const counter = volumeCounter(input);
    const groups = mainGroupsOf(input);
    const frequency = new Map<VolumeGroup, number>();
    for (const session of sessions) {
      const trained = new Set(session.items.flatMap(counter.primaryGroupsOf));
      for (const g of trained) frequency.set(g, (frequency.get(g) ?? 0) + 1);
    }
    const beginner = strengthLevelOf(input) === "beginner";
    // OR-73 (W3-09c planner, W3-09b check), OR-69 pattern: with the planner's
    // notice for the group and at least the planner's own frequency of it,
    // the shortfall is the planner's and its notice says so: no finding.
    const explained = new Set(
      noticesOf(input)
        .filter((x) => FREQUENCY_NOTICES.includes(x.code as string))
        .map((x) => String(x.data.group)),
    );
    for (const group of groups) {
      const f = frequency.get(group) ?? 0;
      if (
        beginner &&
        n >= BEGINNER_FREQUENCY_MIN_SESSIONS &&
        f < GROUP_FREQUENCY_MIN
      ) {
        const planner = plannerFrequencyOf(input, group);
        if (explained.has(group) && planner !== null && f >= planner) continue;
        out.push(
          finding(
            "beginner_group_frequency_low",
            { muscle_group: group },
            { sessions: n, value: f },
          ),
        );
        continue;
      }
      if (f === 0)
        out.push(
          finding(
            "split_missing_group",
            { muscle_group: group },
            {
              sessions: n,
              value: f,
            },
          ),
        );
      else if (n >= GROUP_FREQUENCY_MIN && f < GROUP_FREQUENCY_MIN)
        out.push(
          finding(
            "split_low_frequency",
            { muscle_group: group },
            {
              sessions: n,
              value: f,
            },
          ),
        );
    }

    const wish = input.profile?.split ?? "auto";
    const cycle = SPLIT_CYCLE[wish];
    const mismatch =
      hasNotice(input, "split_wish_fallback") ||
      (cycle !== undefined && n % cycle !== 0) ||
      (wish === "body_part" && n < MAIN_GROUPS.length);
    if (mismatch)
      out.push(finding("split_days_mismatch", {}, { split: wish, value: n }));
    return out;
  },
};

export const VOLUME_RULES: readonly PlanRule[] = [
  toleranceRule,
  focusRule,
  legLoadRule,
  sessionCapRule,
  frequencyRule,
];
