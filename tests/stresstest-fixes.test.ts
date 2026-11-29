/**
 * Fixes for what the stress test in ChatGPT found on 29.11.2026: finishing a
 * setup a second time with another mobility answer, weights that are
 * unusual for the way they are counted, a big weight step at the limit, and
 * the hint for a heavy first set while the weight is unknown.
 */
import { describe, expect, it } from "vitest";
import { recordSetupMobilityProfile } from "../src/server/mobility/setup";
import { isUnusualSet } from "../src/shared/workout-contract";
import type { SessionProposal } from "../src/shared/workout-contract";
import { recommendProgression } from "../src/analytics/progression";
import { trainingDayOf } from "../src/views/model/training";

describe("finishing the setup again with another mobility answer", () => {
  const ids = async (
    calls: [Parameters<typeof recordSetupMobilityProfile>[1], boolean?][],
  ) => {
    const seen: string[] = [];
    const mobility = {
      updateProfile: async (input: unknown) => {
        seen.push((input as { request_id: string }).request_id);
        return { ok: true } as never;
      },
    };
    for (const [preference, mat] of calls)
      await recordSetupMobilityProfile(mobility, preference, "onb-1", {}, mat);
    return seen;
  };
  const no = { wants: false } as Parameters<
    typeof recordSetupMobilityProfile
  >[1];

  it("repeats the same write for the same answer and writes a changed answer anew", async () => {
    const [first, again, withMat, withoutMat] = await ids([
      [no],
      [no],
      [no, true],
      [no, false],
    ]);
    expect(again).toBe(first);
    expect(first).toMatch(/^setup-mobility-onb-1-[0-9a-f]{12}$/);
    expect(new Set([first, withMat, withoutMat]).size).toBe(3);
  });

  it("reports a refusal instead of swallowing it", async () => {
    const mobility = {
      updateProfile: async () =>
        ({ ok: false, error: { message: "abgelehnt" } }) as never,
    };
    await expect(
      recordSetupMobilityProfile(mobility, no, "onb-1", {}),
    ).rejects.toThrow("abgelehnt");
  });
});

describe("unusual values by the way a weight is counted", () => {
  it("asks about a dumbbell or bar weight nobody lifts, not about a full leg press", () => {
    expect(isUnusualSet({ load_kg: 500, load_basis: "per_implement" })).toBe(
      true,
    );
    expect(isUnusualSet({ load_kg: 120, load_basis: "per_implement" })).toBe(
      true,
    );
    expect(isUnusualSet({ load_kg: 60, load_basis: "per_implement" })).toBe(
      false,
    );
    expect(isUnusualSet({ load_kg: 400, load_basis: "total" })).toBe(true);
    expect(isUnusualSet({ load_kg: 300, load_basis: "total" })).toBe(false);
    expect(isUnusualSet({ load_kg: 450, load_basis: "machine_display" })).toBe(
      false,
    );
    expect(isUnusualSet({ load_kg: 501, load_basis: "machine_display" })).toBe(
      true,
    );
    // Without a known basis the general limit; repetitions as before.
    expect(isUnusualSet({ load_kg: 450 })).toBe(false);
    expect(isUnusualSet({ load_kg: 501 })).toBe(true);
    expect(isUnusualSet({ load_kg: null, reps: 101 })).toBe(true);
    expect(isUnusualSet({ load_kg: null, reps: 30 })).toBe(false);
  });
});

describe("at the limit, at the top of the range", () => {
  const input = (load: number, step: number, effort_rir: number | null) => ({
    sessions: [
      {
        date: "2026-11-29",
        effort_rir,
        sets: [1, 2, 3].map(() => ({ reps: 15, load_kg: load })),
      },
    ],
    load_basis: "machine_display" as const,
    rep_min: 12,
    rep_max: 15,
    step_kg: step,
  });
  const decide = (load: number, step: number, rir: number | null) => {
    const r = recommendProgression(input(load, step, rir));
    if (r.status !== "recommended") throw new Error(r.reason);
    return {
      decision: r.progression.decision,
      change: r.progression.change_kg,
      sets: r.sets.map((s) => [s.reps, s.load_kg]),
    };
  };

  it("keeps the weight when the next step is more than about 10 %", () => {
    // 20 kg on a machine with 5-kg steps: 25 % more is too much at the limit.
    expect(decide(20, 5, 0)).toEqual({
      decision: "top_reached",
      change: 0,
      sets: [
        [15, 20],
        [15, 20],
        [15, 20],
      ],
    });
  });

  it("still goes up one step where the step is small", () => {
    expect(decide(80, 5, 0)).toMatchObject({ decision: "increase", change: 5 });
  });

  it("goes up as before when it was not at the limit or not reported", () => {
    expect(decide(20, 5, 2)).toMatchObject({ decision: "increase", change: 5 });
    expect(decide(20, 5, null)).toMatchObject({
      decision: "increase",
      change: 5,
    });
  });
});

describe("heavy first set in the training card", () => {
  const exercise = (loads: (number | null)[]) => ({
    plan_item_id: "pi-1",
    exercise_id: "bench-press",
    exercise_name: "Bankdrücken",
    conventions: {
      load_basis: "total" as const,
      execution_mode: "bilateral_simultaneous" as const,
      implement_count: 1,
      reps_basis: "total" as const,
    },
    sets: loads.map((load_kg) => ({ reps: 5, load_kg, side: "both" as const })),
    source: "plan" as const,
    last_date: null,
    target_sets: loads.length,
    rep_min: 4,
    rep_max: 6,
    set_scheme: "top_backoff" as const,
    missing: [],
  });
  const day = (loads: (number | null)[]) =>
    trainingDayOf({
      plan_version_id: "pv-1",
      session_id: "s-1",
      session_name: "Bankdrücken & Rücken",
      session_order: 1,
      exercises: [exercise(loads)],
    } as SessionProposal).exercises[0]!;

  it("says what the scheme asks for while the weight is unknown or the same in every set", () => {
    expect(day([null, null, null, null]).schemeHint).toContain("10 % leichter");
    expect(day([80, 80, 80]).schemeHint).toContain("10 % leichter");
  });

  it("says nothing once the sets show the two weights", () => {
    expect(day([80, 72.5, 72.5])).not.toHaveProperty("schemeHint");
  });
});
