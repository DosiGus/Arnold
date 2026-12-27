/**
 * Set counting of the planner (ARN-WP, W2-01; Handbuch 4.2, F22, F27, F106).
 * Two separate counts that must not be mixed up (U-a-6):
 * - `fractionalSets`: weekly volume per volume group, 1.0 for the group of a
 *   primary muscle, 0.5 for a group that only helps.
 * - `legSetsOf`: whole sets of every exercise with a leg muscle in
 *   `primary_muscles` (R-F27-01), no fractions, independent of `muscle_group`.
 * Unknown is not 0: a missing number of sets makes the result `null`.
 * Pure, no I/O, no clock, no randomness.
 */
import {
  HOLD_WORKING_SET_SHARE,
  LEG_MUSCLES,
  SECONDARY_SET_WEIGHT,
  SHOULDER_HELP_SET_WEIGHT,
  WORKING_SET_RIR_MAX,
} from "./constants.js";
import { traitRowOf } from "./exercise-traits.js";
import type { CountedItem, VolumeGroup } from "./types.js";

/** Muscle of the catalog vocabulary -> group, outside the legs (AB-10, W-10, W-19). */
const OTHER_GROUP: Readonly<Record<string, VolumeGroup>> = {
  chest: "chest",
  lats: "back",
  upper_back: "back",
  traps: "back",
  // lower_back is no group: a squat or deadlift loads it, but does not replace
  // a row or a pulldown (25.12.2026; before, leg days filled the back's sets).
  shoulders: "shoulders",
  biceps: "arms",
  triceps: "arms",
  forearms: "arms",
  // hip_flexors count with the trunk and never as a leg set (D-124, W-19).
  abs: "core",
  hip_flexors: "core",
  // tibialis is a small group like the calves, never a main group (W-10).
  calves: "calves",
  tibialis: "calves",
};

/**
 * Chain of a leg muscle with split legs (F106, R-F106-01, R-F106-05): the
 * knee-dominant side is `front`, the hip and knee-flexion side is `back`.
 * Adductors go to `front` (assumption, not named in E6).
 */
const LEG_CHAIN: Readonly<Record<string, "front" | "back">> = {
  quads: "front",
  adductors: "front",
  hamstrings: "back",
  glutes: "back",
  abductors: "back",
};

const isLegMuscle = (muscle: string): boolean =>
  (LEG_MUSCLES as readonly string[]).includes(muscle);

/**
 * Volume group of a muscle (AB-10, AB-11, R-F22-04). Leg muscles fall into
 * `legs`, or with split legs into `legs_front` / `legs_back` (by `chain`, else
 * by the muscle). Calves and tibialis are `calves`, hip flexors `core`.
 * `null` for a muscle outside the vocabulary.
 */
export function volumeGroupOf(
  muscle: string,
  legSplit: boolean,
  chain?: "front" | "back",
): VolumeGroup | null {
  if (isLegMuscle(muscle)) {
    if (!legSplit) return "legs";
    return (chain ?? LEG_CHAIN[muscle]) === "front"
      ? "legs_front"
      : "legs_back";
  }
  return OTHER_GROUP[muscle] ?? null;
}

/**
 * Does the item add working sets at all? Warm-up drills and jumps count 0
 * sets (R-F22-02; jumps act through contacts, E3-7). A set with a planned RIR
 * above `WORKING_SET_RIR_MAX` is no working set; holds have no RIR.
 */
export function isWorkingItem(item: CountedItem): boolean {
  if (item.warmup_drill) return false;
  if (traitRowOf(item.exercise_id)?.plyo) return false;
  if (item.target_seconds !== null) return true;
  return item.target_rir === null || item.target_rir <= WORKING_SET_RIR_MAX;
}

/**
 * Is a held set a working set? From `HOLD_WORKING_SET_SHARE` of the target
 * time on (U-b-42). For logged holds; a planned hold counts as planned.
 */
export function isWorkingHoldSet(
  heldSeconds: number,
  targetSeconds: number,
): boolean {
  return heldSeconds >= HOLD_WORKING_SET_SHARE * targetSeconds;
}

