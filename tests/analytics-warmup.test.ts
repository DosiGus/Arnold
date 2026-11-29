/**
 * Warm-up sets before the first working set (Stufe 3). All data is invented.
 */
import { describe, expect, it } from "vitest";
import { warmupSets } from "../src/analytics/warmup";

const barbell = (load_kg: number | null, reps: number) =>
  warmupSets({ load_kg, reps, load_basis: "total", step_kg: 2.5 });

describe("warm-up sets", () => {
  it("ramps a heavy set in three steps with few repetitions", () => {
    expect(barbell(100, 5)).toEqual([
      { reps: 5, load_kg: 50 },
      { reps: 3, load_kg: 70 },
      { reps: 1, load_kg: 85 },
    ]);
  });

  it("ramps a set of seven or more repetitions in two steps", () => {
    expect(barbell(60, 10)).toEqual([
      { reps: 8, load_kg: 30 },
      { reps: 3, load_kg: 45 },
    ]);
  });

  it("rounds down to the equipment's step", () => {
    expect(barbell(82.5, 8)).toEqual([
      { reps: 8, load_kg: 40 },
      { reps: 3, load_kg: 60 },
    ]);
    expect(
      warmupSets({
        load_kg: 16,
        reps: 10,
        load_basis: "per_implement",
        step_kg: 2,
      }),
    ).toEqual([
      { reps: 8, load_kg: 8 },
      { reps: 3, load_kg: 12 },
    ]);
  });

  it("leaves out a step that is not heavier than the one before or is the working weight", () => {
    // 5 kg on a machine with 5-kg steps: nothing lighter exists.
    expect(
      warmupSets({
        load_kg: 5,
        reps: 10,
        load_basis: "machine_display",
        step_kg: 5,
      }),
    ).toEqual([]);
    // 10 kg: 50 % is 5, 75 % rounds down to 5 again and is left out.
    expect(
      warmupSets({
        load_kg: 10,
        reps: 10,
        load_basis: "machine_display",
        step_kg: 5,
      }),
    ).toEqual([{ reps: 8, load_kg: 5 }]);
  });

  it("never asks for more warm-up repetitions than the working set", () => {
    expect(barbell(100, 2).map((s) => s.reps)).toEqual([2, 2, 1]);
  });

  it("has none without a weight Arnold can scale", () => {
    expect(barbell(null, 8)).toEqual([]);
    expect(barbell(0, 8)).toEqual([]);
    for (const load_basis of [
      "bodyweight_only",
      "assistance",
      "added",
    ] as const)
      expect(
        warmupSets({ load_kg: 20, reps: 8, load_basis, step_kg: 2.5 }),
      ).toEqual([]);
  });
});
