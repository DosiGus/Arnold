/**
 * Rule matrix of the plan check (ARN-WP W3-05; E5 1.5, 1.6, W3-1; A2-abgleich
 * 4; OR-58 Nr. 2 and Nr. 5, OR-67). Every one of the 41 hard and overridable
 * rules is triggered once and narrowly not triggered once, on the filled
 * plans of the 24 profiles (`v2Cases`). Each row names its base profile, the
 * change that triggers the rule and the neighbouring change that must not.
 * Besides: the override cross checks of E5 1.5 Nr. 1 to 7, the scope fields
 * every rule sets (OR-58 Nr. 2) and the text rule (at most 140 characters, no
 * digit except `age_below_minimum`, no promise; OR-58 Nr. 5).
 */
import { describe, expect, test } from "vitest";
import { DRAWBACKS, specOf } from "../src/analytics/plan-rules/codes";
import {
  PLAN_RULE_SET,
  evaluatePlan,
} from "../src/analytics/plan-rules/evaluate";
import {
  validateOverride,
  overrideCovers,
} from "../src/analytics/plan-rules/overrides";
import {
  OVERRIDES_MAX_PER_VERSION,
  TIME_OVERRIDABLE_ABOVE,
} from "../src/analytics/planner/constants";
import { traitsOf } from "../src/analytics/planner/exercise-traits";
import { toleranceOf } from "../src/analytics/planner/template-volume";
import type {
  Finding,
  IsoWeekday,
  Override,
  PlannerProfile,
  PlanRuleCode,
  PlanUnderCheck,
} from "../src/analytics/planner/types";
import { deriveRuleInput } from "../src/analytics/plan-rules/evaluate";
import { standardStateFor } from "../src/analytics/planner/week";
import { CATALOG, MON, addDays } from "./analytics-week-planner-fixtures";
import {
  BARBELL,
  CHECKED_CODES,
  FILLER,
  JUMP,
  LEG_ROW,
  MEDIUM_PICK,
  MUTATORS,
  PROTECT_PICK,
  addRun,
  blocking,
  cardioUnit,
  copy,
  ctx,
  evaluate,
  findingOf,
  fullSessions,
  has,
  itemsOf,
  itemsOfGroup,
  moveSession,
  overrideFor,
  rowOf,
  scopeFieldsOf,
  swapTo,
  type CheckedCode,
  type Edit,
  type PlanCase,
  type Session,
} from "./analytics-plan-rules-fixtures";
import { v2Cases } from "./fixtures/plan-rules-v2-profiles";
import {
  expectFindingTextsOk,
  expectRuleTextsOk,
} from "./helpers/plan-rules-text";

const CASES = new Map(v2Cases().map((c) => [c.id, c] as const));
const base = (id: string): PlanCase => {
  const c = CASES.get(id);
  if (c === undefined) throw new Error(`no case ${id}`);
  return c;
};

/** A change of the plan only. */
const change = (
  c: PlanCase,
  fn: (p: PlanUnderCheck, c: PlanCase) => void,
): Edit => {
  const p = copy(c.plan);
  fn(p, c);
  return { plan: p };
};
/** A change of the user's input (and optionally of the plan). */
const input = (
  c: PlanCase,
  patch: Partial<PlannerProfile>,
  fn: (p: PlanUnderCheck, c: PlanCase) => void = () => undefined,
): Edit => {
  const p = copy(c.plan);
  fn(p, c);
  return { plan: p, profile: { ...c.profile, ...patch } };
};
const mutated =
  (code: CheckedCode) =>
  (c: PlanCase): Edit => {
    const e = MUTATORS[code](c);
    if (e === null)
      throw new Error(`${code}: mutator does not apply to ${c.id}`);
    return e;
  };

const sessionOf = (p: PlanUnderCheck, id: string): Session => {
  const s = p.sessions.find((x) => x.session_id === id);
  if (s === undefined) throw new Error(`no session ${id}`);
  return s;
};
const runOf = (p: PlanUnderCheck, id: string) => {
  const r = p.runs.find((x) => x.session_id === id);
  if (r === undefined) throw new Error(`no run ${id}`);
  return r;
};

/** Changes the sets of one chest-like group by `delta` through one position. */
function shiftGroup(
  c: PlanCase,
  p: PlanUnderCheck,
  group: string,
  delta: number,
): void {
  const hits = itemsOfGroup(c, p, p.sessions, group).filter(
    ({ item }) => item.sets !== null,
  );
  if (hits.length === 0) throw new Error(`no position to shift ${group}`);
  let left = delta;
  for (const { item } of hits) {
    if (left === 0) break;
    const sets = item.sets as number;
    // Positive: all on the first position; negative: down to one set each.
    const next = left > 0 ? sets + left : Math.max(1, sets + left);
    left -= next - sets;
    item.sets = next;
  }
  if (left !== 0) throw new Error(`cannot shift ${group} by ${delta}`);
}

