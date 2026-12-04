/**
 * W3-09e: the candidates a slot offers never add leg work. A slot whose
 * representative has no leg work (no leg muscle in `primary_muscles`, no
 * high leg damage) lists none with leg work, on every day: the week may
 * lower a heavy day, and an extra leg pick would then raise it above the
 * skeleton (`leg_load_above_skeleton`).
 */
import { describe, expect, test } from "vitest";
import { candidatesFor } from "../src/analytics/planner/candidates";
import { traitsOf } from "../src/analytics/planner/exercise-traits";
import { LEG_MUSCLES } from "../src/analytics/planner/constants";
import { planTemplate } from "../src/analytics/planner/template";
import { B_CASES, CATALOG } from "./analytics-week-planner-fixtures";

const BY_ID = new Map(CATALOG.map((e) => [e.exercise_id, e]));
const legWork = (id: string) => {
  const e = BY_ID.get(id)!;
  return (
    e.primary_muscles.some((m) =>
      (LEG_MUSCLES as readonly string[]).includes(m),
    ) || traitsOf(e).leg_damage === "high"
  );
};

describe("W3-09e: candidates never add leg work", () => {
  test("a slot without leg work lists no leg exercise", () => {
    let checked = 0;
    for (const c of B_CASES) {
      const t = planTemplate(c.profile, c.mode, CATALOG);
      for (const s of t.sessions)
        for (const slot of s.slots) {
          const rep = slot.representative_id;
          if (!rep || legWork(rep)) continue;
          const offered = candidatesFor(slot, c.profile, CATALOG, []);
          expect(offered.map((x) => x.exercise_id)).toContain(rep);
          for (const o of offered)
            expect(legWork(o.exercise_id), `${c.id} ${slot.slot_id}`).toBe(
              false,
            );
          checked++;
        }
    }
    expect(checked).toBeGreaterThan(20);
  });
});
