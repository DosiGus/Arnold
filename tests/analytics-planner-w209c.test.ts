/**
 * Regression and property tests of W2-09c (ARN-WP, OR-54 Nr. 1–6, OR-53
 * Nr. 1, 7, 8): week T bound to the slots that remain, sharp tests for the
 * W2-09b rules, the combined run on X+1 and in the taper, the strength-days
 * wish, the focus notice, B-04 after the race and the run-walk cap.
 */
import { describe, expect, test } from "vitest";
import {
  COMBINE_TRANSITION_MIN,
  LEG_SETS_MIN_MODIFIED_WEEK,
  READINESS_LIGHTER_SETS_FACTOR,
  WEEKLY_SET_RANGES,
  roundHalfUp,
} from "../src/analytics/planner/constants";
import type {
  PlannerProfile,
  PlannerState,
  VolumeGroup,
  WeekScaffold,
  WeekTemplate,
} from "../src/analytics/planner/types";
import { planWeek, standardStateFor } from "../src/analytics/planner/week";
import { mulberry32 } from "./analytics-running-week-helpers";
import {
  B_CASES,
  MON,
  SEED,
  addDays,
  groupSetsOfWeek,
  p0,
  plan,
  randomProfile,
  withRun,
  withinSetTolerance,
} from "./analytics-week-planner-fixtures";

const UPPER: VolumeGroup[] = ["chest", "back", "shoulders"];
const byId = (id: string) => B_CASES.find((c) => c.id === id)!.profile;
const tplOf = (p: PlannerProfile): WeekTemplate => plan(p, "rebuild");
const stateOf = (
  t: WeekTemplate,
  over: Partial<PlannerState> = {},
): PlannerState => ({ ...standardStateFor(t, MON), ...over });
const codes = (w: WeekScaffold) => (w.notices ?? []).map((n) => n.code);
const strengthDays = (w: WeekScaffold) =>
  w.days.filter((d) => d.strength !== null);
/**
 * The week meets the rule value of a group: chest and shoulders exactly; back
 * also counts the hinge (lower back), a leg slot that follows the leg rules,
 * so there T is the slots and stays within the tolerance of the rule value.
 * The shoulders hold side and rear delts of their own (25.12.2026), so their
 * least sets per place may lie a set above it.
 */
const expectRuleT = (
  t: WeekTemplate,
  w: WeekScaffold,
  g: VolumeGroup,
  rule: number,
) => {
  const T = w.weekly_sets_target[g]!;
  expect(T, g).toBe(roundHalfUp(groupSetsOfWeek(t, w, g)));
  if (g === "back" || g === "shoulders")
    expect(withinSetTolerance(T, rule), `${g} ${T} vs ${rule}`).toBe(true);
  else expect(T, g).toBe(rule);
};
const median = (xs: number[]) => {
  const v = [...xs].sort((a, b) => a - b);
  const m = Math.floor(v.length / 2);
  return v.length % 2 === 1 ? v[m]! : (v[m - 1]! + v[m]!) / 2;
};

// Random profiles of the sweep (stream free), enough for the properties.
const RANDOM = Array.from({ length: 250 }, (_, i) => {
  const p = randomProfile(mulberry32(SEED + i * 7919));
  let t: WeekTemplate | null = null;
  try {
    t = plan(p, "rebuild");
  } catch {
    t = null;
  }
  return { i, p, t };
}).filter(
  (c): c is { i: number; p: PlannerProfile; t: WeekTemplate } =>
    c.t !== null && c.t.status === "ok" && c.t.sessions.length > 0,
);

describe("OR-53 Nr. 1: the slots of a main group add up to T", () => {
  test("template: round_half_up(Σ credits × sets) = T per upper group, every slot carries its representative", () => {
    for (const { i, p, t } of RANDOM) {
      const std = planWeek(t, stateOf(t), p);
      for (const s of t.sessions)
        for (const slot of s.slots) {
          expect(slot.group_credits, `#${i} ${slot.slot_id}`).toBeDefined();
          expect(
            slot.representative_id,
            `#${i} ${slot.slot_id}`,
          ).not.toBeNull();
        }
      for (const g of UPPER) {
        const e = t.weekly_sets[g];
        if (!e) continue;
        expect(roundHalfUp(groupSetsOfWeek(t, std, g)), `#${i} ${g}`).toBe(
          e.target,
        );
      }
    }
  });
});

/** As the check: a focus target above 20 (05.12.2026) is its own upper bound. */
const withinTolerance = (sets: number, T: number): boolean =>
  withinSetTolerance(sets, T) ||
  // The target is the rounded sum: the check compares rounded sets.
  withinSetTolerance(roundHalfUp(sets), T) ||
  (T > 20 &&
    roundHalfUp(sets) <= T &&
    sets >= T - Math.max(2, Math.floor(0.15 * T + 0.5)));

