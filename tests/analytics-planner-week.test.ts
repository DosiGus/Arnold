import { describe, expect, test } from "vitest";
import {
  LEG_DAY_CAP_LIGHT,
  PLANNER_TARGET_RIR_MAX,
  WEEKLY_SET_RANGES,
} from "../src/analytics/planner/constants";
import {
  LEG_SLOT_PATTERNS,
  droppedDays,
  groupSetsOfWeek,
} from "./analytics-week-planner-fixtures";
import {
  PlannerInputError,
  planTemplate,
} from "../src/analytics/planner/template";
import type {
  DayPlan,
  PlannerExercise,
  PlannerProfile,
  PlannerState,
  WeekScaffold,
  WeekTemplate,
} from "../src/analytics/planner/types";
import { planWeek, standardStateFor } from "../src/analytics/planner/week";
import { STARTER_EXERCISES } from "../src/shared/exercise-starter-catalog";
import { mulberry32 } from "./analytics-running-week-helpers";

const CATALOG: PlannerExercise[] = STARTER_EXERCISES.map((e) => ({
  exercise_id: e.exercise_id,
  name_de: e.name_de,
  status: "active",
  family_key: e.family_key,
  muscle_group: e.muscle_group,
  primary_muscles: [...e.primary_muscles],
  secondary_muscles: [...e.secondary_muscles],
  mechanic: e.mechanic,
  kind: e.kind,
  level: e.level,
  needs: [...e.needs],
  default_execution_mode: e.execution_mode,
}));

type Run = NonNullable<PlannerProfile["run"]>;
const RUN: Run = {
  goal: "fitness",
  race_date: null,
  race_distance_km: null,
  runs_per_week: null,
  long_run_weekday: null,
  base_minutes_per_week: 120,
  longest_run_4w_min: 45,
  long_run_minutes_max: null,
  long_run_minutes_firm: false,
  run_level: "intermediate",
  run_gap: "none",
};
const MODULES = {
  strength: true,
  running: false,
  mobility: false,
  morning_routine: false,
  mobility_sessions: false,
};

function p0(over: Partial<PlannerProfile> = {}): PlannerProfile {
  return {
    path: "arnold_plan",
    modules: MODULES,
    primary_goal: "muscle_gain",
    secondary_goals: [],
    strength_level: "intermediate",
    strength_last_training: "current",
    inactive_3m: false,
    days_per_week: 4,
    training_days: null,
    days_change_weekly: null,
    session_minutes: 60,
    run_placement: null,
    priority_override: null,
    environment: "gym",
    place_by_weekday: null,
    equipment: [],
    split: "auto",
    focus_muscle_groups: [],
    preferred_exercise_ids: [],
    avoided_exercise_ids: [],
    protect_areas: [],
    protect_areas_temp: [],
    safety_state: "none",
    job: "moving",
    age_years: null,
    health_notice: { text_version: "v1", adult_confirmed: true },
    supersets_allowed: true,
    short_rests_by_choice: null,
    cardio_finisher_wanted: null,
    current_cardio_minutes_week: null,
    run: null,
    mobility: null,
    ...over,
  };
}
const withRun = (over: Partial<PlannerProfile> = {}, run: Partial<Run> = {}) =>
  p0({
    modules: { ...MODULES, running: true },
    run_placement: "split",
    ...over,
    run: { ...RUN, ...run },
  });
const runOnly = (over: Partial<PlannerProfile> = {}, run: Partial<Run> = {}) =>
  withRun(
    {
      modules: { ...MODULES, strength: false, running: true },
      primary_goal: "endurance_running",
      strength_level: null,
      run_placement: null,
      ...over,
    },
    run,
  );

/** Monday 2026-12-07; B37 starts on Thursday 2026-12-10. */
const MON = "2026-12-07";
const addDays = (date: string, n: number): string => {
  const [y, m, d] = date.split("-").map(Number) as [number, number, number];
  return new Date(Date.UTC(y, m - 1, d + n)).toISOString().slice(0, 10);
};

function template(profile: PlannerProfile): WeekTemplate {
  const t = planTemplate(profile, "rebuild", CATALOG);
  expect(t.status).toBe("ok");
  return t;
}
/** State of week `week` (1-based) after a plan start on a Monday. */
function stateOf(
  t: WeekTemplate,
  over: Partial<PlannerState> = {},
  week: number | null = null,
): PlannerState {
  const base = standardStateFor(t, MON);
  return {
    ...base,
    ...(week === null
      ? {}
      : { plan_start_date: addDays(MON, -7 * (week - 1)) }),
    ...over,
  };
}
const week = (
  p: PlannerProfile,
  over: Partial<PlannerState> = {},
  n: number | null = null,
): { t: WeekTemplate; w: WeekScaffold } => {
  const t = template(p);
  return { t, w: planWeek(t, stateOf(t, over, n), p) };
};
const units = (d: DayPlan) =>
  (d.strength !== null ? 1 : 0) + d.runs.length + d.cardio.length;
const hardRuns = (w: WeekScaffold) =>
  w.days.flatMap((d) => d.runs).filter((r) => r.counts_as_hard && !r.is_race);
const runMinutes = (w: WeekScaffold) =>
  w.days
    .flatMap((d) => d.runs)
    .filter((r) => !r.is_race)
    .reduce((s, r) => s + r.minutes, 0);
const setsOf = (w: WeekScaffold) =>
  w.days.flatMap((d) => d.strength?.slots ?? []).map((s) => s.sets_target);
