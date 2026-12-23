/**
 * Owner 23.12.2026: after little running interval and long runs become easy
 * runs of a usual length instead of being cut to minutes or left out; how
 * many runs there are stays the user's. Under a year of running is a
 * beginner, a break is a re-entry. Synthetic data only.
 */
import { describe, expect, it } from "vitest";
import { addDays } from "../src/analytics/period.js";
import {
  runExperience,
  scheduleRunWeek,
  weekContext,
} from "../src/analytics/running/index.js";
import { effectiveRunProfile } from "../src/server/run/week.js";
import {
  TODAY,
  profile,
  run,
  scheduleInput,
  session,
  steadyHistory,
} from "./analytics-running-week-helpers.js";

/** One run of 29 minutes yesterday, nothing else: the week may hold 31. */
const LITTLE = [run(1, 29, "free")];
const TWO = [session(1, "fartlek", [20, 20]), session(2, "long", [47, 47])];

describe("a week after little running", () => {
  for (const [experience, months] of [
    ["someone running for over a year", 12],
    ["someone who did not say how long", null],
  ] as const)
    it(`keeps both runs as easy runs for ${experience}`, () => {
      const schedule = scheduleRunWeek(
        scheduleInput({
          profile: profile({
            runs_per_week: 2,
            running_experience_months: months,
            base_minutes_per_week: null,
          }),
          focus: "strength",
          history: LITTLE,
          sessions: TWO,
        }),
      );
      expect(schedule.context.volume.minutes).toBe(31);
      expect(schedule.dropped).toEqual([]);
      expect(schedule.runs.map((r) => r.run_type)).toEqual(["base", "base"]);
      // The usual shortest easy run of the experience, not a few minutes.
      const usual = months === null ? 20 : 30;
      expect(schedule.runs.map((r) => r.minutes)).toEqual([usual, usual]);
      expect(schedule.check.violations).toEqual([]);
      const texts = schedule.notes.map((n) => n.text).join(" ");
      expect(texts).toContain("Deine 2 Läufe bleiben im Plan");
      expect(texts).not.toContain("entfällt");
      if (months !== null) expect(texts).not.toContain("Einsteiger");
    });

  it("keeps a run with strides at usual length too", () => {
    const schedule = scheduleRunWeek(
      scheduleInput({
        profile: profile({
          runs_per_week: 2,
          running_experience_months: 12,
          base_minutes_per_week: null,
        }),
        focus: "strength",
        history: LITTLE,
        sessions: [session(1, "strides", [45, 45]), TWO[1]!],
      }),
    );
    expect(schedule.dropped).toEqual([]);
    // The strides themselves add seconds, not the 45 minutes of the plan.
    for (const r of schedule.runs) expect(r.minutes).toBeLessThanOrEqual(31);
    expect(schedule.check.violations).toEqual([]);
  });

  it("claims no replacement for a session that is left out", () => {
    // Race taper: the one case where a run still falls away for the volume.
    const schedule = scheduleRunWeek(
      scheduleInput({
        profile: profile({
          goal: "10k",
          race_date: addDays(TODAY, 8),
          runs_per_week: 3,
        }),
        history: steadyHistory(2, 15, 2),
        sessions: [
          session(1, "intervals", [30, 30]),
          session(2, "long", [60, 60]),
          session(3, "base", [30, 30]),
        ],
      }),
    );
    expect(schedule.context.phase).toBe("taper");
    expect(schedule.dropped.length).toBeGreaterThan(0);
    for (const d of schedule.dropped)
      expect(
        schedule.notes
          .filter((n) => n.session_id === d.session_id)
          .map((n) => n.code),
      ).toEqual(["session_dropped"]);
  });
});

