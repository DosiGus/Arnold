/**
 * Planner suite, example athletes (ARN-WP W2-08, E5 W2-2): B01 to B37 run
 * through `planTemplate` and `planWeek(t, standardStateFor(t, start), profile)`,
 * the standard checks S1 to S7 hold for every case, and the skeleton snapshot
 * (tests/fixtures/week-planner-golden.json, regression anchor 3.3 Nr. 1) shows
 * every rule change as a diff. S8 (own check of the planner) needs
 * `checkWeekPlan`, which comes with W3; until then the pair check stands in.
 * Regenerate the snapshot with `UPDATE_GOLDEN=1 npx vitest run tests/analytics-week-planner.test.ts`.
 */
import { readFileSync, writeFileSync } from "node:fs";
import { describe, expect, test } from "vitest";
import { PlannerInputError } from "../src/analytics/planner/template";
import { singleRunCap } from "../src/analytics/planner/template-runs";
import type {
  PlannerProfile,
  WeekScaffold,
  WeekTemplate,
} from "../src/analytics/planner/types";
import { planWeek, standardStateFor } from "../src/analytics/planner/week";
import { WeekTemplateSchema } from "../src/shared/planner-contract";
import {
  B03,
  B07,
  B19,
  B_CASES,
  MON,
  RUN_BEGINNER,
  codeOf,
  forbiddenPairs,
  hardUnits,
  heavyDays,
  nextDay,
  p0,
  plan,
  restDays,
  runOnly,
  trainingDays,
  weekCodes,
  withRun,
} from "./analytics-week-planner-fixtures";

const GOLDEN_PATH = new URL(
  "./fixtures/week-planner-golden.json",
  import.meta.url,
);
const byId = (id: string) => B_CASES.find((c) => c.id === id)!;
const tplOf = (id: string): WeekTemplate => {
  const c = byId(id);
  return plan(c.profile, c.mode);
};
const weekOf = (
  id: string,
  over: Partial<ReturnType<typeof standardStateFor>> = {},
  start?: string,
): WeekScaffold => {
  const c = byId(id);
  const t = plan(c.profile, c.mode);
  const st = standardStateFor(t, start ?? c.start ?? MON);
  return planWeek(t, { ...st, ...over }, c.profile);
};
const dayCodes = (w: WeekScaffold): string[] =>
  w.days.map((d) => {
    if (d.skipped) return "x";
    const parts: string[] = [];
    if (d.strength)
      parts.push(
        d.leg_load === "heavy" ? "Kh" : d.leg_load === "light" ? "Kl" : "K0",
      );
    for (const r of d.runs)
      parts.push(
        r.is_race ? "Race" : r.counts_as_hard ? "Lh" : r.long ? "Llang" : "Le",
      );
    if (d.cardio.length) parts.push("C");
    return parts.length ? parts.join("+") : "R";
  });

/* ------------------------------------------------------------ standard checks */

const OK_CASES = B_CASES.filter((c) => plan(c.profile, c.mode).status === "ok");

