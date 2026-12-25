/**
 * Strength volume of the week template (ARN-WP, W2-03; Handbuch 4.3, F19–F25,
 * F20, F21, F55, F89, F106; E6 2.4 and 2.13 "Beinuntergrenze").
 *
 * Computes the planned weekly sets per main group (`WeekTemplate.weekly_sets`
 * with tolerance and F19 range), the leg sets per week (F21, G-24), calves
 * (F55), trunk (F89), the leg caps per day and their distribution. Targets are
 * planned values, never wishes (U-b-7): the planner meets them exactly, so its
 * own check never blocks it. Nothing goes above 20 without a wish (U-b-8,
 * U-a-9); the profile has no wish field yet, so nothing goes above 20 at all.
 *
 * Counting itself lives in `set-count.ts` (main muscles via `primary_muscles`,
 * never via `muscle_group`, C4 8 Nr. 6). This file never reads a catalog.
 * Pure and deterministic: no I/O, no clock, no randomness.
 */
import {
  BEGINNER_SETS_INCREASE,
  CALF_SETS_PER_WEEK,
  CORE_SETS_PER_WEEK,
  CORE_SETS_PER_WEEK_BEGINNER,
  FOCUS_BONUS_MIN,
  FOCUS_BONUS_SHARE,
  FOCUS_GROUPS_AUTO_MAX,
  FOCUS_FIT_MAX_STEPS,
  FOCUS_MARGIN_SETS,
  HEAVY_LEG_MIN_WORKING_SETS,
  LONG_SESSION_FROM_MIN,
  LONG_SESSION_FULL_MIN,
  LEG_CHAIN_SHARE,
  LEG_DAY_CAP_HEAVY,
  LEG_DAY_CAP_HEAVY_BEGINNER,
  LEG_DAY_CAP_HEAVY_RUNNING,
  LEG_DAY_CAP_LIGHT,
  LEG_FACTOR_RUN_MIN_FLOOR,
  LEG_FACTOR_RUN_MIN_PENALTY,
  LEG_FACTOR_RUN_MIN_THRESHOLD,
  LEG_SETS_MIN,
  MAIN_GROUPS,
  MAIN_GROUPS_LEG_SPLIT,
  RAMP_WEEKS,
  RUN_MINUTES_ASSUMED_PER_RUN,
  SECONDARY_GOAL_MUSCLE_BONUS,
  SESSION_CAP_FRACTIONAL,
  SHOULDER_HELP_SET_WEIGHT,
  SETS_BELOW_MINIMUM_HINT,
  SLOT_SETS_FLOOR,
  TOLERANCE_MIN,
  TOLERANCE_SHARE,
  WEEKLY_SETS_HARD_CAP_NO_WISH,
  WEEKLY_SETS_CAP_FOCUS,
  WEEKLY_SET_RANGES,
  legFactorByRuns,
  roundHalfUp,
  type SetRange,
} from "./constants.js";
import { volumeGroupOf } from "./set-count.js";
import type {
  LegLoadLevel,
  Level,
  PlanRuleCode,
  PrimaryGoal,
  Priority,
  VolumeGroup,
  WeekTemplate,
} from "./types.js";

/** The muscles of each focus name of the setup. */
export const FOCUS_MUSCLES: Record<string, readonly string[]> = {
  chest: ["chest"],
  back: ["lats", "upper_back", "traps"],
  shoulders: ["shoulders"],
  arms: ["biceps", "triceps", "forearms"],
  legs: ["quads", "hamstrings", "glutes", "adductors", "abductors"],
  legs_front: ["quads", "adductors"],
  legs_back: ["hamstrings"],
  glutes: ["glutes"],
  core: ["abs"],
  calves: ["calves"],
};

/** One entry of `WeekTemplate.weekly_sets`. */
export type WeeklySetsEntry = NonNullable<
  WeekTemplate["weekly_sets"][VolumeGroup]
>;

/** What the volume needs from the profile and the rest of the template. */
export interface TemplateVolumeInput {
  primary_goal: PrimaryGoal;
  /** In chosen order; only `muscle_gain` changes the volume (R-F3-02, R-F19-06). */
  secondary_goals: readonly PrimaryGoal[];
  /** Resolved strength level (unknown → beginner, R-F1-08; resolved by the caller). */
  level: Level;
  priority: Priority;
  /** Module running is on. */
  running: boolean;
  /** Names from `MUSCLE_GROUPS` (chest, back, shoulders, arms, legs, glutes, core). */
  focus_muscle_groups: readonly string[];
  /**
   * Planned leg load of every strength session of the week, in week order
   * (including `runner_strength`). Empty = no strength session: no strength
   * fields at all (B17).
   */
  strength_day_loads: readonly LegLoadLevel[];
  /** Planned runs per week (0 without running). */
  runs_per_week: number;
  /** Planned run minutes per week; `null` = unknown → runs × 40 (R-F21-09). */
  run_minutes_week: number | null;
  /**
   * Minutes per session the user gave (Kevin 09.12.2026). From
   * `LONG_SESSION_FROM_MIN` the targets of experienced users rise towards the
   * upper end of their F19 range (`longSessionStartOf`); absent = no rise.
   */
  session_minutes?: number | null;
}