describe("OR-54 Nr. 1: week T follows the units and slots that remain", () => {
  const states: Array<[string, Partial<PlannerState>]> = [
    ["wk1", { plan_start_date: MON, leg_block_week: 1 }],
    ["lighter", { lighter_week: "strength" }],
    ["sgap20", { strength_gap_days: 20 }],
    ["sgap40", { strength_gap_days: 40 }],
    ["sgap100", { strength_gap_days: 100 }],
    ["sgap200", { strength_gap_days: 200 }],
    ["post1", { days_since_race: 1 }],
    ["partial", { today_local: addDays(MON, 3) }],
  ];
  test("the own plan never leaves the tolerance of its T (race weeks, F71, ramp, lighter, partial)", () => {
    let checked = 0;
    for (const { i, p, t } of RANDOM) {
      const all = [...states];
      if (p.run?.race_distance_km != null)
        for (let n = 0; n <= 13; n++)
          all.push([`race${n}`, { days_to_race: n }]);
      for (const [name, over] of all) {
        const w = planWeek(t, stateOf(t, over), p);
        for (const g of UPPER) {
          const T = w.weekly_sets_target[g];
          if (T === undefined) continue;
          const S = groupSetsOfWeek(t, w, g);
          expect(
            withinTolerance(S, T),
            `#${i} ${name} ${g} T=${T} S=${S}`,
          ).toBe(true);
          expect(T, `#${i} ${name} ${g}`).toBe(roundHalfUp(S));
          checked++;
        }
      }
    }
    expect(checked).toBeGreaterThan(1000);
  });

  test("race on Sunday, running priority: chest T is what the one kept unit holds (was T 8 → 5 over 2 sets)", () => {
    const p = byId("B27a");
    const t = tplOf(p);
    const w = planWeek(t, stateOf(t, { days_to_race: 6 }), p);
    expect(strengthDays(w)).toHaveLength(1);
    const S = groupSetsOfWeek(t, w, "chest");
    expect(w.weekly_sets_target.chest).toBe(roundHalfUp(S));
    expect(w.weekly_sets_target.chest!).toBeLessThan(
      t.weekly_sets.chest!.target,
    );
  });

  test("F71 stage 3 meets the lower bound with isolation_upper counted (sweep #394, was shoulders T 15 → 12 over unchanged slots)", () => {
    const p = randomProfile(mulberry32(SEED + 394 * 7919));
    const t = tplOf(p);
    const std = planWeek(t, stateOf(t), p);
    const w = planWeek(t, stateOf(t, { strength_gap_days: 40 }), p);
    const e = t.weekly_sets.shoulders!;
    expect(e.target).toBeGreaterThan(e.range_min);
    expect(groupSetsOfWeek(t, w, "shoulders")).toBeLessThan(
      groupSetsOfWeek(t, std, "shoulders"),
    );
    // Whole slot sets: T lands on the lower bound, or up to two sets above it
    // when the slots cannot be cut to the exact value. Kevin 09.12.2026: this
    // profile has 90 minutes, so its week carries the places of a long
    // session; each keeps its floor of two sets, which leaves 14 over a
    // lower bound of 12 (was 13 with the shorter table), still inside F19.
    expect(w.weekly_sets_target.shoulders!).toBeGreaterThanOrEqual(e.range_min);
    expect(w.weekly_sets_target.shoulders!).toBeLessThanOrEqual(
      e.range_min + 2,
    );
  });
});

