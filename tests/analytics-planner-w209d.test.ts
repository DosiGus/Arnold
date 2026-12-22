/**
 * Regression and mutation tests of W2-09d (ARN-WP, OR-61 Nr. 1–6): the
 * strength-days wish never lifts a beginner above the day maximum (R-F14-01),
 * fat loss keeps two strength sessions against a wish of 1 (R-F9-04,
 * R-F73-01), the ramp may leave T below the lower bound with a notice
 * (R-F24-01), the short-session constants, and sharp tests for the run-walk
 * cap with days behind, the focus median with the legs, slotShare with the
 * isolation credit and the combined run in the taper with its factor. Every
 * test names the mutation of the review (PR 58) it catches.
 */
import { describe, expect, test } from "vitest";
import {
  BEGINNER_DAYS_OVERRIDABLE_ABOVE,
  BEGINNER_MAX_DAYS_TOTAL,
  COMBINE_TRANSITION_MIN,
  FAT_LOSS_MIN_STRENGTH_SESSIONS,
  RUN_WALK_SESSIONS_PER_WEEK,
  SHORT_SESSION_MAX_MIN,
  SHORT_SESSION_MAX_RATIO,
  TIME_OVERRIDABLE_ABOVE,
} from "../src/analytics/planner/constants";
import type {
  PlannerProfile,
  PlannerState,
  WeekScaffold,
  WeekTemplate,
} from "../src/analytics/planner/types";
import { planWeek, standardStateFor } from "../src/analytics/planner/week";
import {
  MON,
  RUN_BEGINNER,
  addDays,
  p0,
  plan,
  withRun,
} from "./analytics-week-planner-fixtures";

const codes = (x: { notices?: readonly { code: string }[] }) =>
  (x.notices ?? []).map((n) => n.code);
const trainingDays = (t: WeekTemplate) =>
  t.days.filter((d) => d.kind !== "rest" && d.kind !== "mobility_only").length;
const strengthUnits = (t: WeekTemplate) =>
  t.sessions.filter((s) => !s.supplementary).length;
const stateOf = (
  t: WeekTemplate,
  over: Partial<PlannerState> = {},
): PlannerState => ({ ...standardStateFor(t, MON), ...over });

type Level = "beginner" | "intermediate";
const beginnerRun = (
  strengthLevel: Level,
  runLevel: Level,
  over: Partial<PlannerProfile>,
  runs: number | null,
): PlannerProfile =>
  withRun(
    { strength_level: strengthLevel, run_placement: "extra", ...over },
    {
      ...(runLevel === "beginner" ? RUN_BEGINNER : {}),
      run_level: runLevel,
      runs_per_week: runs,
    },
  );

