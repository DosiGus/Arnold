import { readFileSync } from "node:fs";
import { describe, expect, test } from "vitest";
import * as constants from "../src/analytics/planner/constants";
import { EXERCISE_TRAIT_ROWS } from "../src/analytics/planner/exercise-traits-data";
import {
  TRAIT_TABLE_SIZE,
  traitsOf,
} from "../src/analytics/planner/exercise-traits";
import type { PlannerExercise } from "../src/analytics/planner/types";
import { BODY_AREAS, BODY_AREA_LABEL } from "../src/shared/onboarding-contract";
import {
  STARTER_EXERCISES,
  type StarterExercise,
} from "../src/shared/exercise-starter-catalog";
import { PROTECTED_AREA_TO_MOBILITY } from "../src/server/plan/mobility-validation";

/** One row of E3-uebungsmerkmale.json (old vocabulary). */
interface SourceRow {
  exercise_id: string;
  pattern: string;
  leg_damage: string;
  area_load: Record<string, string>;
  core_type: string | null;
  runner_slot_types: number[];
  hold_s: number | null;
  plyo_contact_class: string | null;
  plyo_contacts_per_rep: number | null;
  delt_head: string | null;
  push_angle: string | null;
  main_ok: boolean;
}

const SOURCE: SourceRow[] = JSON.parse(
  readFileSync(
    new URL("./fixtures/exercise-traits-source.json", import.meta.url),
    "utf8",
  ),
);
const ROW_BY_ID = new Map(
  EXERCISE_TRAIT_ROWS.map((row) => [row.exercise_id, row]),
);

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

const own = (patch: Partial<PlannerExercise>): PlannerExercise => ({
  exercise_id: "own-1",
  name_de: "Eigene Übung",
  status: "active",
  family_key: "own",
  muscle_group: "chest",
  primary_muscles: [],
  secondary_muscles: [],
  mechanic: "compound",
  kind: "strength",
  level: null,
  needs: [],
  default_execution_mode: "bilateral_simultaneous",
  ...patch,
});

/** F32/F72 anchors of E3 2.5 per area, plus four structural twins confirmed in W8-01 (reviewed = true only here). */
const EXPECTED_REVIEWED: Record<string, string[]> = {
  elbow: [
    "bench-dips",
    "chest-dips",
    "close-grip-push-up",
    "dips",
    "lying-dumbbell-triceps-extension",
    "skull-crusher",
  ],
  hip: [
    "barbell-lunge",
    "dumbbell-curtsy-lunge",
    "dumbbell-lateral-lunge",
    "dumbbell-lunge",
    "dumbbell-walking-lunge",
    "front-squat",
    "kettlebell-front-rack-lunge",
    "lateral-lunge",
    "lunge",
    "reverse-lunge",
    "squat",
    "sumo-deadlift",
    "zercher-squat",
  ],
  knee: [
    "barbell-lunge",
    "bounding",
    "box-jump",
    "box-squat",
    "depth-jump",
    "dumbbell-curtsy-lunge",
    "dumbbell-lateral-lunge",
    "dumbbell-lunge",
    "dumbbell-walking-lunge",
    "front-squat",
    "hurdle-hop",
    "jump-squat",
    "jump-squat-weighted",
    "kettlebell-front-rack-lunge",
    "knee-tuck-jump",
    "lateral-bound",
    "lateral-box-jump",
    "lateral-lunge",
    "leg-extension",
    "lunge",
    "pistol-squat",
    "pogo-hops",
    "reverse-lunge",
    "single-leg-extension",
    "single-leg-hop",
    "single-leg-pogo-hops",
    "split-jump",
    "squat",
    "standing-long-jump",
    "zercher-squat",
  ],
  lower_back: [
    "barbell-row",
    "box-squat",
    "deadlift",
    "dumbbell-deadlift",
    "dumbbell-romanian-deadlift",
    "front-squat",
    "good-morning",
    "pendlay-row",
    "rack-pull",
    "reverse-grip-barbell-row",
    "romanian-deadlift",
    "squat",
    "sumo-deadlift",
    "t-bar-row",
    "trap-bar-deadlift",
    "zercher-squat",
  ],
  neck: ["barbell-shrug"],
  shoulder: [
    "bench-dips",
    "bench-press",
    "chest-dips",
    "decline-bench-press",
    "dip-support-hold",
    "dips",
    "dumbbell-upright-row",
    "handstand-push-up",
    "incline-bench-press",
    "negative-dip",
    "overhead-press",
    "push-press",
    "seated-barbell-press",
    "upright-row",
  ],
  wrist: [
    "archer-push-up",
    "decline-push-up",
    "front-squat",
    "handstand-push-up",
    "plyo-push-up",
  ],
};