const rirs = (w: WeekScaffold) =>
  w.days
    .flatMap((d) => d.strength?.slots ?? [])
    .map((s) => s.target_rir)
    .filter((r): r is number => r !== null);
const shapeOf = (w: WeekScaffold) =>
  w.days.map((d) => ({
    weekday: d.weekday,
    kind: d.kind,
    session: d.strength?.session_key ?? null,
    runs: d.runs.map((r) => r.run_slot_id),
    cardio: d.cardio.map((c) => c.cardio_slot_id),
  }));
const withoutDates = (w: WeekScaffold) =>
  JSON.stringify({
    ...w,
    week_start_local: "",
    days: w.days.map((d) => ({ ...d, date_local: "" })),
  });

const B08 = withRun(
  {
    primary_goal: "endurance_running",
    strength_level: "beginner",
    days_per_week: 4,
  },
  {
    goal: "10k",
    race_distance_km: 10,
    longest_run_4w_min: 70,
    base_minutes_per_week: 150,
  },
);
// Since the guard rails (05.12.2026) hard and long runs keep away from heavy
// legs on both sides, so with a hard run the running week has no heavy day at
// all. B08H is B08 with one easy run, which keeps its heavy day.
const B08H = withRun(
  {
    primary_goal: "endurance_running",
    strength_level: "beginner",
    days_per_week: 4,
  },
  {
    goal: "10k",
    race_distance_km: 10,
    runs_per_week: 1,
    longest_run_4w_min: 70,
    base_minutes_per_week: 150,
  },
);
// B27 with one easy run: with hard and long runs a running week has no heavy
// leg day any more (guard rails 05.12.2026), but the race lock needs one.
const B27H = withRun(
  { primary_goal: "endurance_running", days_per_week: 5 },
  {
    goal: "10k",
    race_distance_km: 10,
    runs_per_week: 1,
    longest_run_4w_min: 60,
    base_minutes_per_week: 150,
  },
);
const B27 = withRun(
  { primary_goal: "endurance_running", days_per_week: 5 },
  {
    goal: "10k",
    race_distance_km: 10,
    runs_per_week: 4,
    longest_run_4w_min: 60,
    base_minutes_per_week: 150,
  },
);

/** planWeek as a caller outside the type system sees it (no profile: fails closed, B-08). */
const planWeekUntyped = planWeek as unknown as (
  t: WeekTemplate,
  s: PlannerState,
  profile?: PlannerProfile | null,
) => ReturnType<typeof planWeek>;

describe("invariants of the call (Festlegungen zu 4.3 Nr. 1)", () => {
  test("planWeek throws for a template that is not ok", () => {
    const t = planTemplate(
      withRun({ run_placement: null }),
      "onboarding",
      CATALOG,
    );
    expect(t.status).toBe("needs_input");
    expect(() =>
      planWeekUntyped(t, stateOf({ ...t, status: "ok" })),
    ).not.toThrow(TypeError);
    expect(() =>
      planWeekUntyped(t, standardStateFor({ ...t, status: "ok" }, MON)),
    ).toThrow(PlannerInputError);
    expect(() => standardStateFor(t, MON)).toThrow(PlannerInputError);
  });

  test("B27c: a marathon gives no template, so no week", () => {
    const t = planTemplate(
      withRun({}, { goal: "half_marathon", race_distance_km: 42.2 }),
      "rebuild",
      CATALOG,
    );
    expect(t.status).toBe("conflict");
    expect(() =>
      planWeekUntyped(t, standardStateFor({ ...t, status: "ok" }, MON)),
    ).toThrow(PlannerInputError);
  });

  test("week_start_local must be a Monday and a local date", () => {
    const t = template(p0());
    expect(() =>
      planWeek(t, { ...stateOf(t), week_start_local: "2026-12-08" }, p0()),
    ).toThrow(PlannerInputError);
    expect(() =>
      planWeek(t, { ...stateOf(t), week_start_local: "2026-02-30" }, p0()),
    ).toThrow(PlannerInputError);
    expect(() =>
      planWeek(t, { ...stateOf(t), today_local: "2026-12-07T10:00:00Z" }, p0()),
    ).toThrow(PlannerInputError);
  });

  test("a race in reach needs the profile with the distance (fail closed)", () => {
    const t = template(B27);
    expect(() => planWeekUntyped(t, stateOf(t, { days_to_race: 6 }))).toThrow(
      PlannerInputError,
    );
  });
});

