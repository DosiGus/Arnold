import { describe, expect, test } from "vitest";
import {
  HEAVY_LEG_MIN_WORKING_SETS,
  HIGH_DAMAGE_HEAVY_RIR_MAX,
  LEG_MUSCLES,
  LIGHT_LEG_RIR_MIN,
  LIGHT_LEG_SETS_MAX,
  LIGHT_PLYO_CONTACTS_MAX,
} from "../src/analytics/planner/constants";
import { traitsOf, traitRowOf } from "../src/analytics/planner/exercise-traits";
import { legLoadOfDay } from "../src/analytics/planner/leg-load";
import { fractionalSets, legSetsOf } from "../src/analytics/planner/set-count";
import type {
  CountedItem,
  ExerciseTraits,
  PlannerExercise,
} from "../src/analytics/planner/types";
import {
  STARTER_EXERCISES,
  type StarterExercise,
} from "../src/shared/exercise-starter-catalog";
import { mulberry32 } from "./analytics-running-week-helpers";

const CATALOG = new Map(STARTER_EXERCISES.map((e) => [e.exercise_id, e]));

const plannerExercise = (e: StarterExercise): PlannerExercise => ({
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
});

/** An exercise that is not in the catalog and has no muscle information. */
const UNKNOWN: PlannerExercise = {
  exercise_id: "own-unknown",
  name_de: "Eigene Übung",
  status: "active",
  family_key: "other",
  muscle_group: "legs",
  primary_muscles: [],
  secondary_muscles: [],
  mechanic: null,
  kind: null,
  level: null,
  needs: [],
  default_execution_mode: null,
};

const exerciseOf = (id: string): PlannerExercise => {
  const e = CATALOG.get(id);
  return e ? plannerExercise(e) : { ...UNKNOWN, exercise_id: id };
};
const traits = (id: string): ExerciseTraits => traitsOf(exerciseOf(id));
const muscles = (id: string) => ({
  primary: exerciseOf(id).primary_muscles,
  secondary: exerciseOf(id).secondary_muscles,
});

const item = (
  exercise_id: string,
  sets: number | null,
  over: Partial<CountedItem> = {},
): CountedItem => ({
  exercise_id,
  sets,
  target_rir: 3,
  reps_max: 8,
  target_seconds: null,
  warmup_drill: false,
  ...over,
});

const load = (items: CountedItem[]) => legLoadOfDay(items, traits, muscles);

