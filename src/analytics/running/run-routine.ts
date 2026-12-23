/**
 * What belongs around a planned run (Kevin 23.12.2026): a few minutes of
 * loose mobility before it, running drills ("Lauf-ABC") before the fast part
 * of a fast run, and a short voluntary mobility afterwards.
 *
 * Nothing of it is stored. The routine follows from the run as the plan holds
 * it now and from the planner profile in the plan's week scaffold, so moving
 * or changing a run changes its routine and an older server still reads the
 * plan. The minutes of the run stay the pure run; these come on top.
 *
 * Only plans built from `RUN_ROUTINE_SINCE` on have a routine: a plan without
 * a planned scaffold (own, imported, old) and one of an earlier planner gives
 * null. Deterministic, no clock, no I/O.
 *
 * Fixed rules: exercises come from the mobility catalog, no static hold
 * before a run, the jump drills (ground contacts) only for someone who runs
 * and spares nothing in the legs or the lower back.
 */
import type {
  RunRoutine,
  RunRoutineItem,
  RunRoutinePart,
  RunType,
} from "../../shared/run-contract.js";
import { HARD_RUN_TYPES } from "../../shared/run-contract.js";
import {
  mobilityExercise,
  type MobilityExerciseId,
} from "../../shared/mobility-catalog.js";
import { NO_JUMP_AREAS, protectedAreasOf } from "../planner/candidates.js";
import { OLDER_AGE_YEARS } from "../planner/constants.js";
import type { BodyArea, StoredScaffold } from "../planner/types.js";

/** First planner version ("pl-<n>") whose plans have the routine. */
export const RUN_ROUTINE_SINCE = 2;

/**
 * How many drills a runner gets: `gentle` none with jumps, `standard` with
 * skipping and high knees, `full` also the ankle hops.
 */
export type DrillLevel = "gentle" | "standard" | "full";

/** What the routine needs to know of the person, from the plan's profile. */
export interface RunRoutineContext {
  readonly drills: DrillLevel;
  readonly protected_areas: readonly BodyArea[];
  /**
   * The user has no mobility routine, so the running warm-up carries the foot
   * exercise (`MobilitySlot.require_feet`).
   */
  readonly feet: boolean;
}

export interface RunRoutineRun {
  readonly run_type: RunType;
  readonly is_race: boolean;
  /** The run follows strength training on the same day: the user is warm. */
  readonly after_strength: boolean;
}

type Row = readonly [id: MobilityExerciseId, seconds: number];

/** Per side where the exercise has sides. About three minutes each. */
const BEFORE: readonly Row[] = [
  ["mob_leg_swing_front", 30],
  ["mob_leg_swing_side", 30],
  ["mob_hip_circles", 30],
  ["mob_ankle_circles", 20],
];
const BEFORE_WITH_FEET: readonly Row[] = [
  ["mob_leg_swing_front", 25],
  ["mob_leg_swing_side", 25],
  ["mob_hip_circles", 20],
  ["mob_ankle_circles", 20],
  ["mob_ankling", 30],
];
/** Right after strength only the foot exercise is still open. */
const FEET_ONLY: readonly Row[] = [["mob_ankling", 40]];

const DRILLS: Readonly<Record<DrillLevel, readonly Row[]>> = {
  gentle: [
    ["mob_ankling", 45],
    ["mob_butt_kicks", 45],
  ],
  standard: [
    ["mob_ankling", 40],
    ["mob_skipping", 30],
    ["mob_butt_kicks", 40],
    ["mob_high_knees", 30],
  ],
  full: [
    ["mob_ankling", 40],
    ["mob_skipping", 40],
    ["mob_butt_kicks", 40],
    ["mob_high_knees", 40],
    ["mob_pogo", 20],
  ],
};

/** Calves, hip flexors, hamstrings; without kneeling or bending if spared. */
const afterRows = (areas: readonly BodyArea[]): readonly Row[] => [
  ["mob_calf_wall", 30],
  [
    areas.includes("knee") ? "mob_split_stance_hip" : "mob_kneeling_hip_flexor",
    45,
  ],
  [
    areas.includes("lower_back")
      ? "mob_supine_hamstring"
      : "mob_standing_hamstring",
    45,
  ],
];

function itemOf([id, seconds]: Row): RunRoutineItem {
  const exercise = mobilityExercise(id)!;
  return {
    exercise_id: id,
    name: exercise.name_de,
    seconds,
    sides: exercise.per_side ? 2 : 1,
    ...(exercise.reps === null ? {} : { reps: exercise.reps }),
  };
}

function partOf(rows: readonly Row[]): RunRoutinePart {
  const items = rows.map(itemOf);
  const seconds = items.reduce((sum, i) => sum + i.seconds * i.sides, 0);
  return { minutes: Math.max(1, Math.round(seconds / 60)), items };
}

/** Fast parts need the drills: hard runs, strides at the end, and a race. */
export const hasDrills = (run: Pick<RunRoutineRun, "run_type" | "is_race">) =>
  run.is_race ||
  run.run_type === "strides" ||
  HARD_RUN_TYPES.includes(run.run_type);

/**
 * When the drills come. Every hard prescription starts with a warm-up
 * segment, except the progression run, whose first third is easy, and the
 * strides, which are the last part of an easy run.
 */
function drillsWhen(run: RunRoutineRun): "run_in" | "easy_start" | "strides" {
  if (run.is_race) return "run_in";
  if (run.run_type === "strides") return "strides";
  return run.run_type === "progression" ? "easy_start" : "run_in";
}

export function runRoutine(
  run: RunRoutineRun,
  context: RunRoutineContext,
): RunRoutine {
  const drills = hasDrills(run);
  // The drills start with foot work, so a fast run needs no extra one.
  const feet = context.feet && !drills;
  const before = run.after_strength
    ? feet
      ? partOf(FEET_ONLY)
      : null
    : partOf(feet ? BEFORE_WITH_FEET : BEFORE);
  return {
    before,
    drills: drills
      ? { when: drillsWhen(run), ...partOf(DRILLS[context.drills]) }
      : null,
    after: partOf(afterRows(context.protected_areas)),
  };
}

const plannerGeneration = (version: string) =>
  Number(/^pl-(\d+)$/.exec(version)?.[1] ?? 0);

/**
 * The person behind a plan, or null when the plan has no run routine. Cautious
 * where something is unknown: no jumps for new or returning runners, from 65
 * on, and with a spared ankle, knee, hip or lower back.
 */
export function runRoutineContext(
  scaffold: StoredScaffold | null | undefined,
): RunRoutineContext | null {
  if (scaffold?.kind !== "planned") return null;
  if (plannerGeneration(scaffold.planner_version) < RUN_ROUTINE_SINCE)
    return null;
  const { profile, template } = scaffold;
  const run = profile.run;
  const areas = protectedAreasOf(profile);
  const gentle =
    run === null ||
    run.run_level === null ||
    run.run_level === "beginner" ||
    run.run_gap === "3to12m" ||
    run.run_gap === "gt12m" ||
    run.runs_regularly === false ||
    profile.inactive_3m === true ||
    (profile.age_years !== null && profile.age_years >= OLDER_AGE_YEARS) ||
    areas.some((area) => NO_JUMP_AREAS.includes(area));
  return {
    drills: gentle
      ? "gentle"
      : run.run_level === "advanced" && run.runs_regularly === true
        ? "full"
        : "standard",
    protected_areas: areas,
    feet: template.mobility.some((m) => m.kind === "warmup" && m.require_feet),
  };
}