const weeklyOf = (c: PlanCase, p: PlanUnderCheck, group: string): number =>
  (evaluate(c, p).weekly_sets as Record<string, number | null>)[group] ?? 0;

/** Sets until the first session needs more than `ratio` of its budget. */
function setsForRatio(c: PlanCase, p: PlanUnderCheck, ratio: number): number {
  const session = p.sessions[0] as Session;
  const item = session.items[0]!;
  const start = item.sets as number;
  for (let n = start; n < start + 400; n++) {
    item.sets = n;
    const r = deriveRuleInput(p, c.scaffold, c.profile, ctx(c.state))
      .session_minutes[session.session_id]?.budget_ratio;
    if (r !== null && r !== undefined && r > ratio + 1e-9) return n;
  }
  throw new Error("no set count reaches the ratio");
}

interface Row {
  code: CheckedCode;
  base: string;
  /** The change that must raise the code. */
  trigger: (c: PlanCase) => Edit;
  /** The scope an overridable rule sets on the triggered finding. */
  scope?: Record<string, unknown>;
  /** The neighbouring change that must not. */
  near: (c: PlanCase) => Edit;
  /** Profile the neighbouring change starts from, when not the same. */
  near_base?: string;
}

const ROWS: Row[] = [
  /* -------- hard */
  {
    code: "missing_required_input",
    base: "B02",
    trigger: (c) => input(c, { health_notice: null }),
    near: (c) =>
      input(c, {
        health_notice: { text_version: "v1", adult_confirmed: true },
      }),
  },
  {
    code: "age_below_minimum",
    base: "B02",
    trigger: (c) => input(c, { age_years: 17 }),
    near: (c) => input(c, { age_years: 18 }),
  },
  {
    code: "days_total_exceeded",
    base: "B02",
    trigger: (c) => change(c, (p) => void addRun(p, 3, "base", 30)),
    near: (c) => change(c, (p) => void addRun(p, 1, "base", 30)),
  },
  {
    code: "fixed_day_violated",
    base: "B10",
    trigger: (c) => change(c, (p) => moveSession(p, "sess-S3", 4)),
    // Fixed days 1, 2, 3: two sessions swap their days, all stay on fixed days.
    near: (c) =>
      change(c, (p) => {
        sessionOf(p, "sess-S1").weekday = 3;
        sessionOf(p, "sess-S3").weekday = 1;
      }),
  },
  {
    code: "no_rest_day",
    base: "B02",
    trigger: (c) =>
      change(c, (p) => {
        for (const d of [3, 6, 7] as IsoWeekday[]) addRun(p, d, "base", 30);
      }),
    near: (c) =>
      change(c, (p) => {
        for (const d of [3, 6] as IsoWeekday[]) addRun(p, d, "base", 30);
      }),
  },
  {
    code: "main_slot_unfilled",
    base: "B02",
    trigger: (c) =>
      change(c, (p) => {
        swapTo(sessionOf(p, "sess-S2").items[0]!, FILLER);
      }),
    near: (c) =>
      change(c, (p) => {
        const main = sessionOf(p, "sess-S2").items[0]!;
        const pattern = main.traits!.pattern;
        swapTo(
          main,
          CATALOG.find(
            (r) =>
              r.exercise_id !== main.exercise_id &&
              r.kind === "strength" &&
              traitsOf(r).pattern === pattern &&
              traitsOf(r).measure === "reps",
          )!,
        );
      }),
  },
  {
    code: "pattern_week_missing",
    base: "B02",
    scope: {},
    trigger: mutated("pattern_week_missing"),
    near: (c) =>
      change(c, (p) => {
        const pushes = itemsOf(p).filter(
          (i) => i.traits?.pattern === "push_horizontal",
        );
        for (const item of pushes.slice(1)) swapTo(item, FILLER);
      }),
  },
  {
    code: "no_compound",
    base: "B02",
    scope: { session_id: "sess-S1" },
    trigger: (c) =>
      change(c, (p) => {
        for (const item of sessionOf(p, "sess-S1").items) swapTo(item, FILLER);
      }),
    near: (c) =>
      change(c, (p) => {
        for (const item of sessionOf(p, "sess-S1").items.slice(1))
          swapTo(item, FILLER);
      }),
  },
  {
    code: "main_not_first",
    base: "B02",
    trigger: (c) =>
      change(c, (p) => {
        const s = sessionOf(p, "sess-S1");
        s.items[0]!.exercise_order = s.items.length + 1;
      }),
    near: (c) =>
      change(c, (p) => {
        const s = sessionOf(p, "sess-S1");
        const [a, b] = [s.items[1]!, s.items[2]!];
        [a.exercise_order, b.exercise_order] = [
          b.exercise_order,
          a.exercise_order,
        ];
      }),
  },
  {
    code: "main_in_superset",
    base: "B23",
    trigger: (c) =>
      change(c, (p) => {
        const s = sessionOf(p, "sess-S1");
        s.items[0]!.superset_group = 1;
        s.items[1]!.superset_group = 1;
      }),
    near: (c) =>
      change(c, (p) => {
        sessionOf(p, "sess-S1").items[0]!.superset_group = 1;
      }),
  },
  {
    code: "rep_range_missing",
    base: "B02",
    trigger: (c) =>
      change(c, (p) => {
        sessionOf(p, "sess-S1").items[0]!.reps_min = null;
      }),
    near: (c) =>
      change(c, (p) => {
        const item = sessionOf(p, "sess-S1").items[0]!;
        item.reps_min = item.reps_max;
      }),
  },
  {
    code: "hard_run_forbidden",
    base: "B05",
    trigger: (c) =>
      change(c, (p) => {
        addRun(p, 3, "tempo", 40);
        addRun(p, 1, "tempo", 40);
      }),
    near: (c) => change(c, (p) => void addRun(p, 3, "tempo", 40)),
  },
  {
    code: "avoided_exercise",
    base: "B02",
    trigger: (c) =>
      input(c, { avoided_exercise_ids: [itemsOf(c.plan)[0]!.exercise_id] }),
    near: (c) => {
      const first = itemsOf(c.plan)[0]!;
      const inPlan = new Set(itemsOf(c.plan).map((i) => i.exercise_id));
      const sibling = CATALOG.find(
        (r) =>
          r.family_key === rowOf(first.exercise_id).family_key &&
          r.exercise_id !== first.exercise_id &&
          !inPlan.has(r.exercise_id),
      );
      return input(c, {
        avoided_exercise_ids: [sibling?.exercise_id ?? "not-in-plan"],
      });
    },
  },
  {
    code: "equipment_impossible",
    base: "B29",
    trigger: (c) =>
      change(c, (p) => {
        swapTo(itemsOf(p).at(-1)!, BARBELL);
      }),
    near: (c) =>
      input(
        c,
        {
          environment: "mixed",
          place_by_weekday: { 1: "gym", 3: "gym", 5: "gym" },
        },
        (p) => {
          swapTo(itemsOf(p).at(-1)!, BARBELL);
        },
      ),
  },
  {
    code: "unknown_exercise",
    base: "B02",
    trigger: mutated("unknown_exercise"),
    near: (c) =>
      change(c, (p) => {
        itemsOf(p)[0]!.exercise_id = "own-1234";
      }),
  },
  {
    code: "warning_sign_active",
    base: "B02",
    trigger: (c) => input(c, { safety_state: "stop_and_check" }),
    near: (c) =>
      input(c, { safety_state: "none", protect_areas_temp: ["knee"] }),
  },
  {
    code: "race_beyond_half_marathon",
    base: "B06",
    trigger: (c) =>
      input(c, { run: { ...c.profile.run!, race_distance_km: 42.195 } }),
    near: (c) =>
      input(c, { run: { ...c.profile.run!, race_distance_km: 21.1 } }),
  },
  {
    code: "session_names_numbered",
    base: "B02",
    trigger: (c) =>
      change(c, (p) =>
        p.sessions.forEach((s, i) => {
          s.session_name = `Training ${i + 1}`;
        }),
      ),
    near: (c) =>
      change(c, (p) =>
        p.sessions.forEach((s, i) => {
          s.session_name = [
            "Oberkörper",
            "Unterkörper",
            "Brust und Rücken",
            "Beine und Schultern",
          ][i]!;
        }),
      ),
  },

  /* -------- overridable */
  {
    code: "strength_sessions_mismatch",
    scope: {},
    base: "B03",
    trigger: mutated("strength_sessions_mismatch"),
    near: (c) =>
      change(c, (p) => {
        moveSession(p, "sess-S1", 5);
        moveSession(p, "sess-S3", 1);
      }),
  },
  {
    code: "run_sessions_mismatch",
    scope: {},
    base: "B03",
    trigger: (c) => change(c, (p) => void addRun(p, null, "base", 30)),
    near: (c) =>
      change(c, (p) => {
        runOf(p, "run-R1").weekday = 6;
      }),
  },
  {
    code: "fewer_days_than_skeleton",
    scope: {},
    base: "B03",
    trigger: (c) =>
      change(c, (p) => {
        runOf(p, "run-R1").weekday = 3;
      }),
    // The run moves to another free day: four training days stay.
    near: (c) =>
      change(c, (p) => {
        runOf(p, "run-R1").weekday = 6;
      }),
  },
  {
    code: "hard_run_after_heavy_legs",
    scope: { run_session_id: "run-R1", weekday: 5 },
    base: "B05",
    trigger: (c) =>
      change(c, (p) => {
        runOf(p, "run-R1").weekday = 5;
      }),
    // Two days after the legs of day 4: the hard run on day 6, easy run on 7.
    near: (c) =>
      change(c, (p) => {
        runOf(p, "run-R1").weekday = 6;
        runOf(p, "run-R2").weekday = 7;
      }),
  },
  {
    code: "run_inside_heavy_leg_session",
    scope: { run_session_id: "mut-run-3", weekday: 2 },
    base: "B05",
    trigger: (c) =>
      change(c, (p) =>
        addRun(p, null, "base", 20, {
          placement: "after_strength",
          after_session_id: "sess-S2",
        }),
      ),
    near: (c) =>
      change(c, (p) =>
        addRun(p, null, "base", 20, {
          placement: "after_strength",
          after_session_id: "sess-S1",
        }),
      ),
  },
  {
    code: "hard_run_same_day_heavy_legs",
    scope: { run_session_id: "mut-run-3", weekday: 2 },
    base: "B05",
    trigger: (c) => change(c, (p) => void addRun(p, 2, "tempo", 40)),
    near: (c) => change(c, (p) => void addRun(p, 3, "tempo", 40)),
  },
  {
    code: "long_run_next_to_heavy_legs",
    scope: { run_session_id: "mut-run-3", weekday: 1 },
    base: "B05",
    trigger: (c) => change(c, (p) => void addRun(p, 1, "long", 90)),
    near: (c) => change(c, (p) => void addRun(p, 1, "long", 89)),
  },
  {
    code: "hard_runs_too_close",
    scope: { run_session_id: "run-R1", weekday: 6 },
    base: "B05",
    trigger: (c) => change(c, (p) => void addRun(p, 5, "tempo", 40)),
    near: (c) => change(c, (p) => void addRun(p, 3, "tempo", 40)),
  },
  {
    code: "hard_run_next_to_long_run",
    scope: { run_session_id: "mut-run-4", weekday: 5 },
    base: "B06",
    trigger: (c) => change(c, (p) => void addRun(p, 5, "tempo", 40)),
    near: (c) => change(c, (p) => void addRun(p, 4, "tempo", 40)),
  },
  {
    code: "hard_run_in_combine",
    scope: { run_session_id: "run-R2", session_id: "sess-S3" },
    base: "B11",
    trigger: (c) =>
      change(c, (p) => {
        runOf(p, "run-R2").run_type = "tempo";
      }),
    near: (c) =>
      change(c, (p) => {
        runOf(p, "run-R2").minutes = 45;
      }),
  },
  {
    code: "hard_runs_exceeded",
    scope: {},
    base: "B05",
    trigger: (c) => change(c, (p) => void addRun(p, 3, "tempo", 40)),
    // The one hard run stays at the maximum, only on another day.
    near: (c) =>
      change(c, (p) => {
        runOf(p, "run-R1").weekday = 7;
        runOf(p, "run-R2").weekday = 6;
      }),
  },
  {
    code: "hard_units_exceeded",
    scope: {},
    base: "B02",
    trigger: (c) =>
      change(c, (p) => {
        p.cardio.push(cardioUnit("c1", 3, "hard"), cardioUnit("c2", 6, "hard"));
      }),
    near: (c) =>
      change(c, (p) => {
        p.cardio.push(cardioUnit("c1", 3, "hard"));
      }),
  },
  {
    code: "leg_load_above_skeleton",
    scope: { weekday: 3, session_id: "sess-S2" },
    base: "B03",
    // The light day of the skeleton: the first leg-set count that makes the
    // day heavy blocks, one set less stays light.
    trigger: (c) =>
      change(c, (p) => {
        legSetsOnWednesday(c, p, 0);
      }),
    near: (c) =>
      change(c, (p) => {
        legSetsOnWednesday(c, p, -1);
      }),
  },
  {
    code: "weekly_sets_out_of_tolerance",
    scope: { muscle_group: "chest" },
    base: "B02",
    // Chest: target T, d = max(2, round(0.15 T)); above T + d blocks, T + d does not.
    trigger: (c) =>
      change(c, (p) => {
        const T = c.scaffold.standard_week.weekly_sets_target.chest as number;
        const d = toleranceOf(T);
        shiftGroup(
          c,
          p,
          "chest",
          Math.ceil(T + d + 0.5 - weeklyOf(c, p, "chest")),
        );
      }),
    near: (c) =>
      change(c, (p) => {
        const T = c.scaffold.standard_week.weekly_sets_target.chest as number;
        const d = toleranceOf(T);
        shiftGroup(c, p, "chest", Math.floor(T + d - weeklyOf(c, p, "chest")));
      }),
  },
  {
    code: "focus_not_emphasised",
    scope: { muscle_group: "chest" },
    base: "B18",
    // Chest has to reach the median of the other groups plus the margin the
    // rule itself reports (`data.median`, `data.margin`).
    trigger: (c) =>
      change(c, (p) => {
        shiftGroup(c, p, "chest", focusSets(c, p) - 1);
      }),
    near: (c) =>
      change(c, (p) => {
        shiftGroup(c, p, "chest", focusSets(c, p));
      }),
  },
  {
    code: "protect_area_high_load",
    scope: { session_id: "sess-S1" },
    base: "B02",
    trigger: (c) =>
      input(c, { protect_areas: [PROTECT_PICK.area] }, (p) => {
        swapTo(itemsOf(p).at(-1)!, PROTECT_PICK.row);
      }),
    near: (c) =>
      input(c, { protect_areas: [MEDIUM_PICK.area] }, (p) => {
        const last = itemsOf(p).at(-1)!;
        swapTo(last, MEDIUM_PICK.row);
        last.target_rir = 3;
        last.reps_min = 10;
        last.reps_max = 12;
      }),
  },
  {
    code: "rir_zero_main_lift",
    scope: { session_id: "sess-S1" },
    base: "B02",
    trigger: (c) =>
      change(c, (p) => {
        sessionOf(p, "sess-S1").items[0]!.target_rir = 0;
      }),
    near: (c) =>
      change(c, (p) => {
        sessionOf(p, "sess-S1").items[0]!.target_rir = 1;
      }),
  },
  {
    code: "top_backoff_beginner",
    scope: { session_id: "sess-S1" },
    base: "B01",
    trigger: (c) =>
      change(c, (p) => {
        itemsOf(p)[0]!.set_scheme = "top_backoff";
      }),
    near_base: "B02",
    near: (c) =>
      change(c, (p) => {
        itemsOf(p)[0]!.set_scheme = "top_backoff";
      }),
  },
  {
    code: "plyometric_beginner",
    scope: { session_id: "sess-S3" },
    base: "B01",
    trigger: (c) =>
      change(c, (p) => {
        swapTo(itemsOf(p).at(-1)!, JUMP);
      }),
    near_base: "B02",
    near: (c) =>
      change(c, (p) => {
        swapTo(itemsOf(p).at(-1)!, JUMP);
      }),
  },
  {
    code: "beginner_strength_sessions_exceeded",
    scope: {},
    base: "B01",
    trigger: (c) => change(c, (p) => addStrengthDays(p, [2, 4])),
    near: (c) => change(c, (p) => addStrengthDays(p, [2])),
  },
  {
    code: "beginner_days_exceeded",
    scope: {},
    base: "B01",
    trigger: (c) =>
      change(c, (p) => {
        for (const d of [2, 4, 6] as IsoWeekday[]) addRun(p, d, "base", 30);
      }),
    near: (c) =>
      change(c, (p) => {
        for (const d of [2, 4] as IsoWeekday[]) addRun(p, d, "base", 30);
      }),
  },
  {
    code: "beginner_group_frequency_low",
    scope: { muscle_group: "chest" },
    base: "B01",
    trigger: mutated("beginner_group_frequency_low"),
    near: (c) =>
      change(c, (p) => {
        // Two sessions still train the group: remove it from the third only.
        const sessions = fullSessions(c, p).filter((s) => s.items.length > 0);
        for (const group of Object.keys(
          c.scaffold.standard_week.weekly_sets_target,
        )) {
          const hits = itemsOfGroup(c, p, sessions, group);
          const trained = [...new Set(hits.map((h) => h.session))];
          if (trained.length < 3) continue;
          const drop = new Set(
            hits.filter((h) => h.session === trained[2]).map((h) => h.item),
          );
          for (const s of p.sessions)
            s.items = s.items.filter((i) => !drop.has(i));
          return;
        }
        throw new Error("no group trained in three sessions");
      }),
  },
  {
    code: "time_budget_exceeded",
    scope: { session_id: "sess-S1" },
    base: "B02",
    // +35 % exactly stays a hint (`time_budget_long`), one set more blocks.
    trigger: (c) =>
      change(c, (p) => {
        (p.sessions[0] as Session).items[0]!.sets = setsForRatio(
          c,
          copy(p),
          TIME_OVERRIDABLE_ABOVE,
        );
      }),
    near: (c) =>
      change(c, (p) => {
        (p.sessions[0] as Session).items[0]!.sets =
          setsForRatio(c, copy(p), TIME_OVERRIDABLE_ABOVE) - 1;
      }),
  },
];

