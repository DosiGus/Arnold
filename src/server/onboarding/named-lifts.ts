/**
 * The lifts the user gave a weight or a maximum for belong in the proposal:
 * goals and start weights hang on them. The brief already puts them first and
 * asks for them, but the model has been seen to keep its earlier choices, so
 * the proposal places a missing one itself. A pick the user asked for
 * (`preferred_exercise_ids`) stays, and an avoided lift is no candidate.
 */
import { candidatesFor } from "../../analytics/planner/candidates.js";
import type { PlannerExercise } from "../../analytics/planner/types.js";
import type { PlannedScaffold } from "../plan/scaffold.js";

type Pick = { slot_id: string; exercise_id: string };

/** The picks with every placeable named lift in; the same array if none. */
export function keepNamedLifts<T extends Pick>(
  scaffold: PlannedScaffold,
  picks: readonly T[],
  catalog: readonly PlannerExercise[],
  named: ReadonlySet<string>,
  preferred: ReadonlySet<string>,
): readonly T[] {
  const bySlot = new Map(picks.map((pick) => [pick.slot_id, pick]));
  const places = scaffold.template.sessions.flatMap((session) => {
    const ids = session.slots.map((slot) => slot.slot_id);
    return session.slots.map((slot) => ({
      slot,
      ids,
      offered: candidatesFor(slot, scaffold.profile, catalog, []).map(
        (c) => c.exercise_id,
      ),
    }));
  });
  let changed = false;
  for (const lift of named) {
    if ([...bySlot.values()].some((p) => p.exercise_id === lift)) continue;
    const free = places
      .filter(({ slot, ids, offered }) => {
        const pick = bySlot.get(slot.slot_id);
        return (
          pick !== undefined &&
          offered.includes(lift) &&
          !named.has(pick.exercise_id) &&
          !preferred.has(pick.exercise_id) &&
          !ids.some((id) => bySlot.get(id)?.exercise_id === lift)
        );
      })
      // Where the planner ranks the lift highest.
      .sort((a, b) => a.offered.indexOf(lift) - b.offered.indexOf(lift));
    const place = free[0];
    if (!place) continue;
    const pick = bySlot.get(place.slot.slot_id)!;
    bySlot.set(place.slot.slot_id, { ...pick, exercise_id: lift });
    changed = true;
  }
  return changed ? picks.map((pick) => bySlot.get(pick.slot_id)!) : picks;
}
