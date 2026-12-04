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
