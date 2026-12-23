/**
 * The run details of the setup, handed to the run service as an ordinary
 * `update_run_profile` write once the setup is finished.
 *
 * Nothing here touches a table: the run service checks the caller, the
 * revision and the request id like for any other run profile write.
 */
import type { OnboardingRun } from "../../shared/onboarding-contract.js";
import type { RunService } from "../run/service.js";
import {
  RUN_ENVIRONMENT_WITHOUT_ANSWER,
  runningMonthsOf,
  runsPerWeekOf,
} from "../../shared/run-start.js";

/**
 * The run goal the run profile stores when the setup named none. Since
 * Onboarding 2.0 (D-01) the goal is optional, but the run profile keeps
 * one; "fitness" is the goal without a race distance, so nothing is
 * invented: no distance, no date, no target time.
 */
export const RUN_GOAL_WITHOUT_ANSWER = "fitness" as const;

/**
 * How long the user has been running, from the card's answer. A number the
 * profile holds that says the same stays; "under a year" names none and
 * clears one that says more. No answer writes nothing.
 */
function experienceMonths(run: OnboardingRun, stored: number | null) {
  const years = run.background?.years;
  if (years === undefined) return {};
  const least = runningMonthsOf(run);
  if (least === null)
    return stored !== null && stored >= 12
      ? { running_experience_months: null }
      : {};
  const agrees =
    stored !== null && stored >= least && (years === "gt3" || stored <= 36);
  return { running_experience_months: agrees ? stored : least };
}

/**
 * The `update_run_profile` fields the setup answered; names are the run
 * contract's. The long-run limit goes along only in planner v2 (W4-01); the
 * old route's run service refuses it.
 */
function wanted(run: OnboardingRun) {
  return {
    goal: run.goal ?? RUN_GOAL_WITHOUT_ANSWER,
    // Planning settings only: a cautious start from the running status when
    // the user named no number. Minutes and the longest run stay unknown.
    runs_per_week: runsPerWeekOf(run) ?? 2,
    preferred_environment:
      run.preferred_environment ?? RUN_ENVIRONMENT_WITHOUT_ANSWER,
    ...(run.base_minutes_per_week !== undefined
      ? { base_minutes_per_week: run.base_minutes_per_week }
      : {}),
    ...(run.longest_run_4w_min !== undefined
      ? { longest_run_4w_min: run.longest_run_4w_min }
      : {}),
    ...(run.race_date !== undefined ? { race_date: run.race_date } : {}),
    ...(run.target_time_s !== undefined
      ? { target_time_s: run.target_time_s }
      : {}),
    ...(run.reference !== undefined ? { reference: run.reference } : {}),
    ...(run.long_run_minutes_max !== undefined
      ? { long_run_minutes_max: run.long_run_minutes_max }
      : {}),
    ...(run.long_run_minutes_firm !== undefined
      ? { long_run_minutes_firm: run.long_run_minutes_firm }
      : {}),
  };
}

/**
 * Writes the setup's run answers into the user's run profile: creates it, or
 * changes the existing one on its current revision. Repeating the call after
 * it went through does nothing (the stored profile already holds the values),
 * and a retry of an interrupted write uses the same request id.
 */
export async function recordSetupRunProfile(
  runs: Pick<RunService, "dataset" | "execute"> & {},
  run: OnboardingRun,
  sessionId: string,
  context: unknown,
  /**
   * The run answers a finished setup changed: only these are written, so
   * what the user changed in the run profile since stays.
   */
  changed?: readonly string[],
): Promise<void> {
  const existing = (await runs.dataset(context)).runProfiles[0] ?? null;
  const all = {
    ...wanted(run),
    ...experienceMonths(run, existing?.running_experience_months ?? null),
  };
  const fields: Partial<typeof all> =
    changed && existing
      ? Object.fromEntries(
          Object.entries(all).filter(
            ([key]) =>
              changed.includes(key) ||
              // A changed status also says how long the user has run.
              (key === "running_experience_months" &&
                changed.includes("background")) ||
              // Running weekdays or a new status name the number of runs.
              (key === "runs_per_week" &&
                (changed.includes("weekdays") ||
                  changed.includes("background"))),
          ),
        )
      : all;
  if (!Object.keys(fields).length) return;
  if (existing) {
    const stored: Record<string, unknown> = {
      goal: existing.goal,
      runs_per_week: existing.runs_per_week,
      running_experience_months: existing.running_experience_months,
      base_minutes_per_week: existing.base_minutes_per_week,
      longest_run_4w_min: existing.longest_run_4w_min,
      preferred_environment: existing.preferred_environment,
      race_date: existing.race_date,
      target_time_s: existing.target_time_s,
      long_run_minutes_max: existing.long_run_minutes_max,
      long_run_minutes_firm: existing.long_run_minutes_firm,
    };
    const sameReference =
      !fields.reference ||
      (existing.reference_distance_m === fields.reference.distance_m &&
        existing.reference_time_s === fields.reference.time_s &&
        existing.reference_date === fields.reference.date &&
        existing.reference_source === fields.reference.source);
    const { reference: _reference, ...plain } = fields as Record<
      string,
      unknown
    >;
    if (
      sameReference &&
      Object.entries(plain).every(([key, value]) => stored[key] === value)
    )
      return;
  }
  const response = await runs.execute(
    "update_run_profile",
    {
      // The revision is part of the id: the same state retries the same write.
      request_id: `setup-run-${sessionId}-r${existing?.row_revision ?? 0}`,
      ...(existing ? { expected_row_revision: existing.row_revision } : {}),
      ...fields,
    },
    context,
  );
  if (!response.ok)
    throw new Error(response.error?.message ?? "Laufprofil nicht gespeichert.");
}
