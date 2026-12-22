import { describe, expect, test } from "vitest";
import {
  CARDIO_SESSION_MIN,
  COMBINE_RUN_RANGE_MIN,
  COMBINE_RUN_WISH_MAX_MIN,
  EASY_AFTER_HEAVY_MAX_MIN,
  EASY_SHARE_MIN,
  STRENGTH_PRIORITY_RUN_MIN_WEEK_HINT,
} from "../src/analytics/planner/constants";
import {
  cardioModalityFor,
  cardioTarget,
  cardioTargetForWeek,
  combineMinutes,
  countedRunMinutes,
  hardUnitsOf,
  hasLongRun,
  longRunBudget,
  longShareMax,
  needsRunWalk,
  noConsecutiveDays,
  planTemplateCardio,
  planTemplateRuns,
  racePhaseOf,
  raceSlot,
  round5,
  runWalkMinutes,
  singleRunCap,
  taperMinRuns,
  taperWeek,
  weekVolumeCap,
  type RaceDistance,
  type RunPhase,
  type TemplateCardioInput,
  type TemplateRuns,
  type TemplateRunsInput,
} from "../src/analytics/planner/template-runs";
import type {
  BodyArea,
  Level,
  Place,
  PrimaryGoal,
  Priority,
  RunGoal,
  RunPlacement,
} from "../src/analytics/planner/types";
import { mulberry32 } from "./analytics-running-week-helpers";

/** E5 P0 with running on: intermediate runner, 60 min, split, HM in base phase. */
const RUNS: TemplateRunsInput = {
  runs: 3,
  run_placement: "split",
  priority: "running",
  run_level: "intermediate",
  run_goal: "half_marathon",
  race_distance: "half_marathon",
  phase: "base",
  session_minutes: 60,
  long_run_minutes_max: null,
  long_run_minutes_firm: null,
  longest_run_min: 60,
  base_minutes_per_week: null,
  run_walk: false,
};

const FITNESS: TemplateRunsInput = {
  ...RUNS,
  run_goal: "fitness",
  race_distance: null,
  phase: "none",
  longest_run_min: 45,
};

const CARDIO: TemplateCardioInput = {
  primary_goal: "fat_loss",
  secondary_goals: [],
  low_activity_start: false,
  cardio_finisher_wanted: null,
  session_minutes: 45,
  strength_sessions: 2,
  strength_days: 2,
  days_per_week: 4,
  run_placement: "split",
  place: "gym",
  protect_areas: [],
  allow_hard_cardio: false,
};

const types = (r: TemplateRuns) => r.runs.map((s) => s.run_type);
const longOf = (r: TemplateRuns) => r.runs.find((s) => s.long);

