/**
 * Whole running blocks up to and past the race (review of 25.12.2026): the
 * plan as the planner builds it, then the run week Arnold proposes every seven
 * days, each run done as planned (`helpers/run-block.ts`). One test per
 * finding, then many runners. All values are invented.
 */
import { describe, expect, it } from "vitest";
import { addDays, daysBetween } from "../src/analytics/period";
import { planWeek, standardStateFor } from "../src/analytics/planner/week";
import type { PlannerProfile } from "../src/analytics/planner/types";
import {
  isHardRun,
  openPlanUnits,
  scheduleRunWeek,
  weekContext,
} from "../src/analytics/running/index";
import { runOnly, withRun, type Run } from "./analytics-week-planner-fixtures";
import {
  BLOCK_START,
  planOf,
  runBlock,
  type BlockWeek,
} from "./helpers/run-block";
import {
  profile,
  run,
  session,
  steadyHistory,
  TODAY,
} from "./analytics-running-week-helpers";

const KM = { "5k": 5, "10k": 10, half_marathon: 21.1 } as const;
type Goal = keyof typeof KM;
/** The race on the Sunday of this week of the block. */
const race = (goal: Goal, week: number): Partial<Run> => ({
  goal,
  race_date: addDays(BLOCK_START, week * 7 - 1),
  race_distance_km: KM[goal],
});
/** Runs regularly for years, no minutes named: what the setup usually knows. */
const REGULAR: Partial<Run> = {
  run_level: "advanced",
  base_minutes_per_week: null,
  longest_run_4w_min: null,
  runs_regularly: true,
  experience_months: 36,
};
const block = (p: PlannerProfile, weeks: number, months: number | null = 36) =>
  runBlock({ profile: p, months, weeks });
const longSlot = (w: BlockWeek) =>
  w.schedule.runs.find((r) => r.session_run_type === "long");
const hard = (w: BlockWeek) =>
  w.schedule.runs.filter((r) => isHardRun(r.run_type));

const HM_PROFILE = runOnly(
  { days_per_week: 4 },
  { ...REGULAR, ...race("half_marathon", 12), runs_per_week: 4 },
);
const HM = block(HM_PROFILE, 15);

describe("A: the taper of a half marathon", () => {
  const usual = HM.weeks[8]!.total;
  it("keeps one hard run a week, with about half the repetitions", () => {
    const before = HM.weeks[8]!.schedule.runs.find(
      (r) => r.session_run_type === "threshold_intervals",
    )!;
    for (const w of [HM.weeks[10]!, HM.weeks[11]!]) {
      expect(w.schedule.context.phase).toBe("taper");
      expect(hard(w)).toHaveLength(1);
      expect(hard(w)[0]!.intense_minutes!).toBeLessThan(
        before.intense_minutes!,
      );
    }
  });
  it("takes the volume down once: about 70, then 50 %, and drops no run but for the race", () => {
    expect(HM.weeks[10]!.total / usual).toBeGreaterThan(0.6);
    expect(HM.weeks[10]!.total / usual).toBeLessThan(0.75);
    expect(HM.weeks[11]!.total / usual).toBeGreaterThan(0.4);
    expect(HM.weeks[11]!.total / usual).toBeLessThan(0.55);
    expect(HM.weeks[10]!.schedule.runs).toHaveLength(4);
    expect(HM.weeks[11]!.schedule.runs).toHaveLength(3);
  });
});

describe("B: the long run", () => {
  it("grows over the block and stays the longest run", () => {
    const longs = HM.weeks
      .slice(0, 10)
      .filter((w) => !w.schedule.context.deload)
      .map((w) => longSlot(w)!);
    expect(longs.every((r) => r.run_type === "long")).toBe(true);
    expect(Math.max(...longs.map((r) => r.minutes))).toBeGreaterThanOrEqual(
      longs[0]!.minutes + 10,
    );
    expect(longs.at(-2)!.minutes).toBeGreaterThan(longs[0]!.minutes);
  });
  it("comes back from an easy run after little running", () => {
    const { weeks } = block(
      runOnly(
        { days_per_week: 3 },
        {
          ...REGULAR,
          ...race("half_marathon", 14),
          runs_per_week: 3,
          base_minutes_per_week: 60,
          longest_run_4w_min: 30,
        },
      ),
      11,
    );
    for (const w of weeks.slice(1).filter((x) => !x.schedule.context.deload))
      expect(longSlot(w)!.minutes, `week ${w.week}`).toBeGreaterThanOrEqual(
        Math.max(
          ...w.schedule.runs
            .filter((r) => r.run_type === "base")
            .map((r) => r.minutes),
        ) - 1,
      );
  });
});

