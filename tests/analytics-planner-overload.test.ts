import { describe, expect, test } from "vitest";
import {
  CHECK_UP_MESSAGE_DE,
  overloadSignals,
  runEfficiency,
  type OverloadInput,
} from "../src/analytics/planner/overload";
import type { ReadinessDay } from "../src/analytics/planner/types";

const TODAY = "2026-10-14";
const day = (n: number) =>
  new Date(Date.parse(`${TODAY}T00:00:00Z`) - n * 86_400_000)
    .toISOString()
    .slice(0, 10);

const base: OverloadInput = {
  today_local: TODAY,
  l1: false,
  self_tired: false,
  runs: [],
  days: null,
  missed_in_14: null,
  lighter_week: null,
  last_note_local: null,
};
const run = (n: number, efficiency: number | null) => ({
  date_local: day(n),
  efficiency,
});
/** Three runs in each window; the recent ones `recent` efficient, the earlier `1`. */
const runs = (recent: number, count = 3) => [
  ...[1, 8, 15].slice(0, count).map((n) => run(n, recent)),
  ...[22, 29, 36].map((n) => run(n, 1)),
];
const hrv = (bad: number): ReadinessDay[] =>
  Array.from({ length: 14 }, (_, i) => ({
    local_date: day(i),
    hrv_status: i < bad ? "low" : "balanced",
    hrv_last_night_ms: null,
    resting_hr_bpm: null,
    sleep_seconds: null,
  }));

describe("overloadSignals", () => {
  test("nothing known gives no signal and no offer", () => {
    expect(overloadSignals(base)).toEqual({
      l1: false,
      l2: false,
      l3: false,
      l4: false,
      offer: null,
      variant: null,
      message_de: null,
    });
  });
  test("efficiency: 3 % worse triggers L2, 2.9 % does not (R-F69, F69)", () => {
    expect(overloadSignals({ ...base, runs: runs(0.97) }).l2).toBe(true);
    expect(overloadSignals({ ...base, runs: runs(0.971) }).l2).toBe(false);
  });
  test("efficiency needs 3 runs in each window and known values", () => {
    expect(overloadSignals({ ...base, runs: runs(0.5, 2) }).l2).toBe(false);
    expect(
      overloadSignals({
        ...base,
        runs: [
          run(1, null),
          run(8, null),
          run(15, null),
          ...runs(0.5).slice(3),
        ],
      }).l2,
    ).toBe(false);
  });
  test("L3 needs 10 of 14 days; 9 does not; no consent is no signal", () => {
    expect(overloadSignals({ ...base, days: hrv(10) }).l3).toBe(true);
    expect(overloadSignals({ ...base, days: hrv(9) }).l3).toBe(false);
    expect(overloadSignals({ ...base, days: null }).l3).toBe(false);
  });
  test("L4 counts 2 missed units in 14 days; 1 does not; unknown does not", () => {
    expect(overloadSignals({ ...base, missed_in_14: 2 }).l4).toBe(true);
    expect(overloadSignals({ ...base, missed_in_14: 1 }).l4).toBe(false);
    expect(overloadSignals({ ...base, missed_in_14: null }).l4).toBe(false);
  });
  test("R-F69-01: L1 alone, or the self report, offers a lighter week", () => {
    const a = overloadSignals({ ...base, l1: true });
    expect(a).toMatchObject({ offer: "lighter_week", variant: "strength" });
    const b = overloadSignals({ ...base, self_tired: true });
    expect(b.offer).toBe("lighter_week");
  });
  test("R-F69-02: L2 and (L3 or L4) offer a lighter week of the overload kind", () => {
    const withL3 = overloadSignals({ ...base, runs: runs(0.9), days: hrv(11) });
    expect(withL3).toMatchObject({
      offer: "lighter_week",
      variant: "overload",
    });
    const withL4 = overloadSignals({
      ...base,
      runs: runs(0.9),
      missed_in_14: 3,
    });
    expect(withL4.offer).toBe("lighter_week");
  });
  test("R-F69-03: only one of L2, L3, L4 gives a note, no plan change", () => {
    for (const input of [
      { ...base, runs: runs(0.9) },
      { ...base, days: hrv(10) },
      { ...base, missed_in_14: 2 },
    ])
      expect(overloadSignals(input)).toMatchObject({
        offer: "note",
        variant: null,
      });
  });
  test("a note is checked again after 7 days, not before", () => {
    const input = { ...base, missed_in_14: 2 };
    expect(
      overloadSignals({ ...input, last_note_local: day(6) }).offer,
    ).toBeNull();
    expect(overloadSignals({ ...input, last_note_local: day(7) }).offer).toBe(
      "note",
    );
  });
  test("R-F69-04: back within 28 days of a confirmed lighter week (L1 or L2) and L3 gives the check-up sentence", () => {
    const lighter = { end_local: day(10), confirmed: true };
    const out = overloadSignals({
      ...base,
      l1: true,
      days: hrv(10),
      lighter_week: lighter,
    });
    expect(out).toMatchObject({
      offer: "check_up",
      message_de: CHECK_UP_MESSAGE_DE,
    });
    expect(
      overloadSignals({
        ...base,
        runs: runs(0.9),
        days: hrv(10),
        lighter_week: lighter,
      }).offer,
    ).toBe("check_up");
    // Without L3, no check-up and no new lighter week (28-day pause, R-F69-06).
    expect(
      overloadSignals({ ...base, l1: true, lighter_week: lighter }).offer,
    ).toBeNull();
    // Day 29 after the end: the pause is over, the check-up window too.
    expect(
      overloadSignals({
        ...base,
        l1: true,
        days: hrv(10),
        lighter_week: { end_local: day(29), confirmed: true },
      }).offer,
    ).toBe("lighter_week");
  });
  test("an open lighter week blocks every new offer", () => {
    expect(
      overloadSignals({
        ...base,
        l1: true,
        days: hrv(14),
        lighter_week: { end_local: day(-2), confirmed: true },
      }).offer,
    ).toBeNull();
  });
  test("reading changes nothing", () => {
    const input = { ...base, runs: runs(0.9), days: hrv(10) };
    const before = JSON.stringify(input);
    overloadSignals(input);
    expect(JSON.stringify(input)).toBe(before);
  });
});

describe("runEfficiency", () => {
  test("pace per heart beat; a missing value is unknown", () => {
    expect(
      runEfficiency({ distance_m: 6000, timer_s: 2400, hr_avg_bpm: 150 }),
    ).toBeCloseTo((2.5 / 150) * 60, 6);
    expect(
      runEfficiency({ distance_m: 6000, timer_s: 2400, hr_avg_bpm: null }),
    ).toBeNull();
    expect(
      runEfficiency({ distance_m: 0, timer_s: 2400, hr_avg_bpm: 150 }),
    ).toBeNull();
  });
});