describe("leg load levels (F27, R-F27-02 to R-F27-04)", () => {
  test("constants behind the levels", () => {
    expect(HEAVY_LEG_MIN_WORKING_SETS).toBe(LIGHT_LEG_SETS_MAX + 1);
    expect(LIGHT_LEG_RIR_MIN).toBe(HIGH_DAMAGE_HEAVY_RIR_MAX + 1);
  });

  test("an empty day and an upper-body day are `none`", () => {
    expect(load([]).level).toBe("none");
    const result = load([item("bench-press", 5), item("lat-pulldown", 4)]);
    expect(result).toMatchObject({
      level: "none",
      leg_sets: 0,
      plyo_contacts: null,
      high_damage_low_rir: false,
      unknown: false,
      reasons: ["no_leg_work"],
    });
  });

  test("Grenzwerte 1.6: 20 calf sets are `none`, plus one leg set `light`", () => {
    expect(load([item("calf-raise", 20)]).level).toBe("none");
    expect(load([item("calf-raise", 20)]).leg_sets).toBe(0);
    const plusOne = load([item("calf-raise", 20), item("leg-extension", 1)]);
    expect(plusOne.level).toBe("light");
    expect(plusOne.leg_sets).toBe(1);
  });

  test("Grenzwerte 1.6: 5 sets at RIR 3 are `light`, 6 sets are `heavy`", () => {
    const five = load([item("leg-extension", 5, { target_rir: 3 })]);
    expect(five).toMatchObject({ level: "light", leg_sets: 5 });
    expect(five.reasons).toEqual(["leg_sets_le_5"]);
    const six = load([item("leg-extension", 6, { target_rir: 3 })]);
    expect(six).toMatchObject({ level: "heavy", leg_sets: 6 });
    expect(six.reasons).toContain("leg_sets_ge_6");
  });

  test("Grenzwerte 1.6: 5 sets at RIR 2 are `heavy`", () => {
    const result = load([item("leg-extension", 5, { target_rir: 2 })]);
    expect(result.level).toBe("heavy");
    expect(result.unknown).toBe(false);
    // OR-33: the heavy day names its reason.
    expect(result.reasons).toEqual(["leg_rir_below_light"]);
  });

  test("Grenzwerte 1.6: RIR 4 and higher stays `light`", () => {
    expect(load([item("leg-extension", 5, { target_rir: 4 })]).level).toBe(
      "light",
    );
  });

  test("a high-damage exercise at RIR 2 makes the day `heavy`, even with 1 set", () => {
    expect(traits("squat").leg_damage).toBe("high");
    const heavy = load([item("squat", 1, { target_rir: 2 })]);
    expect(heavy).toMatchObject({
      level: "heavy",
      high_damage_low_rir: true,
      leg_sets: 1,
    });
    expect(heavy.reasons).toContain("high_damage_rir");
    const rir1 = load([item("squat", 1, { target_rir: 1 })]);
    expect(rir1.level).toBe("heavy");
  });

  test("a high-damage exercise at RIR 3 keeps the day `light`", () => {
    const light = load([item("squat", 3, { target_rir: 3 })]);
    expect(light).toMatchObject({
      level: "light",
      high_damage_low_rir: false,
      leg_sets: 3,
    });
  });

  test("a high-damage exercise without leg muscle still makes the day at least `light`", () => {
    const own = (id: string) => ({ primary: id === "x" ? ["lats"] : [] });
    const traitsHigh = () =>
      ({ ...traits("lat-pulldown"), leg_damage: "high" }) as ExerciseTraits;
    const result = legLoadOfDay([item("x", 3)], traitsHigh, own);
    expect(result.level).toBe("light");
    expect(result.leg_sets).toBe(0);
    const low = legLoadOfDay(
      [item("x", 3, { target_rir: 2 })],
      traitsHigh,
      own,
    );
    expect(low.level).toBe("heavy");
  });

  test("Fehleranker 13: a deadlift counts one leg set", () => {
    const result = load([item("deadlift", 1, { target_rir: 3 })]);
    expect(result.leg_sets).toBe(1);
    expect(result.level).toBe("light");
  });

  test("Copenhagen (hold, no RIR) counts and has no RIR effect", () => {
    const result = load([
      item("copenhagen-plank-short", 3, {
        target_rir: null,
        target_seconds: 30,
      }),
    ]);
    expect(result).toMatchObject({
      level: "light",
      leg_sets: 3,
      unknown: false,
    });
  });

  test("tibialis, hip flexors and calves never change `leg_sets`", () => {
    const base = [item("leg-extension", 2)];
    const withSmall = [
      ...base,
      item("tibialis-raise", 12),
      item("hanging-leg-raise", 12),
      item("calf-raise", 12),
    ];
    expect(load(withSmall).leg_sets).toBe(2);
    expect(load(withSmall).level).toBe("light");
  });

  test("sets above the working RIR limit do not count", () => {
    expect(load([item("leg-extension", 8, { target_rir: 5 })]).level).toBe(
      "none",
    );
  });
});

