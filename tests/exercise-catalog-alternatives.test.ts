/**
 * What an exercise can be swapped for: one ranking for the plan card and the
 * watch. Whole catalog, own exercises, and plans without a scaffold.
 */
import { describe, expect, it } from "vitest";
import {
  alternativesFor,
  type AlternativesInput,
} from "../src/analytics/planner/alternatives.js";
import { equipmentOk } from "../src/analytics/planner/candidates.js";
import { traitsOf } from "../src/analytics/planner/exercise-traits.js";
import type {
  PlannerExercise,
  PlannerProfile,
} from "../src/analytics/planner/types.js";
import { catalogRow } from "../src/server/account/catalog.js";
import { catalogForPlanner } from "../src/server/plan/planner-profile.js";
import type { ArnoldExercise } from "../src/shared/arnold-schema-v1.js";
import {
  CATALOG_4_NEW_IDS,
  FEATURED_EXERCISES,
  STARTER_EXERCISES,
} from "../src/shared/exercise-starter-catalog.js";
import { exerciseTier } from "../src/shared/exercise-tiers.js";

const rows = STARTER_EXERCISES.map((e) =>
  catalogRow(e, "2026-01-01T00:00:00Z"),
);
const catalog = catalogForPlanner({ exercises: rows });
const byId = new Map(catalog.map((e) => [e.exercise_id, e]));
const profile = (over: Partial<PlannerProfile> = {}) =>
  ({
    environment: "gym",
    equipment: [],
    protect_areas: [],
    protect_areas_temp: [],
    avoided_exercise_ids: [],
    preferred_exercise_ids: [],
    strength_level: "intermediate",
    primary_goal: "muscle_gain",
    secondary_goals: [],
    modules: { running: false },
    ...over,
  }) as unknown as PlannerProfile;
const gym = profile();
const home = profile({ environment: "home", equipment: ["dumbbells"] });
const ids = (exerciseId: string, over: Partial<AlternativesInput> = {}) =>
  alternativesFor({ catalog, exerciseId, ...over }).map((e) => e.exercise_id);
const first3 = (id: string, p: PlannerProfile) =>
  ids(id, { profile: p }).slice(0, 3);

const own = (over: Partial<ArnoldExercise>): PlannerExercise[] =>
  catalogForPlanner({
    exercises: [
      ...rows,
      {
        ...rows[0]!,
        exercise_id: "own-1",
        name_de: "Eigene",
        name_en: null,
        family_key: "press",
        variant_key: "own",
        equipment: "Kurzhanteln",
        primary_muscle: "Brust",
        kind: undefined,
        mechanic: undefined,
        level: undefined,
        primary_muscles: undefined,
        secondary_muscles: undefined,
        ...over,
      },
    ],
  });

describe("what a coach would offer", () => {
  it.each([
    ["bench-press", "dumbbell-bench-press"],
    ["overhead-press", "dumbbell-shoulder-press"],
    ["lat-pulldown", "close-grip-lat-pulldown"],
    ["pull-up", "lat-pulldown"],
    ["leg-press", "hack-squat"],
    ["romanian-deadlift", "dumbbell-romanian-deadlift"],
    ["leg-curl", "seated-leg-curl"],
    ["lateral-raise", "cable-lateral-raise"],
    ["face-pull", "cable-rear-delt-fly"],
    ["adductor-machine", "cable-hip-adduction"],
  ])("gym: %s → among the first three %s", (id, expected) => {
    expect(first3(id, gym)).toContain(expected);
  });

  it.each([
    ["bench-press", "dumbbell-floor-press"],
    ["leg-press", "goblet-squat"],
    ["lat-pulldown", "one-arm-row"],
    ["leg-curl", "slider-leg-curl"],
    ["dumbbell-curl", "hammer-curl"],
  ])("home with dumbbells: %s → among the first three %s", (id, expected) => {
    expect(first3(id, home)).toContain(expected);
  });

  it("never the nonsense of the two old lists", () => {
    // The watch had an archer push-up for the leg press and a calf raise for
    // the lateral raise (same `press` and `raise` family).
    expect(ids("leg-press")).not.toContain("archer-push-up");
    expect(ids("lateral-raise")).not.toContain("eccentric-calf-raise");
    expect(ids("leg-curl")).not.toContain("bayesian-curl");
    expect(ids("triceps-pushdown")).not.toContain("leg-extension");
  });

  it("keeps the bent knee for the soleus", () => {
    expect(ids("seated-calf-raise")[0]).toBe("seated-dumbbell-calf-raise");
    expect(ids("seated-calf-raise")).toContain("bent-knee-calf-raise");
  });
});

