/**
 * The one distance table between hard runs, long runs, easy runs, a race and
 * the leg load of a strength day (ARN-WP, W2-02; Handbuch 5.5, F50 Anhang A,
 * AB-39, AB-40, U-a-1, U-a-15, U-a-37, G-13, G-15, G-26, D-048). Pure, no I/O.
 *
 * Every cell of the Handbuch table is one row: exactly one rule code (or none)
 * and exactly one penalty (or none). The planner reads the rows as filters
 * (`planner: "never"`: a forbidden pair is never built, not 100 points) and as
 * penalties (hint pairs); the rules of the check read the same rows for their
 * codes (I-06). The old week planner asks `pairRule` too (`running/schedule.ts`).
 *
 * Distances count in calendar days of `workout_date_local`; the caller
 * computes the gap (Sunday borders on Monday, the week is cyclic). An unknown
 * leg load the day before counts as `heavy` (G-15). There is no time of day:
 * a run is either in the same session as the strength work (`same_session`)
 * or an own session on the same day.
 */
import {
  EASY_AFTER_HEAVY_MAX_MIN,
  EASY_AFTER_HEAVY_MAX_MIN_BEGINNER,
  HARD_AFTER_HEAVY_BEGINNER_PREF_DAYS,
  HARD_AFTER_HEAVY_MIN_DAYS,
  HARD_SPACING_DAYS,
  HEAVY_AFTER_LONG_BLOCK_MIN,
  PENALTY_HARD_BEFORE_HEAVY,
  PENALTY_HARD_BEFORE_HEAVY_RUNNING,
  PENALTY_HARD_X2_BEGINNER,
  PENALTY_HEAVY_AFTER_HEAVY,
  PENALTY_HEAVY_AFTER_LONG,
  PENALTY_PLYO_BEFORE_HARD,
} from "./constants.js";
import {
  spacingRoleOf,
  type RunClassInput,
  type RunSpacingRole,
} from "./run-classes.js";
import type {
  LegLoadLevel,
  PlanRuleCode,
  Priority,
  RuleClass,
} from "./types.js";

/** A strength day: its leg load, and whether a light day contains jumps. */
export interface LegsEntry {
  readonly kind: "legs";
  readonly level: LegLoadLevel;
  /** A light day with jumps (drill contacts from the warm-up do not count, E3-7). */
  readonly jumps: boolean;
}

/** A run, a race or a hard cardio unit (passed as a hard run). */
export interface RunEntry {
  readonly kind: "run";
  readonly role: RunSpacingRole;
  readonly race: boolean;
  /** Minutes; null = unknown. */
  readonly minutes: number | null;
}

export type SpacingEntry = LegsEntry | RunEntry;

/** An entry for a strength day. */
export const legsEntry = (level: LegLoadLevel, jumps = false): LegsEntry => ({
  kind: "legs",
  level,
  jumps,
});

/** An entry for a run (class and role from `run-classes.ts`). */
export const runEntry = (run: RunClassInput): RunEntry => ({
  kind: "run",
  role: spacingRoleOf(run),
  race: run.is_race === true,
  minutes: run.minutes ?? null,
});

/** The kinds of day a row talks about. */
type Side =
  | "heavy"
  | "light_jumps"
  | "light_or_none"
  | "legs_any"
  | "hard"
  | "race"
  | "long"
  | "easy";

/** What else must hold for a row to apply. */
type Condition =
  | "beginner_or_early_block"
  | "priority_not_running"
  | "priority_running"
  | "easy_over_cap"
  | "long_under_block_min"
  | "long_at_block_min";

/** What the planner does with a pair: build it never, shorten, or only score it. */
export type PlannerUse = "never" | "shorten" | "penalty" | "free";

/** One cell of the distance table. */
export interface SpacingRow {
  readonly id: string;
  /** The earlier day (A) and the later day (B). */
  readonly first: Side;
  readonly second: Side;
  /** Calendar days from A to B, both ends included. */
  readonly gap_min: number;
  readonly gap_max: number;
  /** Same session as the strength work, or an own session on the same day. */
  readonly session?: "same" | "split";
  readonly when?: Condition;
  /** The check code; null for a pair with only a penalty or without a finding. */
  readonly code: PlanRuleCode | null;
  /** Class of the finding; null without a code. */
  readonly rule_class: Extract<RuleClass, "overridable" | "hint"> | null;
  readonly planner: PlannerUse;
  /** Penalty points for a hint pair; null = none (forbidden or free). */
  readonly penalty: number | null;
}