describe("jumps (R-F27-03, R-F27-04, U-b-15)", () => {
  const POGO = "pogo-hops";

  test("Grenzwerte 1.6: 40 low contacts are `light`, 41 are `heavy`", () => {
    expect(traitRowOf(POGO)?.plyo?.contact_class).toBe("low");
    expect(LIGHT_PLYO_CONTACTS_MAX).toBe(40);
    const forty = load([item(POGO, 2, { reps_max: 20 })]);
    expect(forty).toMatchObject({
      level: "light",
      leg_sets: 0,
      plyo_contacts: { low: 40, high: 0, drop: 0 },
    });
    const fortyOne = load([item(POGO, 1, { reps_max: 41 })]);
    expect(fortyOne.level).toBe("heavy");
    expect(fortyOne.reasons).toContain("plyo_low_gt_40");
  });

  test("Grenzwerte 1.6: drop jumps and high contacts are `heavy`", () => {
    const high = load([item("box-jump", 1, { reps_max: 1 })]);
    expect(high.level).toBe("heavy");
    expect(high.reasons).toContain("plyo_high");
    expect(high.plyo_contacts).toEqual({ low: 0, high: 1, drop: 0 });
    const drop = load([item("depth-jump", 1, { reps_max: 1 })]);
    expect(drop.level).toBe("heavy");
    expect(drop.plyo_contacts).toEqual({ low: 0, high: 0, drop: 1 });
  });

  test("jumps add no leg sets and low jumps add to leg sets for the level", () => {
    const result = load([
      item("leg-extension", 5, { target_rir: 3 }),
      item(POGO, 1, { reps_max: 30 }),
    ]);
    expect(result.leg_sets).toBe(5);
    expect(result.level).toBe("light");
    const heavy = load([
      item("leg-extension", 5, { target_rir: 3 }),
      item(POGO, 1, { reps_max: 41 }),
    ]);
    expect(heavy.level).toBe("heavy");
  });

  test("one-sided jumps count twice (contacts per set x 2)", () => {
    const single = traits("single-leg-pogo-hops");
    expect(single.plyo?.contact_class).toBe("low");
    const factor = single.unilateral ? 2 : 1;
    const result = load([item("single-leg-pogo-hops", 1, { reps_max: 20 })]);
    expect(result.plyo_contacts?.low).toBe(20 * factor);
  });

  test("E3-7 (a): warm-up drill contacts count for the level", () => {
    const drill = (reps: number) =>
      item(POGO, null, {
        warmup_drill: true,
        reps_max: reps,
        target_rir: null,
      });
    const ok = load([item("bench-press", 3), drill(40)]);
    expect(ok.level).toBe("light");
    expect(ok.leg_sets).toBe(0);
    expect(ok.plyo_contacts?.low).toBe(40);
    expect(load([drill(41)]).level).toBe("heavy");
    // Drill plus working jumps add up.
    expect(load([drill(30), item(POGO, 1, { reps_max: 11 })]).level).toBe(
      "heavy",
    );
  });
});

describe("unknown counts as heavy (R-F27-05, R-F50-13, R-F79-02)", () => {
  test("unknown sets of a leg exercise", () => {
    const result = load([item("leg-extension", null)]);
    expect(result).toMatchObject({
      level: "heavy",
      leg_sets: null,
      unknown: true,
    });
    expect(result.reasons).toContain("unknown_sets");
  });

  test("unknown sets of an exercise without leg muscle do not matter", () => {
    expect(load([item("bench-press", null)]).level).toBe("none");
  });

  test("unknown RIR counts like RIR <= 2", () => {
    const result = load([item("leg-extension", 3, { target_rir: null })]);
    expect(result.level).toBe("heavy");
    expect(result.unknown).toBe(true);
    expect(result.reasons).toContain("unknown_rir");
    const high = load([item("squat", 1, { target_rir: null })]);
    expect(high.high_damage_low_rir).toBe(true);
  });

  test("an unknown RIR of an upper-body exercise does not matter", () => {
    expect(load([item("bench-press", 3, { target_rir: null })]).level).toBe(
      "none",
    );
  });

  test("an unknown exercise", () => {
    const result = load([item("own-unknown", 3)]);
    expect(result.level).toBe("heavy");
    expect(result.unknown).toBe(true);
    expect(result.reasons).toContain("unknown_exercise");
  });

  test("unknown contacts of a jump", () => {
    expect(load([item("pogo-hops", 2, { reps_max: null })]).level).toBe(
      "heavy",
    );
    expect(load([item("pogo-hops", null, { reps_max: 10 })]).level).toBe(
      "heavy",
    );
  });

  test("known data are never `unknown`", () => {
    expect(load([item("leg-press", 4)]).unknown).toBe(false);
  });
});

describe("split legs (R-F106-04)", () => {
  test("legs_front + legs_back equal the leg sets of a leg day", () => {
    const items = [
      item("squat", 3),
      item("romanian-deadlift", 3),
      item("leg-extension", 2),
      item("hip-thrust", 2),
      item("calf-raise", 4),
    ];
    const split = fractionalSets(items, muscles, true);
    const result = load(items);
    expect((split.legs_front ?? 0) + (split.legs_back ?? 0)).toBe(
      result.leg_sets,
    );
    expect(result.leg_sets).toBe(10);
    expect(split.calves).toBe(4);
  });
});

