/**
 * Step ladders for bodyweight and hold exercises (ARN-WP, W6-07; Handbuch
 * 4.5a, 6.6, F88, R-F88-02 to -04). Pure, no I/O, no clock.
 *
 * A ladder is a list of catalog ids from easy to hard. The planner steps up
 * after every working set reached the top of the range in two sessions in a
 * row (or a set shows more than 25 clean repetitions, legs 30), and only onto
 * a step whose equipment, level and protected areas fit (`allowed`). A step
 * that is not in the catalog is not on a ladder (W-20: nothing is invented).
 * A hold exercise reads `hold_s` instead of repetitions. A pain report never
 * steps up. Lighter sessions count neither for nor against the streak. An
 * unknown value (null) never counts as reached; fewer than two qualifying
 * sessions at the top stay on the step (`too_few_sessions`).
 *
 * The ladders also say what is too hard to choose: `harderThanAvoided` and
 * `aboveEasyStart` (used by candidates.ts and alternatives.ts).
 */
import { traitRowOf } from "./exercise-traits.js";
import type { Level } from "./types.js";

export type LadderId =
  | "squat"
  | "hinge"
  | "knee_flexion"
  | "push_horizontal"
  | "push_vertical"
  | "dips"
  | "pull_vertical"
  | "pull_horizontal"
  | "core_anti_extension"
  | "core_lateral"
  | "runner_calf"
  | "runner_soleus"
  | "runner_adductor"
  | "runner_jumps";

/** Handbuch 6.6, easy to hard; every id is checked against the catalog by a test. */
export const LADDERS: Readonly<Record<LadderId, readonly string[]>> = {
  squat: [
    "box-sit-to-stand",
    "bodyweight-squat",
    "band-squat",
    "split-squat",
    "bodyweight-bulgarian-split-squat",
    "bulgarian-split-squat",
    "single-leg-box-squat",
    "pistol-squat",
  ],
  hinge: [
    "glute-bridge",
    "single-leg-glute-bridge",
    "elevated-single-leg-bridge",
    "bodyweight-single-leg-deadlift",
    "single-leg-hip-thrust",
  ],
  knee_flexion: [
    "slider-leg-curl",
    "ball-leg-curl",
    "band-assisted-nordic-curl",
    "nordic-curl",
  ],
  push_horizontal: [
    "wall-push-up",
    "knee-push-up",
    "incline-push-up",
    "push-up",
    "decline-push-up",
    "close-grip-push-up",
    "archer-push-up",
  ],
  push_vertical: [
    "pike-push-up",
    "elevated-pike-push-up",
    "wall-handstand-hold",
    "handstand-push-up",
  ],
  dips: [
    "dip-support-hold",
    "negative-dip",
    "band-assisted-dip",
    "dips",
    "chest-dips",
  ],
  pull_vertical: [
    "dead-hang",
    "scapular-pull-up",
    "negative-pull-up",
    "band-assisted-pull-up",
    "chin-up",
    "pull-up",
    "weighted-pull-up",
  ],
  pull_horizontal: ["band-row", "australian-pull-up", "inverted-row"],
  core_anti_extension: [
    "dead-bug",
    "plank",
    "hollow-hold",
    "mountain-climber",
    "stir-the-pot",
    "ab-wheel",
  ],
  core_lateral: [
    "side-plank-knees",
    "side-plank",
    "side-plank-hip-abduction",
    "dumbbell-side-bend",
  ],
  runner_calf: [
    "calf-raise",
    "single-leg-calf-raise",
    "eccentric-calf-raise",
    "single-leg-dumbbell-calf-raise",
    "barbell-calf-raise",
    "standing-calf-raise-machine",
    "single-leg-pogo-hops",
  ],
  runner_soleus: [
    "soleus-wall-hold",
    "bent-knee-calf-raise",
    "seated-dumbbell-calf-raise",
    "seated-calf-raise",
  ],
  runner_adductor: [
    "adductor-squeeze",
    "side-lying-hip-adduction",
    "copenhagen-plank-short",
    "copenhagen-plank-long",
    "copenhagen-adduction",
    "cable-hip-adduction",
    "adductor-machine",
  ],
  runner_jumps: [
    "pogo-hops",
    "single-leg-pogo-hops",
    "bounding",
    "single-leg-hop",
  ],
};

