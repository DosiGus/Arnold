/**
 * Start weights for a new plan: what the first training of an exercise
 * should use when the user has never logged it.
 *
 * A deterministic estimate, deliberately on the light side. The first session
 * is for finding the weight; from the second one on the card proposes what was
 * actually lifted, so a cautious start costs one easy workout, a heavy one an
 * injury. The same answers always give the same weights, which is why this
 * lives here and not in the chat model.
 *
 * The table (`start-load-table.ts`) holds, per catalog exercise with external
 * load, the weight for 10 clean repetitions of an intermediate man of 80 kg,
 * as a fraction of body weight, in the exercise's own load basis (total, per
 * dumbbell, or the machine display). Everything else scales from it:
 *
 *   - body weight allometrically (strength grows slower than mass),
 *   - sex, experience and age by fixed factors,
 *   - the repetition target by the Epley relation,
 *   - and, when the user named a weight and its repetitions for an anchor
 *     lift, every exercise of that anchor's group from the user's own figure
 *     instead (D-02): the figure is turned into the weight for 10 by the same
 *     Epley relation and carried over by the table's proportions.
 *
 * Bodyweight exercises, exercises with optional added weight and exercises
 * outside the catalog get no estimate: an unknown weight stays unknown. So
 * does a weight that comes out below the lightest the equipment allows (an
 * empty 20 kg bar): Arnold never lifts a start weight above what the answers
 * give; `startLoadFloor` names that limit so the card can say it.
 */

export type StartLoadLevel = "lighter" | "normal" | "heavier";

import {
  EQUIPMENT,
  TABLE,
  type AnchorGroup,
  type Group,
  type Row,
} from "./start-load-table.js";
import { addDays } from "./period.js";
import { REP_WIDTH_BODYWEIGHT } from "./planner/constants.js";
import { EASIER_PULL_UPS, FREE_PULL_UPS } from "./planner/ladder.js";

export { EASIER_PULL_UPS, FREE_PULL_UPS };

export const ANCHORS: Record<AnchorGroup, readonly AnchorLift[]> = {
  push: [
    "bench-press",
    "dumbbell-bench-press",
    "chest-press-machine",
    "overhead-press",
  ],
  pull: ["lat-pulldown", "seated-cable-row", "one-arm-row"],
  legs: ["squat", "leg-press", "goblet-squat", "deadlift"],
};
export const ANCHOR_LIFTS = [
  "bench-press",
  "dumbbell-bench-press",
  "chest-press-machine",
  "overhead-press",
  "lat-pulldown",
  "seated-cable-row",
  "one-arm-row",
  "squat",
  "leg-press",
  "goblet-squat",
  "deadlift",
] as const;
export type AnchorLift = (typeof ANCHOR_LIFTS)[number];
/** Repetitions a named weight may be for. */
export const KNOWN_REPS_MIN = 1;
export const KNOWN_REPS_MAX = 12;
/**
 * A named weight: kilograms (in the lift's own load basis) for a number of
 * clean repetitions. A bare number is the older answer for "8–10" and counts
 * as 9 repetitions.
 */
export type KnownLoad = { kg: number; reps: number } | number;
export type KnownLoads = Partial<Record<AnchorLift, KnownLoad>>;

export type StartLoadInput = {
  exercise_id: string;
  /** The planned repetitions; the top of a range, so the estimate stays light. */
  reps: number | null;
  sex?: "female" | "male" | "diverse" | null;
  body_weight_kg?: number | null;
  age_years?: number | null;
  experience?: "beginner" | "intermediate" | "advanced" | null;
  known?: KnownLoads;
  level?: StartLoadLevel;
  /** How long the strength training has rested. */
  pause?: StartLoadPause | null;
};
export type StartLoadPause = "none" | "lt3m" | "3to12m" | "gt12m" | "never";

/** Relative strength to an intermediate man, per sex and body half. */
const SEX: Record<string, { upper: number; lower: number }> = {
  male: { upper: 1, lower: 1 },
  female: { upper: 0.55, lower: 0.7 },
  // Unknown or diverse: between the two, nearer the lighter side.
  other: { upper: 0.65, lower: 0.78 },
};
const DEFAULT_BODY_WEIGHT: Record<string, number> = {
  male: 80,
  female: 65,
  other: 72,
};
const EXPERIENCE = { beginner: 0.6, intermediate: 1, advanced: 1.25 } as const;
/**
 * After a break the first weights are lighter (expert review 25.12.2026,
 * rule of thumb): the strength of before comes back fast, tendons and sore
 * muscles need the weeks. Only the estimate: the plan itself stays that of an
 * experienced user (Kevin 05.12.2026), and a weight the user names stays.
 */
