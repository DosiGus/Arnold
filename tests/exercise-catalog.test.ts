/**
 * Arnold's exercise catalog: the data is sound, old ids are kept, and an
 * account is brought up to date without touching the user's own exercises.
 */
import { describe, expect, it } from "vitest";
import {
  CATALOG_4_NEW_IDS,
  CATALOG_7_NEW_IDS,
  CATALOG_8_NEW_IDS,
  CATALOG_VERSION,
  EQUIPMENT,
  FEATURED_EXERCISES,
  MUSCLES,
  MUSCLE_GROUPS,
  MUSCLE_GROUP_OF,
  STARTER_EXERCISES,
  exercisesFor,
} from "../src/shared/exercise-starter-catalog";
import { TABLE as START_LOADS } from "../src/analytics/start-load-table";
import {
  catalogChanges,
  catalogRequestId,
  catalogRow,
  newTrackerDataset,
} from "../src/server/account/catalog";
import {
  ArnoldExerciseSchema,
  type ArnoldExercise,
} from "../src/shared/arnold-schema-v1";

const STAMP = "2026-11-29T10:00:00.000Z";
const LATER = "2026-12-05T10:00:00.000Z";

/** The ids of the first catalog. Plans and sets refer to them: never rename. */
const FIRST_CATALOG = [
  "bench-press",
  "dumbbell-bench-press",
  "incline-dumbbell-press",
  "chest-press-machine",
  "push-up",
  "pull-up",
  "lat-pulldown",
  "barbell-row",
  "one-arm-row",
  "seated-cable-row",
  "band-row",
  "deadlift",
  "overhead-press",
  "dumbbell-shoulder-press",
  "lateral-raise",
  "face-pull",
  "dumbbell-curl",
  "triceps-pushdown",
  "dips",
  "squat",
  "goblet-squat",
  "leg-press",
  "lunge",
  "leg-curl",
  "leg-extension",
  "calf-raise",
  "romanian-deadlift",
  "hip-thrust",
  "glute-bridge",
  "crunch",
  "hanging-leg-raise",
];

