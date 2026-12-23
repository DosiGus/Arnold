/**
 * Regression tests of W2-09b (ARN-WP): one test per finding of
 * GUTACHTEN-W2-teil-B (B-01 to B-18) with the profile of the report, plus K1
 * and K2 (OR-51). States are `standardStateFor(t, MON)` plus the named fields.
 */
import { describe, expect, test } from "vitest";
import {
  LIGHT_LEG_RIR_MIN,
  LIGHT_LEG_SETS_MAX,
  POST_RACE_FIRST_RUN_MAX_MIN,
  RACE_EVE_RUN_MIN,
  RAMP_SETS_PER_EXERCISE,
  WEEKLY_SET_RANGES,
} from "../src/analytics/planner/constants";
import { PlannerInputError } from "../src/analytics/planner/template";
import type {
  DayPlan,
  PlannerProfile,
  PlannerState,
  WeekScaffold,
  WeekTemplate,
} from "../src/analytics/planner/types";
import { planWeek, standardStateFor } from "../src/analytics/planner/week";
import {
  B_CASES,
  LEG_SLOT_PATTERNS,
  MON,
  addDays,
  legSetsOfPlannedDay,
  p0,
  plan,
  runOnly,
  withRun,
} from "./analytics-week-planner-fixtures";

const byId = (id: string) => B_CASES.find((c) => c.id === id)!;
const tplOf = (p: PlannerProfile): WeekTemplate => plan(p, "rebuild");
const stateOf = (
  t: WeekTemplate,
  over: Partial<PlannerState> = {},
): PlannerState => ({ ...standardStateFor(t, MON), ...over });
const weekOf = (p: PlannerProfile, over: Partial<PlannerState> = {}) => {
  const t = tplOf(p);
  return { t, w: planWeek(t, stateOf(t, over), p) };
};
const codes = (w: WeekScaffold) => (w.notices ?? []).map((n) => n.code);
const raceDayOf = (w: WeekScaffold) =>
  w.days.find((d) => d.runs.some((r) => r.is_race));
const runMin = (w: WeekScaffold) =>
  w.days
    .flatMap((d) => d.runs)
    .filter((r) => !r.is_race)
    .reduce((s, r) => s + r.minutes, 0);
const sessions = (w: WeekScaffold) => w.days.filter((d) => d.strength).length;

const B27a = byId("B27a").profile;