describe("standardStateFor (Festlegungen zu 4.3 Nr. 2)", () => {
  test("fixed values", () => {
    const t = template(B27);
    const s = standardStateFor(t, "2026-12-10");
    expect(s).toMatchObject({
      week_start_local: MON,
      today_local: MON,
      plan_start_date: "2026-11-09",
      completed: { strength: 0, runs: 0, mobility: 0 },
      days_to_race: null,
      days_since_race: null,
      strength_gap_days: null,
      run_gap_days: null,
      run_block_start_date: null,
      run_build_week: 1,
      leg_block_week: 3,
      plyo_block_week: null,
      lighter_week: null,
    });
  });

  test("the standard week is the same for every day the plan starts", () => {
    for (const profile of [p0(), B08, B27, runOnly({}, { runs_per_week: 3 })]) {
      const t = template(profile);
      const ref = withoutDates(planWeek(t, standardStateFor(t, MON), profile));
      for (let i = 0; i < 60; i++) {
        const start = addDays("2026-11-02", i);
        const w = planWeek(t, standardStateFor(t, start), profile);
        expect(withoutDates(w), start).toBe(ref);
        expect(w.modifiers).toEqual([]);
        expect(w.days.every((d) => !d.skipped)).toBe(true);
      }
    }
  });

  test("the standard week is the template: no downgrades, minutes and sets as planned", () => {
    for (const profile of [p0(), B08, B27]) {
      const t = template(profile);
      const w = planWeek(t, standardStateFor(t, MON), profile);
      expect(w.max_hard_runs).toBe(t.max_hard_runs);
      expect(w.max_hard_units_week).toBe(t.max_hard_units_week);
      expect(w.leg_sets_week).toBe(t.leg_sets_per_week);
      for (const [g, e] of Object.entries(t.weekly_sets))
        expect(w.weekly_sets_target[g as keyof typeof t.weekly_sets]).toBe(
          e!.target,
        );
      for (const d of w.days) {
        const td = t.days[d.weekday - 1]!;
        expect(d.leg_load).toBe(td.leg_load);
        for (const r of d.runs) {
          const slot = t.runs.find((x) => x.run_slot_id === r.run_slot_id)!;
          expect(r).toMatchObject({
            run_type: slot.run_type,
            minutes: slot.minutes_max,
            downgraded: false,
          });
        }
      }
      expect(w.planned_load_au).toBeGreaterThan(0);
    }
  });
});

describe("P25: planWeek keeps the shape", () => {
  test("weekday, kind and units stay; only downgrades", () => {
    const t = template(B27);
    const ref = shapeOf(planWeek(t, standardStateFor(t, MON), B27));
    const states: Array<Partial<PlannerState>> = [
      { run_build_week: 4 },
      { lighter_week: "strength" },
      { lighter_week: "overload" },
      { strength_gap_days: 20 },
      { run_gap_days: 20 },
      { days_since_race: 2, last_race_distance: "10k" },
      { days_to_race: 13 },
    ];
    for (const over of states) {
      const w = planWeek(t, stateOf(t, over), B27);
      // W2-09b (B-04): a taper week with running priority keeps one strength
      // unit; the dropped day says so in the notices.
      const dropped = droppedDays(w);
      const shape = shapeOf(w).filter(
        (_, i) => !dropped.dates.has(w.days[i]!.date_local),
      );
      expect(shape, JSON.stringify(over)).toEqual(
        ref.filter((_, i) => !dropped.dates.has(w.days[i]!.date_local)),
      );
    }
  });

  test("Abnahme: the reference load does not depend on deload or taper", () => {
    const t = template(B27);
    const reference = planWeek(
      t,
      standardStateFor(t, MON),
      B27,
    ).planned_load_au;
    for (const over of [
      { run_build_week: 4 },
      { lighter_week: "strength" as const },
      { days_to_race: 6 },
    ]) {
      const w = planWeek(t, stateOf(t, over), B27);
      expect(w.planned_load_au!).toBeLessThan(reference!);
      expect(
        planWeek(t, standardStateFor(t, addDays(MON, 3)), B27).planned_load_au,
      ).toBe(reference);
    }
  });
});

describe("P26, B37, G-19: the partial first week", () => {
  test("B37: start on Thursday, no unit before the start, nothing made up", () => {
    const t = template(p0());
    const w = planWeek(t, stateOf(t, { plan_start_date: "2026-12-10" }), p0());
    expect(w.modifiers).toContain("partial_week");
    for (const d of w.days) {
      const before = d.date_local < "2026-12-10";
      expect(d.skipped).toBe(before);
      if (before) expect(units(d)).toBe(0);
      else
        expect(units(d)).toBe(
          planWeek(t, standardStateFor(t, MON), p0()).days[d.weekday - 1]!
            .strength !== null
            ? 1
            : 0,
        );
    }
  });

  test("days before today are skipped too", () => {
    const t = template(p0());
    const w = planWeek(t, stateOf(t, { today_local: "2026-12-09" }), p0());
    expect(w.days.filter((d) => d.skipped).map((d) => d.weekday)).toEqual([
      1, 2,
    ]);
  });

  test("G-19: exactly half of the units counts as week 1, less does not", () => {
    // Visible through the start bonus RIR +1 of weeks 1–2 (R-F35-05).
    const profile = p0({ days_per_week: 4 });
    const t = template(profile);
    const perDay = t.days.map(
      (d) =>
        (d.session_key ? 1 : 0) +
        d.run_slot_ids.length +
        d.cardio_slot_ids.length,
    );
    const total = perDay.reduce((a, b) => a + b, 0);
    const from = (i: number) => perDay.slice(i).reduce((a, b) => a + b, 0);
    const half = [1, 2, 3, 4, 5, 6].find((i) => from(i) * 2 === total);
    const less = [1, 2, 3, 4, 5, 6].find(
      (i) => from(i) * 2 < total && from(i) > 0,
    );
    expect(half).toBeDefined();
    expect(less).toBeDefined();
    const std = rirs(planWeek(t, standardStateFor(t, MON), profile));
    // Plan start in the week of 2026-11-23; 2026-12-07 is week 3 or week 2.
    const at = (i: number) =>
      rirs(
        planWeek(
          t,
          stateOf(t, { plan_start_date: addDays("2026-11-23", i) }),
          profile,
        ),
      );
    expect(at(half!)).toEqual(std);
    expect(at(less!)).not.toEqual(std);
  });
});

