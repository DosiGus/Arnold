/**
 * The data behind the start weights (`start-load.ts`): per catalog exercise,
 * the weight for 10 clean repetitions of an intermediate man of 80 kg, as a
 * fraction of body weight, in the exercise's own load basis (total, per
 * dumbbell or kettlebell, or the machine display).
 *
 * Twenty-two exercises carry their own figure (`BASE`). Every other exercise
 * is a fixed proportion of one of them (`DERIVED`): "a front squat is 0.8 of
 * a back squat". It follows that exercise's group, so a weight the user named
 * for an anchor lift reaches it too. Keys are catalog ids, never names.
 *
 * Exercises without external load (bodyweight, bands, optional added weight)
 * are not here on purpose: their weight is unknown, not 0. Checked against
 * the whole catalog in tests/start-load-catalog.test.ts.
 */

/** The anchor groups a named weight carries over within. */
export type AnchorGroup = "push" | "pull" | "legs";
/** Exercises outside every anchor group: estimated from the answers only. */
export type Group = AnchorGroup | "core";

/** Smallest step the equipment allows, and the lightest sensible load. */
export type Equipment = { step: number; min: number };

export const EQUIPMENT = {
  /** Olympic bar: 20 kg empty, 1.25 kg plates a side. */
  barbell: { step: 2.5, min: 20 },
  /** Curl or EZ bar, fixed bars: from 10 kg. */
  lightBar: { step: 2.5, min: 10 },
  dumbbell: { step: 2, min: 2 },
  kettlebell: { step: 4, min: 4 },
  /** Weight stack. */
  machine: { step: 5, min: 5 },
  cable: { step: 2.5, min: 5 },
  /** Cable work for small muscles, from the lightest plate. */
  cableLight: { step: 2.5, min: 2.5 },
  /** Plate-loaded guide (Smith machine). */
  plates: { step: 2.5, min: 5 },
  medicineBall: { step: 1, min: 2 },
} as const satisfies Record<string, Equipment>;
export type EquipmentKind = keyof typeof EQUIPMENT;

export type Row = {
  /** Fraction of body weight for 10 reps, intermediate man of 80 kg. */
  ratio: number;
  group: Group;
  equipment: EquipmentKind;
};

const row = (ratio: number, group: Group, equipment: EquipmentKind): Row => ({
  ratio,
  group,
  equipment,
});

/** Exercises with their own figure. Do not change: plans rely on them. */
export const BASE = {
  "bench-press": row(0.75, "push", "barbell"),
  "dumbbell-bench-press": row(0.28, "push", "dumbbell"),
  "incline-dumbbell-press": row(0.25, "push", "dumbbell"),
  "chest-press-machine": row(0.7, "push", "machine"),
  "overhead-press": row(0.45, "push", "barbell"),
  "dumbbell-shoulder-press": row(0.2, "push", "dumbbell"),
  "lateral-raise": row(0.1, "push", "dumbbell"),
  "triceps-pushdown": row(0.3, "push", "cable"),
  "lat-pulldown": row(0.7, "pull", "machine"),
  "barbell-row": row(0.65, "pull", "barbell"),
  "one-arm-row": row(0.3, "pull", "dumbbell"),
  "seated-cable-row": row(0.65, "pull", "cable"),
  "face-pull": row(0.25, "pull", "cable"),
  "dumbbell-curl": row(0.15, "pull", "dumbbell"),
  deadlift: row(1.1, "legs", "barbell"),
  squat: row(0.9, "legs", "barbell"),
  "goblet-squat": row(0.3, "legs", "dumbbell"),
  "leg-press": row(1.5, "legs", "machine"),
  "leg-curl": row(0.45, "legs", "machine"),
  "leg-extension": row(0.5, "legs", "machine"),
  "romanian-deadlift": row(0.8, "legs", "barbell"),
  "hip-thrust": row(1, "legs", "barbell"),
} as const satisfies Record<string, Row>;
export type BaseId = keyof typeof BASE;