/** Result: the `WeekTemplate` fields of W2-03 plus what W2-05/W2-06 need. */
export interface TemplateVolume extends Pick<
  WeekTemplate,
  | "leg_split"
  | "weekly_sets"
  | "leg_sets_per_week"
  | "calf_sets_per_week"
  | "core_sets_per_week"
> {
  /** Whole leg sets cap per strength session, aligned with `strength_day_loads` (U-a-6). */
  day_leg_caps: number[];
  /** Σ `day_leg_caps`; `null` without strength. */
  day_caps_sum: number | null;
  /** Planned whole leg sets per strength session (G-2), sums to `leg_sets_per_week`. */
  day_leg_sets: number[];
  /** Fractional cap per group and session (F23, U-a-6, U-a-19); per chain with split legs. */
  session_group_cap: number;
  /** F21 factor actually used (U-a-8). */
  leg_factor: number;
  /** Run minutes were unknown and assumed as runs × 40 (R-F21-09). */
  run_minutes_assumed: boolean;
  focus: {
    /** Volume groups that got a focus bonus (weekly_sets keys or `core`). */
    groups: VolumeGroup[];
    /** More than `FOCUS_GROUPS_AUTO_MAX` focus groups: half bonus each, hint (R-F20-02). */
    halved: boolean;
    /** Bonus actually applied per group (margin of `focus_not_emphasised`, U-a-10). */
    applied_bonus: Partial<Record<VolumeGroup, number>>;
    /** Focus names without a volume target (e.g. `arms`: no F19 row). */
    without_target: string[];
  };
}

/** A volume hint of G-11: at most one per group. */
export interface VolumeHint {
  group: VolumeGroup;
  code: Extract<
    PlanRuleCode,
    "weekly_sets_below_minimum" | "volume_below_range"
  >;
}

const LEG_GROUPS: readonly VolumeGroup[] = ["legs", "legs_front", "legs_back"];

/* ------------------------------------------------------------ small rules */

/**
 * Split legs (F106, R-F19-07, D-067, G-1, OR-32): only when the primary goal
 * is `muscle_gain`, and then without running or with priority `strength`.
 * The literal "or priority strength" is not used on its own: a strength-only
 * plan always has priority `strength` (R-F2-01) and would always split. A
 * secondary goal `muscle_gain` does not split legs.
 */
export function legSplitOf(
  primaryGoal: PrimaryGoal,
  priority: Priority,
  running: boolean,
): boolean {
  return primaryGoal === "muscle_gain" && (!running || priority === "strength");
}

/** Tolerance d = max(2, round_half_up(0.15 × T)) (F80, E6 2.13). */
export function toleranceOf(target: number): number {
  return Math.max(TOLERANCE_MIN, roundHalfUp(TOLERANCE_SHARE * target));
}

/**
 * Entry with planned target T, allowed [T − d, min(T + d, 20)] (U-b-8) and the
 * F19 range. Used again when the planner lowers T (time, protect areas,
 * equipment: U-b-7); the range stays, only T and the tolerance move.
 */
export function volumeEntryOf(
  target: number,
  rangeMin: number,
  rangeMax: number,
): WeeklySetsEntry {
  const d = toleranceOf(target);
  return {
    target,
    allowed_min: Math.max(0, target - d),
    // A focus target above 20 (05.12.2026) is the planner's own: never out
    // of its own tolerance.
    allowed_max: Math.max(
      Math.min(target + d, WEEKLY_SETS_HARD_CAP_NO_WISH),
      target,
    ),
    range_min: rangeMin,
    range_max: rangeMax,
  };
}

/** Same entry with a new planned target (U-b-7: T is always the planned value). */
export function withPlannedTarget(
  entry: WeeklySetsEntry,
  target: number,
): WeeklySetsEntry {
  return volumeEntryOf(target, entry.range_min, entry.range_max);
}

/** Fractional cap per group and session: 6 / 8 / 10 (F23). */
export function sessionGroupCapOf(level: Level): number {
  return SESSION_CAP_FRACTIONAL[level];
}

/** Sessions a group needs so no session exceeds its cap (R-F18-02, R-F23-01). */
export function sessionsNeededFor(target: number, level: Level): number {
  return Math.ceil(target / sessionGroupCapOf(level));
}

/**
 * Caps a target to what `sessions` sessions of this group can hold (U-b-7,
 * R-F23-01 with a fixed split). Lowers T only, never raises it.
 */
export function capToSessions(
  entry: WeeklySetsEntry,
  sessions: number,
  level: Level,
): WeeklySetsEntry {
  const cap = Math.max(0, sessions) * sessionGroupCapOf(level);
  return entry.target <= cap ? entry : withPlannedTarget(entry, cap);
}

/**
 * Whole leg sets cap of one day (U-a-6, G-24): heavy 16, with priority
 * `running` 9, beginner 10 (the stricter one wins when both apply); light 5;
 * none 0.
 */
export function legDayCapOf(
  load: LegLoadLevel,
  priority: Priority,
  level: Level,
): number {
  if (load === "none") return 0;
  if (load === "light") return LEG_DAY_CAP_LIGHT;
  let cap = LEG_DAY_CAP_HEAVY;
  if (priority === "running") cap = Math.min(cap, LEG_DAY_CAP_HEAVY_RUNNING);
  if (level === "beginner") cap = Math.min(cap, LEG_DAY_CAP_HEAVY_BEGINNER);
  return cap;
}