describe("OR-61 Nr. 1: the wish never lifts a beginner above the day maximum (R-F14-01)", () => {
  const LEVELS: Array<[string, Level, Level]> = [
    ["run beginner", "intermediate", "beginner"],
    ["strength beginner", "beginner", "intermediate"],
    ["both beginners", "beginner", "beginner"],
  ];

  test("review case: beginner/beginner, extra, muscle_gain, 4 days, wish 3 stays at 4 training days (mutation: sum exception on k + l)", () => {
    const t = plan(
      beginnerRun(
        "beginner",
        "beginner",
        { days_per_week: 4, strength_days_wish: 3 },
        null,
      ),
      "rebuild",
    );
    expect(t.status).toBe("ok");
    expect(trainingDays(t)).toBeLessThanOrEqual(BEGINNER_MAX_DAYS_TOTAL);
    expect(codes(t)).toContain("beginner_days_capped");
  });

  for (const [name, strengthLevel, runLevel] of LEVELS)
    for (const wish of [2, 3])
      test(`${name}, wish ${wish}: 4 or 5 asked days give at most ${BEGINNER_MAX_DAYS_TOTAL} training days`, () => {
        for (const days of [4, 5])
          for (const runs of [1, 2, 3, null]) {
            const t = plan(
              beginnerRun(
                strengthLevel,
                runLevel,
                { days_per_week: days, strength_days_wish: wish },
                runs,
              ),
              "rebuild",
            );
            if (t.status !== "ok") continue;
            expect(
              trainingDays(t),
              `${name} d${days} w${wish} r${runs}`,
            ).toBeLessThanOrEqual(BEGINNER_MAX_DAYS_TOTAL);
          }
      });

  test("property: with a wish a beginner never has more than 4 training days where the same profile without it has at most 4", () => {
    for (const [name, strengthLevel, runLevel] of LEVELS)
      for (const goal of ["muscle_gain", "strength", "fat_loss"] as const)
        for (const days of [2, 3, 4, 5, 6])
          for (const wish of [1, 2, 3])
            for (const runs of [null, 1, 2, 3]) {
              const mk = (w: number | null) =>
                plan(
                  beginnerRun(
                    strengthLevel,
                    runLevel,
                    {
                      primary_goal: goal,
                      days_per_week: days,
                      strength_days_wish: w,
                    },
                    runs,
                  ),
                  "rebuild",
                );
              const wished = mk(wish);
              const free = mk(null);
              if (wished.status !== "ok" || free.status !== "ok") continue;
              if (trainingDays(free) <= BEGINNER_MAX_DAYS_TOTAL)
                expect(
                  trainingDays(wished),
                  `${name}/${goal}/d${days}/w${wish}/r${runs}`,
                ).toBeLessThanOrEqual(BEGINNER_MAX_DAYS_TOTAL);
            }
  });

  test("the user's own sum of 5 (3 days + 2 runs) stays the old exception, with or without a wish that changes nothing", () => {
    for (const wish of [null, 3]) {
      const t = plan(
        beginnerRun(
          "intermediate",
          "beginner",
          { days_per_week: 3, strength_days_wish: wish },
          2,
        ),
        "rebuild",
      );
      expect(trainingDays(t)).toBe(BEGINNER_DAYS_OVERRIDABLE_ABOVE);
    }
  });
});

describe("OR-61 Nr. 2: fat loss keeps two strength sessions against a wish of 1 (R-F9-04, R-F73-01)", () => {
  const cases: Array<[string, PlannerProfile]> = [
    [
      "strength only",
      p0({ primary_goal: "fat_loss", days_per_week: 4, strength_days_wish: 1 }),
    ],
    [
      "extra",
      withRun(
        {
          primary_goal: "fat_loss",
          days_per_week: 4,
          run_placement: "extra",
          strength_days_wish: 1,
        },
        { runs_per_week: 2 },
      ),
    ],
    [
      "combine",
      withRun(
        {
          primary_goal: "fat_loss",
          days_per_week: 3,
          run_placement: "combine",
          strength_days_wish: 1,
        },
        { runs_per_week: 2 },
      ),
    ],
  ];
  for (const [name, profile] of cases)
    test(`${name}: two strength units and the notice strength_days_wish_raised (mutation: wish ignores the fat-loss minimum)`, () => {
      const t = plan(profile, "rebuild");
      expect(t.status).toBe("ok");
      expect(strengthUnits(t)).toBe(FAT_LOSS_MIN_STRENGTH_SESSIONS);
      const notice = (t.notices ?? []).filter(
        (n) => n.code === "strength_days_wish_raised",
      );
      expect(notice).toHaveLength(1);
      expect(notice[0]!.data).toEqual({
        wish: 1,
        strength_days: FAT_LOSS_MIN_STRENGTH_SESSIONS,
      });
    });

  test("no notice without the conflict: wish 2 for fat loss and wish 1 for muscle gain", () => {
    const fat = plan(
      p0({ primary_goal: "fat_loss", days_per_week: 4, strength_days_wish: 2 }),
      "rebuild",
    );
    expect(strengthUnits(fat)).toBe(2);
    expect(codes(fat)).not.toContain("strength_days_wish_raised");
    const gain = plan(
      p0({ days_per_week: 4, strength_days_wish: 1 }),
      "rebuild",
    );
    expect(strengthUnits(gain)).toBe(1);
    expect(codes(gain)).not.toContain("strength_days_wish_raised");
  });
});

