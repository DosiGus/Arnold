/**
 * The progression engine inside "so gemacht": what the card proposes is
 * what log_workout saves, and the cases where Arnold keeps last time's
 * values instead of recommending anything.
 */
import { describe, expect, it } from "vitest";
import { createFixtureLogging } from "../src/server/workout/fixture";
import {
  proposeActivePlan,
  proposeExercise,
  withBackoff,
  withPlannedSets,
} from "../src/server/workout/proposal";
import { strengthAdviceFor } from "../src/server/workout/advice";
import type { ArnoldDataset } from "../src/shared/arnold-schema-v1";
import {
  WriteResponseSchema,
  type WriteResponse,
} from "../src/shared/workout-contract";

function ok(response: WriteResponse) {
  expect(response.error).toBeNull();
  WriteResponseSchema.parse(response);
  return response.result!;
}
const day = (date: string, exercises: unknown[]) => ({
  request_id: crypto.randomUUID(),
  workout_date_local: date,
  timezone: "Europe/Berlin",
  plan_version_id: "fixture-plan-v1",
  session_id: "fixture-push",
  source: "ui",
  exercises,
});
const benchAt = (load: number, ...reps: number[]) => ({
  plan_item_id: "fixture-item-1",
  sets: reps.map((r) => ({ reps: r, load_kg: load })),
});
const incline = { plan_item_id: "fixture-item-2", load_kg: 20 };

async function logged(...days: [string, unknown[]][]) {
  const r = createFixtureLogging();
  for (const [date, exercises] of days)
    ok(await r.service.execute("log_workout", day(date, exercises)));
  return r;
}

const benchProposal = (data: ArnoldDataset) =>
  proposeActivePlan(data)[0].exercises[0];

describe("progression in the session proposal", () => {
  it("proposes one step more after every set reached the top", async () => {
    const r = await logged(["2026-10-20", [benchAt(60, 12, 12, 12), incline]]);
    const bench = benchProposal(await r.store.read());
    expect(bench.source).toBe("progression");
    expect(bench.progression).toMatchObject({
      decision: "increase",
      change_kg: 2.5,
      rep_min: 8,
      rep_max: 12,
    });
    expect(bench.sets.map((s) => [s.reps, s.load_kg])).toEqual([
      [8, 62.5],
      [8, 62.5],
      [8, 62.5],
    ]);
  });

  it("saves exactly what it proposed", async () => {
    const r = await logged(["2026-10-20", [benchAt(60, 12, 12, 12), incline]]);
    const shown = benchProposal(await r.store.read());
    const saved = ok(
      await r.service.execute("log_workout", {
        ...day("2026-10-22", []),
        exercises: undefined,
      }),
    );
    expect(
      saved.sets
        .filter((s) => s.exercise_id === "fixture-bench")
        .map((s) => ({ reps: s.reps, load_kg: s.load_kg, side: s.side })),
    ).toEqual(shown.sets);
  });

  it("deloads after missing the range twice and is not fooled by the deload", async () => {
    const r = await logged(
      ["2026-10-20", [benchAt(80, 6, 6, 5), incline]],
      ["2026-10-22", [benchAt(80, 6, 5, 5), incline]],
    );
    const bench = benchProposal(await r.store.read());
    expect(bench.progression).toMatchObject({
      decision: "reduce",
      reason: "missed_range",
      change_kg: -7.5,
    });
    expect(bench.sets.map((s) => [s.reps, s.load_kg])).toEqual([
      [8, 72.5],
      [8, 72.5],
      [8, 72.5],
    ]);
    // Done as proposed: the lighter session builds repetitions from here.
    ok(await r.service.execute("log_workout", day("2026-10-24", [])));
    const after = benchProposal(await r.store.read());
    expect(after.progression?.decision).toBe("more_reps");
    expect(after.sets.map((s) => [s.reps, s.load_kg])[0]).toEqual([9, 72.5]);
  });

  it("recomputes a corrected workout from the sessions before it", async () => {
    const r = await logged(
      ["2026-10-20", [benchAt(60, 12, 12, 12), incline]],
      ["2026-10-22", [benchAt(62.5, 8, 8, 8), incline]],
    );
    const data = await r.store.read();
    const newest = data.workouts.find(
      (w) => w.workout_date_local === "2026-10-22",
    )!;
    const exercise = data.exercises.find(
      (e) => e.exercise_id === "fixture-bench",
    )!;
    const item = data.planItems.find(
      (i) => i.plan_item_id === "fixture-item-1",
    )!;
    const replaced = proposeExercise(data, exercise, item, {
      excludeWorkoutId: newest.workout_id,
    });
    expect(replaced.progression?.decision).toBe("increase");
    expect(replaced.sets[0].load_kg).toBe(62.5);
  });

  it("keeps last time's values when the plan has no repetition range", async () => {
    const r = await logged(["2026-10-20", [benchAt(60, 12, 12, 12), incline]]);
    const data = await r.store.read();
    const exercise = data.exercises.find(
      (e) => e.exercise_id === "fixture-bench",
    )!;
    const item = {
      ...data.planItems.find((i) => i.plan_item_id === "fixture-item-1")!,
      rep_min: null,
      rep_max: null,
    };
    const proposed = proposeExercise(data, exercise, item);
    expect(proposed.source).toBe("last_time");
    expect(proposed.progression).toBeUndefined();
    expect(proposed.sets.map((s) => [s.reps, s.load_kg])[0]).toEqual([12, 60]);
    // An exercise outside the plan (a swap or an extra) never gets one.
    expect(proposeExercise(data, exercise, undefined).source).toBe("last_time");
  });

  it("starts the history anew when the exercise was measured differently", async () => {
    const r = await logged(
      ["2026-10-20", [benchAt(80, 6, 6, 6), incline]],
      [
        "2026-10-22",
        [
          {
            plan_item_id: "fixture-item-1",
            load_basis: "machine_display",
            sets: [
              { reps: 6, load_kg: 50 },
              { reps: 6, load_kg: 50 },
            ],
          },
          incline,
        ],
      ],
    );
    const bench = benchProposal(await r.store.read());
    // Two misses, but measured two ways: no deload, the machine counts alone.
    expect(bench.conventions.load_basis).toBe("machine_display");
    expect(bench.progression?.decision).toBe("more_reps");
    // The plan has three sets: the proposal has three again, the third as
    // the second.
    expect(bench.sets.map((s) => [s.reps, s.load_kg])).toEqual([
      [7, 50],
      [7, 50],
      [7, 50],
    ]);
  });
  it("saves last time's values when the user says so explicitly", async () => {
    const r = await logged(["2026-10-20", [benchAt(60, 12, 12, 12), incline]]);
    const saved = ok(
      await r.service.execute("log_workout", {
        ...day("2026-10-22", []),
        same_as_last_time: true,
      }),
    );
    expect(
      saved.sets
        .filter((s) => s.exercise_id === "fixture-bench")
        .map((s) => [s.reps, s.load_kg]),
    ).toEqual([
      [12, 60],
      [12, 60],
      [12, 60],
    ]);
  });
});

