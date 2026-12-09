/**
 * Tester round 2 (09.12.2026): runs of a planner v2 plan grow beyond their
 * stored start. The planner stores each run's start (e.g. a long run of
 * 45–45); the run week lengthens it with the level the adaptation grants (two
 * well done runs of the type, decoupling at most 5 %), within the slot's time
 * budget, the run type's largest duration, the longest run of four weeks plus
 * 15 minutes, the user's upper limit and the weekly +10 %.
 */
import { describe, expect, it } from "vitest";
import {
  CONTINUOUS_MINUTES,
  grownMinutesMax,
  RUN_TYPE_RPE,
  scheduleRunWeek,
  type AdaptationRun,
  type RunWeekSchedule,
  type WeekRunProfile,
  type WeekSessionInput,
} from "../src/analytics/running/index.js";
import { addDays } from "../src/analytics/period.js";
import { MON, plan, runOnly } from "./analytics-week-planner-fixtures.js";
import {
  TODAY,
  profile,
  run,
  session,
} from "./analytics-running-week-helpers.js";
import type { RunType } from "../src/shared/run-contract.js";

const ctx: {
  experience: "beginner";
  beginner_first_weeks: boolean;
  longest_4w_min: number | null;
  long_cap_min: number;
} = {
  experience: "beginner",
  beginner_first_weeks: false,
  longest_4w_min: 45,
  long_cap_min: 60,
};

describe("grownMinutesMax", () => {
  it("adds the type's step per level on top of the stored start", () => {
    const at = (level: number) =>
      grownMinutesMax({
        run_type: "long",
        range: [45, 45],
        level,
        growth: { budget_min: 180 },
        context: { ...ctx, longest_4w_min: 70, long_cap_min: 85 },
      });
    expect(at(0)).toBe(45);
    expect(at(1)).toBe(55);
    expect(at(2)).toBe(65);
    // the largest long run of a beginner (75), whatever the level
    expect(at(9)).toBe(CONTINUOUS_MINUTES.long.span.beginner.max);
  });

  it("keeps the start without growth (v1, own plans, a changed range)", () => {
    for (const growth of [undefined, null])
      expect(
        grownMinutesMax({
          run_type: "long",
          range: [45, 45],
          level: 3,
          growth,
          context: ctx,
        }),
      ).toBe(45);
  });

  it("never beyond longest run + 15, the user's limit or the time budget", () => {
    const long = (over: Partial<typeof ctx>, budget = 180) =>
      grownMinutesMax({
        run_type: "long",
        range: [45, 45],
        level: 3,
        growth: { budget_min: budget },
        context: { ...ctx, ...over },
      });
    // longest 45 → at most 60, even at level 3 (75)
    expect(long({ longest_4w_min: 45, long_cap_min: 60 })).toBe(60);
    // the user's limit sets long_cap_min (week-context)
    expect(long({ longest_4w_min: 70, long_cap_min: 50 })).toBe(50);
    // the slot's time budget
    expect(long({ longest_4w_min: 70, long_cap_min: 85 }, 55)).toBe(55);
    // rounded down to 5 minutes
    expect(long({ longest_4w_min: 43, long_cap_min: 58 })).toBe(55);
    // never below the start
    expect(long({ longest_4w_min: 20, long_cap_min: 35 })).toBe(45);
  });

  it("holds the start with an unknown longest run and in a beginner's first weeks", () => {
    const at = (over: Partial<typeof ctx>) =>
      grownMinutesMax({
        run_type: "long",
        range: [45, 45],
        level: 2,
        growth: { budget_min: 180 },
        context: { ...ctx, ...over },
      });
    expect(at({ longest_4w_min: null })).toBe(45);
    expect(at({ beginner_first_weeks: true })).toBe(45);
  });

  it("easy runs grow by 5 within the session minutes; recovery and free runs never", () => {
    const easy = (run_type: RunType, budget: number, level = 2) =>
      grownMinutesMax({
        run_type,
        range: [20, 30],
        level,
        growth: { budget_min: budget },
        context: { ...ctx, longest_4w_min: 60, long_cap_min: 75 },
      });
    expect(easy("base", 60)).toBe(40);
    expect(easy("base", 35)).toBe(35);
    expect(easy("base", 60, 9)).toBe(CONTINUOUS_MINUTES.base.span.beginner.max);
    expect(easy("recovery", 60)).toBe(30);
    expect(easy("free", 60)).toBe(30);
    expect(easy("tempo", 60)).toBe(30);
  });
});

/* ---------------------------------------------------------- week planner */

