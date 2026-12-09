import { describe, expect, test } from "vitest";
import {
  WEEKLY_SETS_HARD_CAP_NO_WISH,
  WEEKLY_SET_RANGES,
} from "../src/analytics/planner/constants";
import {
  beginnerIncreasedTarget,
  capToSessions,
  clampLegSets,
  distributeLegSets,
  focusMarginOf,
  legDayCapOf,
  legFactorOf,
  legSetsF21,
  legSplitOf,
  longSessionStartOf,
  rampTargetOf,
  sessionsNeededFor,
  templateVolume,
  toleranceOf,
  volumeEntryOf,
  volumeHintsOf,
  withPlannedTarget,
  type TemplateVolumeInput,
} from "../src/analytics/planner/template-volume";
import type {
  LegLoadLevel,
  Level,
  PrimaryGoal,
  Priority,
  VolumeGroup,
} from "../src/analytics/planner/types";
import { mulberry32 } from "./analytics-running-week-helpers";

/** Intermediate muscle gain, 4 strength days, strength only (P0, B02). */
const input = (
  over: Partial<TemplateVolumeInput> = {},
): TemplateVolumeInput => ({
  primary_goal: "muscle_gain",
  secondary_goals: [],
  level: "intermediate",
  priority: "strength",
  running: false,
  focus_muscle_groups: [],
  strength_day_loads: ["none", "heavy", "none", "heavy"],
  runs_per_week: 0,
  run_minutes_week: null,
  ...over,
});

const LEG_GROUPS: readonly VolumeGroup[] = ["legs", "legs_front", "legs_back"];
const median = (values: number[]) => {
  const s = [...values].sort((a, b) => a - b);
  const m = Math.floor(s.length / 2);
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
};

describe("F21 leg sets (E5 W1-5, U-a-8)", () => {
  test("the three F21 examples as functions: 10, 8, 8", () => {
    // Intermediate muscle gain, 3 easy runs à 40 min: 12 × 0.8 = 9.6 → 10.
    expect(legSetsF21(12, legFactorOf("balanced", true, 3, 120), 32)).toBe(10);
    // Advanced muscle gain, 5 runs: 14 × 0.6 = 8.4 → 8.
    expect(legSetsF21(14, legFactorOf("balanced", true, 5, 150), 32)).toBe(8);
    // Running as main goal, intermediate, 2 strength days: 8 (heavy 9 + light 5).
    expect(legSetsF21(8, legFactorOf("running", true, 3, 200), 14)).toBe(8);
    // Only one strength day: min(8, 9) = 8.
    expect(legSetsF21(8, 1, 9)).toBe(8);
  });

  test("the F21 examples through templateVolume (unsplit legs, priority balanced)", () => {
    const ex1 = templateVolume(
      input({
        running: true,
        priority: "balanced",
        runs_per_week: 3,
        run_minutes_week: 120,
      }),
    );
    expect(ex1.leg_split).toBe(false);
    expect(ex1.leg_sets_per_week).toBe(10);
    expect(ex1.weekly_sets.legs?.target).toBe(10);

    const ex2 = templateVolume(
      input({
        level: "advanced",
        running: true,
        priority: "balanced",
        runs_per_week: 5,
        run_minutes_week: 150,
      }),
    );
    // Advanced starts at 16 sets (middle of the range): 16 × 0.6 = 9.6 → 10.
    expect(ex2.leg_sets_per_week).toBe(10);

    const ex3 = templateVolume(
      input({
        primary_goal: "endurance_running",
        running: true,
        priority: "running",
        runs_per_week: 3,
        run_minutes_week: 150,
        strength_day_loads: ["heavy", "light"],
      }),
    );
    expect(ex3.leg_sets_per_week).toBe(8);
    expect(ex3.day_leg_sets).toEqual([6, 2]);
  });

  test("leg factor: steps, 150-minute boundary, floor 0.5, running 1.0", () => {
    expect(legFactorOf("strength", true, 1, 100)).toBe(1);
    expect(legFactorOf("strength", true, 2, 150)).toBe(0.9);
    expect(legFactorOf("strength", true, 2, 151)).toBeCloseTo(0.8, 10);
    expect(legFactorOf("strength", true, 5, 300)).toBe(0.5);
    expect(legFactorOf("running", true, 6, 400)).toBe(1);
    expect(legFactorOf("strength", false, 0, 0)).toBe(1);
  });

  test("unknown run minutes are runs × 40 and marked as assumption (R-F21-09)", () => {
    const v = templateVolume(
      input({
        level: "advanced",
        running: true,
        priority: "balanced",
        runs_per_week: 5,
        run_minutes_week: null,
      }),
    );
    // 5 × 40 = 200 > 150 → 0.6 − 0.1 = 0.5 → 16 × 0.5 = 8 → at least 6.
    expect(v.run_minutes_assumed).toBe(true);
    expect(v.leg_factor).toBe(0.5);
    expect(v.leg_sets_per_week).toBe(8);
  });
});