const NEXT = 1;

/**
 * The table, in the order of the Handbuch (5.5). Race rows come first so that
 * `pairRule` gives them before the general hard rows.
 */
export const SPACING_TABLE: readonly SpacingRow[] = [
  // heavy -> race, strength day -> race
  {
    id: "heavy_race_next_day",
    first: "heavy",
    second: "race",
    gap_min: NEXT,
    gap_max: NEXT,
    code: "race_after_heavy_legs",
    rule_class: "hint",
    planner: "free",
    penalty: null,
  },
  {
    id: "strength_race_next_day",
    first: "legs_any",
    second: "race",
    gap_min: NEXT,
    gap_max: NEXT,
    code: "strength_day_before_race",
    rule_class: "hint",
    planner: "never",
    penalty: null,
  },
  // heavy -> hard run
  {
    id: "heavy_hard_same_session",
    first: "heavy",
    second: "hard",
    gap_min: 0,
    gap_max: 0,
    session: "same",
    code: "run_inside_heavy_leg_session",
    rule_class: "overridable",
    planner: "never",
    penalty: null,
  },
  {
    id: "heavy_hard_same_day",
    first: "heavy",
    second: "hard",
    gap_min: 0,
    gap_max: 0,
    session: "split",
    code: "hard_run_same_day_heavy_legs",
    rule_class: "overridable",
    planner: "never",
    penalty: null,
  },
  {
    id: "heavy_hard_next_day",
    first: "heavy",
    second: "hard",
    gap_min: NEXT,
    gap_max: HARD_AFTER_HEAVY_MIN_DAYS - 1,
    code: "hard_run_after_heavy_legs",
    rule_class: "overridable",
    planner: "never",
    penalty: null,
  },
  {
    // U-a-37: the beginner preference "first X+3" has a penalty, no code.
    id: "heavy_hard_beginner_x2",
    first: "heavy",
    second: "hard",
    gap_min: HARD_AFTER_HEAVY_MIN_DAYS,
    gap_max: HARD_AFTER_HEAVY_BEGINNER_PREF_DAYS - 1,
    when: "beginner_or_early_block",
    code: null,
    rule_class: null,
    planner: "penalty",
    penalty: PENALTY_HARD_X2_BEGINNER,
  },
  // hard run -> heavy
  {
    id: "hard_heavy_next_day",
    first: "hard",
    second: "heavy",
    gap_min: NEXT,
    gap_max: NEXT,
    when: "priority_not_running",
    code: "hard_run_before_heavy_legs",
    rule_class: "hint",
    planner: "penalty",
    penalty: PENALTY_HARD_BEFORE_HEAVY,
  },
  {
    // R-F50-04: with running first, hard days are bundled; no finding, 0 points.
    id: "hard_heavy_next_day_running",
    first: "hard",
    second: "heavy",
    gap_min: NEXT,
    gap_max: NEXT,
    when: "priority_running",
    code: null,
    rule_class: null,
    planner: "free",
    penalty: PENALTY_HARD_BEFORE_HEAVY_RUNNING,
  },
  // heavy <-> long run
  {
    id: "heavy_long_same_day",
    first: "heavy",
    second: "long",
    gap_min: 0,
    gap_max: 0,
    code: "long_run_next_to_heavy_legs",
    rule_class: "overridable",
    planner: "never",
    penalty: null,
  },
  {
    id: "heavy_long_next_day",
    first: "heavy",
    second: "long",
    gap_min: NEXT,
    gap_max: NEXT,
    code: "long_run_next_to_heavy_legs",
    rule_class: "overridable",
    planner: "never",
    penalty: null,
  },
  {
    id: "long_heavy_next_day_short",
    first: "long",
    second: "heavy",
    gap_min: NEXT,
    gap_max: NEXT,
    when: "long_under_block_min",
    code: "long_run_before_heavy_legs",
    rule_class: "hint",
    planner: "penalty",
    penalty: PENALTY_HEAVY_AFTER_LONG,
  },
  {
    id: "long_heavy_next_day_block",
    first: "long",
    second: "heavy",
    gap_min: NEXT,
    gap_max: NEXT,
    when: "long_at_block_min",
    code: "long_run_next_to_heavy_legs",
    rule_class: "overridable",
    planner: "never",
    penalty: null,
  },
  // hard <-> hard, hard <-> long
  {
    id: "hard_hard_close",
    first: "hard",
    second: "hard",
    gap_min: 0,
    gap_max: HARD_SPACING_DAYS - 1,
    code: "hard_runs_too_close",
    rule_class: "overridable",
    planner: "never",
    penalty: null,
  },
  {
    id: "hard_long_next_day",
    first: "hard",
    second: "long",
    gap_min: NEXT,
    gap_max: NEXT,
    code: "hard_run_next_to_long_run",
    rule_class: "overridable",
    planner: "never",
    penalty: null,
  },
  {
    id: "long_hard_next_day",
    first: "long",
    second: "hard",
    gap_min: NEXT,
    gap_max: NEXT,
    code: "hard_run_next_to_long_run",
    rule_class: "overridable",
    planner: "never",
    penalty: null,
  },
  // heavy -> easy run
  {
    id: "heavy_easy_same_session",
    first: "heavy",
    second: "easy",
    gap_min: 0,
    gap_max: 0,
    session: "same",
    code: "run_inside_heavy_leg_session",
    rule_class: "overridable",
    planner: "never",
    penalty: null,
  },
  {
    id: "heavy_easy_same_day",
    first: "heavy",
    second: "easy",
    gap_min: 0,
    gap_max: 0,
    session: "split",
    code: "easy_run_same_day_heavy_legs",
    rule_class: "hint",
    planner: "never",
    penalty: null,
  },
  {
    id: "heavy_easy_next_day_too_long",
    first: "heavy",
    second: "easy",
    gap_min: NEXT,
    gap_max: NEXT,
    when: "easy_over_cap",
    code: "easy_run_after_heavy_too_long",
    rule_class: "hint",
    planner: "shorten",
    penalty: null,
  },
  // heavy -> heavy (G-26: only X+1)
  {
    id: "heavy_heavy_next_day",
    first: "heavy",
    second: "heavy",
    gap_min: NEXT,
    gap_max: NEXT,
    code: "heavy_legs_back_to_back",
    rule_class: "hint",
    planner: "penalty",
    penalty: PENALTY_HEAVY_AFTER_HEAVY,
  },
  // light day with jumps -> hard or long run
  {
    id: "jumps_hard_next_day",
    first: "light_jumps",
    second: "hard",
    gap_min: NEXT,
    gap_max: NEXT,
    code: "plyo_before_hard_run",
    rule_class: "hint",
    planner: "penalty",
    penalty: PENALTY_PLYO_BEFORE_HARD,
  },
  {
    id: "jumps_long_next_day",
    first: "light_jumps",
    second: "long",
    gap_min: NEXT,
    gap_max: NEXT,
    code: "plyo_before_hard_run",
    rule_class: "hint",
    planner: "penalty",
    penalty: PENALTY_PLYO_BEFORE_HARD,
  },
  // light or none -> run on the same day
  {
    id: "light_hard_same_session",
    first: "light_or_none",
    second: "hard",
    gap_min: 0,
    gap_max: 0,
    session: "same",
    code: "hard_run_in_combine",
    rule_class: "overridable",
    planner: "never",
    penalty: null,
  },
  {
    // Allowed: an easy run right after the strength work (combine).
    id: "light_easy_same_session",
    first: "light_or_none",
    second: "easy",
    gap_min: 0,
    gap_max: 0,
    session: "same",
    code: null,
    rule_class: null,
    planner: "free",
    penalty: null,
  },
];

