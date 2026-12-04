import { describe, expect, test } from "vitest";
import { restAdherence } from "../src/analytics/planner/rest-adherence";
import type { RestAdherenceInput } from "../src/analytics/planner/types";

type Exercise = RestAdherenceInput["sessions"][number]["exercises"][number];

const T0 = Date.UTC(2026, 10, 2, 10, 0, 0);
const iso = (s: number) => new Date(T0 + s * 1000).toISOString();

/** Sets of 30 s work separated by the given rests (seconds, null = unknown). */
function sets(rests: Array<number | null>, side: string | null = null) {
  const out: Exercise["sets"] = [];
  let clock = 0;
  for (let i = 0; i <= rests.length; i += 1) {
    const rest = i === 0 ? 0 : rests[i - 1];
    if (rest === null) {
      out.push({
        set_number: i + 1,
        side,
        started_at_utc: null,
        ended_at_utc: null,
      });
      clock += 60;
      continue;
    }
    clock += rest;
    out.push({
      set_number: i + 1,
      side,
      started_at_utc: iso(clock),
      ended_at_utc: iso(clock + 30),
    });
    clock += 30;
  }
  return out;
}

function exercise(
  over: Partial<Exercise> & { sets: Exercise["sets"] },
): Exercise {
  return {
    exercise_id: "squat",
    role: "main",
    compound: true,
    planned_rest_s: 100,
    ...over,
  };
}

function session(n: number, ex: Exercise[]) {
  return {
    workout_id: `w${n}`,
    date_local: `2026-11-${String(n).padStart(2, "0")}`,
    exercises: ex,
  };
}

/** Three sessions of one exercise with the same rests. */
function three(
  rests: number[],
  over: Partial<Exercise> = {},
  extra: Partial<RestAdherenceInput> = {},
) {
  return restAdherence({
    sessions: [1, 2, 3].map((n) =>
      session(n, [exercise({ sets: sets(rests), ...over })]),
    ),
    short_rests_by_choice: false,
    recently_hinted: [],
    ...extra,
  });
}

describe("restAdherence rests (R-F110-01, P33, I-18)", () => {
  test("rest is start of the set minus end of the previous set", () => {
    const r = restAdherence({
      sessions: [session(1, [exercise({ sets: sets([60, 90, 120]) })])],
      short_rests_by_choice: false,
      recently_hinted: [],
    });
    expect(r.rests.map((x) => x.rest_actual_s)).toEqual([60, 90, 120]);
    expect(r.rests.map((x) => x.set_number)).toEqual([2, 3, 4]);
  });

  test("below 10 s or above 900 s is null; 10 and 900 count", () => {
    const r = restAdherence({
      sessions: [session(1, [exercise({ sets: sets([9, 10, 900, 901]) })])],
      short_rests_by_choice: false,
      recently_hinted: [],
    });
    expect(r.rests.map((x) => x.rest_actual_s)).toEqual([null, 10, 900, null]);
  });

  test("a missing time is null, never 0", () => {
    const r = restAdherence({
      sessions: [session(1, [exercise({ sets: sets([60, null, 60]) })])],
      short_rests_by_choice: false,
      recently_hinted: [],
    });
    expect(r.rests.map((x) => x.rest_actual_s)).toEqual([60, null, null]);
  });

  test("the changeover between exercises is never a rest", () => {
    const r = restAdherence({
      sessions: [
        session(1, [
          exercise({ exercise_id: "a", sets: sets([60]) }),
          exercise({
            exercise_id: "b",
            sets: sets([60]).map((s) => ({
              ...s,
              started_at_utc: iso(1000 + s.set_number * 90),
              ended_at_utc: iso(1030 + s.set_number * 90),
            })),
          }),
        ]),
      ],
      short_rests_by_choice: false,
      recently_hinted: [],
    });
    // One rest per exercise (two sets each); nothing across a and b.
    expect(r.rests.map((x) => [x.exercise_id, x.set_number])).toEqual([
      ["a", 2],
      ["b", 2],
    ]);
  });

  test("sides are paired with their own side", () => {
    const left = sets([60, 60], "left");
    const right = sets([60, 60], "right").map((s) => ({
      ...s,
      started_at_utc: iso(500 + s.set_number * 90),
      ended_at_utc: iso(530 + s.set_number * 90),
    }));
    const r = restAdherence({
      sessions: [session(1, [exercise({ sets: [...left, ...right] })])],
      short_rests_by_choice: false,
      recently_hinted: [],
    });
    expect(r.rests).toHaveLength(4);
    expect(r.rests.every((x) => x.rest_actual_s !== null)).toBe(true);
  });
});

