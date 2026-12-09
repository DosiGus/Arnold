import { describe, expect, it } from "vitest";
import {
  dayBudgetBlocks,
  dayBudgetLabel,
  dayBudgetOf,
} from "../src/shared/day-budget";
import { NEEDS_REST_DAY_DE } from "../src/shared/weekdays";

describe("dayBudgetOf (Kevin 09.12.2026: days in total, then per area)", () => {
  it("Kevin's case: 4 in total, strength Mo+Do, runs Di+Fr fills exactly 4", () => {
    const b = dayBudgetOf({
      total: 4,
      strength: true,
      running: true,
      strengthDays: ["mon", "thu"],
      runDays: ["tue", "fri"],
    });
    expect(b).toMatchObject({
      strengthSessions: 2,
      runSessions: 2,
      runsOwnDay: 2,
      runsWithStrength: 0,
      daysUsed: 4,
      free: 0,
      over: false,
      message_de: null,
    });
    expect(dayBudgetLabel(b)).toBe("4 von 4 Tagen vergeben");
  });

  it("4 strength weekdays and 2 runs on other days exceed 4 in total", () => {
    const b = dayBudgetOf({
      total: 4,
      strength: true,
      running: true,
      strengthDays: ["mon", "wed", "thu", "sun"],
      runDays: ["tue", "fri"],
    });
    expect(b.daysUsed).toBe(6);
    expect(b.over).toBe(true);
    expect(b.message_de).toContain("6 Trainingstage");
  });

  it("a run on a strength weekday shares the day", () => {
    const b = dayBudgetOf({
      total: 4,
      strength: true,
      running: true,
      strengthDays: ["mon", "tue", "thu", "fri"],
      runDays: ["tue", "fri"],
    });
    expect(b).toMatchObject({
      runsWithStrength: 2,
      runsOwnDay: 0,
      daysUsed: 4,
      over: false,
    });
  });

  it("changing days: runs take the free days first, the rest after strength", () => {
    expect(
      dayBudgetOf({
        total: 4,
        strength: true,
        running: true,
        strengthCount: 2,
        runCount: 2,
      }),
    ).toMatchObject({
      runsOwnDay: 2,
      runsWithStrength: 0,
      daysUsed: 4,
      over: false,
    });
    expect(
      dayBudgetOf({
        total: 4,
        strength: true,
        running: true,
        strengthCount: 3,
        runCount: 2,
      }),
    ).toMatchObject({
      runsOwnDay: 1,
      runsWithStrength: 1,
      daysUsed: 4,
      over: false,
    });
  });

  it("only running: the runs are the days", () => {
    expect(
      dayBudgetOf({
        total: 3,
        strength: false,
        running: true,
        runDays: ["tue", "thu", "sat"],
      }),
    ).toMatchObject({ daysUsed: 3, over: false });
    expect(
      dayBudgetOf({ total: 2, strength: false, running: true, runCount: 3 }),
    ).toMatchObject({ over: true });
  });

  it("one area with fewer weekdays than the total: named, not dropped in silence", () => {
    const b = dayBudgetOf({
      total: 5,
      strength: true,
      running: false,
      strengthDays: ["mon", "wed", "fri"],
    });
    expect(b.short).toBe(true);
    expect(dayBudgetBlocks(b)).toBe(true);
    expect(b.message_de).toBe(
      "Du hast 3 von 5 Tagen gewählt. Wähle noch 2 dazu oder stelle oben 3 Tage ein.",
    );
    // With changing weekdays the counts are the answer: nothing missing.
    expect(
      dayBudgetOf({ total: 5, strength: true, running: false }).short,
    ).toBe(false);
  });

  it("keeps a rest day", () => {
    const b = dayBudgetOf({
      total: 7,
      strength: true,
      running: false,
      strengthCount: 7,
    });
    expect(b.restDayMissing).toBe(true);
    expect(b.message_de).toBe(NEEDS_REST_DAY_DE);
  });

  it("an unknown total is unknown, not 0", () => {
    const b = dayBudgetOf({
      total: null,
      strength: true,
      running: true,
      strengthCount: 3,
      runCount: 2,
    });
    expect(b.total).toBeNull();
    expect(b.free).toBeNull();
    expect(b.over).toBe(false);
    expect(dayBudgetLabel(b)).toBeNull();
  });
});