/** Forms that are on no ladder, by the step they are at least as hard as. */
const HARDER_FORMS: Readonly<Record<string, string>> = {
  "band-push-up": "push-up",
  "deficit-push-up": "push-up",
  "weighted-push-up": "push-up",
  "weighted-dips": "dips",
  "dumbbell-single-leg-deadlift": "bodyweight-single-leg-deadlift",
};
/** Steps whose weight can be set as light as wanted: no harder form. */
const FREE_WEIGHT_STEPS: ReadonlySet<string> = new Set([
  "barbell-calf-raise",
  "standing-calf-raise-machine",
  "seated-dumbbell-calf-raise",
  "seated-calf-raise",
  "cable-hip-adduction",
  "adductor-machine",
  "dumbbell-side-bend",
]);
/**
 * The last step someone new to strength training starts on. Only ladders
 * whose next step is too hard for many beginners without a weight.
 */
const EASY_START_LAST: Partial<Record<LadderId, string>> = {
  push_horizontal: "incline-push-up",
  hinge: "single-leg-glute-bridge",
};

/**
 * The last step below what an experienced user trains with. Who avoids one of
 * these is past it (or bored by it), so only the exercise itself goes. Ladders
 * without an entry have no such step: a pike push-up is no warm-up form.
 */
const ENTRY_LAST: Partial<Record<LadderId, string>> = {
  ...EASY_START_LAST,
  hinge: "elevated-single-leg-bridge",
  squat: "band-squat",
  dips: "band-assisted-dip",
  pull_vertical: "band-assisted-pull-up",
  pull_horizontal: "band-row",
  core_anti_extension: "plank",
  core_lateral: "side-plank",
  runner_calf: "calf-raise",
  runner_soleus: "bent-knee-calf-raise",
  runner_adductor: "side-lying-hip-adduction",
};

/** The steps after `id` on `ladder`, with the forms as hard as one of them. */
function stepsAfter(ladder: readonly string[], id: string): string[] {
  const later = ladder.slice(ladder.indexOf(id) + 1);
  return [
    ...later,
    ...Object.keys(HARDER_FORMS).filter((form) => {
      const step = HARDER_FORMS[form]!;
      return step === id || later.includes(step);
    }),
  ];
}

/**
 * What someone who avoids these exercises does not get instead: the harder
 * steps of the same movement (no push-up with raised feet for an avoided
 * push-up). An experienced user who avoids an entry step (`ENTRY_LAST`) keeps
 * the harder ones; a beginner or an unknown level does not. The easy push-ups
 * (wall, knees, raised hands) say nothing about the push-up for anyone.
 */
export function harderThanAvoided(
  avoided: readonly string[],
  level: Level | null,
): ReadonlySet<string> {
  const experienced = level !== null && level !== "beginner";
  const out = new Set<string>();
  for (const id of avoided) {
    const pattern = traitRowOf(id)?.pattern;
    for (const [name, ladder] of Object.entries(LADDERS)) {
      if (!ladder.includes(id)) continue;
      const entry =
        experienced || name === "push_horizontal"
          ? ENTRY_LAST[name as LadderId]
          : undefined;
      if (entry !== undefined && ladder.indexOf(id) <= ladder.indexOf(entry))
        continue;
      for (const step of stepsAfter(ladder, id))
        if (
          traitRowOf(step)?.pattern === pattern &&
          !FREE_WEIGHT_STEPS.has(step)
        )
          out.add(step);
    }
  }
  return out;
}

const ABOVE_EASY_START: ReadonlySet<string> = new Set(
  Object.entries(EASY_START_LAST).flatMap(([ladder, last]) =>
    stepsAfter(LADDERS[ladder as LadderId], last),
  ),
);
/** Harder than the steps someone new to strength training starts on. */
export const aboveEasyStart = (id: string): boolean => ABOVE_EASY_START.has(id);

/** Every pull-up without help: what someone has to be able to do first. */
export const FREE_PULL_UPS: ReadonlySet<string> = new Set([
  "pull-up",
  "chin-up",
  "neutral-grip-pull-up",
  "weighted-pull-up",
]);
/** Pull-ups with help, easiest first to offer in place of one too hard. */
export const EASIER_PULL_UPS: readonly string[] = [
  "assisted-pull-up-machine",
  "band-assisted-pull-up",
  "negative-pull-up",
];

/** Sessions in a row at the top of the range (F88-02). */
export const LADDER_STREAK_SESSIONS = 2;
/** More clean repetitions than this in one set: step up (F88-04). */
export const REPS_CLEAN_STEP_UP = { default: 25, legs: 30 } as const;

export interface LadderSession {
  date_local: string;
  lighter: boolean;
  /** Working sets; hold exercise: `hold_s` instead of `reps`. Unknown = null, never 0. */
  sets: Array<{
    reps: number | null;
    hold_s: number | null;
    reps_clean: number | null;
  }>;
  effort_rir: number | null;
}

