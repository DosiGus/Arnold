import { describe, expect, test } from "vitest";
import {
  SESSION_RPE_PLANNED,
  STRENGTH_LOAD_NO_DETAIL_SHARE,
} from "../src/analytics/planner/constants";
import type { SessionTimeEstimate } from "../src/analytics/planner/types";
import {
  plannedRpeOf,
  strengthLoadMinutes,
} from "../src/analytics/planner/week-load";

function estimate(
  parts: Partial<SessionTimeEstimate["parts"]> = {},
): SessionTimeEstimate {
  return {
    minutes: 44,
    strength_minutes: 39,
    extra_minutes: 5,
    parts: {
      warmup: 8,
      work: 12,
      rest: 20,
      changeover: 4,
      cardio: 5,
      mobility_after: 3,
      combine_run: 0,
      ...parts,
    },
    unknown_items: [],
    budget_ratio: 0.9,
    band: "within",
    model_version: "st-1",
  };
}

describe("strengthLoadMinutes (F82, E45)", () => {
  test("work + half the rests + changeover, without warm-up, cardio and mobility", () => {
    expect(strengthLoadMinutes(estimate(), 60)).toBe(12 + 10 + 4);
  });

  test("fractional parts stay unrounded", () => {
    expect(
      strengthLoadMinutes(
        estimate({ work: 10.5, rest: 7, changeover: 1.5 }),
        45,
      ),
    ).toBeCloseTo(15.5, 9);
  });

  test("zero rests and changeover: only the work", () => {
    expect(
      strengthLoadMinutes(estimate({ work: 9, rest: 0, changeover: 0 }), 30),
    ).toBe(9);
  });

  test("unknown work or rest: half the session minutes", () => {
    expect(strengthLoadMinutes(estimate({ work: null }), 60)).toBe(
      STRENGTH_LOAD_NO_DETAIL_SHARE * 60,
    );
    expect(strengthLoadMinutes(estimate({ rest: null }), 45)).toBe(22.5);
  });

  test("unknown is never 0: no detail and no session minutes give null", () => {
    expect(strengthLoadMinutes(estimate({ work: null }), null)).toBeNull();
    expect(strengthLoadMinutes(estimate({ rest: null }), -5)).toBeNull();
    expect(
      strengthLoadMinutes(estimate({ work: null }), Number.NaN),
    ).toBeNull();
  });

  test("a known 0 session stays 0", () => {
    expect(strengthLoadMinutes(estimate({ work: null }), 0)).toBe(0);
  });
});

describe("plannedRpeOf (SESSION_RPE_PLANNED)", () => {
  test("runs by type and class", () => {
    expect(plannedRpeOf("run", { run_type: "base" })).toBe(3);
    expect(plannedRpeOf("run", { run_type: "recovery" })).toBe(3);
    expect(plannedRpeOf("run", { run_type: "run_walk" })).toBe(3);
    expect(plannedRpeOf("run", { run_type: "strides" })).toBe(3);
    expect(plannedRpeOf("run", { run_type: "long" })).toBe(4);
    expect(plannedRpeOf("run", { run_type: "fartlek" })).toBe(5);
    expect(plannedRpeOf("run", { run_type: "progression" })).toBe(5);
    expect(plannedRpeOf("run", { run_type: "tempo" })).toBe(7);
    expect(plannedRpeOf("run", { run_type: "intervals" })).toBe(7);
    expect(plannedRpeOf("run", { run_type: "test" })).toBe(7);
  });

  test("unknown run type counts as hard (cautious)", () => {
    expect(plannedRpeOf("run", { run_type: "marathon_pace" })).toBe(
      SESSION_RPE_PLANNED.hard_run,
    );
    expect(plannedRpeOf("run", {})).toBe(SESSION_RPE_PLANNED.hard_run);
  });

  test("strength by leg load; unknown leg load counts as heavy (F27)", () => {
    expect(plannedRpeOf("strength", { leg_load: "none" })).toBe(6);
    expect(plannedRpeOf("strength", { leg_load: "light" })).toBe(6);
    expect(plannedRpeOf("strength", { leg_load: "heavy" })).toBe(7);
    expect(plannedRpeOf("strength", {})).toBe(7);
  });

  test("cardio by intensity, the finisher without intensity", () => {
    expect(plannedRpeOf("cardio", {})).toBe(4);
    expect(plannedRpeOf("cardio", { intensity: "easy" })).toBe(3);
    expect(plannedRpeOf("cardio", { intensity: "moderate" })).toBe(5);
    expect(plannedRpeOf("cardio", { intensity: "hard" })).toBe(7);
  });

  test("mobility is 0 AU (O5)", () => {
    expect(plannedRpeOf("mobility", {})).toBe(0);
    expect(plannedRpeOf("mobility", { leg_load: "heavy" })).toBe(0);
  });
});

/* ------------------------------------------------------------ W6-03 */

