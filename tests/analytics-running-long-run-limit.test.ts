/**
 * The user's upper limit of the long run (`long_run_minutes_max`) holds in
 * the week schedule, also after several successful long runs raised the
 * level (tester round 2, finding 4): the growth rule alone would allow more.
 */
import { describe, expect, it } from "vitest";
import { scheduleRunWeek } from "../src/analytics/running/index.js";
import {
  profile,
  run,
  scheduleInput,
  session,
} from "./analytics-running-week-helpers.js";

/** Two weeks of steady running with a successful 80-minute long run each Sunday. */
const history = [0, 1].flatMap((w) => [
  run(w * 7 + 2, 60),
  run(w * 7 + 4, 60),
  run(w * 7 + 6, 60),
  run(w * 7 + 1, 80, "long", undefined, { planned_minutes: 80, rpe: 4 }),
]);

const sessions = [
  session(1, "base", [50, 60]),
  session(2, "base", [50, 60]),
  session(3, "base", [50, 60]),
  // No stored range (older plan or own plan) and a level several steps up.
  session(4, "long", null, { level: 4 }),
];

const longRun = (max: number | null) => {
  const schedule = scheduleRunWeek(
    scheduleInput({
      profile: profile({ long_run_minutes_max: max }),
      history,
      sessions,
    }),
  );
  return {
    schedule,
    run: schedule.runs.find((r) => r.session_id === "s-4"),
  };
};

describe("long run limit of the user", () => {
  it("without a limit the long run grows beyond 60 minutes", () => {
    const { run: long } = longRun(null);
    expect(long?.run_type).toBe("long");
    expect(long!.minutes).toBeGreaterThan(60);
  });

  it("with a limit of 60 it never runs longer, and says why", () => {
    const { schedule, run: long } = longRun(60);
    expect(schedule.context.long_cap_min).toBe(60);
    expect(schedule.context.long_cap_by_user).toBe(true);
    expect(long).toBeDefined();
    expect(long!.minutes).toBeLessThanOrEqual(60);
    expect(schedule.notes.map((n) => n.text).join(" ")).toContain("Obergrenze");
    expect(schedule.check.violations).toEqual([]);
  });

  it("a limit above the growth rule changes nothing", () => {
    const { schedule } = longRun(240);
    expect(schedule.context.long_cap_by_user).toBe(false);
    expect(schedule.context.long_cap_min).toBe(80 + 15);
  });
});