describe("OR-61 Nr. 3: the ramp may leave T below the lower bound, with a notice (R-F24-01)", () => {
  test("beginner, first week: 2 sets per exercise put an upper group below range_min, ramp_below_range names it", () => {
    let found = 0;
    for (const goal of ["muscle_gain", "strength", "general_fitness"] as const)
      for (const days of [3, 4, 5, 6]) {
        const p = p0({
          primary_goal: goal,
          strength_level: "beginner",
          days_per_week: days,
        });
        const t = plan(p, "rebuild");
        if (t.status !== "ok") continue;
        const w = planWeek(t, stateOf(t, { plan_start_date: MON }), p);
        expect(w.modifiers).toContain("ramp");
        const below = Object.entries(w.weekly_sets_target).filter(
          ([g, T]) =>
            g !== "legs" &&
            g !== "legs_front" &&
            g !== "legs_back" &&
            T <
              (t.weekly_sets[g as keyof typeof t.weekly_sets]?.range_min ?? 0),
        );
        const noticed = (w.notices ?? [])
          .filter((n) => n.code === "ramp_below_range")
          .map((n) => String(n.data.group))
          .sort();
        expect(noticed, `${goal} d${days}`).toEqual(
          below.map(([g]) => g).sort(),
        );
        found += below.length;
        for (const n of (w.notices ?? []).filter(
          (x) => x.code === "ramp_below_range",
        ))
          expect(n.data.sets).toBe(
            w.weekly_sets_target[
              n.data.group as keyof typeof w.weekly_sets_target
            ],
          );
      }
    // Mutation: notice removed. The ramp does fall below range_min somewhere.
    expect(found).toBeGreaterThan(0);
  });

  test("no ramp, no notice: an intermediate in week 5 gets none", () => {
    const p = p0({ days_per_week: 4 });
    const t = plan(p, "rebuild");
    const w: WeekScaffold = planWeek(t, stateOf(t), p);
    expect(codes(w)).not.toContain("ramp_below_range");
  });
});

describe("OR-61 Nr. 4: short sessions (OR-56 Nr. 3)", () => {
  test("constants: up to 30 min the budget share may reach 1.40, above the 1.35 of the longer ones", () => {
    expect(SHORT_SESSION_MAX_MIN).toBe(30);
    expect(SHORT_SESSION_MAX_RATIO).toBe(1.4);
    expect(SHORT_SESSION_MAX_RATIO).toBeGreaterThan(TIME_OVERRIDABLE_ABOVE);
  });
});

