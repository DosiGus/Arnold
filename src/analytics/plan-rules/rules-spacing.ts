/**
 * Check rules: distances between runs and legs (ARN-WP W3-02; Handbuch 5.5,
 * F50 Anhang A, R-F75-37, R-F53-08, E6 2.8: O1, U-a-1, U-a-2, G-4, G-15,
 * G-25, G-26, U-b-27; G-13, AB-23, AB-60). Pure and deterministic.
 *
 * Every distance rule comes from the one table `planner/spacing.ts` (I-06):
 * this file only builds the entries of each weekday from the plan, forms the
 * pairs and turns every row with a code into a finding. No row, code, class
 * or limit is kept here.
 *
 * - Legs: the leg load of the weekday from `RuleInput.leg_load_by_weekday`
 *   (unknown counts as `heavy` there, G-15); a light day with jumps when the
 *   day has jump contacts (warm-up drills are not part of a session).
 * - Runs: role from `spacingRoleOf` (a race is hard for the distances,
 *   G-13); an unknown `run_type` is hard (OR-58 Nr. 3).
 * - Own cardio units like a run of the same intensity (AB-60): `hard`, and
 *   also `moderate` (a moderate run counts as hard, F43) and unknown
 *   intensity, are hard; `easy` is easy.
 * - Same session (`same_session`) comes from `placement = after_strength`
 *   only (AB-23), never from times; another unit on the same weekday is
 *   an own session on that day (`same_day_split`, O1).
 * - The week is cyclic (Sunday borders on Monday); units without weekday
 *   have no distance and are skipped.
 * - Strength next to a race: only the race rows of the table apply
 *   (`race_after_heavy_legs`, `strength_day_before_race`; E5 B27d "always a
 *   hint", OR-55 F3: race notes trigger no block rule). Between a race and
 *   other runs the race is a hard run (G-13).
 */
import { RUN_TYPES, type RunType } from "../../shared/run-contract.js";
import { spacingRoleOf } from "../planner/run-classes.js";
import {
  SPACING_TABLE,
  legsEntry,
  pairRules,
  type SpacingContext,
  type SpacingEntry,
  type SpacingRow,
} from "../planner/spacing.js";
import { priorityOf } from "../planner/template.js";
import { LEG_BLOCK_EARLY_WEEKS } from "../planner/constants.js";
import type {
  IsoWeekday,
  OverrideScope,
  PlanRule,
  PlanRuleCode,
  PlanUnderCheck,
  RuleInput,
} from "../planner/types.js";

type RawFinding = ReturnType<PlanRule["check"]>[number];
type Run = PlanUnderCheck["runs"][number];

/** Every code of the distance table, in table order, each once (I-06). */
export const SPACING_CODES: readonly PlanRuleCode[] = [
  ...new Set(
    SPACING_TABLE.map((row) => row.code).filter(
      (code): code is PlanRuleCode => code !== null,
    ),
  ),
];

/** The race rows: the only rows between a strength day and a race. */
const RACE_CODES: readonly PlanRuleCode[] = [
  "race_after_heavy_legs",
  "strength_day_before_race",
];

const WEEK: readonly IsoWeekday[] = [1, 2, 3, 4, 5, 6, 7];

/** One unit of a weekday with what the scope needs. */
interface Unit {
  readonly entry: SpacingEntry;
  /** session_id of the run or cardio unit; null for the legs of the day. */
  readonly unit_id: string | null;
  /** Run after the strength work in the same session (`after_strength`). */
  readonly same_session: boolean;
  /** Strength session the run follows (for `hard_run_in_combine`). */
  readonly after_session_id: string | null;
  /** The legs entry stands for an unknown leg load (G-15). */
  readonly unknown: boolean;
}

const isKnownRunType = (value: string): value is RunType =>
  (RUN_TYPES as readonly string[]).includes(value);

/** Role of a run; an unknown run type is hard (OR-58 Nr. 3). */
function runEntryOf(run: Run): SpacingEntry {
  const role = isKnownRunType(run.run_type)
    ? spacingRoleOf({
        run_type: run.run_type,
        is_race: run.is_race,
        minutes: run.minutes,
      })
    : "hard";
  return {
    kind: "run",
    role,
    race: run.is_race === true,
    minutes: run.minutes,
  };
}

/** Weekday of a run: its own, else the weekday of the session it follows. */
function weekdayOfRun(run: Run, plan: PlanUnderCheck): IsoWeekday | null {
  if (run.weekday !== null) return run.weekday;
  if (run.placement !== "after_strength" || run.after_session_id === null)
    return null;
  return (
    plan.sessions.find((s) => s.session_id === run.after_session_id)?.weekday ??
    null
  );
}

/** The units of every weekday (legs first, then runs, then cardio). */
export function unitsByWeekday(
  input: RuleInput,
): Map<IsoWeekday, readonly Unit[]> {
  const { plan, leg_load_by_weekday } = input;
  const out = new Map<IsoWeekday, Unit[]>();
  const add = (day: IsoWeekday, unit: Unit) =>
    out.set(day, [...(out.get(day) ?? []), unit]);

  for (const day of WEEK) {
    const load = leg_load_by_weekday[day];
    if (load === undefined) continue;
    const contacts = load.plyo_contacts;
    const jumps =
      contacts !== null && contacts.low + contacts.high + contacts.drop > 0;
    add(day, {
      entry: legsEntry(load.level, jumps),
      unit_id: null,
      same_session: false,
      after_session_id: null,
      unknown: load.unknown,
    });
  }
  for (const run of plan.runs) {
    const day = weekdayOfRun(run, plan);
    if (day === null) continue;
    add(day, {
      entry: runEntryOf(run),
      unit_id: run.session_id,
      same_session: run.placement === "after_strength",
      after_session_id: run.after_session_id,
      unknown: false,
    });
  }
  for (const cardio of plan.cardio) {
    if (cardio.weekday === null) continue;
    add(cardio.weekday, {
      entry: {
        kind: "run",
        role: cardio.intensity === "easy" ? "easy" : "hard",
        race: false,
        minutes: cardio.minutes,
      },
      unit_id: cardio.session_id,
      same_session: false,
      after_session_id: null,
      unknown: false,
    });
  }
  return out;
}