/** Change of the chest sets that reaches the focus line exactly (median + margin, as the rule reports it). */
function focusSets(c: PlanCase, p: PlanUnderCheck): number {
  const low = copy(p);
  for (const { item } of itemsOfGroup(c, low, low.sessions, "chest"))
    item.sets = 1;
  const probe = findingOf(evaluate(c, low), "focus_not_emphasised");
  const median = probe?.data.median as number;
  const margin = probe?.data.margin as number;
  if (typeof median !== "number" || typeof margin !== "number")
    throw new Error("the rule does not report median and margin");
  return Math.ceil(median + margin - weeklyOf(c, p, "chest") - 1e-9);
}

/** The Wednesday session of B03 gets the leg sets at which the day turns heavy (offset 0), or one set below. */
function legSetsOnWednesday(
  c: PlanCase,
  p: PlanUnderCheck,
  offset: number,
): void {
  const last = sessionOf(p, "sess-S2").items.at(-1)!;
  swapTo(last, LEG_ROW);
  last.target_rir = 3;
  for (let n = 1; n <= 20; n++) {
    last.sets = n;
    if (evaluate(c, p).leg_load_by_weekday[3]?.level === "heavy") {
      last.sets = Math.max(1, n + offset);
      return;
    }
  }
  throw new Error("the day never turns heavy");
}