/** A long run done as planned, effort as expected (counts as well done). */
const goodLong = (daysAgo: number, minutes: number): AdaptationRun =>
  run(daysAgo, minutes, "long", TODAY, {
    planned_minutes: minutes,
    rpe: RUN_TYPE_RPE.long.expected!,
  });
const goodBase = (daysAgo: number, minutes: number): AdaptationRun =>
  run(daysAgo, minutes, "base", TODAY, {
    planned_minutes: minutes,
    rpe: RUN_TYPE_RPE.base.expected!,
  });

/**
 * Two weeks of two easy runs of 45 and a long run of 45 minutes (two weeks,
 * so the week is no deload week after three build weeks).
 */
const history = (): AdaptationRun[] =>
  [0, 1].flatMap((w) => [
    goodBase(w * 7 + 5, 45),
    goodBase(w * 7 + 3, 45),
    goodLong(w * 7 + 1, 45),
  ]);

const weekProfile = (over: Partial<WeekRunProfile> = {}) =>
  profile({
    runs_per_week: 3,
    running_experience_months: 6,
    base_minutes_per_week: 60,
    long_run_minutes_max: 180,
    ...over,
  });

const longOf = (week: RunWeekSchedule) =>
  week.runs.find((r) => r.session_run_type === "long");

describe("scheduleRunWeek: the stored start is no ceiling for planner v2", () => {
  const sessions = (growth: WeekSessionInput["growth"]) => [
    session(1, "base", [45, 45], { growth: growth && { budget_min: 60 } }),
    session(2, "base", [45, 45], { growth: growth && { budget_min: 60 } }),
    session(3, "long", [45, 45], { growth }),
  ];

  it("lengthens the long run after two well done long runs and says why", () => {
    const week = scheduleRunWeek({
      today: TODAY,
      profile: weekProfile(),
      history: history(),
      sessions: sessions({ budget_min: 180 }),
    });
    const long = longOf(week)!;
    expect(long.run_type).toBe("long");
    expect(long.minutes).toBe(55);
    // the adapted level is kept, so it is written back (not 0)
    expect(long.level).toBe(1);
    expect(week.check.violations).toEqual([]);
    expect(
      week.notes.some(
        (n) =>
          n.code === "adaptation" &&
          n.text.includes("55 statt 45 Minuten wie zum Planstart"),
      ),
    ).toBe(true);
  });

  it("keeps the start without growth (v1 and own plans), the level still moves", () => {
    const week = scheduleRunWeek({
      today: TODAY,
      profile: weekProfile(),
      history: history(),
      sessions: sessions(null),
    });
    expect(longOf(week)!.minutes).toBe(45);
    expect(longOf(week)!.level).toBe(1);
  });

  it("stops at the user's upper limit", () => {
    const week = scheduleRunWeek({
      today: TODAY,
      profile: weekProfile({ long_run_minutes_max: 50 }),
      history: history(),
      sessions: sessions({ budget_min: 180 }),
    });
    expect(longOf(week)!.minutes).toBe(50);
  });

  it("holds when one of the last two long runs was too hard (no level up)", () => {
    const h = history();
    const i = h.findIndex(
      (r) =>
        r.run_type === "long" && r.workout_date_local === addDays(TODAY, -8),
    );
    h[i] = { ...h[i], rpe: 7 };
    const week = scheduleRunWeek({
      today: TODAY,
      profile: weekProfile(),
      history: h,
      sessions: sessions({ budget_min: 180 }),
    });
    expect(longOf(week)!.minutes).toBe(45);
  });

  it("lengthens the easy runs first so the long run keeps its share", () => {
    // 3 runs: the long run is at most 40 % of the week. Easy runs at their
    // level (35) leave a long run of 46 at most; the week lengthens them
    // (within their minutes and the weekly volume) instead of shortening or
    // converting the long run.
    const h = [0, 1].flatMap((w) => [
      goodBase(w * 7 + 5, 45),
      goodBase(w * 7 + 3, 45),
      goodLong(w * 7 + 1, 50),
    ]);
    const week = scheduleRunWeek({
      today: TODAY,
      profile: weekProfile(),
      history: h,
      sessions: [
        session(1, "base", [30, 45], { growth: { budget_min: 60 } }),
        session(2, "base", [30, 45], { growth: { budget_min: 60 } }),
        session(3, "long", [50, 50], { growth: { budget_min: 180 } }),
      ],
    });
    const long = longOf(week)!;
    expect(long.run_type).toBe("long");
    expect(long.minutes).toBe(60);
    const total = week.runs.reduce((sum, r) => sum + r.minutes, 0);
    expect(long.minutes).toBeLessThanOrEqual(0.4 * total + 1e-6);
    expect(week.check.violations).toEqual([]);
  });
});

