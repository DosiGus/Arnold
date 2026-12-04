import { describe, expect, test } from "vitest";
import {
  READINESS_LONG_RUN_FACTOR,
  READINESS_OFFERS_PER_DAY_MAX,
  READINESS_OFFERS_PER_WEEK_MAX,
  SLEEP_SHORT_LAST_NIGHT_H,
  SLEEP_SHORT_MEAN3_H,
  WATCH_BAND_SD,
  WATCH_BAND_WINDOW_DAYS,
  WATCH_BASELINE_MIN_NIGHTS,
  WATCH_BASELINE_RECENT_NIGHTS,
} from "../src/analytics/planner/constants";
import {
  readinessOffers,
  readinessSignals,
} from "../src/analytics/planner/readiness";
import type {
  DayPlan,
  ReadinessDay,
  ReadinessInput,
  WeekScaffold,
} from "../src/analytics/planner/types";

/* Monday 2026-11-30 is "today"; the week runs Mon 11-30 to Sun 12-06. */
const TODAY = "2026-11-30";

function dateBefore(age: number): string {
  const d = new Date(Date.UTC(2026, 10, 30 - age));
  return d.toISOString().slice(0, 10);
}

/** HRV 60/64 and pulse 50/52 alternate: band mean 62 and 51, sd about 2.1 and 1.0. */
function history(opts: {
  band?: number;
  recent?: number;
  recentHrv?: number;
  recentRhr?: number;
}): ReadinessDay[] {
  const out: ReadinessDay[] = [];
  const from = WATCH_BAND_WINDOW_DAYS.from_days_before;
  const to = WATCH_BAND_WINDOW_DAYS.to_days_before;
  for (let age = 1; age <= to; age += 1) {
    const inBand = age >= from;
    const count = inBand ? (opts.band ?? 99) : (opts.recent ?? 99);
    const index = inBand ? age - from : age - 1;
    if (index >= count) continue;
    out.push({
      local_date: dateBefore(age),
      hrv_status: "balanced",
      hrv_last_night_ms: inBand ? 60 + (age % 2) * 4 : (opts.recentHrv ?? 62),
      resting_hr_bpm: inBand ? 50 + (age % 2) * 2 : (opts.recentRhr ?? 51),
      sleep_seconds: 7.5 * 3600,
    });
  }
  return out;
}

const todayRow = (over: Partial<ReadinessDay> = {}): ReadinessDay => ({
  local_date: TODAY,
  hrv_status: "low",
  hrv_last_night_ms: 50,
  resting_hr_bpm: 56,
  sleep_seconds: 4 * 3600,
  ...over,
});

const emptyDay = (i: number, kind: DayPlan["kind"] = "rest"): DayPlan => ({
  date_local: new Date(Date.UTC(2026, 10, 30 + i)).toISOString().slice(0, 10),
  weekday: (i + 1) as DayPlan["weekday"],
  kind,
  leg_load: "none",
  strength: null,
  runs: [],
  cardio: [],
  mobility_slot_ids: [],
  skipped: false,
});

const run = (
  slot: string,
  run_type: string,
  over: Partial<DayPlan["runs"][number]> = {},
): DayPlan["runs"][number] => ({
  run_slot_id: slot,
  run_type,
  minutes: 40,
  counts_as_hard: false,
  long: false,
  is_race: false,
  downgraded: false,
  ...over,
});

/** Mon hard run, Tue rest, Wed rest, Thu easy run, Fri rest, Sat rest, Sun rest. */
function week(mutate?: (days: DayPlan[]) => void): WeekScaffold {
  const days = Array.from({ length: 7 }, (_, i) => emptyDay(i));
  days[0] = {
    ...days[0]!,
    kind: "run",
    runs: [run("R1", "intervals", { counts_as_hard: true })],
  };
  days[3] = { ...days[3]!, kind: "run", runs: [run("R2", "base")] };
  mutate?.(days);
  return {
    planner_version: "test",
    week_start_local: TODAY,
    modifiers: [],
    days,
  } as unknown as WeekScaffold;
}

function input(over: Partial<ReadinessInput> = {}): ReadinessInput {
  return {
    today_local: TODAY,
    days: [...history({}), todayRow()],
    self_report: "tired",
    enabled: true,
    today_unit: { kind: "run", session_id: "sess-1", hard: true, long: false },
    week: week(),
    offers_this_week: 0,
    declined_offer_ids: [],
    ...over,
  };
}

