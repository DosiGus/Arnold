/**
 * Which chosen focus groups the plan really gives more sets than the same
 * week without a focus (stress test round 2, N5): only for those may a text
 * say "mehr Sätze". Counted as direct sets (a primary muscle of the group);
 * the week without a focus is the planner's own, each place filled with its
 * first candidate. Pure, no I/O.
 */
import { candidatesFor } from "./candidates.js";
import { traitsOf } from "./exercise-traits.js";
import { planTemplate, type PlanTemplateOptions } from "./template.js";
import { FOCUS_MUSCLES } from "./template-volume.js";
import type {
  PlannerExercise,
  PlannerMode,
  PlannerProfile,
  StrengthRunnerSlotType,
} from "./types.js";

/** What a chosen part of a focus trains directly. */
const PART_TRAINS: Record<
  string,
  { group: string; test: (e: PlannerExercise) => boolean }
> = {
  back_width: {
    group: "back",
    test: (e) =>
      e.primary_muscles.includes("lats") ||
      traitsOf(e).pattern === "pull_vertical",
  },
  back_thickness: {
    group: "back",
    test: (e) =>
      e.primary_muscles.includes("upper_back") ||
      traitsOf(e).pattern === "pull_horizontal",
  },
  shoulders_side: {
    group: "shoulders",
    test: (e) => traitsOf(e).delt_head === "side",
  },
  shoulders_rear: {
    group: "shoulders",
    test: (e) => traitsOf(e).delt_head === "rear",
  },
  biceps: { group: "arms", test: (e) => e.primary_muscles.includes("biceps") },
  triceps: {
    group: "arms",
    test: (e) => e.primary_muscles.includes("triceps"),
  },
};

export interface FocusPosition {
  exercise_id: string;
  /** Null = unknown; it counts for neither side. */
  sets: number | null;
}

/** The focus names of the profile whose direct sets the plan raises. */
export function focusGainOf(
  profile: PlannerProfile,
  mode: PlannerMode,
  catalog: readonly PlannerExercise[],
  planned: readonly FocusPosition[],
  options: PlanTemplateOptions = {},
): string[] {
  if (profile.focus_muscle_groups.length === 0) return [];
  const plain: PlannerProfile = {
    ...profile,
    focus_muscle_groups: [],
    focus_detail: [],
  };
  const byId = new Map(catalog.map((e) => [e.exercise_id, e]));
  const baseline: FocusPosition[] = [];
  const used: StrengthRunnerSlotType[] = [];
  for (const session of planTemplate(plain, mode, catalog, options).sessions) {
    const taken = new Set<string>();
    for (const slot of session.slots) {
      if (slot.sets_target <= 0) continue;
      const exercise = candidatesFor(slot, plain, catalog, used).find(
        (c) => !taken.has(c.exercise_id),
      );
      if (!exercise) continue;
      taken.add(exercise.exercise_id);
      baseline.push({
        exercise_id: exercise.exercise_id,
        sets: slot.sets_target,
      });
    }
  }
  const direct = (positions: readonly FocusPosition[], name: string) => {
    const muscles = FOCUS_MUSCLES[name] ?? [];
    return positions.reduce(
      (sum, p) =>
        byId
          .get(p.exercise_id)
          ?.primary_muscles.some((m) => muscles.includes(m))
          ? sum + (p.sets ?? 0)
          : sum,
      0,
    );
  };
  // A chosen part without any exercise of its own gained nothing, whatever the
  // rest of its group got (stress test 27.12.2026: width with dumbbells only).
  const partEmpty = (name: string) =>
    (profile.focus_detail ?? []).some((detail) => {
      const part = PART_TRAINS[detail];
      return (
        part?.group === name &&
        !planned.some((p) => {
          const exercise = byId.get(p.exercise_id);
          return exercise !== undefined && p.sets !== 0 && part.test(exercise);
        })
      );
    });
  return profile.focus_muscle_groups.filter(
    (name) =>
      direct(planned, name) > direct(baseline, name) && !partEmpty(name),
  );
}
