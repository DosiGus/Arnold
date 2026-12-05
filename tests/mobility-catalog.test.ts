import { describe, expect, it } from "vitest";
import {
  MOBILITY_AREAS,
  MOBILITY_INTENSE_IDS,
  MOBILITY_CATALOG,
  MOBILITY_CATALOG_VERSION,
  MOBILITY_EXERCISE_IDS,
  MOBILITY_TEXT_LIMITS,
  MobilityEffectSchema,
  MobilityExerciseIdSchema,
  MobilityTimingUseSchema,
  mobilityExercise,
} from "../src/shared/mobility-catalog.js";

const MORNING_IDS = [
  "mob_neck_rolls",
  "mob_neck_side",
  "mob_shoulder_circles",
  "mob_arm_circles",
  "mob_doorway_chest",
  "mob_wall_slides",
  "mob_standing_rotation",
  "mob_standing_side_bend",
  "mob_standing_cat_cow",
  "mob_hip_circles",
  "mob_leg_swing_front",
  "mob_leg_swing_side",
  "mob_standing_quad",
  "mob_standing_hamstring",
  "mob_calf_wall",
  "mob_ankle_circles",
  "mob_wrist_circles",
  "mob_deep_squat_hold",
  "mob_hip_hinge",
  "mob_split_stance_hip",
];
const FLOOR_IDS = [
  "mob_cat_cow",
  "mob_childs_pose",
  "mob_thread_needle",
  "mob_open_book",
  "mob_worlds_greatest",
  "mob_kneeling_hip_flexor",
  "mob_pigeon",
  "mob_90_90",
  "mob_frog",
  "mob_butterfly",
  "mob_seated_forward_fold",
  "mob_supine_hamstring",
  "mob_knee_to_chest",
  "mob_supine_twist",
  "mob_cobra",
  "mob_downward_dog",
  "mob_ankle_rock",
  "mob_puppy_pose",
  "mob_figure_four",
  "mob_quadruped_hip_circles",
];