function addStrengthDays(p: PlanUnderCheck, days: IsoWeekday[]): void {
  for (const d of days)
    p.sessions.push({
      ...copy(p.sessions[0] as Session),
      session_id: `extra-${d}`,
      weekday: d,
    });
}

const run = (c: PlanCase, e: Edit) =>
  evaluate(c, e.plan, {
    profile: e.profile ?? c.profile,
    scaffold: e.scaffold ?? c.scaffold,
  });

describe("rule matrix: 41 rules, each triggered once and narrowly not", () => {
  test("the matrix holds exactly the 41 hard and overridable rules", () => {
    expect(ROWS.map((r) => r.code).sort()).toEqual([...CHECKED_CODES].sort());
    expect(new Set(ROWS.map((r) => r.code)).size).toBe(41);
    expect(ROWS.filter((r) => specOf(r.code).class === "hard")).toHaveLength(
      16,
    );
    expect(
      ROWS.filter((r) => specOf(r.code).class === "overridable"),
    ).toHaveLength(25);
  });

  test("the 24 filled plans raise no block", () => {
    expect(CASES.size).toBe(24);
    for (const c of CASES.values())
      expect(
        blocking(evaluate(c, c.plan)).map((f) => f.code),
        c.id,
      ).toEqual([]);
  });

  describe.each(ROWS)(
    "$code",
    ({ code, base: id, trigger, near, near_base, scope }) => {
      test(`triggered (${id})`, () => {
        const c = base(id);
        expect(has(evaluate(c, c.plan), code), "base plan").toBe(false);
        const result = run(c, trigger(c));
        const found = findingOf(result, code);
        expect(
          found,
          `findings: ${result.findings.map((f) => f.code)}`,
        ).toBeDefined();
        expect(found?.class).toBe(specOf(code).class);
        if (found?.class !== "hint") expect(blocking(result)).toContain(found);
        if (specOf(code).class === "overridable") {
          expect(scope, "row has a scope").toBeDefined();
          expect(
            result.findings.filter((f) => f.code === code).map((f) => f.scope),
          ).toContainEqual(scope);
        }
      });

      test(`narrowly not triggered (${near_base ?? id})`, () => {
        const c = base(near_base ?? id);
        const result = run(c, near(c));
        expect(
          has(result, code),
          `findings: ${result.findings.map((f) => f.code)}`,
        ).toBe(false);
      });
    },
  );
});