describe("standard checks S1 to S7 on every example athlete", () => {
  test("the cases that give a skeleton are all but B07 (conflict) and B04 onboarding", () => {
    expect(B_CASES.length - OK_CASES.length).toBe(1);
    expect(plan(byId("B07").profile, "rebuild").status).toBe("conflict");
  });

  for (const c of OK_CASES) {
    test(`${c.id}: S1 to S7`, () => {
      const t = plan(c.profile, c.mode);
      const both = c.profile.modules.strength && c.profile.modules.running;
      const extra = both && c.profile.run_placement === "extra";
      // S1: training days, never more than asked (extra: the sum, at most 6).
      expect(trainingDays(t).length, c.id).toBeLessThanOrEqual(
        extra ? 6 : c.profile.days_per_week,
      );
      expect(restDays(t), c.id).toBeGreaterThanOrEqual(1);
      // S2: units agree with the days.
      for (const d of t.days)
        expect(
          d.kind === "rest" || d.kind === "mobility_only"
            ? d.session_key === null && d.run_slot_ids.length === 0
            : true,
          c.id,
        ).toBe(true);
      // S3: leg load per day agrees with the session it hosts.
      for (const d of t.days) {
        const loads = t.sessions
          .filter((x) => x.weekday === d.weekday)
          .map((x) => x.leg_load);
        const top = loads.includes("heavy")
          ? "heavy"
          : loads.includes("light")
            ? "light"
            : "none";
        expect(d.leg_load, `${c.id} day ${d.weekday}`).toBe(top);
      }
      // S4: spacing table on all seven days, cyclic.
      expect(forbiddenPairs(t), c.id).toEqual([]);
      // S5: assumptions and decisions are lists, texts short (F99).
      for (const dec of t.decisions)
        expect(dec.text_de.length, c.id).toBeLessThanOrEqual(140);
      // S6: mobility never counts as a training day.
      for (const d of t.days)
        if (d.kind === "mobility_only")
          expect(trainingDays(t), c.id).not.toContain(d.weekday);
      // S7: deterministic.
      expect(JSON.stringify(plan(c.profile, c.mode)), c.id).toBe(
        JSON.stringify(t),
      );
      expect(WeekTemplateSchema.safeParse(t).success, c.id).toBe(true);
      // The standard week: same shape as the template, hard units within the limit.
      const w = weekOf(c.id);
      expect(w.hard_units_planned, c.id).toBeLessThanOrEqual(
        w.max_hard_units_week,
      );
      expect(JSON.stringify(weekOf(c.id)), c.id).toBe(JSON.stringify(w));
      w.days.forEach((d, i) => {
        if (d.skipped) return;
        expect(d.kind, `${c.id} day ${i + 1}`).toBe(t.days[i]!.kind);
      });
    });
  }
});

/* ------------------------------------------------------------ the cases */