describe("the plan sets the number of sets", () => {
  const set = (reps: number, side: "both" | "left" | "right" = "both") => ({
    reps,
    load_kg: 20,
    side,
  });

  it("cuts after the last planned set and fills up with the last one", () => {
    const three = [set(10), set(9), set(8)];
    expect(withPlannedSets(three, 2, "bilateral_simultaneous")).toEqual([
      set(10),
      set(9),
    ]);
    expect(withPlannedSets(three, 4, "bilateral_simultaneous")).toEqual([
      ...three,
      set(8),
    ]);
    expect(withPlannedSets(three, 3, "bilateral_simultaneous")).toEqual(three);
    // No number in the plan: as it was.
    expect(withPlannedSets(three, null, "bilateral_simultaneous")).toBe(three);
  });

  it("counts both sides of a one-sided exercise as one set", () => {
    const two = [
      set(10, "left"),
      set(10, "right"),
      set(9, "left"),
      set(8, "right"),
    ];
    expect(withPlannedSets(two, 1, "unilateral")).toEqual(two.slice(0, 2));
    expect(withPlannedSets(two, 3, "unilateral")).toEqual([
      ...two,
      set(9, "left"),
      set(8, "right"),
    ]);
  });

  it("proposes the planned sets again after a session with fewer", async () => {
    const r = await logged(["2026-10-20", [benchAt(60, 10, 10), incline]]);
    const bench = benchProposal(await r.store.read());
    expect(bench.target_sets).toBe(3);
    expect(bench.sets.map((s) => [s.reps, s.load_kg])).toEqual([
      [11, 60],
      [11, 60],
      [11, 60],
    ]);
  });
});