describe("leg lower bound and day caps (P13, G-24, U-a-6)", () => {
  test("day caps: heavy 16, running 9, beginner 10, light 5, none 0", () => {
    expect(legDayCapOf("heavy", "strength", "intermediate")).toBe(16);
    expect(legDayCapOf("heavy", "running", "advanced")).toBe(9);
    expect(legDayCapOf("heavy", "balanced", "beginner")).toBe(10);
    expect(legDayCapOf("heavy", "running", "beginner")).toBe(9);
    expect(legDayCapOf("light", "strength", "advanced")).toBe(5);
    expect(legDayCapOf("none", "strength", "advanced")).toBe(0);
  });

  test("min(6, caps) never overtakes the caps", () => {
    expect(clampLegSets(3, 32)).toBe(6);
    expect(clampLegSets(3, 5)).toBe(5);
    expect(clampLegSets(20, 14)).toBe(14);
    expect(clampLegSets(4, 0)).toBe(0);
  });

  test("B30: running priority, beginner, one light day → 5 leg sets with a hint", () => {
    const v = templateVolume(
      input({
        primary_goal: "endurance_running",
        level: "beginner",
        priority: "running",
        running: true,
        runs_per_week: 2,
        run_minutes_week: 80,
        strength_day_loads: ["light"],
      }),
    );
    expect(v.leg_split).toBe(false);
    expect(v.day_caps_sum).toBe(5);
    expect(v.leg_sets_per_week).toBe(5);
    expect(v.day_leg_sets).toEqual([5]);
    expect(volumeHintsOf(v)).toContainEqual({
      group: "legs",
      code: "volume_below_range",
    });
  });

  test("B06: half marathon, intermediate, heavy + light → 8 leg sets (6 + 2)", () => {
    const v = templateVolume(
      input({
        primary_goal: "endurance_running",
        priority: "running",
        running: true,
        runs_per_week: 3,
        run_minutes_week: 150,
        strength_day_loads: ["heavy", "light"],
      }),
    );
    expect(v.leg_sets_per_week).toBe(8);
    expect(v.day_leg_sets).toEqual([6, 2]);
    for (const g of ["chest", "back", "shoulders", "legs"] as const)
      expect(v.weekly_sets[g]).toMatchObject({
        target: 8,
        range_min: 6,
        range_max: 10,
      });
    expect(v.calf_sets_per_week).toBe(4);
    expect(v.core_sets_per_week).toBe(4);
    expect(volumeHintsOf(v)).toEqual([]);
  });

  test("leg sets on the strength days (G-2): even, remainder to the earliest", () => {
    expect(
      distributeLegSets(8, ["light", "light", "light"], [5, 5, 5]),
    ).toEqual([3, 3, 2]);
    expect(
      distributeLegSets(18, ["none", "heavy", "none", "heavy"], [0, 16, 0, 16]),
    ).toEqual([0, 9, 0, 9]);
    expect(distributeLegSets(8, ["heavy"], [9])).toEqual([8]);
    expect(distributeLegSets(16, ["heavy", "light"], [16, 5])).toEqual([11, 5]);
  });
});

