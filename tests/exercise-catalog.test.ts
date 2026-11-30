/**
 * Arnold's exercise catalog: the data is sound, old ids are kept, and an
 * account is brought up to date without touching the user's own exercises.
 */
import { describe, expect, it } from "vitest";
import {
  CATALOG_VERSION,
  EQUIPMENT,
  FEATURED_EXERCISES,
  MUSCLES,
  MUSCLE_GROUPS,
  MUSCLE_GROUP_OF,
  STARTER_EXERCISES,
  exercisesFor,
} from "../src/shared/exercise-starter-catalog";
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
      "Klimmzugstange und Widerstandsband": ["pull_up_bar", "resistance_bands"],
      "Dip-Barren": ["dip_bars"],
      Hantelbank: ["bench"],
      Sprungbox: ["box"],
      // Gym-only gear without a `needs` value of its own.
      "Trap Bar": ["machine"],
      "Ab Wheel": ["machine"],
      Gymnastikball: ["machine"],
      "Hyperextension-Bank": ["machine"],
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
