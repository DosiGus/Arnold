/**
 * Arnold's own choice of mobility exercises for the direct plan build
 * (`chooseMobilityExercises`, Kevin 09.12.2026): every length the setup
 * offers gives a routine the timing engine accepts, the morning routine
 * stays gentle, a session works mostly intense exercises, and the duties of
 * a place (feet, calf/ankle and hip for runners) are met.
 */
import { describe, expect, it } from "vitest";
import {
  chooseMobilityExercises,
  type MobilityChoiceSlot,
} from "../src/server/plan/mobility-sessions";
import { buildMobilityRoutine } from "../src/analytics/mobility/timing";
import {
  MOBILITY_INTENSE_IDS,
  mobilityExercise,
} from "../src/shared/mobility-catalog";

const slot = (over: Partial<MobilityChoiceSlot>): MobilityChoiceSlot => ({
  kind: "session",
  minutes: 20,
  areas: ["hips", "upper_back"],
  before: null,
  pre_training: false,
  require_feet: false,
  require_runner_type_7: false,
  ...over,
});

const areas = (ids: readonly string[]) =>
  new Set(ids.flatMap((id) => mobilityExercise(id)?.areas ?? []));

describe("chooseMobilityExercises", () => {
  it.each([
    ["morning", 5],
    ["morning", 10],
    ["morning", 15],
    ["session", 15],
    ["session", 20],
    ["session", 30],
    ["after_strength", 15],
    ["after_strength", 20],
    ["after_strength", 30],
  ] as const)(
    "%s, %i minutes: a routine the timing engine accepts",
    (kind, minutes) => {
      const ids = chooseMobilityExercises(slot({ kind, minutes }));
      expect(ids).not.toBeNull();
      const result = buildMobilityRoutine({
        kind: kind === "morning" ? "morning" : "session",
        minutes,
        exercise_ids: ids!,
      });
      expect(result.ok).toBe(true);
      if (kind === "morning")
        expect(ids!.some((id) => MOBILITY_INTENSE_IDS.has(id))).toBe(false);
      else
        expect(
          ids!.filter((id) => MOBILITY_INTENSE_IDS.has(id)).length,
        ).toBeGreaterThan(ids!.length / 2);
    },
  );

  it("meets the duties of a place and covers the stiff areas", () => {
    const ids = chooseMobilityExercises(
      slot({
        kind: "morning",
        minutes: 10,
        areas: ["neck", "lower_back"],
        require_feet: true,
        require_runner_type_7: true,
      }),
    )!;
    const touched = areas(ids);
    for (const area of ["feet", "calves_ankles", "hips", "neck", "lower_back"])
      expect(touched.has(area as never), area).toBe(true);
  });

  it("is deterministic, avoids the morning routine and varies by turn", () => {
    const base = slot({ minutes: 20 });
    expect(chooseMobilityExercises(base)).toEqual(
      chooseMobilityExercises(base),
    );
    const morning = chooseMobilityExercises(
      slot({ kind: "morning", minutes: 15 }),
    )!;
    const session = chooseMobilityExercises(base, { avoid: new Set(morning) })!;
    expect(session.some((id) => morning.includes(id))).toBe(false);
    const second = chooseMobilityExercises(base, { turn: 1 })!;
    expect(second).not.toEqual(chooseMobilityExercises(base, { turn: 0 }));
  });

  it("puts protected areas last and never chooses a warm-up block", () => {
    const ids = chooseMobilityExercises(slot({ areas: ["hips"] }), {
      protectedAreas: ["shoulders"],
    })!;
    expect(areas(ids).has("shoulders")).toBe(false);
    expect(
      chooseMobilityExercises(slot({ kind: "warmup", minutes: 3 })),
    ).toBeNull();
    expect(chooseMobilityExercises(slot({ minutes: 25 }))).toBeNull();
  });
});