describe("a lighter week in the proposal", () => {
  /** The stored data with the newest workout turned into a lighter session. */
  async function withLighterWeek(...days: [string, unknown[]][]) {
    const r = await logged(...days);
    const data = await r.store.read();
    const newest = days.at(-1)![0];
    const item = data.planItems.find(
      (i) => i.plan_item_id === "fixture-item-1",
    )!;
    const lighterItem = { ...item, plan_version_id: "temp", target_sets: 2 };
    const lighterData = {
      ...data,
      workouts: data.workouts.map((w) =>
        w.workout_date_local === newest ? { ...w, plan_version_id: "temp" } : w,
      ),
      planAdjustments: [
        { plan_version_id: "temp", lighter: true },
      ] as unknown as ArnoldDataset["planAdjustments"],
    };
    const exercise = data.exercises.find(
      (e) => e.exercise_id === item.exercise_id,
    )!;
    return { data: lighterData, item, lighterItem, exercise };
  }

  it("takes the last normal weight at the bottom of the range, with the week's sets", async () => {
    const { data, lighterItem, exercise } = await withLighterWeek(
      ["2026-10-20", [benchAt(60, 11, 11, 10), incline]],
      ["2026-10-27", [benchAt(60, 8, 8), incline]],
    );
    const proposed = proposeExercise(data, exercise, lighterItem);
    expect(proposed.lighter).toBe(true);
    expect(proposed.source).toBe("last_time");
    expect(proposed.progression).toBeUndefined();
    expect(proposed.last_date).toBe("2026-10-20");
    expect(proposed.sets.map((s) => [s.reps, s.load_kg])).toEqual([
      [8, 60],
      [8, 60],
    ]);
  });

  it("builds the next normal session on the last normal one", async () => {
    const { data, item, exercise } = await withLighterWeek(
      ["2026-10-20", [benchAt(60, 11, 11, 10), incline]],
      ["2026-10-27", [benchAt(60, 8, 8), incline]],
    );
    const proposed = proposeExercise(data, exercise, item);
    expect(proposed.lighter).toBeUndefined();
    expect(proposed.last_date).toBe("2026-10-20");
    expect(proposed.progression?.decision).toBe("more_reps");
    expect(proposed.sets.map((s) => [s.reps, s.load_kg])).toEqual([
      [12, 60],
      [12, 60],
      [11, 60],
    ]);
  });

  it("does not turn a stall from before the lighter week into a lighter weight", async () => {
    const stuck: [string, unknown[]][] = [
      ["2026-10-06", [benchAt(60, 9, 9, 9), incline]],
      ["2026-10-13", [benchAt(60, 9, 9, 9), incline]],
      ["2026-10-20", [benchAt(60, 9, 9, 9), incline]],
      ["2026-10-27", [benchAt(60, 9, 9, 9), incline]],
    ];
    const r = await logged(...stuck);
    expect(benchProposal(await r.store.read()).progression?.decision).toBe(
      "reduce",
    );
    const { data, item, exercise } = await withLighterWeek(...stuck, [
      "2026-11-03",
      [benchAt(60, 8, 8), incline],
    ]);
    const proposed = proposeExercise(data, exercise, item);
    expect(proposed.progression?.decision).toBe("more_reps");
    expect(proposed.sets[0]).toMatchObject({ reps: 10, load_kg: 60 });
  });
});

describe("Arnold's advice from the stored data", () => {
  it("judges the exercises of the active plan from the newest training day", async () => {
    const r = await logged(
      ["2026-10-20", [benchAt(60, 9, 9, 9), incline]],
      ["2026-10-22", [benchAt(60, 9, 9, 9), incline]],
    );
    const data = await r.store.read();
    const advice = strengthAdviceFor(data, new Date("2026-10-23T10:00:00Z"))!;
    expect(advice.as_of).toBe("2026-10-22");
    expect(advice.lighter_week.suggested).toBe(false);
    expect(advice.lighter_week.judged).toBeGreaterThanOrEqual(1);
    // Three weeks later the last training says nothing about today.
    expect(
      strengthAdviceFor(data, new Date("2026-11-13T10:00:00Z")),
    ).toBeNull();
  });

  it("has nothing to say without a completed training", async () => {
    const r = createFixtureLogging();
    expect(
      strengthAdviceFor(await r.store.read(), new Date("2026-10-23T10:00:00Z")),
    ).toBeNull();
  });
});

