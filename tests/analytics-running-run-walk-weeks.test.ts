import { describe, expect, it } from "vitest";
import {
  runLevelCeiling,
  scheduleRunWeek,
  type AdaptationRun,
} from "../src/analytics/running/index.js";
import { addDays } from "../src/analytics/period.js";
import {
  profile,
  run,
  session,
  TODAY,
} from "./analytics-running-week-helpers.js";

/**
 * Fourteen weeks and more of run-walk, each run done as planned (test report
 * 24.12.2026): the easier week came back every week from week 4 on and set
 * the stage to 0 each time.
 */
function runWalkWeeks(
  count: number,
  weeks: number,
  extra: { pain?: boolean; minutes?: number; months?: number } = {},
) {
  let history: AdaptationRun[] = [];
  let today = TODAY;
  let level = 0;
  return Array.from({ length: weeks }, () => {
    const schedule = scheduleRunWeek({
      today,
      profile: profile({
        runs_per_week: count,
        running_experience_months: extra.months ?? null,
        base_minutes_per_week: null,
        long_run_weekday: null,
      }),
      history,
      sessions: Array.from({ length: count }, (_, i) =>
        session(i + 1, "run_walk", [30, 30], { level }),
      ),
      pain_next_day: extra.pain ?? false,
    });
    history = history.concat(
      schedule.runs.map((r) => ({
        workout_date_local: r.date,
        run_type: r.run_type,
        status: "completed" as const,
        timer_s: (extra.minutes ?? r.minutes) * 60,
        planned_minutes: r.minutes,
        rpe: 4,
      })),
    );
    // Written back with the confirmation (`levelChanges`).
    level = schedule.runs[0]!.level;
    today = addDays(today, 7);
    return schedule;
  });
}

const total = (s: ReturnType<typeof scheduleRunWeek>) =>
  s.runs.reduce((sum, r) => sum + r.minutes, 0);

describe("run-walk week after week", () => {
  for (const [name, count, extra] of [
    ["2 runs", 2, {}],
    ["3 runs", 3, {}],
    ["3 runs of 45 minutes", 3, { minutes: 45 }],
    ["4 runs", 4, {}],
    ["2 runs, some experience", 2, { months: 24 }],
  ] as const)
    it(`${name}: the stage goes on, an easier week at most every fourth`, () => {
      const weeks = runWalkWeeks(count, 16, extra);
      const levels = weeks.map((s) => s.runs[0]!.level);
      const top = runLevelCeiling(
        "run_walk",
        extra && "months" in extra ? "intermediate" : "beginner",
      );
      for (let i = 1; i < levels.length; i++)
        expect(levels[i]!, `week ${i + 1}: ${levels}`).toBeGreaterThanOrEqual(
          levels[i - 1]!,
        );
      expect(levels.at(-1)).toBe(top);
      const easier = weeks.flatMap((s, i) => (s.context.deload ? [i] : []));
      expect(easier.length, `easier weeks: ${easier}`).toBeGreaterThan(1);
      expect(easier.length).toBeLessThanOrEqual(4);
      for (let i = 1; i < easier.length; i++)
        expect(easier[i]! - easier[i - 1]!).toBeGreaterThanOrEqual(4);
      for (const [i, s] of weeks.entries()) {
        expect(s.runs).toHaveLength(count);
        expect(s.check.violations).toEqual([]);
        for (const r of s.runs) expect(r.minutes).toBeGreaterThanOrEqual(20);
        // Easier for real, so that the next week is no easier one again.
        if (s.context.deload && !("minutes" in extra))
          expect(total(s)).toBeLessThanOrEqual(0.8 * total(weeks[i - 1]!));
        const said = s.notes.map((n) => n.text).join(" ");
        expect(
          said.includes("nächste Stufe") && said.includes("leichter,"),
        ).toBe(false);
        if (s.context.deload) expect(said).not.toContain("nächste Stufe");
      }
    });

  it("keeps the rhythm at a stage that does not move", () => {
    const weeks = runWalkWeeks(2, 14, { pain: true });
    expect(weeks.every((s) => s.runs[0]!.level === 0)).toBe(true);
    expect(weeks.filter((s) => s.context.deload).length).toBeLessThanOrEqual(3);
  });

  it("asks for no easier week that the stage cannot make easier", () => {
    // 23 minutes is the shortest unit of stage 3: 2 × 23 is over 80 % of 54.
    const at = (level: number) =>
      scheduleRunWeek({
        today: TODAY,
        profile: profile({ runs_per_week: 2, running_experience_months: 3 }),
        history: [0, 1, 2].flatMap((w) =>
          [1, 4].map((d) => run(w * 7 + d, 27, "run_walk")),
        ),
        sessions: [1, 2].map((i) => session(i, "run_walk", null, { level })),
      }).context.deload;
    expect(at(0)).toBe(true);
    expect(at(3)).toBe(false);
  });

  it("does not shorten the units under the usual start outside an easier week", () => {
    const first = runWalkWeeks(3, 1)[0]!;
    expect(first.runs.map((r) => r.minutes)).toEqual([30, 30, 30]);
  });
});

describe("the notes of a session whose stage is taken back in the same week", () => {
  it("does not announce a next stage and an easier one together", () => {
    const history: AdaptationRun[] = [0, 1, 2].flatMap((w) => [
      run(w * 7 + 2, 45, "base"),
      run(w * 7 + 4, 45, "intervals", TODAY, {
        planned_minutes: 45,
        rpe: 7,
      }),
      run(w * 7 + 6, 45, "base"),
    ]);
    const week = scheduleRunWeek({
      today: TODAY,
      profile: profile({ runs_per_week: 3 }),
      history,
      sessions: [
        session(1, "base", [30, 45]),
        session(2, "intervals", null, { level: 1 }),
        session(3, "base", [30, 45]),
      ],
    });
    expect(week.context.deload).toBe(true);
    const own = week.notes.filter((n) => n.session_id === "s-2");
    expect(own.map((n) => n.text).join(" ")).not.toContain("nächste Stufe");
    expect(new Set(own.map((n) => n.text)).size).toBe(own.length);
  });
});
