import { describe, expect, it } from "vitest";
import { planSummaryOf } from "../src/analytics/plan-insights.js";

const day = (
  kinds: ("strength" | "run" | "mobility")[],
  minutes?: number | null,
) => ({
  kinds,
  minutes,
});

describe("planSummaryOf", () => {
  it("counts strength and run days, never mobility", () => {
    const s = planSummaryOf([
      day(["strength"], 60),
      day(["mobility"], null),
      day(["run"], 40),
      day([]),
      day(["strength", "mobility"], 50),
      day([]),
      day([]),
    ]);
    expect(s).toEqual({
      strength_days: 2,
      run_days: 1,
      minutes_per_session: 50,
      first_weekday: 1,
      first_kind: "strength",
      first_minutes: 60,
      rest_weekdays: [2, 4, 6, 7],
    });
  });
  it("keeps minutes unknown when one training day has none", () => {
    expect(
      planSummaryOf([day(["strength"], 60), day(["run"], null)])
        .minutes_per_session,
    ).toBeNull();
  });
});