describe("small rules", () => {
  test("round5 rounds half up", () => {
    expect([round5(22.5), round5(27), round5(36), round5(18)]).toEqual([
      25, 25, 35, 20,
    ]);
  });

  test("single run cap, E5 1.6: 60 → 66, 20 → 23, 150 → 165 (G-16)", () => {
    expect(singleRunCap(60)).toBe(66);
    expect(singleRunCap(20)).toBe(23);
    expect(singleRunCap(150)).toBe(165);
    expect(singleRunCap(45)).toBe(49);
    // U-a-31: no run in 30 days or unknown → no formula.
    expect(singleRunCap(0)).toBeNull();
    expect(singleRunCap(null)).toBeNull();
  });

  test("weekly volume, E5 1.6: +10 %, below 90 min +20 % and at most +15 (U-a-32)", () => {
    expect(weekVolumeCap(100)).toBe(110);
    expect(weekVolumeCap(90)).toBe(99);
    expect(weekVolumeCap(60)).toBe(72);
    expect(weekVolumeCap(80)).toBe(95);
    expect(weekVolumeCap(null)).toBeNull();
  });

  test("combine after PB-05: 90 → 25 + 60, 120 → 30 + 85, 60 → 20 + 35", () => {
    expect(combineMinutes(90)).toEqual({ run_min: 25, strength_min: 60 });
    expect(combineMinutes(120)).toEqual({ run_min: 30, strength_min: 85 });
    expect(combineMinutes(60)).toEqual({ run_min: 20, strength_min: 35 });
    expect(combineMinutes(150).run_min).toBe(COMBINE_RUN_RANGE_MIN[1]);
  });

  test("combine, E5 1.6: 30 standard, 45 on wish, never 46; within the single run cap (G-9)", () => {
    expect(combineMinutes(120).run_min).toBe(30);
    expect(combineMinutes(120, 45).run_min).toBe(45);
    expect(combineMinutes(120, 46).run_min).toBe(COMBINE_RUN_WISH_MAX_MIN);
    expect(combineMinutes(90, 45)).toEqual({ run_min: 45, strength_min: 40 });
    expect(combineMinutes(120, 45, 33).run_min).toBe(33);
    expect(combineMinutes(90, 10).run_min).toBe(25);
  });

  test("long run from 3 runs, half marathon from 2 (R-F48-07)", () => {
    expect(hasLongRun(2, null)).toBe(false);
    expect(hasLongRun(2, "10k")).toBe(false);
    expect(hasLongRun(2, "half_marathon")).toBe(true);
    expect(hasLongRun(3, null)).toBe(true);
    expect([2, 3, 4, 5, 6].map((n) => longShareMax(n))).toEqual([
      0.5, 0.4, 0.35, 0.3, 0.3,
    ]);
    // Two runs, experienced: the tolerance of F80 on top.
    expect(longShareMax(2, "advanced")).toBeCloseTo(0.575);
    expect(longShareMax(2, "beginner")).toBe(0.5);
  });

  test("long run budget: limit, else max(session_minutes, 90) (U-b-5, R-F101-02)", () => {
    expect(longRunBudget(60, null)).toBe(90);
    expect(longRunBudget(120, null)).toBe(120);
    expect(longRunBudget(60, 75)).toBe(75);
  });

  test("run-walk triggers (R-F96-01, B26)", () => {
    const b = { run_level: "beginner" as Level, pause_days: null, wish: false };
    expect(needsRunWalk({ ...b, ran_last_3m: false })).toBe(true);
    expect(needsRunWalk({ ...b, ran_last_3m: null })).toBe(true);
    expect(needsRunWalk({ ...b, ran_last_3m: true })).toBe(false);
    expect(needsRunWalk({ ...b, ran_last_3m: true, pause_days: 30 })).toBe(
      true,
    );
    expect(needsRunWalk({ ...b, ran_last_3m: true, pause_days: 20 })).toBe(
      false,
    );
    const adv = { ...b, run_level: "advanced" as Level, ran_last_3m: true };
    expect(needsRunWalk({ ...adv, pause_days: 60 })).toBe(true);
    expect(needsRunWalk({ ...adv, pause_days: 56 })).toBe(false);
    expect(needsRunWalk({ ...adv, wish: true })).toBe(true);
  });

  test("race phase from the days to the race (F47)", () => {
    expect(racePhaseOf(null, 40)).toBe("none");
    expect(racePhaseOf("10k", 98)).toBe("base");
    expect(racePhaseOf("10k", 52)).toBe("build");
    expect(racePhaseOf("10k", 24)).toBe("peak");
    expect(racePhaseOf("10k", 10)).toBe("taper");
    expect(racePhaseOf("half_marathon", 126)).toBe("base");
  });

  test("taper, E5 1.6: 80 % of the runs is enough, 79 % is not (U-a-33, G-13)", () => {
    expect(taperMinRuns(5)).toBe(4);
    expect(4 / 5).toBeGreaterThanOrEqual(0.8);
    expect(taperMinRuns(4)).toBe(4);
    expect(taperMinRuns(10)).toBe(8);
    expect(taperMinRuns(3)).toBe(3);
    const t = (
      distance: RaceDistance,
      days: number,
      week: number | null = 150,
    ) =>
      taperWeek({
        distance,
        days_to_race: days,
        usual_runs: 4,
        usual_week_min: week,
      })?.factor ?? null;
    expect(t("5k", 7)).toBe(0.6);
    expect(t("5k", 8)).toBeNull();
    expect(t("10k", 6)).toBe(0.55);
    expect(t("half_marathon", 13)).toBe(0.7);
    expect(t("half_marathon", 6)).toBe(0.5);
    expect(t("half_marathon", 13, 80)).toBeNull();
    expect(t("half_marathon", 6, 80)).toBe(0.7);
  });

  test("run-walk days never follow each other, Sunday next to Monday (R-F96-02)", () => {
    expect(noConsecutiveDays([1, 3, 5])).toBe(true);
    expect(noConsecutiveDays([1, 4])).toBe(true);
    expect(noConsecutiveDays([1, 2])).toBe(false);
    expect(noConsecutiveDays([1, 3, 7])).toBe(false);
    expect(noConsecutiveDays([3, 3])).toBe(false);
  });
});