describe("B08: strength beginner, experienced runner, 10 km", () => {
  test("weeks 1–4 without a heavy day, from week 5 the heavy day", () => {
    const t = template(B08H);
    expect(t.days.some((d) => d.leg_load === "heavy")).toBe(true);
    for (const n of [1, 2, 3, 4]) {
      const w = planWeek(t, stateOf(t, {}, n), B08H);
      expect(
        w.days.some((d) => d.leg_load === "heavy"),
        `week ${n}`,
      ).toBe(false);
      // W2-09a (OR-52 d): the week's leg sets follow the slots (fb_a 3 + 2,
      // runner_strength 2 = 7, was 6) and stay inside the legs window.
      // W2-09b (B-02, B-12, R-F24-01): weeks 1–2 are ramp weeks with 2 sets
      // per exercise. Since 23.12.2026 the strength for running adds leg
      // places, so the count follows them: two sets per exercise in the ramp,
      // and at most five leg sets on the heavy day that is light until week 5.
      const expected = t.sessions.reduce((week, s) => {
        const day = s.slots
          .filter((x) => LEG_SLOT_PATTERNS.has(x.pattern))
          .reduce(
            (sum, x) =>
              sum + (n <= 2 ? Math.min(2, x.sets_target) : x.sets_target),
            0,
          );
        return week + Math.min(LEG_DAY_CAP_LIGHT, day);
      }, 0);
      expect(w.leg_sets_week).toBe(expected);
      // They may lie the sets taken off below the window.
      expect(w.leg_sets_week!).toBeGreaterThanOrEqual(
        t.weekly_sets.legs!.allowed_min - (t.leg_sets_per_week! - expected),
      );
      expect(w.leg_sets_week!).toBeLessThanOrEqual(
        t.weekly_sets.legs!.allowed_max,
      );
      expect(w.max_hard_units_week).toBe(2);
      // One easy run only: no hard run, and the heavy day is still lowered.
      expect(w.hard_units_planned).toBe(0);
    }
    const w5 = planWeek(t, stateOf(t, {}, 5), B08H);
    expect(w5.days.some((d) => d.leg_load === "heavy")).toBe(true);
    expect(w5.hard_units_planned).toBe(1);
    expect(w5.max_hard_runs).toBe(0);
  });

  test("a lowered day keeps at most 5 leg sets with RIR >= 3 on its leg slots", () => {
    const t = template(B08H);
    const w = planWeek(t, stateOf(t, {}, 1), B08H);
    const legPatterns = [
      "squat",
      "hinge",
      "hip_extension",
      "knee_flexion",
      "knee_extension",
      "isolation_lower",
      "plyo",
    ];
    const lowered = w.days.filter(
      (d) => t.days[d.weekday - 1]!.leg_load === "heavy",
    );
    expect(lowered.length).toBeGreaterThan(0);
    for (const day of lowered) {
      expect(day.leg_load).toBe("light");
      const session = t.sessions.find(
        (s) => s.session_key === day.strength!.session_key,
      )!;
      const legSlots = day.strength!.slots.filter((s) =>
        legPatterns.includes(
          session.slots.find((x) => x.slot_id === s.slot_id)!.pattern,
        ),
      );
      expect(
        legSlots.reduce((n, s) => n + s.sets_target, 0),
      ).toBeLessThanOrEqual(5);
      for (const s of legSlots)
        if (s.target_rir !== null)
          expect(s.target_rir).toBeGreaterThanOrEqual(3);
    }
  });
});

describe("B20 / F71: strength after a pause", () => {
  const t = template(p0());
  const std = planWeek(t, standardStateFor(t, MON), p0());
  const gap = (days: number, profile = p0()) =>
    planWeek(t, stateOf(t, { strength_gap_days: days }), profile);

  test("OR-111 (changed 05.12.2026): the setup answer on the last training no longer lowers an experienced person, only a measured gap does", () => {
    const profile = p0({
      strength_level: "advanced",
      strength_last_training: "3to12m",
    });
    const w = planWeek(t, stateOf(t, { strength_gap_days: null }, 1), profile);
    expect(w.modifiers).not.toContain("reentry_strength");
    expect(setsOf(w)).toEqual(setsOf(std));
  });

  test("40 days: sets at the lower range bound, RIR 3", () => {
    const w = gap(40);
    expect(w.modifiers).toContain("reentry_strength");
    for (const [g, e] of Object.entries(t.weekly_sets))
      if (!g.startsWith("legs"))
        // Whole sets and the half credits of lowered leg slots (a hinge
        // trains the back) leave up to two sets below the bound.
        expect(
          Math.abs(
            w.weekly_sets_target[g as "chest"]! -
              Math.min(e!.target, e!.range_min),
          ),
          g,
        ).toBeLessThanOrEqual(2);
    expect(Math.min(...rirs(w))).toBeGreaterThanOrEqual(3);
  });

  test("boundaries 7 | 8 | 14 | 15 | 28 | 29 | 90 | 91 | 180 | 181", () => {
    expect(withoutDates(gap(7))).toBe(withoutDates(std));
    for (const d of [8, 14]) {
      const w = gap(d);
      expect(setsOf(w)).toEqual(setsOf(std));
      const first = w.days.find((x) => x.strength)!.strength!.slots;
      const ref = std.days.find((x) => x.strength)!.strength!.slots;
      expect(first[0]!.target_rir).toBe(Math.min(4, ref[0]!.target_rir! + 1));
    }
    for (const d of [15, 28]) {
      const w = gap(d);
      expect(setsOf(w).reduce((a, b) => a + b)).toBeLessThan(
        setsOf(std).reduce((a, b) => a + b),
      );
      expect(w.max_hard_units_week).toBe(
        Math.max(1, t.max_hard_units_week - 1),
      );
    }
    for (const d of [29, 90])
      expect(Math.min(...rirs(gap(d)))).toBeGreaterThanOrEqual(3);
    // W2-09b (B-11): stage 4 takes the beginner start of the F19 row, stage 5
    // (a ramp) the beginner minimum; 2 sets per exercise in stage 5.
    const row = WEEKLY_SET_RANGES[p0().primary_goal].beginner;
    for (const d of [91, 180]) {
      const w = gap(d);
      expect(w.weekly_sets_target.chest).toBe(
        Math.min(t.weekly_sets.chest!.target, row.start),
      );
    }
    const five = gap(181);
    expect(five.modifiers).toContain("ramp");
    // W2-09c (OR-54 Nr. 1): T is what the 2 sets per exercise give, never
    // above the template (was T = 6 over 4 planned sets).
    expect(five.weekly_sets_target.chest).toBe(
      Math.round(groupSetsOfWeek(t, five, "chest")),
    );
    // (the upper day has two chest presses now, so 2 sets per exercise may
    // exceed the beginner minimum, never the template).
    expect(five.weekly_sets_target.chest!).toBeLessThanOrEqual(
      t.weekly_sets.chest!.target,
    );
    expect(Math.max(...setsOf(five))).toBeLessThanOrEqual(2);
  });
});