describe("weekly sets per group (P14, B02, B24 after G-1)", () => {
  test("B02/B24: chest, back, shoulders 12 (10–14); legs split 9 + 9 (7–11, range 8–12)", () => {
    const v = templateVolume(input());
    expect(v.leg_split).toBe(true);
    for (const g of ["chest", "back", "shoulders"] as const)
      expect(v.weekly_sets[g]).toEqual({
        target: 12,
        allowed_min: 10,
        allowed_max: 14,
        range_min: 10,
        range_max: 16,
      });
    expect(v.weekly_sets.legs).toBeUndefined();
    for (const g of ["legs_front", "legs_back"] as const)
      expect(v.weekly_sets[g]).toEqual({
        target: 9,
        allowed_min: 7,
        allowed_max: 11,
        range_min: 8,
        range_max: 12,
      });
    expect(v.leg_sets_per_week).toBe(18);
    expect(v.day_leg_sets).toEqual([0, 9, 0, 9]);
    expect(v.session_group_cap).toBe(8);
  });

  test("tolerance d = max(2, round_half_up(0.15 × T)), upper end at most 20", () => {
    expect(toleranceOf(9)).toBe(2);
    expect(toleranceOf(17)).toBe(3);
    expect(volumeEntryOf(19, 12, 20)).toMatchObject({
      allowed_min: 16,
      allowed_max: 20,
    });
    expect(volumeEntryOf(1, 6, 10).allowed_min).toBe(0);
    expect(withPlannedTarget(volumeEntryOf(12, 10, 16), 6)).toEqual({
      target: 6,
      allowed_min: 4,
      allowed_max: 8,
      range_min: 10,
      range_max: 16,
    });
  });

  test("leg split (F106, OR-32): only primary muscle_gain, without running or with priority strength", () => {
    const cases: [PrimaryGoal, Priority, boolean, boolean][] = [
      ["muscle_gain", "strength", false, true],
      ["muscle_gain", "balanced", false, true],
      ["muscle_gain", "strength", true, true],
      ["muscle_gain", "balanced", true, false],
      ["muscle_gain", "running", true, false],
      ["strength", "strength", false, false],
      ["fat_loss", "strength", false, false],
      ["general_fitness", "strength", false, false],
      ["endurance_running", "running", true, false],
      ["fat_loss", "balanced", true, false],
    ];
    for (const [goal, priority, running, expected] of cases)
      expect(
        legSplitOf(goal, priority, running),
        `${goal}/${priority}/${running}`,
      ).toBe(expected);
  });

  test("strength-only plans of other primary goals keep legs together; secondary muscle_gain does not split", () => {
    for (const primary_goal of [
      "strength",
      "fat_loss",
      "general_fitness",
    ] as const) {
      const v = templateVolume(input({ primary_goal, priority: "strength" }));
      expect(v.leg_split, primary_goal).toBe(false);
      expect(v.weekly_sets.legs).toBeDefined();
    }
    const v = templateVolume(
      input({ primary_goal: "strength", secondary_goals: ["muscle_gain"] }),
    );
    expect(v.leg_split).toBe(false);
  });

  test("B01 after G-1/OR-32: beginner muscle gain, strength only, splits legs (sum of both chains)", () => {
    const v = templateVolume(
      input({
        level: "beginner",
        strength_day_loads: ["none", "heavy", "none"],
      }),
    );
    expect(v.leg_split).toBe(true);
    expect(v.weekly_sets.legs).toBeUndefined();
    const front = v.weekly_sets.legs_front!.target;
    const back = v.weekly_sets.legs_back!.target;
    expect(front + back).toBe(v.leg_sets_per_week);
    expect(front).toBe(back);
    expect(v.day_leg_sets.reduce((a, b) => a + b, 0)).toBe(v.leg_sets_per_week);
  });

  test("secondary goal muscle gain: start + 2 (R-F19-06)", () => {
    const v = templateVolume(
      input({ primary_goal: "strength", secondary_goals: ["muscle_gain"] }),
    );
    expect(v.weekly_sets.chest?.target).toBe(12);
  });

  test("no strength session: no strength fields (B17)", () => {
    const v = templateVolume(
      input({
        primary_goal: "general_fitness",
        priority: "running",
        running: true,
        runs_per_week: 3,
        strength_day_loads: [],
      }),
    );
    expect(v).toMatchObject({
      leg_split: false,
      weekly_sets: {},
      leg_sets_per_week: null,
      calf_sets_per_week: null,
      core_sets_per_week: null,
      day_caps_sum: null,
    });
  });

  test("session caps: sessions needed and capping to sessions (R-F18-02, R-F23-01)", () => {
    expect(sessionsNeededFor(16, "intermediate")).toBe(2);
    expect(sessionsNeededFor(20, "intermediate")).toBe(3);
    const entry = volumeEntryOf(16, 10, 16);
    expect(capToSessions(entry, 2, "intermediate")).toBe(entry);
    expect(capToSessions(entry, 1, "beginner").target).toBe(6);
  });

  test("trunk (F89): 4, beginner 2", () => {
    expect(templateVolume(input()).core_sets_per_week).toBe(4);
    expect(
      templateVolume(input({ level: "beginner" })).core_sets_per_week,
    ).toBe(2);
    expect(templateVolume(input()).calf_sets_per_week).toBeNull();
  });
});