/**
 * F21 leg factor (U-a-8): priority `running` → 1.0; otherwise the step by runs,
 * minus 0.1 above 150 run minutes, at least 0.5. Without running 1.0.
 */
export function legFactorOf(
  priority: Priority,
  running: boolean,
  runsPerWeek: number,
  runMinutesWeek: number,
): number {
  if (!running || priority === "running") return legFactorByRuns(0);
  const penalty =
    runMinutesWeek > LEG_FACTOR_RUN_MIN_THRESHOLD
      ? LEG_FACTOR_RUN_MIN_PENALTY
      : 0;
  return Math.max(
    legFactorByRuns(runsPerWeek) - penalty,
    LEG_FACTOR_RUN_MIN_FLOOR,
  );
}

/**
 * Leg sets per week within the day caps (G-24, U-a-41):
 * `min(max(x, min(6, day_caps_sum)), day_caps_sum)`. The lower bound never
 * overtakes the upper one.
 */
export function clampLegSets(x: number, dayCapsSum: number): number {
  return Math.min(Math.max(x, Math.min(LEG_SETS_MIN, dayCapsSum)), dayCapsSum);
}

/**
 * F21 leg sets per week, unsplit (R-F21-01, U-a-8, G-24):
 * `clampLegSets(round_half_up(leg_base × leg_factor), day_caps_sum)`.
 * Examples: 12 × 0.8 → 10; 14 × 0.6 → 8; runner row 8 × 1.0 → 8.
 */
export function legSetsF21(
  legBase: number,
  legFactor: number,
  dayCapsSum: number,
): number {
  return clampLegSets(roundHalfUp(legBase * legFactor), dayCapsSum);
}

/**
 * Focus bonus (R-F20-01, R-F20-02): max(2, round_half_up(0.33 × start)), half
 * of it (rounded half up, so at least 1) with more than two focus groups.
 */
export function focusBonusOf(start: number, halved: boolean): number {
  const bonus = Math.max(
    FOCUS_BONUS_MIN,
    roundHalfUp(FOCUS_BONUS_SHARE * start),
  );
  return halved ? roundHalfUp(bonus / 2) : bonus;
}

/** Focus target: min(start + bonus, range max + 2, 20) (U-a-9). */
export function focusTargetOf(
  start: number,
  bonus: number,
  rangeMax: number,
): number {
  return Math.min(
    start + bonus,
    rangeMax + FOCUS_MARGIN_SETS,
    WEEKLY_SETS_HARD_CAP_NO_WISH,
  );
}

/** Margin of `focus_not_emphasised`: the bonus actually granted, at most 2 (U-a-10). */
export function focusMarginOf(appliedBonus: number): number {
  return Math.min(FOCUS_MARGIN_SETS, Math.max(0, appliedBonus));
}

/**
 * Beginner ramp (R-F70-05, R-F24-01): weeks 1–2 (`weekIndex` 0 and 1) at the
 * lower range bound, from week 3 the template target. Never raises a lowered T.
 */
export function rampTargetOf(
  entry: WeeklySetsEntry,
  level: Level,
  weekIndex: number,
): number {
  if (level !== "beginner" || weekIndex >= RAMP_WEEKS) return entry.target;
  return Math.min(entry.target, entry.range_min);
}

/** Offer "+2 sets" every 4 weeks, up to 10 (R-F24-02); never lowers T. */
export function beginnerIncreasedTarget(
  target: number,
  weeksSinceLastIncrease: number,
): number {
  if (weeksSinceLastIncrease < BEGINNER_SETS_INCREASE.every_weeks)
    return target;
  return Math.max(
    target,
    Math.min(target + BEGINNER_SETS_INCREASE.step, BEGINNER_SETS_INCREASE.max),
  );
}

/**
 * Distributes the weekly leg sets over the strength days (G-2, B06, F21
 * examples): first every heavy day up to 6 (round robin, earliest first),
 * then the light days evenly, then the heavy days evenly, always within the
 * day caps; the remainder goes to the earliest days. Sum = `total` as long as
 * `total ≤ Σ caps` (which `clampLegSets` guarantees).
 */
export function distributeLegSets(
  total: number,
  loads: readonly LegLoadLevel[],
  caps: readonly number[],
): number[] {
  const sets = loads.map(() => 0);
  let left = Math.max(0, total);
  const fill = (indices: number[], limit: (i: number) => number) => {
    let moved = true;
    while (left > 0 && moved) {
      moved = false;
      for (const i of indices) {
        if (left === 0) break;
        if (sets[i] < limit(i)) {
          sets[i] += 1;
          left -= 1;
          moved = true;
        }
      }
    }
  };
  const heavy = loads.flatMap((l, i) => (l === "heavy" ? [i] : []));
  const light = loads.flatMap((l, i) => (l === "light" ? [i] : []));
  fill(heavy, (i) => Math.min(HEAVY_LEG_MIN_WORKING_SETS, caps[i]));
  fill(light, (i) => caps[i]);
  fill(heavy, (i) => caps[i]);
  return sets;
}