describe("B25 / R-F74-04: from 65", () => {
  test("age alone is no ramp any more: 65 and 64 plan the same (05.12.2026)", () => {
    const old = p0({ age_years: 65 });
    const young = p0({ age_years: 64 });
    const t = template(old);
    expect(JSON.stringify(template(young).days)).toBe(JSON.stringify(t.days));
    for (const n of [1, 3]) {
      expect(planWeek(t, stateOf(t, {}, n), old).modifiers).not.toContain(
        "ramp",
      );
      expect(planWeek(t, stateOf(t, {}, n), young).modifiers).not.toContain(
        "ramp",
      );
    }
  });

  test("a pause of 10 days is the same at 66 and at 64: the age no longer makes the stage stricter", () => {
    const t = template(p0());
    const at = (age: number) =>
      planWeek(
        t,
        stateOf(t, { strength_gap_days: 10 }),
        p0({ age_years: age }),
      );
    const std = setsOf(planWeek(t, standardStateFor(t, MON), p0()));
    expect(setsOf(at(64))).toEqual(std);
    expect(setsOf(at(66))).toEqual(std);
  });
});

describe("B26 / F44, F46, F96: run beginner and re-entry", () => {
  const beginner = runOnly(
    { days_per_week: 3 },
    { runs_per_week: 3, run_level: "beginner" },
  );

  test("G-8: day 0–27 after the block start locked, day 28 free", () => {
    const t = template(beginner);
    const hard = t.runs.find((r) => r.counts_as_hard)!;
    expect(hard).toBeDefined();
    const hardDate = addDays(MON, hard.weekday! - 1);
    const at = (dayIndex: number) =>
      planWeek(
        t,
        stateOf(t, { run_block_start_date: addDays(hardDate, -dayIndex) }),
        beginner,
      );
    const locked = at(27);
    expect(hardRuns(locked)).toHaveLength(0);
    expect(locked.modifiers).toContain("first_28_days");
    expect(locked.days.flatMap((d) => d.runs).some((r) => r.downgraded)).toBe(
      true,
    );
    expect(hardRuns(at(28))).toHaveLength(1);
  });

  test("run-walk beginner (B26 week): no hard run", () => {
    const rw = runOnly(
      { days_per_week: 3 },
      { runs_per_week: 3, run_level: "beginner", run_gap: "gt12m" },
    );
    const { w } = week(rw);
    expect(w.max_hard_runs).toBe(0);
    expect(w.modifiers).toContain("run_walk");
  });

  test("re-entry: 60 days run-walk even when advanced; 20 days beginner 65 %, no hard; 30 days beginner run-walk", () => {
    const adv = runOnly(
      { days_per_week: 4 },
      { runs_per_week: 4, run_level: "advanced" },
    );
    const a = week(adv, { run_gap_days: 60 }).w;
    expect(
      a.days.flatMap((d) => d.runs).every((r) => r.run_type === "run_walk"),
    ).toBe(true);
    expect(a.max_hard_runs).toBe(0);
    const { t, w } = week(beginner, { run_gap_days: 20 });
    expect(w.max_hard_runs).toBe(0);
    expect(hardRuns(w)).toHaveLength(0);
    expect(w.modifiers).toContain("reentry_run");
    const std = planWeek(t, standardStateFor(t, MON), beginner);
    expect(runMinutes(w)).toBeLessThan(runMinutes(std));
    const b30 = week(beginner, { run_gap_days: 30 }).w;
    expect(
      b30.days.flatMap((d) => d.runs).every((r) => r.run_type === "run_walk"),
    ).toBe(true);
    const b8 = week(beginner, { run_gap_days: 8 }).w;
    expect(hardRuns(b8)).toHaveLength(1);
  });
});

