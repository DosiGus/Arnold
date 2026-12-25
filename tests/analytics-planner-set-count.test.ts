import { describe, expect, test } from "vitest";
import {
  fractionalSets,
  isWorkingHoldSet,
  legSetsOf,
  volumeGroupOf,
} from "../src/analytics/planner/set-count";
import { traitRowOf } from "../src/analytics/planner/exercise-traits";
import type { CountedItem } from "../src/analytics/planner/types";
import { STARTER_EXERCISES } from "../src/shared/exercise-starter-catalog";
import { mulberry32 } from "./analytics-running-week-helpers";

const CATALOG = new Map(STARTER_EXERCISES.map((e) => [e.exercise_id, e]));

/** Muscles of a catalog exercise; an unknown id has no muscles (= unknown). */
const muscles = (id: string) => {
  const e = CATALOG.get(id);
  return {
    primary: e ? [...e.primary_muscles] : [],
    secondary: e ? [...e.secondary_muscles] : [],
  };
};

const item = (
  exercise_id: string,
  sets: number | null,
  over: Partial<CountedItem> = {},
): CountedItem => ({
  exercise_id,
  sets,
  target_rir: 2,
  reps_max: 8,
  target_seconds: null,
  warmup_drill: false,
  ...over,
});

describe("volumeGroupOf (AB-10, AB-11, W-10, W-19)", () => {
  test("main groups and small groups", () => {
    expect(volumeGroupOf("chest", false)).toBe("chest");
    expect(volumeGroupOf("lats", false)).toBe("back");
    expect(volumeGroupOf("upper_back", false)).toBe("back");
    expect(volumeGroupOf("traps", false)).toBe("back");
    // A squat or deadlift is no back set (25.12.2026).
    expect(volumeGroupOf("lower_back", false)).toBeNull();
    expect(volumeGroupOf("shoulders", false)).toBe("shoulders");
    expect(volumeGroupOf("biceps", false)).toBe("arms");
    expect(volumeGroupOf("triceps", false)).toBe("arms");
    expect(volumeGroupOf("forearms", false)).toBe("arms");
    expect(volumeGroupOf("abs", false)).toBe("core");
  });

  test("calves and tibialis are the small group calves, hip flexors are core", () => {
    expect(volumeGroupOf("calves", false)).toBe("calves");
    expect(volumeGroupOf("tibialis", false)).toBe("calves");
    expect(volumeGroupOf("calves", true)).toBe("calves");
    expect(volumeGroupOf("hip_flexors", false)).toBe("core");
  });

  test("glutes, adductors and abductors count to the legs", () => {
    for (const muscle of [
      "quads",
      "hamstrings",
      "glutes",
      "adductors",
      "abductors",
    ])
      expect(volumeGroupOf(muscle, false)).toBe("legs");
  });

  test("split legs replace `legs` by the two chains", () => {
    expect(volumeGroupOf("quads", true)).toBe("legs_front");
    expect(volumeGroupOf("hamstrings", true)).toBe("legs_back");
    expect(volumeGroupOf("glutes", true)).toBe("legs_back");
    expect(volumeGroupOf("abductors", true)).toBe("legs_back");
    expect(volumeGroupOf("quads", true, "back")).toBe("legs_back");
    expect(volumeGroupOf("hamstrings", true, "front")).toBe("legs_front");
    // The chain is ignored without split legs and for non-leg muscles.
    expect(volumeGroupOf("quads", false, "back")).toBe("legs");
    expect(volumeGroupOf("chest", true, "back")).toBe("chest");
  });

  test("a muscle outside the vocabulary has no group", () => {
    expect(volumeGroupOf("beine", false)).toBeNull();
    expect(volumeGroupOf("", true)).toBeNull();
  });
});