describe("neighbours named in E5 1.5", () => {
  test("89 minutes before heavy legs: only the hint, 90 blocks (long run)", () => {
    const c = base("B05");
    const hint = run(
      c,
      change(c, (p) => void addRun(p, 1, "long", 89)),
    );
    expect(has(hint, "long_run_before_heavy_legs")).toBe(true);
    expect(has(hint, "long_run_next_to_heavy_legs")).toBe(false);
  });

  test("a combine run of 45 minutes on request raises no block", () => {
    const c = base("B11");
    const e = change(c, (p) => {
      runOf(p, "run-R2").minutes = 45;
    });
    expect(blocking(run(c, e)).map((f) => f.code)).not.toContain(
      "hard_run_in_combine",
    );
  });

  test("a firm long-run limit has no margin: 75 passes, 76 blocks", () => {
    const c = base("B06");
    const profile = {
      ...c.profile,
      run: {
        ...c.profile.run!,
        long_run_minutes_max: 75,
        long_run_minutes_firm: true,
      },
    };
    const at = (minutes: number) =>
      run(
        c,
        input(c, { run: profile.run }, (p) => {
          runOf(p, "run-R3").minutes = minutes;
        }),
      );
    expect(has(at(75), "time_budget_exceeded")).toBe(false);
    expect(has(at(76), "time_budget_exceeded")).toBe(true);
  });

  test("a beginner's sixth day after eight sessions and four weeks passes", () => {
    const c = base("B01");
    const six = change(c, (p) => {
      for (const d of [2, 4, 6] as IsoWeekday[]) addRun(p, d, "base", 30);
    });
    expect(has(run(c, six), "beginner_days_exceeded")).toBe(true);
    // Week five of the plan with eight finished sessions (F14-06).
    const state = {
      ...standardStateFor(c.scaffold.template, MON),
      plan_start_date: addDays(MON, -28),
      completed: { strength: 8, runs: 0, mobility: 0 },
    };
    expect(
      has(evaluate({ ...c, state }, six.plan), "beginner_days_exceeded"),
    ).toBe(false);
  });
});

