/**
 * W6-08 (ARN-WP): step target as a hint (F95). R-F95-03 .. -06. All values
 * invented.
 */
import { describe, expect, it } from "vitest";
import {
  NO_WATCH_MESSAGE_DE,
  round500,
  stepTarget,
  type StepDay,
  type StepTargetInput,
} from "../src/analytics/planner/steps";

const TODAY = "2026-12-14";

/** The seven days 07.12. to 13.12., one value each. */
function week(values: readonly (number | null)[]): StepDay[] {
  return values.map((steps, i) => ({
    local_date: `2026-12-${String(7 + i).padStart(2, "0")}`,
    steps,
  }));
}

const input = (over: Partial<StepTargetInput> = {}): StepTargetInput => ({
  today_local: TODAY,
  days: week([6000, 6000, 6000, 6000, 6000, 6000, 6000]),
  age_years: 35,
  garmin_step_goal: null,
  previous: null,
  ...over,
});

describe("round500", () => {
  it("rounds to the nearest 500, a half up", () => {
    expect(round500(7249)).toBe(7000);
    expect(round500(7250)).toBe(7500);
    expect(round500(7749)).toBe(7500);
    expect(round500(7750)).toBe(8000);
    expect(round500(0)).toBe(0);
  });
});

describe("stepTarget", () => {
  it("R-F95-03: first target is round500(avg7 + 1000)", () => {
    const r = stepTarget(input());
    expect(r.status).toBe("target");
    expect(r.avg7).toBe(6000);
    expect(r.target).toBe(7000);
    expect(r.goal).toBe(10000);
    const odd = stepTarget(
      input({ days: week([6100, 6200, 6300, 6400, 6500, 6600, 6700]) }),
    );
    expect(odd.target).toBe(round500(6400 + 1000));
  });

  it("R-F95-03: the target never exceeds the goal", () => {
    const r = stepTarget(
      input({ days: week([9600, 9600, 9600, 9600, 9600, 9600, 9600]) }),
    );
    expect(r.status).toBe("target");
    expect(r.target).toBe(10000);
  });

  it("R-F95-03: average at the goal gives praise and no new target", () => {
    const at = stepTarget(
      input({ days: week([10000, 10000, 10000, 10000, 10000, 10000, 10000]) }),
    );
    expect(at.status).toBe("praise");
    expect(at.target).toBe(10000);
    const below = stepTarget(
      input({ days: week([9999, 10000, 10000, 10000, 10000, 10000, 10000]) }),
    );
    expect(below.status).toBe("target");
  });

  it("R-F95-03: from 60 years the goal is 8000, unknown age is 10000", () => {
    const days = week([7600, 7600, 7600, 7600, 7600, 7600, 7600]);
    expect(stepTarget(input({ days, age_years: 60 })).goal).toBe(8000);
    expect(stepTarget(input({ days, age_years: 60 })).target).toBe(8000);
    expect(stepTarget(input({ days, age_years: 59 })).goal).toBe(10000);
    expect(stepTarget(input({ days, age_years: null })).goal).toBe(10000);
    const praise = stepTarget(
      input({
        days: week([8000, 8000, 8000, 8000, 8000, 8000, 8000]),
        age_years: 72,
      }),
    );
    expect(praise.status).toBe("praise");
  });

  it("R-F95-04: raising needs 14 days since the last target", () => {
    const days = week([7000, 7000, 7000, 7000, 7000, 7000, 7000]);
    const previous = (set_local: string) => ({ target: 7000, set_local });
    expect(
      stepTarget(input({ days, previous: previous("2026-12-12") })),
    ).toMatchObject({ status: "keep", target: 7000 });
    // set 01.12. = 13 days ago: still keep
    expect(
      stepTarget(input({ days, previous: previous("2026-12-01") })).status,
    ).toBe("keep");
    // set 30.11. = 14 days ago: +1000
    expect(
      stepTarget(input({ days, previous: previous("2026-11-30") })),
    ).toMatchObject({ status: "target", target: 8000 });
  });

  it("R-F95-04: needs the target on at least 5 of 7 days", () => {
    const previous = { target: 7000, set_local: "2026-11-20" };
    const five = week([7000, 7000, 7000, 7000, 7000, 3000, 3000]);
    const four = week([7000, 7000, 7000, 7000, 3000, 3000, 3000]);
    expect(stepTarget(input({ days: five, previous }))).toMatchObject({
      status: "target",
      hit_days_of_7: 5,
      target: 8000,
    });
    expect(stepTarget(input({ days: four, previous }))).toMatchObject({
      status: "keep",
      hit_days_of_7: 4,
      target: 7000,
    });
  });

  it("R-F95-04: the grid counts across a month and year change", () => {
    const days = [0, 1, 2, 3, 4, 5, 6].map((i) => ({
      local_date: `2027-01-0${1 + i}`,
      steps: 7000,
    }));
    const base = {
      today_local: "2027-01-08",
      days,
      age_years: 30,
      garmin_step_goal: null,
    };
    expect(
      stepTarget({
        ...base,
        previous: { target: 7000, set_local: "2026-12-25" },
      }),
    ).toMatchObject({ status: "target", target: 8000 });
    expect(
      stepTarget({
        ...base,
        previous: { target: 7000, set_local: "2026-12-26" },
      }).status,
    ).toBe("keep");
  });

  it("R-F95-05: without watch data a fixed sentence, no target", () => {
    const none = stepTarget(input({ days: [] }));
    expect(none).toMatchObject({
      status: "no_watch_data",
      target: null,
      avg7: null,
      hit_days_of_7: null,
    });
    expect(none.message_de).toContain(NO_WATCH_MESSAGE_DE);
    // one missing day is missing, not 0
    const gap = stepTarget(
      input({ days: week([7000, 7000, null, 7000, 7000, 7000, 7000]) }),
    );
    expect(gap.status).toBe("no_watch_data");
    const short = stepTarget(input({ days: week([7000, 7000, 7000]) }));
    expect(short.status).toBe("no_watch_data");
  });

  it("R-F95-06: the watch goal is mentioned, with or without data", () => {
    const withData = stepTarget(input({ garmin_step_goal: 9000 }));
    expect(withData.garmin_goal_mentioned).toBe(true);
    expect(withData.message_de).toContain("9.000");
    const without = stepTarget(input({ days: [], garmin_step_goal: 9000 }));
    expect(without.garmin_goal_mentioned).toBe(true);
    expect(stepTarget(input()).garmin_goal_mentioned).toBe(false);
  });

  it("never blocks, names no diagnosis and no weight loss (R-F95-07, D-143)", () => {
    for (const r of [
      stepTarget(input()),
      stepTarget(input({ days: [] })),
      stepTarget(
        input({
          days: week([11000, 11000, 11000, 11000, 11000, 11000, 11000]),
        }),
      ),
      stepTarget(
        input({ previous: { target: 7000, set_local: "2026-12-12" } }),
      ),
    ]) {
      expect(r.message_de).not.toMatch(/kg|abnehm|Diagnose|Krankheit/i);
      expect(["target", "praise", "keep", "no_watch_data"]).toContain(r.status);
    }
  });
});
