/** Catalog alternatives: the right exercises, filtered by what is possible. */
import { describe, expect, it } from "vitest";
import { similarExercises } from "../src/shared/exercise-alternatives";
import {
  CATALOG_4_NEW_IDS,
  EXERCISE_LEVELS,
  FEATURED_EXERCISES,
  STARTER_EXERCISES,
  starterExercise,
} from "../src/shared/exercise-starter-catalog";

const ids = (...args: Parameters<typeof similarExercises>) =>
  similarExercises(...args).map((e) => e.exercise_id);

describe("similar exercises", () => {
  it("offers dumbbell press and chest press for the bench press", () => {
    expect(ids("bench-press")).toEqual(
      expect.arrayContaining(["dumbbell-bench-press", "chest-press-machine"]),
    );
    expect(similarExercises("bench-press")).toContainEqual({
      exercise_id: "dumbbell-bench-press",
      name_de: "Bankdrücken mit Kurzhanteln",
      equipment_label: "Kurzhantel",
    });
  });

  it("offers the lat pulldown first for pull-ups", () => {
    expect(ids("pull-up")[0]).toBe("lat-pulldown");
  });

  it("offers the other rear shoulder exercises first for the face pull", () => {
    expect(ids("face-pull").slice(0, 4).sort()).toEqual([
      "band-pull-apart",
      "cable-rear-delt-fly",
      "rear-delt-raise",
      "reverse-fly-machine",
    ]);
  });

  it("always has something for a featured exercise", () => {
    for (const e of FEATURED_EXERCISES)
      expect(ids(e.exercise_id).length, e.exercise_id).toBeGreaterThan(0);
  });

  it("keeps its rules for every exercise of the catalog", () => {
    for (const source of STARTER_EXERCISES) {
      const found = ids(source.exercise_id);
      expect(found.length, source.exercise_id).toBeLessThanOrEqual(6);
      expect(found, source.exercise_id).not.toContain(source.exercise_id);
      expect(ids(source.exercise_id)).toEqual(found);
      for (const id of found) {
        const other = starterExercise(id)!;
        expect(
          other.primary_muscles.some((m) => source.primary_muscles.includes(m)),
          `${source.exercise_id} → ${id}`,
        ).toBe(true);
        expect(
          EXERCISE_LEVELS.indexOf(other.level),
          `${source.exercise_id} → ${id}`,
        ).toBeLessThanOrEqual(EXERCISE_LEVELS.indexOf(source.level) + 1);
      }
    }
  });

  it("offers only what the available equipment allows", () => {
    const bodyweight = ids("bench-press", { available: [] });
    expect(bodyweight).toContain("push-up");
    for (const id of bodyweight) expect(starterExercise(id)!.needs).toEqual([]);
    for (const id of ids("bench-press", { available: ["dumbbells"] }))
      expect(
        starterExercise(id)!.needs.every((need) => need === "dumbbells"),
        id,
      ).toBe(true);
  });

  it("leaves out what is excluded and moves up the next one", () => {
    const first = ids("bench-press");
    const next = ids("bench-press", { exclude: first });
    expect(next.length).toBeGreaterThan(0);
    for (const id of next) expect(first).not.toContain(id);
  });

  it("has nothing for an unknown id", () => {
    expect(similarExercises("custom-landmine-press")).toEqual([]);
  });
});

describe("catalog 4 as a swap", () => {
  it("is not offered for an old exercise, but for a new one", () => {
    for (const source of STARTER_EXERCISES.slice(0, 182))
      for (const found of similarExercises(source.exercise_id))
        expect(
          CATALOG_4_NEW_IDS.has(found.exercise_id),
          source.exercise_id,
        ).toBe(false);
    expect(
      similarExercises("band-face-pull").map((a) => a.exercise_id),
    ).not.toHaveLength(0);
  });
});