describe("rules for every exercise of the catalog", () => {
  const UPPER = new Set(["chest", "back", "shoulders", "arms"]);
  const pushes = ["push_horizontal", "push_vertical"];
  const pulls = ["pull_horizontal", "pull_vertical"];
  // A carry is trunk work on the move.
  const trunk = (t: { pattern: string }) =>
    t.pattern === "core" || t.pattern === "carry";

  it("never the opposite, another region, or a jump for no jump", () => {
    for (const source of catalog) {
      const s = traitsOf(source);
      const found = alternativesFor({
        catalog,
        exerciseId: source.exercise_id,
      });
      expect(found.length, source.exercise_id).toBeLessThanOrEqual(6);
      expect(found).not.toContain(source);
      for (const other of found) {
        const o = traitsOf(other);
        const pair = `${source.exercise_id} → ${other.exercise_id}`;
        if (pushes.includes(s.pattern))
          expect(pulls, pair).not.toContain(o.pattern);
        if (pulls.includes(s.pattern))
          expect(pushes, pair).not.toContain(o.pattern);
        // The lower back is hinge and trunk: superman hold for back extension.
        if (!source.primary_muscles.includes("lower_back"))
          expect(trunk(s), pair).toBe(trunk(o));
        expect(s.pattern === "plyo", pair).toBe(o.pattern === "plyo");
        // The deadlift is filed under back and is a leg exercise all the same.
        if (
          UPPER.has(source.muscle_group) &&
          source.kind === "strength" &&
          s.pattern !== "hinge"
        )
          expect(other.muscle_group, pair).not.toBe("legs");
        if (
          source.muscle_group === "legs" &&
          source.kind !== "power" &&
          s.pattern !== "hinge"
        )
          expect(UPPER.has(other.muscle_group), pair).toBe(false);
      }
    }
  });

  it("only what the equipment allows", () => {
    for (const source of catalog)
      for (const other of alternativesFor({
        catalog,
        exerciseId: source.exercise_id,
        profile: home,
      }))
        expect(
          equipmentOk(other, null, home),
          `${source.exercise_id} → ${other.exercise_id}`,
        ).toBe(true);
  });

  it("nothing that loads a spared area highly, nothing avoided", () => {
    const spared = profile({
      protect_areas: ["knee"],
      avoided_exercise_ids: ["hip-thrust"],
    } as Partial<PlannerProfile>);
    for (const source of catalog)
      for (const other of alternativesFor({
        catalog,
        exerciseId: source.exercise_id,
        profile: spared,
      })) {
        expect(traitsOf(other).area_load.knee?.level).not.toBe("high");
        expect(other.exercise_id).not.toBe("hip-thrust");
      }
  });

  it("always has something for a featured exercise in the gym", () => {
    for (const e of FEATURED_EXERCISES)
      expect(
        ids(e.exercise_id, { profile: gym }).length,
        e.exercise_id,
      ).toBeGreaterThan(0);
  });

  it("only the same measure where the place needs it", () => {
    for (const source of catalog)
      for (const other of alternativesFor({
        catalog,
        exerciseId: source.exercise_id,
        sameMeasure: true,
      }))
        expect(traitsOf(other).measure).toBe(traitsOf(source).measure);
  });

  it("offers what came later, but on request only where little else fits", () => {
    // Changed on purpose: exercises added after catalog 3 were never offered
    // for an older one. Now what is close counts, not when it was added.
    const offered = STARTER_EXERCISES.slice(0, 182).flatMap((e) =>
      ids(e.exercise_id, { profile: gym }),
    );
    expect(offered.some((id) => CATALOG_4_NEW_IDS.has(id))).toBe(true);
    for (const id of ["bench-press", "squat", "dumbbell-curl", "leg-curl"])
      for (const other of ids(id, { profile: gym }))
        expect(exerciseTier(other), `${id} → ${other}`).not.toBe("on_request");
  });
});

