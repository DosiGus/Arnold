/**
 * Who gets no jumps: the one rule for the jump exercise in the strength
 * training (template-runner.ts) and for the running drills (run-routine.ts).
 * Cautious where something is unknown. Pure: no I/O, no clock.
 */
import { NO_JUMP_AREAS, protectedAreasOf } from "./candidates.js";
import { OLDER_AGE_YEARS } from "./constants.js";
import type { PlannerProfile } from "./types.js";

/** Why someone gets no jumps, the reason that lasts longest first. */
export type NoJumpsReason = "protected" | "age" | "break" | "new_runner";

/** More than three months without training, or never any. */
export const isLongBreak = (gap: string | null | undefined): boolean =>
  gap === "3to12m" || gap === "gt12m" || gap === "never";

/**
 * Null = jumps are fine: a runner with some experience who runs, is under
 * `OLDER_AGE_YEARS` and spares nothing in the legs or the lower back.
 */
export function noJumpsReasonOf(profile: PlannerProfile): NoJumpsReason | null {
  const run = profile.run;
  if (protectedAreasOf(profile).some((a) => NO_JUMP_AREAS.includes(a)))
    return "protected";
  if (profile.age_years !== null && profile.age_years >= OLDER_AGE_YEARS)
    return "age";
  if (run?.run_gap === "never") return "new_runner";
  if (profile.inactive_3m === true || isLongBreak(run?.run_gap)) return "break";
  if (
    run === null ||
    run.run_level === null ||
    run.run_level === "beginner" ||
    run.runs_regularly === false
  )
    return "new_runner";
  return null;
}
