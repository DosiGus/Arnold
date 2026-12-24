/**
 * What is too hard to be chosen (24.12.2026): beginners who are new or 65 and
 * older start bodyweight work on an easy step, nobody gets a harder step of
 * what they avoid, and no movement of the week is lost by it. All people are
 * invented.
 */
import { describe, expect, test } from "vitest";
import { alternativesFor } from "../src/analytics/planner/alternatives";
import { candidatesFor } from "../src/analytics/planner/candidates";
import {
  harderThanAvoided,
  LADDERS,
  ladderStep,
} from "../src/analytics/planner/ladder";
import { planLimitsOf } from "../src/analytics/planner/plan-limits";
import { traitsOf } from "../src/analytics/planner/exercise-traits";
import type { PlannerProfile } from "../src/analytics/planner/types";
import { starterExercise } from "../src/shared/exercise-starter-catalog";
import { CATALOG, p0, plan } from "./analytics-week-planner-fixtures";

const NEW: Partial<PlannerProfile> = {
  strength_level: "beginner",
  strength_last_training: "gt12m",
};
const TRAINING: Partial<PlannerProfile> = {
  strength_level: "beginner",
  strength_last_training: "current",
};
const TOO_HARD_FOR_NEW = [
  "push-up",
  "decline-push-up",
  "close-grip-push-up",
  "pike-push-up",
  "negative-pull-up",
  "pull-up",
  "chin-up",
  "negative-dip",
  "dips",
  "elevated-single-leg-bridge",
  "bodyweight-single-leg-deadlift",
  "dumbbell-single-leg-deadlift",
];
const PLACES: Partial<PlannerProfile>[] = [
  { environment: "home", equipment: [] },
  { environment: "home", equipment: ["dumbbells"] },
  { environment: "home", equipment: ["pull_up_bar"] },
  { environment: "home", equipment: ["pull_up_bar", "resistance_bands"] },
  { environment: "home", equipment: ["dumbbells", "bench", "pull_up_bar"] },
  { environment: "outdoor", equipment: [] },
  { environment: "gym", equipment: [] },
];
const byId = new Map(CATALOG.map((e) => [e.exercise_id, e]));

/** The week's exercises: the first candidate of every place with sets. */
function weekOf(over: Partial<PlannerProfile>) {
  const p = p0({ days_per_week: 3, ...over });
  const t = plan(p);
  expect(t.status).toBe("ok");
  const slots = t.sessions.flatMap((s) =>
    s.slots.filter((x) => x.sets_target > 0),
  );
  const offered = slots.map((s) =>
    candidatesFor(s, p, CATALOG, []).map((c) => c.exercise_id),
  );
  return { t, p, offered, ids: offered.map((c) => c[0]!) };
}
const patternsOf = (ids: string[]) =>
  new Set(ids.map((id) => traitsOf(byId.get(id)!).pattern));
const SEEDS = ["a", "b", "c", "d", "e"];