describe("run slots", () => {
  test("B06 half marathon, 3 runs: 1 hard, 1 easy, 1 long; long 66 within the cap", () => {
    const r = planTemplateRuns(RUNS);
    expect(r.max_hard_runs).toBe(1);
    expect(types(r)).toEqual(["tempo", "base", "long"]);
    expect(r.runs.filter((s) => s.counts_as_hard)).toHaveLength(1);
    expect(r.planned_min[longOf(r)!.run_slot_id]).toBe(66);
    // F51: an easy run next to heavy legs may be shortened to 45 by W2-06.
    expect(r.runs[1]!.minutes_min).toBeLessThanOrEqual(
      EASY_AFTER_HEAVY_MAX_MIN,
    );
    expect(r.runs.every((s) => s.weekday === null)).toBe(true);
    expect(r.runs.every((s) => s.placement === "own_day")).toBe(true);
  });

  test("B08 10 km, run level intermediate, 3 runs in the base phase", () => {
    const r = planTemplateRuns({
      ...RUNS,
      run_goal: "10k",
      race_distance: "10k",
      phase: racePhaseOf("10k", 98),
      longest_run_min: 70,
    });
    expect(r.max_hard_runs).toBe(1);
    expect(types(r)).toEqual(["tempo", "base", "long"]);
    expect(r.planned_min[longOf(r)!.run_slot_id]).toBeLessThanOrEqual(77);
  });

  test("B13 half marathon, runner beginner, 2 runs: run-walk, no hard, no long", () => {
    const r = planTemplateRuns({
      ...RUNS,
      runs: 2,
      run_level: "beginner",
      longest_run_min: 0,
      run_walk: true,
    });
    expect(types(r)).toEqual(["run_walk", "run_walk"]);
    expect(r.max_hard_runs).toBe(0);
    expect(longOf(r)).toBeUndefined();
    expect(r.not_adjacent).toEqual(["R1", "R2"]);
  });

  test("B17 fitness, 3 runs: fartlek (moderate), easy, long; no hard next to long is W2-06", () => {
    const r = planTemplateRuns(FITNESS);
    expect(types(r)).toEqual(["fartlek", "base", "long"]);
    expect(r.runs[0]!.intensity_class).toBe("moderate");
    expect(r.runs[0]!.counts_as_hard).toBe(true);
    const hardWork = r.intense_min.R1!;
    expect(hardWork / r.run_minutes_week).toBeLessThanOrEqual(0.15);
  });

  test("B21 HM, longest 60, no limit: long run 66 (60 × 1.1), budget 90", () => {
    const r = planTemplateRuns(RUNS);
    const long = longOf(r)!;
    expect(r.planned_min[long.run_slot_id]).toBe(66);
    expect(long.budget_min).toBe(90);
    expect(r.feasibility_codes).toEqual([]);
  });

  test("B21 with long_run_minutes_max 75: tight (long_run_above_max), never above 75", () => {
    for (const firm of [false, true]) {
      const r = planTemplateRuns({
        ...RUNS,
        longest_run_min: 90,
        long_run_minutes_max: 75,
        long_run_minutes_firm: firm,
      });
      const long = longOf(r)!;
      expect(r.feasibility_codes).toEqual(["long_run_above_max"]);
      expect(long.budget_min).toBe(75);
      expect(long.minutes_max).toBeLessThanOrEqual(75);
      expect(r.planned_min[long.run_slot_id]).toBeLessThanOrEqual(75);
    }
  });

  test("B22 after G-10: fitness, balanced, 2 runs → 1 fartlek + 1 easy; formerly inactive: both easy", () => {
    const input = {
      ...FITNESS,
      runs: 2,
      priority: "balanced" as Priority,
      session_minutes: 45,
    };
    const r = planTemplateRuns(input);
    expect(types(r)).toEqual(["fartlek", "base"]);
    expect(r.max_hard_runs).toBe(1);
    const inactive = planTemplateRuns({ ...input, inactive_first_weeks: true });
    expect(types(inactive)).toEqual(["base", "base"]);
    expect(inactive.max_hard_runs).toBe(0);
  });

  test("B26 runner beginner, first weeks: 3 × run-walk 30 min, max_hard_runs 0", () => {
    const r = planTemplateRuns({
      ...RUNS,
      run_goal: "5k",
      race_distance: "5k",
      run_level: "beginner",
      longest_run_min: 0,
      run_walk: true,
    });
    expect(types(r)).toEqual(["run_walk", "run_walk", "run_walk"]);
    expect(r.max_hard_runs).toBe(0);
    expect(Object.values(r.planned_min)).toEqual([30, 30, 30]);
    expect(r.runs.every((s) => !s.counts_as_hard && !s.long)).toBe(true);
    expect(r.not_adjacent).toEqual(["R1", "R2", "R3"]);
  });

  test("run-walk minutes within the run budget, at least 4 repetitions (U-b-19)", () => {
    expect(runWalkMinutes(60)).toBe(30);
    expect(runWalkMinutes(30)).toBe(30);
    expect(runWalkMinutes(23)).toBe(23);
    expect(runWalkMinutes(20)).toBe(20);
  });

  test("run-walk: the user's number holds, the week keeps the minutes of three (R-F96-02)", () => {
    const week = (runs: number) =>
      planTemplateRuns({ ...RUNS, runs, run_walk: true });
    expect(week(4).runs).toHaveLength(4);
    expect(week(3).runs.map((r) => r.minutes_max)).toEqual([30, 30, 30]);
    expect(week(4).runs.map((r) => r.minutes_max)).toEqual([23, 23, 23, 23]);
    // Never under four repetitions (20 min, U-b-19).
    expect(week(5).runs.map((r) => r.minutes_max)).toEqual([
      20, 20, 20, 20, 20,
    ]);
  });

  test("P9: hard runs min(2, floor(runs/2)) after the caps; 0 in the first 28 days and at re-entry", () => {
    const hard = (patch: Partial<TemplateRunsInput>) =>
      planTemplateRuns({ ...RUNS, ...patch }).max_hard_runs;
    expect(hard({ runs: 1 })).toBe(0);
    expect(hard({ runs: 2 })).toBe(1);
    expect(hard({ runs: 4, phase: "build" })).toBe(2);
    expect(hard({ runs: 4, phase: "base" })).toBe(1);
    expect(hard({ runs: 4, phase: "taper" })).toBe(1);
    expect(hard({ runs: 4, phase: "build", priority: "strength" })).toBe(1);
    expect(hard({ runs: 4, run_goal: "fitness", race_distance: null })).toBe(1);
    const beginner = {
      runs: 3,
      phase: "build" as RunPhase,
      run_level: "beginner" as Level,
    };
    expect(hard({ ...beginner, beginner_days_since_start: 27 })).toBe(0);
    expect(hard({ ...beginner, beginner_days_since_start: 28 })).toBe(1);
    // More runs than advised for a start: the runs stay, all of them easy.
    expect(hard({ ...beginner, runs: 4, beginner_days_since_start: 28 })).toBe(
      0,
    );
    expect(hard({ runs: 4, phase: "build", pause_days: 15 })).toBe(0);
    expect(hard({ runs: 4, phase: "build", pause_days: 14 })).toBe(2);
  });

  test("hard types by phase: build 5k/10k intervals, HM threshold (R-F45-05)", () => {
    const four = { ...RUNS, runs: 4, phase: "build" as RunPhase };
    expect(types(planTemplateRuns(four)).slice(0, 2)).toEqual([
      "threshold_intervals",
      "intervals",
    ]);
    expect(
      types(
        planTemplateRuns({ ...four, run_goal: "5k", race_distance: "5k" }),
      ).slice(0, 2),
    ).toEqual(["intervals", "threshold_intervals"]);
  });

  test("P18 combine: runs easy, after strength, 20–30 min, no hard run, no long run", () => {
    const r = planTemplateRuns({
      ...FITNESS,
      runs: 3,
      priority: "strength",
      run_placement: "combine",
      session_minutes: 90,
    });
    expect(types(r)).toEqual(["base", "base", "base"]);
    expect(r.max_hard_runs).toBe(0);
    expect(r.runs.every((s) => s.placement === "after_strength")).toBe(true);
    expect(Object.values(r.planned_min)).toEqual([25, 25, 25]);
    expect(r.combine_run_min).toBe(25);
    expect(r.combine_strength_min).toBe(60);
    const wish = planTemplateRuns({
      ...FITNESS,
      run_placement: "combine",
      session_minutes: 120,
      combine_run_wish_min: 60,
    });
    expect(wish.combine_run_min).toBe(45);
    expect(wish.combine_strength_min).toBe(70);
  });

  test("experienced: easy runs from 40 minutes, long runs from 60 (Kevin 22.12.2026)", () => {
    for (const priority of ["strength", "balanced", "running"] as const)
      for (const runs of [2, 3])
        for (const session_minutes of [60, 75, 90]) {
          const r = planTemplateRuns({
            ...FITNESS,
            runs,
            priority,
            run_level: "advanced",
            longest_run_min: null,
            base_minutes_per_week: null,
            run_focus: { speed: true, distance: true },
            session_minutes,
          });
          const planned = r.runs.map((x) => r.planned_min[x.run_slot_id]!);
          const label = JSON.stringify([priority, runs, session_minutes]);
          expect(Math.min(...planned), label).toBeGreaterThanOrEqual(40);
          const long = r.runs.find((x) => x.long)!;
          expect(r.planned_min[long.run_slot_id], label).toBeGreaterThanOrEqual(
            runs === 2 ? 60 : 55,
          );
        }
  });

  test("U-a-42: strength priority plans at most 150 run minutes (hint of F54, Kevin 22.12.2026), evenly, never under the type minimum", () => {
    const r = planTemplateRuns({
      ...FITNESS,
      runs: 3,
      priority: "strength",
      longest_run_min: 90,
      session_minutes: 90,
    });
    expect(r.run_minutes_week).toBeLessThanOrEqual(
      STRENGTH_PRIORITY_RUN_MIN_WEEK_HINT,
    );
    expect(r.over_week_limit).toBe(false);
    for (const s of r.runs)
      expect(r.planned_min[s.run_slot_id]).toBeGreaterThanOrEqual(
        s.minutes_min,
      );
    const many = planTemplateRuns({
      ...FITNESS,
      runs: 5,
      priority: "strength",
      longest_run_min: 90,
    });
    expect(many.week_limit_min).toBe(150);
    expect(many.over_week_limit).toBe(many.run_minutes_week > 150);
  });

  test("P16: weekly volume ≤ 1.10 × the week before; above only with every run at its minimum", () => {
    const r = planTemplateRuns({
      ...RUNS,
      runs: 4,
      base_minutes_per_week: 150,
    });
    expect(r.week_limit_min).toBe(165);
    expect(r.over_week_limit).toBe(false);
    expect(r.run_minutes_week).toBeLessThanOrEqual(165);
    const build = planTemplateRuns({
      ...RUNS,
      runs: 4,
      phase: "build",
      base_minutes_per_week: 150,
    });
    expect(build.over_week_limit).toBe(true);
    for (const s of build.runs.filter((x) => !x.long))
      expect(build.planned_min[s.run_slot_id]).toBe(s.minutes_min);
  });

  test("runs have their own budget: normal runs ≤ session_minutes, the long run its own (C3 8.2)", () => {
    const r = planTemplateRuns({
      ...RUNS,
      session_minutes: 30,
      longest_run_min: 90,
    });
    for (const s of r.runs) {
      expect(s.budget_min).toBe(s.long ? 90 : 30);
      expect(r.planned_min[s.run_slot_id]).toBeLessThanOrEqual(s.budget_min);
    }
  });

  test("no running: no slots", () => {
    const r = planTemplateRuns({ ...RUNS, runs: 0 });
    expect(r.runs).toEqual([]);
    expect(r.max_hard_runs).toBe(0);
    expect(r.run_minutes_week).toBe(0);
  });
});