describe("B27 / F40, F47, F103: race and taper (G-13)", () => {
  test("B27a / E6 2.13 Gegenprüfung 10 km, race on Sunday", () => {
    const { t, w } = week(B27, { days_to_race: 6 });
    const std = planWeek(t, standardStateFor(t, MON), B27);
    expect(w.modifiers).toContain("taper");
    expect(t.max_hard_units_week).toBe(3);
    expect(w.max_hard_units_week).toBe(2);
    const race = w.days[6]!.runs.find((r) => r.is_race)!;
    expect(race).toMatchObject({ run_type: "test", is_race: true });
    // The race stays outside hard_units_planned.
    expect(w.hard_units_planned).toBeLessThanOrEqual(2);
    expect(w.hard_units_planned).toBe(
      hardRuns(w).length +
        w.days.filter((d) => d.strength && d.leg_load === "heavy").length,
    );
    // Last 2 days only easy, the hard run at least 3 days before.
    for (const d of w.days.slice(4, 6))
      expect(d.runs.every((r) => !r.counts_as_hard && !r.long)).toBe(true);
    // Last heavy at least 5 days before the race (Mon, Tue at most).
    for (const d of w.days.slice(2)) expect(d.leg_load).not.toBe("heavy");
    // Volume ≈ 0.55 × usual (±10 %), at least 80 % of the runs (race counts).
    // W2-09b (K1): X−1 is 15–20 min, so the usual is E5's week before (150
    // min); against the template (161 min) the week lands at 0.48.
    const ratio = runMinutes(w) / 150;
    expect(ratio).toBeGreaterThan(0.55 * 0.9);
    expect(ratio).toBeLessThan(0.55 * 1.1);
    expect(w.days.flatMap((d) => d.runs).length).toBeGreaterThanOrEqual(
      Math.ceil(0.8 * std.days.flatMap((d) => d.runs).length),
    );
    // Strength × 0.6, legs × 0.5 (not 0.6 × 0.5).
    // The heavy day lies after the lock, so the taper week keeps only the
    // light leg sets: never more than the halved template.
    expect(w.leg_sets_week!).toBeLessThanOrEqual(
      Math.max(3, Math.round(t.leg_sets_per_week! * 0.5)),
    );
    // W2-09c (OR-54 Nr. 1): T × 0.6 on the units the week keeps (race day,
    // X−1 and B-04 drop two of three), so T is the slots that remain.
    const chestT = w.weekly_sets_target.chest!;
    expect(chestT).toBe(Math.round(groupSetsOfWeek(t, w, "chest")));
    expect(chestT).toBeLessThanOrEqual(
      Math.round(t.weekly_sets.chest!.target * 0.6),
    );
  });

  // W2-09b (B-05): the window is day by day. A week tapers when it holds the
  // race or at least TAPER_WEEK_MIN_DAYS (4) window days; the run factor acts
  // only on window days. Was: "Sunday at X−10 tapers" (taper up to 6 days early).
  test("10 km taper window of 10 days: four window days taper the week, one does not (B-05)", () => {
    const std = planWeek(
      template(B27),
      standardStateFor(template(B27), MON),
      B27,
    );
    const one = week(B27, { days_to_race: 16 }).w;
    expect(one.modifiers).not.toContain("taper");
    expect(runMinutes(one)).toBe(runMinutes(std));
    const { w } = week(B27, { days_to_race: 13 });
    expect(w.modifiers).toContain("taper");
    // Mon–Wed lie before the window (X−13 … X−11) and keep their minutes.
    for (const i of [0, 1, 2])
      expect(w.days[i]!.runs.map((r) => r.minutes)).toEqual(
        std.days[i]!.runs.map((r) => r.minutes),
      );
    expect(w.days.flatMap((d) => d.runs).some((r) => r.is_race)).toBe(false);
  });

  test("half marathon: race week × 0.5, week before × 0.7", () => {
    const hm = withRun(
      { primary_goal: "endurance_running", days_per_week: 5 },
      {
        goal: "half_marathon",
        race_distance_km: 21.1,
        runs_per_week: 4,
        longest_run_4w_min: 90,
        base_minutes_per_week: 200,
      },
    );
    const t = template(hm);
    const std = runMinutes(planWeek(t, standardStateFor(t, MON), hm));
    const last = runMinutes(planWeek(t, stateOf(t, { days_to_race: 6 }), hm));
    const before = runMinutes(
      planWeek(t, stateOf(t, { days_to_race: 13 }), hm),
    );
    expect(last).toBeLessThan(before);
    expect(before / std).toBeLessThanOrEqual(0.7 + 0.1);
  });

  test("B27b: week after a 10 km race on Sunday", () => {
    const { t, w } = week(B27, {
      days_since_race: 1,
      last_race_distance: "10k",
    });
    expect(w.modifiers).toContain("post_race");
    // Locked X+1 … X+5 = Mon … Fri: no hard run, no heavy.
    for (const d of w.days.slice(0, 5)) {
      expect(d.runs.every((r) => !r.counts_as_hard)).toBe(true);
      expect(d.leg_load).not.toBe("heavy");
    }
    const first = w.days.flatMap((d) => d.runs)[0]!;
    expect(first.minutes).toBeLessThanOrEqual(30);
    expect(first.counts_as_hard).toBe(false);
    expect(runMinutes(w)).toBeLessThan(
      runMinutes(planWeek(t, standardStateFor(t, MON), B27)),
    );
  });

  test("B27b: 5 km locks 3 days (heavy again on X+4), 10 km 5, half marathon 7", () => {
    const t = template(B27H);
    const heavyDay = t.days.findIndex((d) => d.leg_load === "heavy");
    // Race so that the heavy day is X+4.
    const since = 4 - heavyDay;
    const five = week(B27H, {
      days_since_race: since,
      last_race_distance: "5k",
    }).w;
    expect(five.days[heavyDay]!.leg_load).toBe("heavy");
    const ten = week(B27H, {
      days_since_race: since,
      last_race_distance: "10k",
    }).w;
    expect(ten.days[heavyDay]!.leg_load).not.toBe("heavy");
    const half = week(B27H, {
      days_since_race: 1,
      last_race_distance: "half_marathon",
    }).w;
    expect(hardRuns(half)).toHaveLength(0);
    expect(half.days.some((d) => d.leg_load === "heavy")).toBe(false);
  });

  test("B27d: no heavy legs on the day before the race", () => {
    const { w } = week(B27, { days_to_race: 2 });
    expect(w.days[1]!.leg_load).not.toBe("heavy");
    expect(w.days[2]!.runs.some((r) => r.is_race)).toBe(true);
  });
});