describe("OR-61 Nr. 5: sharp tests of surviving mutations (review of PR 58)", () => {
  test("run-walk cap counts the run days already behind (mutation: x.day >= planStart → false): Wednesday run behind, Friday kept, Saturday dropped", () => {
    const p = withRun(
      {
        primary_goal: "general_fitness",
        days_per_week: 6,
        session_minutes: 90,
      },
      {
        long_run_weekday: 5,
        base_minutes_per_week: 200,
        longest_run_4w_min: 30,
        long_run_minutes_firm: true,
        run_level: "advanced",
        run_gap: "3to12m",
      },
    );
    const t = plan(p, "rebuild");
    expect(t.days.map((d) => d.run_slot_ids.length)).toEqual([
      0, 0, 1, 0, 1, 1, 0,
    ]);
    const w = planWeek(
      t,
      stateOf(t, {
        run_gap_days: 60,
        today_local: addDays(MON, 3),
        plan_start_date: MON,
      }),
      p,
    );
    expect(w.modifiers).toContain("run_walk");
    expect(w.days.map((d) => d.runs.length)).toEqual([0, 0, 0, 0, 1, 0, 0]);
    // The Wednesday run behind counts as kept: Wednesday + Friday = 2.
    const cap = (w.notices ?? []).find((n) => n.code === "run_walk_capped");
    expect(cap?.data).toEqual({
      kept: 2,
      dropped: 1,
      max: RUN_WALK_SESSIONS_PER_WEEK,
    });
    // Planned from the plan start: the days before it are not behind runs.
    const late = planWeek(
      t,
      stateOf(t, {
        run_gap_days: 60,
        today_local: addDays(MON, 3),
        plan_start_date: addDays(MON, 3),
      }),
      p,
    );
    const lateCap = (late.notices ?? []).find(
      (n) => n.code === "run_walk_capped",
    );
    expect(lateCap?.data.kept).toBe(1);
  });

  test("focus median counts the legs (mutation: only the upper groups): general_fitness, 6 days, focus shoulders", () => {
    const t = plan(
      p0({
        primary_goal: "general_fitness",
        days_per_week: 6,
        focus_muscle_groups: ["shoulders"],
      }),
      "rebuild",
    );
    const T = (g: keyof typeof t.weekly_sets) => t.weekly_sets[g]!.target;
    // Focus with parts (05.12.2026): the shoulders take lateral raises and
    // rear delts and reach the focus cap of 32; chest and back stay at their
    // own start, the legs at 20. The focus clears the median of chest, back
    // and legs, so the margin is no longer unreachable.
    expect([T("chest"), T("back"), T("shoulders"), T("legs")]).toEqual([
      15, 14, 32, 20,
    ]);
    expect(codes(t)).not.toContain("focus_margin_unreachable");
  });

  test("focus median counts the legs: muscle_gain, 3 days, focus chest at 22, back 12, shoulders 18", () => {
    const t = plan(
      p0({
        primary_goal: "muscle_gain",
        days_per_week: 3,
        focus_muscle_groups: ["chest"],
      }),
      "rebuild",
    );
    // Advanced starts in the middle of the range; the focus chest lifts the
    // cap and clears the median of the other groups with the split legs.
    expect(t.weekly_sets.chest!.target).toBe(22);
    expect(t.weekly_sets.back!.target).toBe(12);
    expect(t.weekly_sets.shoulders!.target).toBe(18);
  });

  test("F71 stage 3 with a shoulders focus: slotShare reads the isolation credit (mutation: counted → false)", () => {
    const p = p0({
      primary_goal: "muscle_gain",
      days_per_week: 4,
      session_minutes: 60,
      focus_muscle_groups: ["shoulders"],
    });
    const t = plan(p, "rebuild");
    const w = planWeek(t, stateOf(t, { strength_gap_days: 40 }), p);
    expect(w.modifiers).toContain("reentry_strength");
    expect(w.weekly_sets_target).toMatchObject({
      chest: 10,
      back: 10,
      shoulders: 28,
    });
    expect(
      w.days.map((d) => d.strength?.slots.map((s) => s.sets_target) ?? null),
    ).toEqual([
      [3, 1, 1, 4, 2, 3, 3],
      [3, 2, 2, 2, 2],
      null,
      [3, 1, 4, 2, 4, 3],
      [3, 2, 2, 2, 3],
      null,
      null,
    ]);
  });

  test("taper: the combined run is shortened with the factor, the unit's minutes follow exactly (mutation: strengthOf returns the base)", () => {
    // A run beginner: base minimum 20, so 30 min x factor 0.7 = 21 is kept.
    const p = withRun(
      {
        primary_goal: "strength",
        run_placement: "combine",
        days_per_week: 3,
        session_minutes: 120,
      },
      {
        goal: "5k",
        race_distance_km: 5,
        runs_per_week: 2,
        ...RUN_BEGINNER,
        run_level: "beginner",
      },
    );
    const t = plan(p, "rebuild");
    const w = planWeek(t, stateOf(t, { days_to_race: 9 }), p);
    expect(w.modifiers).toContain("taper");
    let shortened = 0;
    for (const d of w.days) {
      if (!d.strength) continue;
      const s = t.sessions.find(
        (x) => x.session_key === d.strength!.session_key,
      )!;
      if (s.combine_run_min === null) continue;
      const run = d.runs.find((r) => !r.is_race);
      if (run === undefined || run.minutes === s.combine_run_min) continue;
      shortened += 1;
      expect(run.minutes).toBe(21);
      expect(d.strength.combine_run_min).toBe(run.minutes);
      expect(d.strength.planned_min).toBe(
        s.planned_min! - s.combine_run_min + run.minutes,
      );
      // The transition stays in both terms.
      expect(COMBINE_TRANSITION_MIN).toBeGreaterThan(0);
    }
    expect(shortened).toBeGreaterThan(0);
  });
});

describe("OR-61 Nr. 6: planWeek needs the stored profile (types.ts: profile: PlannerProfile)", () => {
  test("a caller outside the type system without the profile fails closed", () => {
    const t = plan(p0(), "rebuild");
    const untyped = planWeek as unknown as (
      t: WeekTemplate,
      s: PlannerState,
      profile?: unknown,
    ) => unknown;
    expect(() => untyped(t, stateOf(t))).toThrow("stored profile");
    expect(() => untyped(t, stateOf(t), null)).toThrow("stored profile");
  });
});