const PAUSE: Partial<Record<StartLoadPause, number>> = {
  "3to12m": 0.85,
  gt12m: 0.7,
};
const LEVEL: Record<StartLoadLevel, number> = {
  lighter: 0.85,
  normal: 1,
  heavier: 1.1,
};
/** The light side: estimates from answers, and from a named weight. */
const CAUTION = 0.9;
const CAUTION_KNOWN = 0.95;
/** The repetitions an older bare number stands for ("8–10"). */
const LEGACY_KNOWN_REPS = 9;

/** Weight for `reps` relative to the weight for 10 (Epley). */
const repFactor = (reps: number) => (1 + 10 / 30) / (1 + reps / 30);

const ageFactor = (age: number | null | undefined) =>
  age == null ? 1 : age >= 70 ? 0.7 : age >= 60 ? 0.8 : age >= 50 ? 0.9 : 1;

/** The nearest step; null below the lightest the equipment allows. */
const round = (row: Row, kg: number) => {
  const { step, min } = EQUIPMENT[row.equipment];
  const stepped = Math.round(kg / step) * step;
  return stepped >= min ? stepped : null;
};

/** A usable named weight, or null: invalid figures count as not named. */
function knownFigure(
  value: KnownLoad | undefined,
): { kg: number; reps: number } | null {
  if (value === undefined) return null;
  const figure =
    typeof value === "number" ? { kg: value, reps: LEGACY_KNOWN_REPS } : value;
  if (!Number.isFinite(figure.kg) || figure.kg <= 0) return null;
  if (
    !Number.isInteger(figure.reps) ||
    figure.reps < KNOWN_REPS_MIN ||
    figure.reps > KNOWN_REPS_MAX
  )
    return null;
  return figure;
}

/**
 * The named anchor an exercise follows: the exercise itself when it is a
 * named anchor, else the first named anchor of its group.
 */
function knownAnchor(
  exerciseId: string,
  group: Group,
  known: KnownLoads | undefined,
): { anchor: AnchorLift; kg: number; reps: number } | null {
  if (!known || group === "core") return null;
  const order = ANCHORS[group];
  const own = order.find((anchor) => anchor === exerciseId);
  for (const anchor of own ? [own, ...order] : order) {
    const figure = knownFigure(known[anchor]);
    if (figure) return { anchor, ...figure };
  }
  return null;
}

/** True when Arnold can estimate a start weight for this exercise. */
export function canEstimateStartLoad(exerciseId: string): boolean {
  return Object.hasOwn(TABLE, exerciseId);
}

/**
 * The lightest weight of the exercise's equipment, when the estimate from the
 * answers lies below it; null otherwise (an estimate, or no table).
 */
export function startLoadFloor(input: StartLoadInput): number | null {
  if (!canEstimateStartLoad(input.exercise_id)) return null;
  return estimateStartLoad(input) === null
    ? EQUIPMENT[TABLE[input.exercise_id].equipment].min
    : null;
}

/**
 * The most repetitions at which the estimate still reaches the equipment's
 * lightest weight (0..30). 30 means: at every repetition count; 0 and a
 * missing table: never. The planner uses it to prefer an exercise whose start
 * weight it can name (M5).
 */
export function startLoadReach(input: Omit<StartLoadInput, "reps">): number {
  if (!canEstimateStartLoad(input.exercise_id)) return 30;
  let reach = 0;
  for (let reps = 1; reps <= 30; reps += 1)
    if (estimateStartLoad({ ...input, reps }) !== null) reach = reps;
  return reach;
}

/** The start weight in the exercise's load basis, or null when unknown. */
export function estimateStartLoad(input: StartLoadInput): number | null {
  if (!canEstimateStartLoad(input.exercise_id)) return null;
  const row = TABLE[input.exercise_id];
  const reps = Math.min(30, Math.max(1, input.reps ?? 10));
  const level = LEVEL[input.level ?? "normal"];

  const known = knownAnchor(input.exercise_id, row.group, input.known);
  if (known) {
    // The user's own figure at their own repetitions, as the weight for 10,
    // carried over by the table's proportions.
    const at10 = known.kg / repFactor(known.reps);
    const kg =
      at10 *
      (row.ratio / TABLE[known.anchor].ratio) *
      repFactor(reps) *
      CAUTION_KNOWN *
      level;
    return round(row, kg);
  }

  return round(
    row,
    answersKg(row, input, reps) * CAUTION * level * otherGroupsFactor(input),
  );
}

