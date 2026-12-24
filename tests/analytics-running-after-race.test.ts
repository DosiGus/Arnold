import { describe, expect, it } from "vitest";
import {
  scheduleRunWeek,
  type AdaptationRun,
  type RaceGoal,
  type ScheduleRunWeekInput,
} from "../src/analytics/running/index.js";
import { isHardRun } from "../src/analytics/running/index.js";
import { addDays, daysBetween } from "../src/analytics/period.js";
import {
  POST_RACE_FIRST_RUN_MAX_MIN,
  POST_RACE_NO_HARD_DAYS,
} from "../src/analytics/planner/constants.js";
import {
  profile,
  run,
  steadyHistory,
  TODAY,
  typicalSessions,
} from "./analytics-running-week-helpers.js";

/**
 * After a race (F103): the run week holds what the planner's week always did.
 * Test report 24.12.2026: two days after a half marathon it planned a
 * threshold run and a long run.
 */

const RACE_M = { "5k": 5000, "10k": 10_000, half_marathon: 21_097 } as const;
const RACE_MIN = { "5k": 25, "10k": 52, half_marathon: 115 } as const;
const TAPER_DAYS = { "5k": 7, "10k": 10, half_marathon: 14 } as const;
/** Usual week: 4 × 50 minutes. */
const USUAL = 200;

type Known = "run" | "date" | "both";

/** `ago` days after the race; the usual weeks end before the taper. */
function week(
  distance: RaceGoal,
  ago: number,
  known: Known,
  extra: Partial<ScheduleRunWeekInput> = {},
) {
  const race = addDays(TODAY, -ago);
  const taper = known === "run" ? 0 : TAPER_DAYS[distance];
  const history: AdaptationRun[] = [
    ...steadyHistory(4, 50, 4, addDays(race, -taper)),
    // The taper: a shorter run every other day.
    ...Array.from({ length: Math.floor((taper - 1) / 2) }, (_, i) =>
      run(ago + 2 + i * 2, 30),
    ),
  ];
  if (known !== "date")
    history.push(
      run(ago, RACE_MIN[distance], "test", TODAY, {
        distance_m: RACE_M[distance],
      }),
    );
  return scheduleRunWeek({
    today: TODAY,
    profile: profile({
      goal: known === "run" ? "fitness" : distance,
      race_date: known === "run" ? null : race,
    }),
    history,
    sessions: typicalSessions(),
    ...extra,
  });
}

const minutes = (s: ReturnType<typeof scheduleRunWeek>) =>
  s.runs.reduce((sum, r) => sum + r.minutes, 0);

describe("the run week after a race", () => {
  for (const distance of ["5k", "10k", "half_marathon"] as const)
    for (const known of ["run", "date", "both"] as const)
      it(`${distance}, known by ${known}: easy first, nothing hard, less volume`, () => {
        for (let ago = 1; ago <= POST_RACE_NO_HARD_DAYS[distance]; ago++) {
          const s = week(distance, ago, known);
          const where = `${ago} days after`;
          const race = addDays(TODAY, -ago);
          expect(s.check.violations, where).toEqual([]);
          expect(s.runs, where).toHaveLength(4);
          expect(s.context.deload, where).toBe(false);
          for (const r of s.runs)
            if (daysBetween(race, r.date) <= POST_RACE_NO_HARD_DAYS[distance])
              expect(
                isHardRun(r.run_type) || r.run_type === "long",
                where,
              ).toBe(false);
          const first = s.runs[0]!;
          expect(first.minutes, where).toBeLessThanOrEqual(
            POST_RACE_FIRST_RUN_MAX_MIN,
          );
          expect(["base", "recovery"], where).toContain(first.run_type);
          expect(daysBetween(race, first.date), where).toBeGreaterThan(1);
          expect(minutes(s), where).toBeLessThanOrEqual(0.8 * USUAL);
          expect(s.notes.map((n) => n.code)).toContain("post_race");
        }
      });

  it("is over after the days of the distance", () => {
    for (const distance of ["5k", "10k", "half_marathon"] as const) {
      const s = week(distance, POST_RACE_NO_HARD_DAYS[distance] + 1, "both");
      expect(s.context.recoveries).toEqual([]);
      expect(s.notes.map((n) => n.code)).not.toContain("post_race");
    }
  });

  it("limits only the first run: later ones keep their length", () => {
    const done = week("half_marathon", 5, "run", {
      history: [
        ...steadyHistory(4, 50, 4, addDays(TODAY, -5)),
        run(5, 115, "test", TODAY, { distance_m: 21_097 }),
        run(2, 25),
      ],
    });
    expect(done.runs[0]!.minutes).toBeGreaterThan(POST_RACE_FIRST_RUN_MAX_MIN);
  });

  it("holds for the days after a race inside the planned week", () => {
    const race = addDays(TODAY, 2);
    const s = scheduleRunWeek({
      today: TODAY,
      profile: profile({ goal: "10k", race_date: race }),
      history: steadyHistory(4, 50),
      sessions: typicalSessions(),
    });
    const after = s.runs.filter((r) => daysBetween(race, r.date) > 0);
    expect(after.length).toBeGreaterThan(0);
    for (const r of after) {
      expect(isHardRun(r.run_type) || r.run_type === "long").toBe(false);
      expect(daysBetween(race, r.date)).toBeGreaterThan(1);
    }
    expect(after[0]!.minutes).toBeLessThanOrEqual(POST_RACE_FIRST_RUN_MAX_MIN);
    expect(s.check.violations).toEqual([]);
  });

  it("does not call the lower volume little running", () => {
    const said = week("half_marathon", 2, "both")
      .notes.map((n) => n.text)
      .join(" ");
    expect(said).not.toContain("wenn du mehr läufst");
    expect(said).not.toContain("schrittweise wächst");
    expect(said).not.toContain("nächste Stufe");
  });
});