/* ------------------------------------------------------------ overrides */

describe("override cross checks (E5 1.5 Nr. 1 to 7)", () => {
  const overridable = ROWS.filter(
    (r) => specOf(r.code).class === "overridable",
  );

  test("Nr. 1: a matching override lifts the block, the server writes the drawback, an active version says overridden", () => {
    for (const row of overridable) {
      const c = base(row.base);
      const e = row.trigger(c);
      const first = findingOf(run(c, e), row.code) as Finding;
      expect(first, row.code).toBeDefined();
      const o = overrideFor(first);
      expect(o.drawback_de, row.code).toBe(DRAWBACKS[row.code]);
      for (const [version_state, status] of [
        ["draft", "overridden_pending"],
        ["active", "overridden"],
      ] as const) {
        const result = evaluate(c, e.plan, {
          profile: e.profile ?? c.profile,
          overrides: [o],
          version_state,
        });
        const same = result.findings.find(
          (f) =>
            f.code === row.code &&
            JSON.stringify(f.scope) === JSON.stringify(first.scope),
        );
        expect(same?.status, `${row.code} ${version_state}`).toBe(status);
        expect(same?.drawback_de, row.code).toBe(o.drawback_de);
        expect(overrideCovers(o, same as Finding), row.code).toBe(true);
      }
    }
  });

  test("Nr. 2: a hard rule takes no override (OVERRIDE_NOT_ALLOWED) and the hint names an input", () => {
    for (const row of ROWS.filter((r) => specOf(r.code).class === "hard")) {
      const check = validateOverride(
        { code: row.code, scope: {}, user_wording: "Ich will es so haben." },
        [],
        "arnold_plan",
      );
      expect(check.ok, row.code).toBe(false);
      if (!check.ok) {
        expect(check.error).toBe("OVERRIDE_NOT_ALLOWED");
        expect(check.fix_hint_de.length).toBeGreaterThan(0);
      }
    }
  });

  test("Nr. 3: more than five overrides per version fail", () => {
    expect(OVERRIDES_MAX_PER_VERSION).toBe(5);
    const existing: Override[] = overridable.slice(0, 5).map((row) => {
      const c = base(row.base);
      return overrideFor(
        findingOf(run(c, row.trigger(c)), row.code) as Finding,
      );
    });
    const next = overridable[5]!;
    const c = base(next.base);
    const f = findingOf(run(c, next.trigger(c)), next.code) as Finding;
    const check = validateOverride(
      {
        code: next.code,
        scope: f.scope,
        user_wording: "Ich will es so haben.",
      },
      existing,
      "arnold_plan",
    );
    expect(check).toMatchObject({
      ok: false,
      error: "OVERRIDE_LIMIT_EXCEEDED",
    });
  });

  test("Nr. 4: an override that lifts nothing is reported as unused", () => {
    const row = overridable[0]!;
    const c = base(row.base);
    const f = findingOf(run(c, row.trigger(c)), row.code) as Finding;
    const result = evaluate(c, c.plan, { overrides: [overrideFor(f)] });
    expect(result.unused_overrides).toEqual([0]);
    expect(has(result, "override_unused")).toBe(true);
  });

  test("Nr. 5: every block has code, text, fix hint and its class (overridable or not)", () => {
    for (const row of ROWS) {
      const c = base(row.base);
      const f = findingOf(run(c, row.trigger(c)), row.code) as Finding;
      expect(f.code).toBe(row.code);
      expect(f.message_de.length, row.code).toBeGreaterThan(0);
      expect((f.fix_hint_de ?? "").length, row.code).toBeGreaterThan(0);
      expect(["hard", "overridable"]).toContain(f.class);
      expect(f.class === "overridable", row.code).toBe(
        specOf(row.code).class === "overridable",
      );
    }
  });

  test("Nr. 6: a hint appears at most once per version (twice checked, once reported)", () => {
    const c = base("B05");
    const e = change(c, (p) => void addRun(p, 1, "long", 89));
    const first = run(c, e);
    const hints = first.findings.filter((f) => f.class === "hint");
    expect(hints.length).toBeGreaterThan(0);
    const keys = first.findings.map(
      (f) => `${f.code}|${JSON.stringify(f.scope)}`,
    );
    expect(new Set(keys).size).toBe(keys.length);
    const again = evaluatePlanTwice(
      c,
      e,
      hints.map((h) => h.code),
    );
    for (const h of hints)
      expect(again.findings.map((f) => f.code)).not.toContain(h.code);
  });

  test("Nr. 7: an override lapses when the plan no longer has the finding", () => {
    const row = overridable.find(
      (r) => r.code === "hard_run_after_heavy_legs",
    )!;
    const c = base(row.base);
    const e = row.trigger(c);
    const f = findingOf(run(c, e), row.code) as Finding;
    // The user moves the run away again (an input it rested on changed).
    const moved = copy(e.plan);
    runOf(moved, "run-R1").weekday = 6;
    const result = evaluate(c, moved, { overrides: [overrideFor(f)] });
    expect(has(result, row.code)).toBe(false);
    expect(result.unused_overrides).toEqual([0]);
  });
});