/**
 * Whole leg sets (R-F27-01): sum of the working sets of all exercises with a
 * leg muscle (quads, hamstrings, glutes, adductors, abductors) in
 * `primary_muscles`, independent of `muscle_group`. Deadlift counts, calves,
 * tibialis and hip flexors never do. `null` when a leg exercise has unknown
 * sets or an exercise is unknown (no muscles): unknown is not 0 (R-F27-05).
 */
export function legSetsOf(
  items: readonly CountedItem[],
  muscles: (id: string) => { primary: string[] },
): number | null {
  let total = 0;
  for (const item of items) {
    if (!isWorkingItem(item)) continue;
    const primary = muscles(item.exercise_id).primary;
    if (primary.length === 0) return null;
    if (!primary.some(isLegMuscle)) continue;
    if (item.sets === null) return null;
    total += item.sets;
  }
  return total;
}

/**
 * Fractional weekly sets per volume group (F22, R-F22-01): the group of a
 * primary muscle gets 1.0 per set, a group reached only through secondary
 * muscles 0.5 (shoulders a third, from presses only), however many of them. The lower back is no group. All leg
 * muscles together give at most 1.0 per set. With `legSplit` the legs fall
 * into `legs_front` and `legs_back`; the first leg muscle decides the chain of
 * a primary credit, and their sum is the unsplit `legs` (R-F106-04). A group is `null` when an exercise touching it
 * has unknown sets. An exercise without any muscle information cannot be
 * assigned to a group and is skipped here; the leg load treats it as unknown.
 */
export function fractionalSets(
  items: readonly CountedItem[],
  muscles: (id: string) => { primary: string[]; secondary: string[] },
  legSplit: boolean,
  /**
   * True only while the planner builds a week: pulls take part in the room of
   * the shoulders too, so the week gets no further overhead press for them.
   */
  pullsHelpShoulders = false,
): Partial<Record<VolumeGroup, number | null>> {
  const result: Partial<Record<VolumeGroup, number | null>> = {};
  for (const item of items) {
    if (!isWorkingItem(item)) continue;
    const { primary, secondary } = muscles(item.exercise_id);
    const credit = new Map<VolumeGroup, number>();
    // All leg muscles share one credit of 1.0 per set, so that with split legs
    // `legs_front + legs_back` equals the unsplit `legs` (R-F106-04, AB-11).
    let legCreditLeft = 1;
    const add = (muscle: string, weight: number) => {
      const group = volumeGroupOf(muscle, legSplit);
      if (group === null) return;
      let given = weight;
      if (isLegMuscle(muscle)) {
        given = Math.min(weight, legCreditLeft);
        legCreditLeft -= given;
      } else {
        // Muscles that only help give their group half a set together (the
        // shoulders a third), however many of them the catalog names (traps
        // and upper back of a deadlift).
        const most =
          weight === 1
            ? 1
            : group === "shoulders"
              ? SHOULDER_HELP_SET_WEIGHT
              : SECONDARY_SET_WEIGHT;
        given = Math.min(weight, most - (credit.get(group) ?? 0));
      }
      if (given > 0) credit.set(group, (credit.get(group) ?? 0) + given);
    };
    for (const muscle of new Set(primary)) add(muscle, 1);
    // Kevin 27.12.2026: only pressing helps the shoulders, their front part.
    // Rows and pulldowns count nothing; side and rear delts need their own.
    const helpsShoulders =
      pullsHelpShoulders ||
      [...primary, ...secondary].some((m) => m === "chest" || m === "triceps");
    for (const muscle of new Set(secondary))
      if (
        !primary.includes(muscle) &&
        (muscle !== "shoulders" || helpsShoulders)
      )
        add(muscle, SECONDARY_SET_WEIGHT);
    for (const [group, weight] of credit) {
      const before = result[group];
      if (before === null || item.sets === null) result[group] = null;
      else result[group] = (before ?? 0) + weight * item.sets;
    }
  }
  return result;
}