describe("readinessSignals: baseline (U-b-9, F66)", () => {
  test("ready with exactly the minimum nights in the band and the recent days", () => {
    const days = history({
      band: WATCH_BASELINE_MIN_NIGHTS,
      recent: WATCH_BASELINE_RECENT_NIGHTS,
    });
    expect(readinessSignals(days, TODAY, null).baseline_ready).toBe(true);
  });

  test("one night too few in the band: not ready", () => {
    const days = history({
      band: WATCH_BASELINE_MIN_NIGHTS - 1,
      recent: 7,
    });
    expect(readinessSignals(days, TODAY, null).baseline_ready).toBe(false);
  });

  test("one night too few in the last 7: not ready", () => {
    const days = history({
      band: 28,
      recent: WATCH_BASELINE_RECENT_NIGHTS - 1,
    });
    expect(readinessSignals(days, TODAY, null).baseline_ready).toBe(false);
  });

  test("days outside the band window (older than 35) do not count", () => {
    const old = history({ band: 0, recent: 7 }).concat(
      Array.from({ length: 30 }, (_, i) => ({
        local_date: dateBefore(WATCH_BAND_WINDOW_DAYS.to_days_before + 1 + i),
        hrv_status: "balanced" as const,
        hrv_last_night_ms: 60,
        resting_hr_bpm: 50,
        sleep_seconds: null,
      })),
    );
    expect(readinessSignals(old, TODAY, null).baseline_ready).toBe(false);
  });
});

describe("readinessSignals: heart group", () => {
  test.each([
    ["low", true],
    ["poor", true],
    ["unbalanced", false],
    ["balanced", false],
  ] as const)("status %s gives heart %s", (status, heart) => {
    const days = [...history({}), todayRow({ hrv_status: status })];
    expect(readinessSignals(days, TODAY, null).heart).toBe(heart);
  });

  test("without a status: HRV mean of the week below the band", () => {
    // band mean 62, sd about 2.07: edge is 62 - WATCH_BAND_SD * sd
    const low = [
      ...history({ recentHrv: 62 - WATCH_BAND_SD * 2.2 }),
      todayRow({ hrv_status: null }),
    ];
    const ok = [
      ...history({ recentHrv: 62 - WATCH_BAND_SD * 1.9 }),
      todayRow({ hrv_status: null }),
    ];
    expect(readinessSignals(low, TODAY, null).heart).toBe(true);
    expect(readinessSignals(ok, TODAY, null).heart).toBe(false);
  });

  test("without a status: resting pulse of the week above the band", () => {
    const high = [
      ...history({ recentRhr: 51 + WATCH_BAND_SD * 1.2 }),
      todayRow({ hrv_status: null }),
    ];
    const ok = [
      ...history({ recentRhr: 51 + WATCH_BAND_SD * 0.8 }),
      todayRow({ hrv_status: null }),
    ];
    expect(readinessSignals(high, TODAY, null).heart).toBe(true);
    expect(readinessSignals(ok, TODAY, null).heart).toBe(false);
  });

  test("without a status and without a baseline: unknown, not false", () => {
    const days = [
      ...history({ band: 3, recent: 2 }),
      todayRow({ hrv_status: null }),
    ];
    expect(readinessSignals(days, TODAY, null).heart).toBeNull();
  });
});

describe("readinessSignals: sleep group and self report", () => {
  const withSleep = (hours: Array<number | null>): ReadinessDay[] => {
    const days = history({}).filter((d) => d.local_date !== dateBefore(1));
    return [
      ...days.filter((d) => d.local_date !== dateBefore(2)),
      ...hours.map((h, age) => ({
        local_date: dateBefore(age),
        hrv_status: "balanced" as const,
        hrv_last_night_ms: 62,
        resting_hr_bpm: 51,
        sleep_seconds: h === null ? null : h * 3600,
      })),
    ];
  };

  test("last night under the limit gives sleep", () => {
    expect(
      readinessSignals(
        withSleep([SLEEP_SHORT_LAST_NIGHT_H - 0.1, 8, 8]),
        TODAY,
        null,
      ).sleep,
    ).toBe(true);
  });

  test("last night exactly at the limit and a normal mean: no sleep", () => {
    expect(
      readinessSignals(withSleep([SLEEP_SHORT_LAST_NIGHT_H, 8, 8]), TODAY, null)
        .sleep,
    ).toBe(false);
  });

  test("mean of three nights under the limit gives sleep", () => {
    const h = SLEEP_SHORT_MEAN3_H - 0.1;
    expect(readinessSignals(withSleep([h, h, h]), TODAY, null).sleep).toBe(
      true,
    );
  });

  test("mean of three nights exactly at the limit: no sleep", () => {
    const h = SLEEP_SHORT_MEAN3_H;
    expect(readinessSignals(withSleep([h, h, h]), TODAY, null).sleep).toBe(
      false,
    );
  });

  test("no sleep values: unknown, never 0 hours", () => {
    expect(
      readinessSignals(withSleep([null, null, null]), TODAY, null).sleep,
    ).toBeNull();
  });

  test("a missing night does not make a mean (unknown stays unknown)", () => {
    expect(readinessSignals(withSleep([5.5, null, 5]), TODAY, null).sleep).toBe(
      false,
    );
  });

  test("self report is a group only when given", () => {
    expect(readinessSignals([], TODAY, null).self).toBe(false);
    expect(readinessSignals([], TODAY, "slept_badly").self).toBe(true);
  });
});