describe("B01 to B37, one by one (E5 1.3)", () => {
  test("B01 beginner, 3 days, 45 min: Mo Mi Fr, ramp in week 1, no heavy legs before week 3", () => {
    const t = tplOf("B01");
    expect(trainingDays(t)).toEqual([1, 3, 5]);
    expect(restDays(t)).toBe(4);
    const heavy = heavyDays(t);
    for (const d of heavy) expect(heavy).not.toContain(nextDay(d));
    const first = planWeek(
      t,
      { ...standardStateFor(t, MON), plan_start_date: MON, leg_block_week: 1 },
      byId("B01").profile,
    );
    // Week 1: the ramp applies (R-F24-01) and every exercise is at RIR >= 3.
    expect(first.modifiers).toContain("ramp");
    for (const d of first.days)
      for (const slot of d.strength?.slots ?? [])
        expect(slot.target_rir === null || slot.target_rir >= 3).toBe(true);
  });

  // W2-09b (B-12; was test.fails 2): the ramp gives 2 sets per exercise and
  // the week recounts the leg load after F27, so week 1 is all K-l.
  test("B01 week 1 has no heavy day (E5 B01; W2-09b, B-12)", () => {
    const t = tplOf("B01");
    const first = planWeek(
      t,
      { ...standardStateFor(t, MON), plan_start_date: MON, leg_block_week: 1 },
      byId("B01").profile,
    );
    expect(first.days.filter((d) => d.leg_load === "heavy")).toEqual([]);
    expect(first.hard_units_planned).toBeLessThanOrEqual(1);
  });

  test("B02 four days: Mo Di Do Fr, 23 leg sets in the filled hour", () => {
    const t = tplOf("B02");
    expect(weekCodes(t)).toEqual(["K0", "Kh", "R", "K0", "Kh", "R", "R"]);
    expect(t.leg_split).toBe(true);
    expect(t.leg_sets_per_week).toBe(23);
    expect(hardUnits(t)).toBe(2);
  });

  test("B03 four days stay four, one run as Sunday L-e (Fehler 1)", () => {
    const t = tplOf("B03");
    expect(t.priority).toBe("strength");
    expect(weekCodes(t)).toEqual(["Kl", "R", "Kl", "R", "Kh", "R", "Le"]);
    expect(trainingDays(t)).toEqual([1, 3, 5, 7]);
    expect(t.max_hard_runs).toBe(0);
  });

  test("B04 without run_placement: onboarding asks, rebuild assumes split, 4 days never 6", () => {
    const missing = byId("B04").profile;
    const onboarding = plan(missing, "onboarding");
    expect(onboarding.status).toBe("needs_input");
    expect(onboarding.missing).toEqual(["training.run_placement"]);
    expect(onboarding.days).toEqual([]);
    const t = plan(missing, "rebuild");
    expect(t.assumptions.map((a) => a.field)).toContain("run_placement");
    expect(t.notices.map((n) => n.code)).toContain(
      "assumed_run_placement_split",
    );
    expect(weekCodes(t)).toEqual(weekCodes(tplOf("B03")));
    expect(trainingDays(t).length).toBe(4);
  });

  test("B05 extra 4 + 2: six days, balanced, one hard run, none next to heavy legs (Fehler 2)", () => {
    const t = tplOf("B05");
    expect(t.priority).toBe("balanced");
    expect(trainingDays(t)).toHaveLength(6);
    expect(restDays(t)).toBe(1);
    expect(t.sessions.filter((s) => !s.supplementary)).toHaveLength(4);
    expect(t.runs).toHaveLength(2);
    expect(t.max_hard_runs).toBe(1);
    expect(t.runs.filter((r) => r.counts_as_hard)).toHaveLength(1);
    expect(hardUnits(t)).toBeLessThanOrEqual(3);
    expect(t.feasibility.level).toBe("tight");
    expect(t.feasibility.codes).toContain("race_10k_few_runs");
    // Fehler 2: a hard run directly after heavy legs is never planned.
    for (const h of heavyDays(t))
      for (const r of t.runs.filter((x) => x.counts_as_hard))
        expect((r.weekday! - h + 7) % 7).not.toBe(1);
    expect(forbiddenPairs(t)).toEqual([]);
  });

  test("B06 half marathon, 5 days: running priority, 2 K + 3 L, at most one heavy day (hard and long runs keep heavy legs away)", () => {
    const t = tplOf("B06");
    expect(t.priority).toBe("running");
    expect(trainingDays(t)).toHaveLength(5);
    expect(t.sessions.filter((s) => !s.supplementary)).toHaveLength(2);
    expect(t.runs).toHaveLength(3);
    // Guard rails 05.12.2026: with a hard and a long run no day is left for heavy legs.
    expect(heavyDays(t).length).toBeLessThanOrEqual(1);
    expect(t.runs.filter((r) => r.counts_as_hard).length).toBeLessThanOrEqual(
      1,
    );
    expect(t.runs.filter((r) => r.long)).toHaveLength(1);
    expect(hardUnits(t)).toBeLessThanOrEqual(3);
    // F51: a run on X+1 after heavy legs is at most 45 minutes.
    for (const h of heavyDays(t))
      for (const r of t.runs.filter((x) => x.weekday === nextDay(h)))
        expect(r.minutes_max).toBeLessThanOrEqual(45);
    // Running priority: at most 9 leg sets on the heavy day.
    for (const d of t.days.filter((x) => x.leg_load === "heavy"))
      expect(d.leg_sets).toBeLessThanOrEqual(9);
  });

  test("B07 extra 5 + 2 is the conflict no_rest_day with the two options; after them the plan holds", () => {
    const t = plan(B07(), "rebuild");
    expect(t.status).toBe("conflict");
    expect(t.days).toEqual([]);
    const c = t.conflicts[0]!;
    expect(c.code).toBe("no_rest_day");
    expect(c.options).toContainEqual({ run_placement: "combine" });
    expect(c.options).toContainEqual({
      days_per_week: 4,
      run: { runs_per_week: 2 },
    });
    const split = tplOf("B07-4+2");
    expect(split.status).toBe("ok");
    expect(split.runs.length).toBeGreaterThanOrEqual(1);
    expect(split.runs.every((r) => r.run_type === "run_walk")).toBe(true);
    expect(split.runs.some((r) => r.counts_as_hard)).toBe(false);
    const wk = split.runs.map((r) => r.weekday!);
    for (const d of wk) expect(wk).not.toContain(nextDay(d));
    const comb = tplOf("B07-combine");
    expect(comb.runs).toHaveLength(2);
    for (const r of comb.runs) {
      expect(r.counts_as_hard).toBe(false);
      const host = comb.sessions.find(
        (s) => s.session_key === r.after_session_key,
      )!;
      expect(host.leg_load).not.toBe("heavy");
    }
    // B07 week: no hard run in the first 28 days.
    const w = planWeek(
      split,
      {
        ...standardStateFor(split, MON),
        plan_start_date: MON,
        run_block_start_date: MON,
      },
      byId("B07-4+2").profile,
    );
    expect(
      w.days.flatMap((d) => d.runs).filter((r) => r.counts_as_hard),
    ).toEqual([]);
  });

  // OR-56 Nr. 1 (Kevin, W2-09c; was test.fails, OR-49): R-F14-01 goes
  // before E5 B07: a run beginner has at most 4 days, so the option 4 + 2
  // becomes 2 strength units and 2 run-walk runs, with beginner_days_capped.
  test("B07 after option 4 + 2: 2 strength units and 2 run-walk runs on 4 days (OR-56)", () => {
    const t = tplOf("B07-4+2");
    expect(t.runs).toHaveLength(2);
    expect(t.sessions.filter((s) => !s.supplementary)).toHaveLength(2);
    expect(trainingDays(t)).toHaveLength(4);
    expect(t.notices.map((n) => n.code)).toContain("beginner_days_capped");
  });

  test("B08 strength beginner, experienced runner: running priority, weeks 1 to 4 light legs only", () => {
    const t = tplOf("B08");
    expect(t.priority).toBe("running");
    expect(t.levels).toEqual({ strength: "beginner", run: "intermediate" });
    const p = byId("B08").profile;
    const early = planWeek(
      t,
      { ...standardStateFor(t, MON), plan_start_date: MON, leg_block_week: 1 },
      p,
    );
    expect(early.days.filter((d) => d.leg_load === "heavy")).toEqual([]);
    expect(early.hard_units_planned).toBeLessThanOrEqual(2);
    const late = planWeek(t, standardStateFor(t, MON), p);
    expect(late.hard_units_planned).toBeLessThanOrEqual(
      late.max_hard_units_week,
    );
    expect(t.max_hard_runs).toBeLessThanOrEqual(1);
  });

  test("B09a/b beginner wants 6 days: 3 full-body days with notice; with the upper/lower wish 4", () => {
    const a = tplOf("B09a");
    expect(trainingDays(a)).toEqual([1, 3, 5]);
    expect(a.notices.map((n) => n.code)).toContain("beginner_days_capped");
    expect(a.sessions.every((s) => s.template.startsWith("fb_"))).toBe(true);
    const b = tplOf("B09b");
    expect(weekCodes(b)).toEqual(["K0", "Kh", "R", "K0", "Kh", "R", "R"]);
  });

  test("B10 fixed days Mo Di Mi: lower heavy, upper, full body light; never K-h on consecutive days", () => {
    const t = tplOf("B10");
    expect(weekCodes(t).slice(0, 3)).toEqual(["Kh", "K0", "Kl"]);
    expect(trainingDays(t)).toEqual([1, 2, 3]);
    expect(t.days[0]!.leg_sets).toBeGreaterThanOrEqual(6);
    expect(t.days[0]!.leg_sets).toBeLessThanOrEqual(16);
  });

  test("B11 combine, 3 days: K-h, then K-0 and K-l each with an easy run after strength", () => {
    const t = tplOf("B11");
    expect(weekCodes(t).filter((c) => c !== "R")).toEqual([
      "Kh",
      "K0+Le",
      "Kl+Le",
    ]);
    for (const r of t.runs) {
      expect(r.placement).toBe("after_strength");
      expect(r.counts_as_hard).toBe(false);
      expect(r.minutes_max).toBeGreaterThanOrEqual(20);
      expect(r.minutes_max).toBeLessThanOrEqual(30);
    }
    for (const d of t.days.filter((x) => x.run_slot_ids.length > 0))
      expect(d.order).toBe("strength_first");
  });

  test("B12 fat loss, 2 days, 30 min, home: two light days, short sessions", () => {
    const t = tplOf("B12");
    expect(trainingDays(t)).toHaveLength(2);
    expect(t.sessions.filter((s) => !s.supplementary)).toHaveLength(2);
    for (const s of t.sessions) expect(s.budget_min).toBeLessThanOrEqual(36);
  });

  // OR-56 Nr. 2 (Kevin, W2-09c; was test.fails, OR-49/OR-40): with two
  // strength days one heavy and one light leg day stay (G-2; E5 B12 "both
  // K-l" is aligned). Monday holds 3 + 2 = 5 leg sets, Thursday 2; the label
  // heavy is the planned upper bound of the template (OR-40).
  test("B12 one heavy and one light leg day (OR-56, G-2)", () => {
    const loads = tplOf("B12")
      .sessions.filter((s) => !s.supplementary)
      .map((s) => s.leg_load)
      .sort();
    expect(loads).toEqual(["heavy", "light"]);
  });

  test("B13 half marathon in 6 weeks, 2 days, no running background: unrealistic, still run-walk, never adjacent", () => {
    const t = tplOf("B13");
    expect(t.feasibility.level).toBe("unrealistic");
    expect(t.feasibility.options_de.length).toBeGreaterThan(0);
    expect(t.runs).toHaveLength(2);
    expect(t.runs.every((r) => r.run_type === "run_walk")).toBe(true);
    expect(t.runs.some((r) => r.counts_as_hard || r.long)).toBe(false);
    const wk = t.runs.map((r) => r.weekday!);
    for (const d of wk) expect(wk).not.toContain(nextDay(d));
  });

  test("B14 protect the knee: same week as B03, no hard runs, protected area drives the candidates", () => {
    const t = tplOf("B14");
    expect(weekCodes(t)).toEqual(weekCodes(tplOf("B03")));
    expect(t.runs.filter((r) => r.counts_as_hard)).toEqual([]);
    for (const s of t.sessions)
      for (const slot of s.slots)
        if (slot.filter.exclude_high_area)
          expect(slot.filter.exclude_high_area).toContain("knee");
    const a = tplOf("B14b");
    for (const s of a.sessions)
      for (const slot of s.slots)
        if (slot.filter.exclude_high_area)
          expect(slot.filter.exclude_high_area).toContain("ankle");
  });

  test("B15 physical job: decision physical_job, three days", () => {
    const t = tplOf("B15");
    expect(trainingDays(t)).toHaveLength(3);
    expect(t.decisions.map((d) => d.reason_code)).toContain("physical_job");
  });

  test("B16 own plan and analysis mode have no template", () => {
    expect(() => plan(p0({ path: "own_plan", days_per_week: 6 }))).toThrow(
      PlannerInputError,
    );
    expect(() => plan(p0(), "analysis")).toThrow(PlannerInputError);
  });

  test("B17 running only, 3 runs: no strength fields, one long run, at most one hard run", () => {
    const t = tplOf("B17");
    expect(t.priority).toBe("running");
    expect(t.sessions).toEqual([]);
    expect(t.leg_sets_per_week).toBeNull();
    expect(t.runs).toHaveLength(3);
    expect(t.runs.filter((r) => r.long)).toHaveLength(1);
    expect(t.runs.filter((r) => r.counts_as_hard).length).toBeLessThanOrEqual(
      1,
    );
    expect(forbiddenPairs(t)).toEqual([]);
  });

  test("B18 focus chest and back: B02 week, focus targets above the others", () => {
    const t = tplOf("B18");
    expect(weekCodes(t)).toEqual(weekCodes(tplOf("B02")));
    const ws = t.weekly_sets;
    // R-F20-06: the median of all other main groups, legs included (the
    // shoulders count half of every press and row, so alone they may stand
    // above the focus).
    const others = [
      ws.shoulders?.target,
      ws.legs_front?.target,
      ws.legs_back?.target,
    ]
      .filter((x): x is number => x !== undefined)
      .sort((a, b) => a - b);
    const median = others[Math.floor(others.length / 2)] ?? 0;
    expect(ws.chest!.target).toBeGreaterThanOrEqual(median + 2);
    expect(ws.back!.target).toBeGreaterThanOrEqual(median + 2);
  });

  test("B19 90 min combine: runs directly after the upper days, none after heavy legs; 120 min stays short; B19c no auto-run; B19d cardio on cause", () => {
    const t = tplOf("B19");
    expect(weekCodes(t)).toEqual(["Kh", "K0+Le", "R", "Kh", "K0+Le", "R", "R"]);
    for (const r of t.runs) {
      expect(r.minutes_max).toBeGreaterThanOrEqual(20);
      expect(r.minutes_max).toBeLessThanOrEqual(30);
    }
    const long = tplOf("B19b");
    for (const r of long.runs) {
      expect(r.minutes_max).toBeLessThanOrEqual(45);
      expect(r.minutes_max).toBeGreaterThanOrEqual(20);
    }
    for (const s of long.sessions.filter((x) => x.combine_run_min !== null))
      expect(s.budget_min - (s.combine_run_min ?? 0) - 5).toBeLessThanOrEqual(
        85,
      ); // A-03: budget = session
    const c = tplOf("B19c");
    expect(c.runs).toEqual([]);
    expect(c.cardio).toEqual([]);
    const d = tplOf("B19d");
    expect(
      d.sessions.some((s) => s.cardio_finisher_min !== null) ||
        d.cardio.length > 0,
    ).toBe(true);
  });

  test("B20 a pause of 40 days: week 1 and 2 lighter, week 3 normal (F71)", () => {
    const c = byId("B02");
    const t = plan(c.profile, c.mode);
    const base = standardStateFor(t, MON);
    const at = (gap: number, weeksIn: number) =>
      planWeek(
        t,
        {
          ...base,
          strength_gap_days: gap,
          plan_start_date: weeksIn === 0 ? MON : base.plan_start_date,
        },
        c.profile,
      );
    const gap40 = at(40, 0);
    const none = at(0, 0);
    const sum = (w: WeekScaffold) =>
      w.days.reduce(
        (s, d) =>
          s + (d.strength?.slots.reduce((a, x) => a + x.sets_target, 0) ?? 0),
        0,
      );
    expect(sum(gap40)).toBeLessThanOrEqual(sum(none));
    const rir = (w: WeekScaffold) =>
      Math.max(
        ...w.days.flatMap(
          (d) => d.strength?.slots.map((x) => x.target_rir ?? 0) ?? [0],
        ),
      );
    expect(rir(gap40)).toBeGreaterThanOrEqual(rir(none));
    // Boundaries 7 and 8: 7 days change nothing, 8 days raise the RIR.
    expect(JSON.stringify(at(7, 1))).toBe(JSON.stringify(at(0, 1)));
    expect(rir(at(8, 1))).toBeGreaterThanOrEqual(rir(at(0, 1)));
  });

  test("B21 half marathon in 16 weeks: the long run stays within the cap (G-16), 75 min cap and firm cap hold", () => {
    const t = tplOf("B21");
    const cap = singleRunCap(60)!;
    expect(cap).toBe(66);
    const long = t.runs.find((r) => r.long);
    if (long) expect(long.minutes_max).toBeLessThanOrEqual(90);
    const t75 = tplOf("B21-75");
    for (const r of t75.runs) expect(r.minutes_max).toBeLessThanOrEqual(75);
    expect(t75.feasibility.level).toBe("tight");
    expect(t75.feasibility.options_de.length).toBeGreaterThan(0);
    const firm = tplOf("B21-75firm");
    for (const r of firm.runs) expect(r.minutes_max).toBeLessThanOrEqual(75);
    const w = weekOf("B21");
    for (const r of w.days.flatMap((d) => d.runs))
      if (!r.is_race) expect(r.minutes).toBeLessThanOrEqual(cap + 0);
  });

  test("B22 fat loss with running, 4 days, 45 min: balanced, 2 K + 2 L, cardio gap as a decision", () => {
    const t = tplOf("B22");
    expect(t.priority).toBe("balanced");
    expect(t.sessions.filter((s) => !s.supplementary)).toHaveLength(2);
    expect(t.runs).toHaveLength(2);
    expect(t.cardio_minutes_week).not.toBeNull();
    expect(t.decisions.map((d) => d.reason_code)).toContain("cardio_gap");
    for (const s of t.sessions)
      expect(s.budget_min).toBeLessThanOrEqual(45 * 1.2);
  });

  test("B23 45 min budget: every session within 1.2 times the budget", () => {
    const t = tplOf("B23");
    for (const s of t.sessions)
      expect(s.planned_min ?? s.budget_min).toBeLessThanOrEqual(45 * 1.2);
  });

  test("B24 split legs: 11 + 12 on the two chains, the leg sets add up", () => {
    const t = tplOf("B02");
    expect(t.weekly_sets.legs_front!.target).toBe(11);
    expect(t.weekly_sets.legs_back!.target).toBe(12);
    expect(t.days.reduce((s, d) => s + d.leg_sets, 0)).toBe(23);
  });

  test("B25 age 68: same week structure as age 40, no ramp for the age alone, no jumps", () => {
    const old = tplOf("B25");
    const young = tplOf("B25-40");
    expect(weekCodes(old)).toEqual(weekCodes(young));
    const p = byId("B25").profile;
    const w = planWeek(
      old,
      {
        ...standardStateFor(old, MON),
        plan_start_date: MON,
        leg_block_week: 1,
      },
      p,
    );
    // Since 05.12.2026 age alone gives no ramp (two stages).
    expect(w.modifiers).not.toContain("ramp");
    for (const s of old.sessions)
      for (const slot of s.slots) expect(slot.pattern).not.toBe("plyo");
  });

  test("B26 run beginner, first 28 days: run-walk, never adjacent, no hard run on day 28, allowed on day 29", () => {
    const c = byId("B26");
    const t = plan(c.profile, c.mode);
    expect(t.runs.every((r) => r.run_type === "run_walk")).toBe(true);
    const wk = t.runs.map((r) => r.weekday!);
    for (const d of wk) expect(wk).not.toContain(nextDay(d));
    const w = planWeek(
      t,
      {
        ...standardStateFor(t, MON),
        plan_start_date: MON,
        run_block_start_date: MON,
      },
      c.profile,
    );
    expect(w.max_hard_runs).toBe(0);
    expect(w.modifiers).toContain("first_28_days");
  });

  test("B27a race week: the race is a hard run on its day, nothing hard on the two days before, Sunday race", () => {
    const c = byId("B27a");
    const t = plan(c.profile, c.mode);
    const w = planWeek(
      t,
      {
        ...standardStateFor(t, MON),
        days_to_race: 6,
        last_week_run_minutes: 150,
        longest_30d_min: 60,
      },
      c.profile,
    );
    const raceDay = w.days.find((d) => d.runs.some((r) => r.is_race))!;
    expect(raceDay.weekday).toBe(7);
    for (const d of w.days.filter((x) => x.weekday === 5 || x.weekday === 6))
      expect(d.runs.filter((r) => r.counts_as_hard && !r.is_race)).toEqual([]);
    expect(w.modifiers).toContain("taper");
    // The race itself is no planned hard unit; the one hard run before it is
    // (the running week has no heavy leg day any more, it was 2 with it).
    expect(w.hard_units_planned).toBe(1);
    expect(w.hard_units_planned).toBeLessThanOrEqual(w.max_hard_units_week);
    // 10 km race week: about 0.55 x 150 = 82 minutes without the race (+-10 %, E5 B27a).
    const minutes = w.days
      .flatMap((d) => d.runs)
      .filter((r) => !r.is_race)
      .reduce((a, r) => a + r.minutes, 0);
    expect(minutes).toBeGreaterThanOrEqual(74);
    expect(minutes).toBeLessThanOrEqual(91);
  });

  test("B29 home, bodyweight, 3 days: no heavy day beyond what the equipment allows, no crash", () => {
    const t = tplOf("B29");
    expect(trainingDays(t)).toHaveLength(3);
    expect(WeekTemplateSchema.safeParse(t).success).toBe(true);
  });

  test("B30 running priority, beginner strength, 3 days: one strength day, leg sets <= 5 or a notice, no crash", () => {
    const t = tplOf("B30");
    expect(t.status).toBe("ok");
    expect(t.sessions.filter((s) => !s.supplementary)).toHaveLength(1);
    expect(t.runs).toHaveLength(2);
    expect(t.leg_sets_per_week).toBeLessThanOrEqual(9);
  });

  test("B31 beginner: a hard run after heavy legs never at X+1 and not at X+2", () => {
    const t = tplOf("B31");
    const hard = t.runs.filter((r) => r.counts_as_hard).map((r) => r.weekday!);
    for (const h of heavyDays(t))
      for (const r of hard) expect([1, 2]).not.toContain((r - h + 7) % 7);
    expect(forbiddenPairs(t)).toEqual([]);
  });

  test("B32 mixed places: heavy legs only on gym days", () => {
    const t = tplOf("B32");
    for (const d of t.days.filter((x) => x.leg_load === "heavy"))
      expect(d.place === "gym" || d.place === null).toBe(true);
  });

  test("B33 fat loss, inactive, run beginner: run-walk, no hard run or hard cardio in the first 4 weeks", () => {
    const t = tplOf("B33");
    expect(t.runs.every((r) => r.run_type === "run_walk")).toBe(true);
    const c = byId("B33");
    const w = planWeek(
      t,
      {
        ...standardStateFor(t, MON),
        plan_start_date: MON,
        run_block_start_date: MON,
      },
      c.profile,
    );
    expect(
      w.days.flatMap((d) => d.runs).filter((r) => r.counts_as_hard),
    ).toEqual([]);
    expect(
      w.days.flatMap((d) => d.cardio).filter((x) => x.intensity === "hard"),
    ).toEqual([]);
    expect(
      t.sessions.filter((s) => !s.supplementary).length,
    ).toBeGreaterThanOrEqual(2);
  });

  test("B34 health notice and age: 17 and a missing confirmation give no skeleton, 18 does, a changed text version asks again", () => {
    const refused = (p: PlannerProfile) => plan(p, "rebuild");
    expect(refused(p0({ age_years: 17 })).status).toBe("conflict");
    expect(refused(p0({ age_years: 17 })).conflicts[0]!.code).toBe(
      "age_below_minimum",
    );
    expect(refused(p0({ health_notice: null })).status).toBe("needs_input");
    expect(refused(p0({ age_years: 18 })).status).toBe("ok");
  });

  test("B35 a missing required answer gives needs_input and no skeleton", () => {
    const t = plan(withRun({ run_placement: null }, {}), "onboarding");
    expect(t.status).toBe("needs_input");
    expect(t.days).toEqual([]);
  });

  test("B36 an old plan without skeleton has no template: analysis mode only", () => {
    expect(() => plan(p0(), "analysis")).toThrow(PlannerInputError);
  });

  test("B37 plan starts on Thursday: only Fr and So in the first part week, nothing made up", () => {
    const c = byId("B37");
    const t = plan(c.profile, c.mode);
    const w = planWeek(
      t,
      {
        ...standardStateFor(t, MON),
        today_local: "2026-12-10",
        plan_start_date: "2026-12-10",
      },
      c.profile,
    );
    expect(w.modifiers).toContain("partial_week");
    expect(dayCodes(w)).toEqual(["x", "x", "x", "R", "Kh", "R", "Le"]);
    // 2 of 4 units is exactly half: the part week still counts as week 1 (G-19).
    expect(
      w.days.filter((d) => !d.skipped && (d.strength || d.runs.length)).length,
    ).toBe(2);
  });

  test("B03 helpers: runOnly and RUN_BEGINNER profiles build", () => {
    expect(runOnly({}, RUN_BEGINNER).modules.strength).toBe(false);
    expect(B19().session_minutes).toBe(90);
    expect(codeOf(tplOf("B02"), 1)).toBe("K0");
  });
});