describe("race", () => {
  test("the race counts neither in max_hard_runs nor in hard_units (G-13)", () => {
    const race = raceSlot("10k", "intermediate", 7);
    expect(race.is_race).toBe(true);
    expect(race.counts_as_hard).toBe(false);
    expect(race.leg_demanding).toBe(true);
    expect(race.weekday).toBe(7);
    const r = planTemplateRuns({
      ...RUNS,
      run_goal: "10k",
      race_distance: "10k",
      phase: "taper",
      runs: 4,
    });
    expect(hardUnitsOf([...r.runs, race])).toBe(hardUnitsOf(r.runs));
    expect(hardUnitsOf([...r.runs, race])).toBe(r.max_hard_runs);
  });

  test("the race is outside every budget (R-F101-06)", () => {
    const race = raceSlot("half_marathon", "beginner");
    expect(race.minutes_max).toBe(Math.ceil((21.1 * 480) / 60));
    expect(race.budget_min).toBe(race.minutes_max);
  });
});

describe("cardio", () => {
  test("F94 targets: fat loss 150, secondary 90, low-activity start 90 / 60, ramp 15 % a week", () => {
    expect(cardioTarget("fat_loss", [], false)).toBe(150);
    expect(cardioTarget("fat_loss", [], true)).toBe(90);
    expect(cardioTarget("muscle_gain", ["fat_loss"], false)).toBe(90);
    expect(cardioTarget("muscle_gain", ["fat_loss"], true)).toBe(60);
    expect(cardioTarget("muscle_gain", [], false)).toBeNull();
    expect(cardioTargetForWeek(90, 150, 0)).toBe(90);
    expect(cardioTargetForWeek(90, 150, 1)).toBe(103);
    expect(cardioTargetForWeek(90, 150, 10)).toBe(150);
  });

  test("B12: 2 × 30 min at home, sitting: finisher 10, 20 of 90, no free day → gap 70", () => {
    const c = planTemplateCardio(
      {
        ...CARDIO,
        low_activity_start: true,
        session_minutes: 30,
        days_per_week: 2,
        place: "home",
      },
      planTemplateRuns({ ...RUNS, runs: 0 }),
    );
    expect(c.cardio_finisher_min).toBe(10);
    expect(c.cardio).toEqual([]);
    expect(c.cardio_minutes_week).toEqual({ target: 90, planned: 20, gap: 70 });
  });

  test("B22 (G-10): runs count first with hard work twice, then the finisher; no free day → gap", () => {
    const runs = planTemplateRuns({
      ...FITNESS,
      runs: 2,
      priority: "balanced",
      session_minutes: 45,
    });
    expect(countedRunMinutes(runs)).toBe(36 + 45 + 8);
    const c = planTemplateCardio(CARDIO, runs);
    expect(c.cardio_finisher_min).toBe(15);
    expect(c.finisher_sessions).toBe(2);
    expect(c.cardio).toEqual([]);
    expect(c.cardio_minutes_week).toEqual({
      target: 150,
      planned: 119,
      gap: 31,
    });
  });

  test("own cardio sessions only for the remaining gap, on free days, 30–45 min (AB-60)", () => {
    const runs = planTemplateRuns({
      ...FITNESS,
      runs: 2,
      priority: "balanced",
      session_minutes: 45,
    });
    const c = planTemplateCardio({ ...CARDIO, days_per_week: 5 }, runs);
    expect(c.cardio).toHaveLength(1);
    expect(c.cardio[0]).toMatchObject({
      minutes: 35,
      intensity: "easy",
      counts_as_hard: false,
      modality: "bike",
      weekday: null,
    });
    expect(c.cardio_minutes_week).toEqual({
      target: 150,
      planned: 154,
      gap: 0,
    });
  });

  test("no cardio session when runs and finisher cover the target; no finisher when runs alone do", () => {
    const runs = planTemplateRuns({
      ...RUNS,
      runs: 4,
      phase: "build",
      longest_run_min: 90,
    });
    expect(countedRunMinutes(runs)).toBeGreaterThanOrEqual(150);
    const c = planTemplateCardio({ ...CARDIO, days_per_week: 7 }, runs);
    expect(c.cardio).toEqual([]);
    expect(c.cardio_finisher_min).toBeNull();
    expect(c.cardio_minutes_week!.gap).toBe(0);
  });

  test("P19 / B19c: without fat loss and without a wish no finisher and no cardio", () => {
    const c = planTemplateCardio(
      {
        ...CARDIO,
        primary_goal: "strength",
        session_minutes: 120,
        days_per_week: 6,
      },
      planTemplateRuns({ ...RUNS, runs: 0 }),
    );
    expect(c.cardio).toEqual([]);
    expect(c.cardio_finisher_min).toBeNull();
    expect(c.cardio_minutes_week).toBeNull();
    const wished = planTemplateCardio(
      { ...CARDIO, primary_goal: "strength", cardio_finisher_wanted: true },
      planTemplateRuns({ ...RUNS, runs: 0 }),
    );
    expect(wished.cardio_finisher_min).toBe(15);
    const declined = planTemplateCardio(
      { ...CARDIO, cardio_finisher_wanted: false },
      planTemplateRuns({ ...RUNS, runs: 0 }),
    );
    expect(declined.cardio_finisher_min).toBeNull();
  });

  test("no finisher on a strength session with a combined run", () => {
    const runs = planTemplateRuns({
      ...FITNESS,
      runs: 2,
      run_placement: "combine",
      session_minutes: 90,
    });
    const c = planTemplateCardio(
      {
        ...CARDIO,
        strength_sessions: 3,
        strength_days: 3,
        run_placement: "combine",
      },
      runs,
    );
    expect(c.finisher_sessions).toBe(1);
  });

  test("P23: at most 1 hard cardio, ≥ 80 % easy, hard minutes count twice", () => {
    const runs = planTemplateRuns({ ...RUNS, runs: 0 });
    const c = planTemplateCardio(
      { ...CARDIO, days_per_week: 6, allow_hard_cardio: true },
      runs,
    );
    const hard = c.cardio.filter((s) => s.counts_as_hard);
    expect(hard.length).toBeLessThanOrEqual(1);
    expect(c.easy_share!).toBeGreaterThanOrEqual(EASY_SHARE_MIN);
    const minutes = c.cardio.reduce((s, x) => s + x.minutes, 0);
    expect(c.cardio_minutes_week!.planned).toBe(
      30 + minutes + hard.reduce((s, x) => s + x.minutes, 0),
    );
  });

  test("B33 / F109-03: formerly inactive and beginners in the first 4 weeks get no hard cardio", () => {
    const runs = planTemplateRuns({ ...RUNS, runs: 0 });
    for (const flag of [
      "inactive_first_weeks",
      "beginner_first_weeks",
    ] as const) {
      const c = planTemplateCardio(
        { ...CARDIO, days_per_week: 6, allow_hard_cardio: true, [flag]: true },
        runs,
      );
      expect(c.cardio.some((s) => s.counts_as_hard)).toBe(false);
    }
  });

  test("B33: inactive, sitting, run-walk: start 90 is covered by run-walk and finisher", () => {
    const runs = planTemplateRuns({
      ...RUNS,
      runs: 2,
      run_level: "beginner",
      run_goal: "fitness",
      race_distance: null,
      longest_run_min: 0,
      run_walk: true,
    });
    const c = planTemplateCardio(
      {
        ...CARDIO,
        low_activity_start: true,
        session_minutes: 60,
        inactive_first_weeks: true,
      },
      runs,
    );
    expect(runs.max_hard_runs).toBe(0);
    expect(c.cardio_minutes_week).toEqual({ target: 90, planned: 90, gap: 0 });
    expect(c.cardio).toEqual([]);
  });

  test("never more calendar days than days_per_week; with extra at most 6", () => {
    const none = planTemplateRuns({ ...RUNS, runs: 0 });
    const split = planTemplateCardio({ ...CARDIO, days_per_week: 3 }, none);
    expect(split.cardio).toHaveLength(1);
    const full = planTemplateCardio({ ...CARDIO, days_per_week: 2 }, none);
    expect(full.cardio).toHaveLength(0);
    const runs = planTemplateRuns({
      ...FITNESS,
      runs: 2,
      run_placement: "extra",
    });
    const extra = planTemplateCardio(
      {
        ...CARDIO,
        strength_days: 3,
        strength_sessions: 3,
        days_per_week: 3,
        run_placement: "extra",
      },
      runs,
    );
    expect(3 + 2 + extra.cardio.length).toBeLessThanOrEqual(6);
  });

  test("modality after place and protected areas", () => {
    expect(cardioModalityFor("gym", [])).toBe("bike");
    expect(cardioModalityFor("gym", ["knee"])).toBe("bike");
    expect(cardioModalityFor("gym", ["lower_back"])).toBe("cross_trainer");
    expect(cardioModalityFor("gym", ["lower_back", "knee"])).toBe("bike");
    expect(cardioModalityFor("home", ["knee"])).toBe("walking");
    expect(cardioModalityFor(null, [])).toBe("walking");
  });
});