function evaluatePlanTwice(c: PlanCase, e: Edit, reported: PlanRuleCode[]) {
  return evaluatePlan(
    e.plan,
    e.scaffold ?? c.scaffold,
    e.profile ?? c.profile,
    [],
    ctx(c.state, { hints_already_reported: reported }),
  );
}

/* ------------------------------------------------------------ scope, texts */

describe("scope fields and texts of every rule (OR-58 Nr. 2, Nr. 5)", () => {
  const FOUND = ROWS.map((row) => {
    const c = base(row.base);
    return {
      row,
      found: run(c, row.trigger(c)).findings.filter((f) => f.code === row.code),
    };
  });

  test("every overridable rule sets all scope fields of its code, no other", () => {
    for (const { row, found } of FOUND) {
      if (specOf(row.code).class !== "overridable") continue;
      expect(found.length, row.code).toBeGreaterThan(0);
      for (const f of found)
        expect(
          Object.entries(f.scope)
            .filter(([, v]) => v !== undefined)
            .map(([k]) => k)
            .sort(),
          row.code,
        ).toEqual(scopeFieldsOf(row.code).sort());
    }
  });

  test("hard rules are not overridable: no drawback text, scope only names the session", () => {
    for (const { row, found } of FOUND) {
      if (specOf(row.code).class !== "hard") continue;
      expect(scopeFieldsOf(row.code), row.code).toEqual([]);
      for (const f of found) {
        expect(f.drawback_de, row.code).toBeNull();
        expect(
          Object.entries(f.scope)
            .filter(([, v]) => v !== undefined)
            .map(([k]) => k)
            .filter((k) => k !== "session_id"),
          row.code,
        ).toEqual([]);
      }
    }
  });

  test("texts of every rule and of every finding: at most 140 characters, no digit (except age), no promise", () => {
    expectRuleTextsOk(PLAN_RULE_SET);
    expectFindingTextsOk(FOUND.flatMap(({ found }) => found));
  });
});
