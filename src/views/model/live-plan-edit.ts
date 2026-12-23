/**
 * Editing the active plan from the plan screen (Kevin, 23.12.2026): an
 * active plan is never written; the first change makes a draft of it
 * (`create_plan_version`), where every position has a new id. This carries a
 * change meant for the active plan over to that draft. Pure, no I/O.
 */
import type {
  PlanEdit,
  TrainingPlanVersion,
} from "../../shared/plan-contract.js";

const activeItems = (plan: TrainingPlanVersion) =>
  new Map(
    plan.sessions.map((s) => [
      s.session_id,
      s.exercises.filter((e) => e.status === "active"),
    ]),
  );

/**
 * Position ids of `from` → ids of the same positions in its copy `to`
 * (same session, same place, same exercise). Null when the copy does not
 * mirror the source: then nothing may be written.
 */
export function itemIdMap(
  from: TrainingPlanVersion,
  to: TrainingPlanVersion,
): Map<string, string> | null {
  const copy = activeItems(to);
  const out = new Map<string, string>();
  for (const [sessionId, items] of activeItems(from)) {
    const twins = copy.get(sessionId);
    if (!twins || twins.length !== items.length) return null;
    for (const [i, item] of items.entries()) {
      const twin = twins[i]!;
      if (twin.exercise_id !== item.exercise_id) return null;
      out.set(item.plan_item_id, twin.plan_item_id);
    }
  }
  return out;
}

const swapIds = (value: unknown, ids: Map<string, string>): unknown => {
  if (typeof value === "string") return ids.get(value) ?? value;
  if (Array.isArray(value)) return value.map((v) => swapIds(v, ids));
  if (value && typeof value === "object")
    return Object.fromEntries(
      Object.entries(value).map(([k, v]) => [k, swapIds(v, ids)]),
    );
  return value;
};

/** The same edits, aimed at the draft made from the plan they were meant for. */
export function editsForDraft(
  edits: PlanEdit[],
  from: TrainingPlanVersion,
  to: TrainingPlanVersion,
): PlanEdit[] | null {
  const ids = itemIdMap(from, to);
  return ids ? (swapIds(edits, ids) as PlanEdit[]) : null;
}
