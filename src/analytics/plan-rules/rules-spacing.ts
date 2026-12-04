/**
 * Check rules: distances between runs and legs (ARN-WP W3-02, W3-09b;
 * Handbuch 5.5, F50 Anhang A, R-F75-37, R-F53-08, E6 2.8: O1, U-a-1, U-a-2,
 * G-4, G-15, G-25, G-26, U-b-27; G-13, AB-23, AB-60). Pure and deterministic.
 *
 * Every distance rule comes from the one table `planner/spacing.ts` (I-06):
 * this file only builds the entries of each weekday from the plan, forms the
 * pairs and turns every row with a code into a finding. No row, code, class
 * or limit is kept here.
 *
 * - Legs: the leg load of the weekday from `RuleInput.leg_load_by_weekday`
 *   (unknown counts as `heavy` there, G-15); a light day with jumps when the
 *   day has jump contacts (warm-up drills are not part of a session). A day
 *   whose strength the checked week drops entirely (race day, X−1, taper)
 *   has no strength unit, like a run the week drops.
 * - Runs and own cardio as the checked week has them (`effectiveRuns`,
 *   `effectiveCardio`, OR-62 F1, W3-01c): a unit left as created counts as
 *   the week holds it (downgraded, or not at all where the week drops it).
 *   Role from `spacingRoleOf` (a race is hard for the distances, G-13); an
 *   unknown `run_type` is hard (OR-58 Nr. 3).
 * - A run after the strength work of a session (`after_strength`) is on that
 *   session's day (A-2, AB-23).
 * - Own cardio units like a run of the same intensity (AB-60): `hard`, and
 *   also `moderate` (a moderate run counts as hard, F43) and unknown
 *   intensity, are hard; `easy` is easy.
 * - The race (A-3, G-13, R-F103-01/-02): the race of the checked week, as
 *   `planWeek` places it from the profile's distance and the state's
 *   `days_to_race`; in analysis mode (no week) from the profile and the
 *   state. A race in the stored plan counts as well, a day once.
 * - Same session (`same_session`) comes from `placement = after_strength`
 *   only (AB-23), never from times; another unit on the same weekday is
 *   an own session on that day (`same_day_split`, O1).
 * - The week is cyclic (Sunday borders on Monday), except for the race: a
 *   dated event, its distances count inside the checked week only.
 * - A unit without weekday (A-1, G-15): it could lie on any day, so every
 *   distance it could break counts (each weekday is tried against the placed
 *   units and against the other units without weekday). A session without
 *   weekday brings its leg load and the runs after it along. The scope names
 *   the day of the placed counterpart (the unit itself has none; 1 when the
 *   counterpart has no day either), `data.unplaced` is set.
 * - Strength next to a race: only the race rows of the table apply
 *   (`race_after_heavy_legs`, `strength_day_before_race`; E5 B27d "always a
 *   hint", OR-55 F3: race notes trigger no block rule). Between a race and
 *   other runs the race is a hard run (G-13); the finding is about the other
 *   run, never about the race.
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
  LegLoad,
  OverrideScope,
  PlanRule,
  PlanRuleCode,
  PlanUnderCheck,
  RuleInput,
} from "../planner/types.js";
import { dayLoadCounter } from "./day-load.js";
import { weekValuesOf } from "./rules-volume.js";
import { effectiveCardio, effectiveRuns, weekdayOfRun } from "./rules-week.js";

type RawFinding = ReturnType<PlanRule["check"]>[number];
type Run = PlanUnderCheck["runs"][number];
type Cardio = PlanUnderCheck["cardio"][number];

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
  /** session_id of the run or cardio unit; null for legs and for a race the plan does not hold. */
  readonly unit_id: string | null;
  /** Run after the strength work in the same session (`after_strength`). */
  readonly same_session: boolean;
  /** Strength session the run follows (for `hard_run_in_combine`). */
  readonly after_session_id: string | null;
  /** The legs entry stands for an unknown leg load (G-15). */
  readonly unknown: boolean;
  /** The unit has no weekday (A-1). */
  readonly loose: boolean;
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

const legsUnit = (load: LegLoad, loose: boolean): Unit => {
  const contacts = load.plyo_contacts;
  const jumps =
    contacts !== null && contacts.low + contacts.high + contacts.drop > 0;
  return {
    entry: legsEntry(load.level, jumps),
    unit_id: null,
    same_session: false,
    after_session_id: null,
    unknown: load.unknown,
    loose,
  };
};

const runUnit = (run: Run, loose: boolean): Unit => ({
  entry: runEntryOf(run),
  unit_id: run.session_id,
  same_session: run.placement === "after_strength",
  after_session_id: run.after_session_id,
  unknown: false,
  loose,
});

const cardioUnit = (cardio: Cardio, loose: boolean): Unit => ({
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
  loose,
});