describe("who counts as a beginner", () => {
  it("is who has run for under a year, whatever the weekly minutes", () => {
    const of = (
      running_experience_months: number | null,
      base_minutes_per_week: number | null,
    ) => runExperience({ running_experience_months, base_minutes_per_week });
    expect(of(11, 300)).toBe("beginner");
    expect(of(12, null)).toBe("intermediate");
    expect(of(12, 30)).toBe("intermediate");
    expect(of(36, 240)).toBe("advanced");
    expect(of(36, null)).toBe("intermediate");
    expect(of(null, 300)).toBe("beginner");
  });

  it("treats a break named in the setup as a re-entry, not as a beginner", () => {
    const context = weekContext({
      today: TODAY,
      profile: profile({
        running_experience_months: 12,
        base_minutes_per_week: null,
      }),
      history: [],
      returning: true,
    });
    expect(context.experience).toBe("intermediate");
    expect(context.reentry).toBe("restart");
    expect(context.max_hard).toBe(0);
    expect(context.volume.minutes).toBe(60);
    expect(context.notes.map((n) => n.text).join(" ")).toContain(
      "Du steigst nach einer Pause wieder ein",
    );
  });
});

describe("a run profile without the months", () => {
  const data = (run_level: "beginner" | "advanced" | null) =>
    ({
      runProfiles: [{ running_experience_months: null }],
      plans: [
        {
          status: "active",
          activated_at_utc: "2026-03-01T10:00:00Z",
          week_scaffold: {
            kind: "planned",
            profile: { run: { run_level } },
          },
        },
      ],
    }) as never;

  it("takes them from what the setup said, as kept with the plan", () => {
    expect(effectiveRunProfile(data("advanced"))).toMatchObject({
      running_experience_months: 12,
    });
    // "Under a year" has no number: it is never turned into 0.
    for (const level of ["beginner", null] as const)
      expect(effectiveRunProfile(data(level))).toMatchObject({
        running_experience_months: null,
      });
  });
});

/** `count` runs of `minutes` in each of the last three weeks. */
const weeks = (count: number, minutes: number) =>
  [0, 1, 2].flatMap((w) =>
    Array.from({ length: count }, (_, d) => run(w * 7 + d + 1, minutes)),
  );
const texts = (s: ReturnType<typeof scheduleRunWeek>) =>
  s.notes.map((n) => n.text).join(" ");
const FEWER = "kannst du weniger Läufe pro Woche wählen";
const base = (count: number) =>
  Array.from({ length: count }, (_, i) => session(i + 1, "base", [30, 45]));

describe("the reason and the sum of a week whose runs all stay", () => {
  it("names the deload week, with the cut it really is", () => {
    const schedule = scheduleRunWeek(
      scheduleInput({
        profile: profile({ runs_per_week: 6 }),
        history: weeks(6, 32),
        sessions: base(6),
      }),
    );
    expect(schedule.context.deload).toBe(true);
    expect(schedule.context.volume.minutes).toBe(144);
    // Shorter runs, so that the named cut is real: 144 of 192.
    expect(schedule.runs.map((r) => r.minutes)).toEqual([
      24, 24, 24, 24, 24, 24,
    ]);
    const said = texts(schedule);
    expect(said).toContain("Entlastungswoche: 25 %");
    expect(said).not.toContain("wenig gelaufen");
    expect(said).not.toContain(FEWER);
  });

  it("states the real minutes when the shortest runs still ease less", () => {
    const schedule = scheduleRunWeek(
      scheduleInput({
        profile: profile({ runs_per_week: 6 }),
        history: weeks(6, 26),
        sessions: base(6),
      }),
    );
    expect(schedule.context.deload).toBe(true);
    expect(schedule.context.volume.minutes).toBe(117);
    const said = texts(schedule);
    expect(said).toContain("120 statt 156 Minuten");
    expect(said).not.toContain("25 %");
  });

  it("asks for no deload that could not ease anything", () => {
    // 6 × 20 is not under 80 % of 132: the week grows instead.
    const context = weekContext({
      today: TODAY,
      profile: profile({ runs_per_week: 6 }),
      history: weeks(6, 22),
    });
    expect(context.deload).toBe(false);
    expect(context.volume.minutes).toBe(145);
  });

  it("states the minutes beside the volume and offers fewer runs far above it", () => {
    const of = (count: number) =>
      texts(
        scheduleRunWeek(
          scheduleInput({
            profile: profile({
              runs_per_week: count,
              running_experience_months: 12,
              base_minutes_per_week: null,
            }),
            focus: "strength",
            history: LITTLE,
            sessions: base(count),
          }),
        ),
      );
    // 60 minutes against 31
    expect(of(2)).toContain(
      "In den sieben Tagen davor waren es 29 Minuten: Deine 2 Läufe bleiben im Plan, alle kurz und locker, zusammen 60 Minuten. Nach dem Umfang allein wären es 31",
    );
    expect(of(2)).toContain(FEWER);
    // one run at 30 against 31: nothing to say about the sum
    expect(of(1)).not.toContain("Nach dem Umfang allein");
    expect(of(1)).not.toContain(FEWER);
    // 60 against 55: above, but not far above
    const near = texts(
      scheduleRunWeek(
        scheduleInput({
          profile: profile({ runs_per_week: 2 }),
          history: [run(1, 50)],
          sessions: base(2),
        }),
      ),
    );
    expect(near).toContain("zusammen 60 Minuten. Nach dem Umfang allein");
    expect(near).not.toContain(FEWER);
  });
});