/** The weight the answers alone give, before the caution. */
function answersKg(row: Row, input: StartLoadInput, reps: number): number {
  const sex =
    input.sex === "male" || input.sex === "female" ? input.sex : "other";
  const bodyWeight =
    input.body_weight_kg && input.body_weight_kg > 0
      ? input.body_weight_kg
      : DEFAULT_BODY_WEIGHT[sex];
  // 80 kg is the table's reference; strength scales with mass^(2/3).
  const reference = 80 * Math.pow(bodyWeight / 80, 2 / 3);
  const half = row.group === "legs" ? "lower" : "upper";
  return (
    reference *
    row.ratio *
    SEX[sex][half] *
    EXPERIENCE[input.experience ?? "beginner"] *
    // Without experience the estimate is a beginner's already.
    (input.experience === "beginner"
      ? 1
      : ((input.pause && PAUSE[input.pause]) ?? 1)) *
    ageFactor(input.age_years) *
    repFactor(reps)
  );
}

/**
 * Whoever names a strong bench press is no beginner on the legs either (live
 * test 27.12.2026: 26 kg per dumbbell on the bench, 4 kg for split squats).
 * How far the named weights of the other groups lie from what the answers
 * give carries over in part: the square root of the smallest, within bounds.
 */
const OTHER_GROUPS_MIN = 0.8;
const OTHER_GROUPS_MAX = 1.3;
function otherGroupsFactor(input: StartLoadInput): number {
  const ratios = (Object.keys(ANCHORS) as AnchorGroup[]).flatMap((group) => {
    for (const anchor of ANCHORS[group]) {
      const figure = knownFigure(input.known?.[anchor]);
      if (figure)
        return [figure.kg / answersKg(TABLE[anchor], input, figure.reps)];
    }
    return [];
  });
  if (ratios.length === 0) return 1;
  return Math.min(
    OTHER_GROUPS_MAX,
    Math.max(OTHER_GROUPS_MIN, Math.sqrt(Math.min(...ratios))),
  );
}

const BODYWEIGHT_PULL_UPS = new Set([
  "pull-up",
  "chin-up",
  "neutral-grip-pull-up",
]);
/**
 * Repetitions of a pull-up position against the user's own maximum: a range
 * from goal and role may ask for more than the user can do ("10–16" at a
 * maximum of 11). The top is capped at the named maximum less the planned
 * reps in reserve, the bottom keeps a few repetitions below it. Null when the
 * range stands: another exercise, no figure, or one with added weight (the
 * bodyweight maximum is then unknown).
 */
export function cappedPullUpReps(
  item: {
    exercise_id: string;
    rep_min?: number | null;
    rep_max?: number | null;
    target_rir?: number | null;
  },
  known: { added_kg: number; reps: number } | null | undefined,
): { rep_min: number; rep_max: number } | null {
  if (!known || known.added_kg > 0) return null;
  if (!BODYWEIGHT_PULL_UPS.has(item.exercise_id)) return null;
  const top = item.rep_max ?? item.rep_min ?? null;
  if (top === null) return null;
  const cap = Math.max(1, known.reps - (item.target_rir ?? 1));
  if (top <= cap) return null;
  // Never down to singles just to keep the usual width.
  const bottom = Math.max(Math.min(3, cap), cap - REP_WIDTH_BODYWEIGHT[0]);
  return {
    rep_min: Math.min(item.rep_min ?? bottom, bottom),
    rep_max: cap,
  };
}

/** Fewer repetitions than this on a set is no training range for a pull-up. */
const PULL_UP_MIN_TOP_REPS = 3;

/**
 * What a beginner gets whose number of pull-ups nobody knows: the pulldown
 * first, then help from a machine or a band, then the way down only.
 */
export const PULL_UPS_FOR_BEGINNERS: readonly string[] = [
  "lat-pulldown",
  "neutral-grip-lat-pulldown",
  "close-grip-lat-pulldown",
  "band-lat-pulldown",
  ...EASIER_PULL_UPS,
  "australian-pull-up",
];

/** Pull-ups the user does in training; `reps` is the best logged set. */
export interface ShownPullUps {
  reps: number;
}

/**
 * Whether the user's own maximum is too small for this pull-up: with added
 * weight the place's lowest repetitions and its reserve must stay below the
 * bodyweight maximum; without, at least a few repetitions must fit under it.
 * A figure with added weight is not too hard. No figure at all: too hard for
 * a beginner (Kevin 23.12.2026), otherwise not. What the user has done in
 * training (`shown`) outweighs both: the setup's figure may be old.
 */