describe("a heavy first set and lighter sets after it", () => {
  const conventions = {
    load_basis: "total",
    execution_mode: "bilateral_simultaneous",
    implement_count: 1,
    reps_basis: "total",
  } as const;
  const set = (load_kg: number | null, reps = 5) => ({
    reps,
    load_kg,
    side: "both" as const,
  });

  it("takes about 10 % off the sets after the first, on the equipment's step", () => {
    expect(
      withBackoff([set(100), set(100), set(100)], conventions, 2.5),
    ).toEqual([set(100), set(90), set(90)]);
    expect(withBackoff([set(62.5), set(62.5)], conventions, 2.5)).toEqual([
      set(62.5),
      set(57.5),
    ]);
    // A coarse step still goes down one step.
    expect(withBackoff([set(20), set(20)], conventions, 5)).toEqual([
      set(20),
      set(15),
    ]);
  });

  it("leaves sets that already differ, a single set and unknown weights alone", () => {
    const own = [set(100), set(85), set(85)];
    expect(withBackoff(own, conventions, 2.5)).toBe(own);
    const one = [set(100)];
    expect(withBackoff(one, conventions, 2.5)).toBe(one);
    const unknown = [set(null), set(null)];
    expect(withBackoff(unknown, conventions, 2.5)).toBe(unknown);
    const body = [set(null), set(null)];
    expect(
      withBackoff(body, { ...conventions, load_basis: "bodyweight_only" }, 2.5),
    ).toBe(body);
  });

  it("keeps both sides of the first set heavy on a one-sided exercise", () => {
    const sides = (load: number) =>
      (["left", "right"] as const).map((side) => ({
        reps: 8,
        load_kg: load,
        side,
      }));
    expect(
      withBackoff(
        [...sides(20), ...sides(20)],
        {
          ...conventions,
          execution_mode: "unilateral",
          reps_basis: "per_side",
        },
        2,
      ),
    ).toEqual([...sides(20), ...sides(18)]);
  });

  it("builds the scheme once and then moves both weights with the progression", async () => {
    const r = await logged(["2026-10-20", [benchAt(60, 12, 12, 12), incline]]);
    const data = await r.store.read();
    const item = {
      ...data.planItems.find((i) => i.plan_item_id === "fixture-item-1")!,
      set_scheme: "top_backoff" as const,
      exercise_role: "main" as const,
    };
    const exercise = data.exercises.find(
      (e) => e.exercise_id === item.exercise_id,
    )!;
    const first = proposeExercise(data, exercise, item);
    expect(first.set_scheme).toBe("top_backoff");
    expect(first.progression?.decision).toBe("increase");
    expect(first.sets.map((s) => [s.reps, s.load_kg])).toEqual([
      [8, 62.5],
      [8, 57.5],
      [8, 57.5],
    ]);
    // The exercise the session is built around warms up towards the first set.
    expect(first.warmup).toEqual([
      { reps: 8, load_kg: 30 },
      { reps: 3, load_kg: 45 },
    ]);

    // Trained like that with every set at the top: both weights go up a step.
    const again = await logged(
      ["2026-10-20", [benchAt(60, 12, 12, 12), incline]],
      [
        "2026-10-27",
        [
          {
            plan_item_id: "fixture-item-1",
            sets: [
              { reps: 12, load_kg: 62.5 },
              { reps: 12, load_kg: 57.5 },
              { reps: 12, load_kg: 57.5 },
            ],
          },
          incline,
        ],
      ],
    );
    const next = proposeExercise(await again.store.read(), exercise, item);
    expect(next.sets.map((s) => [s.reps, s.load_kg])).toEqual([
      [8, 65],
      [8, 60],
      [8, 60],
    ]);
  });

  it("warms up only the exercise the session is built around", async () => {
    const r = await logged(["2026-10-20", [benchAt(60, 10, 10, 10), incline]]);
    const [bench, second] = proposeActivePlan(await r.store.read())[0]
      .exercises;
    // Without roles in the plan: the first position.
    expect(bench.warmup?.length).toBeGreaterThan(0);
    expect(second.warmup).toBeUndefined();
  });
});

describe("jumps and throws", () => {
  it("keeps last time's values instead of stepping up, and has no warm-up ramp", async () => {
    const r = await logged(["2026-10-20", [benchAt(60, 12, 12, 12), incline]]);
    const data = await r.store.read();
    const item = data.planItems.find(
      (i) => i.plan_item_id === "fixture-item-1",
    )!;
    const exercise = data.exercises.find(
      (e) => e.exercise_id === item.exercise_id,
    )!;
    // The same history as strength work would go up a weight step.
    expect(proposeExercise(data, exercise, item).progression?.decision).toBe(
      "increase",
    );
    const jump = proposeExercise(
      data,
      { ...exercise, kind: "plyometric" },
      { ...item, exercise_role: "main" },
    );
    expect(jump.source).toBe("last_time");
    expect(jump.progression).toBeUndefined();
    expect(jump.warmup).toBeUndefined();
    expect(jump.sets.map((s) => [s.reps, s.load_kg])).toEqual([
      [12, 60],
      [12, 60],
      [12, 60],
    ]);
  });
});