export interface LadderStepInput {
  exercise_id: string;
  /** Newest first, sessions of this exercise only (same kind of measure). */
  sessions: readonly LadderSession[];
  /** Top of the repetition range. */
  rep_max: number | null;
  /** Hold exercise: top of the hold time (HOLD_MAX_CORE_S / _CARRY_S). */
  hold_max_s: number | null;
  is_leg: boolean;
  /** The planner's catalog filter: equipment, level, protected areas. */
  allowed: (exercise_id: string) => boolean;
  /** Pain reported for this exercise in the history (yes/no only, never text). */
  pain_reported: boolean;
  /** Bottom of the range, for the restart; unknown = null. */
  rep_min?: number | null;
  /** Hold exercise: start time of the restart; unknown = null. */
  hold_min_s?: number | null;
}

export interface LadderStepResult {
  status: "step_up" | "stay" | "not_on_ladder";
  reason:
    | "ceiling_reached_twice"
    | "reps_clean_over_limit"
    | "intermediate_variation"
    | "pain_reported"
    | "too_few_sessions"
    | "last_step"
    | "next_step_not_allowed"
    | "no_ceiling";
  from_id: string;
  /** The next allowed step. */
  to_id: string | null;
  /** Back to the bottom of the range. */
  restart: { reps_min: number | null; hold_s: number | null };
  /** R-F88-03: an intermediate step without a new exercise; never on lighter days. */
  intermediate: "eccentric_3s" | "pause_bottom_2s" | null;
  /** R-F88-04 (F35): such sets only count as working sets with RIR <= 2. */
  counts_as_working_set_rir_max: 2 | null;
}

/** The first ladder that holds `id` and has a step after it, else the first that holds it. */
function ladderOf(id: string): readonly string[] | null {
  const holding = Object.values(LADDERS).filter((l) => l.includes(id));
  return (
    holding.find((l) => l.indexOf(id) < l.length - 1) ?? holding[0] ?? null
  );
}

export function ladderStep(input: LadderStepInput): LadderStepResult {
  const stay = (
    reason: LadderStepResult["reason"],
    extra: Partial<LadderStepResult> = {},
  ): LadderStepResult => ({
    status: "stay",
    reason,
    from_id: input.exercise_id,
    to_id: null,
    restart: { reps_min: null, hold_s: null },
    intermediate: null,
    counts_as_working_set_rir_max: null,
    ...extra,
  });
  const ladder = ladderOf(input.exercise_id);
  if (!ladder) return stay("no_ceiling", { status: "not_on_ladder" });
  if (input.pain_reported) return stay("pain_reported");

  const isHold = input.hold_max_s !== null;
  const ceiling = isHold ? input.hold_max_s : input.rep_max;
  if (ceiling === null || ceiling <= 0) return stay("no_ceiling");

  const counted = input.sessions.filter((s) => !s.lighter);
  const atTop = (s: LadderSession) =>
    s.sets.length > 0 &&
    s.sets.every((set) => {
      const v = isHold ? set.hold_s : set.reps;
      return v !== null && v >= ceiling;
    });
  const cleanLimit = input.is_leg
    ? REPS_CLEAN_STEP_UP.legs
    : REPS_CLEAN_STEP_UP.default;
  const cleanOver =
    !isHold &&
    counted.length > 0 &&
    counted[0].sets.some(
      (set) => set.reps_clean !== null && set.reps_clean > cleanLimit,
    );
  const twice =
    counted.length >= LADDER_STREAK_SESSIONS &&
    counted.slice(0, LADDER_STREAK_SESSIONS).every(atTop);
  if (!cleanOver && !twice) return stay("too_few_sessions");

  const reason = cleanOver ? "reps_clean_over_limit" : "ceiling_reached_twice";
  const rirCap = cleanOver ? (2 as const) : null;
  const next = ladder.slice(ladder.indexOf(input.exercise_id) + 1);
  const intermediate =
    !isHold && !input.sessions[0]?.lighter ? ("eccentric_3s" as const) : null;
  const to = next.find((id) => input.allowed(id)) ?? null;
  if (to === null)
    return stay(
      intermediate
        ? "intermediate_variation"
        : next.length === 0
          ? "last_step"
          : "next_step_not_allowed",
      { intermediate, counts_as_working_set_rir_max: rirCap },
    );
  return {
    status: "step_up",
    reason,
    from_id: input.exercise_id,
    to_id: to,
    restart: isHold
      ? { reps_min: null, hold_s: input.hold_min_s ?? null }
      : { reps_min: input.rep_min ?? null, hold_s: null },
    intermediate: null,
    counts_as_working_set_rir_max: rirCap,
  };
}
