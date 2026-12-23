/**
 * `get_exercise_alternatives` (OBP-005, app only): what the plan's cards offer
 * when the user swaps or adds an exercise. Read only; the change itself is
 * `update_plan_draft` with `replace_plan_exercise` or `add_plan_exercise`.
 */
import { z } from "zod";
import { ArnoldIdSchema } from "./arnold-schema-v1.js";

export const ExerciseAlternativesInputSchema = z
  .strictObject({
    /** Swapping: a position of the setup's draft, or of the version below. */
    plan_item_id: ArnoldIdSchema.optional(),
    /** Adding: the session the exercise would join. */
    session_id: ArnoldIdSchema.optional(),
    /** The plan screen of the dashboard: the user's own version. */
    plan_version_id: ArnoldIdSchema.optional(),
  })
  .refine(
    (input) =>
      (input.plan_item_id === undefined) !== (input.session_id === undefined),
    { message: "Genau eines: plan_item_id oder session_id." },
  );
export type ExerciseAlternativesInput = z.infer<
  typeof ExerciseAlternativesInputSchema
>;

export const ExerciseAlternativesSchema = z.strictObject({
  plan_item_id: ArnoldIdSchema.optional(),
  /** Up to six, best first; empty when adding, or when none fits. */
  alternatives: z
    .array(
      z.strictObject({
        exercise_id: ArnoldIdSchema,
        name_de: z.string(),
        equipment_label: z.string(),
      }),
    )
    .max(6),
  /**
   * Every exercise the user may pick here, by the same filters: what the
   * card's search looks through. The card knows the catalog's names; only
   * the user's own exercises carry theirs.
   */
  offered: z
    .array(
      z.strictObject({
        exercise_id: ArnoldIdSchema,
        /** A hold exercise: its usual seconds. */
        hold_s: z.number().int().positive().optional(),
        name_de: z.string().optional(),
        equipment_label: z.string().optional(),
      }),
    )
    .default([]),
});
export type ExerciseAlternatives = z.infer<typeof ExerciseAlternativesSchema>;
