/**
 * The engine's input for a run of this user, in one place: what a planned run
 * is written with and what the run card offers cannot differ. Pure.
 */
import {
  buildRunPrescription,
  referenceTempoZones,
  shorterRunLengths,
  type RunPlan,
  type RunPlanInput,
  type ShorterRunLengths,
} from "../../analytics/running/index.js";
import type {
  ArnoldDataset,
  ArnoldRun,
} from "../../shared/arnold-schema-v1.js";
import type { RunEnvironment, RunType } from "../../shared/run-contract.js";
import { experienceOf, plannedTotals, referenceOf } from "./views.js";
import { effectiveRunProfile } from "./week.js";

export interface RunWish {
  run_type: RunType;
  environment?: RunEnvironment;
  minutes?: number;
  meters?: number;
  fast_finish?: boolean;
  level?: number;
}

function planInput(
  data: ArnoldDataset,
  want: RunWish,
  today: string,
): RunPlanInput {
  const profile = data.runProfiles[0] ?? null;
  const zones = referenceTempoZones(referenceOf(profile), today);
  const read = effectiveRunProfile(data);
  return {
    run_type: want.run_type,
    environment:
      want.environment ?? profile?.preferred_environment ?? "outdoor",
    experience: experienceOf(read),
    experience_known: read?.running_experience_months != null,
    minutes: want.minutes ?? null,
    meters: want.meters ?? null,
    level: want.level ?? 0,
    paces: zones.value,
    pace_reason: zones.reason,
    hr_zones: null,
    fast_finish: want.fast_finish,
    alarms: profile?.alarm_settings
      ? { hr: profile.alarm_settings.hr, pace: profile.alarm_settings.pace }
      : null,
  };
}

export function prescribeRun(
  data: ArnoldDataset,
  want: RunWish,
  today: string,
): { plan: RunPlan; environment: RunEnvironment } {
  const input = planInput(data, want, today);
  return { plan: buildRunPrescription(input), environment: input.environment };
}

/** What a planned run can be shortened to; null without a planned time. */
export function shorterLengthsOf(
  data: ArnoldDataset,
  run: ArnoldRun,
  today: string,
): ShorterRunLengths | null {
  const total = run.prescription
    ? plannedTotals(run.prescription).total_s
    : null;
  if (total === null) return null;
  return shorterRunLengths(
    planInput(
      data,
      { run_type: run.run_type, environment: run.environment },
      today,
    ),
    Math.round(total / 60),
  );
}
