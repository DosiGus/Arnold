/**
 * Advice on the strength plan as a whole (Stufe 2): when Arnold offers a
 * lighter week and when one more set. All data is synthetic.
 */
import { describe, expect, it } from "vitest";
import {
  strengthAdvice,
  type AdviceExercise,
  type StrengthAdviceInput,
} from "../src/analytics/strength-advice";

const AS_OF = "2026-11-20";

type Verdict = NonNullable<AdviceExercise["progression"]>;
const fine: Verdict = {
  decision: "more_reps",
  reason: "building_reps",
  effort: "on_target",
  stalled_sessions: 0,
};
const reduced: Verdict = {
  decision: "reduce",
  reason: "stalled",
  effort: "limit",
  stalled_sessions: 2,
};
const atLimit: Verdict = { ...fine, effort: "limit", stalled_sessions: 1 };
const stuck: Verdict = {
  decision: "reduce",
  reason: "stalled",
  effort: "on_target",
  stalled_sessions: 3,
};

let n = 0;
const exercise = (
  progression: Verdict | null,
  over: Partial<AdviceExercise> = {},
): AdviceExercise => {
  n++;
  return {
    plan_item_id: `item-${n}`,
    exercise_id: `ex-${n}`,
    exercise_name: `Demo Übung ${n}`,
    muscle_group: "chest",
    target_sets: 3,
    last_date: "2026-11-18",
    progression,
    ...over,
  };
};
const advise = (
  exercises: AdviceExercise[],
  over: Partial<StrengthAdviceInput> = {},
) => strengthAdvice({ as_of: AS_OF, exercises, lighter_weeks: [], ...over });

describe("lighter week", () => {
  it("is offered when half of the recently trained exercises are strained", () => {
    const a = advise([
      exercise(reduced),
      exercise(atLimit),
      exercise(fine),
      exercise(fine),
    ]);
    expect(a.lighter_week).toEqual({
      suggested: true,
      judged: 4,
      strained: 2,
      blocked_by: null,
    });
    expect(a.more_sets).toEqual([]);
  });

  it("is not offered for one exercise, or with too little to judge", () => {
    expect(
      advise([exercise(reduced), exercise(fine), exercise(fine)]).lighter_week
        .suggested,
    ).toBe(false);
    expect(
      advise([exercise(reduced), exercise(reduced)]).lighter_week.suggested,
    ).toBe(false);
  });

  it("does not count a hard session that still made progress", () => {
    const hardButMoving: Verdict = { ...fine, effort: "limit" };
    const a = advise([
      exercise(hardButMoving),
      exercise(hardButMoving),
      exercise(hardButMoving),
    ]);
    expect(a.lighter_week).toMatchObject({ suggested: false, strained: 0 });
  });

  it("ignores exercises without a recommendation or trained long ago", () => {
    const a = advise([
      exercise(reduced),
      exercise(reduced),
      exercise(null),
      exercise(fine, { last_date: "2026-10-01" }),
      exercise(fine, { last_date: null }),
    ]);
    expect(a.lighter_week).toMatchObject({ suggested: false, judged: 2 });
  });

  it("counts an exercise planned in two sessions once", () => {
    const twice = exercise(reduced);
    const a = advise([
      twice,
      { ...twice, plan_item_id: "other" },
      exercise(fine),
    ]);
    expect(a.lighter_week.judged).toBe(2);
  });

  it("is held back while one is planned or running, and for four weeks after one", () => {
    const strained = () => [
      exercise(reduced),
      exercise(reduced),
      exercise(fine),
    ];
    expect(
      advise(strained(), {
        lighter_weeks: [{ status: "draft", end_date_local: "2026-11-26" }],
      }).lighter_week,
    ).toMatchObject({ suggested: false, blocked_by: "lighter_week_open" });
    expect(
      advise(strained(), {
        lighter_weeks: [{ status: "confirmed", end_date_local: "2026-11-01" }],
      }).lighter_week,
    ).toMatchObject({ suggested: false, blocked_by: "lighter_week_recent" });
    // Five weeks ago, or cancelled: offered again.
    expect(
      advise(strained(), {
        lighter_weeks: [
          { status: "confirmed", end_date_local: "2026-10-15" },
          { status: "cancelled", end_date_local: "2026-11-26" },
        ],
      }).lighter_week,
    ).toMatchObject({ suggested: true, blocked_by: null });
  });
});

describe("one more set", () => {
  it("is offered for an exercise stuck with reserve in a group below ten weekly sets", () => {
    const bench = exercise(stuck);
    const a = advise([
      bench,
      exercise(fine),
      exercise(fine, { muscle_group: "back" }),
    ]);
    expect(a.lighter_week.suggested).toBe(false);
    expect(a.more_sets).toEqual([
      {
        plan_item_id: bench.plan_item_id,
        exercise_id: bench.exercise_id,
        exercise_name: bench.exercise_name,
        muscle_group: "chest",
        target_sets: 3,
        suggested_sets: 4,
        weekly_sets: 6,
      },
    ]);
  });

  it("is not offered at the limit, with enough volume, or at five sets", () => {
    expect(
      advise([
        exercise({ ...stuck, effort: "limit" }),
        exercise(fine),
        exercise(fine),
      ]).more_sets,
    ).toEqual([]);
    expect(
      advise([
        exercise(stuck, { target_sets: 4 }),
        exercise(fine, { target_sets: 3 }),
        exercise(fine, { target_sets: 3 }),
      ]).more_sets,
    ).toEqual([]);
    expect(
      advise([
        exercise(stuck, { target_sets: 5 }),
        exercise(fine, { muscle_group: "back" }),
      ]).more_sets,
    ).toEqual([]);
  });

  it("is not offered when the weight went down for missing the range", () => {
    const missed: Verdict = { ...stuck, reason: "missed_range" };
    expect(advise([exercise(missed), exercise(fine)]).more_sets).toEqual([]);
  });

  it("treats an unknown set count or muscle group as unknown, never as zero", () => {
    expect(
      advise([exercise(stuck), exercise(fine, { target_sets: null })])
        .more_sets,
    ).toEqual([]);
    expect(
      advise([exercise(stuck, { muscle_group: null }), exercise(fine)])
        .more_sets,
    ).toEqual([]);
  });

  it("offers at most two exercises, one per muscle group, in plan order", () => {
    const a = advise([
      exercise(stuck, { muscle_group: "chest" }),
      exercise(stuck, { muscle_group: "chest" }),
      exercise(stuck, { muscle_group: "back" }),
      exercise(stuck, { muscle_group: "legs" }),
      exercise(fine, { muscle_group: "arms" }),
      exercise(fine, { muscle_group: "arms" }),
      exercise(fine, { muscle_group: "arms" }),
      exercise(fine, { muscle_group: "arms" }),
      exercise(fine, { muscle_group: "arms" }),
    ]);
    expect(a.lighter_week.suggested).toBe(false);
    expect(a.more_sets.map((m) => m.muscle_group)).toEqual(["chest", "back"]);
  });

  it("gives way to the lighter week", () => {
    const a = advise([exercise(stuck), exercise(reduced), exercise(fine)]);
    expect(a.lighter_week.suggested).toBe(true);
    expect(a.more_sets).toEqual([]);
  });
});