/* ------------------------------------------------------------ properties */

const SEED = 20261203;
const CASES = 600;

function pick<T>(rand: () => number, values: readonly T[]): T {
  return values[Math.floor(rand() * values.length)]!;
}

function randomCase(i: number) {
  const rand = mulberry32(SEED + i * 7919);
  const goal = pick<RunGoal | null>(rand, [
    null,
    "fitness",
    "5k",
    "10k",
    "half_marathon",
  ]);
  const distance: RaceDistance | null =
    goal === null || goal === "fitness" ? null : goal;
  const longMax = pick(rand, [null, null, 45, 60, 75, 90, 120]);
  const runs: TemplateRunsInput = {
    runs: Math.floor(rand() * 8),
    run_placement: pick<RunPlacement>(rand, ["split", "combine", "extra"]),
    priority: pick<Priority>(rand, ["strength", "running", "balanced"]),
    run_level: pick<Level>(rand, ["beginner", "intermediate", "advanced"]),
    run_goal: goal,
    race_distance: distance,
    phase:
      distance === null
        ? "none"
        : pick<RunPhase>(rand, ["base", "build", "peak", "taper"]),
    session_minutes: pick(rand, [20, 30, 45, 60, 75, 90, 120]),
    long_run_minutes_max: longMax,
    long_run_minutes_firm: longMax === null ? null : rand() < 0.25,
    longest_run_min: pick(rand, [null, 0, 15, 30, 45, 60, 90, 120]),
    base_minutes_per_week: pick(rand, [null, 60, 90, 150, 240]),
    run_walk: rand() < 0.2,
    combine_run_wish_min: pick(rand, [null, null, 35, 45, 60]),
    inactive_first_weeks: rand() < 0.1,
  };
  const strengthDays = Math.floor(rand() * 5);
  const cardio: TemplateCardioInput = {
    primary_goal: pick<PrimaryGoal>(rand, [
      "fat_loss",
      "fat_loss",
      "muscle_gain",
      "strength",
      "general_fitness",
    ]),
    secondary_goals: rand() < 0.3 ? ["fat_loss"] : [],
    low_activity_start: rand() < 0.3,
    cardio_finisher_wanted: pick(rand, [null, null, true, false]),
    session_minutes: runs.session_minutes,
    strength_sessions: strengthDays,
    strength_days: strengthDays,
    days_per_week: 1 + Math.floor(rand() * 7),
    run_placement: runs.run_placement,
    place: pick<Place | null>(rand, ["gym", "home", "outdoor", null]),
    protect_areas:
      rand() < 0.3
        ? [pick<BodyArea>(rand, ["knee", "lower_back", "ankle"])]
        : [],
    allow_hard_cardio: rand() < 0.5,
    inactive_first_weeks: runs.inactive_first_weeks,
  };
  return { runs, cardio };
}

