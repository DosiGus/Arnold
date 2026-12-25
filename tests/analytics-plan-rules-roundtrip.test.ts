/**
 * Round trip and hard refusals (ARN-WP W3-05; E5 P5, W2-4, 2.4; OR-67).
 *
 * P5: the planner never builds a plan its own check blocks. 1,500 fixed-seed
 * profiles (1,000 of the free generator, 100 each of the streams a to d and f
 * of E5 2.1: fixed consecutive days, exactly one strength day, 90 to 120
 * minutes among them) are planned, filled the way `buildPlanFromPicks` fills
 * (first candidate per slot, supersets from the pairs) and checked with
 * `evaluatePlan` in the standard week and, second sweep, with a random
 * planner state (OR-62 F1). A block (hard, or overridable and open) is an
 * error. Errors of the planner are not repaired here (OR-67): they stand in
 * `RESIDUALS` with code, number of cases and cause; each is a `test.fails`
 * that goes red as soon as the planner fixes it, and the count may not grow.
 *
 * 2.4: five generators with 100 cases each (age, race beyond the half
 * marathon, missing required field, `extra` days over six, avoided
 * exercises covering a required slot): never a skeleton with a violation,
 * and a finding with `fix_hint_de` where the check judges it.
 */
import { describe, expect, test } from "vitest";
import { candidatesFor } from "../src/analytics/planner/candidates";
import type {
  PlannerProfile,
  PlanRuleCode,
} from "../src/analytics/planner/types";
import { mulberry32 } from "./analytics-running-week-helpers";
import {
  CATALOG,
  RUN,
  plan,
  type Stream,
} from "./analytics-week-planner-fixtures";
import {
  MUTATORS,
  blocking,
  evaluate,
  findingOf,
  has,
  itemsOf,
  trainingDaysOf,
  type PlanCase,
} from "./analytics-plan-rules-fixtures";
import {
  modeOf,
  randomProfileOf,
  randomStateOf,
  seedOf,
  tryCase,
} from "./fixtures/plan-rules-v2-profiles";

/* ------------------------------------------------------------ P5 sweep */

const STREAMS: ReadonlyArray<[Stream, number]> = [
  ["free", 1000],
  ["a", 100],
  ["b", 100],
  ["c", 100],
  ["d", 100],
  ["f", 100],
];

/** Hints a planner plan may carry: the planner names the cause itself or the hint is advice. */
const ALLOWED_HINTS_STANDARD: ReadonlySet<PlanRuleCode> = new Set([
  // 05.12.2026: a focus adds isolation work on purpose.
  "compound_lt_isolation",
  "volume_below_range",
  "week_pattern_soft",
  "runner_foot_missing",
  "feasibility",
  "beginner_days_exceeded",
  "beginner_strength_sessions_exceeded",
  // Stresstest r2: the planner names fewer runs or another day itself.
  "runs_below_wish",
  "run_off_wished_day",
  "cardio_gap",
  "pattern_uncovered",
  "weekly_sets_below_minimum",
  "split_missing_group",
  "split_low_frequency",
  "hard_share_high",
  "low_time_slow_progress",
  "easy_share_min",
  "max_days_in_row_exceeded",
  "session_group_overload",
  "protect_area_medium_intensity",
  "strength_priority_run_volume_high",
  "secondary_goal_dropped_time",
  "single_run_growth",
  "stretch_time_low",
  "stretch_before_training_long",
  "preferred_not_placed",
  "runner_no_leg_or_calf",
  "runner_slot_unfilled",
  "time_budget_long",
  // 25.12.2026: 90 minutes with three focus groups fill a day with 32 sets.
  "session_sets_max",
]);

/** State sweep: planWeek shortens easy runs after heavy legs, the stored plan keeps its length. */
const ALLOWED_HINTS_STATE: ReadonlySet<PlanRuleCode> = new Set([
  ...ALLOWED_HINTS_STANDARD,
  "easy_run_after_heavy_too_long",
]);

/** The property a special stream stands for (E5 2.1), judged on the evaluated case. */
const PROPERTY: Partial<Record<Stream, (c: PlanCase) => boolean>> = {
  // a: fixed consecutive days
  a: (c) => {
    const days = [...(c.profile.training_days ?? [])].sort((x, y) => x - y);
    return (
      days.length >= 3 &&
      days.every((d, k) => k === 0 || d === days[k - 1]! + 1)
    );
  },
  // b: exactly one strength day
  b: (c) => c.profile.days_per_week === 1 && c.plan.sessions.length === 1,
  // c: 90 to 120 minutes
  c: (c) => c.profile.session_minutes >= 90 && c.profile.session_minutes <= 120,
};