describe("E6 2.13: lighter weeks are not multiplied", () => {
  const t = template(B27);
  const std = planWeek(t, standardStateFor(t, MON), B27);

  test("run deload 3:1: runs × 0.75, legs × 0.7, one hard unit less", () => {
    const w = planWeek(t, stateOf(t, { run_build_week: 4 }), B27);
    expect(w.modifiers).toEqual(["run_deload"]);
    expect(w.leg_sets_week).toBe(
      Math.max(3, Math.round(std.leg_sets_week! * 0.7)),
    );
    expect(w.max_hard_units_week).toBe(std.max_hard_units_week - 1);
    expect(runMinutes(w)).toBeLessThan(runMinutes(std));
  });

  test("lighter strength week with run deload: legs × 0.5, not 0.35", () => {
    const w = planWeek(
      t,
      stateOf(t, { run_build_week: 4, lighter_week: "strength" }),
      B27,
    );
    expect(w.leg_sets_week).toBe(
      Math.max(3, Math.round(std.leg_sets_week! * 0.5)),
    );
    expect(w.max_hard_units_week).toBe(std.max_hard_units_week - 1);
    expect(Math.max(...rirs(w))).toBeLessThanOrEqual(PLANNER_TARGET_RIR_MAX);
  });

  test("overload week: no hard run, no heavy, runs × 0.75", () => {
    const w = planWeek(t, stateOf(t, { lighter_week: "overload" }), B27);
    expect(w.modifiers).toEqual(["lighter_overload"]);
    expect(w.max_hard_runs).toBe(0);
    expect(w.hard_units_planned).toBe(0);
    expect(w.days.some((d) => d.leg_load === "heavy")).toBe(false);
  });

  test("U-a-7: leg sets in a modified week at least 3", () => {
    const small = withRun(
      { days_per_week: 3, primary_goal: "general_fitness" },
      { runs_per_week: 2 },
    );
    const tt = template(small);
    const w = planWeek(tt, stateOf(tt, { lighter_week: "strength" }), small);
    if (tt.leg_sets_per_week !== null && tt.leg_sets_per_week >= 3)
      expect(w.leg_sets_week).toBeGreaterThanOrEqual(3);
  });
});

describe("F109: inactive start", () => {
  test("no hard run or hard cardio in the first 4 weeks", () => {
    const p = withRun({ inactive_3m: true }, { runs_per_week: 4 });
    const t = template(p);
    for (const n of [1, 4]) {
      const w = planWeek(t, stateOf(t, {}, n), p);
      expect(w.modifiers).toContain("inactive_start");
      expect(w.max_hard_runs).toBe(0);
      expect(hardRuns(w)).toHaveLength(0);
    }
    expect(planWeek(t, stateOf(t, {}, 5), p).modifiers).not.toContain(
      "inactive_start",
    );
  });
});

/* ---------------------------------------------------------------- property test */

const SEED = 20261204;
const pick = <T>(rng: () => number, values: readonly T[]): T =>
  values[Math.floor(rng() * values.length)]!;

function randomProfile(rng: () => number): PlannerProfile {
  const running = rng() < 0.6;
  const race = running && rng() < 0.5;
  return withRun(
    {
      modules: { ...MODULES, running },
      primary_goal: pick(rng, [
        "muscle_gain",
        "strength",
        "fat_loss",
        "general_fitness",
        "endurance_running",
      ] as const),
      strength_level: pick(rng, [
        "beginner",
        "intermediate",
        "advanced",
        null,
      ] as const),
      days_per_week: pick(rng, [2, 3, 4, 5, 6]),
      session_minutes: pick(rng, [30, 45, 60, 75, 90]),
      run_placement: running
        ? pick(rng, ["split", "combine", "extra"] as const)
        : null,
      age_years: pick(rng, [null, 30, 66]),
      inactive_3m: pick(rng, [false, true, null]),
      job: pick(rng, ["sitting", "physical", null] as const),
      ...(running ? {} : { run: null }),
    },
    {
      goal: race
        ? pick(rng, ["5k", "10k", "half_marathon"] as const)
        : "fitness",
      race_distance_km: race ? pick(rng, [5, 10, 21.1]) : null,
      runs_per_week: 1 + Math.floor(rng() * 5),
      run_level: pick(rng, ["beginner", "intermediate", "advanced"] as const),
      longest_run_4w_min: pick(rng, [30, 45, 60, 90]),
    },
  );
}