describe("fractionalSets (F22, R-F22-01 to R-F22-04)", () => {
  test("primary 1.0, secondary 0.5 per set, the shoulders a third", () => {
    const result = fractionalSets([item("bench-press", 3)], muscles, false);
    expect(result).toEqual({ chest: 3, shoulders: 1, arms: 1.5 });
  });

  test("at most 1.0 per group and set (secondary muscles and primary overlap)", () => {
    const synthetic = (id: string) =>
      id === "x"
        ? {
            primary: ["quads", "glutes"],
            secondary: ["biceps", "triceps", "forearms", "adductors"],
          }
        : muscles(id);
    const result = fractionalSets([item("x", 2)], synthetic, false);
    // Three arm muscles that only help count half a set together. Two primary leg
    // muscles and a secondary one stay at 1.0 per set.
    expect(result).toEqual({ arms: 1, legs: 2 });
    for (const value of Object.values(result))
      expect(value).toBeLessThanOrEqual(2);
  });

  test("calves are no legs (R-F22-04); tibialis is a calf group", () => {
    expect(fractionalSets([item("calf-raise", 4)], muscles, false)).toEqual({
      calves: 4,
    });
    expect(fractionalSets([item("tibialis-raise", 3)], muscles, false)).toEqual(
      { calves: 3 },
    );
  });

  test("hip flexors as secondary muscle count 0.5 for core, never for legs", () => {
    const result = fractionalSets(
      [item("hanging-leg-raise", 4)],
      muscles,
      true,
    );
    expect(result).toEqual({ core: 4 });
    const synthetic = () => ({ primary: ["abs"], secondary: ["hip_flexors"] });
    expect(fractionalSets([item("x", 2)], synthetic, false)).toEqual({
      core: 2,
    });
  });

  test("with split legs legs_front + legs_back equal the unsplit legs", () => {
    const items = [
      item("squat", 4),
      item("deadlift", 3),
      item("leg-extension", 3),
      item("hip-thrust", 2),
      item("copenhagen-plank-short", 2, {
        target_rir: null,
        target_seconds: 30,
      }),
    ];
    const whole = fractionalSets(items, muscles, false);
    const split = fractionalSets(items, muscles, true);
    expect(split.legs).toBeUndefined();
    expect(whole.legs).toBe(14);
    expect((split.legs_front ?? 0) + (split.legs_back ?? 0)).toBe(14);
    // Squat and leg extension go to the front, the hinge and glutes to the back.
    expect(split.legs_front).toBe(4 + 3 + 2);
    expect(split.legs_back).toBe(3 + 2);
  });

  test("with split legs the sum equals legSetsOf for every leg exercise", () => {
    const ids = [
      "squat",
      "deadlift",
      "leg-press",
      "romanian-deadlift",
      "hip-thrust",
      "leg-extension",
      "side-plank-hip-abduction",
      "reverse-plank",
    ];
    for (const id of ids) {
      const items = [item(id, 3)];
      const split = fractionalSets(items, muscles, true);
      expect((split.legs_front ?? 0) + (split.legs_back ?? 0)).toBe(
        legSetsOf(items, muscles),
      );
    }
  });

  test("a secondary-only leg credit is shared by the chains up to 1.0", () => {
    const synthetic = () => ({
      primary: ["chest"],
      secondary: ["quads", "hamstrings", "adductors"],
    });
    const split = fractionalSets([item("x", 2)], synthetic, true);
    expect((split.legs_front ?? 0) + (split.legs_back ?? 0)).toBe(2);
    const whole = fractionalSets([item("x", 2)], synthetic, false);
    expect(whole.legs).toBe(2);
  });

  test("unknown sets make the group null, other groups stay known", () => {
    const result = fractionalSets(
      [item("bench-press", null), item("calf-raise", 4)],
      muscles,
      false,
    );
    expect(result.chest).toBeNull();
    expect(result.shoulders).toBeNull();
    expect(result.arms).toBeNull();
    expect(result.calves).toBe(4);
    // Null stays null when later known sets arrive.
    const later = fractionalSets(
      [item("bench-press", null), item("bench-press", 3)],
      muscles,
      false,
    );
    expect(later.chest).toBeNull();
  });

  test("warm-up drills, jumps and sets above the working RIR count 0", () => {
    const result = fractionalSets(
      [
        item("jump-squat", 3, { reps_max: 5 }),
        item("squat", 3, { warmup_drill: true }),
        item("squat", 3, { target_rir: 5 }),
      ],
      muscles,
      false,
    );
    expect(result).toEqual({});
  });

  test("holds count as working sets without RIR", () => {
    const result = fractionalSets(
      [item("plank", 3, { target_rir: null, target_seconds: 40 })],
      muscles,
      false,
    );
    expect(result.core).toBe(3);
  });

  test("no items, no groups", () => {
    expect(fractionalSets([], muscles, false)).toEqual({});
  });
});