describe("focus (F20, U-a-9, U-a-10)", () => {
  test("B18: chest and back 16, shoulders 12, margin 2", () => {
    const v = templateVolume(input({ focus_muscle_groups: ["chest", "back"] }));
    expect(v.weekly_sets.chest?.target).toBe(16);
    expect(v.weekly_sets.back?.target).toBe(16);
    expect(v.weekly_sets.shoulders?.target).toBe(12);
    expect(v.focus).toMatchObject({ halved: false, groups: ["back", "chest"] });
    expect(focusMarginOf(v.focus.applied_bonus.chest ?? 0)).toBe(2);
  });

  test("advanced focus: 16 + 5 = 21, capped at 20", () => {
    const v = templateVolume(
      input({ level: "advanced", focus_muscle_groups: ["back"] }),
    );
    expect(v.weekly_sets.back?.target).toBe(20);
    expect(v.weekly_sets.back?.allowed_max).toBe(WEEKLY_SETS_HARD_CAP_NO_WISH);
  });

  test("three focus groups: half bonus each, margin = applied bonus", () => {
    const v = templateVolume(
      input({ focus_muscle_groups: ["chest", "back", "shoulders"] }),
    );
    expect(v.focus.halved).toBe(true);
    expect(v.weekly_sets.chest?.target).toBe(14);
    expect(focusMarginOf(v.focus.applied_bonus.chest ?? 0)).toBe(2);
    const small = templateVolume(
      input({
        primary_goal: "general_fitness",
        level: "beginner",
        focus_muscle_groups: ["chest", "back", "core"],
      }),
    );
    // start 6, bonus 2, half 1.
    expect(small.weekly_sets.chest?.target).toBe(7);
    expect(focusMarginOf(small.focus.applied_bonus.chest ?? 0)).toBe(1);
  });

  test("leg focus with split legs raises both chains; glutes only the back chain", () => {
    const legs = templateVolume(input({ focus_muscle_groups: ["legs"] }));
    expect(legs.weekly_sets.legs_front?.target).toBe(12);
    expect(legs.weekly_sets.legs_back?.target).toBe(12);
    expect(legs.leg_sets_per_week).toBe(24);
    const glutes = templateVolume(input({ focus_muscle_groups: ["glutes"] }));
    expect(glutes.weekly_sets.legs_front?.target).toBe(9);
    expect(glutes.weekly_sets.legs_back?.target).toBe(12);
  });

  test("core focus raises the trunk; arms have no target", () => {
    const v = templateVolume(input({ focus_muscle_groups: ["core", "arms"] }));
    expect(v.core_sets_per_week).toBe(6);
    expect(v.focus.applied_bonus.core).toBe(2);
    expect(v.focus.without_target).toEqual(["arms"]);
  });
});

describe("beginner ramp and increase (R-F70-05, F24)", () => {
  test("weeks 1–2 at the lower bound, from week 3 the target", () => {
    const entry = volumeEntryOf(8, 6, 10);
    expect(rampTargetOf(entry, "beginner", 0)).toBe(6);
    expect(rampTargetOf(entry, "beginner", 1)).toBe(6);
    expect(rampTargetOf(entry, "beginner", 2)).toBe(8);
    expect(rampTargetOf(entry, "intermediate", 0)).toBe(8);
    expect(rampTargetOf(volumeEntryOf(4, 6, 10), "beginner", 0)).toBe(4);
  });

  test("+2 every 4 weeks, up to 10", () => {
    expect(beginnerIncreasedTarget(6, 4)).toBe(8);
    expect(beginnerIncreasedTarget(9, 4)).toBe(10);
    expect(beginnerIncreasedTarget(6, 3)).toBe(6);
    expect(beginnerIncreasedTarget(12, 8)).toBe(12);
  });
});