interface Sweep {
  evaluated: number;
  byStream: Record<string, number>;
  /** Evaluated plans with the property of their stream (a, b, c). */
  withProperty: Record<string, number>;
  blocks: Map<PlanRuleCode, string[]>;
  badHints: string[];
}

function sweep(withState: boolean): Sweep {
  const out: Sweep = {
    evaluated: 0,
    byStream: {},
    withProperty: {},
    blocks: new Map(),
    badHints: [],
  };
  for (const [stream, n] of STREAMS)
    for (let i = 0; i < n; i++) {
      const profile = randomProfileOf(stream, i);
      const base = tryCase(`${stream}-${i}`, profile, null, modeOf(i));
      if (base === null) continue;
      const c: PlanCase = withState
        ? { ...base, state: randomStateOf(base, i) }
        : base;
      const result = evaluate(c, c.plan);
      out.evaluated += 1;
      out.byStream[stream] = (out.byStream[stream] ?? 0) + 1;
      if (PROPERTY[stream]?.(c) === true)
        out.withProperty[stream] = (out.withProperty[stream] ?? 0) + 1;
      for (const code of new Set(blocking(result).map((f) => f.code)))
        out.blocks.set(code, [...(out.blocks.get(code) ?? []), c.id]);
      for (const f of result.findings)
        if (
          f.class === "hint" &&
          !(withState ? ALLOWED_HINTS_STATE : ALLOWED_HINTS_STANDARD).has(
            f.code,
          )
        )
          out.badHints.push(`${c.id}:${f.code}`);
    }
  return out;
}

const STANDARD = sweep(false);
const WITH_STATE = sweep(true);

/**
 * Errors of the planner the round trip finds (OR-67: reported, not repaired
 * here; they go to W2-09f). Number of cases per code and sweep.
 */
const RESIDUALS: Record<
  string,
  { standard: number; state: number; cause: string }
> = {};

/**
 * Codes W2-09f fixed (OR-67, OR-69, OR-72): no case in either sweep.
 * Before: focus_not_emphasised 119/119, time_budget_exceeded 6/7,
 * weekly_sets_out_of_tolerance 0/1. W3-09c/W3-09b (OR-73, OR-79):
 * beginner_group_frequency_low 38/38 (structural, R-F70-04) is named by the
 * planner with `group_frequency_unreachable` at its own frequency, and the
 * check takes that level: no case.
 */
const FIXED: readonly PlanRuleCode[] = [
  "focus_not_emphasised",
  "time_budget_exceeded",
  "weekly_sets_out_of_tolerance",
  "beginner_group_frequency_low",
];

describe("P5 round trip: the planner's own plans pass its own check", () => {
  test("at least 1000 cases are evaluated, the three special streams are in", () => {
    expect(STANDARD.evaluated).toBeGreaterThanOrEqual(1000);
    expect(WITH_STATE.evaluated).toBe(STANDARD.evaluated);
    for (const stream of ["free", "a", "b", "c", "d", "f"])
      expect(STANDARD.byStream[stream], stream).toBeGreaterThanOrEqual(60);
    // Of the evaluated plans (both sweeps): fixed consecutive days (a),
    // exactly one strength day (b), 90 to 120 minutes (c).
    for (const sweepOf of [STANDARD, WITH_STATE])
      for (const stream of ["a", "b", "c"])
        expect(
          sweepOf.withProperty[stream] ?? 0,
          stream,
        ).toBeGreaterThanOrEqual(50);
  });

  test("no block outside the documented residuals (standard week and random state)", () => {
    for (const [name, sweepOf] of [
      ["standard", STANDARD],
      ["state", WITH_STATE],
    ] as const)
      for (const [code, ids] of sweepOf.blocks)
        expect(
          RESIDUALS[code],
          `${name}: undocumented block ${code} in ${ids.slice(0, 5).join(", ")} (${ids.length} cases)`,
        ).toBeDefined();
  });

  test("the residuals are exactly the documented counts (W2-09f updates them)", () => {
    for (const [code, r] of Object.entries(RESIDUALS)) {
      expect(
        (STANDARD.blocks.get(code as PlanRuleCode) ?? []).length,
        `${code} standard`,
      ).toBe(r.standard);
      expect(
        (WITH_STATE.blocks.get(code as PlanRuleCode) ?? []).length,
        `${code} state`,
      ).toBe(r.state);
    }
  });

  test("hints on the planner's plans come from the allowed list", () => {
    expect(STANDARD.badHints.slice(0, 10)).toEqual([]);
    expect(WITH_STATE.badHints.slice(0, 10)).toEqual([]);
  });

  for (const code of FIXED)
    test(`W2-09f/W3-09c: no block ${code} on the planner's own plans (standard week and random state)`, () => {
      expect(STANDARD.blocks.get(code) ?? []).toEqual([]);
      expect(WITH_STATE.blocks.get(code) ?? []).toEqual([]);
    });

  for (const [code, r] of Object.entries(RESIDUALS))
    test.fails(
      `planner error: ${code} (${r.standard} cases standard week, ${r.state} with state; ${r.cause})`,
      () => {
        expect(STANDARD.blocks.get(code as PlanRuleCode) ?? []).toEqual([]);
        expect(WITH_STATE.blocks.get(code as PlanRuleCode) ?? []).toEqual([]);
      },
    );
});