describe("C: run-walk", () => {
  const p = runOnly(
    { days_per_week: 3 },
    {
      run_level: "beginner",
      run_gap: "never",
      base_minutes_per_week: null,
      longest_run_4w_min: null,
      runs_per_week: 3,
      experience_months: null,
    },
  );
  it("ends in running without breaks: 20 minutes first, then up to 30 and on", () => {
    const { weeks } = block(p, 26, null);
    const first = weeks.findIndex((w) =>
      w.schedule.runs.every((r) => r.run_type === "base"),
    );
    expect(first).toBeGreaterThan(6);
    expect(first).toBeLessThan(16);
    expect(weeks[first]!.schedule.runs.map((r) => r.minutes)).toEqual([
      20, 20, 20,
    ]);
    expect(weeks[first]!.schedule.notes.map((n) => n.text).join(" ")).toContain(
      "ohne Gehpausen",
    );
    for (const [i, w] of weeks.slice(first).entries()) {
      for (const r of w.schedule.runs) expect(r.run_type).toBe("base");
      if (i > 0 && i < 3)
        expect(
          w.schedule.runs[0]!.minutes -
            weeks[first + i - 1]!.schedule.runs[0]!.minutes,
        ).toBeLessThanOrEqual(6);
    }
    expect(weeks.at(-2)!.schedule.runs[0]!.minutes).toBeGreaterThan(30);
  });
  it("does not go on without the answer about pain the next day", () => {
    const sessions = [session(1, "run_walk", [30, 30], { level: 8 })];
    const history = [
      run(2, 43, "run_walk", undefined, { rpe: 4, planned_minutes: 43 }),
      run(5, 43, "run_walk", undefined, { rpe: 4, planned_minutes: 43 }),
    ];
    const of = (pain_next_day: boolean | null) =>
      scheduleRunWeek({
        today: TODAY,
        profile: profile({ runs_per_week: 1, running_experience_months: null }),
        history,
        sessions,
        pain_next_day,
      }).runs[0]!.run_type;
    expect(of(null)).toBe("run_walk");
    expect(of(true)).toBe("run_walk");
    expect(of(false)).toBe("base");
  });
});

describe("D: plan card and first week", () => {
  for (const [name, months, over] of [
    ["regular", 36, REGULAR],
    ["a year", 12, { ...REGULAR, experience_months: 12 }],
    [
      "a beginner",
      null,
      { ...REGULAR, run_level: "beginner", experience_months: null },
    ],
  ] as const)
    it(`name the same minutes: ${name}`, () => {
      const { template, weeks } = block(
        runOnly(
          { days_per_week: 3 },
          { ...over, ...race("10k", 10), runs_per_week: 3 },
        ),
        1,
        months,
      );
      for (const r of weeks[0]!.schedule.runs) {
        // Strides stand in for a beginner's hard runs in the first weeks.
        if (r.run_type !== r.session_run_type) continue;
        const slot = template.runs.find((s) => s.run_slot_id === r.session_id)!;
        expect(r.minutes, r.session_id).toBeGreaterThanOrEqual(
          slot.minutes_min - 1,
        );
        expect(r.minutes, r.session_id).toBeLessThanOrEqual(
          slot.minutes_max + 6,
        );
      }
      expect(longSlot(weeks[0]!)!.run_type).toBe("long");
    });
});

describe("E: the long run lies at the weekend when one of the running days does", () => {
  it("for every set of running days with a free Saturday or Sunday", () => {
    let checked = 0;
    for (let mask = 1; mask < 128; mask++) {
      const days = [1, 2, 3, 4, 5, 6, 7].filter(
        (d) => mask & (1 << (d - 1)),
      ) as NonNullable<Run["run_weekdays"]>;
      if (days.length < 2 || days.length > 5 || !days.some((d) => d >= 6))
        continue;
      const { template } = planOf(
        runOnly(
          { days_per_week: days.length },
          {
            ...REGULAR,
            ...race("half_marathon", 12),
            runs_per_week: days.length,
            run_weekdays: days,
          },
        ),
      );
      const long = template.runs.find((r) => r.long);
      if (!long) continue;
      checked++;
      expect(long.weekday, `${days}`).toBeGreaterThanOrEqual(6);
    }
    expect(checked).toBeGreaterThan(40);
  });
});