describe("readinessOffers: the rules of I-19 and E5 W5-6", () => {
  test("heart plus sleep or self report gives one offer", () => {
    const r = readinessOffers(input());
    expect(r.offers).toHaveLength(1);
    expect(r.offers[0]!.groups[0]).toBe("heart");
    expect(r.offers[0]!.groups).toContain("self");
    expect(r.offers[0]!.groups).toContain("sleep");
  });

  test("heart plus sleep without self report: groups are heart and sleep", () => {
    const r = readinessOffers(input({ self_report: null }));
    expect(r.offers[0]!.groups).toEqual(["heart", "sleep"]);
  });

  test("heart plus self report without sleep: groups are heart and self", () => {
    const r = readinessOffers(
      input({ days: [...history({}), todayRow({ sleep_seconds: 8 * 3600 })] }),
    );
    expect(r.offers[0]!.groups).toEqual(["heart", "self"]);
  });

  test("the self report alone never gives an offer", () => {
    const r = readinessOffers(
      input({
        days: [
          ...history({}),
          todayRow({ hrv_status: "balanced", sleep_seconds: 8 * 3600 }),
        ],
        self_report: "unwell",
      }),
    );
    expect(r.groups.self).toBe(true);
    expect(r.offers).toEqual([]);
  });

  test("sleep and self report without the heart group give no offer (O6)", () => {
    const r = readinessOffers(
      input({
        days: [...history({}), todayRow({ hrv_status: "balanced" })],
      }),
    );
    expect(r.groups.sleep).toBe(true);
    expect(r.groups.heart).toBe(false);
    expect(r.offers).toEqual([]);
  });

  test("heart alone gives no offer", () => {
    const r = readinessOffers(
      input({
        self_report: null,
        days: [...history({}), todayRow({ sleep_seconds: 8 * 3600 })],
      }),
    );
    expect(r.offers).toEqual([]);
  });

  test("without a baseline there is no offer (R-F68-03)", () => {
    const r = readinessOffers(
      input({ days: [...history({ band: 3, recent: 2 }), todayRow()] }),
    );
    expect(r.baseline_ready).toBe(false);
    expect(r.offers).toEqual([]);
  });

  test("without consent or with readiness_hints off there is no offer (R-F66-04)", () => {
    expect(readinessOffers(input({ enabled: false })).offers).toEqual([]);
  });

  test("tier B and C fields are never read: extra fields change nothing", () => {
    const plain = readinessOffers(input());
    const noisy = readinessOffers(
      input({
        days: input().days.map((d) => ({
          ...d,
          sleep_score: 1,
          body_battery_high: 1,
          training_readiness_score: 1,
          stress_avg: 99,
          acute_load: 9999,
          chronic_load: 1,
          load_ratio: 9,
          training_status: "overreaching",
        })) as ReadinessDay[],
      }),
    );
    expect(noisy).toEqual(plain);
  });

  test("deterministic: the same input gives the same result", () => {
    expect(readinessOffers(input())).toEqual(readinessOffers(input()));
  });

  test("no input array is changed", () => {
    const i = input();
    const copy = JSON.stringify(i);
    readinessOffers(i);
    expect(JSON.stringify(i)).toBe(copy);
  });
});

describe("readinessOffers: which unit gets an offer (R-F67-06)", () => {
  test("a light unit is never changed because of watch values", () => {
    const r = readinessOffers(
      input({
        today_unit: { kind: "run", session_id: "s", hard: false, long: false },
      }),
    );
    expect(r.offers).toEqual([]);
  });

  test("a light strength unit gets no offer", () => {
    const r = readinessOffers(
      input({
        today_unit: {
          kind: "strength",
          session_id: "s",
          hard: false,
          long: false,
        },
      }),
    );
    expect(r.offers).toEqual([]);
  });

  test("no unit today (rest day, mobility only) gives no offer", () => {
    expect(readinessOffers(input({ today_unit: null })).offers).toEqual([]);
  });

  test("a hard cardio unit counts as a hard unit", () => {
    const r = readinessOffers(
      input({
        today_unit: {
          kind: "cardio",
          session_id: "c",
          hard: true,
          long: false,
        },
      }),
    );
    expect(r.offers).toHaveLength(1);
  });

  test("a hard strength unit counts as a hard unit", () => {
    const r = readinessOffers(
      input({
        today_unit: {
          kind: "strength",
          session_id: "s",
          hard: true,
          long: false,
        },
        week: week((days) => {
          days[0] = {
            ...days[0]!,
            kind: "strength",
            runs: [],
            leg_load: "heavy",
            strength: {
              session_key: "S1",
              slots: [],
              planned_min: 50,
            },
          };
        }),
      }),
    );
    expect(r.offers).toHaveLength(1);
  });
});