/** Local date → day number (UTC calendar arithmetic, no clock). */
function dayNumberOf(date: string): number | null {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(date);
  if (m === null) return null;
  return Math.round(
    Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3])) / 86_400_000,
  );
}

/**
 * The race days of the checked week (A-3): from the week `planWeek` built
 * (distance from the profile, day from the state's `days_to_race`); without a
 * week (analysis mode) from the profile's race distance and the state's
 * `today_local + days_to_race`, when that date lies in the state's week.
 */
export function raceDaysOf(
  input: Pick<RuleInput, "week" | "profile" | "context">,
): Array<{ weekday: IsoWeekday; minutes: number | null }> {
  if (input.week !== null)
    return input.week.days.flatMap((d) =>
      d.skipped
        ? []
        : d.runs
            .filter((r) => r.is_race)
            .map((r) => ({ weekday: d.weekday, minutes: r.minutes })),
    );
  const state = input.context.week_state;
  const profile = input.profile;
  if (
    state === null ||
    state.days_to_race === null ||
    profile === null ||
    !profile.modules.running ||
    (profile.run?.race_distance_km ?? null) === null
  )
    return [];
  const today = dayNumberOf(state.today_local);
  const start = dayNumberOf(state.week_start_local);
  if (today === null || start === null) return [];
  const offset = today + state.days_to_race - start;
  if (offset < 0 || offset > 6) return [];
  return [{ weekday: (offset + 1) as IsoWeekday, minutes: null }];
}

/**
 * Weekdays whose strength the checked week drops (race day, X−1, taper,
 * skipped day of a partial week): every position of every session there is
 * left as created and the week gives it no sets (`weekValuesOf`). Like the
 * runs the week drops, such a day has no strength unit (W3-01c). A session
 * that still hosts a counted run after it (an own change) stays.
 */
function droppedDaysOf(
  input: RuleInput,
  runs: readonly Run[],
): Set<IsoWeekday> {
  const values = weekValuesOf(input);
  const hosts = new Set(
    runs.flatMap((r) =>
      r.placement === "after_strength" && r.after_session_id !== null
        ? [r.after_session_id]
        : [],
    ),
  );
  const byDay = new Map<IsoWeekday, boolean>();
  for (const session of input.plan.sessions) {
    if (session.weekday === null) continue;
    const gone =
      !hosts.has(session.session_id) &&
      session.items.length > 0 &&
      session.items.every((item) => values.get(item.plan_item_id)?.sets === 0);
    byDay.set(session.weekday, (byDay.get(session.weekday) ?? true) && gone);
  }
  return new Set([...byDay].filter(([, gone]) => gone).map(([day]) => day));
}

/** The placed units of every weekday (legs first, then runs, cardio, race). */
export function unitsByWeekday(
  input: RuleInput,
): Map<IsoWeekday, readonly Unit[]> {
  const { plan, leg_load_by_weekday } = input;
  const out = new Map<IsoWeekday, Unit[]>();
  const add = (day: IsoWeekday, unit: Unit) =>
    out.set(day, [...(out.get(day) ?? []), unit]);

  const runs = effectiveRuns(input);
  const dropped = droppedDaysOf(input, runs);
  for (const day of WEEK) {
    const load = leg_load_by_weekday[day];
    if (load !== undefined && !dropped.has(day))
      add(day, legsUnit(load, false));
  }
  for (const run of runs) {
    const day = weekdayOfRun(run, plan);
    if (day !== null) add(day, runUnit(run, false));
  }
  for (const cardio of effectiveCardio(input))
    if (cardio.weekday !== null) add(cardio.weekday, cardioUnit(cardio, false));
  for (const race of raceDaysOf(input)) {
    if ((out.get(race.weekday) ?? []).some(isRace)) continue;
    add(race.weekday, {
      entry: {
        kind: "run",
        role: "hard",
        race: true,
        minutes: race.minutes,
      },
      unit_id: null,
      same_session: false,
      after_session_id: null,
      unknown: false,
      loose: false,
    });
  }
  return out;
}

/**
 * The units without weekday (A-1), grouped by what lies on one day: a
 * session without weekday with its leg load and the runs after it, every
 * other run and own cardio unit alone.
 */