import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import type { SessionLoadInput } from "../src/analytics/planner/types";
import {
  doneStrengthMinutes,
  strengthMinutesFromSets,
  weekLoad,
} from "../src/analytics/planner/week-load";

const MON = "2026-11-02";

function unit(over: Partial<SessionLoadInput> = {}): SessionLoadInput {
  return {
    date_local: MON,
    kind: "strength",
    status: "done",
    minutes: 40,
    minutes_source: "set_times",
    session_rpe: 7,
    run_rpe: null,
    median_rir: null,
    planned_rpe: 6,
    ...over,
  };
}

function week(
  sessions: SessionLoadInput[],
  reference: number | null,
  more: Partial<Parameters<typeof weekLoad>[0]> = {},
) {
  return weekLoad({
    week_start_local: MON,
    sessions,
    reference_load_au: reference,
    previous_weeks_au: [],
    already_hinted_this_week: false,
    ...more,
  });
}

describe("weekLoad (F82, P32, E5 W5-2)", () => {
  test("load is rpe x whole minutes; the week is the sum", () => {
    const w = week(
      [
        unit({ minutes: 40, session_rpe: 7 }),
        unit({ date_local: "2026-11-04", minutes: 30.4, session_rpe: 6 }),
      ],
      500,
    );
    expect(w.sessions.map((s) => s.load_au)).toEqual([280, 180]);
    expect(w.week_load_au).toBe(460);
    expect(w.known_share).toBe(1);
    expect(w.ratio).toBe(0.92);
    expect(w.finding).toBeNull();
  });

  test("the hint comes exactly above 1.2 x the reference (1.20 / 1.21)", () => {
    const at = (au: number) =>
      week([unit({ minutes: au, session_rpe: 1 })], 100);
    expect(at(120).finding).toBeNull();
    expect(at(120).ratio).toBe(1.2);
    expect(at(121).finding).toBe("week_load_above_reference");
    expect(at(121).ratio).toBe(1.21);
  });

  test("at most once per calendar week", () => {
    const heavy = [unit({ minutes: 100, session_rpe: 9 })];
    expect(week(heavy, 100).finding).toBe("week_load_above_reference");
    expect(
      week(heavy, 100, { already_hinted_this_week: true }).finding,
    ).toBeNull();
  });

  test("mobility is a known 0 AU and rpe_source none (O5, AB-43, U-b-1)", () => {
    const w = week(
      [
        unit({
          kind: "mobility",
          minutes: null,
          session_rpe: null,
          planned_rpe: 0,
        }),
      ],
      100,
    );
    expect(w.sessions[0]).toMatchObject({
      load_au: 0,
      rpe_source: "none",
      rpe: null,
    });
    // Mobility alone says nothing about the week: unknown, never "0".
    expect(w.week_load_au).toBeNull();
    expect(w.ratio).toBeNull();
  });

  test("unknown stays null, never 0 (I-18)", () => {
    const noMinutes = week([unit({ minutes: null })], 100);
    expect(noMinutes.sessions[0].load_au).toBeNull();
    expect(noMinutes.week_load_au).toBeNull();
    expect(noMinutes.ratio).toBeNull();
    expect(noMinutes.finding).toBeNull();
    const noRpe = week(
      [unit({ session_rpe: null, planned_rpe: null, median_rir: null })],
      100,
    );
    expect(noRpe.sessions[0]).toMatchObject({ rpe: null, load_au: null });
    const none = week([], 100);
    expect(none.week_load_au).toBeNull();
    expect(none.known_share).toBe(0);
    const noRef = week([unit()], null);
    expect(noRef.ratio).toBeNull();
    expect(noRef.finding).toBeNull();
    expect(week([unit()], 0).finding).toBeNull();
  });

  test("known sessions form a lower bound; known_share counts them", () => {
    const w = week([unit(), unit({ minutes: null })], 100);
    expect(w.week_load_au).toBe(280);
    expect(w.known_share).toBe(0.5);
  });

  test("rpe order: session RPE, then RIR (clamped 4 to 9), then planned", () => {
    const rirOf = (median_rir: number) =>
      week([unit({ session_rpe: null, median_rir })], 100).sessions[0];
    expect(rirOf(2)).toMatchObject({ rpe: 8, rpe_source: "rir" });
    expect(rirOf(0)).toMatchObject({ rpe: 9, rpe_source: "rir" });
    expect(rirOf(8)).toMatchObject({ rpe: 4, rpe_source: "rir" });
    expect(
      week([unit({ session_rpe: null, median_rir: null })], 100).sessions[0],
    ).toMatchObject({ rpe: 6, rpe_source: "planned" });
    expect(
      week([unit({ session_rpe: 9, median_rir: 2 })], 100).sessions[0],
    ).toMatchObject({ rpe: 9, rpe_source: "session_rpe" });
  });

  test("runs and own cardio count with their own or planned RPE (AB-60)", () => {
    const run = week(
      [unit({ kind: "run", run_rpe: 8, session_rpe: null, planned_rpe: 3 })],
      100,
    ).sessions[0];
    expect(run).toMatchObject({ rpe: 8, rpe_source: "run_rpe" });
    const cardio = week(
      [unit({ kind: "cardio", session_rpe: null, planned_rpe: 5 })],
      100,
    ).sessions[0];
    expect(cardio).toMatchObject({ rpe: 5, rpe_source: "planned" });
    const rated = week(
      [unit({ kind: "cardio", session_rpe: 6, planned_rpe: 5 })],
      100,
    ).sessions[0];
    expect(rated).toMatchObject({ rpe: 6, rpe_source: "session_rpe" });
  });

  test("a planned unit always uses the planned RPE", () => {
    const planned = week(
      [unit({ status: "planned", session_rpe: 9, planned_rpe: 6 })],
      100,
    ).sessions[0];
    expect(planned).toMatchObject({
      rpe: 6,
      rpe_source: "planned",
      status: "planned",
    });
  });

  test("the week is Monday to Sunday by local date (U-b-39)", () => {
    const w = week(
      [
        unit({ date_local: "2026-11-01" }),
        unit({ date_local: "2026-11-02" }),
        unit({ date_local: "2026-11-08" }),
        unit({ date_local: "2026-11-09" }),
      ],
      1000,
    );
    expect(w.sessions.map((s) => s.date_local)).toEqual([
      "2026-11-02",
      "2026-11-08",
    ]);
  });

  test("low weeks in a row: below 0.6 x reference, 0.60 is not low (R-F82-03)", () => {
    const low = (previous: Array<number | null>) =>
      week([unit()], 100, { previous_weeks_au: previous }).low_weeks_in_row;
    expect(low([59, 59.9, 80])).toBe(2);
    expect(low([60, 10])).toBe(0);
    expect(low([59, null, 10])).toBe(1);
    expect(low([null, 10])).toBe(0);
    expect(low([])).toBe(0);
  });

  test("blocks nothing and has no acute-to-chronic ratio (I-20, R-F82-04)", () => {
    const w = week([unit({ minutes: 500 })], 100, {
      previous_weeks_au: [1, 1, 1],
    });
    expect(w.finding).toBe("week_load_above_reference");
    expect(Object.keys(w).sort()).toEqual([
      "finding",
      "known_share",
      "low_weeks_in_row",
      "ratio",
      "reference_load_au",
      "sessions",
      "week_load_au",
      "week_start_local",
    ]);
  });

  test("no decision code reads load_ratio (I-20, grep test)", () => {
    const roots = [
      "src/analytics/planner",
      "src/analytics/plan-rules",
      "src/server/plan",
      "src/server/workout",
    ];
    const files = (dir: string): string[] =>
      readdirSync(dir).flatMap((name) => {
        const path = join(dir, name);
        return statSync(path).isDirectory()
          ? files(path)
          : path.endsWith(".ts")
            ? [path]
            : [];
      });
    for (const file of roots.flatMap(files)) {
      const text = readFileSync(file, "utf8");
      expect(text, file).not.toMatch(/load_ratio|acute_chronic|acwr/i);
    }
  });
});