/** The 182 ids of catalog 3: none may ever disappear or change place. */
const CATALOG_3_IDS = [
  "bench-press",
  "incline-bench-press",
  "decline-bench-press",
  "close-grip-bench-press",
  "floor-press",
  "dumbbell-bench-press",
  "incline-dumbbell-press",
  "dumbbell-floor-press",
  "dumbbell-fly",
  "incline-dumbbell-fly",
  "dumbbell-pullover",
  "chest-press-machine",
  "incline-chest-press-machine",
  "smith-bench-press",
  "pec-deck",
  "cable-crossover",
  "low-cable-crossover",
  "push-up",
  "incline-push-up",
  "decline-push-up",
  "close-grip-push-up",
  "chest-dips",
  "band-chest-press",
  "pull-up",
  "chin-up",
  "weighted-pull-up",
  "band-assisted-pull-up",
  "inverted-row",
  "lat-pulldown",
  "close-grip-lat-pulldown",
  "underhand-lat-pulldown",
  "straight-arm-pulldown",
  "barbell-row",
  "reverse-grip-barbell-row",
  "t-bar-row",
  "one-arm-row",
  "dumbbell-row",
  "chest-supported-dumbbell-row",
  "seated-cable-row",
  "one-arm-cable-row",
  "machine-row",
  "machine-high-row",
  "band-row",
  "kettlebell-row",
  "deadlift",
  "sumo-deadlift",
  "rack-pull",
  "back-extension",
  "good-morning",
  "barbell-shrug",
  "dumbbell-shrug",
  "overhead-press",
  "seated-barbell-press",
  "push-press",
  "dumbbell-shoulder-press",
  "seated-dumbbell-press",
  "arnold-press",
  "one-arm-dumbbell-press",
  "machine-shoulder-press",
  "kettlebell-press",
  "band-shoulder-press",
  "lateral-raise",
  "cable-lateral-raise",
  "band-lateral-raise",
  "front-raise",
  "rear-delt-raise",
  "reverse-fly-machine",
  "cable-rear-delt-fly",
  "face-pull",
  "band-pull-apart",
  "upright-row",
  "dumbbell-upright-row",
  "cable-external-rotation",
  "band-external-rotation",
  "handstand-push-up",
  "barbell-curl",
  "ez-bar-curl",
  "preacher-curl",
  "dumbbell-curl",
  "hammer-curl",
  "incline-dumbbell-curl",
  "concentration-curl",
  "cable-curl",
  "cable-hammer-curl",
  "machine-curl",
  "reverse-curl",
  "wrist-curl",
  "triceps-pushdown",
  "rope-pushdown",
  "overhead-cable-extension",
  "skull-crusher",
  "dumbbell-triceps-extension",
  "lying-dumbbell-triceps-extension",
  "triceps-kickback",
  "machine-triceps-extension",
  "dips",
  "bench-dips",
  "dip-machine",
  "squat",
  "front-squat",
  "box-squat",
  "goblet-squat",
  "dumbbell-squat",
  "bodyweight-squat",
  "smith-squat",
  "hack-squat",
  "leg-press",
  "lunge",
  "dumbbell-lunge",
  "barbell-lunge",
  "reverse-lunge",
  "bulgarian-split-squat",
  "step-up",
  "pistol-squat",
  "leg-extension",
  "leg-curl",
  "seated-leg-curl",
  "nordic-curl",
  "ball-leg-curl",
  "calf-raise",
  "standing-calf-raise-machine",
  "seated-calf-raise",
  "calf-press",
  "adductor-machine",
  "abductor-machine",
  "romanian-deadlift",
  "dumbbell-romanian-deadlift",
  "single-leg-deadlift",
  "hip-thrust",
  "barbell-glute-bridge",
  "glute-bridge",
  "single-leg-glute-bridge",
  "cable-pull-through",
  "cable-kickback",
  "glute-kickback",
  "monster-walk",
  "kettlebell-swing",
  "reverse-hyperextension",
  "crunch",
  "reverse-crunch",
  "sit-up",
  "cable-crunch",
  "ab-crunch-machine",
  "hanging-leg-raise",
  "lying-leg-raise",
  "knee-raise",
  "ab-wheel",
  "dead-bug",
  "russian-twist",
  "bicycle-crunch",
  "cable-wood-chop",
  "pallof-press",
  "mountain-climber",
  "dumbbell-side-bend",
  "trap-bar-deadlift",
  "kettlebell-goblet-squat",
  "kettlebell-clean",
  "kettlebell-snatch",
  "kettlebell-thruster",
  "turkish-get-up",
  "power-clean",
  "hang-clean",
  "clean-and-press",
  "power-snatch",
  "clean-pull",
  "jump-squat-weighted",
  "dumbbell-clean",
  "jump-squat",
  "box-jump",
  "lateral-box-jump",
  "depth-jump",
  "standing-long-jump",
  "knee-tuck-jump",
  "split-jump",
  "lateral-bound",
  "single-leg-hop",
  "hurdle-hop",
  "plyo-push-up",
  "medicine-ball-slam",
  "medicine-ball-chest-pass",
  "medicine-ball-scoop-throw",
  "medicine-ball-rotational-throw",
];

