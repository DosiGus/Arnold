/**
 * `get_exercise_alternatives` (OBP-005, app only): what the setup's proposal
 * card offers when the user swaps one exercise of the draft. Read only; the
 * swap itself is `update_plan_draft` with `replace_plan_exercise`.
 */
import { z } from "zod";
import { ArnoldIdSchema } from "./arnold-schema-v1.js";

export const ExerciseAlternativesInputSchema = z.strictObject({
  /** A position of the setup's draft, or of the plan version named below. */
  plan_item_id: ArnoldIdSchema,
  /** The plan screen of the dashboard: the user's own version the position is in. */
  plan_version_id: ArnoldIdSchema.optional(),
});
export type ExerciseAlternativesInput = z.infer<
  typeof ExerciseAlternativesInputSchema
>;

export const ExerciseAlternativesSchema = z.strictObject({
  plan_item_id: ArnoldIdSchema,
  /** Up to six, best first; none fit the place, the session or the avoided. */
  alternatives: z
    .array(
      z.strictObject({
        exercise_id: ArnoldIdSchema,
        name_de: z.string(),
        equipment_label: z.string(),
      }),
    )
    .max(6),
});
export type ExerciseAlternatives = z.infer<typeof ExerciseAlternativesSchema>;