describe("OR-54 Nr. 2: sharp tests of the W2-09b rules", () => {
  test("X−1 has no strength with priority ≠ running (mutation: keep strength on X−1)", () => {
    const p = withRun(
      { days_per_week: 4 },
      { goal: "10k", race_distance_km: 10, runs_per_week: 2 },
    );
    const t = tplOf(p);
    expect(t.priority).not.toBe("running");
    let hits = 0;
    for (let n = 1; n <= 6; n++) {
      if (t.days[n - 1]!.session_key === null) continue;
      const w = planWeek(t, stateOf(t, { days_to_race: n }), p);
      expect(w.days[n - 1]!.strength, `X = +${n}`).toBeNull();
      expect(codes(w)).toContain("race_eve_strength_dropped");
      hits++;
    }
    expect(hits).toBeGreaterThan(0);
  });

  test("B-11: stage 4 takes the beginner start, distinct from stage 3 (Math.min does not hide it)", () => {
    const p = p0({ strength_level: "advanced" });
    const t = tplOf(p);
    const start = WEEKLY_SET_RANGES.muscle_gain.beginner.start;
    const four = planWeek(t, stateOf(t, { strength_gap_days: 100 }), p);
    const three = planWeek(t, stateOf(t, { strength_gap_days: 40 }), p);
    let distinct = 0;
    for (const g of UPPER) {
      const e = t.weekly_sets[g];
      if (!e) continue;
      expectRuleT(t, four, g, Math.min(e.target, start));
      expectRuleT(t, three, g, Math.min(e.target, e.range_min));
      if (Math.min(e.target, start) !== Math.min(e.target, e.range_min))
        distinct++;
    }
    expect(distinct).toBeGreaterThan(0);
  });

  test("B-16: physical job, first 4 weeks: T exactly at the lower range bound", () => {
    const p = p0({
      job: "physical",
      primary_goal: "strength",
      days_per_week: 3,
    });
    const t = tplOf(p);
    const w = planWeek(t, stateOf(t, { plan_start_date: MON }), p);
    for (const g of UPPER) {
      const e = t.weekly_sets[g];
      if (!e) continue;
      expectRuleT(t, w, g, Math.min(e.target, e.range_min));
    }
  });

  test("F71 stage 2: sets × 0.67 on T and on the leg sets", () => {
    const p = p0();
    const t = tplOf(p);
    const w = planWeek(t, stateOf(t, { strength_gap_days: 20 }), p);
    for (const g of UPPER) {
      const e = t.weekly_sets[g];
      if (!e) continue;
      expectRuleT(
        t,
        w,
        g,
        Math.max(1, roundHalfUp(e.target * READINESS_LIGHTER_SETS_FACTOR)),
      );
    }
    expect(w.leg_sets_week).toBe(
      Math.max(
        LEG_SETS_MIN_MODIFIED_WEEK,
        roundHalfUp(t.leg_sets_per_week! * READINESS_LIGHTER_SETS_FACTOR),
      ),
    );
  });

  test("K2: the taper drops one easy run with taper_run_dropped on its day (sweep #20, race in 5 days)", () => {
    const p = randomProfile(mulberry32(SEED + 20 * 7919));
    const c = { p, t: tplOf(p) };
    const std = planWeek(c.t, stateOf(c.t), c.p);
    const w = planWeek(c.t, stateOf(c.t, { days_to_race: 5 }), c.p);
    const notes = (w.notices ?? []).filter(
      (x) => x.code === "taper_run_dropped",
    );
    expect(notes).toHaveLength(1);
    const day = w.days.find((d) => d.date_local === notes[0]!.data.date_local)!;
    expect(day.runs.length).toBe(std.days[day.weekday - 1]!.runs.length - 1);
    expect(day.runs.every((r) => !r.long)).toBe(true);
  });

  // W2-09b had only "< 570" (the double count); W2-09c pins the value.
  // OR-108 (TB-1): the combined run no longer takes minutes from the strength
  // block, so the strength load is higher than the former 400 AU. 512 since the
  // upper day has a second chest press (05.12.2026).
  test("B-14: the planned load of B11 (combine) is pinned at 617 AU (598 before the sets for the small muscles, 25.12.2026)", () => {
    const p = byId("B11");
    const t = tplOf(p);
    expect(planWeek(t, stateOf(t), p).planned_load_au).toBe(617);
  });
});

describe("OR-54 Nr. 3: the combined run on X+1 and in the taper", () => {
  const combine = withRun(
    { primary_goal: "strength", run_placement: "combine", days_per_week: 3 },
    { goal: "10k", race_distance_km: 10, runs_per_week: 2 },
  );
  test("X+1: the combined run falls away with run_dropped_no_light_day", () => {
    const t = tplOf(combine);
    const k = t.days.findIndex(
      (d) =>
        d.session_key !== null &&
        t.sessions.find((s) => s.session_key === d.session_key)!
          .combine_run_min !== null,
    );
    expect(k).toBeGreaterThan(0);
    const w = planWeek(
      t,
      stateOf(t, {
        today_local: addDays(MON, k),
        days_since_race: 1,
        last_race_distance: "10k",
      }),
      combine,
    );
    const day = w.days[k]!;
    expect(day.runs).toEqual([]);
    expect(day.strength!.combine_run_min).toBeNull();
    const session = t.sessions.find(
      (s) => s.session_key === day.strength!.session_key,
    )!;
    expect(day.strength!.planned_min).toBe(
      session.planned_min! - session.combine_run_min! - COMBINE_TRANSITION_MIN,
    );
    expect(
      (w.notices ?? []).some(
        (n) =>
          n.code === "run_dropped_no_light_day" &&
          n.data.reason === "post_race_day_after",
      ),
    ).toBe(true);
  });

  test("taper: the combined run is shortened with the run factor and the unit says so", () => {
    const t = tplOf(combine);
    const w = planWeek(t, stateOf(t, { days_to_race: 6 }), combine);
    expect(w.modifiers).toContain("taper");
    let shortened = 0;
    for (const d of w.days) {
      if (!d.strength) continue;
      const s = t.sessions.find(
        (x) => x.session_key === d.strength!.session_key,
      )!;
      if (s.combine_run_min === null) continue;
      const run = d.runs.find((r) => !r.is_race);
      if (d.strength.combine_run_min === undefined) {
        expect(run?.minutes).toBe(s.combine_run_min);
        continue;
      }
      shortened++;
      // Shortened with the factor, or dropped by K2 (then no run is left).
      const now = d.strength.combine_run_min;
      expect(now).toBe(run?.minutes ?? null);
      if (now !== null) expect(now).toBeLessThan(s.combine_run_min);
    }
    expect(shortened).toBeGreaterThan(0);
  });
});