describe("a new beginner", () => {
  it("has strides as short as the other runs when the week is full", () => {
    const schedule = scheduleRunWeek(
      scheduleInput({
        profile: profile({
          runs_per_week: 3,
          running_experience_months: 0,
          base_minutes_per_week: null,
        }),
        history: [],
        sessions: [
          session(1, "base", [30, 40]),
          session(2, "intervals", null),
          session(3, "long", [45, 60]),
        ],
      }),
    );
    expect(schedule.runs).toHaveLength(3);
    // 20 minutes easy, the strides themselves on top.
    for (const r of schedule.runs) expect(r.minutes).toBeLessThan(28);
    expect(schedule.check.violations).toEqual([]);
  });
});

describe("a re-entry after a break named in the setup", () => {
  it("starts with the short runs its volume is made for", () => {
    for (const [count, total, short] of [
      [2, 60, null],
      [3, 60, 20],
      [5, 100, 20],
    ] as const) {
      const schedule = scheduleRunWeek({
        ...scheduleInput({
          profile: profile({
            runs_per_week: count,
            running_experience_months: 12,
            base_minutes_per_week: null,
          }),
          history: [],
          sessions: base(count),
        }),
        returning: true,
      });
      expect(schedule.context.experience).toBe("intermediate");
      expect(schedule.context.short_run_minutes).toBe(short);
      expect(schedule.runs).toHaveLength(count);
      expect(minutesOfWeek(schedule), `${count} runs`).toBe(total);
      expect(schedule.check.violations).toEqual([]);
    }
  });
});

const minutesOfWeek = (s: ReturnType<typeof scheduleRunWeek>) =>
  Math.round(s.runs.reduce((sum, r) => sum + r.minutes, 0));

/** Week after week, each one run as planned. */
function weekByWeek(
  count: number,
  weekCount: number,
  start: ReturnType<typeof run>[],
  returning: boolean,
) {
  let history = start;
  let today = TODAY;
  return Array.from({ length: weekCount }, () => {
    const schedule = scheduleRunWeek({
      ...scheduleInput({
        today,
        profile: profile({
          runs_per_week: count,
          running_experience_months: 12,
          base_minutes_per_week: null,
        }),
        history,
        sessions: base(count),
      }),
      returning,
    });
    history = history.concat(
      schedule.runs.map((r) => ({
        workout_date_local: r.date,
        run_type: r.run_type,
        status: "completed" as const,
        timer_s: Math.round(r.minutes * 60),
      })),
    );
    today = addDays(today, 7);
    expect(schedule.check.violations).toEqual([]);
    return schedule;
  });
}