describe("E5 P11/P12: leg load is recomputable, calves never count (property)", () => {
  const POOL = [
    "squat",
    "deadlift",
    "leg-press",
    "leg-extension",
    "hip-thrust",
    "romanian-deadlift",
    "copenhagen-plank-short",
    "bench-press",
    "barbell-row",
    "plank",
    "pogo-hops",
    "box-jump",
    "single-leg-pogo-hops",
  ];
  const SMALL = ["calf-raise", "tibialis-raise", "hanging-leg-raise"];

  /** Independent recomputation from the plain facts of the exercise (F27). */
  function oracle(items: CountedItem[]) {
    let legSets = 0;
    let lowRir = false;
    let highLow = false;
    const contacts = { low: 0, high: 0, drop: 0 };
    let jumps = false;
    for (const it of items) {
      const t = traits(it.exercise_id);
      const e = CATALOG.get(it.exercise_id)!;
      if (t.plyo) {
        jumps = true;
        contacts[t.plyo.contact_class] +=
          it.sets! *
          it.reps_max! *
          t.plyo.contacts_per_rep *
          (t.unilateral ? 2 : 1);
        continue;
      }
      const isLeg = e.primary_muscles.some((m) =>
        (LEG_MUSCLES as readonly string[]).includes(m),
      );
      if (!isLeg) continue;
      legSets += it.sets!;
      if (it.target_seconds === null && it.target_rir! <= 2) lowRir = true;
      if (
        it.target_seconds === null &&
        t.leg_damage === "high" &&
        it.target_rir! <= 2
      )
        highLow = true;
    }
    const heavy =
      legSets >= 6 ||
      lowRir ||
      highLow ||
      contacts.low > 40 ||
      contacts.high > 0 ||
      contacts.drop > 0;
    const level = heavy ? "heavy" : legSets === 0 && !jumps ? "none" : "light";
    return { level, legSets, contacts };
  }

  const randomDay = (rng: () => number): CountedItem[] => {
    const count = Math.floor(rng() * 6);
    return Array.from({ length: count }, () => {
      const id = POOL[Math.floor(rng() * POOL.length)]!;
      const hold = id === "copenhagen-plank-short";
      return item(id, 1 + Math.floor(rng() * 4), {
        target_rir: hold ? null : 1 + Math.floor(rng() * 4),
        target_seconds: hold ? 30 : null,
        reps_max: 1 + Math.floor(rng() * 25),
      });
    });
  };

  test("P11: `leg_load` equals the recomputation from the places (600 days)", () => {
    for (let i = 0; i < 600; i += 1) {
      const seed = 4242 + i * 7919;
      const day = randomDay(mulberry32(seed));
      const expected = oracle(day);
      const actual = load(day);
      const label = `case ${i}, seed ${seed}, ${JSON.stringify(day)}`;
      expect(actual.level, label).toBe(expected.level);
      expect(actual.leg_sets, label).toBe(expected.legSets);
      expect(actual.unknown, label).toBe(false);
      if (actual.plyo_contacts)
        expect(actual.plyo_contacts, label).toEqual(expected.contacts);
      // Recomputing the same day gives the same result (determinism).
      expect(load(day), label).toEqual(actual);
      expect(actual.leg_sets, label).toBe(legSetsOf(day, muscles));
    }
  });

  test("P12: doubling or removing calf sets changes neither `leg_sets` nor level", () => {
    for (let i = 0; i < 300; i += 1) {
      const seed = 99 + i * 7919;
      const rng = mulberry32(seed);
      const day = randomDay(rng);
      const small = Array.from({ length: Math.floor(rng() * 4) }, () =>
        item(
          SMALL[Math.floor(rng() * SMALL.length)]!,
          1 + Math.floor(rng() * 8),
          {
            target_rir: Math.floor(rng() * 5),
          },
        ),
      );
      const doubled = small.map((s) => ({ ...s, sets: s.sets! * 2 }));
      const base = load(day);
      const label = `case ${i}, seed ${seed}`;
      for (const variant of [small, doubled]) {
        const withSmall = load([...day, ...variant]);
        expect(withSmall.leg_sets, label).toBe(base.leg_sets);
        expect(withSmall.level, label).toBe(base.level);
        expect(withSmall.reasons, label).toEqual(base.reasons);
      }
    }
  });

  test("P12 mutation: 10 more calf sets never turn a `none` day into `light` or `heavy`", () => {
    const day = [item("bench-press", 4), item("calf-raise", 10)];
    expect(load(day).level).toBe("none");
    const more = [
      ...day,
      item("seated-calf-raise", 10),
      item("tibialis-raise", 10),
    ];
    expect(load(more).level).toBe("none");
    expect(load(more).leg_sets).toBe(0);
  });
});
