/**
 * Candidates for one slot of a session (ARN-WP, W2-05; Handbuch 4.3, 6.3).
 *
 * `candidatesFor` lists up to eight catalog exercises that may fill a slot,
 * best first. Filters (E3 3.1, F32, F72): `kind strength` only (a jump place,
 * pattern `plyo`: jumps of the core list only), equipment of
 * the place, level, avoided exercises, no `area_load high` in a protected
 * area, no jumps or fast lifts when knee, hip, lower back or ankle are
 * protected (R-F72-05), `main_ok` on main, no hold exercises on main and
 * secondary slots (6.3, OR-35). Shoulder and arm slots filter on
 * `isolation_group` (4.2). A preferred exercise that fits is always listed
 * (R-F31-01). Pure: no clock, no randomness, no I/O.
 */
import { FEATURED_EXERCISES } from "../../shared/exercise-starter-catalog.js";
import { exerciseTier } from "../../shared/exercise-tiers.js";
import { LEG_MUSCLES, OLDER_AGE_YEARS } from "./constants.js";
import { traitsOf } from "./exercise-traits.js";
import {
  aboveEasyStart,
  EASIER_PULL_UPS,
  FREE_PULL_UPS,
  harderThanAvoided,
} from "./ladder.js";
import type {
  IsoWeekday,
  BodyArea,
  Candidate,
  ExerciseTraits,
  LegDamage,
  Level,
  Place,
  PlannerExercise,
  PlannerProfile,
  SessionSlot,
  StrengthRunnerSlotType,
} from "./types.js";

/** The proven standard exercises of the catalog (`featured`). */
const STAPLES: ReadonlySet<string> = new Set(
  FEATURED_EXERCISES.map((e) => e.exercise_id),
);

/** Stresstest 22: the `why` tag of an exercise for the advanced. */
export const ABOVE_LEVEL_WHY = "level:advanced";

/** Most candidates per slot (4.8 BriefWeek). */
export const CANDIDATES_MAX = 8;
/** Fewer than this many candidates: hint instead of an A/B change (E3 3.3). */
export const FEW_CANDIDATES_BELOW = 3;

/** The optional filter fields of the slot templates (OR-38, now in the contract). */
export type SlotFilterExtra = Pick<
  SessionSlot["filter"],
  | "isolation_groups"
  | "primary_muscles_any"
  | "unilateral_or_machine"
  | "squat_unilateral_only"
  | "leg_damage_in"
  | "exclude_ids"
>;

/** A slot as W2-05 builds it (same as the contract slot since VA-3). */
export type PlannedSlot = SessionSlot;

const LEVEL_RANK: Record<Level, number> = {
  beginner: 0,
  intermediate: 1,
  advanced: 2,
};
const DAMAGE_RANK: Record<LegDamage, number> = {
  none: 0,
  low: 1,
  medium: 2,
  high: 3,
};

/** Protected areas that bar jumps and fast lifts (R-F72-05). */
export const NO_JUMP_AREAS: readonly BodyArea[] = [
  "knee",
  "hip",
  "lower_back",
  "ankle",
];

/** Requirements that are always there at a place (calisthenics park). */
const OUTDOOR_BASE = ["pull_up_bar", "dip_bars"] as const;

/**
 * Place of a weekday as the user stated it: the environment, or with `mixed`
 * the place of that weekday; null when that is not known.
 */
export function placeOfWeekday(
  profile: PlannerProfile,
  weekday: IsoWeekday | null,
): Place | null {
  if (profile.environment !== "mixed") return profile.environment;
  if (weekday === null) return null;
  return profile.place_by_weekday?.[weekday] ?? null;
}

/**
 * Equipment of a place. Gym: everything. Home: what the user owns. Outdoor:
 * owned plus bars. Null place: smallest common set (home, F107).
 */
export function equipmentOk(
  exercise: { needs: readonly string[] },
  place: Place | null,
  profile: PlannerProfile,
): boolean {
  const resolved: Place =
    place ?? (profile.environment === "mixed" ? "home" : profile.environment);
  if (resolved === "gym") return true;
  const have = new Set<string>(profile.equipment);
  if (resolved === "outdoor") for (const n of OUTDOOR_BASE) have.add(n);
  return exercise.needs.every((need) => have.has(need));
}