describe("race rules (B-01, B-03, B-04, B-06, B-07, K1)", () => {
  test("B-01: the race day holds the race only, kind run", () => {
    for (const n of [1, 4]) {
      const { w } = weekOf(B27a, { days_to_race: n });
      const race = raceDayOf(w)!;
      expect(race.strength, `X = +${n}`).toBeNull();
      expect(race.cardio).toEqual([]);
      expect(race.mobility_slot_ids).toEqual([]);
      expect(race.kind).toBe("run");
      expect(race.runs).toHaveLength(1);
    }
    // Template Tuesday is a strength day: race on Tuesday drops it with a notice.
    expect(codes(weekOf(B27a, { days_to_race: 1 }).w)).toContain(
      "race_day_units_dropped",
    );
  });

  test("B-03 / K1: no strength or cardio on X−1, the run there is 15–20 min easy", () => {
    for (const n of [2, 5, 6]) {
      const { w } = weekOf(B27a, { days_to_race: n });
      const eve = w.days[n - 1]!;
      expect(eve.strength, `X = +${n}`).toBeNull();
      expect(eve.cardio).toEqual([]);
      for (const r of eve.runs) {
        expect(r.counts_as_hard || r.long).toBe(false);
        expect(r.minutes).toBeGreaterThanOrEqual(RACE_EVE_RUN_MIN[0]);
        expect(r.minutes).toBeLessThanOrEqual(RACE_EVE_RUN_MIN[1]);
      }
    }
    // A race on a day after strength: the strength of X−1 falls away with a
    // notice (since the heavy day moved off Friday, not every race day shows it).
    expect(
      [1, 2, 3, 4, 5, 6].some((n) =>
        codes(weekOf(B27a, { days_to_race: n }).w).includes(
          "race_eve_strength_dropped",
        ),
      ),
    ).toBe(true);
  });

  test("B-04: running priority keeps one strength unit in the taper week, ≥ 2 days before", () => {
    const { t, w } = weekOf(B27a, { days_to_race: 6 });
    expect(t.priority).toBe("running");
    expect(w.modifiers).toContain("taper");
    expect(sessions(w)).toBe(1);
    const day = w.days.find((d) => d.strength)!;
    expect(day.weekday).toBeLessThanOrEqual(5);
    expect(codes(w)).toContain("taper_strength_dropped");
  });

  test("B-06: no run on X+1, the first run from X+2 easy and ≤ 30 min", () => {
    const after = weekOf(B27a, {
      days_since_race: 1,
      last_race_distance: "10k",
    }).w;
    expect(after.days[0]!.runs).toEqual([]);
    const first = after.days.find((d) => d.runs.length > 0)!;
    for (const r of first.runs) {
      expect(r.counts_as_hard || r.long).toBe(false);
      expect(r.minutes).toBeLessThanOrEqual(POST_RACE_FIRST_RUN_MAX_MIN);
    }
    // Race on Friday: Saturday without a run.
    const fri = weekOf(B27a, { days_to_race: 4 }).w;
    expect(fri.days[5]!.runs).toEqual([]);
  });

  test("B-07: the week after a known race is locked when computed before it", () => {
    const t = tplOf(B27a);
    const w = planWeek(
      t,
      {
        ...standardStateFor(t, addDays(MON, 7)),
        today_local: MON,
        days_to_race: 6,
      },
      B27a,
    );
    expect(w.modifiers).toContain("post_race");
    // 10 km: 5 days locked (Mon–Fri): no hard run, no heavy legs, no run Monday.
    expect(w.days[0]!.runs).toEqual([]);
    for (const d of w.days.slice(0, 5)) {
      expect(d.runs.some((r) => r.counts_as_hard)).toBe(false);
      expect(d.leg_load).not.toBe("heavy");
    }
  });
});

describe("taper (B-05, B-13 / K2)", () => {
  test("B-05: the taper starts with its window, not up to 6 days early", () => {
    const five = runOnly(
      { days_per_week: 4 },
      { goal: "5k", race_distance_km: 5, runs_per_week: 4 },
    );
    // Race Sunday in 13 days: the window (7 days) covers only Sunday.
    expect(weekOf(five, { days_to_race: 13 }).w.modifiers).not.toContain(
      "taper",
    );
    expect(weekOf(five, { days_to_race: 6 }).w.modifiers).toContain("taper");
    const hm = byId("B06").profile;
    // Half marathon, 14 days: three weeks before the race no taper, two yes.
    expect(weekOf(hm, { days_to_race: 20 }).w.modifiers).not.toContain("taper");
    expect(weekOf(hm, { days_to_race: 13 }).w.modifiers).toContain("taper");
    expect(weekOf(hm, { days_to_race: 6 }).w.modifiers).toContain("taper");
  });

  test("B-13 / K2: in the taper the long run becomes base and the factor holds or is noted", () => {
    const { t, w } = weekOf(B27a, { days_to_race: 13 });
    const std = planWeek(t, standardStateFor(t, MON), B27a);
    expect(w.modifiers).toContain("taper");
    expect(w.days.flatMap((d) => d.runs).some((r) => r.long)).toBe(false);
    expect(runMin(w)).toBeLessThan(runMin(std));
    // Race week: either at most 0.55 × usual (± rounding) or the notice.
    const race = weekOf(B27a, { days_to_race: 6 }).w;
    const ok =
      runMin(race) <= Math.round(0.55 * runMin(std)) + 1 ||
      codes(race).includes("runs_over_week_limit");
    expect(ok).toBe(true);
  });
});