/** The rows of the source; catalog 7 added rows the source never had. */
const SOURCE_IDS = new Set(SOURCE.map((s) => s.exercise_id));
const SOURCE_ROWS = EXERCISE_TRAIT_ROWS.filter((r) =>
  SOURCE_IDS.has(r.exercise_id),
);

const OLD_WORDS = [
  "other",
  "arms",
  "delts",
  "lateral",
  "rotator",
  "narrow",
  "dip",
];

describe("trait table: catalog link (I-23, AB-55)", () => {
  test("every one of the 388 catalog exercises has exactly one row, and no other row exists", () => {
    expect(STARTER_EXERCISES).toHaveLength(388);
    expect(EXERCISE_TRAIT_ROWS).toHaveLength(388);
    expect(TRAIT_TABLE_SIZE).toBe(388);
    expect(new Set(EXERCISE_TRAIT_ROWS.map((r) => r.exercise_id))).toEqual(
      new Set(STARTER_EXERCISES.map((e) => e.exercise_id)),
    );
    expect(SOURCE).toHaveLength(320);
  });

  test("all values come from the vocabulary of E6 4.9 (AB-55)", () => {
    const core = [
      "flexion",
      "anti_extension",
      "anti_rotation",
      "lateral",
      "posterior",
    ];
    for (const row of EXERCISE_TRAIT_ROWS) {
      expect(constants.PATTERNS).toContain(row.pattern);
      expect(constants.LEG_DAMAGE).toContain(row.leg_damage);
      if (row.delt_head) expect(constants.DELT_HEADS).toContain(row.delt_head);
      if (row.push_angle)
        expect(constants.PUSH_ANGLES).toContain(row.push_angle);
      if (row.core_type) expect(core).toContain(row.core_type);
      for (const [area, load] of Object.entries(row.area_load)) {
        expect(constants.BODY_AREAS).toContain(area);
        expect(["medium", "high"]).toContain(load.level);
      }
      for (const type of row.runner_slot_types)
        expect([1, 2, 3, 4, 5, 6]).toContain(type);
      if (row.plyo)
        expect(["low", "high", "drop"]).toContain(row.plyo.contact_class);
    }
  });

  test("no old word of the source survives (other, arms, delts, lateral, rotator, narrow, dip)", () => {
    // `arms` stays a valid isolation_group; the old words are checked per field.
    const used = EXERCISE_TRAIT_ROWS.flatMap((r) => [
      r.pattern,
      r.delt_head,
      r.push_angle,
    ]);
    for (const word of OLD_WORDS) expect(used, word).not.toContain(word);
  });
});

/**
 * Owner decision 09.12.2026 (K2): with a spared area only high load is
 * excluded, so squat, lunge, split squat, Nordic curl and thruster variants
 * that the source rated medium count as high for the knee (and the lunge
 * variants for the hip). Terminal knee extension had no entry; it is a
 * rehab exercise with little load: medium. All unreviewed.
 */
const OWNER_AREA_LOAD_2026_12_09: Record<string, Record<string, string>> = {
  ...Object.fromEntries(
    [
      "goblet-squat",
      "dumbbell-squat",
      "bodyweight-squat",
      "hack-squat",
      "kettlebell-goblet-squat",
      "goblet-squat-kettlebell",
      "dumbbell-sumo-squat",
      "landmine-squat",
      "band-squat",
      "split-squat",
      "bodyweight-reverse-lunge",
      "bodyweight-bulgarian-split-squat",
      "nordic-curl",
      "band-assisted-nordic-curl",
      "kettlebell-thruster",
    ].map((id) => [id, { knee: "high" }]),
  ),
  // A rehab exercise with little load: stays allowed, marked as medium.
  "terminal-knee-extension": { knee: "medium" },
};
for (const id of [
  "split-squat",
  "bodyweight-reverse-lunge",
  "bodyweight-bulgarian-split-squat",
])
  OWNER_AREA_LOAD_2026_12_09[id] = {
    ...OWNER_AREA_LOAD_2026_12_09[id],
    hip: "high",
  };