/**
 * Conditions of the table: priority of the scaffold (analysis: of the
 * profile, else balanced) and "beginner or early leg block" (strength
 * beginner, or `leg_block_week <= LEG_BLOCK_EARLY_WEEKS` in the checked week).
 */
export function spacingContextOf(input: RuleInput): SpacingContext {
  const { scaffold, profile, context } = input;
  const priority =
    scaffold !== null
      ? scaffold.template.priority
      : profile !== null
        ? priorityOf(profile).priority
        : "balanced";
  const strengthBeginner =
    scaffold !== null
      ? scaffold.template.levels.strength === "beginner"
      : profile !== null &&
        profile.modules.strength &&
        (profile.strength_level === null ||
          profile.strength_level === "beginner" ||
          profile.strength_last_training === "never");
  const legBlock = context.week_state?.leg_block_week ?? null;
  return {
    priority,
    beginner_or_early_block:
      strengthBeginner ||
      (legBlock !== null && legBlock <= LEG_BLOCK_EARLY_WEEKS),
  };
}

const isRace = (u: Unit) => u.entry.kind === "run" && u.entry.race;
const isLegs = (u: Unit) => u.entry.kind === "legs";

/** The run unit a finding is about (the scope's `run_session_id`). */
function runOf(row: SpacingRow, a: Unit, b: Unit): Unit | null {
  const runs = [a, b].filter((u) => u.entry.kind === "run");
  if (runs.length === 0) return null;
  if (runs.length === 1) return runs[0] as Unit;
  // Two runs: the hard one next to the long run, else the later one.
  if (row.code === "hard_run_next_to_long_run")
    return (
      runs.find((u) => u.entry.kind === "run" && u.entry.role === "hard") ?? b
    );
  return b;
}

/** First strength session on the weekday (stable plan order). */
function sessionOn(plan: PlanUnderCheck, day: IsoWeekday): string | null {
  return plan.sessions.find((s) => s.weekday === day)?.session_id ?? null;
}

function findingOf(
  row: SpacingRow,
  code: PlanRuleCode,
  input: RuleInput,
  a: Unit,
  b: Unit,
  dayA: IsoWeekday,
  dayB: IsoWeekday,
  gap: number,
): RawFinding {
  const run = runOf(row, a, b);
  const runDay = run === b ? dayB : run === a ? dayA : dayB;
  const legs = [a, b].find(isLegs) ?? null;
  const scope: OverrideScope = {};
  if (code === "hard_run_in_combine") {
    // Keys only when known: never an explicit `undefined` (OR-62 F6).
    const runId = run?.unit_id ?? null;
    const sessionId =
      run?.after_session_id ?? sessionOn(input.plan, runDay) ?? null;
    if (runId !== null) scope.run_session_id = runId;
    if (sessionId !== null) scope.session_id = sessionId;
  } else if (run !== null && run.unit_id !== null) {
    scope.run_session_id = run.unit_id;
    scope.weekday = runDay;
  } else {
    scope.weekday = dayB;
  }
  const minutes =
    run !== null && run.entry.kind === "run" ? run.entry.minutes : null;
  return {
    code,
    message_de: "",
    fix_hint_de: null,
    drawback_de: null,
    scope,
    data: {
      row: row.id,
      gap,
      first_weekday: dayA,
      second_weekday: dayB,
      value: minutes,
      unknown_leg_load: legs?.unknown ?? false,
    },
  };
}

/** The rows of one pair; strength next to a race keeps only the race rows. */
function rowsOf(
  a: Unit,
  b: Unit,
  gap: number,
  ctx: SpacingContext,
): SpacingRow[] {
  const sameSession =
    gap === 0 &&
    ((isLegs(a) && b.same_session) || (isLegs(b) && a.same_session));
  const rows = pairRules(
    { first: a.entry, second: b.entry, gap, same_session: sameSession },
    ctx,
  );
  const legsAndRace = (isLegs(a) && isRace(b)) || (isLegs(b) && isRace(a));
  return legsAndRace
    ? rows.filter((row) => row.code !== null && RACE_CODES.includes(row.code))
    : rows;
}

/** All distance findings of the plan, in weekday and table order. */
export function spacingFindings(input: RuleInput): RawFinding[] {
  const ctx = spacingContextOf(input);
  const units = unitsByWeekday(input);
  const out: RawFinding[] = [];
  for (const dayA of WEEK)
    for (const dayB of WEEK) {
      const gap = (dayB - dayA + 7) % 7;
      const xs = units.get(dayA) ?? [];
      const ys = units.get(dayB) ?? [];
      xs.forEach((a, i) =>
        ys.forEach((b, j) => {
          // On the same day every pair once; pairRules tries both orders.
          if (gap === 0 && j <= i) return;
          for (const row of rowsOf(a, b, gap, ctx)) {
            if (row.code === null) continue;
            out.push(findingOf(row, row.code, input, a, b, dayA, dayB, gap));
          }
        }),
      );
    }
  return out;
}

/** One rule for the whole table (R-F75-37: generated, not kept apart). */
export const SPACING_RULES: readonly PlanRule[] = [
  {
    codes: SPACING_CODES,
    check: spacingFindings,
  },
];