/* ------------------------------------------------------------ focus */

/** Focus names (MUSCLE_GROUPS) → volume groups; glutes follow set-count (W-10). */
export function focusGroupsOf(
  name: string,
  legSplit: boolean,
): VolumeGroup[] | null {
  switch (name) {
    case "chest":
    case "back":
    case "shoulders":
    case "core":
      return [name];
    case "legs":
      return legSplit ? ["legs_front", "legs_back"] : ["legs"];
    // 05.12.2026: the setup asks the front and the back of the legs apart.
    case "legs_front":
    case "legs_back":
      return legSplit ? [name] : ["legs"];
    case "glutes": {
      const group = volumeGroupOf("glutes", legSplit);
      return group === null ? null : [group];
    }
    default:
      // arms and unknown names: no F19 row, so no target to raise.
      return null;
  }
}

/* ------------------------------------------------------------ long sessions */

/**
 * Start of a group's weekly target for the session length (Kevin 09.12.2026):
 * below `LONG_SESSION_FROM_MIN` the F19 start; from there it rises linearly to
 * the upper end of the range at `LONG_SESSION_FULL_MIN` (75 min: half way).
 * Why: more weekly sets bring more muscle with diminishing returns (ACSM 2026,
 * Pelland 2025), so a long session buys sets, but never above the F19 range
 * or 20. Beginners keep the start (little training is already a new
 * stimulus); with the goal strength the curve flattens earlier, so half the
 * rise.
 */
export function longSessionStartOf(
  row: SetRange,
  minutes: number | null | undefined,
  level: Level,
  goal: PrimaryGoal,
): number {
  if (minutes == null || minutes < LONG_SESSION_FROM_MIN) return row.start;
  if (level === "beginner") return row.start;
  // Half way at LONG_SESSION_FROM_MIN, the whole way at LONG_SESSION_FULL_MIN.
  const along = Math.min(
    1,
    0.5 +
      (0.5 * (minutes - LONG_SESSION_FROM_MIN)) /
        (LONG_SESSION_FULL_MIN - LONG_SESSION_FROM_MIN),
  );
  const share = along * (goal === "strength" ? 0.5 : 1);
  return Math.min(
    row.max,
    WEEKLY_SETS_HARD_CAP_NO_WISH,
    row.start + roundHalfUp((row.max - row.start) * share),
  );
}

/* ------------------------------------------------------------ main */

interface Raw {
  weekly: Partial<Record<VolumeGroup, number>>;
  ranges: Partial<Record<VolumeGroup, { min: number; max: number }>>;
  legSets: number;
  core: number;
}

/** Targets with or without focus; the difference is the applied bonus. */
function rawTargets(
  input: TemplateVolumeInput,
  legSplit: boolean,
  focus: ReadonlySet<VolumeGroup>,
  halved: boolean,
  legFactor: number,
  dayCapsSum: number,
): Raw {
  const level = input.level;
  const bonusGoal =
    input.primary_goal !== "muscle_gain" &&
    input.secondary_goals.includes("muscle_gain")
      ? SECONDARY_GOAL_MUSCLE_BONUS
      : 0;
  const mainF19 = WEEKLY_SET_RANGES[input.primary_goal][level];
  // R-F21-01: with priority running the legs use the runner row.
  const legF19 =
    input.priority === "running"
      ? WEEKLY_SET_RANGES.endurance_running[level]
      : mainF19;
  // Kevin 09.12.2026: a long session starts higher in the range.
  const longStart = (row: SetRange): SetRange => ({
    ...row,
    start: longSessionStartOf(
      row,
      input.session_minutes,
      level,
      input.primary_goal,
    ),
  });
  const mainRow = longStart(mainF19);
  const legRow = input.priority === "running" ? longStart(legF19) : mainRow;
  const cap = (n: number) => Math.min(n, WEEKLY_SETS_HARD_CAP_NO_WISH);
  // The secondary-goal bonus stays on top of the F19 start as before; the
  // rise of a long session never lifts a target above the range's end.
  const baseOf = (f19: SetRange, row: SetRange) =>
    cap(
      Math.max(f19.start + bonusGoal, Math.min(row.start + bonusGoal, f19.max)),
    );
  const weekly: Raw["weekly"] = {};
  const ranges: Raw["ranges"] = {};

  for (const group of MAIN_GROUPS) {
    if (group === "legs") continue;
    const start = baseOf(mainF19, mainRow);
    weekly[group] = focus.has(group)
      ? focusTargetOf(start, focusBonusOf(start, halved), mainRow.max)
      : start;
    ranges[group] = { min: mainRow.min, max: mainRow.max };
  }

  // Legs: F21 first, then the focus bonus on the result (R-F20-05).
  const legBase = baseOf(legF19, legRow);
  let legSets: number;
  if (!legSplit) {
    legSets = focus.has("legs")
      ? clampLegSets(
          focusTargetOf(
            roundHalfUp(legBase * legFactor),
            focusBonusOf(legBase, halved),
            legRow.max,
          ),
          dayCapsSum,
        )
      : legSetsF21(legBase, legFactor, dayCapsSum);
    weekly.legs = legSets;
    ranges.legs = { min: legRow.min, max: legRow.max };
  } else {
    // G-1: each chain is its own group, 0.75 of the legs; R-F21-04: the
    // factor applies per chain; leg_sets = sum (R-F106-04).
    const chainBase = roundHalfUp(LEG_CHAIN_SHARE * legBase);
    const chainMin = roundHalfUp(LEG_CHAIN_SHARE * legRow.min);
    const chainMax = roundHalfUp(LEG_CHAIN_SHARE * legRow.max);
    const chain = (group: "legs_front" | "legs_back") => {
      const x = roundHalfUp(chainBase * legFactor);
      return focus.has(group)
        ? focusTargetOf(x, focusBonusOf(chainBase, halved), chainMax)
        : x;
    };
    let front = chain("legs_front");
    let back = chain("legs_back");
    legSets = clampLegSets(front + back, dayCapsSum);
    // Move the chains to the clamped sum: take from the larger, give to the
    // smaller (ties: back gives first, front receives first). Deterministic.
    while (front + back > legSets) {
      if (back >= front) back -= 1;
      else front -= 1;
    }
    while (front + back < legSets) {
      if (front <= back) front += 1;
      else back += 1;
    }
    weekly.legs_front = front;
    weekly.legs_back = back;
    ranges.legs_front = { min: chainMin, max: chainMax };
    ranges.legs_back = { min: chainMin, max: chainMax };
  }

  // F89: trunk at the lower end (R-F89-05), focus raises it after F20.
  const coreRange =
    level === "beginner" ? CORE_SETS_PER_WEEK_BEGINNER : CORE_SETS_PER_WEEK;
  const core = focus.has("core")
    ? focusTargetOf(
        coreRange.min,
        focusBonusOf(coreRange.min, halved),
        coreRange.max,
      )
    : coreRange.min;

  return { weekly, ranges, legSets, core };
}