describe("readinessOffers: kinds and apply", () => {
  test("swap comes first and names the easy unit later in the week", () => {
    const r = readinessOffers(input());
    const offer = r.offers[0]!;
    expect(offer.kind).toBe("swap");
    expect(offer.offer_id).toBe(`${TODAY}:sess-1:swap`);
    expect(offer.apply).toEqual({
      tool: "create_plan_adjustment",
      input: { kind: "today", session_id: "r:R2" },
    });
  });

  test("a swap that breaks the distances is not offered; lighter instead", () => {
    // Hard run on Wed would sit right before a hard run on Thu.
    const r = readinessOffers(
      input({
        week: week((days) => {
          days[2] = {
            ...days[2]!,
            kind: "run",
            runs: [run("R3", "base")],
          };
          days[3] = {
            ...days[3]!,
            kind: "run",
            runs: [run("R4", "intervals", { counts_as_hard: true })],
          };
          days[1] = days[1]!;
        }),
      }),
    );
    // The easy Wed run swaps; the Thu easy run is gone, so only Wed is a candidate.
    // Hard on Wed is next to hard on Thu: forbidden, so no swap.
    expect(r.offers[0]!.kind).toBe("lighter");
  });

  test("lighter on strength or a hard run: apply without session_id", () => {
    const r = readinessOffers(
      input({ week: week((d) => (d[3] = emptyDay(3))) }),
    );
    const offer = r.offers[0]!;
    expect(offer.kind).toBe("lighter");
    expect(offer.apply).toEqual({
      tool: "create_plan_adjustment",
      input: { kind: "today", lighter: true },
    });
  });

  test("lighter on a long run names the long run factor", () => {
    const r = readinessOffers(
      input({
        today_unit: { kind: "run", session_id: "s", hard: false, long: true },
        week: week((d) => (d[3] = emptyDay(3))),
      }),
    );
    expect(r.offers[0]!.kind).toBe("lighter");
    expect(r.offers[0]!.message_de).toContain(
      `${Math.round(READINESS_LONG_RUN_FACTOR * 100)} %`,
    );
  });

  test("hard cardio without a swap: move with apply null", () => {
    const r = readinessOffers(
      input({
        today_unit: {
          kind: "cardio",
          session_id: "c",
          hard: true,
          long: false,
        },
        week: week((days) => {
          days[0] = {
            ...days[0]!,
            kind: "cardio",
            runs: [],
            cardio: [
              {
                cardio_slot_id: "C1",
                minutes: 40,
                intensity: "hard",
                modality: "bike",
                downgraded: false,
              },
            ],
          };
          days[3] = emptyDay(3);
        }),
      }),
    );
    const offer = r.offers[0]!;
    expect(offer.kind).toBe("move");
    expect(offer.apply).toBeNull();
  });

  test("a declined offer for this unit does not come back", () => {
    const first = readinessOffers(input());
    const again = readinessOffers(
      input({ declined_offer_ids: [first.offers[0]!.offer_id] }),
    );
    expect(again.offers).toEqual([]);
  });

  test("a declined offer of another unit or day does not block", () => {
    const r = readinessOffers(
      input({
        declined_offer_ids: [
          `${TODAY}:other:swap`,
          `${dateBefore(7)}:sess-1:swap`,
        ],
      }),
    );
    expect(r.offers).toHaveLength(1);
  });
});

describe("readinessOffers: limits of the day and the week", () => {
  test("never more than the limit per day", () => {
    const r = readinessOffers(input());
    expect(r.offers.length).toBeLessThanOrEqual(READINESS_OFFERS_PER_DAY_MAX);
    expect(READINESS_OFFERS_PER_DAY_MAX).toBe(1);
  });

  test.each([0, READINESS_OFFERS_PER_WEEK_MAX - 1])(
    "with %i offers this week there is still room",
    (n) => {
      expect(
        readinessOffers(input({ offers_this_week: n })).offers,
      ).toHaveLength(1);
    },
  );

  test.each([READINESS_OFFERS_PER_WEEK_MAX, READINESS_OFFERS_PER_WEEK_MAX + 1])(
    "with %i offers this week there is none",
    (n) => {
      expect(readinessOffers(input({ offers_this_week: n })).offers).toEqual(
        [],
      );
    },
  );

  test("the result still reports the groups when the limit blocks", () => {
    const r = readinessOffers(
      input({ offers_this_week: READINESS_OFFERS_PER_WEEK_MAX }),
    );
    expect(r.groups).toEqual({ heart: true, sleep: true, self: true });
    expect(r.baseline_ready).toBe(true);
  });
});