/**
 * Tester finding 5 (round 2, 09.12.2026): Hip Thrust and "Brustdrücken mit
 * Band" carried no load for the spared lower back / shoulder, so the card
 * gave no hint. Review of all push, pull, hip and trunk exercises for
 * shoulder, lower back, elbow, wrist and neck: an exercise the source left
 * untagged that clearly loads the area is `medium` (stays allowed, marked in
 * the card; nothing is excluded, `high` is untouched). All unreviewed.
 *  - shoulder: pressing incl. band and incline/knee push-ups, flys, vertical
 *    pulls and hangs (arm overhead, hanging weight), lateral and Y raises,
 *    overhead triceps work, weight-bearing trunk work on straight arms,
 *    medicine-ball chest pass and slam.
 *  - lower back: loaded squats and lunges (axial), hip thrusts and loaded
 *    bridges (lumbar extension at lockout), pull-throughs, leg raises, ab
 *    wheel, loaded rotation and side bends, carries, standing presses,
 *    bent-over raises and kickbacks.
 *  - elbow: biceps curls and triceps pushdowns/kickbacks (tendon load), pull-up.
 *  - wrist: loaded dumbbell/smith/floor presses (like the barbell presses).
 *  - neck: crunch family (head and neck flexion), pike push-ups, superman hold.
 */
const OWNER_AREA_LOAD_R2: Record<string, string[]> = {
  // 25.12.2026: like the leg press on two legs.
  hip: ["single-leg-leg-press"],
  shoulder: [
    "incline-push-up",
    "band-chest-press",
    "knee-push-up",
    "band-shoulder-press",
    "pec-deck",
    "cable-crossover",
    "low-cable-crossover",
    "cable-fly-mid",
    "lat-pulldown",
    "close-grip-lat-pulldown",
    "underhand-lat-pulldown",
    "neutral-grip-lat-pulldown",
    "band-lat-pulldown",
    "straight-arm-pulldown",
    "assisted-pull-up-machine",
    "band-assisted-pull-up",
    "negative-pull-up",
    "flexed-arm-hang",
    "dead-hang",
    "scapular-pull-up",
    "hanging-leg-raise",
    "hanging-knee-raise",
    "lateral-raise",
    "cable-lateral-raise",
    "band-lateral-raise",
    "lateral-raise-machine",
    "dumbbell-y-raise",
    "overhead-cable-extension",
    "dumbbell-triceps-extension",
    "band-overhead-triceps-extension",
    "plank-shoulder-tap",
    "mountain-climber",
    "bear-hold",
    "stir-the-pot",
    "ab-wheel",
    "reverse-plank",
    "l-sit",
    "medicine-ball-chest-pass",
    "medicine-ball-slam",
  ],
  lower_back: [
    "goblet-squat",
    "dumbbell-squat",
    "kettlebell-goblet-squat",
    "goblet-squat-kettlebell",
    "dumbbell-sumo-squat",
    "reverse-lunge",
    "bulgarian-split-squat",
    "dumbbell-split-squat",
    "dumbbell-walking-lunge",
    "dumbbell-lateral-lunge",
    "dumbbell-curtsy-lunge",
    "kettlebell-front-rack-lunge",
    "step-up",
    "hip-thrust",
    "barbell-glute-bridge",
    "dumbbell-hip-thrust",
    "hip-thrust-machine",
    "single-leg-hip-thrust",
    "single-leg-dumbbell-hip-thrust",
    "cable-pull-through",
    "band-pull-through",
    "lying-leg-raise",
    "ab-wheel",
    "cable-wood-chop",
    "dumbbell-wood-chop",
    "landmine-rotation",
    "dumbbell-side-bend",
    "suitcase-carry",
    "kettlebell-suitcase-carry",
    "kettlebell-rack-carry",
    "kettlebell-farmer-carry",
    "dumbbell-farmer-carry",
    "kettlebell-overhead-carry",
    "dumbbell-shoulder-press",
    "arnold-press",
    "one-arm-dumbbell-press",
    "kettlebell-press",
    "kettlebell-one-arm-press",
    "landmine-press",
    "dumbbell-z-press",
    "band-shoulder-press",
    "rear-delt-raise",
    "triceps-kickback",
  ],
  elbow: [
    "dumbbell-curl",
    "hammer-curl",
    "incline-dumbbell-curl",
    "concentration-curl",
    "cable-curl",
    "cable-hammer-curl",
    "machine-curl",
    "band-curl",
    "triceps-pushdown",
    "rope-pushdown",
    "triceps-kickback",
    "machine-triceps-extension",
    "band-triceps-pushdown",
    "pull-up",
  ],
  wrist: [
    // 25.12.2026: rests on the hand.
    "bird-dog",
    "dumbbell-shoulder-press",
    "seated-dumbbell-press",
    "arnold-press",
    "one-arm-dumbbell-press",
    "dumbbell-bench-press",
    "incline-dumbbell-press",
    "floor-press",
    "dumbbell-floor-press",
    "kettlebell-floor-press",
    "smith-bench-press",
    "smith-incline-bench-press",
  ],
  neck: [
    "crunch",
    "sit-up",
    "bicycle-crunch",
    "cable-crunch",
    "ab-crunch-machine",
    "superman-hold",
    "pike-push-up",
    "elevated-pike-push-up",
  ],
};
const R2_BY_ID: Record<string, Record<string, string>> = {};
for (const [area, ids] of Object.entries(OWNER_AREA_LOAD_R2))
  for (const id of ids) (R2_BY_ID[id] ??= {})[area] = "medium";