describe("a beginner's bodyweight exercises", () => {
  test("the catalog calls the hard ones hard", () => {
    for (const id of [
      "decline-push-up",
      "pike-push-up",
      "negative-pull-up",
      "negative-dip",
      "dips",
    ])
      expect(starterExercise(id)!.level, id).toBe("intermediate");
  });

  test("new to it, or 65 and older: only easy steps, and no movement is lost", () => {
    for (const person of [
      { ...NEW, age_years: 30 },
      { ...NEW, strength_last_training: null, age_years: null },
      { ...NEW, age_years: 68, protect_areas: ["knee", "shoulder"] as const },
      { ...TRAINING, age_years: 65 },
    ])
      for (const place of PLACES)
        for (const variation_seed of SEEDS) {
          const { ids, offered } = weekOf({
            ...person,
            ...place,
            protect_areas: [
              ...((person as PlannerProfile).protect_areas ?? []),
            ],
            variation_seed,
          });
          for (const list of offered)
            for (const id of list) expect(TOO_HARD_FOR_NEW).not.toContain(id);
          const has = patternsOf(ids);
          expect(has.has("push_horizontal")).toBe(true);
          expect(has.has("hinge") || has.has("hip_extension")).toBe(true);
          if (place.environment !== "home" || place.equipment!.length > 0)
            expect(has.has("pull_horizontal") || has.has("pull_vertical")).toBe(
              true,
            );
        }
  });

  test("the wall comes first only for older users", () => {
    const leads = (age_years: number) =>
      SEEDS.flatMap(
        (variation_seed) =>
          weekOf({ ...NEW, ...PLACES[0], age_years, variation_seed }).offered,
      )
        .filter((list) => list.includes("wall-push-up"))
        .map((list) => list[0]);
    expect(leads(30)).not.toContain("wall-push-up");
    expect(leads(70)).toContain("wall-push-up");
  });

  test("squats on two legs lead, a pulldown leads before a pull-up with help", () => {
    const { ids } = weekOf({ ...NEW, ...PLACES[3] });
    expect(ids).toContain("bodyweight-squat");
    expect(ids).toContain("band-lat-pulldown");
    expect(ids).not.toContain("band-assisted-pull-up");
  });

  test("a wish stays, and who trains already may get push-ups", () => {
    expect(
      weekOf({ ...NEW, ...PLACES[0], preferred_exercise_ids: ["push-up"] }).ids,
    ).toContain("push-up");
    const training = SEEDS.flatMap((variation_seed) =>
      weekOf({
        ...TRAINING,
        ...PLACES[0],
        age_years: 30,
        variation_seed,
      }).offered.flat(),
    );
    expect(training).toContain("push-up");
    expect(training).not.toContain("pike-push-up");
  });

  test("known pull-ups stay possible", () => {
    const known = weekOf({ ...TRAINING, ...PLACES[4], pull_ups_known: true });
    expect(known.offered.flat()).toContain("pull-up");
  });

  test("experienced users keep the hard ones", () => {
    const all = SEEDS.flatMap((variation_seed) =>
      weekOf({
        strength_level: "advanced",
        ...PLACES[2],
        age_years: 68,
        variation_seed,
      }).offered.flat(),
    );
    for (const id of ["pike-push-up", "decline-push-up", "pull-up"])
      expect(all).toContain(id);
  });

  test("a bar at home: the card says why nothing pulls from above", () => {
    const { t, p } = weekOf({ ...NEW, ...PLACES[2] });
    const lines = planLimitsOf(
      t,
      p,
      {
        runs: 0,
        run_weekdays: new Set(),
        strength_sessions: 3,
        patterns: new Set(["push_horizontal", "pull_horizontal", "squat"]),
        exercise_ids: new Set(),
      },
      () => null,
    );
    expect(lines.filter((l) => l.includes("Ziehen von oben"))).toEqual([
      expect.stringContaining("Klimmzüge sind für den Anfang"),
    ]);
  });
});