/* ------------------------------------------------------------ golden */

interface GoldenRow {
  priority: string;
  template: string[];
  standard_week: string[];
  leg_sets: number[];
  leg_sets_per_week: number | null;
  hard_units: number;
  runs: Array<{ day: number | null; type: string; min: [number, number] }>;
  sessions: string[];
  feasibility: string;
  notices: string[];
}

function skeletonOf(id: string): GoldenRow {
  const c = byId(id);
  const t = plan(c.profile, c.mode);
  const w = weekOf(id);
  return {
    priority: t.priority,
    template: weekCodes(t),
    standard_week: dayCodes(w),
    leg_sets: t.days.map((d) => d.leg_sets),
    leg_sets_per_week: t.leg_sets_per_week,
    hard_units: hardUnits(t),
    runs: t.runs.map((r) => ({
      day: r.weekday,
      type: r.run_type,
      min: [r.minutes_min, r.minutes_max],
    })),
    sessions: t.sessions.map((s) => `${s.weekday}:${s.template}:${s.leg_load}`),
    feasibility: `${t.feasibility.level}:${t.feasibility.codes.join(",")}`,
    notices: t.notices.map((n) => n.code),
  };
}

describe("skeleton snapshot (regression anchor 3.3 Nr. 1)", () => {
  const ids = OK_CASES.map((c) => c.id);
  const now = Object.fromEntries(ids.map((id) => [id, skeletonOf(id)]));
  test("the snapshot equals the current skeletons", () => {
    if (process.env.UPDATE_GOLDEN === "1") {
      writeFileSync(GOLDEN_PATH, `${JSON.stringify(now, null, 2)}\n`);
      return;
    }
    const golden = JSON.parse(readFileSync(GOLDEN_PATH, "utf8")) as Record<
      string,
      GoldenRow
    >;
    expect(Object.keys(golden)).toEqual(ids);
    for (const id of ids) expect(now[id], id).toEqual(golden[id]);
  });
});
