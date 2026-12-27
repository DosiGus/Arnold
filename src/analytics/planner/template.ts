/**
 * The week template (ARN-WP, W2-06; Handbuch 4.3 with "Festlegungen zu 4.3",
 * F1–F18, F83, F98, F99, F104, F107; E6 2.1, 2.2, G-20, U-b-34; AB-12 to
 * AB-16, AB-60; OR-27, OR-36, OR-38).
 *
 * `planTemplate(profile, mode, catalog)` decides the status (`ok`,
 * `needs_input`, `conflict` with options), the priority with the fallback rule
 * (U-a-45), the strength and run sessions per week (F9, F14, F104), the split
 * (F15–F17, U-a-46), the leg load per strength day (F16, F83, G-20), and the
 * weekdays by a search over all assignments: forbidden pairs of the distance
 * table are filters, hint pairs are penalty points (`spacing.ts`, U-a-15).
 * Without any assignment it walks the downgrade chain (AB-40) and only then
 * drops a unit of the secondary module. Cardio days (`kind: cardio`, AB-60)
 * count as training days and are placed like runs of the same intensity.
 * The building blocks of W2-03 to W2-05 get their inputs here (OR-27).
 *
 * Content of the profile never throws (Festlegung Nr. 1): it ends in
 * `needs_input` or `conflict`. Only a broken invariant throws
 * `PlannerInputError` (`own_plan` or mode `analysis`).
 * Pure and deterministic: no I/O, no clock, no randomness.
 */
import { isLongBreak } from "./jump-rules.js";
import {
  fixedDaysLeaveNoRestDay,
  NEEDS_REST_DAY_DE,
} from "../../shared/weekdays.js";
import {
  BEGINNER_MAX_RUNS,
  BEGINNER_MAX_RUNS_NO_RECENT,
  BEGINNER_MAX_STRENGTH_DAYS_DEFAULT,
  DECISION_TEXT_MAX,
  DECISIONS_PRIORITY1_MAX,
  EXTRA_MAX_DAYS,
  FAT_LOSS_MIN_STRENGTH_SESSIONS,
  HEAVY_DAYS_MAX_WITH_RUNS,
  HEAVY_DAYS_MAX_WITH_RUNS_RUNNING,
  LAST_TRAINING_TO_STAGE,
  MAX_DAYS_IN_ROW_HINT,
  MAX_DAYS_IN_ROW_HINT_BEGINNER,
  MAX_HARD_UNITS_WEEK,
  MIN_AGE_YEARS,
  BONUS_HEAVY_DAY_RUNNING_PRIORITY,
  PENALTY_LONG_RUN_WEEKDAY_MISSED,
  PENALTY_RUN_WEEKDAY_MISSED,
  PENALTY_RUNS_BACK_TO_BACK,
  PENALTY_RUN_NEXT_TO_HEAVY,
  PENALTY_SAME_SESSION_BACK_TO_BACK,
  LEG_DAY_CAP_LIGHT,
  LEG_MUSCLES,
  RUNNER_STRENGTH_MIN,
  ARM_SETS_BEGINNER_MAX,
  SMALL_SETS_BEGINNER_MAX,
  ARM_MUSCLE_DIRECT_SETS_MAX,
  BALANCE_MAX_BUILDS,
  EXERCISES_PER_SESSION_MAX,
  DELT_FREE_TIME_SETS,
  HAMSTRING_MIN_SETS,
  CALF_SETS_PER_WEEK,
  CORE_SETS_PER_WEEK,
  CORE_SETS_PER_WEEK_BEGINNER,
  FILL_FROM_RATIO,
  FULL_WEEK_MAX_DAYS,
  FILL_MAX_ROUNDS,
  TIME_PLANNER_TARGET,
  SETS_BELOW_MINIMUM_HINT,
  SHORT_SESSION_MAX_MIN,
  SHORT_SESSION_MAX_RATIO,
  SESSION_WORKING_SETS_MAX,
  SLOT_SETS_FLOOR,
  RUNNER_GIVE_SET_FROM_MIN,
  RUNNER_PLACE_SETS,
  TIME_OVERRIDABLE_ABOVE,
  FOCUS_MARGIN_SETS,
  roundHalfUp,
  WEEKLY_SETS_HARD_CAP_NO_WISH,
  WEEKLY_SETS_CAP_FOCUS,
} from "./constants.js";
import { protectedAreasOf } from "./candidates.js";
import { traitsOf } from "./exercise-traits.js";
import {
  balanceMovesFor,
  balanceNeedsOf,
  hamstringMovesFor,
  hamstringSets,
  nextBalanceNeed,
  openSmallNeeds,
  smallMovesFor,
  nextFreeDeltStep,
  type BalanceKind,
  type BalanceSession,
} from "./template-balance.js";
import { fractionalSets, legSetsOf } from "./set-count.js";
import { isLegDemandingRun } from "./run-classes.js";
import {
  easyAfterHeavyCapMin,
  isForbiddenForPlanner,
  legsEntry,
  pairRules,
  penaltyOf,
  runEntry,
  type SpacingContext,
  type SpacingEntry,
} from "./spacing.js";
import {
  nextFill,
  type FillLimits,
  type FillSession,
} from "./template-fill.js";
import {
  isShinPlace,
  jumpBlockOf,
  runnerMovesFor,
  runnerNeedsOf,
  servesOf,
  type RunnerNeed,
  type RunnerPlace,
  type RunnerWeekView,
} from "./template-runner.js";
import {
  longShareMax,
  ownRunBudget,
  runLengthLevelOf,
  needsRunWalk,
  planTemplateCardio,
  planTemplateRuns,
  runFocusOf,
  type RaceDistance,
  type TemplateRuns,
} from "./template-runs.js";
import {
  adjacentSupersets,
  distinctSessionNames,
  guardedCandidates,
  structuralFrequencyGaps,
  mobilitySlots,
  pickTemplate,
  sessionSlots,
  type SessionSlotsInput,
  type SessionSlotsResult,
} from "./template-slots.js";
import {
  FOCUS_MUSCLES,
  capToSessions,
  distributeLegSets,
  fitWeekSets,
  focusMarginOf,
  medianOf,
  templateVolume,
  withPlannedTarget,
  type FitSlot,
} from "./template-volume.js";
import type {
  CardioSlot,
  DecisionReason,
  FeasibilityCode,
  IsoWeekday,
  LegLoadLevel,
  Level,
  MobilitySlot,
  Pattern,
  Place,
  PlannerExercise,
  PlannerMode,
  PlannerProfile,
  PlannerProfilePatch,
  PlanRuleCode,
  Priority,
  PriorityReason,
  RunPlacement,
  RunSlot,
  SessionSlot,
  SessionTemplate,
  SessionTemplateKey,
  StrengthRunnerSlotType,
  TemplateDay,
  VolumeGroup,
  WeekTemplate,
} from "./types.js";
import { PLANNER_VERSION } from "./version.js";

/** A broken invariant of the planner call (Festlegung 4.3 Nr. 1); the server makes it PLANNER_FAILED. */
export class PlannerInputError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "PlannerInputError";
  }
}

type Notice = WeekTemplate["notices"][number];
type Decision = WeekTemplate["decisions"][number];
type Assumption = WeekTemplate["assumptions"][number];

const WEEK: readonly IsoWeekday[] = [1, 2, 3, 4, 5, 6, 7];
const SATURDAY: IsoWeekday = 6;
const SUNDAY: IsoWeekday = 7;

/**
 * Race distance classes by kilometres (run contract: 5 km, 10 km, half
 * marathon). Above the half marathon the plan is blocked
 * (`race_beyond_half_marathon`, hard). Not a tunable constant.
 */
const HALF_MARATHON_KM = 21.1;
/** R-F70-04: sessions a beginner trains every main group in (from 3 strength sessions on). */
const BEGINNER_GROUP_FREQUENCY = 2;
const raceDistanceOf = (km: number | null): RaceDistance | null =>
  km === null ? null : km <= 5 ? "5k" : km <= 10 ? "10k" : "half_marathon";

/* ------------------------------------------------------------ F9 patterns */

/**
 * Standard patterns Mo–So of F9 (test cases of the F11 search). Codes:
 * Kh/Kl/K0 strength, Lh/Le/Llang run, "+Le" combined run, "+Kr"
 * runner_strength, R rest. Index [days][priority].
 */
const F9_PATTERNS: Readonly<
  Record<number, Readonly<Record<Priority, readonly string[]>>>
> = {
  2: {
    strength: ["Kh", "R", "R", "Kl+Le", "R", "R", "R"],
    running: ["Kh", "R", "R", "Le", "R", "R", "R"],
    balanced: ["Kh", "R", "R", "Le", "R", "R", "R"],
  },
  3: {
    strength: ["Kh", "R", "Le", "R", "Kl", "R", "R"],
    running: ["Lh", "R", "Kh", "R", "R", "Le", "R"],
    balanced: ["Kh", "R", "Le", "R", "Kl", "R", "R"],
  },
  4: {
    strength: ["Kh", "R", "Kl", "R", "Kh", "R", "Le"],
    running: ["Lh", "Kh", "R", "Le+Kr", "R", "Llang", "R"],
    balanced: ["Kh", "Le", "R", "Kl", "Lh", "R", "R"],
  },
  5: {
    strength: ["Kh", "Le", "Kl", "Lh", "R", "Kh", "R"],
    running: ["Lh", "Kh", "Le", "R", "Kl", "Llang", "R"],
    balanced: ["Kh", "Le", "Kl", "Lh", "R", "Kh", "R"],
  },
  6: {
    strength: ["Kh", "K0", "Lh", "R", "Kh", "K0", "Le"],
    running: ["Le", "Lh", "Kh", "R", "Lh", "Kl", "Llang"],
    balanced: ["Kh", "Le", "Lh", "R", "Kl", "Llang", "Kl"],
  },
};

/** F9 table: strength and run sessions per total days and priority. */
const F9_COUNTS: Readonly<
  Record<number, Readonly<Record<Priority, readonly [number, number]>>>
> = {
  2: { strength: [2, 1], running: [1, 1], balanced: [1, 1] },
  3: { strength: [2, 1], running: [1, 2], balanced: [2, 1] },
  4: { strength: [3, 1], running: [1, 3], balanced: [2, 2] },
  5: { strength: [3, 2], running: [2, 3], balanced: [3, 2] },
  6: { strength: [4, 2], running: [2, 4], balanced: [3, 3] },
};

/** Spread of n training days on a free week (G-14, the `SPREAD` rows of plan-insights). */
const SPREAD: readonly (readonly IsoWeekday[])[] = [
  [],
  [1],
  [1, 4],
  [1, 3, 5],
  [1, 2, 4, 5],
  [1, 2, 4, 5, 6],
  [1, 2, 3, 4, 5, 6],
  [1, 2, 3, 4, 5, 6, 7],
];

/**
 * The even pick of `count` days out of `chosen`: `strengthDaysOf` of
 * plan-insights (G-14), reimplemented (the planner may not import it).
 */
function evenPick(chosen: readonly IsoWeekday[], count: number): IsoWeekday[] {
  return Array.from(
    { length: count },
    (_, i) => chosen[Math.floor((i * chosen.length) / count)]!,
  );
}

/** Longest run of consecutive days per weekday bit mask (bit d-1 = day d). */
const CHAIN_BY_MASK: readonly number[] = Array.from(
  { length: 128 },
  (_, mask) => {
    if (mask === 127) return 7;
    let best = 0;
    for (let start = 0; start < 7; start++) {
      let n = 0;
      while (n < 7 && (mask >> ((start + n) % 7)) & 1) n++;
      best = Math.max(best, n);
    }
    return best;
  },
);

/** Longest run of consecutive training days, the week read as a circle (as the check reads it, U-a-17). */
function longestDayChain(days: Iterable<IsoWeekday>): number {
  let mask = 0;
  for (const d of days) mask |= 1 << (d - 1);
  return CHAIN_BY_MASK[mask]!;
}

/**
 * The spread over fixed weekdays (G-14). OR-67 W2-09f (l), R-F10-04, U-a-17:
 * among all choices of `count` days the one with the shortest longest chain,
 * so no avoidable chain of four or five days in a row; ties go to the even
 * pick of plan-insights (most days in common), then to earlier days.
 */
function spreadOver(
  chosen: readonly IsoWeekday[],
  count: number,
): IsoWeekday[] {
  if (count <= 0 || chosen.length < count) return [...chosen];
  const even = evenPick(chosen, count);
  let best: { days: IsoWeekday[]; key: number[] } | null = null;
  const pick = (from: number, days: IsoWeekday[]) => {
    if (days.length === count) {
      const key = [
        longestDayChain(days),
        -days.filter((d) => even.includes(d)).length,
        ...days,
      ];
      if (best === null || compareKeys(key, best.key) < 0)
        best = { days: [...days], key };
      return;
    }
    for (let i = from; i < chosen.length; i++)
      pick(i + 1, [...days, chosen[i]!]);
  };
  pick(0, []);
  return best === null ? even : (best as { days: IsoWeekday[] }).days;
}

/* ------------------------------------------------------------ normalising */

const sortedUnique = <T extends string | number>(values: readonly T[]): T[] =>
  [...new Set(values)].sort((a, b) =>
    typeof a === "number" && typeof b === "number"
      ? a - b
      : String(a) < String(b)
        ? -1
        : String(a) > String(b)
          ? 1
          : 0,
  );

/**
 * Sorts the set fields before planning (Festlegung 4.3 Nr. 4); keeps the
 * order of `secondary_goals` and `mobility.stiff_areas`.
 */
export function normalizedProfile(profile: PlannerProfile): PlannerProfile {
  return {
    ...profile,
    training_days:
      profile.training_days === null
        ? null
        : sortedUnique(profile.training_days),
    equipment: sortedUnique(profile.equipment),
    focus_muscle_groups: sortedUnique(profile.focus_muscle_groups),
    preferred_exercise_ids: sortedUnique(profile.preferred_exercise_ids),
    avoided_exercise_ids: sortedUnique(profile.avoided_exercise_ids),
    protect_areas: sortedUnique(profile.protect_areas),
    protect_areas_temp: sortedUnique(profile.protect_areas_temp),
    mobility:
      profile.mobility === null
        ? null
        : {
            ...profile.mobility,
            morning_weekdays:
              profile.mobility.morning_weekdays === null
                ? null
                : sortedUnique(profile.mobility.morning_weekdays),
          },
  };
}

/* ------------------------------------------------------------ priority */

const STRENGTH_GOALS = new Set(["muscle_gain", "strength"]);

/**
 * Priority (F2, R-F2-01 to -07, R-F2-12) with the fallback rule of U-a-45.
 * The table rows cover every goal with both modules; the fallback stays for
 * completeness.
 */
export function priorityOf(profile: PlannerProfile): {
  priority: Priority;
  reason: PriorityReason;
} {
  const { strength, running } = profile.modules;
  if (strength && !running)
    return { priority: "strength", reason: "single_module_strength" };
  if (running && !strength)
    return { priority: "running", reason: "single_module_running" };
  if (profile.priority_override !== null)
    return { priority: profile.priority_override, reason: "user_override" };
  const race = profile.run?.race_distance_km != null;
  const goal = profile.primary_goal;
  if (STRENGTH_GOALS.has(goal))
    return race
      ? { priority: "balanced", reason: "goal_strength_with_race" }
      : { priority: "strength", reason: "goal_strength_no_race" };
  if (goal === "endurance_running")
    return profile.secondary_goals.some((g) => STRENGTH_GOALS.has(g))
      ? { priority: "balanced", reason: "goal_running_with_strength" }
      : { priority: "running", reason: "goal_running_alone" };
  return race
    ? { priority: "running", reason: "goal_general_both_race" }
    : { priority: "balanced", reason: "goal_general_both_no_race" };
}

/* ------------------------------------------------------------ units */

type Family = "full" | "upper" | "lower" | "push" | "pull" | "legs";

interface StrengthUnit {
  family: Family;
  leg: LegLoadLevel;
}

interface UnitSet {
  strength: StrengthUnit[];
  /** Own-day runs (placement own_day). */
  runs: RunSlot[];
  /** Runs after a strength session (combine). */
  combined: RunSlot[];
  runner: boolean;
  cardio: CardioSlot[];
}

interface Block {
  type: "strength" | "run" | "cardio";
  family: Family | null;
  leg: LegLoadLevel;
  runs: RunSlot[];
  runner: boolean;
  cardio: CardioSlot | null;
  code: string;
  rank: number;
  sig: string;
}

/** F11-04 (3): K-h, L-lang, L-h, K-l, K-0, L-e; cardio after its run class. */
const RANK: Readonly<Record<string, number>> = {
  Kh: 0,
  Llang: 1,
  Lh: 2,
  Ch: 2.5,
  Kl: 3,
  K0: 4,
  Le: 5,
  Ce: 6,
};

const legCode = (leg: LegLoadLevel) =>
  leg === "heavy" ? "Kh" : leg === "light" ? "Kl" : "K0";
const runCode = (run: RunSlot) =>
  run.counts_as_hard ? "Lh" : run.long ? "Llang" : "Le";

function blocksOf(units: UnitSet): { blocks: Block[]; dropped: number } {
  const strength: Block[] = units.strength.map((u) => ({
    type: "strength",
    family: u.family,
    leg: u.leg,
    runs: [],
    runner: false,
    cardio: null,
    code: legCode(u.leg),
    rank: RANK[legCode(u.leg)]!,
    sig: "",
  }));
  // R-F104-02: combined runs on K-0, then K-l; never behind heavy legs (F50).
  const hosts = [
    ...strength.filter((b) => b.leg === "none"),
    ...strength.filter((b) => b.leg === "light"),
  ];
  let dropped = 0;
  units.combined.forEach((run, i) => {
    const host = hosts[i];
    if (host === undefined) dropped += 1;
    else {
      host.runs.push(run);
      host.code += "+Le";
    }
  });
  const ordered = [
    ...strength.filter((b) => b.runs.length === 0),
    ...strength.filter((b) => b.runs.length > 0),
  ];
  const runs: Block[] = units.runs.map((run) => ({
    type: "run",
    family: null,
    leg: "none",
    runs: [run],
    runner: false,
    cardio: null,
    code: runCode(run),
    rank: RANK[runCode(run)]!,
    sig: "",
  }));
  if (units.runner) {
    const host = runs.find((b) => b.code === "Le");
    if (host) {
      host.runner = true;
      host.code = "Le+Kr";
    }
  }
  const cardio: Block[] = units.cardio.map((c) => ({
    type: "cardio",
    family: null,
    leg: "none",
    runs: [],
    runner: false,
    cardio: c,
    code: c.counts_as_hard ? "Ch" : "Ce",
    rank: RANK[c.counts_as_hard ? "Ch" : "Ce"]!,
    sig: "",
  }));
  const blocks = [...ordered, ...runs, ...cardio];
  for (const b of blocks)
    b.sig = `${b.type}|${b.family}|${b.code}|${b.runs
      .map((r) => `${r.run_type}:${r.minutes_max}`)
      .join(",")}|${b.cardio?.minutes ?? ""}`;
  return { blocks, dropped };
}

function entriesOf(block: Block): SpacingEntry[] {
  const out: SpacingEntry[] = [];
  if (block.type === "strength") out.push(legsEntry(block.leg));
  if (block.runner) out.push(legsEntry("light"));
  for (const r of block.runs)
    out.push(
      runEntry({
        run_type: r.run_type as Parameters<typeof runEntry>[0]["run_type"],
        minutes: r.minutes_max,
      }),
    );
  if (block.cardio)
    out.push({
      kind: "run",
      role: block.cardio.counts_as_hard ? "hard" : "easy",
      race: false,
      minutes: block.cardio.minutes,
    });
  return out;
}

/* ------------------------------------------------------------ search */

interface SearchContext {
  allowed: IsoWeekday[];
  spacing: SpacingContext;
  pattern: readonly string[] | null;
  spread: ReadonlySet<IsoWeekday>;
  gymDays: ReadonlySet<IsoWeekday> | null;
  /** Stresstest 2: only these days carry strength and cardio; null = all allowed. */
  strengthDays: ReadonlySet<IsoWeekday> | null;
  longWeekday: IsoWeekday | null;
  /** The user's running weekdays (05.12.2026); null = free. */
  runWeekdays: ReadonlySet<IsoWeekday> | null;
  /** W2-09f (l): a beginner (strength or run), for the chain hint of U-a-17. */
  beginner: boolean;
  /**
   * Last resort (owner, 22.12.2026): a week the user's numbers leave no
   * clean place for keeps every unit; a distance the planner otherwise never
   * builds costs `PENALTY_UNAVOIDABLE`, so as few as possible remain. The
   * user's named running days weigh more than any distance here.
   */
  relaxed?: boolean;
}

interface Placement {
  days: IsoWeekday[];
  penalty: number;
  key: number[];
}

/**
 * OR-72 Nr. 1 (W2-09g): soft cost of a chain of days the check names
 * (U-a-17), below the leg-recovery penalties of spacing.ts (heavy after
 * heavy 50, hard before heavy 20, heavy after long 20), so leg recovery
 * keeps the upper hand.
 */
export const PENALTY_AVOIDABLE_CHAIN = 15;

const DAYS_OF_A_YEAR = 365;

/** Above every soft cost together: a broken distance is the last choice. */
const PENALTY_UNAVOIDABLE = 10_000;
const PENALTY_NAMED_DAY_MISSED = 1_000_000;