const MACHINE_NEEDS: ReadonlySet<string> = new Set(["machine", "cable"]);
/** A loaded bar of its own, though the catalogue lists the rack as a machine. */
const LOADED_BARS: ReadonlySet<string> = new Set([
  "trap-bar-deadlift",
  "cambered-bar-bench-press",
]);
/** Patterns whose exercises without equipment replace no machine. */
const FLOOR_PATTERNS: ReadonlySet<string> = new Set(["core", "plyo"]);

/**
 * "Nur Maschinen" (27.12.2026): at the gym only machines and cables, on the
 * floor only the core and the runners' jumps. A wish, not a lack: an exercise
 * the user names or adds on their own stays possible (`equipmentOk`).
 */
export function fitsMachineWish(
  exercise: PlannerExercise,
  place: Place | null,
  profile: PlannerProfile,
): boolean {
  if (!profile.machines_only) return true;
  const resolved = place ?? profile.environment;
  if (resolved !== "gym") return true;
  if (LOADED_BARS.has(exercise.exercise_id)) return false;
  return exercise.needs.length === 0
    ? FLOOR_PATTERNS.has(traitsOf(exercise).pattern)
    : exercise.needs.some((need) => MACHINE_NEEDS.has(need));
}

/** Areas the user protects now (fixed and temporary, R-F72-08). */
export function protectedAreasOf(profile: PlannerProfile): BodyArea[] {
  return [
    ...new Set([...profile.protect_areas, ...profile.protect_areas_temp]),
  ].sort();
}

const levelRank = (level: string | null): number =>
  level !== null && level in LEVEL_RANK ? LEVEL_RANK[level as Level] : 0;

/** Checks of the slot itself (pattern, role, traits); no profile rules. */
export function fitsSlot(
  slot: PlannedSlot,
  exercise: PlannerExercise,
  traits: ExerciseTraits,
): boolean {
  const f = slot.filter;
  // Only a place made for jumps takes them, and only the common ones.
  const jump =
    f.patterns.includes("plyo") &&
    exercise.kind === "plyometric" &&
    exerciseTier(exercise.exercise_id) === "core";
  if (exercise.status !== "active" || (exercise.kind !== "strength" && !jump))
    return false;
  if (!f.patterns.includes(traits.pattern)) return false;
  if (f.main_ok === true && !traits.main_ok) return false;
  if (f.measure !== null && traits.measure !== f.measure) return false;
  if (f.core_types !== null) {
    if (traits.core_type === null || !f.core_types.includes(traits.core_type))
      return false;
  }
  if (f.delt_heads !== null) {
    if (traits.delt_head === null || !f.delt_heads.includes(traits.delt_head))
      return false;
  }
  if (traits.pattern === "isolation_upper" && f.isolation_groups) {
    if (
      traits.isolation_group === null ||
      !f.isolation_groups.includes(traits.isolation_group)
    )
      return false;
  }
  if (
    f.primary_muscles_any &&
    (traits.pattern === "isolation_upper" ||
      traits.pattern === "isolation_lower") &&
    !f.primary_muscles_any.some((m) => exercise.primary_muscles.includes(m))
  )
    return false;
  if (f.unilateral === true && !traits.unilateral) return false;
  if (
    f.unilateral_or_machine &&
    traits.pattern === "squat" &&
    !traits.unilateral &&
    !exercise.needs.includes("machine")
  )
    return false;
  if (
    f.squat_unilateral_only &&
    traits.pattern === "squat" &&
    !traits.unilateral
  )
    return false;
  if (DAMAGE_RANK[traits.leg_damage] > DAMAGE_RANK[slot.leg_damage_max])
    return false;
  if (f.leg_damage_in && !f.leg_damage_in.includes(traits.leg_damage))
    return false;
  if (f.exclude_ids?.includes(exercise.exercise_id)) return false;
  if (
    slot.runner_slot_type !== null &&
    !traits.runner_slot_types.includes(slot.runner_slot_type)
  )
    return false;
  return true;
}

/**
 * Starts bodyweight work on an easy step (wall, knees, raised hands): a
 * beginner who has not trained in the last three months (or never said so),
 * and every beginner from `OLDER_AGE_YEARS` on.
 */
export const startsEasy = (
  profile: PlannerProfile,
  level: Level | null,
): boolean =>
  level === "beginner" &&
  ((profile.age_years !== null && profile.age_years >= OLDER_AGE_YEARS) ||
    (profile.strength_last_training !== "current" &&
      profile.strength_last_training !== "lt3m"));