describe("trait table equals the source after re-keying (Handbuch 6.2)", () => {
  const upperOther = new Set([
    "dumbbell-fly",
    "incline-dumbbell-fly",
    "dumbbell-pullover",
    "pec-deck",
    "cable-crossover",
    "low-cable-crossover",
    "cable-fly-mid",
    "straight-arm-pulldown",
    "barbell-shrug",
    "dumbbell-shrug",
    "scapular-pull-up",
    "scapular-push-up",
  ]);
  const lowerOther = new Set([
    "adductor-machine",
    "abductor-machine",
    "monster-walk",
    "tibialis-raise",
    "banded-dorsiflexion",
    "copenhagen-plank-short",
    "copenhagen-plank-long",
    "copenhagen-adduction",
    "side-lying-hip-adduction",
    "cable-hip-adduction",
    "adductor-squeeze",
    "side-plank-hip-abduction",
    "side-lying-hip-abduction",
    "clamshell",
    "hip-hike",
    "standing-band-hip-abduction",
    "cable-hip-abduction",
  ]);
  const expectedPattern = (s: SourceRow) => {
    if (s.pattern === "arms" || s.pattern === "delts") return "isolation_upper";
    if (s.pattern !== "other") return s.pattern;
    if (upperOther.has(s.exercise_id)) return "isolation_upper";
    if (lowerOther.has(s.exercise_id)) return "isolation_lower";
    if (s.exercise_id.startsWith("back-extension")) return "hip_extension";
    if (s.exercise_id === "superman-hold") return "core";
    throw new Error(`unmapped ${s.exercise_id}`);
  };

  test("L-02: the 32 `other` rows are re-keyed per Handbuch 6.2 (12 + 17 + 2 + 1)", () => {
    const others = SOURCE.filter((s) => s.pattern === "other");
    expect(others).toHaveLength(32);
    expect(upperOther.size + lowerOther.size + 3).toBe(32);
  });

  test("every row matches the source field by field", () => {
    for (const s of SOURCE) {
      const row = ROW_BY_ID.get(s.exercise_id)!;
      expect(row.pattern, s.exercise_id).toBe(expectedPattern(s));
      expect(row.leg_damage, s.exercise_id).toBe(s.leg_damage);
      expect(row.core_type, s.exercise_id).toBe(
        s.exercise_id === "superman-hold" ? "posterior" : s.core_type,
      );
      expect(row.runner_slot_types, s.exercise_id).toEqual(s.runner_slot_types);
      expect(row.hold_s, s.exercise_id).toBe(s.hold_s);
      expect(row.main_ok, s.exercise_id).toBe(s.main_ok);
      expect(
        Object.fromEntries(
          Object.entries(row.area_load).map(([a, v]) => [a, v.level]),
        ),
        s.exercise_id,
      ).toEqual({
        ...s.area_load,
        ...R2_BY_ID[s.exercise_id],
        ...OWNER_AREA_LOAD_2026_12_09[s.exercise_id],
      });
      expect(row.plyo, s.exercise_id).toEqual(
        s.plyo_contact_class
          ? {
              contact_class: s.plyo_contact_class,
              contacts_per_rep: s.plyo_contacts_per_rep,
            }
          : null,
      );
    }
  });

  test("L-03/E3-8: delt_head lateral → side, external rotations → null", () => {
    for (const s of SOURCE) {
      const row = ROW_BY_ID.get(s.exercise_id)!;
      const expected =
        s.delt_head === "lateral"
          ? "side"
          : s.delt_head === "rotator"
            ? null
            : s.delt_head;
      expect(row.delt_head, s.exercise_id).toBe(expected);
    }
    expect(SOURCE.filter((s) => s.delt_head === "rotator")).toHaveLength(3);
    expect(ROW_BY_ID.get("cable-external-rotation")).toMatchObject({
      delt_head: null,
      pattern: "isolation_upper",
    });
  });

  test("L-04: narrow → flat, dip → decline, vertical for every push_vertical row", () => {
    for (const s of SOURCE) {
      const row = ROW_BY_ID.get(s.exercise_id)!;
      const expected =
        s.pattern === "push_vertical"
          ? "vertical"
          : s.push_angle === "narrow"
            ? "flat"
            : s.push_angle === "dip"
              ? "decline"
              : s.push_angle;
      expect(row.push_angle, s.exercise_id).toBe(expected);
    }
    for (const id of [
      "chest-dips",
      "dips",
      "bench-dips",
      "dip-machine",
      "dip-support-hold",
      "negative-dip",
      "band-assisted-dip",
    ])
      expect(ROW_BY_ID.get(id)!.push_angle, id).toBe("decline");
    for (const id of [
      "close-grip-bench-press",
      "close-grip-push-up",
      "archer-push-up",
    ])
      expect(ROW_BY_ID.get(id)!.push_angle, id).toBe("flat");
  });

  test("counts of Handbuch 6.2: patterns, leg_damage, area_load, hold_s, main_ok", () => {
    const count = (values: string[]) => {
      const out: Record<string, number> = {};
      for (const v of values) out[v] = (out[v] ?? 0) + 1;
      return out;
    };
    expect(count(SOURCE_ROWS.map((r) => r.pattern))).toEqual({
      isolation_upper: 57,
      squat: 41,
      core: 37,
      push_horizontal: 29,
      hip_extension: 18,
      plyo: 18,
      pull_horizontal: 17,
      isolation_lower: 17,
      push_vertical: 16,
      hinge: 14,
      power: 14,
      pull_vertical: 13,
      calves: 12,
      knee_flexion: 7,
      carry: 6,
      knee_extension: 4,
    });
    // E3 2.4 and Handbuch 5.4 name none 167, low 61, medium 40, high 52.
    expect(count(SOURCE_ROWS.map((r) => r.leg_damage))).toEqual({
      none: 167,
      low: 61,
      medium: 40,
      high: 52,
    });
    expect(
      SOURCE_ROWS.filter((r) => Object.keys(r.area_load).length > 0),
    ).toHaveLength(259); // Bird dog (25.12.2026), 201 in the source, terminal-knee-extension (09.12.2026) and 56 from the review of round 2
    expect(SOURCE_ROWS.filter((r) => r.hold_s !== null)).toHaveLength(25);
    expect(SOURCE_ROWS.filter((r) => r.main_ok)).toHaveLength(133);
  });

  test("E5 W1-4: pattern is explicit for all 320 and independent of family_key", () => {
    const familyOf = new Map(
      STARTER_EXERCISES.map((e) => [e.exercise_id, e.family_key]),
    );
    expect(familyOf.get("plank")).toBe("stability");
    expect(familyOf.get("side-plank")).toBe("stability");
    for (const row of EXERCISE_TRAIT_ROWS) expect(row.pattern).toBeTruthy();
    // dips are push_horizontal, pull-through is hip_extension (E6 E3-1)
    expect(ROW_BY_ID.get("dips")!.pattern).toBe("push_horizontal");
    expect(ROW_BY_ID.get("cable-pull-through")!.pattern).toBe("hip_extension");
    expect(ROW_BY_ID.get("superman-hold")).toMatchObject({
      pattern: "core",
      core_type: "posterior",
    });
  });
});