describe("the weeks after a re-entry", () => {
  for (const [count, first] of [
    [3, [60, 66, 72]],
    [5, [100, 110, 121]],
  ] as const) {
    it(`grows ${count} runs no faster than the volume rule`, () => {
      const planned = weekByWeek(count, 10, [], true);
      expect(planned.slice(0, 3).map(minutesOfWeek)).toEqual(first);
      // Never more than a tenth over the week before; after a deload week
      // the volume from before it returns.
      for (let i = 1; i < planned.length; i++) {
        const before = planned[i - 1]!;
        const cap = before.context.deload
          ? minutesOfWeek(planned[i - 2]!)
          : minutesOfWeek(before) * 1.1;
        expect(minutesOfWeek(planned[i]!), `week ${i + 1}`).toBeLessThanOrEqual(
          Math.floor(cap),
        );
      }
      // The deload eases, the growth goes on to the usual 30 minutes.
      expect(planned.filter((s) => s.context.deload).length).toBeLessThan(3);
      const usual = planned.filter(
        (s) => !s.context.deload && s.context.short_run_minutes === null,
      );
      expect(usual.length).toBeGreaterThan(0);
      for (const s of usual)
        for (const r of s.runs) expect(r.minutes).toBeGreaterThanOrEqual(30);
    });
  }

  it("treats a break Arnold sees in the history the same way", () => {
    // Three weeks of running, then nothing for three weeks.
    const before = [0, 1, 2].flatMap((w) =>
      [0, 2, 4].map((d) => run(22 + w * 7 + d, 40)),
    );
    const planned = weekByWeek(5, 3, before, false);
    expect(planned[0]!.context.reentry).toBe("long");
    expect(planned.map((s) => s.context.short_run_minutes)).toEqual([
      20, 22, 24,
    ]);
    expect(planned.map(minutesOfWeek)).toEqual([100, 110, 121]);
  });
});

describe("an unknown number of months", () => {
  it("plans cautiously without claiming anything about the user", () => {
    const said = (months: number | null) =>
      weekContext({
        today: TODAY,
        profile: profile({ running_experience_months: months }),
        history: [],
      }).max_hard_reasons.join(" ");
    expect(said(null)).not.toContain("Einsteiger");
    expect(said(null)).not.toContain("weiß");
    expect(said(5)).toContain("Einsteiger:");
  });
});

/*
 * Coordinator finding 23.12.2026: converted runs stayed at their shortest
 * length, the week stood at runs × 30 minutes below the cap for good and the
 * interval and long runs never came back.
 */
describe("sixteen weeks and more after little running", () => {
  const plan = (count: number) => {
    const types =
      count === 2
        ? (["base", "long"] as const)
        : count === 3
          ? (["base", "intervals", "long"] as const)
          : (["base", "intervals", "base", "base", "long"] as const);
    return types.map((type, i) =>
      session(
        i + 1,
        type,
        type === "intervals" ? null : type === "long" ? [45, 60] : [30, 40],
      ),
    );
  };
  const kinds = [
    ["a re-entry", 12, [], true],
    ["a beginner", 3, [], false],
    ["experience with little volume", 36, LITTLE, false],
  ] as const;

  for (const [who, months, before, returning] of kinds)
    for (const count of [2, 3, 5])
      it(`grows until the plan is back: ${who}, ${count} runs`, () => {
        const sessions = plan(count);
        let history = [...before];
        let today = TODAY;
        const back = new Map<string, number>();
        for (let week = 1; week <= 24; week++) {
          const s = scheduleRunWeek({
            ...scheduleInput({
              today,
              profile: profile({
                runs_per_week: count,
                running_experience_months: months,
                base_minutes_per_week: null,
              }),
              history,
              sessions,
            }),
            returning,
          });
          const at = `week ${week}`;
          const cap = s.context.volume.minutes;
          const total = minutesOfWeek(s);
          expect(s.check.violations, at).toEqual([]);
          expect(s.dropped, at).toEqual([]);
          // Above the cap only as far as the shortest runs add up to.
          if (total > cap)
            for (const r of s.runs)
              expect(r.minutes, at).toBeLessThanOrEqual(30);
          // Every run is a sensible one.
          for (const r of s.runs) expect(r.minutes, at).toBeLessThanOrEqual(75);
          const waiting = s.runs.some(
            (r) =>
              r.run_type !== r.session_run_type &&
              ["intervals", "long"].includes(r.session_run_type),
          );
          // No standing still below the cap while the plan is not back.
          if (waiting && !s.context.deload)
            expect(total, at).toBeGreaterThanOrEqual(cap - 1);
          for (const r of s.runs)
            if (r.run_type === r.session_run_type && !back.has(r.run_type))
              back.set(r.run_type, week);
          history = history.concat(
            s.runs.map((r) => ({
              workout_date_local: r.date,
              run_type: r.run_type,
              status: "completed" as const,
              timer_s: Math.round(r.minutes * 60),
            })),
          );
          today = addDays(today, 7);
        }
        for (const s of sessions) expect(back.has(s.run_type)).toBe(true);
      });
});