/** Once per list of avoided exercises and level: every candidate asks. */
const HARDER = new WeakMap<
  readonly string[],
  Map<Level | null, ReadonlySet<string>>
>();
function harderStepsOf(
  profile: PlannerProfile,
  level: Level | null,
): ReadonlySet<string> {
  const avoided = profile.avoided_exercise_ids;
  let byLevel = HARDER.get(avoided);
  if (!byLevel) HARDER.set(avoided, (byLevel = new Map()));
  let found = byLevel.get(level);
  if (!found) byLevel.set(level, (found = harderThanAvoided(avoided, level)));
  return found;
}

/** Raises on a bar: grip and shoulders give out before the trunk. */
const HANGING_CORE: ReadonlySet<string> = new Set([
  "hanging-knee-raise",
  "hanging-leg-raise",
  "weighted-hanging-leg-raise",
]);
/** On one leg, overhead on the hands: balance and shoulders limit them. */
const UNSTEADY: ReadonlySet<string> = new Set([
  "pike-push-up",
  "elevated-pike-push-up",
  "single-leg-deadlift",
  "dumbbell-single-leg-deadlift",
  "bodyweight-single-leg-deadlift",
  "bodyweight-bulgarian-split-squat",
  "bodyweight-reverse-lunge",
  "split-squat",
  "step-down",
]);
const SINGLE_LEG_HINGE: ReadonlySet<string> = new Set([
  "single-leg-deadlift",
  "dumbbell-single-leg-deadlift",
  "bodyweight-single-leg-deadlift",
]);
/** Only where nothing else fits the place. */
const lastChoice = (
  id: string,
  profile: PlannerProfile,
  slot: PlannedSlot,
): boolean =>
  (id === "band-good-morning" &&
    ((slot.filter.level_max ?? "beginner") === "beginner" ||
      protectedAreasOf(profile).includes("lower_back"))) ||
  ((HANGING_CORE.has(id) || UNSTEADY.has(id)) &&
    (profile.age_years ?? 0) >= OLDER_AGE_YEARS) ||
  // Standing on one leg is the hip's hardest work.
  (SINGLE_LEG_HINGE.has(id) && protectedAreasOf(profile).includes("hip"));

/**
 * Too hard for this user to be chosen by Arnold: above the level, a harder
 * step of what the user avoids, a pull-up nobody knows a beginner can do, or
 * a step above the easy start. An exercise the user asked for is not judged
 * here (R-F31-06).
 */
export function tooHardFor(
  exercise: { exercise_id: string; level: string | null },
  profile: PlannerProfile,
  level: Level | null,
): boolean {
  const id = exercise.exercise_id;
  return (
    (level !== null && levelRank(exercise.level) > LEVEL_RANK[level]) ||
    harderStepsOf(profile, level).has(id) ||
    (level === "beginner" &&
      profile.pull_ups_known !== true &&
      FREE_PULL_UPS.has(id)) ||
    (startsEasy(profile, level) && aboveEasyStart(id)) ||
    // Expert review 25.12.2026: grip and shoulders give out before the trunk.
    (level === "beginner" && HANGING_CORE.has(id))
  );
}

/**
 * Whether the only thing between the user and this place is that every
 * exercise for it is too hard: then a neighbouring movement takes the place.
 */
export const onlyTooHard = (
  slot: PlannedSlot,
  profile: PlannerProfile,
  catalog: readonly PlannerExercise[],
): boolean =>
  catalog.some((exercise) => {
    const traits = traitsOf(exercise);
    return (
      !traits.derived &&
      fitsSlot(slot, exercise, traits) &&
      profileOk(slot, exercise, traits, profile, true)
    );
  });

/** Profile rules every candidate must meet (F32 ranks 2–4, F72). */
function profileOk(
  slot: PlannedSlot,
  exercise: PlannerExercise,
  traits: ExerciseTraits,
  profile: PlannerProfile,
  preferred: boolean,
): boolean {
  if (profile.avoided_exercise_ids.includes(exercise.exercise_id)) return false;
  if (!equipmentOk(exercise, slot.filter.place, profile)) return false;
  if (
    !profile.preferred_exercise_ids.includes(exercise.exercise_id) &&
    !fitsMachineWish(exercise, slot.filter.place, profile)
  )
    return false;
  // R-F31-06: a preferred exercise may sit above the level.
  if (!preferred && tooHardFor(exercise, profile, slot.filter.level_max))
    return false;
  const excluded = new Set<BodyArea>([
    ...slot.filter.exclude_high_area,
    ...protectedAreasOf(profile),
  ]);
  for (const area of excluded) {
    if (traits.area_load[area]?.level === "high") return false;
  }
  if (slot.filter.exclude_jumps_and_fast_lifts && exercise.kind !== "strength")
    return false;
  return true;
}