/** Planner context of the conditions. */
export interface SpacingContext {
  readonly priority: Priority;
  /** Strength level beginner, or `leg_block_week <= 2` (R-F50-02, F51). */
  readonly beginner_or_early_block: boolean;
}

/** Two days to compare: A is the earlier one, B the later (or the same day). */
export interface SpacingPair {
  readonly first: SpacingEntry;
  readonly second: SpacingEntry;
  /** Calendar days from A to B; 0 = same day. */
  readonly gap: number;
  /** Run in the same session as the strength work (`after_strength`). */
  readonly same_session?: boolean;
}

export const DEFAULT_SPACING_CONTEXT: SpacingContext = {
  priority: "balanced",
  beginner_or_early_block: false,
};

/** Minutes above which an easy run after heavy legs is too long (F51). */
export const easyAfterHeavyCapMin = (beginnerOrEarlyBlock: boolean): number =>
  beginnerOrEarlyBlock
    ? EASY_AFTER_HEAVY_MAX_MIN_BEGINNER
    : EASY_AFTER_HEAVY_MAX_MIN;

function onSide(entry: SpacingEntry, side: Side): boolean {
  if (entry.kind === "legs") {
    switch (side) {
      case "heavy":
        return entry.level === "heavy";
      case "light_jumps":
        return entry.level === "light" && entry.jumps;
      case "light_or_none":
        return entry.level === "light" || entry.level === "none";
      case "legs_any":
        return true;
      default:
        return false;
    }
  }
  switch (side) {
    case "hard":
      return entry.role === "hard";
    case "race":
      return entry.race;
    case "long":
      return entry.role === "long";
    case "easy":
      return entry.role === "easy";
    default:
      return false;
  }
}