describe("F and H: the deload week", () => {
  it("keeps the long and a hard run, shorter", () => {
    const deloads = HM.weeks.filter((w) => w.schedule.context.deload);
    expect(deloads.length).toBeGreaterThan(1);
    for (const w of deloads) {
      expect(hard(w).length, `week ${w.week}`).toBeGreaterThan(0);
      expect(longSlot(w)!.run_type, `week ${w.week}`).toBe("long");
    }
  });
  it("is never the week right before the taper", () => {
    for (let weeks = 7; weeks <= 18; weeks++) {
      const b = block(
        runOnly(
          { days_per_week: 4 },
          { ...REGULAR, ...race("half_marathon", weeks), runs_per_week: 4 },
        ),
        weeks,
      );
      const taper = b.weeks.findIndex(
        (w) => w.schedule.context.phase === "taper",
      );
      expect(
        b.weeks[taper - 1]!.schedule.context.deload,
        `${weeks} weeks`,
      ).toBe(false);
    }
  });
});

describe("after the race", () => {
  it("the second week after a half marathon is not a full one", () => {
    const usual = HM.weeks[8]!.total;
    const second = HM.weeks[13]!;
    expect(second.total).toBeLessThan(0.9 * usual);
    expect(hard(second).length).toBeLessThanOrEqual(1);
  });
  it("only a run in the recovery is the first one after the race", () => {
    const { template } = HM;
    const lengths = (days_since_race: number) => {
      const today = addDays(BLOCK_START, 84);
      const state = {
        ...standardStateFor(template, BLOCK_START),
        week_start_local: today,
        today_local: today,
        last_race_distance: "half_marathon" as const,
        days_since_race,
      };
      return planWeek(template, state, HM_PROFILE)
        .days.flatMap((d) => d.runs)
        .map((r) => r.minutes);
    };
    expect(lengths(1)[0]!).toBeLessThanOrEqual(30);
    expect(lengths(22)[0]!).toBeGreaterThan(30);
  });
});

describe("the days right before the race", () => {
  it("hold nothing over 30 minutes two days before, 20 the day before", () => {
    for (let weekday = 0; weekday < 7; weekday++) {
      const { weeks } = block(
        runOnly(
          { days_per_week: 6 },
          {
            ...REGULAR,
            goal: "10k",
            race_date: addDays(BLOCK_START, 56 + weekday),
            race_distance_km: 10,
            runs_per_week: 6,
          },
        ),
        10,
      );
      for (const r of weeks.flatMap((w) => w.schedule.runs)) {
        const left = daysBetween(r.date, addDays(BLOCK_START, 56 + weekday));
        if (left === 2) expect(r.minutes).toBeLessThanOrEqual(31);
        if (left === 1) expect(r.minutes).toBeLessThanOrEqual(21);
      }
    }
  });
  it("in the planner's own week too", () => {
    const p = runOnly(
      { days_per_week: 6 },
      { ...REGULAR, ...race("10k", 8), runs_per_week: 6 },
    );
    const { template } = planOf(p);
    const today = addDays(BLOCK_START, 49);
    const week = planWeek(
      template,
      {
        ...standardStateFor(template, BLOCK_START),
        week_start_local: today,
        today_local: today,
        days_to_race: 6,
      },
      p,
    );
    expect(
      Math.max(0, ...week.days[4]!.runs.map((r) => r.minutes)),
    ).toBeLessThanOrEqual(30);
  });
});

it("over a year without running starts with walking breaks, also after years", () => {
  const { template } = planOf(
    runOnly(
      { days_per_week: 3 },
      { ...REGULAR, run_gap: "gt12m", runs_regularly: false, runs_per_week: 3 },
    ),
  );
  expect(template.runs.map((r) => r.run_type)).toEqual([
    "run_walk",
    "run_walk",
    "run_walk",
  ]);
});

it("30 minutes per training are the strength's: the runs of a half marathon plan keep their length", () => {
  const lengths = (session_minutes: number) =>
    planOf(
      runOnly(
        { days_per_week: 3, session_minutes },
        { ...REGULAR, ...race("half_marathon", 12), runs_per_week: 3 },
      ),
    ).sessions.map((s) => s.template.minutes);
  expect(lengths(30)).toEqual(lengths(60));
});

it("the open units of a race week make room for the race", () => {
  const unit = (
    kind: "run" | "strength",
    session_id: string,
    weekday: number,
    demanding = false,
  ) => ({
    kind,
    session_id,
    name: session_id,
    weekday,
    order: weekday,
    demanding,
  });
  const open = openPlanUnits({
    week_start: "2026-03-02",
    today: "2026-03-02",
    since: "2026-01-01",
    units: [
      unit("run", "tempo", 2, true),
      unit("run", "hard", 5, true),
      unit("run", "easy", 6),
      unit("strength", "legs", 7),
      unit("run", "long", 7, true),
    ],
    trainings: [],
    race: { date: "2026-03-08", until: "2026-03-17" },
  });
  expect(open.map((u) => u.session_id)).toEqual(["tempo"]);
});

