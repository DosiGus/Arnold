/** What the model finds, and that the card always gets the whole lists. */
import { describe, expect, it } from "vitest";
import { findExercises } from "../src/shared/exercise-search";
import {
  cardOutput,
  splitCardLists,
} from "../src/shared/model-output-contract";
import { catalogChanges } from "../src/server/account/catalog";
import type { ArnoldExercise } from "../src/shared/arnold-schema-v1";

const catalog = catalogChanges([], "2026-12-22T00:00:00.000Z").map(
  (c) => c.after as unknown as ArnoldExercise,
);

describe("findExercises", () => {
  it("finds by German name, without accents and case", () => {
    const hits = findExercises(catalog, { query: "BANKDRUCKEN" });
    expect(hits.match).toBe("all_words");
    expect(hits.exercises[0]!.name_de).toMatch(/bankdrücken/i);
  });

  it("filters by muscle and equipment and reports hits beyond the limit", () => {
    const hits = findExercises(catalog, { muscle: "chest", limit: 3 });
    expect(hits.exercises).toHaveLength(3);
    expect(hits.total).toBeGreaterThan(3);
    for (const e of hits.exercises)
      expect(e.primary_muscles).toContain("chest");
  });

  it("invents nothing and never offers a removed exercise", () => {
    expect(findExercises(catalog, { query: "xyzqqq" })).toEqual({
      match: "none",
      total: 0,
      exercises: [],
    });
    const gone = catalog.map((e) => ({ ...e, status: "archived" }) as never);
    expect(findExercises(gone, { query: "bank" }).total).toBe(0);
  });
});

describe("splitCardLists", () => {
  const exercises = Array.from({ length: 60 }, (_, i) => ({
    exercise_id: `ex-${i}`,
    name_de: `Übung ${i}`,
    logged_sets: i === 5 ? 3 : 0,
  }));

  it("keeps named and trained exercises for the model, everything for the card", () => {
    const value = { exercises, plan_items: [{ exercise_id: "ex-9" }] };
    const { visible, card } = splitCardLists("get_next_workout", value);
    expect(visible.exercises.map((e) => e.exercise_id)).toEqual([
      "ex-5",
      "ex-9",
    ]);
    expect(cardOutput(visible, { card })).toEqual(value);
  });

  it("leaves the planner's template to the card and does not list its candidates", () => {
    const value = {
      exercises,
      plans: [
        { plan_version_id: "p", week_scaffold: { candidates: ["ex-7"] } },
      ],
    };
    const { visible, card } = splitCardLists("get_next_workout", value);
    expect(visible.plans).toEqual([{ plan_version_id: "p" }]);
    expect(visible.exercises.map((e) => e.exercise_id)).toEqual(["ex-5"]);
    expect(cardOutput(visible, { card })).toEqual(value);
  });

  it("touches no other tool and no short list", () => {
    const value = { exercises };
    expect(splitCardLists("get_training_plan", value).card).toBeUndefined();
    const short = { exercises: exercises.slice(0, 10) };
    expect(splitCardLists("get_next_workout", short).visible).toBe(short);
  });
});
