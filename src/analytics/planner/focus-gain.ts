/**
 * Which chosen focus groups the plan really gives more sets than the same
 * week without a focus (stress test round 2, N5): only for those may a text
 * say "mehr Sätze". Counted as direct sets (a primary muscle of the group);
 * the week without a focus is the planner's own, each place filled with its
 * first candidate. Pure, no I/O.
 */
import { candidatesFor } from "./candidates.js";
import { planTemplate } from "./template.js";
import type {
  PlannerExercise,
  PlannerMode,
  PlannerProfile,
  StrengthRunnerSlotType,
} from "./types.js";

const FOCUS_MUSCLES: Record<string, readonly string[]> = {
  chest: ["chest"],
  back: ["lats", "upper_back", "traps"],
  shoulders: ["shoulders"],
  arms: ["biceps", "triceps", "forearms"],
  legs: ["quads", "hamstrings", "glutes", "adductors", "abductors"],
  legs_front: ["quads", "adductors"],
  legs_back: ["hamstrings"],
  glutes: ["glutes"],
  core: ["abs"],
  calves: ["calves"],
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
  for (const session of planTemplate(plain, mode, catalog).sessions) {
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
  return profile.focus_muscle_groups.filter(
    (name) => direct(planned, name) > direct(baseline, name),
  );
}