/**
 * Volume of the week template (W2-03). Without strength sessions all strength
 * fields stay empty (`weekly_sets` {}, sets `null`, B17).
 */
export function templateVolume(input: TemplateVolumeInput): TemplateVolume {
  const runMinutesAssumed = input.running && input.run_minutes_week === null;
  const runMinutes =
    input.run_minutes_week ??
    (input.running ? input.runs_per_week * RUN_MINUTES_ASSUMED_PER_RUN : 0);
  const legFactor = legFactorOf(
    input.priority,
    input.running,
    input.runs_per_week,
    runMinutes,
  );
  const sessionGroupCap = sessionGroupCapOf(input.level);

  if (input.strength_day_loads.length === 0)
    return {
      leg_split: false,
      weekly_sets: {},
      leg_sets_per_week: null,
      calf_sets_per_week: null,
      core_sets_per_week: null,
      day_leg_caps: [],
      day_caps_sum: null,
      day_leg_sets: [],
      session_group_cap: sessionGroupCap,
      leg_factor: legFactor,
      run_minutes_assumed: runMinutesAssumed,
      focus: {
        groups: [],
        halved: false,
        applied_bonus: {},
        without_target: [],
      },
    };

  const legSplit = legSplitOf(
    input.primary_goal,
    input.priority,
    input.running,
  );
  const dayCaps = input.strength_day_loads.map((load) =>
    legDayCapOf(load, input.priority, input.level),
  );
  const dayCapsSum = dayCaps.reduce((a, b) => a + b, 0);

  const names = [...new Set(input.focus_muscle_groups)].sort();
  const halved = names.length > FOCUS_GROUPS_AUTO_MAX;
  const focus = new Set<VolumeGroup>();
  const withoutTarget: string[] = [];
  for (const name of names) {
    const groups = focusGroupsOf(name, legSplit);
    if (groups === null) withoutTarget.push(name);
    else for (const g of groups) focus.add(g);
  }

  const plain = rawTargets(
    input,
    legSplit,
    new Set(),
    halved,
    legFactor,
    dayCapsSum,
  );
  const raw = rawTargets(input, legSplit, focus, halved, legFactor, dayCapsSum);

  const weekly_sets: TemplateVolume["weekly_sets"] = {};
  const groups = legSplit ? MAIN_GROUPS_LEG_SPLIT : MAIN_GROUPS;
  const applied: Partial<Record<VolumeGroup, number>> = {};
  for (const group of groups) {
    const target = raw.weekly[group] ?? 0;
    const range = raw.ranges[group] ?? { min: 0, max: 0 };
    weekly_sets[group] = volumeEntryOf(target, range.min, range.max);
    if (focus.has(group)) applied[group] = target - (plain.weekly[group] ?? 0);
  }
  if (focus.has("core")) applied.core = raw.core - plain.core;

  return {
    leg_split: legSplit,
    weekly_sets,
    leg_sets_per_week: raw.legSets,
    // F55: runners get calves at the lower end; they are never cut (R-F21-05).
    // A calves focus (05.12.2026) takes the upper end of the range.
    calf_sets_per_week: names.includes("calves")
      ? CALF_SETS_PER_WEEK.max
      : input.running
        ? CALF_SETS_PER_WEEK.min
        : null,
    core_sets_per_week: raw.core,
    day_leg_caps: dayCaps,
    day_caps_sum: dayCapsSum,
    day_leg_sets: distributeLegSets(
      raw.legSets,
      input.strength_day_loads,
      dayCaps,
    ),
    session_group_cap: sessionGroupCap,
    leg_factor: legFactor,
    run_minutes_assumed: runMinutesAssumed,
    focus: {
      groups: [...focus].sort(),
      halved,
      applied_bonus: applied,
      without_target: withoutTarget,
    },
  };
}