describe("volume hints (G-11, B12)", () => {
  test("at most one hint per group; below 4 replaces the range hint", () => {
    // B12: fat loss, beginner, 2 days, 30 min, time lowers the planned targets.
    const v = templateVolume(
      input({
        primary_goal: "fat_loss",
        level: "beginner",
        strength_day_loads: ["light", "light"],
      }),
    );
    const lowered = {
      ...v,
      weekly_sets: {
        ...v.weekly_sets,
        chest: withPlannedTarget(v.weekly_sets.chest!, 4),
        back: withPlannedTarget(v.weekly_sets.back!, 4),
        shoulders: withPlannedTarget(v.weekly_sets.shoulders!, 2),
      },
    };
    const hints = volumeHintsOf(lowered);
    expect(hints.filter((h) => h.group === "shoulders")).toEqual([
      { group: "shoulders", code: "weekly_sets_below_minimum" },
    ]);
    expect(hints.filter((h) => h.group === "chest")).toEqual([
      { group: "chest", code: "volume_below_range" },
    ]);
    const groups = hints.map((h) => h.group);
    expect(new Set(groups).size).toBe(groups.length);
  });

  test("boundary: exactly 4.0 is no minimum hint, 3.5 is", () => {
    const at = (t: number) =>
      volumeHintsOf({
        weekly_sets: { chest: volumeEntryOf(t, 6, 10) },
        day_caps_sum: 10,
      });
    expect(at(4)).toEqual([{ group: "chest", code: "volume_below_range" }]);
    expect(at(3.5)).toEqual([
      { group: "chest", code: "weekly_sets_below_minimum" },
    ]);
  });
});

describe("properties: deterministic, ≤ 20, min(6, caps) holds", () => {
  const GOALS: PrimaryGoal[] = [
    "muscle_gain",
    "strength",
    "fat_loss",
    "general_fitness",
    "endurance_running",
  ];
  const LEVELS: Level[] = ["beginner", "intermediate", "advanced"];
  const PRIORITIES: Priority[] = ["strength", "running", "balanced"];
  const LOADS: LegLoadLevel[] = ["none", "light", "heavy"];
  const FOCUS = [
    "chest",
    "back",
    "shoulders",
    "arms",
    "legs",
    "glutes",
    "core",
  ];
  const SEED = 20261203;

  const randomInput = (rand: () => number): TemplateVolumeInput => {
    const pick = <T>(list: readonly T[]) =>
      list[Math.floor(rand() * list.length)];
    const running = rand() < 0.6;
    const days = Math.floor(rand() * 6);
    const focusCount = Math.floor(rand() * 4);
    return {
      primary_goal: pick(GOALS),
      secondary_goals: rand() < 0.3 ? [pick(GOALS)] : [],
      level: pick(LEVELS),
      priority: pick(PRIORITIES),
      running,
      focus_muscle_groups: Array.from({ length: focusCount }, () =>
        pick(FOCUS),
      ),
      strength_day_loads: Array.from({ length: days }, () => pick(LOADS)),
      runs_per_week: running ? 1 + Math.floor(rand() * 6) : 0,
      run_minutes_week:
        running && rand() < 0.7 ? 30 + Math.floor(rand() * 300) : null,
    };
  };

  test("500 random profiles", () => {
    for (let i = 0; i < 500; i += 1) {
      const rand = mulberry32(SEED + i * 7919);
      const inp = randomInput(rand);
      const v = templateVolume(inp);
      expect(templateVolume(inp)).toEqual(v);
      if (inp.strength_day_loads.length === 0) {
        expect(v.leg_sets_per_week).toBeNull();
        continue;
      }
      const caps = v.day_caps_sum ?? 0;
      const legs = v.leg_sets_per_week ?? -1;
      expect(legs).toBeGreaterThanOrEqual(Math.min(6, caps));
      expect(legs).toBeLessThanOrEqual(caps);
      expect(v.day_leg_sets.reduce((a, b) => a + b, 0)).toBe(legs);
      v.day_leg_sets.forEach((s, d) =>
        expect(s).toBeLessThanOrEqual(v.day_leg_caps[d]),
      );
      if (v.leg_split)
        expect(
          (v.weekly_sets.legs_front?.target ?? 0) +
            (v.weekly_sets.legs_back?.target ?? 0),
        ).toBe(legs);
      else expect(v.weekly_sets.legs?.target).toBe(legs);

      const entries = Object.entries(v.weekly_sets);
      for (const [, e] of entries) {
        expect(e.target).toBeLessThanOrEqual(WEEKLY_SETS_HARD_CAP_NO_WISH);
        expect(e.allowed_max).toBeLessThanOrEqual(WEEKLY_SETS_HARD_CAP_NO_WISH);
        expect(e.allowed_min).toBeLessThanOrEqual(e.target);
        expect(e.target).toBeLessThanOrEqual(e.allowed_max);
      }
      expect(v.core_sets_per_week ?? 0).toBeLessThanOrEqual(
        WEEKLY_SETS_HARD_CAP_NO_WISH,
      );

      // Non-leg main groups stay inside the F19 range (+2 only with focus).
      const row = WEEKLY_SET_RANGES[inp.primary_goal][inp.level];
      for (const g of ["chest", "back", "shoulders"] as const) {
        const t = v.weekly_sets[g]?.target ?? 0;
        expect(t).toBeGreaterThanOrEqual(row.min);
        expect(t).toBeLessThanOrEqual(
          v.focus.groups.includes(g) ? row.max + 2 : row.max,
        );
      }

      // focus_not_emphasised never fires on the planner's own targets (U-a-10).
      for (const g of v.focus.groups) {
        if (g === "core" || LEG_GROUPS.includes(g)) continue;
        const others = entries
          .filter(([k]) => !v.focus.groups.includes(k as VolumeGroup))
          .map(([, e]) => e.target);
        if (others.length === 0) continue;
        expect(v.weekly_sets[g]!.target).toBeGreaterThanOrEqual(
          median(others) + focusMarginOf(v.focus.applied_bonus[g] ?? 0),
        );
      }

      const hints = volumeHintsOf(v).map((h) => h.group);
      expect(new Set(hints).size).toBe(hints.length);
    }
  });
});