export type Derived = {
  /** The exercise it is a proportion of. */
  of: BaseId;
  /** Its weight for 10 as a fraction of that exercise's weight for 10. */
  factor: number;
  equipment: EquipmentKind;
  /** The group, when it is not the reference's. */
  group?: Group;
};

const of = (
  base: BaseId,
  factor: number,
  equipment: EquipmentKind,
  group?: Group,
): Derived =>
  group
    ? { of: base, factor, equipment, group }
    : { of: base, factor, equipment };

/**
 * Exercises without a figure of their own: a share of their reference, in
 * their own load basis. Per dumbbell against per dumbbell, total against
 * total; a share below 1 for a variant that is clearly harder, never above
 * 1.05 so that a variant does not start heavier than its known form.
 */
export const DERIVED: Record<string, Derived> = {
  // Chest
  "incline-bench-press": of("bench-press", 0.85, "barbell"),
  "decline-bench-press": of("bench-press", 0.95, "barbell"),
  "close-grip-bench-press": of("bench-press", 0.85, "barbell"),
  "floor-press": of("bench-press", 0.85, "barbell"),
  "smith-bench-press": of("bench-press", 0.85, "plates"),
  "dumbbell-floor-press": of("dumbbell-bench-press", 0.9, "dumbbell"),
  "dumbbell-fly": of("dumbbell-bench-press", 0.45, "dumbbell"),
  "incline-dumbbell-fly": of("dumbbell-bench-press", 0.4, "dumbbell"),
  // One dumbbell held in both hands.
  "dumbbell-pullover": of("dumbbell-bench-press", 0.75, "dumbbell"),
  "incline-chest-press-machine": of("chest-press-machine", 0.85, "machine"),
  "pec-deck": of("chest-press-machine", 0.6, "machine"),
  // Per side.
  "cable-crossover": of("chest-press-machine", 0.2, "cableLight"),
  "low-cable-crossover": of("chest-press-machine", 0.17, "cableLight"),

  // Shoulders, pressing and raising
  "seated-barbell-press": of("overhead-press", 0.95, "barbell"),
  "push-press": of("overhead-press", 1.05, "barbell"),
  "machine-shoulder-press": of("overhead-press", 1, "machine"),
  "seated-dumbbell-press": of("dumbbell-shoulder-press", 1, "dumbbell"),
  "arnold-press": of("dumbbell-shoulder-press", 0.85, "dumbbell"),
  "one-arm-dumbbell-press": of("dumbbell-shoulder-press", 0.9, "dumbbell"),
  "kettlebell-press": of("dumbbell-shoulder-press", 0.9, "kettlebell"),
  "front-raise": of("lateral-raise", 0.9, "dumbbell"),
  "rear-delt-raise": of("lateral-raise", 0.8, "dumbbell"),
  "cable-lateral-raise": of("lateral-raise", 0.7, "cableLight"),
  // The press limits the lift.
  "clean-and-press": of("overhead-press", 0.95, "barbell"),

  // Shoulders, pulling
  "reverse-fly-machine": of("face-pull", 1.2, "machine"),
  "cable-rear-delt-fly": of("face-pull", 0.25, "cableLight"),
  "cable-external-rotation": of("face-pull", 0.2, "cableLight"),
  "upright-row": of("barbell-row", 0.5, "lightBar"),
  "dumbbell-upright-row": of("one-arm-row", 0.4, "dumbbell"),

  // Triceps
  "rope-pushdown": of("triceps-pushdown", 0.85, "cable"),
  "overhead-cable-extension": of("triceps-pushdown", 0.8, "cable"),
  "machine-triceps-extension": of("triceps-pushdown", 1, "machine"),
  "skull-crusher": of("triceps-pushdown", 0.9, "lightBar"),
  // One dumbbell held in both hands.
  "dumbbell-triceps-extension": of("triceps-pushdown", 0.6, "dumbbell"),
  "lying-dumbbell-triceps-extension": of("triceps-pushdown", 0.3, "dumbbell"),
  "triceps-kickback": of("triceps-pushdown", 0.2, "dumbbell"),
  "dip-machine": of("chest-press-machine", 0.8, "machine"),

  // Biceps and forearms
  "barbell-curl": of("dumbbell-curl", 1.8, "lightBar"),
  "ez-bar-curl": of("dumbbell-curl", 1.7, "lightBar"),
  "preacher-curl": of("dumbbell-curl", 1.5, "lightBar"),
  "reverse-curl": of("dumbbell-curl", 1.3, "lightBar"),
  "wrist-curl": of("dumbbell-curl", 1.2, "lightBar"),
  "hammer-curl": of("dumbbell-curl", 1, "dumbbell"),
  "incline-dumbbell-curl": of("dumbbell-curl", 0.8, "dumbbell"),
  "concentration-curl": of("dumbbell-curl", 0.8, "dumbbell"),
  "cable-curl": of("dumbbell-curl", 1.6, "cable"),
  "cable-hammer-curl": of("dumbbell-curl", 1.6, "cable"),
  "machine-curl": of("dumbbell-curl", 1.6, "machine"),

  // Back
  "close-grip-lat-pulldown": of("lat-pulldown", 1, "machine"),
  "underhand-lat-pulldown": of("lat-pulldown", 1, "machine"),
  "straight-arm-pulldown": of("lat-pulldown", 0.4, "cable"),
  "reverse-grip-barbell-row": of("barbell-row", 0.95, "barbell"),
  "t-bar-row": of("barbell-row", 0.8, "barbell"),
  "dumbbell-row": of("one-arm-row", 0.8, "dumbbell"),
  "chest-supported-dumbbell-row": of("one-arm-row", 0.7, "dumbbell"),
  "kettlebell-row": of("one-arm-row", 1, "kettlebell"),
  "one-arm-cable-row": of("seated-cable-row", 0.45, "cable"),
  "machine-row": of("seated-cable-row", 1, "machine"),
  "machine-high-row": of("seated-cable-row", 0.9, "machine"),

  // Hinge and shrug: follow the deadlift
  "sumo-deadlift": of("deadlift", 0.95, "barbell"),
  "rack-pull": of("deadlift", 1, "barbell"),
  "trap-bar-deadlift": of("deadlift", 1, "barbell"),
  "barbell-shrug": of("deadlift", 0.7, "barbell"),
  "dumbbell-shrug": of("deadlift", 0.25, "dumbbell"),
  "good-morning": of("romanian-deadlift", 0.5, "barbell"),
  "dumbbell-romanian-deadlift": of("romanian-deadlift", 0.3, "dumbbell"),
  // One kettlebell, total.
  "single-leg-deadlift": of("romanian-deadlift", 0.3, "kettlebell"),
  "kettlebell-swing": of("romanian-deadlift", 0.3, "kettlebell"),
  "cable-pull-through": of("romanian-deadlift", 0.45, "cable"),

  // Olympic lifts: technique limits them, so well below the deadlift.
  "power-clean": of("deadlift", 0.5, "barbell"),
  "hang-clean": of("deadlift", 0.5, "barbell"),
  "power-snatch": of("deadlift", 0.4, "barbell"),
  "clean-pull": of("deadlift", 0.7, "barbell"),
  "dumbbell-clean": of("goblet-squat", 0.5, "dumbbell"),
  "kettlebell-clean": of("goblet-squat", 0.6, "kettlebell"),
  "kettlebell-snatch": of("goblet-squat", 0.5, "kettlebell"),

  // Squat and lunge
  "front-squat": of("squat", 0.8, "barbell"),
  "box-squat": of("squat", 0.9, "barbell"),
  "smith-squat": of("squat", 0.9, "plates"),
  "barbell-lunge": of("squat", 0.45, "barbell"),
  "jump-squat-weighted": of("squat", 0.3, "barbell"),
  "hack-squat": of("leg-press", 0.55, "machine"),
  "dumbbell-squat": of("goblet-squat", 0.75, "dumbbell"),
  "kettlebell-goblet-squat": of("goblet-squat", 0.55, "kettlebell"),
  "kettlebell-thruster": of("goblet-squat", 0.4, "kettlebell"),
  "dumbbell-lunge": of("goblet-squat", 0.55, "dumbbell"),
  "reverse-lunge": of("goblet-squat", 0.55, "dumbbell"),
  "bulgarian-split-squat": of("goblet-squat", 0.55, "dumbbell"),
  "step-up": of("goblet-squat", 0.5, "dumbbell"),

  // Leg machines, calves, hips
  "seated-leg-curl": of("leg-curl", 1, "machine"),
  "standing-calf-raise-machine": of("leg-press", 0.5, "machine"),
  "seated-calf-raise": of("leg-press", 0.3, "machine"),
  "calf-press": of("leg-press", 0.6, "machine"),
  "adductor-machine": of("leg-extension", 0.9, "machine"),
  "abductor-machine": of("leg-extension", 0.9, "machine"),
  "barbell-glute-bridge": of("hip-thrust", 0.9, "barbell"),
  // Per leg.
  "cable-kickback": of("hip-thrust", 0.12, "cableLight"),

  // Catalog 4 (W1-04). A share of the nearest existing variant of the same
  // family and equipment; where there is none, an estimate from the anchor.
  // Carries, rotations and the windmill are core work: they stay in group
  // "core" so that a named lift does not reach them.
  // Calves
  "single-leg-dumbbell-calf-raise": of("goblet-squat", 0.45, "dumbbell"),
  "barbell-calf-raise": of("squat", 0.5, "barbell"),
  "seated-dumbbell-calf-raise": of("one-arm-row", 0.5, "dumbbell", "legs"),
  // Squat, lunge, hinge (total)
  "goblet-squat-kettlebell": of("goblet-squat", 0.55, "kettlebell"),
  "kettlebell-deadlift": of("deadlift", 0.35, "kettlebell"),
  "kettlebell-suitcase-deadlift": of("deadlift", 0.3, "kettlebell"),
  "dumbbell-sumo-squat": of("goblet-squat", 1, "dumbbell"),
  "dumbbell-lateral-lunge": of("goblet-squat", 0.4, "dumbbell"),
  "landmine-squat": of("squat", 0.4, "barbell"),
  "zercher-squat": of("squat", 0.75, "barbell"),
  "dumbbell-single-leg-deadlift": of("romanian-deadlift", 0.3, "dumbbell"),
  "single-leg-dumbbell-hip-thrust": of("hip-thrust", 0.2, "dumbbell"),
  "kettlebell-one-arm-swing": of("romanian-deadlift", 0.3, "kettlebell"),
  "dumbbell-hip-thrust": of("hip-thrust", 0.35, "dumbbell"),
  // Lunge, hinge (per dumbbell or kettlebell)
  "dumbbell-split-squat": of("goblet-squat", 0.6, "dumbbell"),
  "kettlebell-front-rack-lunge": of("goblet-squat", 0.45, "kettlebell"),
  "dumbbell-deadlift": of("romanian-deadlift", 0.3, "dumbbell"),
  "dumbbell-walking-lunge": of("goblet-squat", 0.55, "dumbbell"),
  "dumbbell-curtsy-lunge": of("goblet-squat", 0.5, "dumbbell"),
  // Carries (seconds, not repetitions)
  "suitcase-carry": of("goblet-squat", 1, "dumbbell", "core"),
  "kettlebell-suitcase-carry": of("goblet-squat", 1, "kettlebell", "core"),
  "kettlebell-overhead-carry": of("goblet-squat", 0.5, "kettlebell", "core"),
  "kettlebell-rack-carry": of("goblet-squat", 0.5, "kettlebell", "core"),
  "kettlebell-farmer-carry": of("goblet-squat", 1.2, "kettlebell", "core"),
  "dumbbell-farmer-carry": of("goblet-squat", 1.2, "dumbbell", "core"),
  // Core
  "kettlebell-windmill": of("goblet-squat", 0.4, "kettlebell", "core"),
  "dumbbell-wood-chop": of("goblet-squat", 0.5, "dumbbell", "core"),
  "landmine-rotation": of("squat", 0.2, "barbell", "core"),
  "rotary-torso-machine": of("lat-pulldown", 0.5, "machine", "core"),
  "back-extension-machine": of("lat-pulldown", 0.6, "machine", "core"),
  // Back
  "pendlay-row": of("barbell-row", 0.9, "barbell"),
  "meadows-row": of("barbell-row", 0.5, "barbell"),
  "renegade-row": of("one-arm-row", 0.5, "dumbbell"),
  "neutral-grip-lat-pulldown": of("lat-pulldown", 1, "machine"),
  // Shoulders
  "landmine-press": of("overhead-press", 0.6, "barbell"),
  "kettlebell-one-arm-press": of("dumbbell-shoulder-press", 0.9, "kettlebell"),
  "dumbbell-z-press": of("dumbbell-shoulder-press", 0.8, "dumbbell"),
  "dumbbell-push-press": of("dumbbell-shoulder-press", 1.05, "dumbbell"),
  "dumbbell-y-raise": of("lateral-raise", 0.7, "dumbbell"),
  "dumbbell-side-lying-external-rotation": of("lateral-raise", 0.5, "dumbbell"),
  "lateral-raise-machine": of("overhead-press", 0.5, "machine"),
  // Chest
  "kettlebell-floor-press": of("dumbbell-bench-press", 0.9, "kettlebell"),
  "single-arm-cable-chest-press": of("chest-press-machine", 0.25, "cable"),
  "cable-fly-mid": of("chest-press-machine", 0.2, "cableLight"),
  "smith-incline-bench-press": of("bench-press", 0.7, "plates"),
  // Arms
  "dumbbell-zottman-curl": of("dumbbell-curl", 0.8, "dumbbell"),
  "dumbbell-preacher-curl": of("dumbbell-curl", 0.9, "dumbbell"),
  "dumbbell-tate-press": of("triceps-pushdown", 0.3, "dumbbell"),
  "dumbbell-wrist-curl": of("dumbbell-curl", 0.6, "dumbbell"),
  "bayesian-curl": of("dumbbell-curl", 1.2, "cable"),
  // Leg and hip machines, one leg
  "single-leg-leg-press": of("leg-press", 0.5, "machine"),
  "standing-leg-curl": of("leg-curl", 0.5, "machine"),
  "single-leg-extension": of("leg-extension", 0.5, "machine"),
  "hip-thrust-machine": of("hip-thrust", 1, "machine"),
  "glute-kickback-machine": of("hip-thrust", 0.25, "machine"),
  // Per leg.
  "cable-hip-adduction": of("hip-thrust", 0.1, "cableLight"),
  "cable-hip-abduction": of("hip-thrust", 0.1, "cableLight"),
  // Catalog 7: from the exercise ranking.
  "pendulum-squat": of("leg-press", 0.45, "machine"),
  "pause-squat": of("squat", 0.75, "barbell"),
  "pin-squat": of("squat", 0.75, "barbell"),
  "stiff-leg-deadlift": of("romanian-deadlift", 0.85, "barbell"),
  "smith-lunge": of("squat", 0.4, "plates"),
  "medicine-ball-lunge-rotation": of("goblet-squat", 0.2, "medicineBall"),
  "smith-calf-raise": of("squat", 0.5, "plates"),
  "chest-supported-t-bar-row": of("barbell-row", 0.8, "machine"),
  "one-arm-machine-row": of("seated-cable-row", 0.45, "machine"),
  "croc-row": of("one-arm-row", 1.05, "dumbbell"),
  "deficit-pendlay-row": of("barbell-row", 0.85, "barbell"),
  "cable-lat-pull-around": of("lat-pulldown", 0.3, "cable"),
  "one-arm-cable-lat-pulldown": of("lat-pulldown", 0.4, "cable"),
  "pullover-machine": of("lat-pulldown", 0.6, "machine"),
  "cable-shrug": of("deadlift", 0.56, "cable"),
  "kelso-shrug": of("deadlift", 0.15, "dumbbell"),
  "cable-fly-seated": of("chest-press-machine", 0.2, "cableLight"),
  "cable-fly-lying": of("chest-press-machine", 0.18, "cableLight"),
  "cable-press-around": of("chest-press-machine", 0.2, "cable"),
  "cable-chest-press": of("chest-press-machine", 0.45, "cable"),
  "cambered-bar-bench-press": of("bench-press", 0.85, "barbell"),
  "close-grip-incline-bench-press": of("bench-press", 0.75, "barbell"),
  "decline-dumbbell-press": of("dumbbell-bench-press", 0.95, "dumbbell"),
  "larsen-press": of("bench-press", 0.85, "barbell"),
  "lean-in-lateral-raise": of("lateral-raise", 0.9, "dumbbell"),
  "chest-supported-lateral-raise": of("lateral-raise", 0.8, "dumbbell"),
  "side-lying-lateral-raise": of("lateral-raise", 0.7, "dumbbell"),
  "behind-body-cable-lateral-raise": of("lateral-raise", 0.7, "cableLight"),
  "cable-y-raise": of("lateral-raise", 0.55, "cableLight"),
  "lying-dumbbell-curl": of("dumbbell-curl", 0.7, "dumbbell"),
  "spider-curl": of("dumbbell-curl", 0.75, "dumbbell"),
  "overhead-cable-curl": of("dumbbell-curl", 0.8, "cable"),
  "preacher-hammer-curl": of("dumbbell-curl", 0.95, "dumbbell"),
  "reverse-dumbbell-wrist-curl": of("dumbbell-curl", 0.4, "dumbbell"),
  "cross-body-cable-triceps-extension": of("triceps-pushdown", 0.4, "cable"),
  "one-arm-overhead-dumbbell-extension": of(
    "triceps-pushdown",
    0.25,
    "dumbbell",
  ),
  "jm-press": of("bench-press", 0.6, "barbell"),
  "katana-cable-extension": of("triceps-pushdown", 0.4, "cable"),
  "cable-triceps-kickback": of("triceps-pushdown", 0.25, "cableLight"),
  "reverse-grip-pushdown": of("triceps-pushdown", 0.7, "cable"),
  "dumbbell-jump-squat": of("goblet-squat", 0.3, "dumbbell"),
};

