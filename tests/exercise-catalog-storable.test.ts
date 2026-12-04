/**
 * Every catalog exercise can be planned with its own default values: the
 * plan validation (the one create_training_plan runs) raises no error for it,
 * on route v1 and v2 (W3-09k, B-02).
 */
import { describe, expect, it } from "vitest";
import { STARTER_EXERCISES } from "../src/shared/exercise-starter-catalog";
import { catalogRow } from "../src/server/account/catalog";
import { validatePlannedExercise } from "../src/server/plan/validation";
import type { PlannedExercise } from "../src/shared/plan-contract";

describe("catalog exercises with their default values", () => {
  it("are storable without a validation error", () => {
    const bad: string[] = [];
    for (const starter of STARTER_EXERCISES) {
      const row = catalogRow(starter, "2026-12-04T10:00:00.000Z");
      const planned: PlannedExercise = {
        plan_item_id: "item-1",
        session_id: "session-1",
        exercise_id: row.exercise_id,
        exercise_name: row.name_de,
        exercise_equipment: row.equipment,
        exercise_primary_muscle: row.primary_muscle,
        exercise_active: true,
        exercise_order: 1,
        target_sets: 3,
        rep_min: 8,
        rep_max: 12,
        target_load_kg: null,
        target_load_basis: row.default_load_basis,
        target_execution_mode: row.default_execution_mode,
        target_implement_count: row.default_implement_count,
        rest_seconds: 90,
        notes: null,
        exercise_role: null,
        target_rir: null,
        set_scheme: null,
        status: "active",
        row_revision: 1,
      };
      for (const route of ["v1", "v2"] as const) {
        const errors = validatePlannedExercise(planned, row, route).filter(
          (i) => i.severity === "error",
        );
        if (errors.length > 0)
          bad.push(`${row.exercise_id}/${route}: ${errors[0]!.code}`);
      }
    }
    expect(bad).toEqual([]);
  });
});