describe("strength minutes from set times (F82, E45)", () => {
  const at = (s: number) =>
    new Date(Date.UTC(2026, 10, 2, 10, 0, s)).toISOString();
  test("work + half the pauses + full changeovers", () => {
    // Set 1: 0-30 s, pause 90 s, set 2: 120-150 s, changeover 60 s, set 3: 210-240 s.
    const minutes = strengthMinutesFromSets([
      { exercise_order: 1, started_at_utc: at(0), ended_at_utc: at(30) },
      { exercise_order: 1, started_at_utc: at(120), ended_at_utc: at(150) },
      { exercise_order: 2, started_at_utc: at(210), ended_at_utc: at(240) },
    ]);
    expect(minutes).toBeCloseTo((90 + 0.5 * 90 + 60) / 60, 9);
  });
  test("a missing or impossible time is unknown", () => {
    expect(
      strengthMinutesFromSets([
        { exercise_order: 1, started_at_utc: at(0), ended_at_utc: null },
      ]),
    ).toBeNull();
    expect(
      strengthMinutesFromSets([
        { exercise_order: 1, started_at_utc: at(30), ended_at_utc: at(0) },
      ]),
    ).toBeNull();
    expect(strengthMinutesFromSets([])).toBeNull();
  });
  test("without set times: half the duration, else unknown", () => {
    const base = {
      sets: [{ exercise_order: 1, started_at_utc: null, ended_at_utc: null }],
    };
    expect(
      doneStrengthMinutes({
        ...base,
        started_at_utc: at(0),
        ended_at_utc: at(3600),
      }),
    ).toEqual({ minutes: 30, minutes_source: "duration" });
    expect(
      doneStrengthMinutes({
        ...base,
        started_at_utc: null,
        ended_at_utc: null,
      }),
    ).toEqual({ minutes: null, minutes_source: null });
  });
});
