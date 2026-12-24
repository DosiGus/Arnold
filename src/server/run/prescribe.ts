/**
 * The engine's input for a run of this user, in one place: what a planned run
 * is written with and what the run card offers cannot differ. Pure.
 */
import {
  buildRunPrescription,
  referenceTempoZones,
  resizeRun,
  runHeadline,
  runInPlace,
  shorterRunLengths,
  type RunPlan,
  type RunPlanInput,
  type ShorterRunLengths,
} from "../../analytics/running/index.js";
import type {
  ArnoldDataset,
  ArnoldRun,
} from "../../shared/arnold-schema-v1.js";
import {
  RunPrescriptionSchema,
  type RunEnvironment,
  type RunPrescription,
  type RunType,
} from "../../shared/run-contract.js";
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
): ShorterRunLengths | null {
  const p = run.prescription;
  return p && plannedTotals(p).total_s !== null
    ? shorterRunLengths(p, experienceOf(effectiveRunProfile(data)))
    : null;
}

/** What a planned run becomes, in the fields of its row. */
export interface ChangedRun {
  prescription: RunPrescription;
  rationale: string | null;
  rules_version: string | null;
  warnings: string[];
}

/**
 * Another length or place for the same kind of run: it stays the run it is
 * (level, rhythm, faster finish). Null when it has to be prescribed anew.
 */
export function changePlannedRun(
  data: ArnoldDataset,
  run: ArnoldRun,
  want: { environment: RunEnvironment; minutes?: number },
  today: string,
): ChangedRun | null {
  let prescription = run.prescription;
  if (!prescription) return null;
  let rationale = run.rationale?.split("\n") ?? null;
  let rules_version = run.rules_version;
  const warnings: string[] = [];
  if (want.environment !== run.environment) {
    const { plan } = prescribeRun(
      data,
      {
        run_type: run.run_type,
        environment: want.environment,
        fast_finish: run.run_type === "long" && prescription.s.length === 2,
      },
      today,
    );
    if (!plan.ok) return null;
    prescription = runInPlace(
      prescription,
      plan.prescription,
      want.environment,
    );
    if (!prescription) return null;
    rationale = [...plan.rationale];
    rules_version = plan.rules_version;
    warnings.push(...plan.notes.map((n) => n.text));
  }
  if (want.minutes !== undefined) {
    const resized = resizeRun(
      prescription,
      experienceOf(effectiveRunProfile(data)),
      want.minutes,
    );
    if (!resized) return null;
    prescription = resized.prescription;
    if (resized.reason)
      warnings.unshift(
        `Gewünscht: ${want.minutes} Minuten, geplant: ${resized.minutes} Minuten. ${resized.reason}`,
      );
  }
  return {
    prescription: RunPrescriptionSchema.parse(prescription),
    rationale: rationale
      ? [runHeadline(prescription), ...rationale.slice(1)].join("\n")
      : null,
    rules_version,
    warnings,
  };
}