describe("the list itself", () => {
  it("is the same every time, and the watch's three are its start", () => {
    const six = ids("bench-press", { profile: gym });
    expect(ids("bench-press", { profile: gym })).toEqual(six);
    expect(
      alternativesFor(
        { catalog, exerciseId: "bench-press", profile: gym },
        3,
      ).map((e) => e.exercise_id),
    ).toEqual(six.slice(0, 3));
  });

  it("leaves out what is excluded and moves up the next one", () => {
    const first = ids("bench-press");
    const next = ids("bench-press", { exclude: new Set(first) });
    expect(next.length).toBeGreaterThan(0);
    for (const id of next) expect(first).not.toContain(id);
  });

  it("has nothing for an unknown id", () => {
    expect(ids("custom-landmine-press")).toEqual([]);
  });
});

describe("a plan without a scaffold", () => {
  const LOADED = ["barbell", "dumbbells", "kettlebell", "cable", "machine"];
  const swaps = (plan: string[], id: string) =>
    ids(id, { planIds: new Set(plan), exclude: new Set(plan) });
  const BARBELL = [
    "squat",
    "bench-press",
    "barbell-row",
    "overhead-press",
    "deadlift",
  ];
  const DUMBBELL = [
    "goblet-squat",
    "dumbbell-bench-press",
    "one-arm-row",
    "dumbbell-shoulder-press",
    "dumbbell-romanian-deadlift",
  ];
  const MIXED = ["squat", "bench-press", "dumbbell-row", "push-up"];

  it.each([
    ["barbell", BARBELL],
    ["dumbbells", DUMBBELL],
    ["mixed", MIXED.slice(0, 3)],
  ])("a weight for a weight: %s", (_name, plan) => {
    for (const id of plan)
      for (const other of swaps([...plan], id).slice(0, 3))
        expect(
          byId.get(other)!.needs.some((n) => LOADED.includes(n)) &&
            other !== "inverted-row",
          `${id} → ${other}`,
        ).toBe(true);
    for (const id of plan.filter((e) => e.includes("bench")))
      expect(swaps([...plan], id).join()).not.toContain("push-up");
  });

  it("starts with the equipment the plan uses", () => {
    expect(swaps(BARBELL, "bench-press").slice(0, 2)).toEqual([
      "incline-bench-press",
      "close-grip-bench-press",
    ]);
    expect(swaps(BARBELL, "squat")[0]).toBe("front-squat");
    expect(swaps(DUMBBELL, "dumbbell-bench-press").slice(0, 2)).toEqual([
      "incline-dumbbell-press",
      "dumbbell-floor-press",
    ]);
  });
});

describe("own exercises", () => {
  it("get suggestions from their muscles and movement", () => {
    const found = alternativesFor({
      catalog: own({
        primary_muscles: ["chest"],
        kind: "strength",
        mechanic: "compound",
      }),
      exerciseId: "own-1",
      profile: gym,
    });
    expect(found.length).toBeGreaterThanOrEqual(3);
    for (const e of found) expect(e.primary_muscles).toContain("chest");
  });

  it("are offered where they fit, after the catalog's", () => {
    const list = (id: string, limit?: number) =>
      alternativesFor(
        {
          catalog: own({
            primary_muscles: ["chest"],
            kind: "strength",
            mechanic: "compound",
          }),
          exerciseId: id,
          profile: gym,
        },
        limit,
      ).map((e) => e.exercise_id);
    expect(list("bench-press").at(-1)).toBe("own-1");
    expect(list("bench-press", 3)).not.toContain("own-1");
    expect(list("squat")).not.toContain("own-1");
    expect(list("barbell-row")).not.toContain("own-1");
  });

  it("still get something without any muscle, and are never offered then", () => {
    const list = own({});
    expect(
      alternativesFor({ catalog: list, exerciseId: "own-1" }).length,
    ).toBeGreaterThan(0);
    for (const source of catalog)
      expect(
        alternativesFor({
          catalog: list,
          exerciseId: source.exercise_id,
          profile: gym,
        }).map((e) => e.exercise_id),
      ).not.toContain("own-1");
  });
});

it("is quick enough for every position of a watch directory", () => {
  const start = performance.now();
  for (let i = 0; i < 40; i++)
    alternativesFor({
      catalog,
      exerciseId: catalog[i]!.exercise_id,
      profile: gym,
    });
  // About 1 ms each when written; the limit only catches a new order of cost.
  expect(performance.now() - start).toBeLessThan(1_000);
  expect(byId.size).toBe(STARTER_EXERCISES.length);
});