export function looseGroupsOf(input: RuleInput): Unit[][] {
  const { plan } = input;
  const runs = effectiveRuns(input).filter(
    (r) => weekdayOfRun(r, plan) === null,
  );
  const { loadOf } = dayLoadCounter(input);
  const groups: Unit[][] = [];
  const taken = new Set<string>();
  for (const session of plan.sessions) {
    if (session.weekday !== null) continue;
    const group = [legsUnit(loadOf([session]), true)];
    for (const run of runs)
      if (
        run.placement === "after_strength" &&
        run.after_session_id === session.session_id
      ) {
        group.push(runUnit(run, true));
        taken.add(run.session_id);
      }
    groups.push(group);
  }
  for (const run of runs)
    if (!taken.has(run.session_id)) groups.push([runUnit(run, true)]);
  for (const cardio of effectiveCardio(input))
    if (cardio.weekday === null) groups.push([cardioUnit(cardio, true)]);
  return groups;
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

/**
 * The run unit a finding is about (the scope's `run_session_id`): never a
 * race (the plan does not change it, G-13), else the hard one next to the
 * long run, else the later one.
 */
function runOf(row: SpacingRow, a: Unit, b: Unit): Unit | null {
  const runs = [a, b].filter((u) => u.entry.kind === "run" && !isRace(u));
  if (runs.length === 0)
    return [a, b].find((u) => u.entry.kind === "run") ?? null;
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

/** Day a scope names for a unit: its own; for a loose one the counterpart's, else 1. */
function scopeDayOf(
  unit: Unit,
  day: IsoWeekday,
  other: Unit,
  otherDay: IsoWeekday,
): IsoWeekday {
  if (!unit.loose) return day;
  return other.loose ? 1 : otherDay;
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
  const other = run === a ? b : a;
  const runDay = run === a ? dayA : dayB;
  const otherDay = run === a ? dayB : dayA;
  const legs = [a, b].find(isLegs) ?? null;
  const scope: OverrideScope = {};
  if (code === "hard_run_in_combine") {
    // Keys only when known: never an explicit `undefined` (OR-62 F6).
    const runId = run?.unit_id ?? null;
    const sessionId =
      run?.after_session_id ??
      (run?.loose === true ? null : sessionOn(input.plan, runDay)) ??
      null;
    if (runId !== null) scope.run_session_id = runId;
    if (sessionId !== null) scope.session_id = sessionId;
  } else if (run !== null && run.unit_id !== null) {
    scope.run_session_id = run.unit_id;
    scope.weekday = scopeDayOf(run, runDay, other, otherDay);
  } else {
    scope.weekday = scopeDayOf(b, dayB, a, dayA);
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
      ...(a.loose || b.loose ? { unplaced: true } : {}),
    },
  };
}

/**
 * The rows of one pair; strength next to a race keeps only the race rows.
 * `together`: the two units may form one session (both placed, or of the
 * same group without weekday).
 */
function rowsOf(
  a: Unit,
  b: Unit,
  gap: number,
  ctx: SpacingContext,
  together: boolean,
): SpacingRow[] {
  const sameSession =
    together &&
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
  /** Every row of the ordered pair a@dayA → b@dayB. */
  const pair = (
    a: Unit,
    b: Unit,
    dayA: IsoWeekday,
    dayB: IsoWeekday,
    together: boolean,
  ) => {
    // The race is one date: its distances run inside the checked week, not
    // around it (the Monday of a race week is six days before a Sunday race).
    if ((isRace(a) || isRace(b)) && dayB < dayA) return;
    const gap = (dayB - dayA + 7) % 7;
    for (const row of rowsOf(a, b, gap, ctx, together)) {
      if (row.code === null) continue;
      out.push(findingOf(row, row.code, input, a, b, dayA, dayB, gap));
    }
  };
  /** Both orders of two units on two days; on the same day once (pairRules tries both). */
  const both = (
    a: Unit,
    b: Unit,
    dayA: IsoWeekday,
    dayB: IsoWeekday,
    together: boolean,
  ) => {
    pair(a, b, dayA, dayB, together);
    if (dayA !== dayB) pair(b, a, dayB, dayA, together);
  };

  for (const dayA of WEEK)
    for (const dayB of WEEK) {
      const xs = units.get(dayA) ?? [];
      const ys = units.get(dayB) ?? [];
      xs.forEach((a, i) =>
        ys.forEach((b, j) => {
          // On the same day every pair once; pairRules tries both orders.
          if (dayA === dayB && j <= i) return;
          pair(a, b, dayA, dayB, true);
        }),
      );
    }

  // A-1: units without weekday, tried on every weekday.
  const groups = looseGroupsOf(input);
  groups.forEach((group, g) => {
    // Inside the group: one day, one session.
    group.forEach((a, i) =>
      group.forEach((b, j) => {
        if (j > i) pair(a, b, 1, 1, true);
      }),
    );
    for (const day of WEEK)
      for (const a of group) {
        // Against the placed units.
        for (const other of WEEK)
          for (const b of units.get(other) ?? []) both(a, b, day, other, false);
        // Against the later groups without weekday.
        for (const later of groups.slice(g + 1))
          for (const other of WEEK)
            for (const b of later) both(a, b, day, other, false);
      }
  });
  return out;
}

/** One rule for the whole table (R-F75-37: generated, not kept apart). */
export const SPACING_RULES: readonly PlanRule[] = [
  {
    codes: SPACING_CODES,
    check: spacingFindings,
  },
];