/**
 * True when the start weight of this exercise for this user lies below what
 * its equipment weighs empty (an Olympic bar is 20 kg) at the slot's
 * repetitions: the card could only say "weight open". Such an exercise ranks
 * behind those whose weight Arnold can name (machine, dumbbells, bodyweight).
 * The profile carries, per exercise, the most repetitions that still reach the
 * equipment (`start_load_reach`); without it nothing is checked, and an
 * exercise that is not listed is not too heavy.
 */
export function startsBelowEquipment(
  exerciseId: string,
  reps: number | null,
  profile: PlannerProfile,
): boolean {
  const reach = profile.start_load_reach?.[exerciseId];
  return reach !== undefined && (reps ?? 10) > reach;
}

/** Patterns whose working sets are leg sets (R-F27-01: a leg muscle in `primary_muscles`). */
const LEG_SET_PATTERN_LIST: readonly string[] = [
  "squat",
  "hinge",
  "hip_extension",
  "knee_flexion",
  "knee_extension",
  "isolation_lower",
];
/** Target muscles of a pattern for the main muscle check (A-11). */
const PATTERN_MUSCLES: Readonly<Record<string, readonly string[]>> = {
  push_horizontal: ["chest"],
  push_vertical: ["shoulders"],
  pull_horizontal: ["lats", "upper_back", "traps"],
  pull_vertical: ["lats", "upper_back"],
};

/**
 * Does the exercise train what its pattern says (W2-09a, A-10, A-11)? A leg
 * pattern needs a leg muscle in `primary_muscles` and a non-leg pattern none
 * (so slot pattern, leg sets and leg load agree, F27); push and pull need
 * their target muscle as a primary muscle (no band-assisted dip as bench
 * press). Such exercises rank before the others.
 */
export function trainsItsPattern(
  exercise: PlannerExercise,
  traits: ExerciseTraits,
): boolean {
  const leg = exercise.primary_muscles.some((m) =>
    (LEG_MUSCLES as readonly string[]).includes(m),
  );
  if (leg !== LEG_SET_PATTERN_LIST.includes(traits.pattern)) return false;
  const target = PATTERN_MUSCLES[traits.pattern];
  return (
    target === undefined ||
    exercise.primary_muscles.some((m) => target.includes(m))
  );
}

/**
 * Stable spread for the last tie of the ranking (replaces the alphabet as the
 * deciding rule when the profile carries a `variation_seed`). FNV-1a over
 * seed, place and exercise: the same user and place always get the same
 * order, other users and other places get another. Pure and deterministic.
 */
