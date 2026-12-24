import { describe, expect, it } from "vitest";
import {
  runLevelCeiling,
  scheduleRunWeek,
  weekContext,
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

/** `weeks` full weeks of 4 × 50 minutes before today, planned or the user's own. */
const fullWeeks = (weeks: number, planned: boolean, today = TODAY) =>
  Array.from({ length: weeks }, (_, w) =>
    [1, 3, 5, 7].map((d) =>
      run(w * 7 + d, 50, "base", today, {
        planned_minutes: planned ? 50 : null,
      }),
    ),
  ).flat();
const deloadOn = (today: string, history: AdaptationRun[]) =>
  weekContext({ today, profile: profile(), history }).deload;

describe("the 3:1 cycle over any history", () => {
  it("is due after three or more build weeks Arnold did not plan", () => {
    for (let weeks = 1; weeks <= 30; weeks++)
      expect(deloadOn(TODAY, fullWeeks(weeks, false)), `${weeks}`).toBe(
        weeks >= 3,
      );
  });

  it("comes every fourth week, also after a year, when the user runs on in full", () => {
    const due: number[] = [];
    for (let weeks = 1; weeks <= 60; weeks++)
      if (deloadOn(TODAY, fullWeeks(weeks, true))) due.push(weeks);
    expect(due).toEqual(Array.from({ length: 15 }, (_, i) => 3 + i * 4));
  });

  for (const own of [1, 2, 3, 4, 5, 6, 8, 9, 10, 12, 25, 26, 27, 30])
    it(`${own} own weeks, then planned by Arnold and run in full: first at once, then every fourth`, () => {
      const start = TODAY;
      let history = fullWeeks(own, false);
      const due: number[] = [];
      for (let w = 0; w < 12; w++) {
        const today = addDays(start, w * 7);
        if (deloadOn(today, history)) due.push(w);
        history = history.concat(fullWeeks(1, true, addDays(today, 7)));
      }
      const first = Math.max(0, 3 - own);
      expect(due).toEqual([first, first + 4, first + 8].filter((w) => w < 12));
    });

  it("says the same from Monday to Thursday, whatever is done by then", () => {
    for (const weeks of [2, 3, 4, 7]) {
      const history = fullWeeks(weeks, true);
      for (let shift = 0; shift < 4; shift++) {
        const today = addDays(TODAY, shift);
        const done = shift > 1 ? [run(-1, 38, "base", TODAY)] : [];
        expect(
          deloadOn(today, [...history, ...done]),
          `${weeks}/${shift}`,
        ).toBe(deloadOn(TODAY, history));
      }
    }
  });

  it("has the same rhythm for whoever plans on another weekday", () => {
    for (let weekday = 0; weekday < 7; weekday++) {
      let history: AdaptationRun[] = [];
      const due: number[] = [];
      for (let w = 0; w < 16; w++) {
        const today = addDays(TODAY, weekday + w * 7);
        if (deloadOn(today, history)) due.push(w);
        history = history.concat(fullWeeks(1, true, addDays(today, 7)));
      }
      expect(due.length, `${weekday}: ${due}`).toBeGreaterThanOrEqual(3);
      for (let i = 1; i < due.length; i++)
        expect(due[i]! - due[i - 1]!, `${weekday}: ${due}`).toBe(4);
    }
  });
});

describe("run-walk units when the week changes", () => {
  const rhythm = (s: ReturnType<typeof scheduleRunWeek>) =>
    s.runs[0]!.plan.prescription.s.slice(1, 3).map((x) => x[2]);

  it("two runs become four: fewer repetitions instead of twice the volume", () => {
    const history = [0, 1, 2, 3].flatMap((w) =>
      [2, 5].map((d) => run(w * 7 + d, w === 2 ? 26 : 36, "run_walk")),
    );
    let level = 5;
    let past = history;
    let before = 72;
    for (let w = 0; w < 6; w++) {
      const today = addDays(TODAY, w * 7);
      const s = scheduleRunWeek({
        today,
        profile: profile({
          runs_per_week: 4,
          running_experience_months: null,
          base_minutes_per_week: null,
        }),
        history: past,
        sessions: [1, 2, 3, 4].map((i) =>
          session(i, "run_walk", [30, 30], { level }),
        ),
        pain_next_day: false,
      });
      expect(s.runs).toHaveLength(4);
      // The first week cannot get under four times the shortest unit.
      expect(total(s), `week ${w + 1}`).toBeLessThanOrEqual(
        w === 0 ? 4 * 22 : before * 1.1 + 1e-6,
      );
      expect(s.runs[0]!.level).toBe(5);
      if (!s.context.deload) before = total(s);
      level = s.runs[0]!.level;
      past = past.concat(
        s.runs.map((r) => ({
          ...run(0, r.minutes, "run_walk", r.date),
          planned_minutes: r.minutes,
        })),
      );
    }
  });

  it("one missed run does not shorten the units of the next week", () => {
    const history = [0, 1, 2].flatMap((w) =>
      (w === 0 ? [2, 5] : [2, 4, 6]).map((d) => run(w * 7 + d, 34, "run_walk")),
    );
    const s = scheduleRunWeek({
      today: TODAY,
      profile: profile({ runs_per_week: 3, running_experience_months: 3 }),
      history,
      sessions: [1, 2, 3].map((i) =>
        session(i, "run_walk", [30, 30], { level: 2 }),
      ),
    });
    for (const r of s.runs) expect(r.minutes).toBeGreaterThanOrEqual(30);
  });

  it("an easier week keeps the rhythm of an experienced runner too", () => {
    const weeks = runWalkWeeks(3, 16, { months: 24 });
    const easier = weeks.flatMap((s, i) => (s.context.deload ? [i] : []));
    expect(easier.length).toBeGreaterThan(1);
    for (const i of easier)
      expect(rhythm(weeks[i]!), `week ${i + 1}`).toEqual(rhythm(weeks[i - 1]!));
  });
});