describe("hold, measure, setup, isolation_group", () => {
  const catalogTraits = STARTER_EXERCISES.map((e) =>
    traitsOf(plannerExercise(e)),
  );

  test("measure is seconds exactly when hold_s is set", () => {
    for (const t of catalogTraits)
      expect(t.measure === "seconds", t.exercise_id).toBe(t.hold_s !== null);
    expect(catalogTraits.filter((t) => t.measure === "seconds")).toHaveLength(
      26, // RKC plank came with catalog 7
    );
  });

  test("long_setup is true exactly for barbell exercises; unilateral and compound follow the catalog", () => {
    for (const e of STARTER_EXERCISES) {
      const t = traitsOf(plannerExercise(e));
      expect(t.long_setup, e.exercise_id).toBe(e.needs.includes("barbell"));
      expect(t.unilateral, e.exercise_id).toBe(
        e.execution_mode !== "bilateral_simultaneous",
      );
      expect(t.compound, e.exercise_id).toBe(e.mechanic === "compound");
      expect(t.derived).toBe(false);
    }
    expect(
      traitsOf(
        plannerExercise(
          STARTER_EXERCISES.find((e) => e.exercise_id === "squat")!,
        ),
      ).long_setup,
    ).toBe(true);
    expect(
      traitsOf(
        plannerExercise(
          STARTER_EXERCISES.find((e) => e.exercise_id === "dumbbell-curl")!,
        ),
      ).long_setup,
    ).toBe(false);
  });

  test("isolation_group is set exactly for isolation_upper rows, by the rule of Handbuch 4.2", () => {
    const byId = new Map(STARTER_EXERCISES.map((e) => [e.exercise_id, e]));
    for (const row of EXERCISE_TRAIT_ROWS) {
      if (row.pattern !== "isolation_upper") {
        expect(row.isolation_group, row.exercise_id).toBeNull();
        continue;
      }
      const primary = byId.get(row.exercise_id)!
        .primary_muscles as readonly string[];
      const expected =
        primary.includes("shoulders") && row.exercise_id !== "scapular-push-up"
          ? "shoulder"
          : primary.some((m) => ["biceps", "triceps", "forearms"].includes(m))
            ? "arms"
            : "chest_back";
      expect(row.isolation_group, row.exercise_id).toBe(expected);
    }
    expect(ROW_BY_ID.get("scapular-push-up")!.isolation_group).not.toBe(
      "shoulder",
    );
    expect(ROW_BY_ID.get("dumbbell-curl")!.isolation_group).toBe("arms");
    expect(ROW_BY_ID.get("pec-deck")!.isolation_group).toBe("chest_back");
  });

  test("main_ok follows AB-09 for every catalog row", () => {
    const notMain = [
      "carry",
      "core",
      "calves",
      "plyo",
      "power",
      "isolation_upper",
      "isolation_lower",
    ];
    const byId = new Map(STARTER_EXERCISES.map((e) => [e.exercise_id, e]));
    for (const row of EXERCISE_TRAIT_ROWS) {
      const e = byId.get(row.exercise_id)!;
      const rule =
        e.mechanic === "compound" &&
        row.hold_s === null &&
        e.kind === "strength" &&
        !notMain.includes(row.pattern);
      expect(row.main_ok, row.exercise_id).toBe(rule);
    }
  });
});

