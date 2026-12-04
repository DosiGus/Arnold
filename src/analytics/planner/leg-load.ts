/**
 * Leg load of a day (ARN-WP, W2-01; Handbuch 4.2, F27, R-F27-01 to R-F27-05,
 * R-F50-13, R-F79-02, R-F106-04, E3-7 (a), U-b-15).
 *
 * - `none`: no leg set and no jumps.
 * - `light`: 1 to 5 whole leg sets, RIR >= 3 for every leg exercise, no
 *   high-damage exercise at RIR <= 2, at most 40 low contacts, no high or drop
 *   contacts.
 * - `heavy`: every other day with leg sets or jumps, and every day with
 *   something unknown (sets, RIR, exercise): the cautious direction.
 *
 * Calves, tibialis and hip flexors never trigger a level (they are no leg
 * muscles). Warm-up drill contacts count for the level (E3-7 (a)). Pure, no
 * I/O, no clock, no randomness.
 */
import {
  HEAVY_LEG_MIN_WORKING_SETS,
  HIGH_DAMAGE_HEAVY_RIR_MAX,
  LEG_MUSCLES,
  LIGHT_LEG_RIR_MIN,
  LIGHT_LEG_SETS_MAX,
  LIGHT_PLYO_CONTACTS_MAX,
} from "./constants.js";
import { isWorkingItem, legSetsOf } from "./set-count.js";
import type {
  CountedItem,
  ExerciseTraits,
  LegLoad,
  LegLoadLevel,
  LegLoadReason,
} from "./types.js";

const isLegMuscle = (muscle: string): boolean =>
  (LEG_MUSCLES as readonly string[]).includes(muscle);

/**
 * Leg load of one day. `traits` and `muscles` describe an exercise; an
 * exercise without muscles (empty `primary`) is unknown and makes the day
 * `heavy` (R-F27-05, R-F50-13, R-F79-02).
 */
export function legLoadOfDay(
  items: readonly CountedItem[],
  traits: (id: string) => ExerciseTraits,
  muscles: (id: string) => { primary: string[] },
): LegLoad {
  const reasons = new Set<LegLoadReason>();
  const contacts = { low: 0, high: 0, drop: 0 };
  let hasJumps = false;
  let unknown = false;
  let legWork = false;
  let highDamageLowRir = false;
  let legRirBelowLight = false;
  let statedRirBelowLight = false;

  const strengthItems: CountedItem[] = [];
  for (const item of items) {
    const trait = traits(item.exercise_id);

    if (trait.plyo !== null) {
      // Jumps and drills: contacts, never sets (R-F22-02).
      hasJumps = true;
      const sets = item.sets ?? (item.warmup_drill ? 1 : null);
      if (sets === null || item.reps_max === null) {
        unknown = true;
        reasons.add("unknown_sets");
        continue;
      }
      const perSet =
        item.reps_max *
        trait.plyo.contacts_per_rep *
        (trait.unilateral ? 2 : 1);
      contacts[trait.plyo.contact_class] += sets * perSet;
      continue;
    }
    if (item.warmup_drill) continue;

    const primary = muscles(item.exercise_id).primary;
    if (primary.length === 0) {
      unknown = true;
      reasons.add("unknown_exercise");
      continue;
    }
    strengthItems.push(item);

    const highDamage = trait.leg_damage === "high";
    if (!primary.some(isLegMuscle) && !highDamage) continue;
    if (!isWorkingItem(item)) continue;
    if (item.sets === null) {
      unknown = true;
      reasons.add("unknown_sets");
      continue;
    }
    if (item.sets === 0) continue;
    legWork = true;

    // Holds have no RIR target and no RIR effect (CountedItem.target_rir).
    if (item.target_seconds !== null) continue;
    if (item.target_rir === null) {
      // Unknown RIR counts like RIR <= 2 (R-F27-05).
      unknown = true;
      reasons.add("unknown_rir");
      legRirBelowLight = true;
      if (highDamage) highDamageLowRir = true;
      continue;
    }
    if (item.target_rir < LIGHT_LEG_RIR_MIN) {
      legRirBelowLight = true;
      statedRirBelowLight = true;
    }
    if (highDamage && item.target_rir <= HIGH_DAMAGE_HEAVY_RIR_MAX)
      highDamageLowRir = true;
  }

  const legSets = legSetsOf(strengthItems, muscles);
  if (legSets === null) unknown = true;
  const heavyBySets = legSets !== null && legSets >= HEAVY_LEG_MIN_WORKING_SETS;
  const heavyByContacts =
    contacts.low > LIGHT_PLYO_CONTACTS_MAX ||
    contacts.high > 0 ||
    contacts.drop > 0;

  if (heavyBySets) reasons.add("leg_sets_ge_6");
  if (statedRirBelowLight) reasons.add("leg_rir_below_light");
  if (highDamageLowRir) reasons.add("high_damage_rir");
  if (contacts.low > LIGHT_PLYO_CONTACTS_MAX) reasons.add("plyo_low_gt_40");
  if (contacts.high > 0 || contacts.drop > 0) reasons.add("plyo_high");

  let level: LegLoadLevel;
  if (
    unknown ||
    heavyBySets ||
    highDamageLowRir ||
    heavyByContacts ||
    legRirBelowLight
  ) {
    level = "heavy";
  } else if (!legWork && !hasJumps && (legSets ?? 0) === 0) {
    level = "none";
    reasons.add("no_leg_work");
  } else {
    // 1 to 5 leg sets (LIGHT_LEG_SETS_MAX), or only a few low jumps.
    level = "light";
    if ((legSets ?? 0) <= LIGHT_LEG_SETS_MAX) reasons.add("leg_sets_le_5");
  }

  return {
    level,
    leg_sets: legSets,
    plyo_contacts: hasJumps ? contacts : null,
    high_damage_low_rir: highDamageLowRir,
    unknown,
    reasons: [...reasons],
  };
}
