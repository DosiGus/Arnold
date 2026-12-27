import type { ArnoldLoadBasis } from "../shared/arnold-schema-v1.js";

/**
 * Warm-up sets before the first working set of a heavy exercise (Stufe 3):
 * a short ramp of lighter sets with few repetitions, so the working weight
 * is not the first load the body meets. They prepare and must not tire.
 *
 * Practice of strength training, not a study result; the shares and
 * repetitions are Arnold's product decision:
 *
 *   working sets of up to 6 repetitions (heavy):  50 % × 5, 70 % × 3, 85 % × 1
 *   working sets of 7 or more repetitions:        50 % × 8, 75 % × 3
 *
 * Only where there is a weight Arnold can scale: a bar, dumbbells or a
 * machine. Not for bodyweight, assistance or added weight (a weighted
 * pull-up warms up with the body alone, which Arnold does not prescribe).
 * Nor for a bar or dumbbells below 12 kg: 4 and 6 kg before a goblet squat
 * with 10 kg prepare nothing (live test 27.12.2026).
 * Weights go down to the equipment's step; a ramp set that would not be
 * lighter than the next one, or is not lighter than the working set, is left
 * out. Unknown stays unknown: without a working weight there is no ramp.
 * Pure and deterministic.
 */

export const WARMUP_VERSION = "1.1.0";

/** Up to this many working repetitions the ramp is the heavy one. */
export const WARMUP_HEAVY_REPS = 6;

/** Free weights below this need no ramp, in their own load basis (kg). */
export const WARMUP_MIN_LOAD_KG = 12;

const HEAVY_RAMP = [
  { share: 0.5, reps: 5 },
  { share: 0.7, reps: 3 },
  { share: 0.85, reps: 1 },
] as const;
const MODERATE_RAMP = [
  { share: 0.5, reps: 8 },
  { share: 0.75, reps: 3 },
] as const;

export interface WarmupInput {
  /** Weight of the first working set, in the load basis; null when unknown. */
  load_kg: number | null;
  /** Repetitions of the first working set. */
  reps: number;
  load_basis: ArnoldLoadBasis;
  /** The smallest weight step of the equipment. */
  step_kg: number;
}

export interface WarmupSet {
  reps: number;
  load_kg: number;
}

const scalable = (basis: ArnoldLoadBasis) =>
  basis === "total" || basis === "per_implement" || basis === "machine_display";

const kg = (value: number) => Math.round(value * 100) / 100;

export function warmupSets(input: WarmupInput): WarmupSet[] {
  const { load_kg: load, step_kg: step } = input;
  if (!scalable(input.load_basis)) return [];
  if (load === null || !Number.isFinite(load) || load <= 0) return [];
  if (input.load_basis !== "machine_display" && load < WARMUP_MIN_LOAD_KG)
    return [];
  if (!(step > 0) || !(input.reps > 0)) return [];
  const ramp = input.reps <= WARMUP_HEAVY_REPS ? HEAVY_RAMP : MODERATE_RAMP;
  const sets: WarmupSet[] = [];
  for (const { share, reps } of ramp) {
    const weight = kg(Math.floor((load * share) / step + 1e-9) * step);
    if (weight <= 0 || weight >= load) continue;
    if (sets.length && weight <= sets[sets.length - 1].load_kg) continue;
    // Never more warm-up repetitions than the working set asks for.
    sets.push({ reps: Math.min(reps, input.reps), load_kg: weight });
  }
  return sets;
}