describe("reviewed (E3-10, G-17)", () => {
  test("reviewed is true exactly for the F32/F72 anchors, never for ankle", () => {
    const actual: Record<string, string[]> = {};
    for (const row of EXERCISE_TRAIT_ROWS)
      for (const [area, load] of Object.entries(row.area_load))
        if (load.reviewed) (actual[area] ??= []).push(row.exercise_id);
    for (const ids of Object.values(actual)) ids.sort();
    expect(actual).toEqual(EXPECTED_REVIEWED);
    expect(actual.ankle).toBeUndefined();
  });

  test("every reviewed entry is high; ankle has values and all are unreviewed", () => {
    for (const row of EXERCISE_TRAIT_ROWS)
      for (const load of Object.values(row.area_load))
        if (load.reviewed) expect(load.level).toBe("high");
    const ankle = EXERCISE_TRAIT_ROWS.filter((r) => r.area_load.ankle);
    expect(ankle).toHaveLength(26); // 4 of them from catalog 7
    for (const row of ankle) expect(row.area_load.ankle!.reviewed).toBe(false);
  });

  test("G-17 ankle starter values: high for landing jumps and pogo, medium for pistol", () => {
    expect(ROW_BY_ID.get("box-jump")!.area_load.ankle).toEqual({
      level: "high",
      reviewed: false,
    });
    expect(ROW_BY_ID.get("pogo-hops")!.area_load.ankle).toEqual({
      level: "high",
      reviewed: false,
    });
    expect(ROW_BY_ID.get("pistol-squat")!.area_load.ankle).toEqual({
      level: "medium",
      reviewed: false,
    });
  });
});

