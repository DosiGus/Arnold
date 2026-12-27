/**
 * The steps of a run as the plan proposal shows them, before any week is
 * planned (live test 27.12.2026: threshold intervals stood there as "60 Min."
 * without the number of blocks or the rests). Only runs that change their
 * pace; the engine that later builds the run works the steps out. Pure.
 */
import type { RunSessionTemplate, RunType } from "../../shared/run-contract.js";
import type { RunExperience } from "./catalog.js";
import { buildRunPrescription } from "./prescription.js";
import { runSteps } from "./run-steps.js";

const CHANGES_PACE: ReadonlySet<RunType> = new Set<RunType>([
  "progression",
  "tempo",
  "threshold_intervals",
  "intervals",
  "repetitions",
  "hills",
  "fartlek",
  "run_walk",
]);

/** Null for a steady run and for one without stored minutes or a fixed step. */
export function planRunSteps(
  run: {
    readonly run_type: RunType;
    readonly template: RunSessionTemplate;
  },
  experience: RunExperience,
): string[] | null {
  if (!CHANGES_PACE.has(run.run_type) || !run.template.minutes) return null;
  const [min, max] = run.template.minutes;
  if (min !== max) return null;
  const plan = buildRunPrescription({
    run_type: run.run_type,
    environment: run.template.environment ?? "outdoor",
    experience,
    level: run.template.level ?? 0,
    minutes: max,
  });
  return plan.ok ? runSteps(plan.prescription) : null;
}