describe("catalog data", () => {
  it("has unique ids in storage-key form and unique German names", () => {
    const ids = STARTER_EXERCISES.map((e) => e.exercise_id);
    expect(new Set(ids).size).toBe(ids.length);
    for (const id of ids) expect(id).toMatch(/^[a-z0-9]+(-[a-z0-9]+)*$/);
    const names = STARTER_EXERCISES.map((e) => e.name_de);
    expect(new Set(names).size).toBe(names.length);
  });

  it("keeps every exercise of the first catalog, measured the same way", () => {
    const byId = new Map(STARTER_EXERCISES.map((e) => [e.exercise_id, e]));
    for (const id of FIRST_CATALOG) expect(byId.has(id), id).toBe(true);
    // Logged sets were measured this way; the catalog must not change it.
    expect(byId.get("bench-press")).toMatchObject({
      load_basis: "total",
      execution_mode: "bilateral_simultaneous",
      implement_count: 1,
    });
    expect(byId.get("dumbbell-bench-press")).toMatchObject({
      load_basis: "per_implement",
      implement_count: 2,
    });
    expect(byId.get("one-arm-row")).toMatchObject({
      load_basis: "per_implement",
      execution_mode: "unilateral",
    });
    expect(byId.get("lunge")).toMatchObject({
      load_basis: "bodyweight_only",
      execution_mode: "alternating",
    });
    expect(byId.get("goblet-squat")).toMatchObject({ load_basis: "total" });
  });

  it("names only known muscles, groups and equipment", () => {
    const equipment = new Set<string>([...EQUIPMENT, "machine", "cable"]);
    for (const e of STARTER_EXERCISES) {
      expect(MUSCLE_GROUPS, e.exercise_id).toContain(e.muscle_group);
      expect(e.primary_muscles.length, e.exercise_id).toBeGreaterThan(0);
      for (const m of [...e.primary_muscles, ...e.secondary_muscles])
        expect(MUSCLES, e.exercise_id).toContain(m);
      // A muscle is primary or secondary, never both.
      expect(
        e.primary_muscles.filter((m) => e.secondary_muscles.includes(m)),
        e.exercise_id,
      ).toEqual([]);
      for (const need of e.needs) expect(equipment.has(need), need).toBe(true);
    }
  });

  it("names the same equipment in the label as in needs", () => {
    // Label → what it requires. A bench or a box may come on top of a weight.
    const LABEL_NEEDS: Record<string, string[]> = {
      Körpergewicht: [],
      Langhantel: ["barbell"],
      Langhantelstange: ["barbell"],
      "SZ-Stange": ["barbell"],
      Kurzhantel: ["dumbbells"],
      Kettlebell: ["kettlebell"],
      Kabelzug: ["cable"],
      Maschine: ["machine"],
      Multipresse: ["machine"],
      Widerstandsband: ["resistance_bands"],
      Medizinball: ["medicine_ball"],
      Klimmzugstange: ["pull_up_bar"],
      "Klimmzugstange und Zusatzgewicht": ["pull_up_bar"],
      "Klimmzugstange und Kurzhantel": ["pull_up_bar", "dumbbells"],
      "Klimmzugstange und Widerstandsband": ["pull_up_bar", "resistance_bands"],
      "Dip-Barren": ["dip_bars"],
      "Dip-Barren und Widerstandsband": ["dip_bars", "resistance_bands"],
      // Landmine: a bar in a corner, the rest is a plain barbell.
      Landmine: ["barbell"],
      Hantelbank: ["bench"],
      Sprungbox: ["box"],
      // Gym-only gear without a `needs` value of its own.
      "Trap Bar": ["machine"],
      "Ab Wheel": ["machine"],
      Gymnastikball: ["machine"],
      "Hyperextension-Bank": ["machine"],
      "Cambered Bar": ["machine"],
    };
    for (const e of STARTER_EXERCISES) {
      const required = LABEL_NEEDS[e.equipment_label];
      expect(required, `${e.exercise_id}: ${e.equipment_label}`).toBeDefined();
      const needs: string[] = [...e.needs];
      expect(needs, e.exercise_id).toEqual(expect.arrayContaining(required));
      const extra = needs.filter((need) => !required.includes(need));
      const allowed = required.length ? ["bench", "box"] : [];
      expect(
        extra.filter((need) => !allowed.includes(need)),
        e.exercise_id,
      ).toEqual([]);
    }
  });

  it("adds equipment to a name in one spelling, matching needs", () => {
    const SUFFIXES: [RegExp, string][] = [
      [/mit Kurzhanteln?$/, "dumbbells"],
      [/mit Langhantel$/, "barbell"],
      [/mit Kettlebells?$/, "kettlebell"],
      [/am Kabel( mit Seil)?$/, "cable"],
      [/an der Maschine$/, "machine"],
      [/mit Band$/, "resistance_bands"],
    ];
    for (const e of STARTER_EXERCISES) {
      expect(e.name_de, e.exercise_id).not.toMatch(/Kabelzug|[()]/);
      for (const [suffix, need] of SUFFIXES)
        if (suffix.test(e.name_de))
          expect(e.needs, e.exercise_id).toContain(need);
    }
  });

  it("files every exercise under the group of one of its primary muscles", () => {
    // Two deliberate exceptions keep the group of the first catalog, which
    // goals and the weekly overview already use.
    const kept = new Set(["deadlift", "dips"]);
    for (const e of STARTER_EXERCISES) {
      if (kept.has(e.exercise_id)) continue;
      const groups = [...e.primary_muscles, ...e.secondary_muscles].map(
        (m) => MUSCLE_GROUP_OF[m],
      );
      expect(groups, e.exercise_id).toContain(e.muscle_group);
    }
  });

  it("treats jumps and throws as their own kind, without a machine weight", () => {
    const jumps = STARTER_EXERCISES.filter((e) => e.kind === "plyometric");
    expect(jumps.length).toBeGreaterThanOrEqual(10);
    for (const e of jumps)
      expect(["bodyweight_only", "total"], e.exercise_id).toContain(
        e.load_basis,
      );
    expect(
      STARTER_EXERCISES.filter((e) => e.kind === "power").length,
    ).toBeGreaterThanOrEqual(8);
  });

  it("offers the first catalog in the picker and the whole catalog to a plan", () => {
    expect(FEATURED_EXERCISES.map((e) => e.exercise_id).sort()).toEqual(
      [...FIRST_CATALOG].sort(),
    );
    expect(exercisesFor("gym")).toHaveLength(STARTER_EXERCISES.length);
    // At home without anything: bodyweight only.
    const home = exercisesFor("home", []);
    expect(home.length).toBeGreaterThan(10);
    for (const e of home) expect(e.needs).toEqual([]);
    // A box at home opens the box jumps.
    expect(exercisesFor("home", ["box"]).map((e) => e.exercise_id)).toContain(
      "box-jump",
    );
  });
});