/**
 * Volume hints (G-11, G-24): at most one per group. Below 4 weekly sets
 * `weekly_sets_below_minimum` (it replaces the range hint of that group),
 * else below the F19 range `volume_below_range`. Legs also get
 * `volume_below_range` when the day caps cannot hold 6 leg sets (G-24).
 * Exactly 4.0 is no "below minimum" (B12 boundary).
 */
export function volumeHintsOf(
  volume: Pick<TemplateVolume, "weekly_sets" | "day_caps_sum">,
): VolumeHint[] {
  const hints: VolumeHint[] = [];
  const capsShort =
    volume.day_caps_sum !== null && volume.day_caps_sum < LEG_SETS_MIN;
  for (const [group, entry] of Object.entries(volume.weekly_sets) as Array<
    [VolumeGroup, WeeklySetsEntry]
  >) {
    if (entry.target < SETS_BELOW_MINIMUM_HINT)
      hints.push({ group, code: "weekly_sets_below_minimum" });
    else if (
      entry.target < entry.range_min ||
      (capsShort && LEG_GROUPS.includes(group))
    )
      hints.push({ group, code: "volume_below_range" });
  }
  return hints;
}

/* ------------------------------------------------------------ slots (W2-09a) */

/** One slot of the week as the fit sees it (representative candidate, U-b-7). */
export interface FitSlot {
  slot_id: string;
  /** Index of the strength session in week order (aligned with `day_leg_sets`). */
  session: number;
  role: "main" | "secondary" | "accessory";
  sets_min: number;
  sets_max: number;
  /** Fractional credit per group and set of the representative (F22). */
  credits: Partial<Record<VolumeGroup, number>>;
  /** The representative has a leg muscle in `primary_muscles` (R-F27-01). */
  leg: boolean;
  /** 05.12.2026: gives way first (the back plane the user did not choose). */
  give_way?: boolean;
}

export interface FitInput {
  slots: readonly FitSlot[];
  /** Whole leg sets per strength session (G-2); `null` = no target (keep the table). */
  day_leg_sets: readonly (number | null)[];
  /** Weekly targets T of the main groups (after `capToSessions`). */
  targets: Partial<Record<VolumeGroup, number>>;
  /** Focus groups: their slots keep the table value ("Schwerpunkt zuerst"). */
  focus: readonly VolumeGroup[];
  /** Margin of `focus_not_emphasised` per focus group (U-a-10). */
  focus_margin: Partial<Record<VolumeGroup, number>>;
  /** Lower bound of the F19 range per group: others give way for a focus only down to it (R-F20-03). */
  range_min: Partial<Record<VolumeGroup, number>>;
}

const ROLE_ORDER = { main: 0, secondary: 1, accessory: 2 } as const;
const compareKey = (a: readonly number[], b: readonly number[]): number => {
  for (let i = 0; i < a.length; i += 1) {
    const d = (a[i] ?? 0) - (b[i] ?? 0);
    if (d !== 0) return d;
  }
  return 0;
};
/** Lowest sets of a slot when the fit lowers it: main keeps its minimum, others 2 (R-F26-02). */
const fitFloor = (s: FitSlot): number =>
  s.role === "main" ? s.sets_min : Math.min(s.sets_min, SLOT_SETS_FLOOR);

/** Median of whole numbers (the even case averages the two middle values). */
export function medianOf(values: readonly number[]): number {
  const v = [...values].sort((a, b) => a - b);
  const mid = Math.floor(v.length / 2);
  if (v.length === 0) return 0;
  return v.length % 2 === 1 ? v[mid]! : (v[mid - 1]! + v[mid]!) / 2;
}

/**
 * Sets per slot from the week targets (W2-09a, A-01, A-02, B-19; E6 2.13
 * "Satztoleranz", U-b-7, G-2). Legs: the leg slots of a session share the
 * leg sets of their day; main first, then secondary, then accessory, each at
 * least its floor; a leg slot that no longer fits gets 0 (left out). Other
 * groups: slots that train a non-focus group as primary muscle come down set
 * by set (accessory first, main last) while the group stays at or above T.
 * Focus groups keep their slots; when a focus group still misses the median
 * of the other main groups plus its margin (U-a-10; legs count, W2-09c), the
 * largest other upper groups come down further. The caller then sets T :=
 * the fractional sum of the slots, so the planner meets T exactly.
 */