/**
 * Loaded core work and throws: no lift to carry a named weight over from,
 * so these come from the answers alone, as a fraction of body weight.
 */
export const CORE: Record<string, Row> = {
  "cable-crunch": row(0.35, "core", "cable"),
  "ab-crunch-machine": row(0.35, "core", "machine"),
  "cable-wood-chop": row(0.15, "core", "cable"),
  "pallof-press": row(0.12, "core", "cable"),
  "dumbbell-side-bend": row(0.2, "core", "dumbbell"),
  "turkish-get-up": row(0.15, "core", "kettlebell"),
  "medicine-ball-slam": row(0.08, "core", "medicineBall"),
  "medicine-ball-chest-pass": row(0.06, "core", "medicineBall"),
  "medicine-ball-scoop-throw": row(0.08, "core", "medicineBall"),
  "medicine-ball-rotational-throw": row(0.06, "core", "medicineBall"),
  "lat-pulldown-crunch": row(0.35, "core", "cable"),
  "face-away-cable-crunch": row(0.3, "core", "cable"),
  "cable-side-bend": row(0.2, "core", "cable"),
  "low-to-high-cable-wood-chop": row(0.12, "core", "cable"),
  "lying-cable-knee-raise": row(0.12, "core", "cable"),
};

/** Every exercise Arnold can estimate, resolved to its own figure. */
export const TABLE: Readonly<Record<string, Row>> = Object.freeze({
  ...BASE,
  ...Object.fromEntries(
    Object.entries(DERIVED).map(([id, d]) => [
      id,
      row(
        BASE[d.of].ratio * d.factor,
        d.group ?? BASE[d.of].group,
        d.equipment,
      ),
    ]),
  ),
  ...CORE,
});