/**
 * Cost of a placement's chain of days (OR-67 W2-09f l, OR-72 Nr. 1,
 * R-F10-04, U-a-17): `PENALTY_AVOIDABLE_CHAIN` where the check would name
 * it (four days in a row for a beginner on up to four days, five on up to
 * five), else 0. The search only pays it where a cheaper choice is missing.
 */
export function chainCostOf(
  days: readonly IsoWeekday[],
  beginner: boolean,
): number {
  const n = days.length;
  if (n > MAX_DAYS_IN_ROW_HINT) return 0;
  const chain = longestDayChain(days);
  return (beginner &&
    n <= MAX_DAYS_IN_ROW_HINT_BEGINNER &&
    chain >= MAX_DAYS_IN_ROW_HINT_BEGINNER) ||
    chain >= MAX_DAYS_IN_ROW_HINT
    ? PENALTY_AVOIDABLE_CHAIN
    : 0;
}

const weekend = (day: IsoWeekday) => day === SATURDAY || day === SUNDAY;

const gapOf = (from: IsoWeekday, to: IsoWeekday) => (to - from + 7) % 7;

/** Cost of block a on its day and block b `gap` days later (both directions are asked separately). */
function pairCost(
  a: Block,
  b: Block,
  gap: number,
  ctx: SpacingContext,
  relaxed: boolean,
): number | null {
  let penalty = 0;
  for (const first of entriesOf(a))
    for (const second of entriesOf(b))
      for (const row of pairRules({ first, second, gap }, ctx)) {
        if (isForbiddenForPlanner(row)) {
          if (!relaxed) return null;
          penalty += PENALTY_UNAVOIDABLE;
        }
        penalty += penaltyOf(row);
      }
  if (gap === 1) {
    // R-F96-02: run-walk never on consecutive days.
    const walk = (x: Block) => x.runs.some((r) => r.run_type === "run_walk");
    if (walk(a) && walk(b)) {
      if (!relaxed) return null;
      penalty += PENALTY_UNAVOIDABLE;
    }
    // F11: the same strength session on two consecutive days.
    // Same template: family and leg class (fb_a and fb_light differ).
    if (
      a.family !== null &&
      a.family === b.family &&
      (a.leg === "heavy") === (b.leg === "heavy")
    )
      penalty += PENALTY_SAME_SESSION_BACK_TO_BACK;
  }
  return penalty;
}

function patternMatches(cell: string, code: string | null): boolean {
  if (cell === "R") return code === null;
  if (code === null) return false;
  if (cell === code) return true;
  // L-h only as far as max_hard_runs allows, L-lang only from 3 runs (F9).
  if (cell === "Lh" || cell === "Llang") return code === "Le";
  if (cell === "Kh") return code === "Kl";
  return false;
}

function compareKeys(a: readonly number[], b: readonly number[]): number {
  for (let i = 0; i < Math.min(a.length, b.length); i++)
    if (a[i] !== b[i]) return a[i]! - b[i]!;
  return a.length - b.length;
}

/**
 * All assignments of the blocks to distinct allowed days (R-F11-01): pairs
 * the planner never builds are filters; the rest is scored. Ties: F9 pattern,
 * F107 heavy days on gym days, spread (G-14), earlier days, block order,
 * type order (R-F11-04).
 */
function search(blocks: Block[], ctx: SearchContext): Placement | null {
  const n = blocks.length;
  if (n === 0) return { days: [], penalty: 0, key: [0] };
  if (n > ctx.allowed.length) return null;
  const cost: (number | null)[][][] = blocks.map((a) =>
    blocks.map((b) =>
      [0, 1, 2, 3, 4, 5, 6].map((g) =>
        a === b || g === 0
          ? 0
          : pairCost(a, b, g, ctx.spacing, ctx.relaxed === true),
      ),
    ),
  );
  const own: number[][] = blocks.map((b) =>
    WEEK.map((day) => {
      // Kevin 05.12.2026: runs go on the user's running weekdays; so do the
      // strength sessions that carry a combined run (stresstest 21).
      const runDay =
        b.runs.length > 0 &&
        ctx.runWeekdays !== null &&
        !ctx.runWeekdays.has(day)
          ? ctx.relaxed === true
            ? PENALTY_NAMED_DAY_MISSED
            : PENALTY_RUN_WEEKDAY_MISSED
          : 0;
      if (!b.runs.some((r) => r.long)) return runDay;
      if (ctx.longWeekday !== null)
        return (
          runDay +
          (day === ctx.longWeekday ? 0 : PENALTY_LONG_RUN_WEEKDAY_MISSED)
        );
      // R-F11-02: Saturday, then Sunday; also among the user's running days
      // when one of them is at the weekend.
      if (ctx.runWeekdays !== null)
        return (
          runDay +
          (weekend(day) || ![...ctx.runWeekdays].some(weekend)
            ? 0
            : PENALTY_LONG_RUN_WEEKDAY_MISSED)
        );
      return weekend(day) ? 0 : PENALTY_LONG_RUN_WEEKDAY_MISSED;
    }),
  );
  let best: Placement | null = null;
  const days: IsoWeekday[] = new Array<IsoWeekday>(n);
  const used = new Set<IsoWeekday>();

  const leaf = (penalty: number) => {
    const byDay = new Map<IsoWeekday, number>();
    days.forEach((d, i) => byDay.set(d, i));
    let patternMiss = 0;
    if (ctx.pattern)
      for (const day of WEEK) {
        const i = byDay.get(day);
        if (
          !patternMatches(
            ctx.pattern[day - 1]!,
            i === undefined ? null : blocks[i]!.code,
          )
        )
          patternMiss += 1;
      }
    let gymMiss = 0;
    if (ctx.gymDays)
      days.forEach((d, i) => {
        if (blocks[i]!.leg === "heavy" && !ctx.gymDays!.has(d)) gymMiss += 1;
      });
    const sortedDays = [...days].sort((a, b) => a - b);
    const spreadMiss = sortedDays.filter((d) => !ctx.spread.has(d)).length;
    const order = sortedDays.map((d) => byDay.get(d)!);
    // OR-67 W2-09f (l), OR-72 Nr. 1: the chain of days as a soft cost.
    const chainCost = chainCostOf(days, ctx.beginner);
    // Kevin 05.12.2026: runs on consecutive days only when nothing else fits.
    const runDays = new Set(days.filter((_, i) => blocks[i]!.type === "run"));
    const backToBack = [...runDays].filter((d) =>
      runDays.has(((d % 7) + 1) as IsoWeekday),
    ).length;
    // Kevin 05.12.2026: no run, not even an easy one, right next to heavy
    // legs when the week allows it (hard and long runs are forbidden there).
    const heavyDays = new Set(
      days.filter((_, i) => blocks[i]!.leg === "heavy"),
    );
    const nextToHeavy = [...runDays].reduce(
      (sum, d) =>
        sum +
        (heavyDays.has((((d + 5) % 7) + 1) as IsoWeekday) ? 1 : 0) +
        (heavyDays.has(((d % 7) + 1) as IsoWeekday) ? 1 : 0),
      0,
    );
    const total =
      penalty +
      chainCost +
      backToBack * PENALTY_RUNS_BACK_TO_BACK +
      nextToHeavy * PENALTY_RUN_NEXT_TO_HEAVY;
    const key = [
      total,
      patternMiss,
      gymMiss,
      spreadMiss,
      ...sortedDays,
      ...order,
      ...order.map((i) => blocks[i]!.rank),
    ];
    if (best === null || compareKeys(key, best.key) < 0)
      best = { days: [...days], penalty: total, key };
  };

  const place = (i: number, penalty: number) => {
    if (i === n) return leaf(penalty);
    const block = blocks[i]!;
    const twin = i > 0 && blocks[i - 1]!.sig === block.sig;
    for (const day of ctx.allowed) {
      if (used.has(day)) continue;
      if (twin && day <= days[i - 1]!) continue;
      if (block.type !== "run" && ctx.strengthDays?.has(day) === false)
        continue;
      let p = penalty + own[i]![day - 1]!;
      let ok = true;
      for (let j = 0; j < i && ok; j++) {
        const forward = cost[j]![i]![gapOf(days[j]!, day)]!;
        const backward = cost[i]![j]![gapOf(day, days[j]!)]!;
        if (forward === null || backward === null) ok = false;
        else p += forward + backward;
      }
      if (!ok) continue;
      days[i] = day;
      used.add(day);
      place(i + 1, p);
      used.delete(day);
    }
  };
  place(0, 0);
  return best;
}

/* ------------------------------------------------------------ runs helpers */

/** L-h → L-e and L-lang → L-e (F11-05, AB-40): an easy base run with the same minutes. */
function easyRunOf(run: RunSlot): RunSlot {
  return {
    ...run,
    run_type: "base",
    intensity_class: "easy",
    counts_as_hard: false,
    long: false,
    leg_demanding: isLegDemandingRun({
      run_type: "base",
      minutes: run.minutes_max,
    }),
  };
}

/**
 * An easy run that is no long run (any more) fits the session time
 * (R-F63-04, W2-09f i): its budget is the session's, at most that many
 * minutes, the lower bound with it. The leg demand follows the new minutes.
 */
function withinSessionBudget(run: RunSlot, budget: number): RunSlot {
  if (run.long || !(budget > 0)) return run;
  if (run.minutes_max <= budget) return { ...run, budget_min: budget };
  return {
    ...run,
    minutes_max: budget,
    minutes_min: Math.min(run.minutes_min, budget),
    budget_min: budget,
    // Only easy runs come here (easyRunOf).
    leg_demanding: isLegDemandingRun({ run_type: "base", minutes: budget }),
  };
}

/* ------------------------------------------------------------ split */

interface FamilyList {
  families: Array<{ family: Family; heavy_ok: boolean }>;
  /** Fixed order (R-F12-02): blocks keep this order. */
  fixed: boolean;
}

/**
 * The split the week builds on (A-07, A-08, W2-09a; U-a-5, R-F70-04): a
 * wished split that leaves out a weekly pattern (push/pull/legs on 2 days)
 * or, for a beginner, trains a group less than twice a week falls back to
 * auto (full body). OR-53 Nr. 3 (W2-09b): the caller notes the fallback.
 */
function effectiveSplitOf(
  k: number,
  profile: PlannerProfile,
  level: Level,
): PlannerProfile["split"] {
  const wish = profile.split;
  if (
    (wish === "push_pull_legs" || wish === "body_part") &&
    (k < 3 || (level === "beginner" && k < 6))
  )
    return "auto";
  if (
    wish === "upper_lower" &&
    (k < 2 || (level === "beginner" && k % 2 === 1))
  )
    return "auto";
  return wish;
}

/**
 * Session families per strength days (F15, F16, F17, U-a-46). `heavy_ok`
 * marks the days that may carry heavy legs: lower and leg days, and every
 * second full-body day (F9 patterns: K-h, K-l, K-h), of two days without runs
 * both.
 */
function familyListsOf(
  k: number,
  profile: PlannerProfile,
  level: Level,
  priority: Priority,
): FamilyList[] {
  const full = (n: number): FamilyList => ({
    families: Array.from({ length: n }, (_, i) => ({
      family: "full" as Family,
      // Two days carry the legs both times, one led by the knee, one by the
      // hip (25.12.2026; was: a full day and a light one).
      // With runs the second day stays light, as the runs load the legs too.
      heavy_ok:
        priority === "running"
          ? i === 0
          : (n === 2 && !profile.modules.running) || i % 2 === 0,
    })),
    fixed: false,
  });
  const repeat = (list: Family[], n: number): FamilyList => ({
    families: Array.from({ length: n }, (_, i) => {
      const family = list[i % list.length]!;
      return { family, heavy_ok: family === "lower" || family === "legs" };
    }),
    fixed: false,
  });
  if (k <= 0) return [{ families: [], fixed: false }];
  let main: FamilyList;
  const wish = effectiveSplitOf(k, profile, level);
  if (wish === "full_body") main = full(k);
  else if (wish === "upper_lower") main = repeat(["upper", "lower"], k);
  else if (wish === "push_pull_legs" || wish === "body_part")
    main = repeat(["push", "pull", "legs"], k);
  else if (k <= 3) main = full(k);
  else if (k === 4)
    main =
      priority !== "running" &&
      level === "beginner" &&
      profile.session_minutes <= 40
        ? full(4)
        : repeat(["upper", "lower"], 4);
  else if (k === 5)
    main =
      level === "beginner"
        ? repeat(["upper", "lower"], 5)
        : {
            families: (
              ["upper", "lower", "push", "pull", "legs"] as Family[]
            ).map((family) => ({
              family,
              heavy_ok: family === "lower" || family === "legs",
            })),
            fixed: false,
          };
  else
    main =
      level === "advanced" && priority !== "running"
        ? repeat(["push", "pull", "legs"], k)
        : repeat(["upper", "lower"], k);
  if (priority === "running") {
    // R-F16-01: one heavy day at most, on the first leg-capable day.
    let seen = false;
    main.families = main.families.map((f) => {
      const ok = f.heavy_ok && !seen;
      if (f.heavy_ok) seen = true;
      return { ...f, heavy_ok: ok };
    });
  }
  const lists = [main];
  // 05.12.2026: a focus only on upper (or only on lower) muscle groups gives
  // three strength days two upper (or two lower) days, ranked first.
  const UPPER_FOCUS = ["chest", "back", "shoulders", "arms", "core"];
  const focus = profile.focus_muscle_groups;
  const upperFocus =
    focus.length > 0 && focus.every((g) => UPPER_FOCUS.includes(g));
  const lowerFocus =
    focus.length > 0 && focus.every((g) => !UPPER_FOCUS.includes(g));
  if (k === 3 && wish === "auto" && level !== "beginner") {
    if (upperFocus)
      lists.unshift({
        families: [
          { family: "upper", heavy_ok: false },
          { family: "lower", heavy_ok: true },
          { family: "upper", heavy_ok: false },
        ],
        fixed: true,
      });
    else if (lowerFocus && priority !== "running")
      lists.unshift({
        families: [
          { family: "lower", heavy_ok: true },
          { family: "upper", heavy_ok: false },
          { family: "lower", heavy_ok: true },
        ],
        fixed: true,
      });
  }
  // R-F12-02 / B10 / B11: three strength days as lower, upper, full body.
  if (
    k === 3 &&
    wish === "auto" &&
    priority !== "running" &&
    level !== "beginner"
  )
    lists.push({
      families: [
        { family: "lower", heavy_ok: true },
        { family: "upper", heavy_ok: false },
        { family: "full", heavy_ok: false },
      ],
      fixed: true,
    });
  return lists;
}

/** Leg load per family slot for `heavy` heavy days (the first leg-capable ones). */
function strengthUnitsOf(list: FamilyList, heavy: number): StrengthUnit[] {
  let left = heavy;
  return list.families.map((f) => {
    if (f.heavy_ok && left > 0) {
      left -= 1;
      return { family: f.family, leg: "heavy" };
    }
    const leg: LegLoadLevel =
      f.family === "upper" || f.family === "push" || f.family === "pull"
        ? "none"
        : "light";
    return { family: f.family, leg };
  });
}

/* ------------------------------------------------------------ texts */

const DECISION_TEXT: Readonly<Record<DecisionReason, string>> = {
  daily_sitting:
    "Du sitzt viel: mehr Zugübungen und Hüftstreckung, dazu Mobility für Hüfte und oberen Rücken.",
  physical_job:
    "Deine Arbeit ist körperlich: Arnold startet mit wenig Volumen und steigert langsam.",
  hard_run_gap_heavy_legs:
    "Harte Läufe liegen nie am Tag nach schweren Beinen.",
  priority_balanced:
    "Arnold gewichtet deine Ziele nach Hauptziel und Wettkampf; daraus folgen Kraft- und Lauftage.",
  feasibility_limited:
    "Dein Ziel ist mit diesen Tagen knapp oder unrealistisch; Arnold nennt dir Möglichkeiten.",
  assumption_made:
    "Eine Angabe fehlte; Arnold hat einen vorsichtigen Standard angenommen.",
  override_applied: "Eine Ausnahme von dir gilt mit ihrem Nachteil.",
  cardio_gap:
    "Läufe und Abschluss reichen nicht für dein Ausdauerziel; es bleibt eine Lücke.",
  modules_exceed_days:
    "Für beide Module reichen die Tage nicht; das Nebenmodul bekommt die Erhaltdosis.",
  beginner_days_capped:
    "Für den Einstieg plant Arnold weniger Tage; die übrigen eignen sich für Mobility oder Spaziergänge.",
  secondary_goal_dropped_time:
    "Ein Zusatzziel passt nicht in deine Zeit und entfällt.",
  superset_for_time: "Supersätze sparen Zeit in deinen Einheiten.",
  leg_split:
    "Beine sind in vorn und hinten geteilt, damit beide Ketten genug Sätze bekommen.",
  run_deload_week: "Diese Laufwoche ist leichter.",
  taper_before_race: "Vor dem Wettkampf wird der Umfang reduziert.",
};

const FEASIBILITY_OPTION: Partial<Record<FeasibilityCode, string>> = {
  no_strength_session: "Mehr Tage oder Laufen als Nebenmodul.",
  strength_single_session: "Ein zweiter Krafttag bringt mehr.",
  strength_sets_below_minimum: "Mehr Zeit je Einheit oder ein Tag mehr.",
  race_5k_few_runs: "Ein Lauftag mehr.",
  race_10k_few_runs: "Ein Lauftag mehr.",
  race_half_few_runs: "Mehr Lauftage oder zehn Kilometer statt Halbmarathon.",
  race_half_small_base: "Wettkampf später oder zuerst die Grundlage aufbauen.",
  long_run_above_max: "Am Wochenende mehr Zeit für den langen Lauf.",
  session_time_tight: "Etwas mehr Zeit je Einheit oder weniger Übungen.",
};

/* ------------------------------------------------------------ main */

interface Counts {
  k: number;
  l: number;
  combined: boolean;
  runner: boolean;
  /** Stresstest r2 (A): runs of an extra week after strength on shared days. */
  shared: number;
  /** Calendar days allowed for training (G-3). */
  days_cap: number;
}

const emptyTemplate = (
  mode: PlannerMode,
  priority: Priority,
  reason: PriorityReason,
  levels: WeekTemplate["levels"],
): WeekTemplate => ({
  planner_version: PLANNER_VERSION,
  mode,
  status: "ok",
  missing: [],
  conflicts: [],
  priority,
  priority_reason: reason,
  levels,
  days: [],
  sessions: [],
  runs: [],
  cardio: [],
  mobility: [],
  leg_split: false,
  weekly_sets: {},
  leg_sets_per_week: null,
  calf_sets_per_week: null,
  core_sets_per_week: null,
  max_hard_runs: 0,
  max_hard_units_week: 0,
  heavy_days_max: null,
  cardio_minutes_week: null,
  assumptions: [],
  decisions: [],
  notices: [],
  feasibility: { level: "ok", codes: [], options_de: [] },
});

/**
 * The week template (W2-06). Deterministic for the same profile; set fields
 * are sorted first (Festlegung 4.3 Nr. 4).
 */
export interface PlanTemplateOptions {
  /**
   * False: leave the places for running out (template-runner.ts). For a week
   * compared with a plan stored before they existed (`hasRunnerPlaces`).
   */
  runner_places?: boolean;
  /** False: the same for a stored week without a place for the shin. */
  shin_place?: boolean;
  /** False: without the step for the small muscles (template-balance.ts), to look at the steps before it on their own. */
  balance?: boolean;
}

/** Whether a stored week holds places given to running. */
export const hasRunnerPlaces = (template: Pick<WeekTemplate, "sessions">) =>
  template.sessions.some(
    (s) =>
      !s.supplementary &&
      s.slots.some((x) => x.runner_slot_type !== null || x.pattern === "plyo"),
  );

/**
 * The options that compare a stored week with one built like it. Where the
 * shin found no place, leaving it out builds the same week.
 */
export const storedPlacesOf = (
  template: Pick<WeekTemplate, "sessions">,
): PlanTemplateOptions => {
  const shin_place = template.sessions.some((s) => s.slots.some(isShinPlace));
  return { runner_places: shin_place || hasRunnerPlaces(template), shin_place };
};