function randomState(
  rng: () => number,
  t: WeekTemplate,
  race: boolean,
): PlannerState {
  const base = standardStateFor(t, MON);
  return {
    ...base,
    plan_start_date: addDays(MON, Math.floor(rng() * 50) - 40),
    today_local: addDays(MON, Math.floor(rng() * 9) - 2),
    days_to_race: race && rng() < 0.6 ? Math.floor(rng() * 20) : null,
    days_since_race: rng() < 0.15 ? Math.floor(rng() * 8) : null,
    last_race_distance: pick(rng, [
      "5k",
      "10k",
      "half_marathon",
      null,
    ] as const),
    strength_gap_days: rng() < 0.2 ? Math.floor(rng() * 200) : null,
    run_gap_days: rng() < 0.2 ? Math.floor(rng() * 70) : null,
    run_block_start_date:
      rng() < 0.3 ? addDays(MON, -Math.floor(rng() * 40)) : null,
    run_build_week: pick(rng, [1, 2, 3, 4, null]),
    leg_block_week: pick(rng, [1, 2, 3, 8, null]),
    plyo_block_week: pick(rng, [null, 5, 13]),
    lighter_week: pick(rng, [null, null, "strength", "overload"] as const),
  };
}

describe("property test planTemplate → planWeek (mulberry32(SEED + i × 7919))", () => {
  const CASES = 200;
  test(`${CASES} random profiles and states`, () => {
    let checked = 0;
    for (let i = 0; i < CASES; i++) {
      const seed = SEED + i * 7919;
      const rng = mulberry32(seed);
      const profile = randomProfile(rng);
      const t = planTemplate(profile, "rebuild", CATALOG);
      if (t.status !== "ok") continue;
      const state = randomState(rng, t, profile.run?.race_distance_km != null);
      const where = `case ${i}, seed ${seed}`;
      const w = planWeek(t, state, profile);
      checked++;
      // Deterministic.
      expect(JSON.stringify(planWeek(t, state, profile)), where).toBe(
        JSON.stringify(w),
      );
      const std = planWeek(t, standardStateFor(t, MON), profile);
      // Shape (P25): weekdays, sessions and slots stay; runs only lose to the race.
      expect(
        w.days.map((d) => d.weekday),
        where,
      ).toEqual([1, 2, 3, 4, 5, 6, 7]);
      for (const d of w.days) {
        const ref = std.days[d.weekday - 1]!;
        if (d.skipped) {
          expect(units(d), where).toBe(0);
          continue;
        }
        // W2-09b: race day, X−1, X+1, taper and run-walk cap drop units with a notice.
        const dropped = droppedDays(w);
        if (dropped.all || dropped.dates.has(d.date_local)) continue;
        if (d.runs.some((r) => r.is_race)) {
          expect(d.strength, where).toBeNull();
          continue;
        }
        expect(d.strength?.session_key ?? null, where).toBe(
          ref.strength?.session_key ?? null,
        );
        expect(d.strength?.slots.map((s) => s.slot_id) ?? [], where).toEqual(
          ref.strength?.slots.map((s) => s.slot_id) ?? [],
        );
        if (!d.runs.some((r) => r.is_race))
          expect(
            d.runs.map((r) => r.run_slot_id),
            where,
          ).toEqual(ref.runs.map((r) => r.run_slot_id));
        // Only downgrades: never harder than the standard.
        // (week 1 of a strength beginner is lighter than the template)
        if (t.days[d.weekday - 1]!.leg_load !== "heavy")
          expect(d.leg_load, where).not.toBe("heavy");
        for (const r of d.runs.filter((x) => !x.is_race)) {
          const s = ref.runs.find((x) => x.run_slot_id === r.run_slot_id)!;
          if (!s.counts_as_hard) expect(r.counts_as_hard, where).toBe(false);
          expect(r.minutes, where).toBeLessThanOrEqual(Math.max(s.minutes, 60));
        }
      }
      // No unit before plan_start_date.
      for (const d of w.days)
        if (d.date_local < state.plan_start_date)
          expect(d.skipped, where).toBe(true);
      // RIR never above 4.
      for (const r of rirs(w)) {
        expect(r, where).toBeLessThanOrEqual(PLANNER_TARGET_RIR_MAX);
        expect(r, where).toBeGreaterThanOrEqual(0);
      }
      // Hard runs and units within the week limits; the race outside the count.
      expect(hardRuns(w).length, where).toBeLessThanOrEqual(w.max_hard_runs);
      expect(w.hard_units_planned, where).toBeLessThanOrEqual(
        Math.max(w.max_hard_units_week, 0),
      );
      const counted =
        hardRuns(w).length +
        w.days
          .filter((d) => !d.skipped)
          .flatMap((d) => d.cardio)
          .filter((c) => c.intensity === "hard").length +
        w.days.filter((d) => !d.skipped && d.strength && d.leg_load === "heavy")
          .length;
      expect(w.hard_units_planned, where).toBe(counted);
      // Weekly T never above the template T; leg sets never above the standard.
      for (const [g, v] of Object.entries(w.weekly_sets_target))
        expect(v, where).toBeLessThanOrEqual(
          t.weekly_sets[g as "chest"]!.target,
        );
      if (w.leg_sets_week !== null && t.leg_sets_per_week !== null)
        expect(w.leg_sets_week, where).toBeLessThanOrEqual(t.leg_sets_per_week);
      expect(w.planned_load_au, where).not.toBeNull();
    }
    expect(checked).toBeGreaterThan(CASES / 2);
  });
});