export function pullUpTooHard(
  item: {
    exercise_id: string;
    rep_min?: number | null;
    target_rir?: number | null;
  },
  known: { added_kg: number; reps: number } | null | undefined,
  beginner = false,
  shown: ShownPullUps | null = null,
): boolean {
  if (shown) {
    if (BODYWEIGHT_PULL_UPS.has(item.exercise_id)) return false;
    const reps = Math.max(shown.reps, known?.reps ?? 0);
    known = { added_kg: known?.added_kg ?? 0, reps };
  }
  if (!known) return beginner && FREE_PULL_UPS.has(item.exercise_id);
  if (known.added_kg > 0) return false;
  const reserve = item.target_rir ?? 1;
  if (item.exercise_id === "weighted-pull-up")
    return known.reps <= (item.rep_min ?? 1) + reserve;
  return (
    BODYWEIGHT_PULL_UPS.has(item.exercise_id) &&
    known.reps - reserve < PULL_UP_MIN_TOP_REPS
  );
}

/** Older training says too little about today's strength (12 weeks). */
export const HISTORY_LOAD_MAX_AGE_DAYS = 84;

/** One working set, as far as it says what a weight was worth. */
export type HistorySet = {
  reps: number;
  duration_s?: number | null;
  load_kg: number | null;
  load_basis: string;
  execution_mode: string;
  implement_count: number;
};

/**
 * The start weight from the user's own training: the hardest weight of the
 * newest session of the last 12 weeks that reached the position's bottom of
 * the range (its hold time), measured the way the position is. A heavy single
 * is no weight for eight repetitions. With assistance less help is harder.
 * Lighter weeks do not count. Null without such a set: unknown stays unknown.
 */
export function startLoadFromHistory(input: {
  /** Newest first. */
  sessions: readonly {
    date: string;
    lighter?: boolean;
    sets: readonly HistorySet[];
  }[];
  position: {
    rep_min: number | null;
    /** Stands in when the position names no bottom of the range. */
    rep_max?: number | null;
    target_seconds?: number | null;
    target_load_basis: string | null;
    target_execution_mode: string | null;
    target_implement_count: number | null;
  };
  /** Local calendar day. */
  today: string;
}): number | null {
  const { position } = input;
  if (position.target_load_basis === "bodyweight_only") return null;
  const from = addDays(input.today, -HISTORY_LOAD_MAX_AGE_DAYS);
  const least = position.rep_min ?? position.rep_max ?? null;
  const reached = (set: HistorySet) =>
    position.target_seconds != null
      ? (set.duration_s ?? 0) >= position.target_seconds
      : least !== null && set.reps >= least;
  for (const session of input.sessions) {
    if (session.lighter || session.date < from) continue;
    const loads = session.sets.flatMap((set) =>
      set.load_basis === position.target_load_basis &&
      set.execution_mode === position.target_execution_mode &&
      set.implement_count === position.target_implement_count &&
      set.load_kg !== null &&
      set.load_kg > 0 &&
      reached(set)
        ? [set.load_kg]
        : [],
    );
    if (loads.length)
      return position.target_load_basis === "assistance"
        ? Math.min(...loads)
        : Math.max(...loads);
  }
  return null;
}

/** A planned position, as far as its weight can stand for another one. */
type PlannedLoad = {
  rep_min: number | null;
  rep_max: number | null;
  target_seconds?: number | null;
  target_load_kg: number | null;
  target_load_basis: string | null;
  target_execution_mode: string | null;
  target_implement_count: number | null;
};

/**
 * The weight the plan before had for this exercise, measured the way the new
 * position is and never for more repetitions (or a longer hold) than it was
 * planned for. The same repetitions go first. An estimate does not count: the
 * user's own training goes before it, and without any it is worked out anew.
 * Null without one.
 */
export function startLoadFromPlan<P extends PlannedLoad>(input: {
  /** The positions of the plan before with this exercise. */
  positions: readonly P[];
  position: Omit<PlannedLoad, "target_load_kg">;
  isEstimate: (position: P) => boolean;
}): number | null {
  const { position } = input;
  const most = (p: Omit<PlannedLoad, "target_load_kg">) =>
    p.target_seconds ?? p.rep_max ?? p.rep_min;
  const same = (p: P) =>
    p.rep_min === position.rep_min &&
    p.rep_max === position.rep_max &&
    (p.target_seconds ?? null) === (position.target_seconds ?? null);
  const fits = (p: P) => {
    const before = most(p);
    const now = most(position);
    return (
      (p.target_seconds == null) === (position.target_seconds == null) &&
      before !== null &&
      now !== null &&
      now <= before
    );
  };
  const usable = input.positions.filter(
    (p) =>
      p.target_load_kg !== null &&
      !input.isEstimate(p) &&
      p.target_load_basis === position.target_load_basis &&
      p.target_execution_mode === position.target_execution_mode &&
      p.target_implement_count === position.target_implement_count,
  );
  return (usable.find(same) ?? usable.find(fits))?.target_load_kg ?? null;
}
