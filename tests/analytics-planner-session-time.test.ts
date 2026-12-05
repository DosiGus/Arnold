import { describe, expect, test } from "vitest";
import {
  TIME_HINT_ABOVE,
  TIME_OVERRIDABLE_ABOVE,
} from "../src/analytics/planner/constants";
import { estimateSessionTime } from "../src/analytics/planner/session-time";
import { SESSION_TIME_VERSION } from "../src/analytics/planner/version";
import type {
  ExerciseTraits,
  SessionTimeInput,
} from "../src/analytics/planner/types";

type Item = SessionTimeInput["items"][number];

const traits = (over: Partial<ExerciseTraits> = {}): ExerciseTraits => ({
  exercise_id: "x",
  pattern: "isolation_upper",
  leg_damage: "none",
  area_load: {},
  core_type: null,
  runner_slot_types: [],
  measure: "reps",
  hold_s: null,
  plyo: null,
  delt_head: null,
  push_angle: null,
  isolation_group: null,
  main_ok: false,
  compound: false,
  unilateral: false,
  long_setup: false,
  derived: false,
  ...over,
});

let counter = 0;
const item = (over: Partial<Item> = {}): Item => ({
  plan_item_id: `p${(counter += 1)}`,
  traits: traits(),
  role: "accessory",
  sets: 3,
  reps_min: 12,
  reps_max: 12,
  target_seconds: null,
  rest_seconds: 90,
  superset_group: null,
  exercise_order: counter,
  ...over,
});

const input = (
  items: Item[],
  over: Partial<SessionTimeInput> = {},
): SessionTimeInput => ({
  items,
  warmup_sets_main: 3,
  general_warmup_min: 5,
  cardio_finisher_min: null,
  mobility_after_min: null,
  combine_run_min: null,
  budget_min: 45,
  ...over,
});

/** F63 calibration: 2 compounds (8 reps, 150 s) + 2 isolations (12 reps, 90 s). */
const calibration = (over: Partial<SessionTimeInput> = {}) =>
  input(
    [
      item({
        traits: traits({ compound: true }),
        role: "main",
        reps_min: 8,
        reps_max: 8,
        rest_seconds: 150,
        exercise_order: 1,
      }),
      item({
        traits: traits({ compound: true, long_setup: true }),
        role: "secondary",
        reps_min: 8,
        reps_max: 8,
        rest_seconds: 150,
        exercise_order: 2,
      }),
      item({ exercise_order: 3 }),
      item({ exercise_order: 4 }),
    ],
    over,
  );

const sum = (e: ReturnType<typeof estimateSessionTime>) =>
  e.parts.warmup +
  (e.parts.work ?? 0) +
  (e.parts.rest ?? 0) +
  e.parts.changeover +
  e.parts.cardio +
  e.parts.mobility_after +
  e.parts.combine_run;

/** OR-108: the strength block only (what the budget covers). */
const strengthSum = (e: ReturnType<typeof estimateSessionTime>) =>
  e.parts.warmup +
  (e.parts.work ?? 0) +
  (e.parts.rest ?? 0) +
  e.parts.changeover;