describe("restAdherence findings (F110, P33, limits 0.6 and 1.5)", () => {
  // planned 100 s: rests of 60 s give ratio 0.6.
  test("short_rests only below 0.6 (0.60 no, 0.59 yes)", () => {
    expect(three([60, 60]).per_exercise[0]).toMatchObject({
      mean_ratio_last3: 0.6,
      finding: null,
    });
    expect(three([59, 59]).per_exercise[0]).toMatchObject({
      mean_ratio_last3: 0.59,
      finding: "short_rests",
    });
  });

  test("long_rests only above 1.5 (1.50 no, 1.51 yes)", () => {
    expect(three([150, 150]).per_exercise[0]).toMatchObject({
      mean_ratio_last3: 1.5,
      finding: null,
    });
    expect(three([151, 151]).per_exercise[0]).toMatchObject({
      mean_ratio_last3: 1.51,
      finding: "long_rests",
    });
  });

  test("the ratio of a session is the median of its rests", () => {
    const r = restAdherence({
      sessions: [session(1, [exercise({ sets: sets([20, 100, 400]) })])],
      short_rests_by_choice: false,
      recently_hinted: [],
    });
    expect(r.per_exercise[0].ratios).toEqual([1]);
  });

  test("needs three measured sessions, each with at least two rests", () => {
    const two = restAdherence({
      sessions: [1, 2].map((n) =>
        session(n, [exercise({ sets: sets([50, 50]) })]),
      ),
      short_rests_by_choice: false,
      recently_hinted: [],
    });
    expect(two.per_exercise[0]).toMatchObject({
      sessions_measured: 2,
      mean_ratio_last3: null,
      finding: null,
    });
    // One session has only one rest: it does not count as measured.
    const thin = restAdherence({
      sessions: [
        session(1, [exercise({ sets: sets([50, 50]) })]),
        session(2, [exercise({ sets: sets([50]) })]),
        session(3, [exercise({ sets: sets([50, 50]) })]),
      ],
      short_rests_by_choice: false,
      recently_hinted: [],
    });
    expect(thin.per_exercise[0].ratios).toEqual([0.5, null, 0.5]);
    expect(thin.per_exercise[0].finding).toBeNull();
  });

  test("the last three measured sessions decide, older ones do not", () => {
    const r = restAdherence({
      sessions: [
        session(1, [exercise({ sets: sets([200, 200]) })]),
        ...[2, 3, 4].map((n) =>
          session(n, [exercise({ sets: sets([50, 50]) })]),
        ),
      ],
      short_rests_by_choice: false,
      recently_hinted: [],
    });
    expect(r.per_exercise[0]).toMatchObject({
      mean_ratio_last3: 0.5,
      finding: "short_rests",
    });
  });

  test("short_rests only for main or secondary compound exercises", () => {
    expect(
      three([50, 50], { role: "accessory" }).per_exercise[0].finding,
    ).toBeNull();
    expect(three([50, 50], { role: null }).per_exercise[0].finding).toBeNull();
    expect(
      three([50, 50], { compound: false }).per_exercise[0].finding,
    ).toBeNull();
    expect(three([50, 50], { role: "secondary" }).per_exercise[0].finding).toBe(
      "short_rests",
    );
    // long_rests has no such limit.
    expect(
      three([200, 200], { role: "accessory", compound: false }).per_exercise[0]
        .finding,
    ).toBe("long_rests");
  });

  test("an unknown or zero plan rest gives no ratio", () => {
    expect(
      three([50, 50], { planned_rest_s: null }).per_exercise[0],
    ).toMatchObject({ ratios: [null, null, null], finding: null });
    expect(
      three([50, 50], { planned_rest_s: 0 }).per_exercise[0].finding,
    ).toBeNull();
  });

  test("no short_rests when the user chose short rests (R-F110-06)", () => {
    expect(
      three([50, 50], {}, { short_rests_by_choice: true }).per_exercise[0]
        .finding,
    ).toBeNull();
    expect(
      three([200, 200], {}, { short_rests_by_choice: true }).per_exercise[0]
        .finding,
    ).toBe("long_rests");
  });

  test("an exercise hinted in the last 28 days gets no new finding", () => {
    const r = three([50, 50], {}, { recently_hinted: ["squat"] });
    expect(r.per_exercise[0]).toMatchObject({
      mean_ratio_last3: 0.5,
      finding: null,
    });
  });

  test("no sets, no result", () => {
    expect(
      restAdherence({
        sessions: [],
        short_rests_by_choice: false,
        recently_hinted: [],
      }),
    ).toEqual({ per_exercise: [], rests: [] });
  });
});
