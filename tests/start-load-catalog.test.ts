/**
 * Start weights across the whole catalog: every exercise with external load
 * gets a plausible start weight, with and without a named weight; exercises
 * without load get none; the 22 exercises that had an estimate before keep
 * exactly the weights they had (snapshot in fixtures/start-load-legacy.json,
 * taken before the table grew). Synthetic profiles only.
 */
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import {
  canEstimateStartLoad,
  estimateStartLoad,
  startLoadFloor,
  type KnownLoads,
  type StartLoadInput,
} from "../src/analytics/start-load";
import {
  BASE,
  CORE,
  DERIVED,
  EQUIPMENT,
  TABLE,
} from "../src/analytics/start-load-table";
import { STARTER_EXERCISES } from "../src/shared/exercise-starter-catalog";

const EXTERNAL = new Set(["total", "per_implement", "machine_display"]);
const loaded = STARTER_EXERCISES.filter((e) => EXTERNAL.has(e.load_basis));
const unloaded = STARTER_EXERCISES.filter((e) => !EXTERNAL.has(e.load_basis));

const beginner = { experience: "beginner" } as const;
const known: KnownLoads = {
  "bench-press": { kg: 100, reps: 5 },
  squat: { kg: 140, reps: 5 },
  "lat-pulldown": { kg: 80, reps: 10 },
};
const advanced = {
  sex: "male",
  body_weight_kg: 85,
  age_years: 32,
  experience: "advanced",
  known,
} as const;
const at = (id: string, profile: Partial<StartLoadInput>, reps = 10) =>
  estimateStartLoad({ exercise_id: id, reps, ...profile });

/** The anchor each group's isolation work must stay well below. */
const GROUP_TOP = {
  push: "bench-press",
  pull: "lat-pulldown",
  legs: "leg-press",
} as const;

describe("start weights for the whole catalog", () => {
  it("covers exactly the catalog exercises with external load", () => {
    const ids = new Set(STARTER_EXERCISES.map((e) => e.exercise_id));
    for (const id of Object.keys(TABLE)) expect(ids, id).toContain(id);
    expect(Object.keys(TABLE).sort()).toEqual(
      loaded.map((e) => e.exercise_id).sort(),
    );
    // One home per exercise.
    for (const id of Object.keys(DERIVED)) {
      expect(BASE, id).not.toHaveProperty(id);
      expect(CORE, id).not.toHaveProperty(id);
    }
  });

  it("uses equipment that fits the catalog's load basis", () => {
    for (const exercise of loaded) {
      const { equipment } = TABLE[exercise.exercise_id];
      if (exercise.load_basis === "per_implement")
        expect(["dumbbell", "kettlebell"], exercise.exercise_id).toContain(
          equipment,
        );
      if (exercise.load_basis === "machine_display")
        expect(
          ["machine", "cable", "cableLight", "plates"],
          exercise.exercise_id,
        ).toContain(equipment);
    }
  });

  it.each(loaded.map((e) => [e.exercise_id, e] as const))(
    "%s: a plausible start weight with and without a named weight",
    (id, exercise) => {
      const row = TABLE[id];
      const { step, min } = EQUIPMENT[row.equipment];
      const perHand = exercise.load_basis === "per_implement";
      // Without any answers the table may give less than the equipment's
      // lightest; then there is no weight, and the floor is named.
      if (at(id, beginner) === null)
        expect(
          startLoadFloor({ exercise_id: id, reps: 10, ...beginner }),
          id,
        ).toBe(min);
      // A light landmine exercise stays below the bar even for the strong one.
      const light = id === "landmine-rotation";
      for (const kg of [
        at(id, beginner) ?? min,
        at(id, advanced) ?? (light ? min : null),
      ]) {
        expect(kg, id).not.toBeNull();
        expect(kg!, id).toBeGreaterThan(0);
        expect(kg!, id).toBeGreaterThanOrEqual(min);
        expect(Math.round((kg! / step) * 1000) % 1000, id).toBe(0);
      }
      const novice = at(id, beginner) ?? 0;
      const strong = at(id, advanced) ?? 0;
      // A beginner with no answers starts light, a strong lifter heavier.
      expect(novice, id).toBeLessThanOrEqual(perHand ? 16 : 70);
      expect(strong, id).toBeLessThanOrEqual(perHand ? 40 : 200);
      expect(strong, id).toBeGreaterThanOrEqual(novice);

      // Isolation stays well below the group's big lift, in comparable kg.
      if (exercise.mechanic === "isolation" && row.group !== "core") {
        const top = GROUP_TOP[row.group];
        const asTotal = (kg: number) =>
          perHand ? kg * exercise.implement_count : kg;
        for (const profile of [beginner, advanced])
          expect(asTotal(at(id, profile) ?? 0), id).toBeLessThan(
            at(top, profile)! * 0.8,
          );
      }
    },
  );

  it("keeps small muscles small and the leg press above the squat", () => {
    expect(at("lateral-raise", beginner)).toBeLessThanOrEqual(4);
    expect(
      at("lateral-raise", { ...beginner, sex: "female", body_weight_kg: 60 }),
    ).toBeLessThanOrEqual(2);
    for (const id of ["cable-lateral-raise", "cable-external-rotation"])
      expect(at(id, beginner), id).toBeLessThanOrEqual(5);
    for (const profile of [beginner, advanced])
      expect(at("leg-press", profile)!).toBeGreaterThan(at("squat", profile)!);
    // A named squat reaches the new leg exercises, a named bench press the
    // new chest and triceps exercises.
    for (const id of ["front-squat", "hack-squat", "dumbbell-lunge"])
      expect(at(id, { ...advanced, known: {} }), id).not.toBe(at(id, advanced));
    for (const id of ["incline-bench-press", "skull-crusher", "pec-deck"])
      expect(at(id, { ...advanced, known: {} }), id).not.toBe(at(id, advanced));
  });

  it("has nothing for exercises without external load", () => {
    expect(unloaded.length).toBeGreaterThan(0);
    for (const exercise of unloaded) {
      expect(canEstimateStartLoad(exercise.exercise_id)).toBe(false);
      expect(at(exercise.exercise_id, advanced)).toBeNull();
      expect(at(exercise.exercise_id, beginner)).toBeNull();
    }
    expect(at("weighted-pull-up", advanced)).toBeNull();
    expect(at("my-own-exercise", advanced)).toBeNull();
    expect(at("constructor", advanced)).toBeNull();
  });
});