describe("estimateSessionTime", () => {
  test("I-07 / C3 8.3: calibration case is 43.5 min", () => {
    const e = estimateSessionTime(calibration());
    expect(sum(e)).toBeCloseTo(43.5, 9);
    expect(e.parts.warmup).toBe(8);
    expect(e.parts.changeover).toBe(3.5);
    expect(e.minutes).toBe(44); // rounded up to whole minutes
    expect(e.band).toBe("within");
    expect(e.model_version).toBe(SESSION_TIME_VERSION);
  });

  test("I-07 (OR-108): the 10 min cardio finisher is an extra: 53.5 min in total, 43.5 min count", () => {
    const e = estimateSessionTime(calibration({ cardio_finisher_min: 10 }));
    expect(sum(e)).toBeCloseTo(53.5, 9);
    expect(e.minutes).toBe(54);
    expect(e.strength_minutes).toBe(44);
    expect(e.extra_minutes).toBe(10);
    expect(e.budget_ratio).toBeCloseTo(43.5 / 45, 6);
    expect(e.band).toBe("within");
  });

  test("OR-108: 60 min budget + 10 min mobility + 10 min cardio: strength block ~60 min, within, 60 + 20 optional", () => {
    const base = calibration({ budget_min: 60, general_warmup_min: 5 });
    const plain = estimateSessionTime(base);
    const withExtras = estimateSessionTime({
      ...base,
      mobility_after_min: 10,
      cardio_finisher_min: 10,
    });
    expect(withExtras.strength_minutes).toBe(plain.strength_minutes);
    expect(withExtras.budget_ratio).toBe(plain.budget_ratio);
    expect(withExtras.band).toBe("within");
    expect(withExtras.extra_minutes).toBe(20);
    expect(withExtras.minutes).toBe((plain.minutes ?? 0) + 20);
    // A long strength block on its own is reported, extras or not.
    const tight = estimateSessionTime({
      ...base,
      budget_min: 30,
      mobility_after_min: 10,
    });
    expect(tight.band).toBe("exceeded");
  });

  test("OR-108: a combined run with its transition is an extra, too", () => {
    const plain = estimateSessionTime(calibration());
    const run = estimateSessionTime(calibration({ combine_run_min: 30 }));
    expect(run.extra_minutes).toBe(35);
    expect(run.budget_ratio).toBe(plain.budget_ratio);
    expect(run.strength_minutes).toBe(plain.strength_minutes);
  });

  test("E5 1.6 (OR-108): the strength block of 43.5 min against a smaller budget: 1.20 nothing, above it a hint", () => {
    // 43.5 min of strength; the budget is the free variable (extras are not).
    const at = estimateSessionTime(calibration({ budget_min: 36.25 }));
    const over = estimateSessionTime(calibration({ budget_min: 36.2 }));
    expect(strengthSum(at)).toBeCloseTo(43.5, 9);
    expect(at.band).toBe("within");
    expect(over.band).toBe("long");
    expect(TIME_HINT_ABOVE * 36.25).toBeCloseTo(43.5, 9);
  });

  test("E5 1.6 (OR-108): hint up to 1.35, block above", () => {
    const at = estimateSessionTime(calibration({ budget_min: 32.25 }));
    const over = estimateSessionTime(calibration({ budget_min: 32.2 }));
    expect(at.band).toBe("long");
    expect(over.band).toBe("exceeded");
    expect(TIME_OVERRIDABLE_ABOVE * 32.2).toBeLessThan(43.5);
    expect(TIME_OVERRIDABLE_ABOVE * 32.25).toBeGreaterThan(43.5);
  });

  test("E5 W1-3: one function, same input same result, no mutation", () => {
    const i = calibration();
    const copy = structuredClone(i);
    expect(estimateSessionTime(i)).toEqual(estimateSessionTime(i));
    expect(i).toEqual(copy);
  });

  test("I-18: unknown sets give minutes null and name the item", () => {
    const e = estimateSessionTime(
      input([item({ sets: null, plan_item_id: "u1" }), item()]),
    );
    expect(e.minutes).toBeNull();
    expect(e.band).toBeNull();
    expect(e.budget_ratio).toBeNull();
    expect(e.parts.work).toBeNull();
    expect(e.unknown_items).toEqual(["u1"]);
  });

  test("I-18: unknown exercise (traits null) is not zero", () => {
    const e = estimateSessionTime(
      input([item({ traits: null, plan_item_id: "u2" })]),
    );
    expect(e.minutes).toBeNull();
    expect(e.unknown_items).toEqual(["u2"]);
  });

  test("missing rest_seconds counts the whole set: 3 min compound, 2 isolation", () => {
    const e = estimateSessionTime(
      input(
        [
          item({
            traits: traits({ compound: true }),
            rest_seconds: null,
            exercise_order: 1,
          }),
          item({ rest_seconds: null, exercise_order: 2 }),
        ],
        { warmup_sets_main: 0, general_warmup_min: 0 },
      ),
    );
    // 3 x 3 + 3 x 2 + one changeover of 1.0
    expect(sum(e)).toBeCloseTo(16, 9);
  });

  test("superset round = (work_a + work_b + rest) / 60, one changeover", () => {
    const e = estimateSessionTime(
      input(
        [
          item({ sets: 2, reps_min: 10, reps_max: 10, superset_group: 1 }),
          item({ sets: 2, reps_min: 10, reps_max: 10, superset_group: 1 }),
          item({ sets: 2, reps_min: 10, reps_max: 10, exercise_order: 99 }),
        ],
        { warmup_sets_main: 0, general_warmup_min: 0 },
      ),
    );
    // pair: 2 x (40 + 40 + 90) / 60 = 5.667; single: 2 x (40 + 90) / 60 = 4.333
    expect(e.parts.work).toBeCloseTo((2 * 80 + 2 * 40) / 60, 6);
    expect(e.parts.rest).toBeCloseTo((2 * 90 + 2 * 90) / 60, 6);
    expect(e.parts.changeover).toBe(1); // pair is the first block, single is second
  });

  test("hold exercise: work_s = target_seconds + 10", () => {
    const hold = traits({ measure: "seconds", hold_s: 30 });
    const e = estimateSessionTime(
      input(
        [
          item({
            traits: hold,
            sets: 3,
            reps_min: null,
            reps_max: null,
            target_seconds: 30,
            rest_seconds: 60,
          }),
        ],
        { warmup_sets_main: 0, general_warmup_min: 0 },
      ),
    );
    expect(e.parts.work).toBeCloseTo((3 * 40) / 60, 9);
  });

  test("unilateral exercise doubles the work time", () => {
    const run = (unilateral: boolean) =>
      estimateSessionTime(
        input(
          [
            item({
              traits: traits({ unilateral }),
              sets: 3,
              reps_min: 10,
              reps_max: 10,
            }),
          ],
          { warmup_sets_main: 0, general_warmup_min: 0 },
        ),
      );
    expect(run(true).parts.work).toBeCloseTo(
      2 * (run(false).parts.work ?? 0),
      9,
    );
  });

  test("work seconds are clamped to 30..60 s", () => {
    const work = (reps: number) =>
      estimateSessionTime(
        input([item({ sets: 1, reps_min: reps, reps_max: reps })], {
          warmup_sets_main: 0,
          general_warmup_min: 0,
        }),
      ).parts.work;
    expect(work(3)).toBeCloseTo(30 / 60, 9);
    expect(work(30)).toBeCloseTo(60 / 60, 9);
  });

  test("cardio, mobility and combined run count; run adds 5 min transition", () => {
    const e = estimateSessionTime(
      input([], {
        warmup_sets_main: 0,
        general_warmup_min: 0,
        cardio_finisher_min: 10,
        mobility_after_min: 6,
        combine_run_min: 25,
      }),
    );
    expect(e.parts.cardio).toBe(10);
    expect(e.parts.mobility_after).toBe(6);
    expect(e.parts.combine_run).toBe(30);
    expect(e.minutes).toBe(46);
  });

  test("E5 B12: 4 bodyweight compounds as 2 supersets, 2 rounds, 10 min cardio ≈ 29", () => {
    const t = traits({ compound: true });
    const e = estimateSessionTime(
      input(
        [1, 1, 2, 2].map((g, n) =>
          item({
            traits: t,
            sets: 2,
            reps_min: 10,
            reps_max: 10,
            rest_seconds: 60,
            superset_group: g,
            exercise_order: n + 1,
          }),
        ),
        {
          warmup_sets_main: 2,
          general_warmup_min: 5,
          cardio_finisher_min: 10,
          budget_min: 30,
        },
      ),
    );
    expect(e.minutes).toBeGreaterThanOrEqual(27);
    expect(e.minutes).toBeLessThanOrEqual(31);
  });

  test("no budget: ratio and band stay null", () => {
    const e = estimateSessionTime(calibration({ budget_min: null }));
    expect(e.minutes).toBe(44);
    expect(e.budget_ratio).toBeNull();
    expect(e.band).toBeNull();
  });
});