describe("fail closed (B-08)", () => {
  test("B-08a: a run beginner without a block start gets no hard run in week 1", () => {
    const p = runOnly(
      { days_per_week: 4 },
      {
        runs_per_week: 4,
        run_level: "beginner",
        longest_run_4w_min: 30,
        base_minutes_per_week: 80,
        goal: "10k",
      },
    );
    const { w } = weekOf(p, {
      plan_start_date: MON,
      run_block_start_date: null,
    });
    expect(w.days.flatMap((d) => d.runs).some((r) => r.counts_as_hard)).toBe(
      false,
    );
    expect(w.modifiers).toContain("first_28_days");
  });

  test("B-08b: without the stored profile planWeek throws", () => {
    const t = tplOf(p0());
    expect(() =>
      (planWeek as (t: WeekTemplate, s: PlannerState) => unknown)(
        t,
        stateOf(t),
      ),
    ).toThrow(PlannerInputError);
    expect(() =>
      planWeek(t, stateOf(t), null as unknown as PlannerProfile),
    ).toThrow(PlannerInputError);
  });
});

describe("run limits from the state (B-09, B-10)", () => {
  const adv = runOnly(
    { days_per_week: 5 },
    {
      runs_per_week: 5,
      run_level: "advanced",
      base_minutes_per_week: 240,
      longest_run_4w_min: 90,
    },
  );

  test("B-09: longest_30d_min caps every run, last_week_run_minutes the week", () => {
    const { w } = weekOf(adv, {
      longest_30d_min: 20,
      last_week_run_minutes: 40,
      run_build_week: 2,
    });
    // R-F46-01: min(max(20 × 1.1, 20 + 3), 20 + 15) = 23.
    for (const r of w.days.flatMap((d) => d.runs))
      expect(r.minutes).toBeLessThanOrEqual(23);
    // R-F46-03: under 90 min min(40 × 1.2, 40 + 15) = 48; minimum durations
    // keep it higher, so the week says so.
    expect(runMin(w) <= 48 || codes(w).includes("runs_over_week_limit")).toBe(
      true,
    );
  });

  test("B-09: after a week with little running no run is cut to a few minutes (23.12.2026)", () => {
    const three = runOnly(
      { days_per_week: 3 },
      { runs_per_week: 3, run_level: "intermediate" },
    );
    const { w } = weekOf(three, {
      last_week_run_minutes: 30,
      run_build_week: 2,
    });
    const runs = w.days.flatMap((d) => d.runs);
    expect(runs).toHaveLength(3);
    // Interval runs and the long run become easy runs of a usual length:
    // not 9 minutes of intervals beside a long run at full length.
    for (const r of runs) {
      expect(r.minutes).toBeGreaterThanOrEqual(20);
      expect(r.minutes).toBeLessThanOrEqual(45);
      expect(r.counts_as_hard).toBe(false);
      expect(r.long).toBe(false);
    }
  });

  test("B-09: re-entry after 20 days turns the long run into base when the factor needs it", () => {
    const t = tplOf(adv);
    const std = planWeek(t, standardStateFor(t, MON), adv);
    const w = planWeek(t, stateOf(t, { run_gap_days: 20 }), adv);
    expect(runMin(w)).toBeLessThan(runMin(std));
    expect(w.days.flatMap((d) => d.runs).some((r) => r.counts_as_hard)).toBe(
      false,
    );
  });

  test("B-10: run-walk re-entry keeps the chosen runs, short and easy (owner, 22.12.2026)", () => {
    const { t, w } = weekOf(adv, { run_gap_days: 60 });
    const runs = w.days.flatMap((d) => d.runs);
    expect(runs).toHaveLength(t.runs.length);
    for (const r of runs) {
      expect(r.run_type).toBe("run_walk");
      expect(r.counts_as_hard).toBe(false);
      expect(r.minutes).toBeLessThanOrEqual(30);
    }
    expect(codes(w)).not.toContain("run_walk_capped");
  });
});