/* ------------------------------------------------------------ plan level */

/**
 * A plan of the v2 planner, run for twelve weeks with every run done as
 * planned: the levels go up as `run_week` writes them back (not for a run
 * converted that week), the long run grows from its start in small steps, and
 * no week breaks a rule (weekly volume, long run share, the user's limit, the
 * slot's time budget). Without growth (the old behaviour) it stays shorter.
 */
describe("plan level: a v2 plan's runs grow week by week", () => {
  const cases = [
    {
      name: "beginner, limit 180",
      level: "beginner",
      limit: 180,
      months: 2,
      base: 120,
      longest: 45,
    },
    {
      name: "intermediate, no limit",
      level: "intermediate",
      limit: null,
      months: 24,
      base: 150,
      longest: 60,
    },
    {
      name: "intermediate, limit 70",
      level: "intermediate",
      limit: 70,
      months: 24,
      base: 150,
      longest: 60,
    },
  ] as const;

  const simulate = (c: (typeof cases)[number], grow: boolean) => {
    const template = plan(
      runOnly(
        { days_per_week: 3, session_minutes: 60 },
        {
          run_level: c.level,
          longest_run_4w_min: c.longest,
          base_minutes_per_week: c.base,
          long_run_minutes_max: c.limit,
          runs_per_week: 3,
        },
      ),
    );
    const slots = template.runs.filter((r) => !r.is_race);
    expect(
      slots.some((s) => s.long),
      "plan has a long run",
    ).toBe(true);
    const levels = new Map(slots.map((s) => [s.run_slot_id, 0]));
    const wp = weekProfile({
      running_experience_months: c.months,
      base_minutes_per_week: c.base,
      long_run_minutes_max: c.limit,
      longest_run_4w_min: c.longest,
    });
    const done: AdaptationRun[] = [];
    const longs: number[] = [];
    for (let w = 0; w < 12; w++) {
      const week = scheduleRunWeek({
        today: addDays(MON, 7 * w),
        profile: wp,
        history: done,
        sessions: slots.map((s, i) => ({
          session_id: s.run_slot_id,
          session_order: i + 1,
          session_name: s.long ? "Langer Lauf" : `Lauf ${i + 1}`,
          run_type: s.run_type as RunType,
          template: { level: 0, minutes: [s.minutes_min, s.minutes_max] },
          preferred_weekday: s.weekday,
          level: levels.get(s.run_slot_id)!,
          growth:
            grow && s.placement === "own_day" && s.budget_min > s.minutes_max
              ? { budget_min: s.budget_min }
              : null,
        })),
      });
      expect(week.check.violations, `week ${w}`).toEqual([]);
      const total = week.runs.reduce((sum, r) => sum + r.minutes, 0);
      expect(total).toBeLessThanOrEqual(week.context.volume.minutes + 1e-6);
      const long = week.runs.find((r) => r.run_type === "long");
      if (long) {
        longs.push(long.minutes);
        if (c.limit !== null) expect(long.minutes).toBeLessThanOrEqual(c.limit);
      }
      for (const r of week.runs) {
        const slot = slots.find((s) => s.run_slot_id === r.session_id)!;
        expect(r.minutes).toBeLessThanOrEqual(
          Math.max(slot.minutes_max, slot.budget_min),
        );
        // the server writes the level back only for a run of the session's type
        if (r.run_type === r.session_run_type)
          levels.set(r.session_id, r.level);
        done.push({
          workout_date_local: r.date,
          run_type: r.run_type,
          status: "completed",
          timer_s: r.minutes * 60,
          planned_minutes: r.minutes,
          rpe: RUN_TYPE_RPE[r.run_type].expected ?? 3,
        });
      }
    }
    return longs;
  };

  for (const c of cases)
    it(c.name, () => {
      const longs = simulate(c, true);
      expect(
        longs.length,
        `long runs ${longs.join(",")}`,
      ).toBeGreaterThanOrEqual(6);
      // grows from its start, in small steps …
      expect(
        Math.max(...longs),
        `long runs ${longs.join(",")}`,
      ).toBeGreaterThan(longs[0]);
      for (let w = 1; w < longs.length; w++)
        expect(longs[w] - longs[w - 1]).toBeLessThanOrEqual(15);
      // … and further than the old behaviour (or as far, at the user's limit)
      const before = simulate(c, false);
      expect(Math.max(...longs)).toBeGreaterThanOrEqual(Math.max(...before));
    });
});