describe("traitsOf for own exercises (Handbuch 4.10 Nr. 6, L-01, AB-01)", () => {
  test("without a leg muscle in primary_muscles: none", () => {
    const t = traitsOf(
      own({
        primary_muscles: ["chest"],
        family_key: "press",
        muscle_group: "chest",
      }),
    );
    expect(t).toMatchObject({
      leg_damage: "none",
      derived: true,
      pattern: "push_horizontal",
      main_ok: true,
    });
    expect(t.area_load).toEqual({});
    expect(t.measure).toBe("reps");
  });

  test("with a leg muscle in primary_muscles: high", () => {
    const t = traitsOf(
      own({
        primary_muscles: ["quads"],
        family_key: "squat",
        muscle_group: "legs",
      }),
    );
    expect(t).toMatchObject({
      leg_damage: "high",
      derived: true,
      pattern: "squat",
    });
  });

  test("without any muscle information: high with derived (unknown is not 0)", () => {
    const t = traitsOf(own({ primary_muscles: [] }));
    expect(t).toMatchObject({ leg_damage: "high", derived: true });
  });

  test("kind other than strength is high even without a leg muscle", () => {
    const t = traitsOf(own({ primary_muscles: ["chest"], kind: "plyometric" }));
    expect(t).toMatchObject({
      leg_damage: "high",
      pattern: "plyo",
      main_ok: false,
    });
  });

  test("own upper-body isolation gets an isolation_group, own vertical press gets angle vertical", () => {
    expect(
      traitsOf(
        own({
          primary_muscles: ["biceps"],
          mechanic: "isolation",
          family_key: "curl",
          muscle_group: "arms",
        }),
      ),
    ).toMatchObject({
      pattern: "isolation_upper",
      isolation_group: "arms",
      main_ok: false,
    });
    expect(
      traitsOf(
        own({
          primary_muscles: ["shoulders"],
          family_key: "press",
          muscle_group: "shoulders",
        }),
      ),
    ).toMatchObject({ pattern: "push_vertical", push_angle: "vertical" });
  });

  test("a catalog exercise is never derived, own execution mode and barbell are read from the exercise", () => {
    const t = traitsOf(
      own({
        needs: ["barbell"],
        default_execution_mode: "alternating",
        primary_muscles: ["lats"],
        muscle_group: "back",
      }),
    );
    expect(t).toMatchObject({
      long_setup: true,
      unilateral: true,
      compound: true,
    });
  });
});

describe("body area ankle (G-17, E3-9, OR-10, OR-18)", () => {
  test("OR-10: planner BODY_AREAS equals the contract BODY_AREAS and ends on ankle", () => {
    expect([...constants.BODY_AREAS]).toEqual([...BODY_AREAS]);
    expect(BODY_AREAS.at(-1)).toBe("ankle");
  });

  test("ankle has a label for the brief text", () => {
    expect(BODY_AREA_LABEL.ankle).toBe("Sprunggelenk");
    for (const area of BODY_AREAS) expect(BODY_AREA_LABEL[area]).toBeTruthy();
  });

  test("OR-18: a protected ankle reaches the mobility check as calves_ankles", () => {
    expect(PROTECTED_AREA_TO_MOBILITY.ankle).toBe("calves_ankles");
  });
});
