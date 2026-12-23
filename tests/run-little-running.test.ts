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
    for (const level of ["beginner", null] as const)
      expect(effectiveRunProfile(data(level))).toMatchObject({
        running_experience_months: null,
      });
  });
});