it("a race entered during a plan still counts the block from its start", () => {
  const today = addDays(BLOCK_START, 21);
  const input = {
    today,
    profile: profile({ goal: "10k", race_date: addDays(today, 30) }),
    history: steadyHistory(3, 40, 4, today),
  };
  expect(
    weekContext({ ...input, block_start: BLOCK_START }).notes.map(
      (n) => n.code,
    ),
  ).not.toContain("short_block");
  expect(
    weekContext({ ...input, block_start: today }).notes.map((n) => n.code),
  ).toContain("short_block");
});

/* ------------------------------------------------- many runners */

describe("many runners, whole blocks to the race and after it", () => {
  const LEVELS = [
    [
      "years",
      36,
      {
        run_level: "advanced",
        experience_months: 36,
        run_gap: "none",
        runs_regularly: true,
      },
    ],
    [
      "a year",
      12,
      {
        run_level: "advanced",
        experience_months: 12,
        run_gap: "lt3m",
        runs_regularly: false,
      },
    ],
    [
      "break",
      12,
      {
        run_level: "advanced",
        experience_months: 12,
        run_gap: "3to12m",
        runs_regularly: false,
      },
    ],
    [
      "long break",
      36,
      {
        run_level: "advanced",
        experience_months: 36,
        run_gap: "gt12m",
        runs_regularly: false,
      },
    ],
    [
      "beginner",
      null,
      {
        run_level: "beginner",
        experience_months: null,
        run_gap: "none",
        runs_regularly: true,
      },
    ],
    [
      "never",
      null,
      {
        run_level: "beginner",
        experience_months: null,
        run_gap: "never",
        runs_regularly: false,
      },
    ],
    ["stored", 12, { run_level: "advanced", run_gap: "none" }],
  ] as const;
  const BASES = [
    [null, null],
    [30, 30],
    [100, 45],
    [220, 90],
  ] as const;
  for (const [name, months, level] of LEVELS)
    it(`${name}: every week holds the rules`, () => {
      let blocks = 0;
      const wrong: string[] = [];
      for (const goal of ["fitness", "5k", "10k", "half_marathon"] as const)
        for (const [base, longest] of BASES)
          for (const runs of [1, 2, 3, 4, 5]) {
            const minutes = blocks % 2 ? 30 : 60;
            const strength = blocks % 4 < 2 ? 0 : 3;
            const over: Partial<Run> = {
              ...level,
              ...(goal === "fitness" ? {} : race(goal, 9 + (blocks % 6))),
              runs_per_week: runs,
              base_minutes_per_week: base,
              longest_run_4w_min: longest,
            };
            const p = strength
              ? withRun(
                  {
                    days_per_week: Math.min(7, strength + runs),
                    strength_days_wish: strength,
                    session_minutes: minutes,
                  },
                  over,
                )
              : runOnly(
                  { days_per_week: runs, session_minutes: minutes },
                  over,
                );
            blocks++;
            const at = `${goal} ${base} ${runs}x ${minutes} min strength ${strength}`;
            const b = runBlock({
              profile: p,
              months,
              weeks: 16,
              // Some miss a run now and then, some a whole week.
              does: (week, date) =>
                blocks % 3 !== 0 ||
                (week !== 6 && date.charCodeAt(9) % 5 !== 0),
            });
            if (b.template.status !== "ok" || b.sessions.length === 0) continue;
            for (const w of b.weeks) {
              const say = (what: string) =>
                wrong.push(`${at} week ${w.week}: ${what}`);
              const left = w.days_to_race;
              const inRace = left !== null && left >= 0 && left < 7;
              if (w.schedule.check.violations.length)
                say(w.schedule.check.violations.map((v) => v.text).join(" "));
              // The number of runs stays the user's; the race is one of them.
              const due = b.sessions.length - (inRace ? 1 : 0);
              if (w.schedule.runs.length < due)
                say(`${w.schedule.runs.length} of ${due} runs`);
              for (const r of w.schedule.runs) {
                if (!(r.minutes >= 15 && r.minutes <= 151))
                  say(`${r.run_type} of ${r.minutes} minutes`);
                const before = over.race_date
                  ? daysBetween(r.date, over.race_date)
                  : null;
                if (before === null) continue;
                if (
                  before > 0 &&
                  before < 3 &&
                  (isHardRun(r.run_type) || r.minutes > 31)
                )
                  say(`${r.run_type} ${r.minutes} at D-${before}`);
                if (before === 0 || before === -1)
                  say("a run on the race day or right after");
                if (r.run_type === "long" && before > 0 && before < 7)
                  say("long run in the last week");
              }
            }
          }
      expect(wrong.slice(0, 15), `${wrong.length} in ${blocks} blocks`).toEqual(
        [],
      );
      expect(blocks).toBe(80);
    }, 120_000);
});