describe("sets on the slots (B-02, B-11, B-12, B-16, B-18)", () => {
  const total = (w: WeekScaffold) =>
    w.days
      .flatMap((d) => d.strength?.slots ?? [])
      .reduce((s, x) => s + x.sets_target, 0);

  test("B-02: stage 3 lowers the slots with T and keeps the focus above the others", () => {
    const p = p0({
      strength_level: "advanced",
      focus_muscle_groups: ["chest", "back"],
    });
    const t = tplOf(p);
    const std = planWeek(t, standardStateFor(t, MON), p);
    const w = planWeek(t, stateOf(t, { strength_gap_days: 40 }), p);
    expect(total(w)).toBeLessThan(total(std));
    const T = w.weekly_sets_target;
    // R-F20-06: above the median of the other main groups (legs included).
    const others = [T.shoulders, T.legs_front, T.legs_back]
      .filter((x): x is number => x !== undefined)
      .sort((a, b) => a - b);
    const median = others[Math.floor(others.length / 2)] ?? 0;
    expect(T.chest!).toBeGreaterThan(median);
    expect(T.back!).toBeGreaterThan(median);
    expect(T.shoulders).toBe(
      Math.min(
        t.weekly_sets.shoulders!.target,
        t.weekly_sets.shoulders!.range_min,
      ),
    );
  });

  test("B-02: age alone gives no ramp any more (two stages, 05.12.2026)", () => {
    const p = p0({ age_years: 70 });
    const t = tplOf(p);
    const w = planWeek(
      t,
      stateOf(t, { plan_start_date: MON, leg_block_week: 1 }),
      p,
    );
    expect(w.modifiers).not.toContain("ramp");
  });

  test("B-02: the ramp of a beginner (week 1) gives 2 sets per exercise", () => {
    const p = p0({ strength_level: "beginner" });
    const t = tplOf(p);
    const w = planWeek(
      t,
      stateOf(t, { plan_start_date: MON, leg_block_week: 1 }),
      p,
    );
    expect(w.modifiers).toContain("ramp");
    for (const s of w.days.flatMap((d) => d.strength?.slots ?? []))
      expect(s.sets_target).toBeLessThanOrEqual(RAMP_SETS_PER_EXERCISE);
  });

  test("B-11: stage 4 and 5 take the beginner row of F19", () => {
    const p = p0({ strength_level: "advanced" });
    const row = WEEKLY_SET_RANGES.muscle_gain.beginner;
    const t = tplOf(p);
    const four = planWeek(t, stateOf(t, { strength_gap_days: 100 }), p);
    expect(four.weekly_sets_target.chest).toBe(
      Math.min(t.weekly_sets.chest!.target, row.start),
    );
    // W2-09c (OR-54 Nr. 1): stage 5 is a ramp; its 2 sets per exercise are
    // T (the upper day has two chest presses now, so T may exceed the
    // beginner minimum by the extra slot, but never the template).
    const five = planWeek(t, stateOf(t, { strength_gap_days: 200 }), p);
    expect(five.modifiers).toContain("ramp");
    expect(five.weekly_sets_target.chest!).toBeLessThanOrEqual(
      t.weekly_sets.chest!.target,
    );
    for (const s of five.days.flatMap((d) => d.strength?.slots ?? []))
      expect(s.sets_target).toBeLessThanOrEqual(RAMP_SETS_PER_EXERCISE);
  });

  test("B-12: after the week's changes the leg load follows F27, only downwards", () => {
    const b01 = byId("B01").profile;
    const t = tplOf(b01);
    const w = planWeek(
      t,
      stateOf(t, { plan_start_date: MON, leg_block_week: 1 }),
      b01,
    );
    expect(w.hard_units_planned).toBeLessThanOrEqual(1);
    for (const d of w.days.filter((x) => x.strength)) {
      const legs = legSetsOfPlannedDay(t, d);
      if (d.leg_load === "heavy")
        expect(legs).toBeGreaterThan(LIGHT_LEG_SETS_MAX);
    }
    expect(w.leg_sets_week).toBe(
      w.days.reduce((s, d) => s + legSetsOfPlannedDay(t, d), 0),
    );
  });

  test("B-16: physical job, first 4 weeks: T at the lower range bound, modifier start_low_volume", () => {
    const p = p0({
      job: "physical",
      primary_goal: "strength",
      days_per_week: 3,
    });
    const t = tplOf(p);
    const w = planWeek(t, stateOf(t, { plan_start_date: MON }), p);
    expect(w.modifiers).toContain("start_low_volume");
    for (const [g, e] of Object.entries(t.weekly_sets))
      if (!g.startsWith("legs"))
        expect(w.weekly_sets_target[g as "chest"]!).toBeLessThanOrEqual(
          Math.max(e!.range_min, Math.min(e!.target, e!.range_min)) + 2,
        );
    expect(planWeek(t, standardStateFor(t, MON), p).modifiers).toEqual([]);
  });

  test("B-18: split legs in a lighter week keep the chains close to leg_sets_week", () => {
    const p = p0({ strength_level: "advanced" });
    const t = tplOf(p);
    const w = planWeek(t, stateOf(t, { lighter_week: "strength" }), p);
    const T = w.weekly_sets_target;
    if (t.leg_split) {
      expect(
        Math.abs(T.legs_front! + T.legs_back! - w.leg_sets_week!),
      ).toBeLessThanOrEqual(1);
    } else expect(T.legs).toBe(w.leg_sets_week);
  });

  test("leg slots on a light day stay within F27 light (sets ≤ 5, RIR ≥ 3)", () => {
    const { t, w } = weekOf(byId("B27a").profile, { days_to_race: 6 });
    for (const d of w.days.filter(
      (x): x is DayPlan => x.leg_load === "light",
    )) {
      const s = t.sessions.find(
        (x) => x.session_key === d.strength?.session_key,
      );
      if (!s || t.days[d.weekday - 1]!.leg_load !== "heavy") continue;
      expect(legSetsOfPlannedDay(t, d)).toBeLessThanOrEqual(LIGHT_LEG_SETS_MAX);
      for (const slot of d.strength!.slots) {
        const def = s.slots.find((x) => x.slot_id === slot.slot_id)!;
        if (LEG_SLOT_PATTERNS.has(def.pattern) && slot.target_rir !== null)
          expect(slot.target_rir).toBeGreaterThanOrEqual(LIGHT_LEG_RIR_MIN);
      }
    }
  });
});