describe("long sessions lift the weekly targets (Kevin 09.12.2026)", () => {
  const row = WEEKLY_SET_RANGES.muscle_gain.advanced; // 12–20, start 16
  test("below 75 minutes the F19 start; 75 half way; from 90 the range end", () => {
    for (const m of [null, undefined, 30, 45, 60, 74])
      expect(longSessionStartOf(row, m, "advanced", "muscle_gain")).toBe(16);
    expect(longSessionStartOf(row, 75, "advanced", "muscle_gain")).toBe(18);
    expect(longSessionStartOf(row, 90, "advanced", "muscle_gain")).toBe(20);
    expect(longSessionStartOf(row, 150, "advanced", "muscle_gain")).toBe(20);
  });
  test("beginners keep the start; strength gets half the rise", () => {
    const beginner = WEEKLY_SET_RANGES.muscle_gain.beginner;
    expect(longSessionStartOf(beginner, 90, "beginner", "muscle_gain")).toBe(
      beginner.start,
    );
    const strength = WEEKLY_SET_RANGES.strength.advanced; // 10–16, start 13
    expect(longSessionStartOf(strength, 90, "advanced", "strength")).toBe(15);
  });
  test("never above the F19 range or 20, in every row", () => {
    for (const goal of Object.keys(WEEKLY_SET_RANGES) as PrimaryGoal[])
      for (const level of ["beginner", "intermediate", "advanced"] as Level[])
        for (const m of [75, 90, 120]) {
          const r = WEEKLY_SET_RANGES[goal][level];
          const start = longSessionStartOf(r, m, level, goal);
          expect(start).toBeGreaterThanOrEqual(r.start);
          expect(start).toBeLessThanOrEqual(
            Math.min(r.max, WEEKLY_SETS_HARD_CAP_NO_WISH),
          );
        }
  });
  test("the template targets follow, and 60 minutes stay as they were", () => {
    const at = (m: number | undefined) =>
      templateVolume(input({ level: "advanced", session_minutes: m }))
        .weekly_sets.chest!.target;
    expect(at(undefined)).toBe(16);
    expect(at(60)).toBe(16);
    expect(at(75)).toBe(18);
    expect(at(90)).toBe(20);
  });
});