/* ------------------------------------------------------------ 2.4 refusals */

const CASES_PER_KIND = 100;

/** A valid plan case to judge a changed input against (free profile `i`, else the first that plans). */
function siblingOf(i: number): PlanCase {
  for (let k = 0; k < 40; k++) {
    const c = tryCase(`sibling-${i}`, randomProfileOf("free", i + k * 101));
    if (c !== null && c.plan.sessions.length > 0) return c;
  }
  throw new Error("no sibling plan");
}

/** The check's finding for a changed input, with a fix hint. */
function expectFinding(
  c: PlanCase,
  profile: PlannerProfile,
  code: PlanRuleCode,
  where: string,
  plan_ = c.plan,
): void {
  const found = findingOf(evaluate(c, plan_, { profile }), code);
  expect(found, where).toBeDefined();
  expect(found?.class, where).toBe("hard");
  expect((found?.fix_hint_de ?? "").length, where).toBeGreaterThan(0);
}

describe("2.4 hard refusals (100 cases each)", () => {
  test("age under 18: no skeleton, finding with fix hint; no adult confirmation: no skeleton, and the check names it", () => {
    for (let i = 0; i < CASES_PER_KIND; i++) {
      const rng = mulberry32(seedOf("free", i) + 101);
      const base = randomProfileOf("free", i);
      const where = `age case ${i}`;
      if (i % 2 === 0) {
        const profile: PlannerProfile = {
          ...base,
          age_years: Math.floor(rng() * 18),
        };
        const t = plan(profile, modeOf(i));
        expect(t.status, where).not.toBe("ok");
        expect(t.days, where).toEqual([]);
        expect(t.sessions, where).toEqual([]);
        expectFinding(siblingOf(i), profile, "age_below_minimum", where);
      } else {
        // The confirmation is missing: the planner asks for it (no skeleton).
        // `adult_confirmed: false` cannot reach the planner (its type says
        // `true`); the check still blocks it with the age code.
        const profile: PlannerProfile = { ...base, health_notice: null };
        const t = plan(profile, modeOf(i));
        expect(t.status, where).not.toBe("ok");
        expect(t.days, where).toEqual([]);
        expectFinding(siblingOf(i), profile, "missing_required_input", where);
        const refused = {
          ...base,
          health_notice: {
            text_version: "v1",
            adult_confirmed: false,
          } as unknown as PlannerProfile["health_notice"],
        };
        expectFinding(siblingOf(i), refused, "age_below_minimum", where);
      }
    }
  });

  test("race beyond the half marathon: conflict, no skeleton, finding with fix hint", () => {
    for (let i = 0; i < CASES_PER_KIND; i++) {
      const rng = mulberry32(seedOf("free", i) + 202);
      const base = randomProfileOf("free", i);
      const km = i % 2 === 0 ? 42.195 : 21.2 + rng() * 40;
      const profile: PlannerProfile = {
        ...base,
        age_years: null,
        modules: { ...base.modules, running: true },
        run_placement: base.modules.strength ? "split" : null,
        run: { ...(base.run ?? RUN), race_distance_km: km },
      };
      const t = plan(profile, modeOf(i));
      const where = `race case ${i} (${km.toFixed(1)} km)`;
      expect(t.status, where).toBe("conflict");
      expect(
        t.conflicts.map((x) => x.code),
        where,
      ).toContain("race_beyond_half_marathon");
      expect(t.days, where).toEqual([]);
      expectFinding(siblingOf(i), profile, "race_beyond_half_marathon", where);
    }
  });

  test("a required field missing: needs_input, no skeleton, finding with fix hint", () => {
    for (let i = 0; i < CASES_PER_KIND; i++) {
      const base = randomProfileOf("free", i);
      const kinds: Array<Partial<PlannerProfile>> = [
        { days_per_week: 0 },
        { session_minutes: 0 },
        { health_notice: null },
        { modules: { ...base.modules, strength: false, running: false } },
      ];
      const profile: PlannerProfile = { ...base, ...kinds[i % kinds.length]! };
      const t = plan(profile, modeOf(i));
      const where = `missing case ${i} ${JSON.stringify(kinds[i % kinds.length])}`;
      expect(t.status, where).not.toBe("ok");
      expect(t.days, where).toEqual([]);
      expectFinding(siblingOf(i), profile, "missing_required_input", where);
    }
  });

  test("extra with seven or more days: conflict or at most six days, never a seven-day skeleton; a seven-day plan is blocked", () => {
    let conflicts = 0;
    for (let i = 0; i < CASES_PER_KIND; i++) {
      const rng = mulberry32(seedOf("free", i) + 303);
      const base = randomProfileOf("free", i);
      const dpw = 4 + Math.floor(rng() * 3);
      const runs = 7 - dpw + Math.floor(rng() * 2);
      const profile: PlannerProfile = {
        ...base,
        age_years: null,
        modules: { ...base.modules, strength: true, running: true },
        strength_level: base.strength_level ?? "intermediate",
        days_per_week: dpw,
        run_placement: "extra",
        run: { ...(base.run ?? RUN), runs_per_week: runs },
      };
      const t = plan(profile, modeOf(i));
      const where = `extra case ${i} (${dpw} + ${runs})`;
      if (t.status === "conflict") {
        conflicts += 1;
        expect(t.days, where).toEqual([]);
        expect(
          t.conflicts.map((x) => x.code),
          where,
        ).toContain("no_rest_day");
        for (const x of t.conflicts) {
          expect(x.detail_de.length, where).toBeGreaterThan(0);
          expect(x.options_de.length, where).toBe(x.options.length);
        }
      } else if (t.status === "ok") {
        // The planner cut the days itself: at most six, and the check agrees.
        const c = tryCase(`extra-${i}`, profile, null, modeOf(i)) as PlanCase;
        expect(trainingDaysOf(c.plan).size, where).toBeLessThanOrEqual(6);
        expect(has(evaluate(c, c.plan), "no_rest_day"), where).toBe(false);
        expect(has(evaluate(c, c.plan), "days_total_exceeded"), where).toBe(
          false,
        );
      }
      // The check blocks the seven training days of such a request.
      const sibling = siblingOf(i);
      const seven = MUTATORS.no_rest_day(sibling);
      expect(seven, where).not.toBeNull();
      const result = evaluate(sibling, seven!.plan, { profile });
      expect(has(result, "days_total_exceeded"), where).toBe(true);
      expect(has(result, "no_rest_day"), where).toBe(true);
      expect(
        (findingOf(result, "days_total_exceeded")?.fix_hint_de ?? "").length,
        where,
      ).toBeGreaterThan(0);
    }
    expect(conflicts).toBeGreaterThan(0);
  });

  test("avoided exercises cover every candidate of a required slot: never an avoided exercise in the plan", () => {
    let slotsCovered = 0;
    for (let i = 0; i < CASES_PER_KIND; i++) {
      const base = randomProfileOf("free", i);
      const first = tryCase(`avoid-base-${i}`, base);
      const slot = first?.scaffold.template.sessions[0]?.slots.find(
        (s) => s.required && s.role === "main",
      );
      if (first === null || slot === undefined) continue;
      const ids = candidatesFor(slot, first.profile, CATALOG, []).map(
        (c) => c.exercise_id,
      );
      expect(ids.length, `avoid case ${i}`).toBeGreaterThan(0);
      slotsCovered += 1;
      const profile: PlannerProfile = {
        ...first.profile,
        avoided_exercise_ids: ids,
      };
      const c = tryCase(`avoid-${i}`, profile);
      const where = `avoid case ${i}`;
      if (c === null) continue; // a refusal is allowed; a skeleton must be clean
      for (const item of itemsOf(c.plan))
        expect(ids, where).not.toContain(item.exercise_id);
      const result = evaluate(c, c.plan);
      expect(has(result, "avoided_exercise"), where).toBe(false);
      expect(
        blocking(result).filter(
          (f) => !Object.keys(RESIDUALS).includes(f.code),
        ),
        where,
      ).toEqual([]);
    }
    expect(slotsCovered).toBeGreaterThanOrEqual(60);
  });
});