export function fitWeekSets(input: FitInput): Record<string, number> {
  const sets: Record<string, number> = {};
  for (const s of input.slots) sets[s.slot_id] = s.sets_max;
  const order = (a: FitSlot, b: FitSlot) =>
    ROLE_ORDER[a.role] - ROLE_ORDER[b.role] ||
    input.slots.indexOf(a) - input.slots.indexOf(b);

  // Legs: day by day (G-2). Main and secondary leg slots always stay
  // (R-F26-09: slots 1–3 filled); accessories join and sets rise one step at
  // a time. With split legs each step goes where the two chains come closest
  // to their weekly targets (B24: 9 + 9), so the chains add up over the week.
  const chainTargets =
    input.targets.legs_front !== undefined &&
    input.targets.legs_back !== undefined
      ? {
          front: input.targets.legs_front,
          back: input.targets.legs_back,
        }
      : null;
  let chainFront = 0;
  let legsSoFar = 0;
  input.day_leg_sets.forEach((target, session) => {
    if (target === null) return;
    const legs = input.slots
      .filter((s) => s.session === session && s.leg)
      .sort(order);
    let left = target;
    const taken = new Set<FitSlot>();
    for (const s of legs) {
      if (s.role === "accessory") {
        sets[s.slot_id] = 0;
        continue;
      }
      taken.add(s);
      sets[s.slot_id] = fitFloor(s);
      left -= fitFloor(s);
    }
    const dayChain = (key: "legs_front" | "legs_back") =>
      legs.reduce(
        (sum, s) => sum + (s.credits[key] ?? 0) * (sets[s.slot_id] ?? 0),
        0,
      );
    legsSoFar += target;
    const share =
      chainTargets && chainTargets.front + chainTargets.back > 0
        ? chainTargets.front / (chainTargets.front + chainTargets.back)
        : null;
    const wantFront =
      share === null ? 0 : roundHalfUp(share * legsSoFar) - chainFront;
    const wantBack = share === null ? 0 : target - wantFront;
    const error = (s: FitSlot | null, add: number): number => {
      if (share === null) return 0;
      const f = dayChain("legs_front") + (s?.credits.legs_front ?? 0) * add;
      const b = dayChain("legs_back") + (s?.credits.legs_back ?? 0) * add;
      return Math.abs(f - wantFront) + Math.abs(b - wantBack);
    };
    for (;;) {
      let best: { s: FitSlot; add: number; key: number[] } | null = null;
      for (const s of legs) {
        const n = sets[s.slot_id] ?? 0;
        const add = taken.has(s) ? 1 : fitFloor(s);
        if (add > left || (taken.has(s) && n >= s.sets_max)) continue;
        // Closest chains first; then a new slot (accessory in table
        // order) before more sets; more sets go to the slot with fewest.
        const key = [
          error(s, add),
          taken.has(s) ? 1 : 0,
          taken.has(s) ? n : 0,
          ROLE_ORDER[s.role],
          input.slots.indexOf(s),
        ];
        if (!best || compareKey(key, best.key) < 0) best = { s, add, key };
      }
      if (!best) break;
      taken.add(best.s);
      sets[best.s.slot_id] = (sets[best.s.slot_id] ?? 0) + best.add;
      left -= best.add;
    }
    chainFront += dayChain("legs_front");
  });

  // Upper groups: never below T, focus slots untouched.
  const total = (g: VolumeGroup) =>
    input.slots.reduce(
      (sum, s) => sum + (s.credits[g] ?? 0) * (sets[s.slot_id] ?? 0),
      0,
    );
  const hasFocusCredit = (s: FitSlot) =>
    input.focus.some((f) => (s.credits[f] ?? 0) >= 1);
  /**
   * Count against the cap of a group that is no focus (Kevin, 05.12.2026):
   * the half credits that slots of a focus (chest press, rows) give it do not
   * count, so the shoulders keep their side and rear delt work next to a
   * chest or back focus. The plan's T follows the real sum, so the check
   * agrees (a target above the cap is the planner's own).
   */
  const capTotal = (g: VolumeGroup): number =>
    input.focus.includes(g)
      ? total(g)
      : input.slots.reduce((sum, s) => {
          const c = s.credits[g] ?? 0;
          return c < 1 && hasFocusCredit(s)
            ? sum
            : sum + c * (sets[s.slot_id] ?? 0);
        }, 0);
  const lowerOnce = (
    g: VolumeGroup,
    floorTotal: number,
    focusToo = false,
    minCredit = 1,
    legsToo = false,
    compoundFirst = false,
  ): boolean => {
    const primary = input.slots
      .filter(
        (s) =>
          (legsToo || !s.leg) &&
          (s.credits[g] ?? 0) >= minCredit &&
          (focusToo || !hasFocusCredit(s)),
      )
      .sort(
        (a, b) =>
          (b.give_way ? 1 : 0) - (a.give_way ? 1 : 0) ||
          (compoundFirst
            ? // Main and secondary first; among the rest the last place first,
              // so the side delt place keeps more than the rear delt place.
              ROLE_ORDER[a.role] - ROLE_ORDER[b.role] ||
              input.slots.indexOf(b) - input.slots.indexOf(a)
            : -order(a, b)),
      );
    for (const s of primary) {
      const n = sets[s.slot_id] ?? 0;
      if (n <= fitFloor(s)) continue;
      if (total(g) - (s.credits[g] ?? 0) < floorTotal) continue;
      sets[s.slot_id] = n - 1;
      return true;
    }
    return false;
  };
  /** Last resort of the 20-cap: an accessory that trains the group falls out. */
  const dropAccessory = (g: VolumeGroup, notFocus = false): boolean => {
    const s = input.slots
      .filter(
        (x) =>
          x.role === "accessory" &&
          !(notFocus && hasFocusCredit(x)) &&
          (x.credits[g] ?? 0) > 0 &&
          (sets[x.slot_id] ?? 0) > 0,
      )
      .sort((a, b) => -order(a, b))[0];
    if (!s) return false;
    sets[s.slot_id] = 0;
    return true;
  };
  /**
   * 05.12.2026 (Kevin): under the cap of a group that is no focus, its own
   * compound place (shoulder press) goes first, never the isolation work
   * (side and rear delts): chest and rows already train the front delts.
   */
  const dropOwnCompound = (g: VolumeGroup): boolean => {
    const s = input.slots
      .filter(
        (x) =>
          x.role === "secondary" &&
          !x.leg &&
          !hasFocusCredit(x) &&
          (x.credits[g] ?? 0) >= 1 &&
          (sets[x.slot_id] ?? 0) > 0,
      )
      .sort((a, b) => -order(a, b))[0];
    if (!s) return false;
    sets[s.slot_id] = 0;
    return true;
  };
  const upper = (Object.keys(input.targets) as VolumeGroup[]).filter(
    (g) => !LEG_GROUPS.includes(g),
  );
  // U-b-8: legs never above 20 either (secondary credits of other slots count).
  for (const g of LEG_GROUPS) {
    const legSlots = input.slots
      .filter((s) => s.leg && (s.credits[g] ?? 0) >= 1)
      .sort((a, b) => -order(a, b));
    // Last resort: a main lift down to two sets (R-F23-03: 2–4 working sets).
    const capFloor = (x: FitSlot, deep: boolean) =>
      deep ? Math.min(fitFloor(x), SLOT_SETS_FLOOR) : fitFloor(x);
    for (const deep of [false, true])
      while (total(g) > WEEKLY_SETS_HARD_CAP_NO_WISH) {
        const s = legSlots.find(
          (x) => (sets[x.slot_id] ?? 0) > capFloor(x, deep),
        );
        if (!s) break;
        sets[s.slot_id]! -= 1;
      }
  }
  for (const g of upper) {
    // U-b-8: never above 20 weekly sets without a wish. Kevin 05.12.2026:
    // a chosen focus is that wish, so a focus group is not cut back here
    // (the shoulders' half credits from every press and row would otherwise
    // take sets from chest and back).
    const cap = input.focus.includes(g)
      ? WEEKLY_SETS_CAP_FOCUS
      : WEEKLY_SETS_HARD_CAP_NO_WISH;
    // A focus keeps its isolation work longest (lateral raise before the
    // overhead press gives way).
    const focusGroup = input.focus.includes(g);
    // Kevin 06.12.2026: over the cap by the real sum, the overhead press goes first.
    const fedByFocus = input.slots.some(
      (s) =>
        hasFocusCredit(s) && (s.credits[g] ?? 0) > 0 && (s.credits[g] ?? 0) < 1,
    );
    if (!focusGroup && fedByFocus) while (total(g) > cap && dropOwnCompound(g));
    while (
      capTotal(g) > cap &&
      (lowerOnce(g, 0, true, 1, false, focusGroup) ||
        // 05.12.2026: a group that is no focus gives up its own isolation
        // place before the half credits of the focus slots (rows, presses)
        // are cut: chest plus back would otherwise be cut to the floor by
        // the shoulders' cap.
        (!focusGroup && dropOwnCompound(g)) ||
        (!focusGroup && dropAccessory(g, true)) ||
        lowerOnce(g, 0, true, SHOULDER_HELP_SET_WEIGHT) ||
        // A hinge credits back as a primary muscle (lower_back): it gives way too.
        lowerOnce(g, 0, true, SHOULDER_HELP_SET_WEIGHT, true) ||
        dropAccessory(g))
    );
    if (input.focus.includes(g)) continue;
    const target = input.targets[g] ?? 0;
    while (total(g) > target && lowerOnce(g, target));
  }
  // OR-53 Nr. 8 (W2-09c): the median is over all other main groups as the
  // check counts it (R-F20-06, legs included); only the upper ones can give
  // way, and a leg focus makes them give way too (R-F20-03, R-F20-05).
  const others = upper.filter((g) => !input.focus.includes(g));
  const otherMain = (Object.keys(input.targets) as VolumeGroup[]).filter(
    (g) => !input.focus.includes(g),
  );
  for (const f of input.focus) {
    if (input.targets[f] === undefined || others.length === 0) continue;
    const margin = input.focus_margin[f] ?? 0;
    for (let guard = 0; guard < FOCUS_FIT_MAX_STEPS; guard += 1) {
      const median = medianOf(otherMain.map((g) => roundHalfUp(total(g))));
      if (roundHalfUp(total(f)) >= median + margin) break;
      // R-F20-03: the other groups give way evenly, each down to its F19 floor.
      const largest = [...others].sort((a, b) => total(b) - total(a));
      if (!largest.some((g) => lowerOnce(g, input.range_min[g] ?? 0))) break;
    }
  }
  return sets;
}
