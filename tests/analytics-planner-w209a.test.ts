/**
 * Regression tests of W2-09a (ARN-WP): one test per finding of the Fable
 * review W2 part A (GUTACHTEN-W2-teil-A.md, A-01 to A-16, B-19) and the
 * contract change VA-4, each with the profile named there.
 */
import { describe, expect, test } from "vitest";
import { candidatesFor } from "../src/analytics/planner/candidates";
import { combineMinutes } from "../src/analytics/planner/template-runs";
import { fitWeekSets } from "../src/analytics/planner/template-volume";
import type {
  PlannerProfile,
  WeekTemplate,
} from "../src/analytics/planner/types";
import {
  B19,
  B_CASES,
  CATALOG,
  LEG_SLOT_PATTERNS,
  legLoadFromSlots,
  legRank,
  p0,
  plan,
  weekCodes,
  withRun,
} from "./analytics-week-planner-fixtures";

const tpl = (id: string): WeekTemplate => {
  const c = B_CASES.find((x) => x.id === id)!;
  return plan(c.profile, c.mode);
};
/** Leg sets of a session read from its slots (R-F27-01 via the slot pattern). */
const slotLegSets = (t: WeekTemplate, key: string): number =>
  t.sessions
    .find((s) => s.session_key === key)!
    .slots.filter((x) => LEG_SLOT_PATTERNS.has(x.pattern))
    .reduce((a, x) => a + x.sets_target, 0);
const WEEK_PATTERNS = [
  ["squat"],
  ["hinge", "hip_extension"],
  ["push_horizontal"],
  ["pull_vertical", "pull_horizontal"],
];
const weekPatterns = (t: WeekTemplate) =>
  new Set(
    t.sessions
      .filter((s) => !s.supplementary)
      .flatMap((s) => s.slots.map((x) => x.pattern)),
  );
const ok = (p: PlannerProfile) => {
  const t = plan(p, "rebuild");
  expect(t.status).toBe("ok");
  return t;
};

/** OR-108: the planned time of the strength block (planned_min minus the optional extras). */
const strengthMinOf = (s: {
  planned_min: number | null;
  cardio_finisher_min: number | null;
  mobility_after_min: number | null;
  combine_run_min: number | null;
}): number =>
  (s.planned_min ?? 0) -
  (s.cardio_finisher_min ?? 0) -
  (s.mobility_after_min ?? 0) -
  (s.combine_run_min === null ? 0 : s.combine_run_min + 5);