function holds(
  condition: Condition | undefined,
  pair: SpacingPair,
  ctx: SpacingContext,
): boolean {
  switch (condition) {
    case undefined:
      return true;
    case "beginner_or_early_block":
      return ctx.beginner_or_early_block;
    case "priority_not_running":
      return ctx.priority !== "running";
    case "priority_running":
      return ctx.priority === "running";
    case "easy_over_cap": {
      const minutes = pair.second.kind === "run" ? pair.second.minutes : null;
      // Unknown minutes count as too long: a hint, and the planner shortens.
      return (
        minutes === null ||
        minutes > easyAfterHeavyCapMin(ctx.beginner_or_early_block)
      );
    }
    case "long_under_block_min": {
      const minutes = pair.first.kind === "run" ? pair.first.minutes : null;
      return minutes !== null && minutes < HEAVY_AFTER_LONG_BLOCK_MIN;
    }
    case "long_at_block_min": {
      const minutes = pair.first.kind === "run" ? pair.first.minutes : null;
      // Unknown minutes take the stricter row.
      return minutes === null || minutes >= HEAVY_AFTER_LONG_BLOCK_MIN;
    }
  }
}

const matches = (
  row: SpacingRow,
  pair: SpacingPair,
  ctx: SpacingContext,
): boolean =>
  pair.gap >= row.gap_min &&
  pair.gap <= row.gap_max &&
  (row.session === undefined ||
    row.session === (pair.same_session === true ? "same" : "split")) &&
  onSide(pair.first, row.first) &&
  onSide(pair.second, row.second) &&
  holds(row.when, pair, ctx);

/**
 * Every row of the table that the pair triggers, in table order. On the same
 * day (gap 0) the entries have no order, so both orders are tried.
 */
export function pairRules(
  pair: SpacingPair,
  ctx: SpacingContext = DEFAULT_SPACING_CONTEXT,
): SpacingRow[] {
  const found = SPACING_TABLE.filter((row) => matches(row, pair, ctx));
  if (pair.gap !== 0) return found;
  const turned = SPACING_TABLE.filter(
    (row) =>
      !found.includes(row) &&
      matches(row, { ...pair, first: pair.second, second: pair.first }, ctx),
  );
  return [...found, ...turned];
}

/** The first row the pair triggers, or null (A1 2.1 `spacing.pairRule`). */
export const pairRule = (
  pair: SpacingPair,
  ctx: SpacingContext = DEFAULT_SPACING_CONTEXT,
): SpacingRow | null => pairRules(pair, ctx)[0] ?? null;

/** Penalty points of a row (0 for none). */
export const penaltyOf = (row: SpacingRow): number => row.penalty ?? 0;

/** Does the planner never build this pair (a filter, not 100 points)? */
export const isForbiddenForPlanner = (row: SpacingRow): boolean =>
  row.planner === "never";

/** Sum of the penalty points of every row the pair triggers (hint pairs only). */
export function pairPenalty(
  pair: SpacingPair,
  ctx: SpacingContext = DEFAULT_SPACING_CONTEXT,
): number {
  return pairRules(pair, ctx).reduce((sum, row) => sum + penaltyOf(row), 0);
}