describe("catalog 10", () => {
  it("names the bent-over raise after the muscle it trains", () => {
    // Kevin 27.12.2026: "Seitheben vorgebeugt" read like side delt work.
    const names = STARTER_EXERCISES.map((e) => e.name_de);
    expect(
      STARTER_EXERCISES.find((e) => e.exercise_id === "rear-delt-raise")
        ?.name_de,
    ).toBe("Reverse Flys vorgebeugt, hintere Schulter");
    expect(names).not.toContain("Seitheben vorgebeugt");
  });
});

describe("catalog 4", () => {
  const byId = new Map(STARTER_EXERCISES.map((e) => [e.exercise_id, e]));

  it("keeps the 182 of before and the 138 new in place, and adds catalogs 7 and 8 at the end", () => {
    expect(CATALOG_VERSION).toBe(10);
    expect(STARTER_EXERCISES).toHaveLength(388);
    expect(STARTER_EXERCISES.slice(0, 182).map((e) => e.exercise_id)).toEqual(
      CATALOG_3_IDS,
    );
    // The new ids are exactly the ones after them (checked against the
    // `source: neu` rows of the feature table when the catalog was made).
    expect(STARTER_EXERCISES.slice(182).map((e) => e.exercise_id)).toEqual([
      ...CATALOG_4_NEW_IDS,
      ...CATALOG_7_NEW_IDS,
      ...CATALOG_8_NEW_IDS,
    ]);
    expect(CATALOG_4_NEW_IDS.size).toBe(138);
  });

  it("keeps the new ones out of the picker", () => {
    for (const id of CATALOG_4_NEW_IDS)
      expect(byId.get(id)?.featured, id).toBe(false);
  });

  it("parses every row as an exercise of an account", () => {
    for (const e of STARTER_EXERCISES) {
      const parsed = ArnoldExerciseSchema.safeParse(catalogRow(e, STAMP));
      expect(parsed.success, e.exercise_id).toBe(true);
    }
  });

  it("names the new muscles and families", () => {
    expect(MUSCLES).toContain("tibialis");
    expect(MUSCLES).toContain("hip_flexors");
    expect(MUSCLE_GROUP_OF.tibialis).toBe("legs");
    expect(MUSCLE_GROUP_OF.hip_flexors).toBe("core");
    const families = new Set(STARTER_EXERCISES.map((e) => e.family_key));
    expect(families).toContain("carry");
    expect(families).toContain("hold");
  });

  it("gives five old exercises hip flexors as a secondary muscle, and changes nothing else of them", () => {
    const five = [
      "hanging-leg-raise",
      "lying-leg-raise",
      "knee-raise",
      "reverse-crunch",
      "mountain-climber",
    ];
    for (const id of five)
      expect(byId.get(id)?.secondary_muscles, id).toContain("hip_flexors");
    expect(
      STARTER_EXERCISES.slice(0, 182)
        .filter((e) =>
          [...e.primary_muscles, ...e.secondary_muscles].includes(
            "hip_flexors",
          ),
        )
        .map((e) => e.exercise_id)
        .sort(),
    ).toEqual([...five].sort());
  });

  it("asks for a plain barbell for the landmine, and files the reverse plank under the glutes", () => {
    for (const id of [
      "landmine-squat",
      "landmine-rotation",
      "landmine-press",
      "meadows-row",
    ])
      expect(byId.get(id)?.needs, id).toEqual(["barbell"]);
    expect(byId.get("band-assisted-dip")?.needs).toEqual([
      "dip_bars",
      "resistance_bands",
    ]);
    expect(byId.get("reverse-plank")?.muscle_group).toBe("glutes");
  });

  it("has a start weight for every new exercise with external load", () => {
    const external = new Set(["total", "per_implement", "machine_display"]);
    const loaded = [...CATALOG_4_NEW_IDS].filter((id) =>
      external.has(byId.get(id)!.load_basis),
    );
    expect(loaded).toHaveLength(57);
    for (const id of loaded) expect(START_LOADS, id).toHaveProperty(id);
    // Assistance and bodyweight work have none: unknown is not 0.
    expect(START_LOADS).not.toHaveProperty("band-assisted-dip");
  });
});