describe("legSetsOf (R-F27-01, R-F22-05, AB-52)", () => {
  test("whole sets of exercises with a leg muscle in primary_muscles", () => {
    expect(
      legSetsOf([item("squat", 4), item("leg-extension", 3)], muscles),
    ).toBe(7);
  });

  test("Fehleranker 13: a deadlift (group back) counts as a leg set", () => {
    expect(CATALOG.get("deadlift")?.muscle_group).toBe("back");
    expect(legSetsOf([item("deadlift", 1)], muscles)).toBe(1);
  });

  test("Copenhagen counts, as do reverse plank and hip abduction plank", () => {
    expect(
      legSetsOf(
        [
          item("copenhagen-plank-short", 3, {
            target_rir: null,
            target_seconds: 30,
          }),
        ],
        muscles,
      ),
    ).toBe(3);
    expect(legSetsOf([item("reverse-plank", 2)], muscles)).toBe(2);
    expect(legSetsOf([item("side-plank-hip-abduction", 2)], muscles)).toBe(2);
  });

  test("calves, tibialis and hip flexors never count", () => {
    expect(legSetsOf([item("calf-raise", 20)], muscles)).toBe(0);
    expect(legSetsOf([item("tibialis-raise", 20)], muscles)).toBe(0);
    expect(legSetsOf([item("hanging-leg-raise", 20)], muscles)).toBe(0);
    const hipFlexor = () => ({ primary: ["hip_flexors"] });
    expect(legSetsOf([item("x", 5)], hipFlexor)).toBe(0);
  });

  test("a secondary leg muscle does not count (primary only)", () => {
    expect(
      legSetsOf(
        [item("bench-press", 5), item("hanging-leg-raise", 5)],
        muscles,
      ),
    ).toBe(0);
  });

  test("jumps and warm-up drills add no sets", () => {
    expect(
      legSetsOf(
        [
          item("box-jump", 5, { reps_max: 5 }),
          item("squat", 2, { warmup_drill: true }),
        ],
        muscles,
      ),
    ).toBe(0);
  });

  test("unknown is not 0: unknown sets of a leg exercise or an unknown exercise give null", () => {
    expect(legSetsOf([item("squat", null)], muscles)).toBeNull();
    expect(
      legSetsOf([item("squat", 3), item("does-not-exist", 3)], muscles),
    ).toBeNull();
    // A non-leg exercise with unknown sets does not matter.
    expect(
      legSetsOf([item("bench-press", null), item("squat", 3)], muscles),
    ).toBe(3);
  });

  test("no items: 0 whole sets", () => {
    expect(legSetsOf([], muscles)).toBe(0);
  });

  test("E5 P12: calf, tibialis and hip flexor sets never change leg_sets (property)", () => {
    const leg = [
      "squat",
      "deadlift",
      "leg-press",
      "hip-thrust",
      "leg-extension",
      "romanian-deadlift",
    ];
    const other = ["bench-press", "lat-pulldown", "plank", "barbell-row"];
    const small = [
      "calf-raise",
      "tibialis-raise",
      "hanging-leg-raise",
      "seated-calf-raise",
    ];
    expect(small.every((id) => CATALOG.has(id))).toBe(true);
    for (let i = 0; i < 300; i += 1) {
      const rng = mulberry32(2026 + i * 7919);
      const pick = (list: string[]) => list[Math.floor(rng() * list.length)]!;
      const base: CountedItem[] = [];
      const count = 1 + Math.floor(rng() * 6);
      for (let k = 0; k < count; k += 1)
        base.push(
          item(
            rng() < 0.6 ? pick(leg) : pick(other),
            1 + Math.floor(rng() * 5),
          ),
        );
      const smallItems = (factor: number) =>
        Array.from({ length: Math.floor(rng() * 4) }, () =>
          item(pick(small), factor * (1 + Math.floor(rng() * 5))),
        );
      const extra = smallItems(1);
      const doubled = extra.map((x) => ({ ...x, sets: (x.sets ?? 0) * 2 }));
      const expected = legSetsOf(base, muscles);
      const label = `case ${i}, seed ${2026 + i * 7919}`;
      expect(legSetsOf([...base, ...extra], muscles), label).toBe(expected);
      expect(legSetsOf([...base, ...doubled], muscles), label).toBe(expected);
      const legsWith = fractionalSets([...base, ...extra], muscles, false).legs;
      const legsWithout = fractionalSets(base, muscles, false).legs;
      expect(legsWith, label).toBe(legsWithout);
    }
  });
});

describe("isWorkingHoldSet (U-b-42, HOLD_WORKING_SET_SHARE)", () => {
  test("a held set is a working set from 80 % of the target time", () => {
    expect(isWorkingHoldSet(32, 40)).toBe(true);
    expect(isWorkingHoldSet(31, 40)).toBe(false);
  });
});

describe("table traits used here exist", () => {
  test("jump exercises are marked in the trait table", () => {
    expect(traitRowOf("box-jump")?.plyo).not.toBeNull();
    expect(traitRowOf("squat")?.plyo).toBeNull();
  });
});