describe("an avoided exercise", () => {
  test("rules out the harder steps of the same movement, not the easier ones", () => {
    const harder = harderThanAvoided(["push-up"], "advanced");
    for (const id of ["decline-push-up", "archer-push-up", "deficit-push-up"])
      expect(harder.has(id), id).toBe(true);
    for (const id of ["wall-push-up", "knee-push-up", "bench-press"])
      expect(harder.has(id), id).toBe(false);
    // An easy form disliked says nothing about the push-up.
    expect(harderThanAvoided(["wall-push-up"], "beginner").size).toBe(0);
    // Another movement on the same ladder, and a weight set as light as wanted.
    expect(
      harderThanAvoided(["glute-bridge"], "beginner").has(
        "bodyweight-single-leg-deadlift",
      ),
    ).toBe(false);
    expect(
      harderThanAvoided(["calf-raise"], "beginner").has(
        "standing-calf-raise-machine",
      ),
    ).toBe(false);
  });

  const ENTRY: [string, string][] = [
    ["glute-bridge", "single-leg-glute-bridge"],
    ["calf-raise", "single-leg-calf-raise"],
    ["bodyweight-squat", "split-squat"],
    ["plank", "hollow-hold"],
    ["negative-pull-up", "weighted-pull-up"],
  ];
  test("below the user's stage only the exercise itself goes", () => {
    for (const [avoided, harder] of ENTRY) {
      expect(harderThanAvoided([avoided], "advanced").size, avoided).toBe(0);
      for (const level of ["beginner", null] as const)
        expect(harderThanAvoided([avoided], level).has(harder), avoided).toBe(
          true,
        );
    }
    // At the user's own stage the harder steps still go.
    expect(harderThanAvoided(["pull-up"], "advanced")).toContain(
      "weighted-pull-up",
    );
    expect(harderThanAvoided(["pike-push-up"], "advanced")).toContain(
      "handstand-push-up",
    );
  });

  test("plan and swap list keep the harder steps for the experienced only", () => {
    const avoided_exercise_ids = ENTRY.map(([id]) => id);
    const at = (level: Partial<PlannerProfile>) => {
      const { p, offered } = weekOf({
        ...level,
        ...PLACES[2],
        avoided_exercise_ids,
      });
      const swaps = alternativesFor({
        catalog: CATALOG,
        exerciseId: "bent-knee-calf-raise",
        profile: p,
      }).map((e) => e.exercise_id);
      return { offered: offered.flat(), swaps };
    };
    const experienced = at({ strength_level: "advanced" });
    expect(experienced.offered).toContain("weighted-pull-up");
    expect(experienced.offered).toContain("split-squat");
    expect(experienced.swaps).toContain("single-leg-calf-raise");
    const beginner = at(TRAINING);
    expect(beginner.offered).not.toContain("split-squat");
    expect(beginner.swaps).not.toContain("single-leg-calf-raise");
    for (const id of avoided_exercise_ids)
      expect([...experienced.offered, ...experienced.swaps]).not.toContain(id);
  });

  test("no plan and no swap takes a harder step instead", () => {
    const harder = harderThanAvoided(["push-up"], "advanced");
    for (const level of [NEW, TRAINING, { strength_level: "advanced" }])
      for (const place of PLACES)
        for (const variation_seed of SEEDS) {
          const { offered, p, ids } = weekOf({
            ...(level as Partial<PlannerProfile>),
            ...place,
            avoided_exercise_ids: ["push-up"],
            variation_seed,
          });
          expect(offered.flat().filter((id) => harder.has(id))).toEqual([]);
          expect(patternsOf(ids).has("push_horizontal")).toBe(true);
          expect(
            alternativesFor({
              catalog: CATALOG,
              exerciseId: "knee-push-up",
              profile: p,
            }).filter((e) => harder.has(e.exercise_id)),
          ).toEqual([]);
        }
  });
});

describe("moving on from the easy start", () => {
  const p = p0({ ...NEW, ...PLACES[0] });
  const swaps = (exerciseId: string) =>
    alternativesFor({ catalog: CATALOG, exerciseId, profile: p }).map(
      (e) => e.exercise_id,
    );

  test("the swap list stays easy until the user is past it", () => {
    expect(swaps("incline-push-up")).toContain("knee-push-up");
    expect(swaps("incline-push-up")).not.toContain("push-up");
    // On a harder form (next step taken, or chosen by the user): its equals.
    expect(swaps("decline-push-up")).toContain("push-up");
  });

  test("the next step after raised hands is the push-up", () => {
    const at = LADDERS.push_horizontal.indexOf("incline-push-up");
    const top = ["2026-12-08", "2026-12-04"].map((date_local) => ({
      date_local,
      lighter: false,
      sets: [{ reps: 12, hold_s: null, reps_clean: null }],
      effort_rir: 2,
    }));
    expect(
      ladderStep({
        exercise_id: "incline-push-up",
        sessions: top,
        rep_max: 12,
        hold_max_s: null,
        is_leg: false,
        allowed: () => true,
        pain_reported: false,
      }).to_id,
    ).toBe(LADDERS.push_horizontal[at + 1]);
  });
});