export function spreadKey(
  seed: string,
  slotId: string,
  exerciseId: string,
): number {
  let h = 0x811c9dc5;
  for (const ch of `${seed}|${slotId}|${exerciseId}`) {
    h ^= ch.codePointAt(0)!;
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return h;
}

/** Equipment whose weight goes up step by step. */
const LOADED: ReadonlySet<string> = new Set([
  "machine",
  "cable",
  "barbell",
  "dumbbells",
]);
const BARS: ReadonlySet<string> = new Set(["pull_up_bar", "dip_bars"]);

const placeOfSlot = (slot: PlannedSlot, profile: PlannerProfile) =>
  slot.filter.place ??
  (profile.environment === "mixed" ? "home" : profile.environment);

/** Fine for learning the squat, too light to lead an experienced user's day. */
const LIGHT_MAIN_LIFTS: ReadonlySet<string> = new Set([
  "goblet-squat",
  "kettlebell-goblet-squat",
]);
/** What a plan for maximum strength trains heavy. */
const STRENGTH_LIFTS: ReadonlySet<string> = new Set([
  "squat",
  "front-squat",
  "bench-press",
  "deadlift",
  "overhead-press",
]);

/**
 * In a gym a bodyweight, band or kettlebell form comes after the loaded ones,
 * also for calves and small muscles (was: calf raises without weight next to
 * the calf machine). Trunk work has its own rule (`trunkRank`); pull-ups and
 * dips stay equal to machines except for beginners.
 */
function substituteInGym(
  exercise: PlannerExercise,
  traits: ExerciseTraits,
  slot: PlannedSlot,
  profile: PlannerProfile,
): boolean {
  if (placeOfSlot(slot, profile) !== "gym") return false;
  if (traits.pattern === "core" || traits.pattern === "carry") return false;
  // A bridge beats a kickback machine for a spared back: the ranking below
  // already puts the loaded hip thrust first where nothing is spared.
  if (traits.pattern === "hip_extension") return false;
  if (exercise.needs.some((n) => LOADED.has(n))) return false;
  const barWork =
    exercise.needs.length > 0 && exercise.needs.every((n) => BARS.has(n));
  // A shoulder-blade pull is no back exercise next to a cable.
  if (barWork) return slot.filter.level_max === "beginner" || !traits.compound;
  return true;
}

/** Weights and cables; "machine" also stands for an ab wheel or a ball. */
const TRUNK_LOAD: ReadonlySet<string> = new Set([
  "cable",
  "barbell",
  "dumbbells",
]);

/** Muscle or strength is what the user trains for. */
const wantsMuscle = (profile: PlannerProfile): boolean =>
  [profile.primary_goal, ...profile.secondary_goals].some(
    (goal) => goal === "muscle_gain" || goal === "strength",
  );

/**
 * Trunk work for a user who wants muscle (Kevin 23.12.2026): core exercises
 * with weight first, so the abs progress like any other muscle; among them
 * those that bend the trunk before those that turn or hold it, unless the
 * place leads with another trunk type. 0 = first.
 */
function trunkRank(
  exercise: PlannerExercise,
  traits: ExerciseTraits,
  slot: PlannedSlot,
  profile: PlannerProfile,
): number {
  if (traits.pattern !== "core" || !wantsMuscle(profile)) return 0;
  const loaded =
    exerciseTier(exercise.exercise_id) === "core" &&
    exercise.needs.some((n) => TRUNK_LOAD.has(n));
  if (!loaded) return 2;
  const types = slot.filter.core_types;
  // The other trunk day of a core focus: any loaded one.
  if (types !== null && types[0] !== "flexion") return 0;
  return traits.core_type === "flexion" ? 0 : 1;
}

interface Scored {
  exercise: PlannerExercise;
  traits: ExerciseTraits;
  preferred: boolean;
  key: number[];
  why: string[];
}

/**
 * Up to eight candidates, best first. The slot's representative (the
 * exercise the planner counted when it built the template, OR-53 Nr. 1)
 * comes first wherever it fits, so the default fill (first candidate) is
 * the plan the planner checked: no exercise twice in a session, the other
 * push angle, the weekly patterns (B-04, W3-09c). The rest in the order of
 * `rankedCandidates`: on main and secondary slots the slot's first pattern
 * before its fallback, then preferred exercises, then (runner and accessory
 * slots) an unused runner type this week, then no medium load in a
 * protected area, then exercises that train their pattern
 * (`trainsItsPattern`, W2-09a), then (accessories) the first pattern before
 * the fallback, then compound before isolation on main and secondary slots,
 * external load before bodyweight and bands there, lower `leg_damage` on
 * light slots; ties by `exercise_id` ascending (Festlegungen zu 4.3 Nr. 4).
 */
export function candidatesFor(
  slot: SessionSlot,
  profile: PlannerProfile,
  catalog: readonly PlannerExercise[],
  usedRunnerTypesThisWeek: readonly StrengthRunnerSlotType[],
): Candidate[] {
  const ranked = rankedCandidates(
    slot as PlannedSlot,
    profile,
    catalog,
    usedRunnerTypesThisWeek,
  );
  const representative = slot.representative_id ?? null;
  const at = ranked.findIndex((c) => c.exercise.exercise_id === representative);
  if (at > 0) ranked.unshift(...ranked.splice(at, 1));
  return ranked.slice(0, CANDIDATES_MAX).map((s) => ({
    exercise_id: s.exercise.exercise_id,
    name_de: s.exercise.name_de,
    why: s.why,
  }));
}

export interface RankedCandidate {
  exercise: PlannerExercise;
  traits: ExerciseTraits;
  preferred: boolean;
  why: string[];
}

/** All fitting exercises with traits, ranked (no cut at eight). */
export function rankedCandidates(
  slot: PlannedSlot,
  profile: PlannerProfile,
  catalog: readonly PlannerExercise[],
  usedRunnerTypesThisWeek: readonly StrengthRunnerSlotType[],
): RankedCandidate[] {
  const protectedAreas = protectedAreasOf(profile);
  const preferredIds = new Set(profile.preferred_exercise_ids);
  const used = new Set<number>(usedRunnerTypesThisWeek);
  const light = slot.leg_damage_max !== "high";
  const scored: Scored[] = [];
  for (const exercise of catalog) {
    const traits = traitsOf(exercise);
    const preferred = preferredIds.has(exercise.exercise_id);
    // An own exercise comes into a plan when the user names it, never by itself.
    if (traits.derived && !preferred) continue;
    if (!fitsSlot(slot, exercise, traits)) continue;
    if (!profileOk(slot, exercise, traits, profile, preferred)) continue;
    const why: string[] = [`pattern:${traits.pattern}`];
    if (preferred) why.unshift("preferred");
    const runnerTypes = traits.runner_slot_types.filter(
      (t) => t !== 5 && t !== 7,
    );
    const freshRunner =
      profile.modules.running &&
      // Small places and runner places only: on a secondary lift the bonus put
      // renegade rows before the standard row (Kevin 23.12.2026).
      (slot.role === "accessory" || slot.runner_slot_type !== null) &&
      runnerTypes.some((t) => !used.has(t));
    if (freshRunner) why.push(`runner_type:${runnerTypes.join("+")}`);
    const mediumAreas = protectedAreas.filter(
      (a) => traits.area_load[a]?.level === "medium",
    );
    for (const a of mediumAreas) why.push(`protect_area_medium:${a}`);
    if (light) why.push(`leg_damage:${traits.leg_damage}`);
    const aboveLevel =
      levelRank(exercise.level) >= LEVEL_RANK.advanced ||
      exercise.exercise_id === "weighted-hanging-leg-raise";
    if (aboveLevel) why.push(ABOVE_LEVEL_WHY);
    // Main and secondary: external load before bodyweight and bands (F32
    // rank 5 sense; A-11: no band press as the gym's bench press).
    const bodyweightLift =
      slot.role !== "accessory" &&
      exercise.needs.every((n) => n === "resistance_bands");
    // "/" in the slot table (two patterns): the first is the slot's own, the
    // other the fallback (upper slot 4 = the other plane, R-F26-05). Runner
    // slots and "any leg pattern" slots take every pattern alike.
    const listed = slot.filter.patterns;
    // A curl on a towel or a ball is no reason to skip the loaded hip thrust.
    const unloadedCurl =
      listed.length === 2 &&
      listed[0] === "knee_flexion" &&
      traits.pattern === "knee_flexion" &&
      !exercise.needs.some((n) => LOADED.has(n));
    const loadedKneeExtension =
      traits.pattern === "knee_extension" &&
      exercise.needs.some((n) => LOADED.has(n));
    const patternRank =
      slot.runner_slot_type !== null
        ? 0
        : listed.length === 2
          ? unloadedCurl
            ? listed.length
            : Math.max(0, listed.indexOf(traits.pattern))
          : // The light full-body day: front thigh before the rest.
            listed[0] === "knee_extension" && listed.length > 2
            ? (traits.pattern === "squat" && traits.measure === "reps") ||
              loadedKneeExtension
              ? 0
              : 1
            : 0;
    // An easy start: squats on two legs before lunges, the wall push-up first
    // only for older users; and the pulldown before a pull-up with help while
    // nobody knows that the beginner can do any.
    const steep =
      (slot.role !== "accessory" &&
        startsEasy(profile, slot.filter.level_max) &&
        ((traits.pattern === "squat" &&
          traits.unilateral &&
          exercise.needs.length === 0) ||
          (exercise.exercise_id === "wall-push-up" &&
            (profile.age_years ?? 0) < OLDER_AGE_YEARS))) ||
      (slot.filter.level_max === "beginner" &&
        profile.pull_ups_known !== true &&
        EASIER_PULL_UPS.includes(exercise.exercise_id));
    const experienced =
      slot.filter.level_max !== null && slot.filter.level_max !== "beginner";
    // The first lift of an experienced user is one that takes real weight; for
    // the goal strength the barbell lifts themselves (25.12.2026).
    const mainRank =
      slot.role === "accessory" || !experienced
        ? 0
        : slot.role === "main" &&
            LIGHT_MAIN_LIFTS.has(exercise.exercise_id) &&
            placeOfSlot(slot, profile) === "gym"
          ? 2
          : profile.primary_goal === "strength" &&
              !STRENGTH_LIFTS.has(exercise.exercise_id)
            ? 1
            : 0;
    // In a gym the pulldown until the user named a number of pull-ups.
    const unknownPullUp =
      profile.pull_ups_known !== true &&
      FREE_PULL_UPS.has(exercise.exercise_id) &&
      placeOfSlot(slot, profile) === "gym";
    const tier = exerciseTier(exercise.exercise_id);
    const trunk = trunkRank(exercise, traits, slot, profile);
    const trunkOnly = slot.filter.patterns.every((p) => p === "core");
    scored.push({
      exercise,
      traits,
      preferred,
      why,
      key: [
        // Main and secondary: the slot's own pattern before a preferred
        // exercise and a fresh runner type (B-04, W3-09c: a wish of the
        // fallback plane never takes the slot that carries a weekly pattern,
        // R-F26-05; A-07); accessories (slots 4–6) take the wish and the
        // runner type first (R-F26-04).
        slot.role === "accessory" ? 0 : patternRank,
        preferred ? 0 : 1,
        !preferred && tier === "on_request" ? 1 : 0,
        startsBelowEquipment(
          exercise.exercise_id,
          slot.reps_max ?? slot.reps_min,
          profile,
        )
          ? 1
          : 0,
        // Before the spared area: only high load is ruled out there, so the
        // chest press comes before the wall push-up.
        substituteInGym(exercise, traits, slot, profile) ? 1 : 0,
        // A place for the trunk alone: before the runner bonus. Where the trunk
        // shares the place, the bonus keeps it in a runner's plan.
        // A hinge from the back alone, and raises on the bar for older users:
        // only where nothing else fits (expert review 25.12.2026); lifts on one
        // leg likewise for older users and a hip to protect.
        !preferred && lastChoice(exercise.exercise_id, profile, slot) ? 1 : 0,
        trunkOnly ? trunk : 0,
        freshRunner ? 0 : 1,
        trunkOnly ? 0 : trunk,
        mediumAreas.length,
        trainsItsPattern(exercise, traits) ? 0 : 1,
        // Stresstest 22: the planner knows two stages, so 1–3 years count as
        // "advanced"; an exercise for the advanced (handstand push-up,
        // archer push-up) comes after the others, still on the list.
        aboveLevel ? 1 : 0,
        slot.role === "accessory" ? patternRank : 0,
        slot.role !== "accessory" && !traits.compound ? 1 : 0,
        steep || unknownPullUp ? 1 : 0,
        mainRank,
        bodyweightLift ? 1 : 0,
        light ? DAMAGE_RANK[traits.leg_damage] : 0,
        // Kevin 05.12.2026: before the alphabet decides, where equipment
        // exists no pure bodyweight lift ahead of loaded ones on main and
        // secondary places, then the proven standard exercises (`level` is
        // "from which level on", so it never demotes a staple).
        slot.role !== "accessory" &&
        exercise.needs.length === 0 &&
        profile.environment !== "home" &&
        profile.environment !== "outdoor"
          ? 1
          : 0,
        tier === "core" ? 0 : 1,
        slot.role !== "accessory" && !STAPLES.has(exercise.exercise_id) ? 1 : 0,
      ],
    });
  }
  const seed = profile.variation_seed;
  const spread = (e: PlannerExercise): number =>
    seed === undefined ? 0 : spreadKey(seed, slot.slot_id, e.exercise_id);
  scored.sort((a, b) => {
    for (let i = 0; i < a.key.length; i += 1) {
      const d = (a.key[i] as number) - (b.key[i] as number);
      if (d !== 0) return d;
    }
    const s = spread(a.exercise) - spread(b.exercise);
    if (s !== 0) return s;
    return a.exercise.exercise_id < b.exercise.exercise_id ? -1 : 1;
  });
  return scored.map(({ exercise, traits, preferred, why }) => ({
    exercise,
    traits,
    preferred,
    why,
  }));
}
