/**
 * The ranking of the exercises (Kevin 23.12.2026): the lists fit the catalog,
 * and a plan takes the core first, the abs with weight, and no odd exercise
 * where a standard one is there.
 */
import { describe, expect, it } from "vitest";
import {
  rankedCandidates,
  type PlannedSlot,
} from "../src/analytics/planner/candidates";
import type {
  PlannerExercise,
  PlannerProfile,
} from "../src/analytics/planner/types";
import {
  FEATURED_EXERCISES,
  STARTER_EXERCISES,
} from "../src/shared/exercise-starter-catalog";
import {
  CORE_EXERCISE_IDS,
  CORE_MOBILITY_IDS,
  ON_REQUEST_EXERCISE_IDS,
  exerciseTier,
} from "../src/shared/exercise-tiers";
import { MOBILITY_CATALOG } from "../src/shared/mobility-catalog";

const CATALOG: PlannerExercise[] = STARTER_EXERCISES.map((e) => ({
  exercise_id: e.exercise_id,
  name_de: e.name_de,
  status: "active",
  family_key: e.family_key,
  muscle_group: e.muscle_group,
  primary_muscles: [...e.primary_muscles],
  secondary_muscles: [...e.secondary_muscles],
  mechanic: e.mechanic,
  kind: e.kind,
  level: e.level,
  needs: [...e.needs],
  default_execution_mode: e.execution_mode,
}));

const profile = (patch: Record<string, unknown> = {}): PlannerProfile =>
  ({
    modules: { strength: true, running: false, mobility: false },
    primary_goal: "muscle_gain",
    secondary_goals: [],
    environment: "gym",
    equipment: [],
    protect_areas: [],
    protect_areas_temp: [],
    preferred_exercise_ids: [],
    avoided_exercise_ids: [],
    ...patch,
  }) as unknown as PlannerProfile;

const slot = (
  patterns: string[],
  role: "main" | "secondary" | "accessory",
  filter: Record<string, unknown> = {},
): PlannedSlot =>
  ({
    slot_id: "s-1",
    role,
    reps_min: 8,
    reps_max: 12,
    leg_damage_max: "high",
    runner_slot_type: null,
    filter: {
      patterns,
      core_types: null,
      delt_heads: null,
      measure: null,
      level_max: "intermediate",
      place: "gym",
      exclude_high_area: [],
      exclude_jumps_and_fast_lifts: false,
      ...filter,
    },
  }) as unknown as PlannedSlot;

const ids = (s: PlannedSlot, p: PlannerProfile) =>
  rankedCandidates(s, p, CATALOG, []).map((c) => c.exercise.exercise_id);

describe("the lists", () => {
  it("name 100 strength and 50 mobility exercises of the catalog", () => {
    const strength = new Set(STARTER_EXERCISES.map((e) => e.exercise_id));
    const mobility = new Set(MOBILITY_CATALOG.map((e) => e.id as string));
    expect(CORE_EXERCISE_IDS.size).toBe(100);
    expect(CORE_MOBILITY_IDS.size).toBe(50);
    for (const id of [...CORE_EXERCISE_IDS, ...ON_REQUEST_EXERCISE_IDS])
      expect(strength.has(id), id).toBe(true);
    for (const id of CORE_MOBILITY_IDS) expect(mobility.has(id), id).toBe(true);
    for (const id of CORE_EXERCISE_IDS)
      expect(ON_REQUEST_EXERCISE_IDS.has(id), id).toBe(false);
  });

  it("keeps two crunches in the core, and no picker exercise on request", () => {
    const crunches = STARTER_EXERCISES.filter(
      (e) => CORE_EXERCISE_IDS.has(e.exercise_id) && /crunch/i.test(e.name_de),
    ).map((e) => e.exercise_id);
    expect(crunches.sort()).toEqual(["cable-crunch", "crunch"]);
    for (const e of FEATURED_EXERCISES)
      expect(exerciseTier(e.exercise_id), e.exercise_id).not.toBe("on_request");
    expect(exerciseTier("my-own-row")).toBe("selection");
  });
});

describe("what a plan takes first", () => {
  it("gives the abs weight when muscle is the goal and there is equipment", () => {
    const loaded = [
      "cable-crunch",
      "lying-cable-knee-raise",
      "weighted-hanging-leg-raise",
    ];
    expect(
      ids(slot(["core"], "accessory"), profile())
        .slice(0, 3)
        .sort(),
    ).toEqual(loaded);
    // Also for a runner who wants muscle.
    expect(loaded).toContain(
      ids(
        slot(["core"], "accessory"),
        profile({ modules: { strength: true, running: true } }),
      )[0],
    );
  });

  it("still fills the place at home without equipment", () => {
    const home = ids(
      slot(["core"], "accessory", { place: "home" }),
      profile({ environment: "home" }),
    );
    expect(exerciseTier(home[0]!)).toBe("core");
  });

  it("never leads a runner's row with renegade rows", () => {
    const rows = ids(
      slot(["pull_horizontal"], "secondary", { level_max: "advanced" }),
      profile({ modules: { strength: true, running: true } }),
    );
    expect(exerciseTier(rows[0]!)).toBe("core");
    expect(rows.indexOf("renegade-row")).toBeGreaterThan(8);
  });

  it("presses with weight in a gym although the shoulder is spared", () => {
    const press = ids(
      slot(["push_horizontal"], "main"),
      profile({ protect_areas: ["shoulder"] }),
    );
    expect(press[0]).not.toBe("wall-push-up");
    expect(press).toContain("wall-push-up");
  });

  it("trains the calves with weight in a gym", () => {
    const first = ids(slot(["calves"], "accessory"), profile())[0]!;
    expect(
      STARTER_EXERCISES.find((e) => e.exercise_id === first)!.needs,
    ).not.toEqual([]);
  });

  it("puts a wish before every tier", () => {
    expect(
      ids(
        slot(["squat"], "main"),
        profile({ preferred_exercise_ids: ["zercher-squat"] }),
      )[0],
    ).toBe("zercher-squat");
  });
});