describe("mobility catalog (D-MOB-04)", () => {
  it("has exactly 137 entries with unique IDs and keeps the original 40 first", () => {
    expect(MOBILITY_CATALOG_VERSION).toBe("mob-3");
    expect(MOBILITY_CATALOG).toHaveLength(137);
    const ids = MOBILITY_CATALOG.map((e) => e.id);
    expect(new Set(ids).size).toBe(137);
    // No ID is ever removed or reordered: the first 40 are the mob-1 set.
    expect([...ids.slice(0, 40)].sort()).toEqual(
      [...MORNING_IDS, ...FLOOR_IDS].sort(),
    );
    expect(ids.slice(0, 20)).toEqual(MORNING_IDS);
    expect(ids.slice(20, 40)).toEqual(FLOOR_IDS);
    expect(MOBILITY_EXERCISE_IDS).toEqual(ids);
    expect(MobilityExerciseIdSchema.options).toEqual(ids);
  });

  it("has ten areas, each with at least 4 exercises, feet and adductors included", () => {
    expect(MOBILITY_AREAS).toHaveLength(10);
    expect(MOBILITY_AREAS).toContain("feet");
    expect(MOBILITY_AREAS).toContain("adductors");
    const count = (a: string) =>
      MOBILITY_CATALOG.filter((e) => (e.areas as readonly string[]).includes(a))
        .length;
    expect(count("feet")).toBe(14);
    expect(count("adductors")).toBe(10);
  });

  it("gives every exercise one effect and an explicit timing_use", () => {
    for (const e of MOBILITY_CATALOG) {
      expect(MobilityEffectSchema.safeParse(e.effect).success, e.id).toBe(true);
      expect(
        MobilityTimingUseSchema.safeParse(e.timing_use).success,
        e.id,
      ).toBe(true);
    }
    const tally = (key: "effect" | "timing_use") => {
      const out: Record<string, number> = {};
      for (const e of MOBILITY_CATALOG)
        out[e[key]] =
          (out[key === "effect" ? e.effect : e.timing_use] ?? 0) + 1;
      return out;
    };
    expect(tally("timing_use")).toEqual({ pre: 83, post: 46, both: 8 });
    expect(Object.keys(tally("effect")).sort()).toEqual(
      ["activate", "balance", "mobilize", "pulse", "stretch"].sort(),
    );
  });

  it("marks the 7 special timing cases (E3 4.3)", () => {
    const use = (id: string) => mobilityExercise(id)?.timing_use;
    for (const id of [
      "mob_deep_squat_hold",
      "mob_split_stance_hip",
      "mob_short_foot_single",
      "mob_single_leg_stand",
      "mob_side_plank_knee",
      "mob_wrist_flexor",
    ])
      expect(use(id), id).toBe("both");
    // A flow that is never a warm-up.
    expect(mobilityExercise("mob_belly_breathing")?.mode).toBe("flow");
    expect(use("mob_belly_breathing")).toBe("post");
  });

  it("resolves the effect of the three doubles to a single value", () => {
    const effect = (id: string) => mobilityExercise(id)?.effect;
    expect(effect("mob_short_foot_single")).toBe("activate");
    expect(effect("mob_hip_airplane")).toBe("activate");
    expect(effect("mob_standing_figure_four")).toBe("stretch");
  });

  it("uses the chair position six times, has no prop field and a contact guide for the drills", () => {
    expect(MOBILITY_CATALOG.filter((e) => e.position === "chair")).toHaveLength(
      6,
    );
    for (const e of MOBILITY_CATALOG) {
      expect(e).not.toHaveProperty("prop");
      const drill = ["mob_pogo", "mob_skipping", "mob_high_knees"].includes(
        e.id,
      );
      expect(e.contacts_per_min !== undefined, e.id).toBe(drill);
    }
  });

  it("keeps IDs, names and cues within their lengths", () => {
    for (const e of MOBILITY_CATALOG) {
      expect(e.id).toMatch(/^mob_[a-z0-9]+(_[a-z0-9]+)*$/);
      expect(e.id.length).toBeLessThanOrEqual(MOBILITY_TEXT_LIMITS.id);
      for (const text of [e.name_de, e.name_en]) {
        expect(text.length, `${e.id}: ${text}`).toBeLessThanOrEqual(22);
        expect(text.trim()).toBe(text);
        expect(text.length).toBeGreaterThan(0);
      }
      for (const text of [e.cue_de, e.cue_en]) {
        expect(text.length, `${e.id}: ${text}`).toBeLessThanOrEqual(40);
        expect(text.trim()).toBe(text);
        expect(text.length).toBeGreaterThan(0);
      }
      expect(e.areas.length).toBeGreaterThanOrEqual(1);
      expect(e.areas.length).toBeLessThanOrEqual(3);
      expect(new Set(e.areas).size).toBe(e.areas.length);
      e.areas.forEach((a) => expect(MOBILITY_AREAS).toContain(a));
    }
  });

  it("orders the seconds and uses reps only for mode reps", () => {
    for (const e of MOBILITY_CATALOG) {
      expect(e.min_s).toBeLessThanOrEqual(e.default_s);
      expect(e.default_s).toBeLessThanOrEqual(e.max_s);
      for (const s of [e.min_s, e.default_s, e.max_s]) {
        expect(Number.isInteger(s)).toBe(true);
        expect(s % 5, `${e.id} seconds on the 5 s grid`).toBe(0);
        expect(s).toBeGreaterThan(0);
      }
      if (e.mode === "reps") {
        expect(e.reps).not.toBeNull();
        expect(e.reps!).toBeGreaterThanOrEqual(4);
        expect(e.reps!).toBeLessThanOrEqual(15);
        expect(Number.isInteger(e.reps)).toBe(true);
      } else expect(e.reps).toBeNull();
    }
  });

  it("covers every area with at least 4 exercises", () => {
    for (const area of MOBILITY_AREAS) {
      const all = MOBILITY_CATALOG.filter((e) => e.areas.includes(area));
      expect(all.length, area).toBeGreaterThanOrEqual(4);
    }
  });

  it("promises no healing in names or cues", () => {
    const forbidden = [
      /heilt/i,
      /heilung/i,
      /verhindert verletzungen/i,
      /therapie/i,
      /diagnose/i,
      /cure/i,
      /prevent injur/i,
      /schmerzfrei/i,
    ];
    for (const e of MOBILITY_CATALOG)
      for (const text of [e.name_de, e.name_en, e.cue_de, e.cue_en])
        forbidden.forEach((word) =>
          expect(text, `${e.id}: ${text}`).not.toMatch(word),
        );
  });

  it("looks up entries by ID and returns null for unknown IDs", () => {
    expect(mobilityExercise("mob_cat_cow")?.name_de).toBe("Katze-Kuh");
    expect(mobilityExercise("mob_unknown")).toBeNull();
    expect(Object.isFrozen(MOBILITY_CATALOG)).toBe(true);
    expect(Object.isFrozen(MOBILITY_CATALOG[0])).toBe(true);
  });
});

describe("intense exercises for mobility sessions (Kevin, 05.12.2026)", () => {
  it("names only catalog exercises, the five of mob-3 included", () => {
    const ids = new Set(MOBILITY_CATALOG.map((e) => e.id as string));
    for (const id of MOBILITY_INTENSE_IDS) expect(ids.has(id), id).toBe(true);
    for (const id of [
      "mob_cossack_squat",
      "mob_shin_box",
      "mob_hip_flexor_pails",
      "mob_pigeon_pails",
      "mob_pancake",
    ])
      expect(MOBILITY_INTENSE_IDS.has(id), id).toBe(true);
  });
});