describe("properties (fixed seeds)", () => {
  test(`${CASES} profiles keep the run and cardio rules`, () => {
    for (let i = 0; i < CASES; i++) {
      const { runs: input, cardio: cardioInput } = randomCase(i);
      const where = `case ${i}, seed ${SEED + i * 7919}: ${JSON.stringify(input)} ${JSON.stringify(cardioInput)}`;
      const r = planTemplateRuns(input);
      // Deterministic.
      expect(planTemplateRuns(input), where).toEqual(r);
      const hard = r.runs.filter((s) => s.counts_as_hard);
      expect(hard.length, where).toBeLessThanOrEqual(r.max_hard_runs);
      expect(r.max_hard_runs, where).toBeLessThanOrEqual(2);
      expect(
        r.runs.some((s) => s.is_race),
        where,
      ).toBe(false);
      const long = r.runs.filter((s) => s.long);
      expect(long.length, where).toBeLessThanOrEqual(1);
      if (long.length > 0) {
        expect(input.run_walk || input.run_placement === "combine", where).toBe(
          false,
        );
        expect(hasLongRun(input.runs, input.race_distance), where).toBe(true);
        const l = r.planned_min[long[0]!.run_slot_id]!;
        expect(l, where).toBeLessThanOrEqual(
          longRunBudget(input.session_minutes, input.long_run_minutes_max),
        );
        expect(l, where).toBeLessThanOrEqual(
          longShareMax(input.runs, input.run_level) * r.run_minutes_week + 1e-9,
        );
      }
      if (input.run_walk) {
        expect(r.runs.length, where).toBe(input.runs);
        expect(r.max_hard_runs, where).toBe(0);
        expect(r.not_adjacent.length, where).toBe(r.runs.length);
      }
      if (input.run_placement === "combine" && r.runs.length > 0) {
        expect(r.max_hard_runs, where).toBe(0);
        for (const s of r.runs) {
          expect(s.placement, where).toBe("after_strength");
          expect(s.intensity_class, where).toBe("easy");
          expect(r.planned_min[s.run_slot_id], where).toBeLessThanOrEqual(
            COMBINE_RUN_WISH_MAX_MIN,
          );
        }
      }
      const cap = singleRunCap(input.longest_run_min);
      for (const s of r.runs) {
        const m = r.planned_min[s.run_slot_id]!;
        expect(m, where).toBeGreaterThanOrEqual(s.minutes_min);
        expect(m, where).toBeLessThanOrEqual(s.minutes_max);
        if (!s.long && s.placement === "own_day")
          expect(m, where).toBeLessThanOrEqual(input.session_minutes);
        if (cap !== null && s.run_type !== "run_walk")
          expect(m, where).toBeLessThanOrEqual(cap);
      }
      if (r.week_limit_min !== null && !r.over_week_limit)
        expect(r.run_minutes_week, where).toBeLessThanOrEqual(r.week_limit_min);

      const c = planTemplateCardio(cardioInput, r);
      expect(planTemplateCardio(cardioInput, r), where).toEqual(c);
      const hardCardio = c.cardio.filter((s) => s.counts_as_hard);
      expect(hardCardio.length, where).toBeLessThanOrEqual(1);
      if (hardCardio.length > 0) {
        expect(c.easy_share!, where).toBeGreaterThanOrEqual(EASY_SHARE_MIN);
        expect(cardioInput.inactive_first_weeks === true, where).toBe(false);
      }
      for (const s of c.cardio) {
        expect(s.minutes, where).toBeGreaterThanOrEqual(CARDIO_SESSION_MIN.min);
        expect(s.minutes, where).toBeLessThanOrEqual(CARDIO_SESSION_MIN.max);
      }
      const ownDay = r.runs.filter((s) => s.placement === "own_day").length;
      const dayCap =
        cardioInput.run_placement === "extra"
          ? 6
          : Math.min(cardioInput.days_per_week, 6);
      if (c.cardio.length > 0) {
        expect(
          cardioInput.strength_days + ownDay + c.cardio.length,
          where,
        ).toBeLessThanOrEqual(dayCap);
        const withoutSessions =
          countedRunMinutes(r) +
          c.finisher_sessions * (c.cardio_finisher_min ?? 0);
        expect(withoutSessions, where).toBeLessThan(
          c.cardio_minutes_week!.target,
        );
      }
      if (c.cardio_minutes_week === null) expect(c.cardio, where).toEqual([]);
    }
  });
});