describe("bringing an account up to date", () => {
  const row = (id: string): ArnoldExercise =>
    catalogRow(
      STARTER_EXERCISES.find((e) => e.exercise_id === id)!,
      STAMP,
    );

  it("gives a new account the whole catalog as valid rows", () => {
    const changes = catalogChanges([], STAMP);
    expect(changes).toHaveLength(STARTER_EXERCISES.length);
    for (const c of changes) {
      expect(c.before).toBeNull();
      expect(ArnoldExerciseSchema.safeParse(c.after).success).toBe(true);
      expect(c.after.row_revision).toBe(1);
    }
    expect(newTrackerDataset("trk-test").exercises).toHaveLength(
      STARTER_EXERCISES.length,
    );
    expect(catalogRequestId()).toBe(`exercise-catalog-v${CATALOG_VERSION}`);
  });

  it("has nothing to do for an account that is up to date", () => {
    const rows = catalogChanges([], STAMP).map((c) => c.after);
    expect(catalogChanges(rows, LATER)).toEqual([]);
  });

  it("classifies a row of the first catalog and adds what is missing", () => {
    // A row as the first catalog wrote it: no kind, no muscles, no name_en.
    const {
      kind: _k,
      mechanic: _m,
      level: _l,
      primary_muscles: _p,
      secondary_muscles: _s,
      ...old
    } = row("bench-press");
    const before = { ...old, name_en: null, row_revision: 3 } as ArnoldExercise;
    const changes = catalogChanges([before], LATER);
    expect(changes).toHaveLength(STARTER_EXERCISES.length);
    const bench = changes.find((c) => c.after.exercise_id === "bench-press")!;
    expect(bench.before).toBe(before);
    expect(bench.after).toMatchObject({
      kind: "strength",
      mechanic: "compound",
      primary_muscles: ["chest"],
      secondary_muscles: ["shoulders", "triceps"],
      row_revision: 4,
      updated_at_utc: LATER,
      created_at_utc: STAMP,
    });
  });

  it("never changes how an existing exercise is measured, and keeps it retired", () => {
    const mine: ArnoldExercise = {
      ...row("goblet-squat"),
      default_load_basis: "per_implement",
      default_implement_count: 2,
      status: "retired",
      name_de: "Goblet Squat alt",
    };
    const [change] = catalogChanges([mine], LATER).filter(
      (c) => c.after.exercise_id === "goblet-squat",
    );
    expect(change.after).toMatchObject({
      name_de: "Goblet Squat",
      default_load_basis: "per_implement",
      default_implement_count: 2,
      status: "retired",
    });
  });

  it("corrects an execution no set and no plan accepts", () => {
    // As the first catalog wrote both split squats: one-sided, two dumbbells.
    // Every plan with one of them was refused (Kevin 23.12.2026).
    const ids = ["bulgarian-split-squat", "dumbbell-split-squat"];
    const old = ids.map((id) => ({ ...row(id), default_implement_count: 2 }));
    const changes = catalogChanges(old, LATER);
    for (const id of ids)
      expect(changes.find((c) => c.after.exercise_id === id)?.after).toEqual({
        ...row(id),
        row_revision: 2,
        updated_at_utc: LATER,
      });
    // The catalog itself has no such row.
    for (const { after } of catalogChanges([], STAMP)) {
      if (after.default_execution_mode === "unilateral")
        expect(after.default_implement_count, after.exercise_id).toBe(1);
      if (after.default_execution_mode === "alternating")
        expect(
          after.default_implement_count,
          after.exercise_id,
        ).toBeLessThanOrEqual(2);
    }
  });

  it("leaves the user's own exercises alone", () => {
    const own: ArnoldExercise = {
      ...row("bench-press"),
      exercise_id: "custom-landmine-press",
      name_de: "Landmine Press",
    };
    const changes = catalogChanges([own], LATER);
    expect(
      changes.some((c) => c.after.exercise_id === "custom-landmine-press"),
    ).toBe(false);
  });
});