describe("W2-09a regression, review part A", () => {
  test("A-01 P0: the weekly T is the planned value of the slots, inside its window, never above 20", () => {
    const t = tpl("B02");
    for (const e of Object.values(t.weekly_sets)) {
      expect(e!.target).toBeGreaterThanOrEqual(e!.allowed_min);
      expect(e!.target).toBeLessThanOrEqual(e!.allowed_max);
      expect(e!.target).toBeLessThanOrEqual(20);
    }
    // Chest has one compound slot per upper day: T = its sets.
    const chest = t.sessions
      .flatMap((s) => s.slots)
      .filter((x) => x.pattern === "push_horizontal")
      .reduce((a, x) => a + x.sets_target, 0);
    expect(t.weekly_sets.chest!.target).toBe(chest);
  });

  test("A-01/B-19 B19 90 min combine: leg sets of the slots = day leg sets = week leg sets", () => {
    const t = plan(B19(), "rebuild");
    let week = 0;
    for (const s of t.sessions.filter((x) => !x.supplementary)) {
      const legs = slotLegSets(t, s.session_key);
      expect(t.days[s.weekday! - 1]!.leg_sets).toBe(legs);
      week += legs;
    }
    expect(t.leg_sets_per_week).toBe(week);
    expect(t.weekly_sets.legs!.target).toBe(week);
  });

  test("A-01 legs never above 20 even with many forced slots (U-b-8)", () => {
    const t = ok(
      p0({
        primary_goal: "muscle_gain",
        days_per_week: 6,
        session_minutes: 45,
        focus_muscle_groups: ["legs"],
      }),
    );
    for (const e of Object.values(t.weekly_sets))
      expect(e!.target).toBeLessThanOrEqual(20);
  });

  test("A-02 light days carry 1 to 5 leg sets and stay light when recounted (running, 4 days, 45 min, extra)", () => {
    const t = ok(
      withRun(
        {
          primary_goal: "endurance_running",
          days_per_week: 4,
          session_minutes: 45,
          run_placement: "extra",
        },
        { runs_per_week: 2 },
      ),
    );
    const light = t.sessions.filter(
      (s) => s.leg_load === "light" && !s.supplementary,
    );
    expect(light.length).toBeGreaterThan(0);
    for (const s of light) {
      const legs = slotLegSets(t, s.session_key);
      expect(legs).toBeGreaterThanOrEqual(1);
      expect(legs).toBeLessThanOrEqual(5);
      expect(legLoadFromSlots(t, s.session_key).level).toBe("light");
    }
  });

  test("A-03 combine 60 min: budget = the session, the hosts keep their slots, the week keeps a pull", () => {
    const t = ok(
      withRun(
        { days_per_week: 3, session_minutes: 60, run_placement: "combine" },
        { runs_per_week: 2 },
      ),
    );
    const hosts = t.sessions.filter((s) => s.combine_run_min !== null);
    expect(hosts.length).toBeGreaterThan(0);
    for (const s of hosts) {
      expect(s.budget_min).toBe(60);
      expect(s.slots.length).toBeGreaterThanOrEqual(3);
      expect(strengthMinOf(s)).toBeLessThanOrEqual(60 * 1.2);
    }
    const b11 = tpl("B11");
    const pats = weekPatterns(b11);
    expect(pats.has("pull_vertical") || pats.has("pull_horizontal")).toBe(true);
  });

  test("A-04 time step 5: 30 min upper/lower with leg focus and finisher, 20 min with 6 days, never above 1.35", () => {
    for (const p of [
      p0({
        days_per_week: 2,
        session_minutes: 30,
        split: "upper_lower",
        focus_muscle_groups: ["legs"],
        cardio_finisher_wanted: true,
      }),
      p0({
        primary_goal: "strength",
        strength_level: "advanced",
        days_per_week: 6,
        session_minutes: 20,
        focus_muscle_groups: ["legs"],
      }),
      p0({
        primary_goal: "strength",
        days_per_week: 2,
        session_minutes: 20,
        cardio_finisher_wanted: true,
      }),
    ]) {
      const t = ok(p);
      for (const s of t.sessions)
        expect(strengthMinOf(s)).toBeLessThanOrEqual(s.budget_min * 1.35);
    }
  });

  test("A-04/K3 combine below 40 min: no combined run, notice combine_below_40_min (OR-51, OR-52 b)", () => {
    for (const minutes of [20, 25, 30]) {
      const t = ok(
        withRun(
          {
            days_per_week: 3,
            session_minutes: minutes,
            run_placement: "combine",
          },
          { runs_per_week: 2 },
        ),
      );
      expect(t.sessions.every((s) => s.combine_run_min === null)).toBe(true);
      expect(
        t.notices.some(
          (n) =>
            n.code === "run_dropped_no_light_day" &&
            n.data.reason === "combine_below_40_min",
        ),
      ).toBe(true);
    }
  });

  test("A-05 B08 and B21: runner_strength stays light when recounted (RIR >= 3 on every leg muscle)", () => {
    for (const id of ["B08", "B21"]) {
      const t = tpl(id);
      const runner = t.sessions.filter((s) => s.supplementary);
      for (const s of runner) {
        expect(
          legRank(legLoadFromSlots(t, s.session_key).level),
        ).toBeLessThanOrEqual(legRank("light"));
        for (const x of s.slots)
          if (LEG_SLOT_PATTERNS.has(x.pattern) && x.target_rir !== null)
            expect(x.target_rir).toBeGreaterThanOrEqual(3);
      }
    }
  });

  test("A-06 PPL wish, 5 days, split: the pull day takes no hinge and stays without leg sets", () => {
    const t = ok(
      withRun(
        { days_per_week: 5, split: "push_pull_legs", run_placement: "split" },
        {},
      ),
    );
    const pull = t.sessions.filter((s) => s.template === "pull");
    expect(pull.length).toBeGreaterThan(0);
    for (const s of pull) {
      expect(s.slots.some((x) => x.pattern === "hinge")).toBe(false);
      expect(slotLegSets(t, s.session_key)).toBe(0);
    }
  });

  test("A-07 weekly patterns kept: strength 6 days 20 min, PPL wish with 2 days, running 2 light days", () => {
    for (const p of [
      p0({
        primary_goal: "strength",
        strength_level: "advanced",
        days_per_week: 6,
        session_minutes: 20,
      }),
      p0({ days_per_week: 2, split: "push_pull_legs" }),
      withRun(
        {
          primary_goal: "endurance_running",
          strength_level: "beginner",
          days_per_week: 2,
          session_minutes: 30,
          run_placement: "extra",
        },
        { run_level: "beginner", runs_per_week: 2 },
      ),
    ]) {
      const t = ok(p);
      const pats = weekPatterns(t);
      for (const need of WEEK_PATTERNS)
        expect(
          need.some((x) => pats.has(x as never)),
          `${need} ${weekCodes(t)}`,
        ).toBe(true);
      if (t.sessions.filter((s) => !s.supplementary).length >= 3) {
        expect(pats.has("pull_vertical")).toBe(true);
        expect(pats.has("pull_horizontal")).toBe(true);
      }
    }
  });

  test("A-08 strength beginner, 5 days, combine: at most 3 strength sessions with a notice", () => {
    const t = ok(
      withRun(
        {
          primary_goal: "strength",
          strength_level: "beginner",
          days_per_week: 5,
          run_placement: "combine",
        },
        { runs_per_week: 2 },
      ),
    );
    expect(t.sessions.filter((s) => !s.supplementary).length).toBeLessThan(4);
    expect(t.notices.map((n) => n.code)).toContain("beginner_days_capped");
  });

  test("A-09 one strength session: the option text names the second day, not more time", () => {
    const t = ok(
      withRun(
        {
          primary_goal: "muscle_gain",
          strength_level: "beginner",
          days_per_week: 2,
          session_minutes: 60,
          priority_override: "balanced",
        },
        { goal: "10k", race_distance_km: 10, race_date: "2027-03-01" },
      ),
    );
    expect(t.feasibility.codes).toContain("strength_single_session");
    expect(t.feasibility.options_de).not.toContain(
      "Mehr Zeit je Einheit oder ein Tag mehr.",
    );
  });

  test("A-10 runner_strength slots are named after their exercise, not all squat", () => {
    const t = tpl("B21");
    const runner = t.sessions.find((s) => s.supplementary);
    expect(runner).toBeDefined();
    const patterns = runner!.slots.map((x) => x.pattern);
    expect(patterns.every((x) => x === "squat")).toBe(false);
  });

  test("A-11 gym main slots: no band or assisted push as bench press, the plane of the slot first", () => {
    const t = tpl("B02");
    const upper = t.sessions.filter((s) => s.template === "upper");
    for (const s of upper) {
      const main = s.slots[0]!;
      const first = candidatesFor(main, p0(), CATALOG, [])[0]!;
      expect(first.exercise_id.startsWith("band-")).toBe(false);
      // Slot 2 and 4 are the two pull planes (E3 3.1).
      const pulls = s.slots
        .filter((x) => x.pattern.startsWith("pull_"))
        .map((x) => x.pattern);
      expect(new Set(pulls).size).toBe(2);
    }
  });

  test("A-12 a session between 1.20 and 1.35 of its budget makes the week tight with session_time_tight", () => {
    const profiles = [
      p0({ primary_goal: "strength", days_per_week: 3, session_minutes: 20 }),
      p0({
        primary_goal: "strength",
        strength_level: "advanced",
        days_per_week: 6,
        session_minutes: 20,
      }),
    ];
    let seen = 0;
    for (const p of profiles) {
      const t = ok(p);
      const tight = t.sessions.some(
        (s) => strengthMinOf(s) > s.budget_min * 1.2,
      );
      if (!tight) continue;
      seen += 1;
      expect(t.feasibility.codes).toContain("session_time_tight");
      expect(t.feasibility.level).not.toBe("ok");
    }
    expect(seen).toBeGreaterThan(0);
  });

  test("A-13 strength 3 days 20 min: superset_for_time only with a superset", () => {
    const t = ok(
      p0({ primary_goal: "strength", days_per_week: 3, session_minutes: 20 }),
    );
    for (const n of t.notices.filter((x) => x.code === "superset_for_time")) {
      const s = t.sessions.find((x) => x.session_key === n.data.session_key)!;
      expect(s.superset_pairs.length).toBeGreaterThan(0);
    }
  });

  test("A-14 no fault (PB-05): the combined run is clamp(round5(0.3 x minutes), 20, 30)", () => {
    expect(combineMinutes(60).run_min).toBe(20);
    expect(combineMinutes(90)).toEqual({ run_min: 25, strength_min: 60 });
    expect(combineMinutes(120)).toEqual({ run_min: 30, strength_min: 85 });
  });

  test("A-15 no fault (OR-52 c): E5 B10 keeps Mo K-h, Di K-0, Mi K-l", () => {
    expect(weekCodes(tpl("B10")).slice(0, 3)).toEqual(["Kh", "K0", "Kl"]);
  });

  test("A-16 running priority, 4 days, 60 min: runner_strength stays next to the easy run", () => {
    const t = ok(
      withRun(
        {
          primary_goal: "endurance_running",
          days_per_week: 4,
          session_minutes: 60,
        },
        { run_level: "intermediate" },
      ),
    );
    expect(t.sessions.some((s) => s.template === "runner_strength")).toBe(true);
    expect(t.notices.map((n) => n.code)).not.toContain(
      "runner_strength_dropped_time",
    );
  });

  test("B18 focus on chest takes the arms slot of the upper days as a chest isolation slot", () => {
    const t = tpl("B18");
    for (const s of t.sessions.filter((x) => x.template === "upper"))
      expect(
        s.slots.some(
          (x) =>
            x.pattern === "isolation_upper" &&
            x.filter.primary_muscles_any?.includes("chest"),
        ),
      ).toBe(true);
  });

  test("B24 fit: the leg slots of the days share the chains 9 + 9", () => {
    const slot = (
      id: string,
      session: number,
      role: "main" | "secondary" | "accessory",
      front: number,
      sets: [number, number],
    ) => ({
      slot_id: id,
      session,
      role,
      sets_min: sets[0],
      sets_max: sets[1],
      credits: { legs_front: front, legs_back: 1 - front },
      leg: true,
    });
    const slots = [0, 1].flatMap((d) => [
      slot(`${d}-1`, d, "main", 1, [3, 4]),
      slot(`${d}-2`, d, "secondary", 0, [3, 3]),
      slot(`${d}-3`, d, "secondary", d === 0 ? 1 : 0, [2, 3]),
      slot(`${d}-4`, d, "accessory", 0, [2, 3]),
      slot(`${d}-6`, d, "accessory", 1, [2, 2]),
    ]);
    const sets = fitWeekSets({
      slots,
      day_leg_sets: [9, 9],
      targets: { legs_front: 9, legs_back: 9 },
      focus: [],
      focus_margin: {},
      range_min: {},
    });
    const chain = (front: boolean) =>
      slots
        .filter((s) => (s.credits.legs_front === 1) === front)
        .reduce((a, s) => a + (sets[s.slot_id] ?? 0), 0);
    expect(chain(true)).toBe(9);
    expect(chain(false)).toBe(9);
    // R-F26-09: main and secondary slots always stay.
    for (const s of slots.filter((x) => x.role !== "accessory"))
      expect(sets[s.slot_id]).toBeGreaterThan(0);
  });
});

describe("W2-09a regression, VA-4 codes", () => {
  test("days_capped_fixed_weekdays: 4 days wanted, 2 fixed weekdays", () => {
    const t = ok(p0({ days_per_week: 4, training_days: [1, 3] }));
    expect(t.notices).toContainEqual({
      code: "days_capped_fixed_weekdays",
      data: { asked: 4, planned: 2 },
    });
  });
});