describe("load (B-14)", () => {
  test("B-14: the combined run and the finisher count once", () => {
    const p = byId("B11").profile;
    const t = tplOf(p);
    const w = planWeek(t, standardStateFor(t, MON), p);
    // Was 58 AU more with the combined run inside the strength minutes.
    expect(w.planned_load_au!).toBeLessThan(665);
  });
});

describe("race helpers stay consistent", () => {
  test("a race week with strength priority keeps its sessions apart from X−1 and race day", () => {
    const p = withRun(
      { days_per_week: 4 },
      { goal: "10k", race_distance_km: 10, runs_per_week: 2 },
    );
    const { t, w } = weekOf(p, { days_to_race: 6 });
    expect(t.priority).not.toBe("running");
    expect(w.days[5]!.strength).toBeNull();
    expect(w.days[6]!.strength).toBeNull();
  });
});

describe("template follow-ups of W2-09a (OR-53)", () => {
  test("OR-53 Nr. 2: a weekly pattern without a candidate is said (B12 home without equipment)", () => {
    const t = tplOf(byId("B12").profile);
    expect(t.notices.map((n) => n.code)).toContain("pattern_week_uncovered");
  });

  test("OR-53 Nr. 3: a wished split that falls back to full body is said", () => {
    const p = p0({
      split: "upper_lower",
      strength_level: "beginner",
      days_per_week: 3,
    });
    const t = tplOf(p);
    expect(t.notices.map((n) => n.code)).toContain("split_wish_fallback");
    expect(t.sessions.every((s) => s.template.startsWith("fb_"))).toBe(true);
    expect(tplOf(p0()).notices.map((n) => n.code)).not.toContain(
      "split_wish_fallback",
    );
  });
});