export function planTemplate(
  input: PlannerProfile,
  mode: PlannerMode,
  catalog: readonly PlannerExercise[],
  options: PlanTemplateOptions = {},
): WeekTemplate {
  if (input.path === "own_plan")
    throw new PlannerInputError("own_plan has no template (analysis only)");
  if (mode === "analysis")
    throw new PlannerInputError("planTemplate does not run in analysis mode");

  const profile = normalizedProfile(input);
  const { strength, running } = profile.modules;
  const both = strength && running;
  const { priority, reason } = priorityOf(profile);
  const assumptions: Assumption[] = [];
  const notices: Notice[] = [];
  const decisionReasons: Array<{
    reason: DecisionReason;
    priority: 1 | 2;
    data: Decision["data"];
  }> = [];

  // Levels (F6, U-b-37): "never" trained → beginner; unknown → needs_input.
  let strengthLevel: Level | null = null;
  if (strength) {
    strengthLevel = profile.strength_level;
    if (
      profile.strength_last_training === "never" &&
      LAST_TRAINING_TO_STAGE.never === "beginner"
    )
      strengthLevel = "beginner";
    // Kevin 05.12.2026: an unknown level is asked, never planned as a
    // beginner (needs_input below).
  }
  let runLevel: Level | null = null;
  if (running) {
    runLevel = profile.run?.run_level ?? null;
  }
  const levels = { strength: strengthLevel, run: runLevel };
  const base = emptyTemplate(mode, priority, reason, levels);

  // ---------------------------------------------------- needs_input (R-F1-02/-03/-07)
  const missing: string[] = [];
  if (!strength && !running) missing.push("training.modules");
  if (!Number.isFinite(profile.days_per_week) || profile.days_per_week < 1)
    missing.push("training.days_per_week");
  if (!Number.isFinite(profile.session_minutes) || profile.session_minutes <= 0)
    missing.push("training.session_minutes");
  if (running && profile.run === null) missing.push("training.run");
  if (both && profile.run_placement === null && mode === "onboarding")
    missing.push("training.run_placement");
  if (profile.health_notice === null) missing.push("person.health_notice");
  if (strength && strengthLevel === null)
    missing.push("training.strength_background");
  if (running && runLevel === null) missing.push("training.run.background");
  if (missing.length > 0)
    return { ...base, status: "needs_input", missing, assumptions: [] };

  // ---------------------------------------------------- hard conflicts (G-6)
  const hardConflict = (
    code: PlanRuleCode,
    detail: string,
    options: PlannerProfilePatch[] = [],
    optionsDe: string[] = [],
  ): WeekTemplate => ({
    ...base,
    status: "conflict",
    conflicts: [{ code, detail_de: detail, options, options_de: optionsDe }],
    feasibility: { level: "unrealistic", codes: [], options_de: optionsDe },
    assumptions: [],
  });
  if (profile.age_years !== null && profile.age_years < MIN_AGE_YEARS)
    return hardConflict(
      "age_below_minimum",
      "Arnold plant erst ab dem achtzehnten Lebensjahr.",
    );
  if (profile.safety_state === "stop_and_check")
    return hardConflict(
      "warning_sign_active",
      "Ein Warnzeichen ist offen: erst ärztlich abklären, dann planen.",
    );
  const raceKm = running ? (profile.run?.race_distance_km ?? null) : null;
  if (raceKm !== null && raceKm > HALF_MARATHON_KM)
    return hardConflict(
      "race_beyond_half_marathon",
      "Arnold plant Wettkämpfe bis zum Halbmarathon.",
    );

  // ---------------------------------------------------- placement (R-F1-04, U-a-44)
  let placement: RunPlacement | null = both ? profile.run_placement : null;
  if (both && placement === null) {
    placement = "split";
    assumptions.push({
      field: "run_placement",
      assumed: "split",
      reason_code: "run_placement_missing",
    });
    notices.push({ code: "assumed_run_placement_split", data: {} });
  }
  // ---------------------------------------------------- runs wanted (R-F1-05, F14, F96)
  const run = running ? profile.run! : null;
  const ranLast3m: boolean | null =
    run === null
      ? null
      : run.run_gap === "none" || run.run_gap === "lt3m"
        ? true
        : isLongBreak(run.run_gap)
          ? false
          : (run.longest_run_4w_min ?? run.base_minutes_per_week ?? 0) > 0
            ? true
            : null;
  const runWalk =
    runLevel !== null &&
    needsRunWalk({
      run_level: runLevel,
      ran_last_3m: ranLast3m,
      // Over a year without running: walking breaks for everyone (R-F96-01).
      // After 3 to 12 months short easy runs, as the run week starts then.
      pause_days: run?.run_gap === "gt12m" ? DAYS_OF_A_YEAR : null,
      wish: false,
    });
  const runsWanted: number | null = run?.runs_per_week ?? null;
  // The user's number of runs holds as given (owner, 22.12.2026). Only where
  // no number is known does the running stage set it (R-F14-05).
  const runsCap =
    runLevel === "beginner"
      ? ranLast3m === true
        ? BEGINNER_MAX_RUNS
        : BEGINNER_MAX_RUNS_NO_RECENT
      : Number.POSITIVE_INFINITY;
  const runsDefault = (): number => {
    assumptions.push({
      field: "run.runs_per_week",
      assumed: 2,
      reason_code: "runs_per_week_default",
    });
    return 2;
  };

  const strengthBeginner = strength && strengthLevel === "beginner";
  const beginnerAny = strengthBeginner || (running && runLevel === "beginner");
  const days = Math.floor(profile.days_per_week);
  // The wished number of strength days within the total; null = no wish.
  // It holds as given (owner, 22.12.2026; was at least two with fat loss).
  const wish =
    typeof profile.strength_days_wish === "number" &&
    Number.isFinite(profile.strength_days_wish) &&
    profile.strength_days_wish >= 1
      ? Math.floor(profile.strength_days_wish)
      : null;
  const wished = (n: number) => (wish === null ? n : Math.min(n, wish));

  // ---------------------------------------------------- counts (F9, F14, F104, G-3, G-7)
  const counts: Counts = {
    k: 0,
    l: 0,
    combined: false,
    runner: false,
    shared: 0,
    days_cap: Math.min(days, EXTRA_MAX_DAYS),
  };
  const restConflict = (
    total: number,
    options: PlannerProfilePatch[],
    optionsDe: string[],
  ) =>
    hardConflict(
      "no_rest_day",
      `Mit dieser Wahl kämen ${total} Trainingstage zusammen; ein Ruhetag pro Woche ist Pflicht.`,
      options,
      optionsDe,
    );
  const requestedStrengthDays = strength ? (profile.training_days ?? []) : [];
  const requestedRunDays = run?.run_weekdays ?? [];
  const tooManyStrengthDays =
    strength && (requestedStrengthDays.length || days) > EXTRA_MAX_DAYS;
  if (
    mode === "onboarding" &&
    (tooManyStrengthDays ||
      requestedRunDays.length > EXTRA_MAX_DAYS ||
      (!strength && running && days > EXTRA_MAX_DAYS) ||
      (both &&
        placement !== "split" &&
        fixedDaysLeaveNoRestDay(requestedStrengthDays, requestedRunDays)))
  )
    return hardConflict(
      "no_rest_day",
      NEEDS_REST_DAY_DE,
      tooManyStrengthDays && requestedStrengthDays.length === 0
        ? [{ days_per_week: EXTRA_MAX_DAYS }]
        : [],
      tooManyStrengthDays && requestedStrengthDays.length === 0
        ? ["Sechs Trainingstage und ein Ruhetag."]
        : [],
    );

  // Owner's decision (22.12.2026, replaces G-7, OR-56 Nr. 1, OR-61, R-F14-01
  // and R-F9-04 where they changed days): the user's strength days, runs and
  // total hold exactly, for beginners too. Care goes into the volume and the
  // intensity (run minutes, hard runs, leg days), never into the number.
  if (!both) {
    const n = strength
      ? wished(days)
      : runsWanted !== null && runsWanted < days
        ? runsWanted
        : days;
    if (n > EXTRA_MAX_DAYS)
      return restConflict(
        n,
        [{ days_per_week: EXTRA_MAX_DAYS }],
        ["Sechs Trainingstage und ein Ruhetag."],
      );
    if (strength) counts.k = n;
    else counts.l = n;
    counts.days_cap = n;
  } else if (placement === "extra") {
    // R-F104-01: strength days = days_per_week, runs on own days.
    const k = wished(days);
    const l = Math.max(1, runsWanted ?? runsDefault());
    // Kevin 09.12.2026: with the days in total (`days_total`) the runs after
    // strength are named (`runs_with_strength`, dayBudgetOf). Stresstest r2
    // (A): else the runs on a day that is a strength day and a running day,
    // as far as the running days outside the strength days are too few.
    const sharedRuns = () => {
      if (profile.days_total !== undefined)
        return Math.max(
          0,
          Math.min(Math.floor(profile.runs_with_strength ?? 0), l, k),
        );
      const fixed = profile.training_days ?? [];
      const wd = run?.run_weekdays ?? [];
      if (fixed.length === 0 || wd.length === 0) return 0;
      const runOnly = wd.filter((d) => !fixed.includes(d)).length;
      return Math.max(0, Math.min(l - runOnly, wd.length - runOnly, k));
    };
    const shared = sharedRuns();
    if (k + l - shared > EXTRA_MAX_DAYS) {
      // Stresstest (small): the option itself keeps a rest day; with seven
      // runs it offered "1 Krafttage und 7 Läufe" (eight days).
      const runsKept = Math.min(l, EXTRA_MAX_DAYS - 1);
      const keep = Math.max(1, EXTRA_MAX_DAYS - runsKept);
      return restConflict(
        k + l - shared,
        [
          { run_placement: "combine" },
          { days_per_week: keep, run: { runs_per_week: runsKept } },
          { run_placement: "split" },
        ],
        [
          "Läufe direkt nach der Kraft in derselben Einheit.",
          `${keep} ${keep === 1 ? "Krafttag" : "Krafttage"} und ${runsKept} ${runsKept === 1 ? "Lauf" : "Läufe"} an eigenen Tagen.`,
          "Läufe innerhalb deiner Trainingstage.",
        ],
      );
    }
    counts.k = k;
    counts.l = l;
    counts.shared = shared;
    counts.days_cap = k + l - shared;
    // Days of the total the user gave neither to strength nor to a run stay
    // rest days: the days are strength plus running (Kevin 09.12.2026), so no
    // cardio day is added unasked. Cardio for fat loss stays the finisher
    // after strength.
  } else {
    const d = days;
    if (d > EXTRA_MAX_DAYS)
      return restConflict(
        d,
        [{ days_per_week: EXTRA_MAX_DAYS }],
        ["Sechs Trainingstage und ein Ruhetag."],
      );
    counts.days_cap = d;
    if (placement === "combine") {
      // R-F104-02: every run after a strength session.
      counts.k = wished(d);
      counts.l = Math.min(runsWanted ?? runsDefault(), counts.k);
      counts.combined = true;
    } else if (wish !== null) {
      // Strength days and total are named: the runs as named, else the rest
      // (at least one, then on a shared day).
      counts.k = Math.min(wish, d);
      counts.l =
        runsWanted === null
          ? Math.max(1, d - counts.k)
          : Math.min(runsWanted, d);
      counts.shared = Math.max(0, counts.k + counts.l - d);
    } else if (d === 1) {
      counts.k = priority === "running" ? 0 : 1;
      counts.l = priority === "running" ? 1 : 0;
      notices.push({ code: "modules_exceed_days", data: { days: 1 } });
      decisionReasons.push({
        reason: "modules_exceed_days",
        priority: 2,
        data: { days: 1 },
      });
    } else {
      // The number of strength days is not known (answers with the old
      // meaning of the days): the table of F9 derives it.
      const row =
        profile.primary_goal === "fat_loss" && d === 2 ? "strength" : priority;
      let [k, l] = F9_COUNTS[d]![row];
      // R-F9-09: two strength days, the run combined on the light day.
      counts.combined = row === "strength" && d === 2;
      // R-F9-04, R-F73-01: fat loss keeps at least two strength sessions.
      if (profile.primary_goal === "fat_loss" && !counts.combined)
        k = Math.max(k, FAT_LOSS_MIN_STRENGTH_SESSIONS);
      if (!counts.combined) l = d - k;
      // R-F9-05/-06: fewer runs by the user's number or the running stage.
      const most = runsWanted ?? runsCap;
      if (most < l) {
        if (!counts.combined) k += l - most;
        l = most;
      } else if (
        // Kevin 05.12.2026: more runs than the table gives take strength
        // days, as long as at least three of those stay (fewer leave no
        // room to keep hard and long runs away from heavy legs).
        runsWanted !== null &&
        priority !== "running" &&
        !counts.combined
      ) {
        const move = Math.min(runsWanted - l, Math.max(0, k - 3));
        k -= move;
        l += move;
      }
      counts.k = k;
      counts.l = l;
      // R-F9-03: runner_strength next to the easy run (4 days, running).
      counts.runner = priority === "running" && d === 4 && counts.k === 1;
    }
  }
  if (both && counts.k > 0 && counts.l === 0 && days > 1)
    notices.push({ code: "modules_exceed_days", data: { days } });

  // ---------------------------------------------------- runs (W2-04)
  const raceDistance = raceDistanceOf(raceKm);
  const runLengths = runLengthLevelOf(run, runLevel ?? "beginner");
  const ownBudget =
    run?.experience_months !== undefined
      ? ownRunBudget(profile.session_minutes, runLengths)
      : profile.session_minutes;
  const runPlacementForRuns: RunPlacement = counts.combined
    ? "combine"
    : "split";
  // Template = structural maximum: a race block counts as build phase; planWeek lowers weekly (R-F13-02).
  const runs: TemplateRuns = planTemplateRuns({
    runs: counts.l,
    run_placement: runPlacementForRuns,
    priority,
    run_level: runLevel ?? "beginner",
    ...(run?.experience_months !== undefined
      ? { length_level: runLengths, own_run_budget_min: ownBudget }
      : {}),
    run_goal: run?.goal ?? null,
    run_focus: runFocusOf(run?.goal ?? null, run?.aims),
    race_distance: raceDistance,
    phase: raceDistance === null ? "none" : "build",
    session_minutes: profile.session_minutes,
    long_run_minutes_max: run?.long_run_minutes_max ?? null,
    long_run_minutes_firm: run?.long_run_minutes_firm ?? null,
    longest_run_min: run?.longest_run_4w_min ?? null,
    base_minutes_per_week: run?.base_minutes_per_week ?? null,
    run_walk: runWalk,
    combined_runs: counts.shared,
    regular_runner: run?.runs_regularly ?? null,
  });
  if (runs.over_week_limit)
    notices.push({
      code: "runs_over_week_limit",
      data: {
        planned: runs.run_minutes_week,
        limit: runs.week_limit_min,
      },
    });

  // ---------------------------------------------------- hard units (F83, G-20, U-b-34)
  const unitLevels = [
    ...(strength && counts.k > 0 ? [strengthLevel!] : []),
    ...(running && counts.l > 0 ? [runLevel!] : []),
  ];
  const order: Level[] = ["beginner", "intermediate", "advanced"];
  const lowest =
    unitLevels.length === 0
      ? "beginner"
      : unitLevels.reduce((a, b) =>
          order.indexOf(a) <= order.indexOf(b) ? a : b,
        );
  const maxHardUnits = MAX_HARD_UNITS_WEEK[lowest];
  const withRuns = runs.runs.length > 0;
  const heavyDaysMax = withRuns
    ? priority === "running"
      ? HEAVY_DAYS_MAX_WITH_RUNS_RUNNING
      : HEAVY_DAYS_MAX_WITH_RUNS
    : null;

  // ---------------------------------------------------- cardio (W2-04, AB-60)
  const envPlace: Place | null =
    profile.environment === "mixed" ? null : profile.environment;
  const hardRunsPlanned = runs.runs.filter((r) => r.counts_as_hard).length;
  const cardioResult = planTemplateCardio(
    {
      primary_goal: profile.primary_goal,
      secondary_goals: profile.secondary_goals,
      low_activity_start: ranLast3m !== true && profile.job === "sitting",
      cardio_finisher_wanted: profile.cardio_finisher_wanted,
      session_minutes: profile.session_minutes,
      strength_sessions: counts.k,
      strength_days: counts.k,
      days_per_week: days,
      run_placement: placement,
      training_days_cap: counts.days_cap,
      place: envPlace,
      protect_areas: [...profile.protect_areas, ...profile.protect_areas_temp],
      allow_hard_cardio:
        !beginnerAny &&
        profile.inactive_3m !== true &&
        hardRunsPlanned + Math.min(counts.k, heavyDaysMax ?? counts.k) <
          maxHardUnits,
    },
    runs,
  );

  // ---------------------------------------------------- unit sets and search
  const longWeekday = run?.long_run_weekday ?? null;
  const ownRuns = runs.runs.filter((r) => r.placement === "own_day");
  const fixedDays =
    profile.training_days !== null && profile.training_days.length > 0
      ? (profile.training_days.filter((d) => d >= 1 && d <= 7) as IsoWeekday[])
      : null;
  // Stresstest 2: the fixed weekdays are the strength days; runs on their
  // own days go on the picked running weekdays next to them (was: runs only
  // on strength days, so "extra" runs on other days were all dropped).
  // Stresstest r2 (A): "extra" without running days puts the runs on any
  // day besides the strength days (was: none at all).
  // Only when the fixed days are too few for strength and runs.
  const runPool: readonly IsoWeekday[] = run?.run_weekdays?.length
    ? run.run_weekdays
    : placement === "extra" &&
        fixedDays !== null &&
        fixedDays.length <
          counts.k + ownRuns.length + cardioResult.cardio.length
      ? WEEK
      : [];
  const runOnlyDays =
    fixedDays !== null && ownRuns.length > 0
      ? runPool.filter((d) => !fixedDays.includes(d))
      : [];
  const allowed: IsoWeekday[] =
    fixedDays === null
      ? [...WEEK]
      : [...fixedDays, ...runOnlyDays].sort((a, b) => a - b);
  const strengthOnly =
    fixedDays !== null && runOnlyDays.length > 0 ? new Set(fixedDays) : null;
  const combinedRuns = runs.runs.filter(
    (r) => r.placement === "after_strength",
  );
  const totalBlocks = counts.k + ownRuns.length + cardioResult.cardio.length;
  const n = Math.min(totalBlocks, allowed.length);
  // VA-4 (OR-52): fixed weekdays cut the units the week asks for.
  if (totalBlocks > allowed.length)
    notices.push({
      code: "days_capped_fixed_weekdays",
      data: { asked: totalBlocks, planned: allowed.length },
    });
  const freeWeek = profile.training_days === null;
  const spreadDays = new Set<IsoWeekday>(
    freeWeek ? SPREAD[n]! : spreadOver(allowed, n),
  );
  const pattern =
    both &&
    freeWeek &&
    counts.days_cap >= 2 &&
    counts.days_cap <= 6 &&
    placement === "split" &&
    cardioResult.cardio.length === 0 &&
    (longWeekday === null || longWeekday === SATURDAY)
      ? F9_PATTERNS[counts.days_cap]![
          profile.primary_goal === "fat_loss" && counts.days_cap === 2
            ? "strength"
            : priority
        ]!
      : null;
  const gymDays =
    profile.environment === "mixed" && profile.place_by_weekday !== null
      ? new Set(WEEK.filter((d) => profile.place_by_weekday?.[d] === "gym"))
      : null;
  const spacingCtx: SpacingContext = {
    priority,
    beginner_or_early_block: strengthBeginner,
  };
  const ctx: SearchContext = {
    allowed,
    spacing: spacingCtx,
    pattern,
    spread: spreadDays,
    gymDays,
    longWeekday,
    strengthDays: strengthOnly,
    runWeekdays:
      run?.run_weekdays && run.run_weekdays.length > 0
        ? new Set(run.run_weekdays)
        : null,
    beginner: beginnerAny,
  };

  const hardUnitsOf = (u: UnitSet) =>
    u.runs.filter((r) => r.counts_as_hard).length +
    u.strength.filter((s) => s.leg === "heavy").length +
    u.cardio.filter((c) => c.counts_as_hard).length;

  /** F83-03: keep hard units within the week's maximum (only with runs or hard cardio). */
  const withinHardUnits = (u: UnitSet): UnitSet => {
    const out: UnitSet = {
      ...u,
      runs: [...u.runs],
      strength: u.strength.map((s) => ({ ...s })),
      cardio: [...u.cardio],
    };
    if (
      out.runs.length + out.combined.length === 0 &&
      !out.cardio.some((c) => c.counts_as_hard)
    )
      return out;
    while (hardUnitsOf(out) > maxHardUnits) {
      const heavyIdx = out.strength.map((s) => s.leg).lastIndexOf("heavy");
      const hardRunIdx = out.runs
        .map((r) => r.counts_as_hard)
        .lastIndexOf(true);
      const hardCardioIdx = out.cardio
        .map((c) => c.counts_as_hard)
        .lastIndexOf(true);
      const downRun = () => {
        if (hardCardioIdx >= 0)
          out.cardio[hardCardioIdx] = {
            ...out.cardio[hardCardioIdx]!,
            intensity: "easy",
            counts_as_hard: false,
          };
        else out.runs[hardRunIdx] = easyRunOf(out.runs[hardRunIdx]!);
      };
      const canRun = hardRunIdx >= 0 || hardCardioIdx >= 0;
      if (priority === "running" ? heavyIdx >= 0 : !canRun)
        out.strength[heavyIdx]!.leg = "light";
      else if (canRun) downRun();
      else break;
      notices.push({
        code: "downgraded_for_spacing",
        data: { reason: "hard_units" },
      });
    }
    return out;
  };

  const lists = strength
    ? familyListsOf(counts.k, profile, strengthLevel!, priority)
    : [{ families: [], fixed: false }];
  if (
    strength &&
    counts.k > 0 &&
    profile.split !== "auto" &&
    effectiveSplitOf(counts.k, profile, strengthLevel!) !== profile.split
  )
    notices.push({
      code: "split_wish_fallback",
      data: { wish: profile.split, strength_days: counts.k },
    });
  interface Candidate {
    units: UnitSet;
    blocks: Block[];
    placement: Placement | null;
    hosts: boolean;
    listIndex: number;
    heavy: number;
    fixed: boolean;
  }
  const candidates: Candidate[] = [];
  lists.forEach((list, listIndex) => {
    const heavyOk = list.families.filter((f) => f.heavy_ok).length;
    const hInit =
      heavyDaysMax === null ? heavyOk : Math.min(heavyOk, heavyDaysMax);
    // Two full-body days in a row: the second one lighter on the legs.
    const hMin = !withRuns
      ? counts.k === 2
        ? Math.min(1, hInit)
        : hInit
      : priority === "running" || (combinedRuns.length > 0 && ctx.runWeekdays)
        ? 0
        : Math.min(1, hInit);
    const build = (h: number) => {
      const units = withinHardUnits({
        strength: strengthUnitsOf(list, h),
        runs: ownRuns,
        combined: combinedRuns,
        runner: counts.runner,
        cardio: cardioResult.cardio,
      });
      const { blocks, dropped } = blocksOf(units);
      candidates.push({
        units,
        blocks,
        placement: search(blocks, { ...ctx }),
        hosts: dropped === 0,
        listIndex,
        heavy: units.strength.filter((s) => s.leg === "heavy").length,
        fixed: list.fixed,
      });
      return dropped === 0;
    };
    let hosted = false;
    for (let h = hInit; h >= hMin; h--) hosted = build(h) || hosted;
    // Every run on a strength day keeps its place: the leg days get lighter
    // instead (owner, 22.12.2026), never a run dropped.
    for (let h = hMin - 1; h >= 0 && !hosted; h--) hosted = build(h);
  });
  // R-F104-02: combined runs go on K-0 first, then K-l.
  const noneHosts = (c: Candidate) =>
    Math.min(
      c.units.combined.length,
      c.units.strength.filter((s) => s.leg === "none").length,
    );
  // R-F12-06: full-body days on consecutive days only when nothing else fits.
  const fullAdjacent = (c: Candidate) => {
    if (c.placement === null) return 0;
    const days = new Set(
      c.blocks
        .map((b, i) => (b.family === "full" ? c.placement!.days[i]! : null))
        .filter((d): d is IsoWeekday => d !== null),
    );
    return [...days].filter((d) => days.has(((d % 7) + 1) as IsoWeekday))
      .length;
  };
  const candKey = (c: Candidate) => [
    c.hosts ? 0 : 1,
    c.placement === null ? 1 : 0,
    // Running priority keeps one heavy leg day if it fits next to no run.
    (c.placement?.penalty ?? 0) -
      (priority === "running" && c.placement !== null && c.heavy > 0
        ? BONUS_HEAVY_DAY_RUNNING_PRIORITY
        : 0),
    // A-15 no fault (OR-52 c): the F9 pattern ranks before "more heavy
    // days", because E5 B10 (Mo K-h, Di K-0, Mi K-l) goes first.
    c.placement?.key[1] ?? 0,
    fullAdjacent(c),
    -noneHosts(c),
    c.listIndex,
    -c.heavy,
  ];
  candidates.sort((a, b) => compareKeys(candKey(a), candKey(b)));
  const chosen = candidates[0]!;

  // Combined runs without a K-0/K-l host are dropped (run_dropped_no_light_day).
  let units: UnitSet = chosen.units;
  let blocks = chosen.blocks;
  let placed = chosen.placement;
  if (!chosen.hosts) {
    const hosts = units.strength.filter((s) => s.leg !== "heavy").length;
    const keep = units.combined.slice(0, hosts);
    for (const r of units.combined.slice(hosts))
      notices.push({
        code: "run_dropped_no_light_day",
        data: { run_slot_id: r.run_slot_id },
      });
    units = { ...units, combined: keep };
    ({ blocks } = blocksOf(units));
    placed = search(blocks, ctx);
  }

  // Stresstest r2 (A, E), owner 22.12.2026: the user's numbers and running
  // days come first. Units that find no place, or a run that only fits on
  // another day than the named ones, get lighter step by step (U-a-15,
  // AB-40), never fewer; distances that still remain are the last resort.
  const offWish = (p: Placement | null, bs: Block[]) =>
    p === null || ctx.runWeekdays === null
      ? 0
      : bs.filter(
          (b, i) => b.runs.length > 0 && !ctx.runWeekdays!.has(p.days[i]!),
        ).length;
  const settled = () => placed !== null && offWish(placed, blocks) === 0;
  type Step = "Lh" | "Kh" | "Llang";
  const lighter = (from: UnitSet, step: Step): UnitSet | null => {
    const next: UnitSet = {
      ...from,
      runs: [...from.runs],
      strength: from.strength.map((s) => ({ ...s })),
      cardio: [...from.cardio],
    };
    if (step === "Lh") {
      const c = next.cardio.map((x) => x.counts_as_hard).lastIndexOf(true);
      const r = next.runs.map((x) => x.counts_as_hard).lastIndexOf(true);
      if (c >= 0)
        next.cardio[c] = {
          ...next.cardio[c]!,
          intensity: "easy",
          counts_as_hard: false,
        };
      else if (r >= 0) next.runs[r] = easyRunOf(next.runs[r]!);
      else return null;
    } else if (step === "Kh") {
      const s = next.strength.map((x) => x.leg).lastIndexOf("heavy");
      if (s < 0) return null;
      next.strength[s]!.leg = "light";
    } else {
      const r = next.runs.findIndex((x) => x.long);
      if (r < 0) return null;
      // OR-67 W2-09f (i): a long run downgraded to an easy run is no long
      // run any more, so the session time is its budget (R-F63-04): its
      // minutes come down to the session (was 66 min at a budget of 30).
      next.runs[r] = withinSessionBudget(easyRunOf(next.runs[r]!), ownBudget);
    }
    return next;
  };
  const steps: Step[] =
    priority === "running" ? ["Kh", "Lh", "Llang"] : ["Lh", "Kh", "Llang"];
  for (const step of steps)
    while (!settled()) {
      const next = lighter(units, step);
      if (next === null) break;
      notices.push({
        code: "downgraded_for_spacing",
        data: placed === null ? { step } : { step, reason: "run_weekdays" },
      });
      units = next;
      ({ blocks } = blocksOf(units));
      placed = search(blocks, ctx);
    }
  if (!settled() && blocks.length <= allowed.length)
    placed = search(blocks, { ...ctx, relaxed: true });
  while (placed === null || blocks.length > allowed.length) {
    // Drop a unit of the secondary module first (U-a-15); cardio before both.
    const next: UnitSet = {
      ...units,
      runs: [...units.runs],
      strength: [...units.strength],
      cardio: [...units.cardio],
      combined: [...units.combined],
    };
    let dropped: string | null = null;
    if (next.cardio.length > 0) dropped = next.cardio.pop()!.cardio_slot_id;
    else if (priority !== "running" && next.runs.length > 0)
      dropped = next.runs.pop()!.run_slot_id;
    else if (next.strength.length > (priority === "running" ? 0 : 1)) {
      next.strength.pop();
      dropped = "strength";
      if (next.combined.length > next.strength.length) next.combined.pop();
    } else if (next.runs.length > 0) dropped = next.runs.pop()!.run_slot_id;
    if (dropped === null) break;
    notices.push({ code: "unit_dropped_for_spacing", data: { unit: dropped } });
    units = next;
    ({ blocks } = blocksOf(units));
    placed = search(blocks, ctx);
  }
  if (placed === null)
    return hardConflict(
      "days_total_exceeded",
      "Die gewählten Tage reichen für keine gültige Woche.",
      [{ training_days: null }],
      ["Tage frei wählen lassen."],
    );

  // ---------------------------------------------------- days, runs, sessions
  const dayOf = new Map<number, IsoWeekday>();
  placed.days.forEach((d, i) => dayOf.set(i, d));
  const blockByDay = new Map<IsoWeekday, Block>();
  blocks.forEach((b, i) => blockByDay.set(dayOf.get(i)!, b));

  // Strength sessions in week order.
  interface SessionDraft {
    key: string;
    day: IsoWeekday;
    family: Family | "runner";
    leg: LegLoadLevel;
    combined: RunSlot | null;
    runnerHost: RunSlot | null;
  }
  const drafts: SessionDraft[] = [];
  for (const day of WEEK) {
    const b = blockByDay.get(day);
    if (!b) continue;
    if (b.type === "strength")
      drafts.push({
        key: "",
        day,
        family: b.family!,
        leg: b.leg,
        combined: b.runs[0] ?? null,
        runnerHost: null,
      });
    if (b.runner)
      drafts.push({
        key: "",
        day,
        family: "runner",
        leg: "light",
        combined: null,
        runnerHost: b.runs[0]!,
      });
  }
  drafts.forEach((s, i) => (s.key = `S${i + 1}`));

  // Run slots with weekdays; easy runs after heavy legs shortened (F51), long share kept (F48).
  const runCap = easyAfterHeavyCapMin(strengthBeginner);
  const heavyDays = new Set(
    drafts.filter((s) => s.leg === "heavy").map((s) => s.day),
  );
  const placedRuns: RunSlot[] = [];
  for (const day of WEEK) {
    const b = blockByDay.get(day);
    if (!b) continue;
    for (const r of b.runs) {
      const host = drafts.find((s) => s.combined === r);
      let slot: RunSlot = {
        ...r,
        weekday: day,
        after_session_key: host?.key ?? null,
      };
      const prev = (((day + 5) % 7) + 1) as IsoWeekday;
      if (
        !slot.counts_as_hard &&
        !slot.long &&
        heavyDays.has(prev) &&
        slot.minutes_max > runCap
      )
        slot = {
          ...slot,
          minutes_max: runCap,
          minutes_min: Math.min(slot.minutes_min, runCap),
          leg_demanding: isLegDemandingRun({
            run_type: "base",
            minutes: runCap,
          }),
        };
      placedRuns.push(slot);
    }
  }
  const longIdx = placedRuns.findIndex((r) => r.long);
  if (longIdx >= 0) {
    const others = placedRuns
      .filter((_, i) => i !== longIdx)
      .reduce((s, r) => s + r.minutes_max, 0);
    const share = longShareMax(placedRuns.length, runLevel ?? undefined);
    const longMax = placedRuns[longIdx]!.minutes_max;
    // long ≤ share × total  ⇔  long ≤ share × others / (1 − share)
    const limit = Math.floor((share * others) / (1 - share));
    if (longMax > limit && limit > 0) {
      const l = placedRuns[longIdx]!;
      placedRuns[longIdx] = {
        ...l,
        minutes_max: Math.max(l.minutes_min, limit),
      };
    }
  }

  const cardioSlots: CardioSlot[] = [];
  for (const day of WEEK) {
    const b = blockByDay.get(day);
    if (b?.cardio) {
      let c: CardioSlot = { ...b.cardio, weekday: day };
      const prev = (((day + 5) % 7) + 1) as IsoWeekday;
      if (!c.counts_as_hard && heavyDays.has(prev) && c.minutes > runCap)
        c = { ...c, minutes: runCap };
      cardioSlots.push(c);
    }
  }

  // Volume (W2-03); the leg load stays the planned upper bound of the day (TemplateDay.leg_load).
  const volumeOf = () =>
    templateVolume({
      primary_goal: profile.primary_goal,
      secondary_goals: profile.secondary_goals,
      // The finer level only where the planner itself plans as experienced
      // (a re-entry or an unknown level keeps the beginner rows).
      level:
        strengthLevel === "advanced" && profile.volume_level === "intermediate"
          ? "intermediate"
          : (strengthLevel ?? "beginner"),
      priority,
      running,
      focus_muscle_groups: profile.focus_muscle_groups,
      strength_day_loads: strength ? drafts.map((s) => s.leg) : [],
      runs_per_week: placedRuns.length,
      run_minutes_week: running ? runs.run_minutes_week : null,
      session_minutes: profile.session_minutes,
    });
  const volume = volumeOf();
  if (volume.focus.halved)
    notices.push({
      code: "focus_bonus_halved",
      data: { groups: volume.focus.groups.length },
    });
  if (volume.leg_split)
    decisionReasons.push({ reason: "leg_split", priority: 2, data: {} });

  // Mobility (W2-05) with weekdays for sessions (rest days) and after-strength slots.
  const restDays = WEEK.filter((d) => !blockByDay.has(d));
  const strengthDays = drafts
    .filter((s) => s.family !== "runner")
    .map((s) => s.day);
  const legDays = drafts.filter((s) => s.leg !== "none").map((s) => s.day);
  const mobility: MobilitySlot[] = mobilitySlots({
    profile,
    strength_days: strengthDays,
    leg_days: legDays,
    run_days: placedRuns.map((r) => r.weekday!),
    hard_run_days: placedRuns
      .filter((r) => r.counts_as_hard)
      .map((r) => r.weekday!),
  });
  // Strength days without a run first; one with a run after it before a
  // rest day gets a session of its own (click test 23.12.2026: "an
  // Trainingstagen" must not open a day of its own while strength days are left).
  const afterDays = drafts
    .filter((s) => s.family !== "runner")
    .sort((x, y) => Number(x.combined !== null) - Number(y.combined !== null))
    .map((s) => s.day);
  let restI = 0;
  let afterI = 0;
  for (const m of mobility) {
    if (m.kind === "session" && restDays.length > 0)
      m.weekdays = [restDays[restI++ % restDays.length]!];
    if (m.kind === "after_strength") {
      if (afterI < afterDays.length) m.weekdays = [afterDays[afterI++]!];
      else if (restDays.length > 0) {
        m.kind = "session";
        m.weekdays = [restDays[restI++ % restDays.length]!];
      }
    }
  }

  // Sessions (W2-05) with the inputs of OR-27. W2-09a builds them in passes:
  // table sets → sets fitted to T and to the leg sets of each day (A-01,
  // A-02, B-19) → slots kept for the weekly patterns (A-07). T, the leg sets
  // of the days and of the week are then read off the final slots (U-b-7).
  const finisherKeys = new Set(
    drafts
      .filter((s) => s.family !== "runner" && s.combined === null)
      .slice(0, cardioResult.finisher_sessions)
      .map((s) => s.key),
  );
  const placeOf = (day: IsoWeekday): Place | null =>
    profile.environment === "mixed"
      ? (profile.place_by_weekday?.[day] ?? "home")
      : profile.environment;
  const legDaySet = new Set(
    drafts.filter((s) => s.leg !== "none").map((s) => s.day),
  );
  const near = (d: IsoWeekday) =>
    [1, 2].some(
      (g) =>
        legDaySet.has((((d - 1 + g) % 7) + 1) as IsoWeekday) ||
        legDaySet.has((((d - 1 - g + 14) % 7) + 1) as IsoWeekday),
    );
  // A-16 (W2-09a): before runner_strength falls away for time, the easy run
  // next to it comes down to its minimum duration.
  for (const s of drafts) {
    if (s.family !== "runner" || !s.runnerHost) continue;
    const idx = placedRuns.findIndex(
      (r) => r.run_slot_id === s.runnerHost!.run_slot_id,
    );
    if (idx < 0) continue;
    const host = placedRuns[idx]!;
    const planned = runs.planned_min[host.run_slot_id] ?? host.minutes_min;
    if (profile.session_minutes - planned >= RUNNER_STRENGTH_MIN[0]) continue;
    const fit = Math.max(
      host.minutes_min,
      profile.session_minutes - RUNNER_STRENGTH_MIN[0],
    );
    if (fit >= planned) continue;
    runs.planned_min[host.run_slot_id] = fit;
    placedRuns[idx] = {
      ...host,
      minutes_max: Math.max(host.minutes_min, Math.min(host.minutes_max, fit)),
    };
  }

  interface SessionPass {
    sessions: SessionTemplate[];
    results: Map<string, SessionSlotsResult>;
    notices: Notice[];
    mobility: MobilitySlot[];
    restI: number;
  }
  const rankCache: NonNullable<SessionSlotsInput["rank_cache"]> = new Map();
  /** Places whose hip thrust gave way to an exercise for the hamstrings too. */
  const hamstringPlaces = new Set<string>();
  /** A hard or long run comes the day after. */
  const dayBeforeHardRun = (s: SessionTemplate): boolean =>
    s.weekday !== null &&
    placedRuns.some(
      (r) => r.weekday === (s.weekday! % 7) + 1 && (r.counts_as_hard || r.long),
    );
  /** Small places done in turn with another small exercise of their day. */
  const pairPlaces = new Set<string>();
  const buildSessions = (
    setsBySlot: Readonly<Record<string, number>> | undefined,
    keep: ReadonlySet<string>,
    prefer: Readonly<Record<string, Pattern>> = {},
    withOffers = false,
    runnerPlaces: Readonly<Record<string, RunnerPlace>> = {},
  ): SessionPass => {
    const pass: SessionPass = {
      sessions: [],
      results: new Map(),
      notices: [],
      mobility: mobility.map((m) => ({ ...m, weekdays: [...m.weekdays] })),
      restI,
    };
    const fullIndex = { heavy: 0 };
    const usedRunner: StrengthRunnerSlotType[] = [];
    const templateCount = new Map<SessionTemplateKey, number>();
    let upperSeen = 0;
    for (const s of drafts) {
      let order: SessionTemplateKey[];
      if (s.family === "runner") order = ["runner_strength"];
      else if (s.family === "full") {
        if (s.leg === "heavy") {
          const rot: SessionTemplateKey[] = ["fb_a", "fb_b", "fb_c"];
          const i = fullIndex.heavy++ % 3;
          order = [...rot.slice(i), ...rot.slice(0, i)];
        } else order = ["fb_light"];
      } else if (s.family === "lower")
        order = [s.leg === "heavy" ? "lower_heavy" : "lower_light"];
      else if (s.family === "legs")
        order = [s.leg === "heavy" ? "legs_heavy" : "legs_light"];
      else if (s.family === "upper") order = ["upper"];
      else if (s.family === "push") order = ["push", "upper"];
      else order = ["pull", "upper"];
      const place = placeOf(s.day);
      const template = pickTemplate(order, {
        profile,
        catalog,
        level: strengthLevel,
        place,
        leg_load: s.leg,
        session_key: s.key,
      });
      const count = (templateCount.get(template) ?? 0) + 1;
      templateCount.set(template, count);
      const runnerRun = s.runnerHost
        ? placedRuns.find((r) => r.run_slot_id === s.runnerHost!.run_slot_id)
        : null;
      // A-03 (W2-09a): a combined session has the whole session as budget;
      // the run (+5 min change) is counted once, in the estimate (G-9, R-F63-04).
      const budget =
        s.family === "runner"
          ? Math.min(
              RUNNER_STRENGTH_MIN[1],
              Math.max(
                0,
                profile.session_minutes -
                  (runnerRun
                    ? (runs.planned_min[runnerRun.run_slot_id] ??
                      runnerRun.minutes_min)
                    : 0),
              ),
            )
          : profile.session_minutes;
      const after = pass.mobility.find(
        (m) => m.kind === "after_strength" && m.weekdays.includes(s.day),
      );
      if (template === "upper") upperSeen += 1;
      const result = sessionSlots({
        session_key: s.key,
        template,
        profile,
        catalog,
        level: strengthLevel,
        strength_sessions: drafts.filter((d) => d.family !== "runner").length,
        leg_days: drafts.filter(
          (d) =>
            d.leg === "heavy" && (d.family === "lower" || d.family === "legs"),
        ).length,
        leg_day_no: drafts
          .filter(
            (d) =>
              d.leg === "heavy" &&
              (d.family === "lower" || d.family === "legs"),
          )
          .indexOf(s),
        overhead_elsewhere:
          template === "upper"
            ? upperSeen % 2 === 0
            : template === "fb_light" &&
              (count > 1 ||
                drafts.filter((d) => d.family === "full" && d.leg === "heavy")
                  .length >= 2),
        weekday: s.day,
        leg_load: s.leg,
        place,
        wave_day:
          template === "runner_strength" ? null : count % 2 === 1 ? "A" : "B",
        budget_min: budget,
        combine_run_min: s.combined !== null ? runs.combine_run_min : null,
        cardio_finisher_min: finisherKeys.has(s.key)
          ? cardioResult.cardio_finisher_min
          : null,
        mobility_after_min: after?.minutes ?? null,
        swap_pull_planes: template === "upper" && upperSeen % 2 === 0,
        leg_day_within_48h: near(s.day),
        priority,
        used_runner_types: [...usedRunner],
        rank_cache: rankCache,
        ...(setsBySlot ? { sets_by_slot: setsBySlot } : {}),
        ...(withOffers ? { with_offers: true } : {}),
        ...(Object.keys(runnerPlaces).length > 0
          ? { runner_places: runnerPlaces }
          : {}),
        ...(keep.size > 0 ? { keep_slots: [...keep] } : {}),
        ...(hamstringPlaces.size > 0
          ? { hamstring_places: hamstringPlaces }
          : {}),
        ...(pairPlaces.size > 0 ? { pair_places: pairPlaces } : {}),
        ...(Object.keys(prefer).length > 0 ? { prefer_patterns: prefer } : {}),
      });
      if (
        s.family === "runner" &&
        (result.unit_dropped || budget < RUNNER_STRENGTH_MIN[0])
      ) {
        // R-F9-03: runner_strength falls away when the time is short.
        pass.notices.push({
          code: "runner_strength_dropped_time",
          data: { unit: s.key, reason: "time" },
        });
        continue;
      }
      for (const notice of result.notices) pass.notices.push(notice);
      if (result.mobility_moved && after) {
        after.kind = "session";
        after.weekdays =
          restDays.length > 0
            ? [restDays[pass.restI++ % restDays.length]!]
            : [];
      }
      // Places given to running afterwards leave the other choices alone.
      if (s.family === "runner")
        for (const slot of result.session.slots)
          if (slot.runner_slot_type !== null)
            usedRunner.push(slot.runner_slot_type);
      pass.results.set(s.key, result);
      pass.sessions.push({
        ...result.session,
        weekday: s.day,
        leg_load: s.leg,
        supplementary: s.family === "runner",
      });
    }
    return pass;
  };

  const byId = new Map(catalog.map((e) => [e.exercise_id, e]));
  const musclesOf = (id: string) => {
    const e = byId.get(id);
    return {
      primary: e?.primary_muscles ?? [],
      // 05.12.2026: a core exercise steadies the shoulders, it does not train
      // them: that half credit would let the 20-set cap of the shoulders eat
      // the sets of a back or chest focus.
      secondary: (e?.secondary_muscles ?? []).filter(
        (m) => !(m === "shoulders" && e && traitsOf(e).pattern === "core"),
      ),
    };
  };
  const itemsOf = (session: SessionTemplate, pass: SessionPass) => {
    const reps = pass.results.get(session.session_key)!.representatives;
    return session.slots.map((slot) => ({
      exercise_id: reps[slot.slot_id] ?? "",
      sets: slot.sets_target,
      reps_max: slot.reps_max,
      target_rir: slot.target_rir,
      target_seconds: slot.target_seconds,
      warmup_drill: false,
    }));
  };
  /** Credits of one set; `building` as the steps below count them. */
  const creditOf = (
    id: string,
    building = true,
  ): Partial<Record<VolumeGroup, number>> => {
    const credit = fractionalSets(
      [
        {
          exercise_id: id,
          sets: 1,
          reps_max: 10,
          target_rir: 2,
          target_seconds: null,
          warmup_drill: false,
        },
      ],
      musclesOf,
      volume.leg_split,
      building,
    );
    const out: Partial<Record<VolumeGroup, number>> = {};
    for (const [g, v] of Object.entries(credit))
      if (v !== null && v !== undefined) out[g as VolumeGroup] = v;
    return out;
  };
  /** The small muscle an exercise trains on its own; null for a compound. */
  const smallWorkOf = (id: string): string | null => {
    const exercise = byId.get(id);
    if (!exercise) return null;
    const t = traitsOf(exercise);
    if (["knee_flexion", "knee_extension", "calves"].includes(t.pattern))
      return t.pattern;
    if (t.pattern !== "isolation_upper") return null;
    if (t.delt_head) return `delt:${t.delt_head}`;
    return (
      exercise.primary_muscles.find((m) => m === "biceps" || m === "triceps") ??
      null
    );
  };
  const isLegExercise = (id: string) =>
    musclesOf(id).primary.some((m) =>
      (LEG_MUSCLES as readonly string[]).includes(m),
    );

  const first = buildSessions(undefined, new Set());
  // Targets: T capped to the sessions that train a group (U-b-7, R-F23-01).
  const frequency: Partial<Record<VolumeGroup, number>> = {};
  const fitSlots: FitSlot[] = [];
  const capacity = drafts.map(() => 0);
  drafts.forEach((draft, index) => {
    const session = first.sessions.find((x) => x.session_key === draft.key);
    if (!session) return;
    const reps = first.results.get(session.session_key)!.representatives;
    const seen = new Set<VolumeGroup>();
    for (const slot of session.slots) {
      const id = reps[slot.slot_id] ?? "";
      const credits = creditOf(id);
      const leg = isLegExercise(id);
      for (const [g, v] of Object.entries(credits))
        if ((v ?? 0) >= 1) seen.add(g as VolumeGroup);
      if (leg) capacity[index]! += slot.sets_max;
      // 05.12.2026: with only one back plane chosen (width = vertical pulls,
      // thickness = rows), the other plane gives way first when sets are cut.
      const detail = profile.focus_detail ?? [];
      const wantWidth = detail.includes("back_width");
      const wantThick = detail.includes("back_thickness");
      const plane = byId.has(id) ? traitsOf(byId.get(id)!).pattern : null;
      const giveWay =
        wantWidth !== wantThick &&
        (wantWidth ? plane === "pull_horizontal" : plane === "pull_vertical");
      fitSlots.push({
        ...(giveWay ? { give_way: true } : {}),
        slot_id: slot.slot_id,
        session: index,
        role: slot.role,
        sets_min: slot.sets_min,
        sets_max: slot.sets_max,
        credits,
        leg,
      });
    }
    if (!session.supplementary)
      for (const g of seen) frequency[g] = (frequency[g] ?? 0) + 1;
  });
  const targets: Partial<Record<VolumeGroup, number>> = {};
  for (const [g, entry] of Object.entries(volume.weekly_sets) as Array<
    [VolumeGroup, NonNullable<WeekTemplate["weekly_sets"][VolumeGroup]>]
  >)
    targets[g] =
      frequency[g] === undefined
        ? entry.target
        : capToSessions(entry, frequency[g]!, strengthLevel ?? "beginner")
            .target;
  // G-2: the week's leg sets over the days, within what their slots hold.
  const dayCaps = drafts.map((_, i) =>
    Math.min(volume.day_leg_caps[i] ?? 0, capacity[i]!),
  );
  const legTotal =
    volume.leg_sets_per_week === null
      ? null
      : Math.min(
          volume.leg_sets_per_week,
          dayCaps.reduce((a, b) => a + b, 0),
        );
  // F27: a light day carries 1 to 5 leg sets, so it keeps at least one leg
  // slot (two sets) even when G-2 gives the heavy days everything (W2-09a,
  // was known: light day with 0 leg sets).
  const dayLegTargets: (number | null)[] =
    legTotal === null
      ? drafts.map(() => null)
      : distributeLegSets(
          legTotal,
          drafts.map((d) => d.leg),
          dayCaps,
        ).map((n, i) =>
          drafts[i]!.leg === "light" && dayCaps[i]! > 0
            ? Math.max(n, Math.min(2, dayCaps[i]!))
            : n,
        );
  const focusMargin: Partial<Record<VolumeGroup, number>> = {};
  for (const g of volume.focus.groups)
    focusMargin[g] = focusMarginOf(volume.focus.applied_bonus[g] ?? 0);
  const rangeMin: Partial<Record<VolumeGroup, number>> = {};
  for (const [g, entry] of Object.entries(volume.weekly_sets))
    if (entry) rangeMin[g as VolumeGroup] = entry.range_min;
  const setsBySlot = fitWeekSets({
    slots: fitSlots,
    day_leg_sets: dayLegTargets,
    targets,
    focus: volume.focus.groups,
    focus_margin: focusMargin,
    range_min: rangeMin,
  });
  // OR-65 W2-09e (h), R-F80-11: a group without a week target (arms, core,
  // calves) stays at 20 primary sets at most; compound pulls credit the arms
  // fully, so the slots that train only such a group give way first.
  {
    const tableSets = new Map(
      first.sessions.flatMap((x) =>
        x.slots.map((slot) => [slot.slot_id, slot.sets_target] as const),
      ),
    );
    const setsOf = (id: string) => setsBySlot[id] ?? tableSets.get(id) ?? 0;
    const full = (credit: number | undefined) => (credit ?? 0) >= 1 - 1e-9;
    const noTarget = new Set<VolumeGroup>();
    for (const slot of fitSlots)
      for (const [g, v] of Object.entries(slot.credits))
        if (full(v) && !(g in volume.weekly_sets))
          noTarget.add(g as VolumeGroup);
    for (const group of noTarget) {
      const carriers = fitSlots.filter((x) => full(x.credits[group]));
      let total = carriers.reduce((sum, x) => sum + setsOf(x.slot_id), 0);
      const only = carriers.filter(
        (x) =>
          x.role === "accessory" &&
          !Object.entries(x.credits).some(
            ([g, v]) => g !== group && full(v) && g in volume.weekly_sets,
          ),
      );
      while (total > WEEKLY_SETS_HARD_CAP_NO_WISH) {
        const next = only
          .filter((x) => setsOf(x.slot_id) > 0)
          .sort((a, b) => setsOf(b.slot_id) - setsOf(a.slot_id))[0];
        if (next === undefined) break;
        // Never below the floor of a slot: then the slot leaves the week.
        const now = setsOf(next.slot_id);
        const to = now - 1 < SLOT_SETS_FLOOR ? 0 : now - 1;
        setsBySlot[next.slot_id] = to;
        total -= now - to;
      }
    }
  }
  let final = buildSessions(setsBySlot, new Set());

  // A-07 (W2-09a, U-a-5, E6 2.13 Zeit Nr. 3): a slot that carried the last
  // slot of a weekly pattern comes back (time shortening keeps it).
  const fullCount = final.sessions.filter((s) => !s.supplementary).length;
  const needs: Pattern[][] =
    fullCount === 0
      ? []
      : [
          ["squat"],
          ["hinge", "hip_extension"],
          ["push_horizontal"],
          ["pull_vertical", "pull_horizontal"],
          ...(fullCount >= 3
            ? [["pull_vertical"] as Pattern[], ["pull_horizontal"] as Pattern[]]
            : []),
        ];
  const weekPatterns = (pass: SessionPass) =>
    new Set(
      pass.sessions
        .filter((s) => !s.supplementary)
        .flatMap((s) => s.slots.map((x) => x.pattern)),
    );
  const keep = new Set<string>();
  const prefer: Record<string, Pattern> = {};
  const restoredSets: Record<string, number> = { ...setsBySlot };
  const present = weekPatterns(final);
  // 22.12.2026: one or two strength days hold every basic movement of the
  // week, next to a run in small doses. What no place of theirs carries takes
  // one the session could still open.
  const fewDays = fullCount > 0 && fullCount <= FULL_WEEK_MAX_DAYS;
  const offered =
    fewDays && needs.some((n) => !n.some((p) => present.has(p)))
      ? buildSessions(setsBySlot, new Set(), {}, true)
      : null;
  for (const need of needs) {
    if (need.some((p) => present.has(p))) continue;
    let restored: string | null = null;
    // Dropped for time in this pass or already in the first pass (then the
    // fit never saw it), or fitted to 0 sets. The session with the most time
    // left takes it, one restored slot per session first.
    const slack = (key: string) =>
      (final.results.get(key)?.time.budget_ratio ?? 1) +
      [...keep].filter((id) => id.startsWith(`${key}-`)).length;
    const bySlack = final.sessions
      .filter((x) => !x.supplementary)
      .sort((a, b) => slack(a.session_key) - slack(b.session_key));
    for (const session of bySlack) {
      if (restored !== null) continue;
      const key = session.session_key;
      const firstSession = first.sessions.find((x) => x.session_key === key);
      const options: Array<{ slot: SessionSlot; exercise_id: string }> = [
        ...final.results.get(key)!.dropped,
        ...(first.results.get(key)?.dropped ?? []),
        ...(firstSession?.slots ?? [])
          .filter((x) => setsBySlot[x.slot_id] === 0)
          .map((x) => ({
            slot: x,
            exercise_id:
              first.results.get(key)!.representatives[x.slot_id] ?? "",
          })),
        ...(offered?.results.get(key)?.offers ?? []).map((o) => ({
          exercise_id: o.exercise_id,
          slot: {
            ...o.slot,
            pattern: traitsOf(byId.get(o.exercise_id)!).pattern,
          },
        })),
      ];
      const hit = options.find((d) => need.includes(d.slot.pattern));
      if (!hit) continue;
      // Room on a light day: its other leg places come down to two sets.
      if (
        fewDays &&
        session.leg_load === "light" &&
        isLegExercise(hit.exercise_id)
      ) {
        const reps = final.results.get(key)!.representatives;
        const legSlots = session.slots.filter((x) =>
          isLegExercise(reps[x.slot_id] ?? ""),
        );
        if (SLOT_SETS_FLOOR * (legSlots.length + 1) <= LEG_DAY_CAP_LIGHT) {
          for (const x of legSlots)
            restoredSets[x.slot_id] = Math.min(x.sets_target, SLOT_SETS_FLOOR);
          restoredSets[hit.slot.slot_id] = SLOT_SETS_FLOOR;
          restored = hit.slot.slot_id;
          present.add(hit.slot.pattern);
          continue;
        }
      }
      // OR-53 Nr. 5 (W2-09b): unknown leg sets are unknown, not 0, so an
      // unknown light day takes no extra leg slot.
      const legNow = legSetsOf(itemsOf(session, final), musclesOf);
      if (
        isLegExercise(hit.exercise_id) &&
        session.leg_load === "light" &&
        (legNow === null || legNow + SLOT_SETS_FLOOR > LEG_DAY_CAP_LIGHT)
      )
        continue;
      restoredSets[hit.slot.slot_id] = SLOT_SETS_FLOOR;
      restored = hit.slot.slot_id;
      present.add(hit.slot.pattern);
    }
    if (restored !== null) keep.add(restored);
    else {
      // No slot of the pattern fell away: a kept slot that may take it
      // (fb_light's any-leg slot) gets it, if its own pattern has another
      // carrier in the week.
      const all = final.sessions
        .filter((x) => !x.supplementary)
        .flatMap((x) => x.slots);
      const free = (slot: SessionSlot) =>
        all.filter((y) => y.pattern === slot.pattern).length > 1 ||
        !needs.some((n) => n.includes(slot.pattern));
      for (const session of bySlack) {
        const slot = session.slots.find(
          (x) =>
            !(x.slot_id in prefer) &&
            free(x) &&
            need.some((p) => x.filter.patterns.includes(p)),
        );
        if (!slot) continue;
        const p = need.find((q) => slot.filter.patterns.includes(q))!;
        prefer[slot.slot_id] = p;
        keep.add(slot.slot_id);
        present.add(p);
        break;
      }
    }
  }
  if (keep.size > 0) {
    // The rebuilt pass must not push out the last carrier of another weekly
    // pattern (R-F26-05): those slots are kept too.
    for (const need of needs) {
      const carriers = final.sessions
        .filter((x) => !x.supplementary)
        .flatMap((x) => x.slots.filter((y) => need.includes(y.pattern)));
      if (carriers.length === 1) keep.add(carriers[0]!.slot_id);
    }
    final = buildSessions(restoredSets, keep, prefer);
  }
  // OR-65 W2-09e (c), R-F70-04: a beginner with three or more full strength
  // sessions trains every main group twice a week. A slot dropped for time
  // (or fitted to 0 sets) in a session that does not train the group yet
  // comes back with the floor of sets and is kept, like A-07.
  if ((strengthLevel ?? "beginner") === "beginner" && fullCount >= 3) {
    const trainedBy = (session: SessionTemplate): Set<VolumeGroup> => {
      const reps = final.results.get(session.session_key)!.representatives;
      const out = new Set<VolumeGroup>();
      for (const slot of session.slots) {
        const id = reps[slot.slot_id];
        if (id === undefined || slot.sets_target <= 0) continue;
        for (const [g, credit] of Object.entries(creditOf(id)))
          if ((credit ?? 0) >= 1 - 1e-9) out.add(g as VolumeGroup);
      }
      return out;
    };
    const full = final.sessions.filter((x) => !x.supplementary);
    const trained = new Map(full.map((x) => [x.session_key, trainedBy(x)]));
    let added = false;
    for (const group of Object.keys(volume.weekly_sets) as VolumeGroup[]) {
      let count = full.filter((x) =>
        trained.get(x.session_key)!.has(group),
      ).length;
      const bySlack = [...full].sort(
        (a, b) =>
          (final.results.get(a.session_key)?.time.budget_ratio ?? 1) -
          (final.results.get(b.session_key)?.time.budget_ratio ?? 1),
      );
      for (const session of bySlack) {
        if (count >= BEGINNER_GROUP_FREQUENCY) break;
        const key = session.session_key;
        if (trained.get(key)!.has(group)) continue;
        const firstSession = first.sessions.find((x) => x.session_key === key);
        const options: Array<{ slot: SessionSlot; exercise_id: string }> = [
          ...final.results.get(key)!.dropped,
          ...(first.results.get(key)?.dropped ?? []),
          ...(firstSession?.slots ?? [])
            .filter((x) => restoredSets[x.slot_id] === 0)
            .map((x) => ({
              slot: x,
              exercise_id:
                first.results.get(key)!.representatives[x.slot_id] ?? "",
            })),
        ];
        const legNow = legSetsOf(itemsOf(session, final), musclesOf);
        const hit = options.find(
          (o) =>
            !keep.has(o.slot.slot_id) &&
            (creditOf(o.exercise_id)[group] ?? 0) >= 1 - 1e-9 &&
            !(
              isLegExercise(o.exercise_id) &&
              session.leg_load === "light" &&
              (legNow === null || legNow + SLOT_SETS_FLOOR > LEG_DAY_CAP_LIGHT)
            ),
        );
        if (!hit) continue;
        restoredSets[hit.slot.slot_id] = SLOT_SETS_FLOOR;
        keep.add(hit.slot.slot_id);
        for (const g of Object.keys(creditOf(hit.exercise_id)))
          if ((creditOf(hit.exercise_id)[g as VolumeGroup] ?? 0) >= 1 - 1e-9)
            trained.get(key)!.add(g as VolumeGroup);
        count += 1;
        added = true;
      }
    }
    if (added) {
      for (const need of needs) {
        const carriers = final.sessions
          .filter((x) => !x.supplementary)
          .flatMap((x) => x.slots.filter((y) => need.includes(y.pattern)));
        if (carriers.length === 1) keep.add(carriers[0]!.slot_id);
      }
      // OR-67 W2-09f (c): the rebuilt pass must not push out a slot that
      // gives a group its second session (time shortening of short
      // sessions), so the carriers of a group at the minimum are kept too,
      // unless that puts a session above its block limit (R-F63-03; then
      // the time wins, as before).
      const guard = new Set<string>();
      for (const group of Object.keys(volume.weekly_sets) as VolumeGroup[]) {
        const carriers = full.flatMap((x) => {
          const reps = final.results.get(x.session_key)!.representatives;
          const slot = x.slots.find((y) => {
            const id = reps[y.slot_id];
            return (
              id !== undefined &&
              y.sets_target > 0 &&
              (creditOf(id)[group] ?? 0) >= 1 - 1e-9
            );
          });
          return slot === undefined ? [] : [slot.slot_id];
        });
        if (carriers.length <= BEGINNER_GROUP_FREQUENCY)
          for (const id of carriers) if (!keep.has(id)) guard.add(id);
      }
      const blocked = (pass: SessionPass, key: string) => {
        const s = pass.sessions.find((x) => x.session_key === key);
        const ratio = pass.results.get(key)?.time.budget_ratio ?? null;
        if (s === undefined || ratio === null) return false;
        return (
          ratio >
          (s.budget_min <= SHORT_SESSION_MAX_MIN
            ? SHORT_SESSION_MAX_RATIO
            : TIME_OVERRIDABLE_ABOVE)
        );
      };
      const guarded =
        guard.size === 0
          ? null
          : buildSessions(restoredSets, new Set([...keep, ...guard]), prefer);
      const anyBlocked =
        guarded !== null &&
        guarded.sessions.some((s) => blocked(guarded, s.session_key));
      const plain =
        guarded === null || anyBlocked
          ? buildSessions(restoredSets, keep, prefer)
          : null;
      const worse =
        guarded !== null &&
        anyBlocked &&
        guarded.sessions.some(
          (s) =>
            blocked(guarded, s.session_key) && !blocked(plain!, s.session_key),
        );
      if (guarded !== null && !worse) {
        for (const id of guard) keep.add(id);
        final = guarded;
      } else final = plain!;
    }
    // OR-67 W2-09f (c, rest): where no slot fell away, a kept slot with a
    // choice of patterns (fb_light's any-leg slot) takes a pattern that
    // trains the group, if no group falls below twice a week by it, every
    // weekly pattern keeps its carrier and no session becomes tight (split
    // legs: both light days took the back chain, the front chain stayed at
    // one session).
    const trainedIn = (pass: SessionPass, session: SessionTemplate) => {
      const reps = pass.results.get(session.session_key)!.representatives;
      const out = new Set<VolumeGroup>();
      for (const slot of session.slots) {
        const id = reps[slot.slot_id];
        if (id === undefined || slot.sets_target <= 0) continue;
        for (const [g, credit] of Object.entries(creditOf(id)))
          if ((credit ?? 0) >= 1 - 1e-9) out.add(g as VolumeGroup);
      }
      return out;
    };
    const countIn = (pass: SessionPass) => {
      const out = new Map<VolumeGroup, number>();
      for (const s of pass.sessions)
        if (!s.supplementary)
          for (const g of trainedIn(pass, s)) out.set(g, (out.get(g) ?? 0) + 1);
      return out;
    };
    const carriedIn = (pass: SessionPass) => {
      const out = new Set<Pattern>();
      for (const s of pass.sessions) {
        if (s.supplementary) continue;
        const reps = pass.results.get(s.session_key)!.representatives;
        for (const slot of s.slots) {
          const exercise = byId.get(reps[slot.slot_id] ?? "");
          if (exercise === undefined || slot.sets_target <= 0) continue;
          const traits = traitsOf(exercise);
          if (traits.measure === "reps") out.add(traits.pattern);
        }
      }
      return out;
    };
    const groups = Object.keys(volume.weekly_sets) as VolumeGroup[];
    for (const group of groups) {
      const now = countIn(final);
      if ((now.get(group) ?? 0) >= BEGINNER_GROUP_FREQUENCY) continue;
      const carried = carriedIn(final);
      const covered = needs.filter((need) => need.some((p) => carried.has(p)));
      const bySlack = final.sessions
        .filter((x) => !x.supplementary)
        .sort(
          (a, b) =>
            (final.results.get(a.session_key)?.time.budget_ratio ?? 1) -
            (final.results.get(b.session_key)?.time.budget_ratio ?? 1),
        );
      let swapped: SessionPass | null = null;
      for (const session of bySlack) {
        if (swapped !== null) break;
        if (trainedIn(final, session).has(group)) continue;
        for (const slot of session.slots) {
          if (swapped !== null) break;
          if (slot.slot_id in prefer || slot.sets_target <= 0) continue;
          for (const p of slot.filter.patterns) {
            if (p === slot.pattern) continue;
            const tryPrefer = { ...prefer, [slot.slot_id]: p };
            const tryKeep = new Set([...keep, slot.slot_id]);
            const trial = buildSessions(restoredSets, tryKeep, tryPrefer);
            const after = countIn(trial);
            const carriedAfter = carriedIn(trial);
            const ok =
              (after.get(group) ?? 0) > (now.get(group) ?? 0) &&
              groups.every(
                (g) =>
                  (after.get(g) ?? 0) >=
                  Math.min(BEGINNER_GROUP_FREQUENCY, now.get(g) ?? 0),
              ) &&
              covered.every((need) => need.some((q) => carriedAfter.has(q))) &&
              trial.sessions.every(
                (s) =>
                  trial.results.get(s.session_key)?.tight !== true ||
                  final.results.get(s.session_key)?.tight === true,
              );
            if (!ok) continue;
            prefer[slot.slot_id] = p;
            keep.add(slot.slot_id);
            swapped = trial;
            break;
          }
        }
      }
      if (swapped !== null) final = swapped;
    }
  }
  // OR-67 W2-09f, R-F80-11 (U-b-8): a slot brought back for a weekly pattern
  // or for R-F70-04 never pushes a group with a week target above 20 sets
  // (the fit never saw it: a hinge restored on a lower day credits the back
  // fully). An accessory that trains only that group gives way, the one
  // with the most sets first; a slot brought back stays.
  if (keep.size > 0) {
    const plannedOf = () => {
      const out: Partial<Record<VolumeGroup, number>> = {};
      for (const s of final.sessions)
        for (const [g, v] of Object.entries(
          fractionalSets(itemsOf(s, final), musclesOf, volume.leg_split, true),
        ))
          out[g as VolumeGroup] = (out[g as VolumeGroup] ?? 0) + (v ?? 0);
      return out;
    };
    const full = (v: number | undefined) => (v ?? 0) >= 1 - 1e-9;
    const setsNow = (slot: SessionSlot) =>
      restoredSets[slot.slot_id] ?? slot.sets_target;
    let lowered = false;
    const planned = plannedOf();
    for (const group of Object.keys(volume.weekly_sets) as VolumeGroup[]) {
      if (group.startsWith("legs")) continue;
      let over = (planned[group] ?? 0) - WEEKLY_SETS_HARD_CAP_NO_WISH;
      if (over <= 1e-9) continue;
      const only = final.sessions
        .flatMap((s) => {
          const reps = final.results.get(s.session_key)!.representatives;
          return s.slots.map((slot) => ({ slot, id: reps[slot.slot_id] }));
        })
        .filter(
          ({ slot, id }) =>
            id !== undefined &&
            slot.role === "accessory" &&
            !keep.has(slot.slot_id) &&
            slot.sets_target > 0 &&
            full(creditOf(id)[group]) &&
            !Object.entries(creditOf(id)).some(
              ([g, v]) => g !== group && full(v) && g in volume.weekly_sets,
            ),
        );
      while (over > 1e-9) {
        const next = only
          .filter(({ slot }) => setsNow(slot) > 0)
          .sort((a, b) => setsNow(b.slot) - setsNow(a.slot))[0];
        if (next === undefined) break;
        const now = setsNow(next.slot);
        const to = now - 1 < SLOT_SETS_FLOOR ? 0 : now - 1;
        restoredSets[next.slot.slot_id] = to;
        over -= now - to;
        lowered = true;
      }
    }
    if (lowered) final = buildSessions(restoredSets, keep, prefer);
  }
  // Sessions per group of a pass (full credit, sets > 0, no add-on unit):
  // R-F70-04 as the check counts it.
  const frequencyIn = (pass: SessionPass): Map<VolumeGroup, number> => {
    const out = new Map<VolumeGroup, number>();
    for (const session of pass.sessions) {
      if (session.supplementary) continue;
      const reps = pass.results.get(session.session_key)!.representatives;
      const trained = new Set<VolumeGroup>();
      for (const slot of session.slots) {
        const id = reps[slot.slot_id];
        if (id === undefined || slot.sets_target <= 0) continue;
        for (const [g, credit] of Object.entries(creditOf(id)))
          if ((credit ?? 0) >= 1 - 1e-9) trained.add(g as VolumeGroup);
      }
      for (const g of trained) out.set(g, (out.get(g) ?? 0) + 1);
    }
    return out;
  };
  const manyBeginnerDays =
    strengthLevel === "beginner" &&
    counts.k > BEGINNER_MAX_STRENGTH_DAYS_DEFAULT;
  const beforeCap = final;
  const frequencyBeforeCap = frequencyIn(final);
  // B-06 (W3-09c, R-F80-11, U-b-8): after every restore no group stays
  // above 20 weekly sets: a group with a week target counted with its
  // fractional credits (its band ends at 20), a group without one (arms,
  // core, calves) with its primary credits (OR-64 Nr. 2). Sets come off a
  // carrier one at a time: slots that train no focus group first, then
  // accessories before secondaries before the main lift, the most sets
  // first; never below two sets (R-F74-01, SLOT_SETS_FLOOR).
  for (let round = 0; round < 60; round += 1) {
    const totals = new Map<VolumeGroup, number>();
    const carriers: Array<{
      slot: SessionSlot;
      credits: Partial<Record<VolumeGroup, number>>;
    }> = [];
    for (const session of final.sessions) {
      const reps = final.results.get(session.session_key)!.representatives;
      for (const slot of session.slots) {
        const id = reps[slot.slot_id];
        if (id === undefined || slot.sets_target <= 0) continue;
        const credits = creditOf(id);
        carriers.push({ slot, credits });
        for (const [g, v] of Object.entries(credits) as Array<
          [VolumeGroup, number]
        >) {
          const counted = g in volume.weekly_sets ? v : v >= 1 - 1e-9 ? 1 : 0;
          // 05.12.2026 (Kevin): half credits of a focus slot do not count
          // against the cap of a group that is no focus (as in the fit).
          const focusSlot = volume.focus.groups.some(
            (f) => (credits[f] ?? 0) >= 1 - 1e-9,
          );
          if (v < 1 - 1e-9 && focusSlot && !volume.focus.groups.includes(g))
            continue;
          totals.set(g, (totals.get(g) ?? 0) + counted * slot.sets_target);
        }
      }
    }
    // Kevin 05.12.2026: a chosen focus is the wish that lifts the cap.
    // A beginner with more strength days than advised (owner, 22.12.2026)
    // keeps the days, not more sets: the upper end of the beginner range.
    const capOf = (g: VolumeGroup) =>
      volume.focus.groups.includes(g)
        ? WEEKLY_SETS_CAP_FOCUS
        : manyBeginnerDays
          ? (volume.weekly_sets[g]?.range_max ?? WEEKLY_SETS_HARD_CAP_NO_WISH) +
            // Press, side and rear delts at two sets each, next to what the
            // presses and rows add (Kevin 25.12.2026).
            (g === "shoulders" ? SLOT_SETS_FLOOR : 0)
          : WEEKLY_SETS_HARD_CAP_NO_WISH;
    const group = [...totals.entries()]
      .filter(([g, v]) => v > capOf(g) + 1e-9)
      .map(([g]) => g)
      .sort()[0];
    if (group === undefined) break;
    const withTarget = group in volume.weekly_sets;
    // Above its focus cap a focus group gives way on its own exercises
    // first (lateral raise before bench press).
    const ownFirst = volume.focus.groups.includes(group);
    const roleRank = { accessory: 0, secondary: 1, main: 2 } as const;
    const ownWork = (c: (typeof carriers)[number]) =>
      (c.credits[group] ?? 0) >= 1 - 1e-9 ? 1 : 0;
    const focusOf = (c: (typeof carriers)[number]) =>
      volume.focus.groups.some((f) => (c.credits[f] ?? 0) >= 1 - 1e-9) ? 1 : 0;
    const next = carriers
      .filter(
        (c) =>
          c.slot.sets_target > SLOT_SETS_FLOOR &&
          (withTarget
            ? (c.credits[group] ?? 0) > 0
            : (c.credits[group] ?? 0) >= 1 - 1e-9),
      )
      .sort(
        (a, b) =>
          (ownFirst
            ? ((b.credits[group] ?? 0) >= 1 - 1e-9 ? 1 : 0) -
              ((a.credits[group] ?? 0) >= 1 - 1e-9 ? 1 : 0)
            : 0) ||
          focusOf(a) - focusOf(b) ||
          // The group's own exercises give way, not the rows and presses that
          // only help it (25.12.2026: the shoulders' cap cut the back).
          ownWork(b) - ownWork(a) ||
          // A focus keeps its isolation work (lateral raise) longest, and so
          // do the shoulders at any time (Kevin 25.12.2026).
          (ownFirst || group === "shoulders" ? -1 : 1) *
            (roleRank[a.slot.role] - roleRank[b.slot.role]) ||
          b.slot.sets_target - a.slot.sets_target ||
          (a.slot.slot_id < b.slot.slot_id ? -1 : 1),
      )[0];
    if (next !== undefined) {
      restoredSets[next.slot.slot_id] = next.slot.sets_target - 1;
      final = buildSessions(restoredSets, keep, prefer);
      continue;
    }
    // Every carrier at two sets: a slot whose pattern another slot of the
    // week carries leaves the week (it never was a kept slot or the main
    // lift; a beginner's group keeps its second session, R-F70-04).
    const patternCount = new Map<Pattern, number>();
    for (const c of carriers)
      patternCount.set(
        c.slot.pattern,
        (patternCount.get(c.slot.pattern) ?? 0) + 1,
      );
    const beginnerWeek =
      (strengthLevel ?? "beginner") === "beginner" && fullCount >= 3;
    const sessionsOf = (g: VolumeGroup, without: string | null) =>
      final.sessions.filter(
        (session) =>
          !session.supplementary &&
          session.slots.some((slot) => {
            const id = final.results.get(session.session_key)!.representatives[
              slot.slot_id
            ];
            return (
              slot.slot_id !== without &&
              id !== undefined &&
              slot.sets_target > 0 &&
              (creditOf(id)[g] ?? 0) >= 1 - 1e-9
            );
          }),
      ).length;
    // The day that trains the group most often gives a place away; else the
    // last day of the week lost all its pulls and kept one press.
    const placesThatDay = (c: (typeof carriers)[number]) => {
      const day = final.sessions.find((x) => x.slots.includes(c.slot));
      return carriers.filter(
        (x) => day?.slots.includes(x.slot) && ownWork(x) === 1,
      ).length;
    };
    const out = carriers
      .filter(
        (c) =>
          c.slot.role !== "main" &&
          !keep.has(c.slot.slot_id) &&
          // Never the last main or secondary place of its session.
          final.sessions.every(
            ({ slots }) =>
              !slots.includes(c.slot) ||
              slots.some((x) => x !== c.slot && x.required),
          ) &&
          (patternCount.get(c.slot.pattern) ?? 0) > 1 &&
          (withTarget
            ? (c.credits[group] ?? 0) > 0
            : (c.credits[group] ?? 0) >= 1 - 1e-9) &&
          (!beginnerWeek ||
            (Object.keys(volume.weekly_sets) as VolumeGroup[]).every(
              (g) =>
                sessionsOf(g, c.slot.slot_id) >=
                Math.min(BEGINNER_GROUP_FREQUENCY, sessionsOf(g, null)),
            )),
      )
      .sort(
        (a, b) =>
          focusOf(a) - focusOf(b) ||
          ownWork(b) - ownWork(a) ||
          placesThatDay(b) - placesThatDay(a) ||
          (group === "shoulders" ? -1 : 1) *
            (roleRank[a.slot.role] - roleRank[b.slot.role]) ||
          (a.slot.slot_id < b.slot.slot_id ? 1 : -1),
      )[0];
    if (out === undefined) break;
    restoredSets[out.slot.slot_id] = 0;
    final = buildSessions(restoredSets, keep, prefer);
  }
  // W3-09c2 (OR-79): the cap never costs a beginner's group its second
  // session (the removal above already keeps it); should a rebuild still
  // lose it, the pass before the cap stays (the frequency is the planner's
  // to keep, never a notice).
  if ((strengthLevel ?? "beginner") === "beginner" && fullCount >= 3) {
    const now = frequencyIn(final);
    if (
      (Object.keys(volume.weekly_sets) as VolumeGroup[]).some(
        (g) =>
          (now.get(g) ?? 0) <
          Math.min(BEGINNER_GROUP_FREQUENCY, frequencyBeforeCap.get(g) ?? 0),
      )
    )
      final = beforeCap;
  }
  // Kevin 22.12.2026: the asked minutes are the time of the strength part.
  // Sessions below them take further sets and places within the limits of
  // the week (template-fill.ts); a step that makes the session cut anything
  // is taken back.
  {
    const names = profile.focus_muscle_groups;
    const legFactor = volume.leg_factor;
    const weekMax: FillLimits["week_max"] = {
      // Someone new trains the arms with every row and press already.
      arms:
        (strengthLevel ?? "beginner") === "beginner"
          ? ARM_SETS_BEGINNER_MAX
          : WEEKLY_SETS_HARD_CAP_NO_WISH,
      // F55, F89: small groups stay in their own range; a focus on them has
      // its places already.
      calves: CALF_SETS_PER_WEEK.max,
      core: Math.max(
        volume.core_sets_per_week ?? 0,
        (strengthLevel ?? "beginner") === "beginner"
          ? CORE_SETS_PER_WEEK_BEGINNER.max
          : CORE_SETS_PER_WEEK.max,
      ),
    };
    for (const [g, entry] of Object.entries(volume.weekly_sets) as Array<
      [VolumeGroup, NonNullable<WeekTemplate["weekly_sets"][VolumeGroup]>]
    >) {
      const factor = g.startsWith("legs") ? legFactor : 1;
      weekMax[g] = volume.focus.groups.includes(g)
        ? Math.min(
            WEEKLY_SETS_CAP_FOCUS,
            entry.range_max + (volume.focus.applied_bonus[g] ?? 0),
          )
        : Math.min(
            WEEKLY_SETS_HARD_CAP_NO_WISH,
            Math.max(entry.target, entry.range_max * factor),
          );
    }
    const limits: FillLimits = {
      week_max: weekMax,
      week_min: Object.fromEntries(
        Object.entries(volume.weekly_sets).map(([g, e]) => [g, e!.range_min]),
      ),
      with_target: new Set(Object.keys(volume.weekly_sets) as VolumeGroup[]),
      session_group_cap: volume.session_group_cap,
      focus: volume.focus.groups,
      focus_margin: names.length > 0 ? FOCUS_MARGIN_SETS : 0,
      ...((strengthLevel ?? "beginner") === "beginner"
        ? { small_max: SMALL_SETS_BEGINNER_MAX }
        : {}),
      ...(names.includes("arms")
        ? {}
        : {
            small_week_max: {
              biceps: ARM_MUSCLE_DIRECT_SETS_MAX,
              triceps: ARM_MUSCLE_DIRECT_SETS_MAX,
            },
          }),
    };
    const ratioOf = (pass: SessionPass, key: string) =>
      pass.results.get(key)?.time.budget_ratio ?? null;
    const setsOf = (pass: SessionPass): Record<string, number> =>
      Object.fromEntries(
        pass.sessions.flatMap((s) =>
          s.slots.map((x) => [x.slot_id, x.sets_target] as const),
        ),
      );
    const banned = new Set<string>();
    let sets: Record<string, number> = { ...restoredSets, ...setsOf(final) };
    for (const id of Object.keys(sets))
      if (!final.sessions.some((s) => s.slots.some((x) => x.slot_id === id)))
        sets[id] = 0;
    let current = final;
    const open = (s: SessionTemplate) =>
      !s.supplementary &&
      s.budget_min > 0 &&
      (ratioOf(current, s.session_key) ?? 1) < FILL_FROM_RATIO;
    if (current.sessions.some(open)) {
      current = buildSessions(sets, keep, prefer, true);
      // The same sets build the same week; anything else keeps the old one.
      const same =
        JSON.stringify(setsOf(current)) === JSON.stringify(setsOf(final));
      for (let round = 0; same && round < FILL_MAX_ROUNDS; round += 1) {
        const trained = weekPatterns(current);
        const openNeeds = needs.filter((n) => !n.some((p) => trained.has(p)));
        const view: FillSession[] = current.sessions.map((s) => {
          const result = current.results.get(s.session_key)!;
          const at = drafts.findIndex((d) => d.key === s.session_key);
          const slotView = (slot: SessionSlot, id: string, n: number) => ({
            slot_id: slot.slot_id,
            role: slot.role,
            sets: n,
            table_max: slot.sets_max,
            leg: isLegExercise(id),
            credits: creditOf(id),
            needed:
              n === 0 &&
              openNeeds.some((need) =>
                need.includes(traitsOf(byId.get(id)!).pattern),
              ),
            small: smallWorkOf(id),
          });
          return {
            leg_cap: volume.day_leg_caps[at] ?? 0,
            slots: [
              ...s.slots.map((x) =>
                slotView(x, result.representatives[x.slot_id]!, x.sets_target),
              ),
              ...result.offers
                .map((o) => ({
                  only: o.only_if_needed === true,
                  view: slotView(o.slot, o.exercise_id, 0),
                }))
                .filter(({ only, view }) => !only || view.needed)
                .map(({ view }) => view),
            ],
          };
        });
        const steps: Array<{ key: string; slot_id: string; before: number }> =
          [];
        const next = { ...sets };
        current.sessions.forEach((s, i) => {
          if (!open(s)) return;
          const step = nextFill(view, i, limits, banned);
          if (step === null) return;
          steps.push({
            key: s.session_key,
            slot_id: step.slot_id,
            before: sets[step.slot_id] ?? 0,
          });
          next[step.slot_id] = step.sets;
          // The next session of this round sees the new sets.
          const slot = view[i]!.slots.find((x) => x.slot_id === step.slot_id)!;
          slot.sets = step.sets;
        });
        if (steps.length === 0) break;
        const trial = buildSessions(next, keep, prefer, true);
        const failed = steps.filter(({ key }) => {
          const s = trial.sessions.find((x) => x.session_key === key);
          const ratio = ratioOf(trial, key);
          return (
            s === undefined ||
            ratio === null ||
            ratio > TIME_PLANNER_TARGET + 1e-9 ||
            trial.results.get(key)!.steps.length >
              current.results.get(key)!.steps.length ||
            Object.entries(next).some(
              ([id, n]) =>
                n > 0 &&
                id.startsWith(`${key}-`) &&
                s.slots.find((x) => x.slot_id === id)?.sets_target !== n,
            )
          );
        });
        if (failed.length === 0) {
          sets = next;
          current = trial;
          continue;
        }
        for (const f of failed) {
          banned.add(f.slot_id);
          next[f.slot_id] = f.before;
        }
        sets = next;
        current = buildSessions(sets, keep, prefer, true);
      }
      if (same) {
        final = current;
        Object.assign(restoredSets, sets);
      }
    }
  }
  // Kevin 23.12.2026: a week with strength and running holds strength for
  // running (template-runner.ts). Places of the finished week are given to
  // it; a try that changes anything else, takes longer or costs a group its
  // minimum is dropped.
  const runnerPlaces: Record<string, RunnerPlace> = {};
  if (both && options.runner_places !== false) {
    const setsIn = (pass: SessionPass): Record<string, number> =>
      Object.fromEntries(
        pass.sessions.flatMap((s) =>
          s.slots.map((x) => [x.slot_id, x.sets_target] as const),
        ),
      );
    const repsIn = (pass: SessionPass): Record<string, string> =>
      Object.assign(
        {},
        ...[...pass.results.values()].map((r) => r.representatives),
      );
    let sets = { ...restoredSets, ...setsIn(final) };
    for (const id of Object.keys(sets))
      if (!(id in setsIn(final))) sets[id] = 0;
    const plannedIn = (pass: SessionPass) => {
      const out: Partial<Record<VolumeGroup, number>> = {};
      for (const s of pass.sessions)
        for (const [g, v] of Object.entries(
          fractionalSets(itemsOf(s, pass), musclesOf, volume.leg_split, true),
        ))
          out[g as VolumeGroup] = (out[g as VolumeGroup] ?? 0) + (v ?? 0);
      return out;
    };
    // Kevin 23.12.2026: jumps only after the user's own yes, once a week. A
    // heavy leg day first; a light day never before a hard or long run, a
    // day without leg sets never.
    const jumps =
      profile.run?.jumps === true &&
      jumpBlockOf(profile, strengthLevel) === null;
    const jumpOrderOf = (
      s: SessionTemplate,
      pass: SessionPass,
    ): number | null => {
      if (s.leg_load !== "heavy" && s.leg_load !== "light") return null;
      if (!((legSetsOf(itemsOf(s, pass), musclesOf) ?? 0) > 0)) return null;
      const before = dayBeforeHardRun(s);
      if (s.leg_load === "light") return before ? null : 1;
      return before ? 2 : 0;
    };
    const focusMuscles = new Set(
      profile.focus_muscle_groups.flatMap((g) => FOCUS_MUSCLES[g] ?? []),
    );
    const wishes = new Set(profile.preferred_exercise_ids);
    const start = plannedIn(final);
    const groups = Object.keys(volume.weekly_sets) as VolumeGroup[];
    // No group falls below its weekly minimum, or further below it. Where
    // that leaves no way (short sessions, one or two strength days), a group
    // may give one set, never down to where the week counts as too little.
    const floorOf = (
      give: number,
      start: Partial<Record<VolumeGroup, number>>,
    ): RunnerWeekView["floor"] =>
      Object.fromEntries(
        groups.map((g) => {
          const now = roundHalfUp(start[g] ?? 0);
          const least = Math.min(now, rangeMin[g] ?? 0);
          // A focus gives nothing.
          if (volume.focus.groups.includes(g)) return [g, now];
          return [
            g,
            Math.max(least - give, Math.min(now, SETS_BELOW_MINIMUM_HINT)),
          ];
        }),
      );
    const viewOf = (
      pass: SessionPass,
      give = 0,
      from = start,
    ): RunnerWeekView => ({
      planned: plannedIn(pass),
      floor: floorOf(give, from),
      sessions: pass.sessions
        .filter((s) => !s.supplementary)
        .map((s) => {
          const reps = pass.results.get(s.session_key)!.representatives;
          const at = drafts.findIndex((d) => d.key === s.session_key);
          return {
            session_key: s.session_key,
            leg_load: s.leg_load,
            leg_cap:
              s.leg_load === "light"
                ? LEG_DAY_CAP_LIGHT
                : (volume.day_leg_caps[at] ?? 0),
            jump_order: jumpOrderOf(s, pass),
            before_hard: dayBeforeHardRun(s),
            room_min:
              s.budget_min * TIME_PLANNER_TARGET -
              (pass.results.get(s.session_key)!.time.minutes ?? Infinity),
            free_id: `${s.session_key}-r${
              1 + s.slots.filter((x) => x.slot_id.includes("-r")).length
            }`,
            slots: s.slots.map((slot) => {
              const exercise = byId.get(reps[slot.slot_id]!)!;
              const credits = creditOf(exercise.exercise_id);
              return {
                slot_id: slot.slot_id,
                role: slot.role,
                sets: slot.sets_target,
                pattern: slot.pattern,
                leg:
                  slot.pattern !== "plyo" &&
                  isLegExercise(exercise.exercise_id),
                credits,
                serves: servesOf(exercise, traitsOf(exercise)),
                muscles: exercise.primary_muscles,
                arms:
                  slot.role === "accessory" && (credits.arms ?? 0) >= 1 - 1e-9
                    ? exercise.primary_muscles.filter(
                        (m) => m === "biceps" || m === "triceps",
                      )
                    : [],
                leg_choice:
                  slot.filter.unilateral_or_machine === true ||
                  slot.filter.squat_unilateral_only === true ||
                  slot.filter.patterns.length > 2,
                wish: wishes.has(exercise.exercise_id),
                fixed:
                  wishes.has(exercise.exercise_id) ||
                  profile.focus_muscle_groups.includes(exercise.muscle_group) ||
                  exercise.primary_muscles.some((m) => focusMuscles.has(m)) ||
                  slot.pattern === "core" ||
                  slot.pattern === "carry",
              };
            }),
          };
        }),
    });
    let current = buildSessions(sets, keep, prefer);
    // The same sets build the same week; anything else keeps the old one.
    const same =
      JSON.stringify(setsIn(current)) === JSON.stringify(setsIn(final));
    const failed = new Set<RunnerNeed>();
    while (same) {
      const view = viewOf(current);
      const need = runnerNeedsOf(
        priority,
        view,
        failed,
        jumps,
        options.shin_place !== false,
      )[0];
      if (need === undefined) break;
      const before = {
        reps: repsIn(current),
        frequency: frequencyIn(current),
        trained: weekPatterns(current),
      };
      let taken = false;
      const moves = [
        0,
        ...(need === "single" ||
        need === "calf" ||
        ((need === "hip" || need === "jump") &&
          (priority === "running" ||
            profile.session_minutes >= RUNNER_GIVE_SET_FROM_MIN))
          ? [1]
          : []),
      ].flatMap((give) => {
        // The shin leaves the groups where the other work for running put
        // them; that work goes by the week before it.
        const from = viewOf(
          current,
          give,
          need === "shin" ? plannedIn(current) : start,
        );
        return runnerMovesFor(need, from, priority).map((move) => ({
          move,
          floor: from.floor,
        }));
      });
      for (const { move, floor } of moves) {
        const next = { ...sets, ...move.sets };
        const places = { ...runnerPlaces, ...move.places };
        const trial = buildSessions(
          next,
          new Set([...keep, ...Object.keys(places)]),
          prefer,
          false,
          places,
        );
        const reps = repsIn(trial);
        const trialSets = setsIn(trial);
        const planned = plannedIn(trial);
        const trained = weekPatterns(trial);
        const frequency = frequencyIn(trial);
        const ok =
          Object.entries(next).every(([id, n]) => (trialSets[id] ?? 0) === n) &&
          Object.entries(before.reps).every(
            ([id, rep]) => id in move.places || reps[id] === rep,
          ) &&
          viewOf(trial).sessions.some((s) =>
            s.slots.some((x) => x.slot_id in move.places && x.serves.has(need)),
          ) &&
          trial.sessions.every((s) => {
            const now = trial.results.get(s.session_key)!;
            const old = current.results.get(s.session_key)!;
            return (
              ((now.time.minutes ?? 0) <= Math.max(old.time.minutes ?? 0, 0) ||
                (now.time.budget_ratio ?? 2) <= TIME_PLANNER_TARGET + 1e-9) &&
              now.steps.length <= old.steps.length
            );
          }) &&
          needs.every(
            (n) =>
              !n.some((p) => before.trained.has(p)) ||
              n.some((p) => trained.has(p)),
          ) &&
          groups.every(
            (g) =>
              // The wished jumps may take one small place below it.
              roundHalfUp(planned[g] ?? 0) >=
                floor[g]! - (need === "jump" ? SLOT_SETS_FLOOR : 0) &&
              (planned[g] ?? 0) <=
                Math.max(
                  view.planned[g] ?? 0,
                  // The runs already load the legs: not above their range,
                  // but for the one small place at the side of the hip.
                  g.startsWith("legs")
                    ? volume.weekly_sets[g]!.range_max
                    : WEEKLY_SETS_HARD_CAP_NO_WISH,
                ) +
                  (need === "hip" && g.startsWith("legs")
                    ? RUNNER_PLACE_SETS
                    : 0) &&
              // Presses train the shoulders on the other day too.
              ((need === "jump" && g === "shoulders") ||
                (frequency.get(g) ?? 0) >=
                  Math.min(
                    BEGINNER_GROUP_FREQUENCY,
                    before.frequency.get(g) ?? 0,
                  )),
          );
        if (!ok) continue;
        sets = next;
        Object.assign(runnerPlaces, move.places);
        current = trial;
        taken = true;
        break;
      }
      if (!taken) failed.add(need);
    }
    if (Object.keys(runnerPlaces).length > 0) final = current;
  }
  // Kevin 25.12.2026: every small muscle gets its own sets
  // (template-balance.ts), from free time or in turn with another exercise, never
  // from another muscle, after the strength for running has its places.
  {
    const beginner = (strengthLevel ?? "beginner") === "beginner";
    // Arms, trunk and calves have no range: 20 direct sets at most (OR-64).
    const smallGroupsWithin = (pass: SessionPass): boolean => {
      const direct = new Map<VolumeGroup, number>();
      for (const s of pass.sessions) {
        const reps = pass.results.get(s.session_key)!.representatives;
        for (const x of s.slots)
          for (const [g, v] of Object.entries(
            creditOf(reps[x.slot_id] ?? ""),
          ) as Array<[VolumeGroup, number]>)
            if (v >= 1 - 1e-9 && !(g in volume.weekly_sets))
              direct.set(g, (direct.get(g) ?? 0) + x.sets_target);
      }
      return [...direct.values()].every(
        (n) => n <= WEEKLY_SETS_HARD_CAP_NO_WISH,
      );
    };
    const wanted =
      options.balance === false
        ? []
        : balanceNeedsOf(profile, fullCount, beginner);
    const groups = Object.keys(volume.weekly_sets) as VolumeGroup[];
    const setsIn = (pass: SessionPass): Record<string, number> =>
      Object.fromEntries(
        pass.sessions.flatMap((s) =>
          s.slots.map((x) => [x.slot_id, x.sets_target] as const),
        ),
      );
    const plannedIn = (pass: SessionPass, building = true) => {
      const out: Partial<Record<VolumeGroup, number>> = {};
      for (const s of pass.sessions)
        for (const [g, v] of Object.entries(
          fractionalSets(
            itemsOf(s, pass),
            musclesOf,
            volume.leg_split,
            building,
          ),
        ))
          out[g as VolumeGroup] = (out[g as VolumeGroup] ?? 0) + (v ?? 0);
      return out;
    };
    const kindOf = (id: string): string | null => {
      const exercise = byId.get(id);
      if (!exercise) return null;
      const t = traitsOf(exercise);
      if (t.pattern === "core") return "core";
      if (t.pattern === "calves") return "calves";
      if (
        t.pattern === "isolation_lower" &&
        exercise.primary_muscles.includes("abductors")
      )
        return "abductors";
      return (
        smallWorkOf(id) ??
        ((creditOf(id).chest ?? 0) >= 1 - 1e-9 ? "chest" : null)
      );
    };
    const viewOf = (pass: SessionPass): BalanceSession[] => {
      return pass.sessions
        .filter((s) => !s.supplementary && s.budget_min > 0)
        .map((s) => {
          const result = pass.results.get(s.session_key)!;
          const slotOf = (slot: SessionSlot, id: string, sets: number) => ({
            slot_id: slot.slot_id,
            sets,
            role: slot.role,
            kind: kindOf(id),
            hamstrings: musclesOf(id).primary.includes("hamstrings"),
            glutesOnly:
              traitsOf(byId.get(id)!).pattern === "hip_extension" &&
              musclesOf(id).primary.every((m) => m === "glutes"),
          });
          return {
            session_key: s.session_key,
            ratio: result.time.budget_ratio ?? 1,
            slots: [
              ...s.slots.map((x) =>
                slotOf(x, result.representatives[x.slot_id]!, x.sets_target),
              ),
              ...result.offers
                .filter((o) => o.only_if_needed !== true)
                .map((o) => slotOf(o.slot, o.exercise_id, 0)),
            ],
          };
        });
    };
    const focusMuscles = new Set(
      profile.focus_muscle_groups.flatMap((g) => FOCUS_MUSCLES[g] ?? []),
    );
    const wishes = new Set(profile.preferred_exercise_ids);
    const keepNow = new Set([...keep, ...Object.keys(runnerPlaces)]);
    let sets: Record<string, number> = { ...restoredSets, ...setsIn(final) };
    for (const id of Object.keys(sets))
      if (!(id in setsIn(final))) sets[id] = 0;
    const balancing = options.balance !== false;
    let current = balancing
      ? buildSessions(sets, keepNow, prefer, true, runnerPlaces)
      : final;
    // The same sets build the same week; anything else keeps the old one.
    const same =
      JSON.stringify(setsIn(current)) === JSON.stringify(setsIn(final));
    /** A chosen focus stays ahead of the other groups where it was. */
    const keepsFocusOver = (
      after: Partial<Record<VolumeGroup, number>>,
      before: Partial<Record<VolumeGroup, number>>,
    ): boolean => {
      const others = groups.filter((g) => !volume.focus.groups.includes(g));
      const median = (week: Partial<Record<VolumeGroup, number>>) =>
        medianOf(others.map((g) => week[g] ?? 0));
      return volume.focus.groups.every(
        (f) =>
          !groups.includes(f) ||
          others.length === 0 ||
          median(after) <= median(before) + 1e-9 ||
          (after[f] ?? 0) >= median(after) + FOCUS_MARGIN_SETS - 1e-9,
      );
    };
    /** No day gets more exercises than anyone keeps track of. */
    const exercisesWithin = (trial: SessionPass): boolean =>
      trial.sessions.every(
        (s, i) =>
          s.slots.length <=
          Math.max(
            EXERCISES_PER_SESSION_MAX,
            current.sessions[i]!.slots.length,
          ),
      );
    const failed = new Set<BalanceKind>();
    let builds = 0;
    while (wanted.length > 0 && same && builds < BALANCE_MAX_BUILDS) {
      const view = viewOf(current);
      const need = nextBalanceNeed(view, wanted, failed);
      if (need === null) break;
      const before = plannedIn(current);
      const patterns = weekPatterns(current);
      const often = frequencyIn(current);
      const missing = !view.some((s) =>
        s.slots.some((x) => x.kind === need.kind && x.sets > 0),
      );
      let taken = false;
      // Time that is left first, else in turn with another small exercise.
      for (const move of balanceMovesFor(need, wanted, view)) {
        if (builds >= BALANCE_MAX_BUILDS) break;
        const turns = move.in_turn.filter((id) => !pairPlaces.has(id));
        if (
          move.in_turn.length > 0 &&
          (!profile.supersets_allowed || turns.length === 0)
        )
          continue;
        builds += 1;
        for (const id of turns) pairPlaces.add(id);
        const next = { ...sets, ...move.sets };
        const nextKeep = new Set([...keepNow, move.slot_id, ...move.in_turn]);
        const trial = buildSessions(next, nextKeep, prefer, true, runnerPlaces);
        const now = setsIn(trial);
        const planned = plannedIn(trial);
        const trained = weekPatterns(trial);
        const frequency = frequencyIn(trial);
        // The help of presses and rows never keeps a small muscle from its
        // first own exercise: a beginner's shoulders were "full" without one
        // set for the side or rear delts.
        const first = need.kind.startsWith("delt:") && missing;
        const capOf = (g: VolumeGroup) =>
          volume.focus.groups.includes(g)
            ? WEEKLY_SETS_CAP_FOCUS
            : beginner && !(first && g === "shoulders")
              ? volume.weekly_sets[g]!.range_max +
                (g === "shoulders" ? SLOT_SETS_FLOOR : 0)
              : WEEKLY_SETS_HARD_CAP_NO_WISH;
        const ok =
          Object.entries(next).every(([id, n]) => (now[id] ?? 0) === n) &&
          smallGroupsWithin(trial) &&
          (missing || exercisesWithin(trial)) &&
          // The place really trains the muscle that was short.
          trial.sessions.some(
            (s) =>
              kindOf(
                trial.results.get(s.session_key)!.representatives[
                  move.slot_id
                ] ?? "",
              ) === need.kind,
          ) &&
          trial.sessions.every((s, i) => {
            const a = trial.results.get(s.session_key)!;
            const b = current.results.get(s.session_key)!;
            const legs = legSetsOf(itemsOf(s, trial), musclesOf) ?? Infinity;
            const legsBefore =
              legSetsOf(itemsOf(current.sessions[i]!, current), musclesOf) ??
              Infinity;
            const legCap =
              s.leg_load === "light"
                ? LEG_DAY_CAP_LIGHT
                : (volume.day_leg_caps[
                    drafts.findIndex((d) => d.key === s.session_key)
                  ] ?? 0);
            return (
              legs <= Math.max(legsBefore, legCap) &&
              ((a.time.budget_ratio ?? 2) <= TIME_PLANNER_TARGET + 1e-9 ||
                (a.time.minutes ?? 0) <= (b.time.minutes ?? 0)) &&
              // The first exercise of a small muscle may cost a pair of two
              // big lifts in turn; no set and no place is cut for it.
              (missing || a.steps.length <= b.steps.length) &&
              Object.entries(b.representatives).every(
                ([id, rep]) =>
                  (now[id] ?? 0) === 0 || a.representatives[id] === rep,
              )
            );
          }) &&
          needs.every(
            (n) =>
              !n.some((p) => patterns.has(p)) || n.some((p) => trained.has(p)),
          ) &&
          groups.every(
            (g) =>
              (planned[g] ?? 0) >= (before[g] ?? 0) - 1e-9 &&
              (planned[g] ?? 0) <= Math.max(before[g] ?? 0, capOf(g)) + 1e-9 &&
              (frequency.get(g) ?? 0) >= Math.min(2, often.get(g) ?? 0),
          );
        if (!ok) {
          for (const id of turns) pairPlaces.delete(id);
          continue;
        }
        for (const id of move.in_turn) {
          keep.add(id);
          keepNow.add(id);
        }
        keep.add(move.slot_id);
        keepNow.add(move.slot_id);
        sets = next;
        current = trial;
        taken = true;
        break;
      }
      // What found no room before may find it in the changed week.
      if (taken) failed.clear();
      else failed.add(need.kind);
    }
    /** A face pull counts for the back too: no group passes its cap. */
    const staysUnderCap = (
      after: Partial<Record<VolumeGroup, number>>,
      before: Partial<Record<VolumeGroup, number>>,
    ): boolean =>
      groups.every(
        (g) =>
          volume.focus.groups.includes(g) ||
          roundHalfUp(after[g] ?? 0) <=
            Math.max(WEEKLY_SETS_HARD_CAP_NO_WISH, roundHalfUp(before[g] ?? 0)),
      );
    /**
     * May the week take these sets? Every place keeps what `next` says, no
     * day gets longer than asked, no exercise changes and no cap is passed.
     */
    const fits = (
      next: Record<string, number>,
      trial: SessionPass,
      swapped: string | null = null,
    ) => {
      const now = setsIn(trial);
      return (
        Object.entries(next).every(([id, n]) => (now[id] ?? 0) === n) &&
        keepsFocusOver(plannedIn(trial), plannedIn(current)) &&
        staysUnderCap(plannedIn(trial, false), plannedIn(current, false)) &&
        trial.sessions.every((s) => {
          const a = trial.results.get(s.session_key)!;
          const b = current.results.get(s.session_key)!;
          return (
            ((a.time.budget_ratio ?? 2) <= TIME_PLANNER_TARGET + 1e-9 ||
              (a.time.minutes ?? 0) <= (b.time.minutes ?? 0)) &&
            a.steps.length <= b.steps.length &&
            s.slots.reduce((n, x) => n + x.sets_target, 0) <=
              SESSION_WORKING_SETS_MAX &&
            Object.entries(b.representatives).every(
              ([id, rep]) =>
                id === swapped ||
                (now[id] ?? 0) === 0 ||
                a.representatives[id] === rep,
            )
          );
        })
      );
    };
    /** Every movement of the week and the sets of each group stay. */
    const weekStays = (trial: SessionPass): boolean => {
      const had = weekPatterns(current);
      const has = weekPatterns(trial);
      const often = frequencyIn(current);
      const frequency = frequencyIn(trial);
      const planned = plannedIn(trial);
      const before = plannedIn(current);
      return (
        needs.every(
          (n) => !n.some((p) => had.has(p)) || n.some((p) => has.has(p)),
        ) &&
        groups.every(
          (g) =>
            (planned[g] ?? 0) >= (before[g] ?? 0) - 1e-9 &&
            (frequency.get(g) ?? 0) >= Math.min(2, often.get(g) ?? 0),
        )
      );
    };
    /** No day gets more leg sets than it may hold. */
    const legsFit = (trial: SessionPass): boolean =>
      trial.sessions.every((s, i) => {
        const legs = legSetsOf(itemsOf(s, trial), musclesOf) ?? Infinity;
        const before =
          legSetsOf(itemsOf(current.sessions[i]!, current), musclesOf) ??
          Infinity;
        const cap =
          s.leg_load === "light"
            ? LEG_DAY_CAP_LIGHT
            : (volume.day_leg_caps[
                drafts.findIndex((d) => d.key === s.session_key)
              ] ?? 0);
        return legs <= Math.max(before, cap);
      });
    // Kevin 27.12.2026: a hip thrust does not stand in for the hamstrings.
    // The goal strength needs them too: a week of squats leaves them out.
    const hamstringMin =
      !same || !balancing
        ? 0
        : fullCount < 2
          ? HAMSTRING_MIN_SETS.one_day
          : (beginner ||
            both ||
            profile.session_minutes < 60 ||
            profile.primary_goal === "strength"
              ? HAMSTRING_MIN_SETS.few
              : HAMSTRING_MIN_SETS.many) +
            (profile.focus_muscle_groups.includes("legs_back")
              ? HAMSTRING_MIN_SETS.focus
              : 0);
    let hamstringsOpen = true;
    while (hamstringsOpen && hamstringSets(viewOf(current)) < hamstringMin) {
      hamstringsOpen = false;
      for (const move of hamstringMovesFor(viewOf(current))) {
        if (builds >= 2 * BALANCE_MAX_BUILDS) break;
        const turns = move.in_turn.filter((id) => !pairPlaces.has(id));
        if (
          move.in_turn.length > 0 &&
          (!profile.supersets_allowed || turns.length === 0)
        )
          continue;
        builds += 1;
        for (const id of turns) pairPlaces.add(id);
        const next = { ...sets, ...move.sets };
        const trial = buildSessions(
          next,
          new Set([...keepNow, move.slot_id]),
          prefer,
          true,
          runnerPlaces,
        );
        if (!fits(next, trial) || !legsFit(trial) || !weekStays(trial)) {
          for (const id of turns) pairPlaces.delete(id);
          continue;
        }
        keep.add(move.slot_id);
        keepNow.add(move.slot_id);
        sets = next;
        current = trial;
        hamstringsOpen = true;
        break;
      }
    }
    // Else a hip thrust gives way to an exercise that trains the hamstrings
    // too: the glutes keep all their sets. A focus on them keeps one thrust.
    if (hamstringSets(viewOf(current)) < hamstringMin) {
      const thrusts = viewOf(current)
        .flatMap((s) => s.slots)
        .filter((x) => x.glutesOnly && x.sets > 0);
      const idIn = (pass: SessionPass, slotId: string): string | undefined =>
        [...pass.results.values()]
          .map((r) => r.representatives[slotId])
          .find((id) => id !== undefined);
      for (const x of thrusts.length > 1 || !focusMuscles.has("glutes")
        ? [...thrusts].sort((a, b) => a.sets - b.sets)
        : []) {
        if (builds >= 2 * BALANCE_MAX_BUILDS) break;
        if (x.slot_id in runnerPlaces) continue;
        if (wishes.has(idIn(current, x.slot_id) ?? "")) continue;
        hamstringPlaces.add(x.slot_id);
        // One leg at a time takes longer: where the day is full, two of its
        // small exercises are done in turn. No place gives a set.
        const small = profile.supersets_allowed
          ? viewOf(current)
              .find((s) => s.slots.some((y) => y.slot_id === x.slot_id))!
              .slots.filter((y) => y.role === "accessory" && y.sets > 0)
              .map((y) => y.slot_id)
              .filter((id) => id !== x.slot_id && !pairPlaces.has(id))
          : [];
        const swapped = [null, ...small.slice(-1)].some((turn) => {
          builds += 1;
          if (turn !== null) pairPlaces.add(turn);
          const trial = buildSessions(
            sets,
            keepNow,
            prefer,
            true,
            runnerPlaces,
          );
          const ok =
            fits(sets, trial, x.slot_id) &&
            legsFit(trial) &&
            weekStays(trial) &&
            hamstringSets(viewOf(trial)) > hamstringSets(viewOf(current));
          if (ok) current = trial;
          else if (turn !== null) pairPlaces.delete(turn);
          return ok;
        });
        if (swapped) break;
        hamstringPlaces.delete(x.slot_id);
      }
    }
    // 27.12.2026 (stress test): no small muscle stays without a set of its
    // own while the day still takes one, and a chosen one gets a few more.
    // Nobody gives: the sets come from time that is left, else the exercise
    // is done in turn with another small one that shares no muscle with it.
    const givenUp = new Set<BalanceKind>();
    while (same && balancing && builds < 2 * BALANCE_MAX_BUILDS) {
      const need = openSmallNeeds(viewOf(current), profile, fullCount).find(
        (n) => !givenUp.has(n.kind),
      );
      if (need === undefined) break;
      const kindSets = (pass: SessionPass) =>
        viewOf(pass)
          .flatMap((s) => s.slots)
          .reduce((n, x) => n + (x.kind === need.kind ? x.sets : 0), 0);
      const had = kindSets(current);
      let taken = false;
      const moves = smallMovesFor(need, viewOf(current)).filter((move) => {
        const s = current.sessions.find((x) =>
          move.slot_id.startsWith(`${x.session_key}-`),
        );
        return !(need.kind === "calves" && s && dayBeforeHardRun(s));
      });
      for (const [move, inTurn] of [false, true].flatMap((turn) =>
        moves.map((m) => [m, turn] as const),
      )) {
        if (inTurn && !profile.supersets_allowed) continue;
        if (inTurn && pairPlaces.has(move.slot_id)) continue;
        builds += 1;
        const next = { ...sets, ...move.sets };
        if (inTurn) pairPlaces.add(move.slot_id);
        const trial = buildSessions(
          next,
          new Set([...keepNow, move.slot_id]),
          prefer,
          true,
          runnerPlaces,
        );
        if (
          fits(next, trial) &&
          legsFit(trial) &&
          weekStays(trial) &&
          smallGroupsWithin(trial) &&
          kindSets(trial) > had &&
          exercisesWithin(trial)
        ) {
          keep.add(move.slot_id);
          keepNow.add(move.slot_id);
          sets = next;
          current = trial;
          taken = true;
          break;
        }
        if (inTurn) pairPlaces.delete(move.slot_id);
      }
      if (!taken) givenUp.add(need.kind);
    }
    // Kevin 27.12.2026: rows and presses do not stand in for side and rear
    // delts. What time is left goes to them; no other place gives a set.
    const wish =
      same &&
      wanted.length > 0 &&
      !volume.focus.groups.includes("shoulders") &&
      !protectedAreasOf(profile).includes("shoulder")
        ? beginner || profile.primary_goal === "strength"
          ? DELT_FREE_TIME_SETS.few
          : DELT_FREE_TIME_SETS.many
        : 0;
    const full = new Set<string>();
    while (builds < 2 * BALANCE_MAX_BUILDS) {
      const step = nextFreeDeltStep(viewOf(current), wish, full);
      if (step === null) break;
      builds += 1;
      const next = { ...sets, [step.slot_id]: step.sets };
      const trial = buildSessions(
        next,
        new Set([...keepNow, step.slot_id]),
        prefer,
        true,
        runnerPlaces,
      );
      if (!fits(next, trial)) {
        for (const id of step.same) full.add(id);
        continue;
      }
      keep.add(step.slot_id);
      keepNow.add(step.slot_id);
      sets = next;
      current = trial;
    }
    if (same && builds > 0) {
      final = current;
      Object.assign(restoredSets, sets);
    }
  }
  // OR-53 Nr. 2 (W2-09b), OR-65 W2-09e (b): a weekly pattern counts only
  // where a slot of the final pass really carries it (representative with
  // repetitions and sets; holds do not count, E3 1.1). Otherwise it is
  // said (home without equipment, no pull), never silently ok.
  const carried = new Set<Pattern>();
  for (const session of final.sessions) {
    if (session.supplementary) continue;
    const reps = final.results.get(session.session_key)!.representatives;
    for (const slot of session.slots) {
      const exercise = byId.get(reps[slot.slot_id] ?? "");
      if (exercise === undefined || slot.sets_target <= 0) continue;
      const traits = traitsOf(exercise);
      if (traits.measure === "reps") carried.add(traits.pattern);
    }
  }
  for (const need of needs)
    if (!need.some((p) => carried.has(p)))
      notices.push({
        code: "pattern_week_uncovered",
        data: { patterns: need.join(",") },
      });
  // W3-09c2 (OR-79, R-F31): a wish no slot of the week holds is said. A
  // wish of the fallback plane never takes the slot of a weekly pattern
  // (B-04); accessories take a wish first (R-F26-04), so it moves there
  // where one fits. `weekly_pattern`: a main or secondary slot had it as
  // its fallback; `no_fitting_slot`: no slot of the week takes it.
  {
    const placed = new Set<string>();
    for (const session of final.sessions) {
      const reps = final.results.get(session.session_key)!.representatives;
      for (const slot of session.slots) {
        const id = reps[slot.slot_id];
        if (id !== undefined && slot.sets_target > 0) placed.add(id);
      }
    }
    for (const id of [...new Set(profile.preferred_exercise_ids)].sort()) {
      const exercise = byId.get(id);
      if (
        exercise === undefined ||
        placed.has(id) ||
        profile.avoided_exercise_ids.includes(id)
      )
        continue;
      const pattern = traitsOf(exercise).pattern;
      const fallback = final.sessions.some((session) =>
        session.slots.some(
          (slot) =>
            slot.role !== "accessory" &&
            slot.filter.patterns.length === 2 &&
            slot.filter.patterns[1] === pattern,
        ),
      );
      notices.push({
        code: "preferred_exercise_not_placed",
        data: {
          exercise_id: id,
          reason: fallback ? "weekly_pattern" : "no_fitting_slot",
        },
      });
    }
  }
  // W3-09c (R-F70-04, OR-73, OR-79): where a beginner's main group stays
  // below two sessions for structural reasons (no candidate with the
  // equipment, light days with one leg slot for two leg chains, the block
  // limit of short sessions: already so before the 20-set cap), the week
  // says so with the planner's frequency, like `focus_margin_unreachable`
  // (OR-69): the check takes it as the planner's level, a plan below it
  // (the user cut) stays a finding. A group the planner's own cap took
  // below two is never noted (it is kept above).
  if ((strengthLevel ?? "beginner") === "beginner" && fullCount >= 3)
    for (const gap of structuralFrequencyGaps(
      Object.keys(volume.weekly_sets) as VolumeGroup[],
      frequencyBeforeCap,
      frequencyIn(final),
      BEGINNER_GROUP_FREQUENCY,
    ))
      notices.push({
        code: "group_frequency_unreachable",
        data: {
          group: gap.group,
          sessions: gap.sessions,
          required: BEGINNER_GROUP_FREQUENCY,
        },
      });
  for (const notice of final.notices) notices.push(notice);
  mobility.splice(0, mobility.length, ...final.mobility);
  restI = final.restI;
  // B-04 (W3-09c): a carrier of a weekly pattern keeps it in its candidate
  // list (the patterns of every need it carries), so no set of picks leaves
  // a pattern out (two any-leg slots both picked as squats).
  const locked = new Map<string, Pattern[]>();
  for (const need of needs) {
    const carriers: string[] = [];
    for (const session of final.sessions) {
      if (session.supplementary) continue;
      const reps = final.results.get(session.session_key)!.representatives;
      for (const slot of session.slots) {
        const exercise = byId.get(reps[slot.slot_id] ?? "");
        if (exercise === undefined || slot.sets_target <= 0) continue;
        const traits = traitsOf(exercise);
        if (traits.measure === "reps" && need.includes(traits.pattern))
          carriers.push(slot.slot_id);
      }
    }
    for (const id of carriers) {
      const before = locked.get(id);
      locked.set(
        id,
        before ? before.filter((p) => need.includes(p)) : [...need],
      );
    }
  }
  // leg_load stays the planned upper bound (OR-40); the downward recount per
  // week is W2-09b (B-12). Only a light day whose leg slot fell away for time
  // is what F27 calls `none` (0 leg sets), so it says so (W2-09a, known 6).
  // Jumps are leg work too.
  // B-01 (W3-09c): a template name used twice takes its weekday.
  const sessions = distinctSessionNames(final.sessions)
    .map((session) =>
      session.leg_load === "light" &&
      !session.supplementary &&
      !session.slots.some((x) => x.pattern === "plyo" && x.sets_target > 0) &&
      legSetsOf(itemsOf(session, final), musclesOf) === 0
        ? { ...session, leg_load: "none" as const }
        : session,
    )
    .map((session) => {
      // OR-53 Nr. 1 (W2-09c): each slot keeps its representative and its
      // fractional credit per set, so the week counts T as the template does.
      const reps = final.results.get(session.session_key)!.representatives;
      return {
        ...session,
        slots: session.slots.map((slot) => {
          const id = reps[slot.slot_id] ?? null;
          return {
            ...slot,
            representative_id: id,
            group_credits: id === null ? {} : creditOf(id, false),
          };
        }),
      };
    })
    // B-04, B-08 (W3-09c): the candidate lists keep the plan in its check.
    .map((session) =>
      guardedCandidates(adjacentSupersets(session), profile, catalog, locked),
    );

  // Weekly sets: T is the planned value of the final slots (U-b-7, E6 2.13).
  const weekly_sets: WeekTemplate["weekly_sets"] = {};
  const planned: Partial<Record<VolumeGroup, number>> = {};
  const legSetsByDay = new Map<IsoWeekday, number>();
  let legSetsWeek = 0;
  for (const session of sessions) {
    const items = itemsOf(session, final);
    for (const [g, v] of Object.entries(
      fractionalSets(items, musclesOf, volume.leg_split),
    ))
      planned[g as VolumeGroup] = (planned[g as VolumeGroup] ?? 0) + (v ?? 0);
    // OR-53 Nr. 5 (W2-09b): the representatives come from the catalog, so
    // unknown leg sets break an invariant (fail closed, never 0).
    const legs = legSetsOf(items, musclesOf);
    if (legs === null)
      throw new PlannerInputError(
        `leg sets of ${session.session_key} are unknown`,
      );
    legSetsWeek += legs;
    if (session.weekday !== null)
      legSetsByDay.set(
        session.weekday,
        (legSetsByDay.get(session.weekday) ?? 0) + legs,
      );
  }
  for (const [g, entry] of Object.entries(volume.weekly_sets) as Array<
    [VolumeGroup, NonNullable<WeekTemplate["weekly_sets"][VolumeGroup]>]
  >)
    weekly_sets[g] = withPlannedTarget(entry, roundHalfUp(planned[g] ?? 0));
  // OR-53 Nr. 8 (W2-09c, U-a-10, R-F20-03): where the fit could not lift a
  // focus over the median of the other main groups plus its margin (short
  // sessions, few days, the other groups at their F19 floor), it is said.
  for (const g of volume.focus.groups) {
    const own = weekly_sets[g];
    if (own === undefined) continue;
    // OR-65 W2-09e: fractional sets, as the check counts them (a rounded
    // T of 5 can hide 4.5 sets below median + margin).
    const others = (Object.keys(weekly_sets) as VolumeGroup[])
      .filter((x) => !volume.focus.groups.includes(x))
      .map((x) => planned[x] ?? 0);
    if (others.length === 0) continue;
    const median = medianOf(others);
    // The notice takes the full margin of R-F20-06 (FOCUS_MARGIN_SETS), also
    // where the bonus could not be granted (U-a-10 lowers only the check).
    const margin = FOCUS_MARGIN_SETS;
    if (
      own.target < medianOf(others.map(roundHalfUp)) + margin ||
      (planned[g] ?? 0) < median + margin - 1e-9
    )
      notices.push({
        code: "focus_margin_unreachable",
        data: { group: g, sets: own.target, median, margin },
      });
  }
  const legSetsPerWeek = volume.leg_sets_per_week === null ? null : legSetsWeek;
  const feasibilityCodes: FeasibilityCode[] = [...runs.feasibility_codes];
  const strengthGoal = STRENGTH_GOALS.has(profile.primary_goal);
  if (strength && strengthGoal) {
    const full = sessions.filter((s) => !s.supplementary).length;
    if (full === 0) feasibilityCodes.push("no_strength_session");
    else if (full === 1) feasibilityCodes.push("strength_single_session");
    // OR-38: a main group never below four weekly sets (counted F22, A-09).
    // R-F5-03 counts four main groups: with split legs (G-1) the two chains
    // are the main group legs together (W2-09a reading; the hint per chain
    // stays with the check, G-11).
    const mainGroups = Object.keys(volume.weekly_sets).filter(
      (g) => g !== "legs_front" && g !== "legs_back",
    ) as VolumeGroup[];
    const legsPlanned = volume.leg_split
      ? (planned.legs_front ?? 0) + (planned.legs_back ?? 0)
      : null;
    const below =
      mainGroups.some((g) => (planned[g] ?? 0) < SETS_BELOW_MINIMUM_HINT) ||
      (legsPlanned !== null && legsPlanned < SETS_BELOW_MINIMUM_HINT);
    if (below && full > 0) feasibilityCodes.push("strength_sets_below_minimum");
  }
  // A-12 (W2-09a, E6 2.13 Zeit Schritt 4): a session between 1.20 and 1.35
  // makes the week tight (code session_time_tight, VA-4, OR-52).
  if (sessions.some((s) => final.results.get(s.session_key)?.tight === true))
    feasibilityCodes.push("session_time_tight");
  // F5 for races (no date in the template: only the run counts).
  const runCount = placedRuns.length;
  if (raceDistance === "5k" && runCount <= 2)
    feasibilityCodes.push("race_5k_few_runs");
  if (raceDistance === "10k" && runCount <= 2)
    feasibilityCodes.push("race_10k_few_runs");
  if (raceDistance === "half_marathon" && runCount < 3)
    feasibilityCodes.push("race_half_few_runs");
  const unrealistic =
    feasibilityCodes.includes("no_strength_session") ||
    (raceDistance !== null && runCount < 2) ||
    feasibilityCodes.includes("race_half_few_runs");
  const codes = [...new Set(feasibilityCodes)];
  const feasibility: WeekTemplate["feasibility"] = {
    level: unrealistic ? "unrealistic" : codes.length > 0 ? "tight" : "ok",
    codes,
    options_de: [
      ...new Set(
        codes
          // A-09: one strength session is the cause, not the time.
          .filter(
            (c) =>
              c !== "strength_sets_below_minimum" ||
              !codes.includes("strength_single_session"),
          )
          .map((c) => FEASIBILITY_OPTION[c])
          .filter((t): t is string => !!t),
      ),
    ],
  };

  // ---------------------------------------------------- days
  const dayList: TemplateDay[] = WEEK.map((day) => {
    const daySessions = sessions.filter((s) => s.weekday === day);
    const dayRuns = placedRuns.filter((r) => r.weekday === day);
    const dayCardio = cardioSlots.filter((c) => c.weekday === day);
    const dayMob = mobility.filter((m) => m.weekdays.includes(day));
    const main = daySessions.find((s) => !s.supplementary) ?? daySessions[0];
    const kind: TemplateDay["kind"] =
      daySessions.length > 0 && dayRuns.length > 0
        ? "strength_run"
        : daySessions.length > 0
          ? "strength"
          : dayRuns.length > 0
            ? "run"
            : dayCardio.length > 0
              ? "cardio"
              : dayMob.some((m) => m.kind === "session")
                ? "mobility_only"
                : "rest";
    const index = main
      ? drafts.findIndex((d) => d.key === main.session_key)
      : -1;
    const legSets = index >= 0 ? (legSetsByDay.get(day) ?? 0) : 0;
    const training = kind !== "rest" && kind !== "mobility_only";
    return {
      weekday: day,
      kind,
      leg_load: main?.leg_load ?? "none",
      leg_sets: legSets,
      place: training ? placeOf(day) : null,
      session_key: main?.session_key ?? null,
      run_slot_ids: dayRuns.map((r) => r.run_slot_id),
      cardio_slot_ids: dayCardio.map((c) => c.cardio_slot_id),
      mobility_slot_ids: dayMob.map((m) => m.mobility_slot_id),
      order:
        kind !== "strength_run"
          ? null
          : daySessions.some((s) => s.supplementary)
            ? "run_first"
            : "strength_first",
    };
  });

  // ---------------------------------------------------- decisions (F99)
  if (feasibility.level !== "ok")
    decisionReasons.push({
      reason: "feasibility_limited",
      priority: 1,
      data: { level: feasibility.level },
    });
  for (const a of assumptions)
    decisionReasons.push({
      reason: "assumption_made",
      priority: 1,
      data: { field: a.field },
    });
  if (both)
    decisionReasons.push({
      reason: "priority_balanced",
      priority: 1,
      data: { priority },
    });
  if ((cardioResult.cardio_minutes_week?.gap ?? 0) > 0)
    decisionReasons.push({
      reason: "cardio_gap",
      priority: 1,
      data: { gap: cardioResult.cardio_minutes_week!.gap },
    });
  if (profile.job === "sitting")
    decisionReasons.push({ reason: "daily_sitting", priority: 2, data: {} });
  if (profile.job === "physical")
    decisionReasons.push({ reason: "physical_job", priority: 2, data: {} });
  if (runs.over_week_limit)
    decisionReasons.push({
      reason: "feasibility_limited",
      priority: 2,
      data: { runs_over_week_limit: true },
    });
  const decisions: Decision[] = [];
  let firstPriority = 0;
  const seenReason = new Set<string>();
  for (const d of [
    ...decisionReasons.filter((x) => x.priority === 1),
    ...decisionReasons.filter((x) => x.priority === 2),
  ]) {
    const id = `${d.reason}|${JSON.stringify(d.data)}`;
    if (seenReason.has(id)) continue;
    seenReason.add(id);
    let p = d.priority;
    if (p === 1 && firstPriority >= DECISIONS_PRIORITY1_MAX) p = 2;
    if (p === 1) firstPriority += 1;
    decisions.push({
      reason_code: d.reason,
      priority: p,
      text_de: DECISION_TEXT[d.reason].slice(0, DECISION_TEXT_MAX),
      data: d.data,
    });
  }

  return {
    ...base,
    status: "ok",
    days: dayList,
    sessions,
    runs: placedRuns,
    cardio: cardioSlots,
    mobility,
    leg_split: volume.leg_split,
    weekly_sets,
    leg_sets_per_week: legSetsPerWeek,
    calf_sets_per_week: volume.calf_sets_per_week,
    core_sets_per_week: volume.core_sets_per_week,
    max_hard_runs: runs.max_hard_runs,
    max_hard_units_week: maxHardUnits,
    heavy_days_max: heavyDaysMax,
    cardio_minutes_week: cardioResult.cardio_minutes_week,
    assumptions,
    decisions,
    notices: dedupeNotices(notices),
    feasibility,
  };
}

function dedupeNotices(notices: Notice[]): Notice[] {
  const seen = new Set<string>();
  const out: Notice[] = [];
  for (const n of notices) {
    const id = `${n.code}|${JSON.stringify(n.data)}`;
    if (seen.has(id)) continue;
    seen.add(id);
    out.push(n);
  }
  return out;
}
