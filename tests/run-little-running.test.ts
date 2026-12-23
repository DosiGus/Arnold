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
    expect(effectiveRunProfile(data("beginner"))).toMatchObject({
      running_experience_months: 0,
    });
    // Nothing said at all: unknown stays unknown.
    expect(effectiveRunProfile(data(null))).toMatchObject({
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
    expect(schedule.runs.map((r) => r.minutes)).toEqual([
      30, 30, 30, 30, 30, 30,
    ]);
    const said = texts(schedule);
    expect(said).toContain("Entlastungswoche: Deine 6 Läufe bleiben");
    expect(said).toContain("180 statt 192 Minuten");
    expect(said).not.toContain("25 %");
    expect(said).not.toContain("wenig gelaufen");
    expect(said).not.toContain(FEWER);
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
    for (const [count, total] of [
      [2, 60],
      [3, 60],
      [5, 100],
    ]) {
      const schedule = scheduleRunWeek({
        ...scheduleInput({
          profile: profile({
            runs_per_week: count,
            running_experience_months: 12,
            base_minutes_per_week: null,
          }),
          history: [],
          sessions: base(count!),
        }),
        returning: true,
      });
      expect(schedule.context.experience).toBe("intermediate");
      expect(schedule.context.length_experience).toBe("beginner");
      expect(schedule.runs).toHaveLength(count!);
      expect(
        schedule.runs.reduce((sum, r) => sum + r.minutes, 0),
        `${count} runs`,
      ).toBe(total);
      expect(schedule.check.violations).toEqual([]);
    }
  });
});

describe("an answer of under a year", () => {
  it("is a beginner, not an unknown", () => {
    const hard = (months: number | null) =>
      weekContext({
        today: TODAY,
        profile: profile({ running_experience_months: months }),
        history: [],
      })
        .notes.concat()
        .map((n) => n.text)
        .join(" ");
    expect(hard(0)).toContain("als Einsteiger");
    expect(hard(0)).not.toContain("noch nicht");
    expect(hard(null)).not.toContain("als Einsteiger");
  });
});