describe("the 22 exercises estimated before", () => {
  const legacy = JSON.parse(
    readFileSync(
      new URL("./fixtures/start-load-legacy.json", import.meta.url),
      "utf8",
    ),
  ) as Record<string, number | null>;
  const profiles: Record<string, Partial<StartLoadInput>> = {
    "man-80-intermediate": {
      sex: "male",
      body_weight_kg: 80,
      age_years: 30,
      experience: "intermediate",
    },
    "woman-60-beginner": {
      sex: "female",
      body_weight_kg: 60,
      age_years: 25,
      experience: "beginner",
    },
    "diverse-unknown": { sex: "diverse", experience: "advanced" },
    "man-95-advanced-62": {
      sex: "male",
      body_weight_kg: 95,
      age_years: 62,
      experience: "advanced",
    },
    nothing: {},
  };
  const knowns: Record<string, KnownLoads | undefined> = {
    none: undefined,
    named: known,
    legacy: {
      "dumbbell-bench-press": 30,
      "goblet-squat": 24,
      "one-arm-row": 32,
    },
  };

  it("keeps every weight exactly as before", () => {
    const keys = Object.keys(legacy);
    expect(new Set(keys.map((k) => k.split("|")[0]))).toEqual(
      new Set(Object.keys(BASE)),
    );
    for (const key of keys) {
      const [id, profile, named, reps, level] = key.split("|");
      const got = estimateStartLoad({
        exercise_id: id,
        reps: Number(reps),
        ...profiles[profile],
        known: knowns[named],
        level: level as StartLoadInput["level"],
      });
      // The one change since: a weight that was only lifted up to the
      // equipment's lightest is no weight any more (stress test 6).
      if (got === null)
        expect(legacy[key], key).toBe(EQUIPMENT[TABLE[id!]!.equipment].min);
      else expect(got, key).toBe(legacy[key]);
    }
  });
});