describe("OR-53 Nr. 7: strength_days_wish caps the strength days (E5 B09b)", () => {
  test("B09b: 6 days, wish 4: four upper/lower strength days, four training days", () => {
    const t = tplOf({ ...byId("B09b"), strength_days_wish: 4 });
    const full = t.sessions.filter((s) => !s.supplementary);
    expect(full).toHaveLength(4);
    expect(
      t.days.filter((d) => d.kind !== "rest" && d.kind !== "mobility_only"),
    ).toHaveLength(4);
  });
  test("intermediate, 6 days, wish 4: four strength days; no wish: six", () => {
    const wished = tplOf(p0({ days_per_week: 6, strength_days_wish: 4 }));
    expect(wished.sessions.filter((s) => !s.supplementary)).toHaveLength(4);
    const free = tplOf(p0({ days_per_week: 6 }));
    expect(
      free.sessions.filter((s) => !s.supplementary).length,
    ).toBeGreaterThan(4);
  });
});

describe("OR-53 Nr. 8: a focus that cannot stand out is said", () => {
  test("focus below median + 2 of the other main groups always carries focus_margin_unreachable", () => {
    let missed = 0;
    for (const level of ["beginner", "intermediate", "advanced"] as const)
      for (const days of [2, 3, 4, 5])
        for (const minutes of [30, 45, 60, 90])
          for (const focus of [["chest", "back"], ["legs"], ["shoulders"]]) {
            const p = p0({
              strength_level: level,
              days_per_week: days,
              session_minutes: minutes,
              focus_muscle_groups: focus,
            });
            const t = tplOf(p);
            if (t.status !== "ok") continue;
            const groups = (Object.keys(t.weekly_sets) as VolumeGroup[]).filter(
              (g) =>
                focus.includes(g) ||
                (focus.includes("legs") && g.startsWith("legs")),
            );
            for (const g of groups) {
              const others = (Object.keys(t.weekly_sets) as VolumeGroup[])
                .filter((x) => !groups.includes(x))
                .map((x) => t.weekly_sets[x]!.target);
              if (others.length === 0) continue;
              const note = (t.notices ?? []).find(
                (n) =>
                  n.code === "focus_margin_unreachable" && n.data.group === g,
              );
              if (t.weekly_sets[g]!.target < median(others) + 2) {
                missed++;
                expect(
                  note,
                  `${level}/${days}d/${minutes}m/${focus} ${g}`,
                ).toBeDefined();
              }
              // The rule reads fractional sets, the note names whole ones.
              if (note)
                expect(Number(note.data.sets)).toBeLessThanOrEqual(
                  Number(note.data.median) + Number(note.data.margin) + 0.5,
                );
            }
          }
    expect(missed).toBeGreaterThan(0);
  });
});

describe("OR-54 Nr. 6: B-04 after the race, run-walk cap with the days behind", () => {
  test("race on Monday, running priority: strength after the race stays", () => {
    const p = byId("B27a");
    const t = tplOf(p);
    expect(t.priority).toBe("running");
    const w = planWeek(t, stateOf(t, { days_to_race: 0 }), p);
    const after = t.days.filter(
      (d, k) => k > 0 && d.session_key !== null,
    ).length;
    expect(after).toBeGreaterThan(0);
    expect(w.days.filter((d, k) => k > 0 && d.strength !== null)).toHaveLength(
      after,
    );
    expect(codes(w)).not.toContain("taper_strength_dropped");
  });

  test("run-walk re-entry from Thursday: every chosen run ahead stays (owner, 22.12.2026)", () => {
    for (const { i, p, t } of RANDOM) {
      if (t.runs.length === 0) continue;
      const w = planWeek(
        t,
        stateOf(t, {
          run_gap_days: 60,
          today_local: addDays(MON, 3),
          plan_start_date: MON,
        }),
        p,
      );
      if (!w.modifiers.includes("run_walk")) continue;
      expect(
        w.days.slice(3).map((d) => d.runs.length),
        `#${i}`,
      ).toEqual(t.days.slice(3).map((d) => d.run_slot_ids.length));
    }
  });
});
