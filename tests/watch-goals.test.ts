/**
 * Goals on the watch: the optional `gl` of a catalog entry and the summary
 * line after a training that came closer to a goal. Synthetic data only.
 */
import { describe, expect, it } from "vitest";
import {
  exerciseGoalMarks,
  goalStepsOfWorkout,
} from "../src/analytics/goals.js";
import type {
  ArnoldDataset,
  ArnoldGoal,
} from "../src/shared/arnold-schema-v1.js";
import { demoHistoryDataset } from "../src/server/plan/demo-history.js";
import { proposeActivePlan } from "../src/server/workout/proposal.js";
import { buildSession, planMark } from "../src/server/watch/plan.js";
import { summaryFor } from "../src/server/watch/workouts.js";

const base: ArnoldDataset = {
  ...demoHistoryDataset("2026-11-09"),
  goals: [],
};
const proposal = proposeActivePlan(base)[0]!;

/** A planned exercise with a known weight, and its working sets so far. */
const planned = proposal.exercises.find(
  (e) =>
    e.conventions.load_basis !== "bodyweight_only" &&
    base.sets.some(
      (s) => s.exercise_id === e.exercise_id && s.load_kg !== null,
    ),
)!;
const id = planned.exercise_id;
const basis = planned.conventions.load_basis;
const lifts = base.sets.filter(
  (s) =>
    s.exercise_id === id &&
    s.status === "active" &&
    s.set_type !== "warmup" &&
    s.load_basis === basis &&
    s.load_kg !== null,
);
const best = Math.max(...lifts.map((s) => s.load_kg!));

const goal = (over: Partial<ArnoldGoal> = {}): ArnoldGoal => ({
  goal_id: "goal-load",
  kind: "exercise_load",
  exercise_id: id,
  load_basis: basis,
  target_value: best + 10,
  start_value: best - 10,
  status: "active",
  created_at_utc: "2026-01-01T00:00:00Z",
  updated_at_utc: "2026-01-01T00:00:00Z",
  row_revision: 1,
  ...over,
});
const withGoals = (
  goals: ArnoldGoal[],
  data: ArnoldDataset = base,
): ArnoldDataset => ({ ...data, goals });

const entry = (data: ArnoldDataset) =>
  buildSession(data, proposal.session_id, "de").cat.find((c) => c.id === id)!;

describe("goal marks", () => {
  it("marks only active exercise goals, the load goal first", () => {
    expect(exerciseGoalMarks(base).size).toBe(0);
    expect(
      exerciseGoalMarks(withGoals([goal({ status: "archived" })])).size,
    ).toBe(0);
    const marks = exerciseGoalMarks(
      withGoals([
        goal({
          goal_id: "goal-reps",
          kind: "exercise_reps",
          load_basis: null,
          target_value: 20,
          start_value: null,
        }),
        goal(),
      ]),
    );
    expect(marks.get(id)).toMatchObject({
      goal_id: "goal-load",
      current_value: best,
      progress: 0.5,
      remaining: 10,
      achieved: false,
    });
  });

  it("keeps unknown unknown", () => {
    const data = withGoals([goal({ start_value: null })], {
      ...base,
      sets: base.sets.filter((s) => s.exercise_id !== id),
    });
    expect(exerciseGoalMarks(data).get(id)).toMatchObject({
      current_value: null,
      progress: null,
      remaining: null,
    });
  });
});

describe("goal on the watch plan", () => {
  it("adds gl in grams, only for the goal's exercise", () => {
    const day = buildSession(withGoals([goal()]), proposal.session_id, "de");
    expect(day.cat.find((c) => c.id === id)!.gl).toEqual({
      u: "g",
      t: (best + 10) * 1000,
      b: best * 1000,
      p: 500,
    });
    expect(day.cat.filter((c) => c.gl)).toHaveLength(1);
    expect(entry(base).gl).toBeUndefined();
    // A new goal changes what the watch loads.
    expect(planMark(withGoals([goal()]))).not.toBe(planMark(base));
  });

  it("leaves out a weight goal counted in another load convention", () => {
    const other = basis === "per_implement" ? "total" : "per_implement";
    expect(entry(withGoals([goal({ load_basis: other })])).gl).toBeUndefined();
  });
});

describe("goal in the workout summary", () => {
  // The newest training with this exercise lifts 2.5 kg more than ever.
  const last = base.workouts
    .filter(
      (w) =>
        w.status === "completed" &&
        lifts.some((s) => s.workout_id === w.workout_id),
    )
    .sort((a, b) =>
      b.workout_date_local.localeCompare(a.workout_date_local),
    )[0]!;
  const raised: ArnoldDataset = {
    ...base,
    sets: base.sets.map((s) =>
      s.workout_id === last.workout_id &&
      s.exercise_id === id &&
      s.set_type !== "warmup"
        ? { ...s, load_kg: best + 2.5 }
        : s,
    ),
  };

  it("says how far it still is after a new best", () => {
    const data = withGoals([goal()], raised);
    expect(goalStepsOfWorkout(data, last.workout_id)).toHaveLength(1);
    const de = summaryFor(data, last.workout_id, "de").records;
    expect(de.some((l) => l.includes("noch 7,5 kg"))).toBe(true);
    const en = summaryFor(data, last.workout_id, "en").records;
    expect(en.some((l) => l.includes("7.5 kg") && l.includes("goal"))).toBe(
      true,
    );
  });

  it("names a reached goal and says nothing without a goal or a new best", () => {
    const done = withGoals([goal({ target_value: best + 2.5 })], raised);
    expect(
      summaryFor(done, last.workout_id, "de").records.join("\n"),
    ).toContain("Ziel erreicht");
    expect(
      summaryFor(raised, last.workout_id, "de").records.join("\n"),
    ).not.toContain("Ziel");
    expect(goalStepsOfWorkout(withGoals([goal()]), "unknown")).toEqual([]);
  });
});
