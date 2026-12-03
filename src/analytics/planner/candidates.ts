/**
 * Candidates for one slot of a session (ARN-WP, W2-05; Handbuch 4.3, 6.3).
 *
 * `candidatesFor` lists up to eight catalog exercises that may fill a slot,
 * best first. Filters (E3 3.1, F32, F72): `kind strength` only, equipment of
 * the place, level, avoided exercises, no `area_load high` in a protected
 * area, no jumps or fast lifts when knee, hip, lower back or ankle are
 * protected (R-F72-05), `main_ok` on main, no hold exercises on main and
 * secondary slots (6.3, OR-35). Shoulder and arm slots filter on
 * `isolation_group` (4.2). A preferred exercise that fits is always listed
 * (R-F31-01). Pure: no clock, no randomness, no I/O.
 */
import { traitsOf } from "./exercise-traits.js";
import type {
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

/** Most candidates per slot (4.8 BriefWeek). */
export const CANDIDATES_MAX = 8;
/** Fewer than this many candidates: hint instead of an A/B change (E3 3.3). */
export const FEW_CANDIDATES_BELOW = 3;

/**
 * Filter fields the contract of `SessionSlot.filter` does not have yet
 * (Vertragsänderung, see the W2-05 report). They travel on the slot object
 * as optional extra properties; a slot without them filters as before.
 */
export interface SlotFilterExtra {
  /** `isolation_upper` only from these groups (4.2); null = any group. */
  isolation_groups?: Array<"shoulder" | "arms" | "chest_back"> | null;
  /** At least one of these muscles in `primary_muscles` (Trizeps, Bizeps). */
  primary_muscles_any?: string[] | null;
  /** Unilateral execution or a machine (fb_b slot 4). */
  unilateral_or_machine?: boolean;
  /** Squats must be unilateral; other patterns pass (lower_heavy 3). */
  squat_unilateral_only?: boolean;
  /** Allowed `leg_damage` values (lower_light 2: medium only). */
  leg_damage_in?: LegDamage[] | null;
  /** Exercises excluded by the template (lower_light 3: no nordic-curl). */
  exclude_ids?: string[];
}

/** A slot as W2-05 builds it: the contract slot plus the extra filter. */
export type PlannedSlot = SessionSlot & {
  filter: SessionSlot["filter"] & SlotFilterExtra;
};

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
 * Equipment of a place. Gym: everything. Home: what the user owns. Outdoor:
 * owned plus bars. Null place: smallest common set (home, F107).
 */
export function equipmentOk(
  exercise: PlannerExercise,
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
  if (exercise.status !== "active" || exercise.kind !== "strength")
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
    traits.pattern === "isolation_upper" &&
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
  // R-F31-06: a preferred exercise may sit above the level.
  if (
    !preferred &&
    slot.filter.level_max !== null &&
    levelRank(exercise.level) > LEVEL_RANK[slot.filter.level_max]
  )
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

interface Scored {
  exercise: PlannerExercise;
  traits: ExerciseTraits;
  preferred: boolean;
  key: number[];
  why: string[];
}

/**
 * Up to eight candidates, best first. Order: preferred exercises, then
 * (for runner and accessory slots) an unused runner type this week, then
 * no medium load in a protected area, then compound before isolation on
 * main and secondary slots, external load before bodyweight there, lower `leg_damage` on
 * light slots; ties by `exercise_id` ascending (Festlegungen zu 4.3 Nr. 4).
 */
export function candidatesFor(
  slot: SessionSlot,
  profile: PlannerProfile,
  catalog: readonly PlannerExercise[],
  usedRunnerTypesThisWeek: readonly StrengthRunnerSlotType[],
): Candidate[] {
  return rankedCandidates(
    slot as PlannedSlot,
    profile,
    catalog,
    usedRunnerTypesThisWeek,
  )
    .slice(0, CANDIDATES_MAX)
    .map((s) => ({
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
    if (!fitsSlot(slot, exercise, traits)) continue;
    if (!profileOk(slot, exercise, traits, profile, preferred)) continue;
    const why: string[] = [`pattern:${traits.pattern}`];
    if (preferred) why.unshift("preferred");
    const runnerTypes = traits.runner_slot_types.filter(
      (t) => t !== 5 && t !== 7,
    );
    const freshRunner =
      profile.modules.running &&
      slot.role !== "main" &&
      runnerTypes.some((t) => !used.has(t));
    if (freshRunner) why.push(`runner_type:${runnerTypes.join("+")}`);
    const mediumAreas = protectedAreas.filter(
      (a) => traits.area_load[a]?.level === "medium",
    );
    for (const a of mediumAreas) why.push(`protect_area_medium:${a}`);
    if (light) why.push(`leg_damage:${traits.leg_damage}`);
    // Main and secondary: external load before bodyweight (F32 rank 5 sense).
    const bodyweightLift =
      slot.role !== "accessory" && exercise.needs.length === 0;
    scored.push({
      exercise,
      traits,
      preferred,
      why,
      key: [
        preferred ? 0 : 1,
        freshRunner ? 0 : 1,
        mediumAreas.length,
        slot.role !== "accessory" && !traits.compound ? 1 : 0,
        bodyweightLift ? 1 : 0,
        light ? DAMAGE_RANK[traits.leg_damage] : 0,
      ],
    });
  }
  scored.sort((a, b) => {
    for (let i = 0; i < a.key.length; i += 1) {
      const d = (a.key[i] as number) - (b.key[i] as number);
      if (d !== 0) return d;
    }
    return a.exercise.exercise_id < b.exercise.exercise_id ? -1 : 1;
  });
  return scored.map(({ exercise, traits, preferred, why }) => ({
    exercise,
    traits,
    preferred,
    why,
  }));
}
