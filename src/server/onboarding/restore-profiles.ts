/**
 * Takes the run and the mobility profile back when the user takes back the
 * training answers of a finished setup.
 *
 * Only what the changed answers wrote is undone: a value the user set in the
 * profile itself since then differs from it and stays. A value there was no
 * answer for before is cleared again; a profile cannot be deleted, so one
 * created by the change falls back to the neutral start values, and mobility
 * to "no".
 *
 * Ordinary writes of the two services, safe to repeat.
 */
import { canonical } from "../workout/infrastructure.js";
import type {
  OnboardingRun,
  Training,
} from "../../shared/onboarding-contract.js";
import type { MobilityPreference } from "../../shared/mobility-contract.js";
import {
  mobilityProfileView,
  type MobilityService,
} from "../mobility/service.js";
import type { RunService } from "../run/service.js";
import {
  RUN_GOAL_WITHOUT_ANSWER,
  setupRunFields,
  storedRunFields,
} from "./run-profile.js";
import { RUN_ENVIRONMENT_WITHOUT_ANSWER } from "../../shared/run-start.js";

type Fields = Readonly<Record<string, unknown>>;

/** The run profile without any answer, as the run service starts one. */
const NEUTRAL: Fields = {
  goal: RUN_GOAL_WITHOUT_ANSWER,
  runs_per_week: 3,
  preferred_environment: RUN_ENVIRONMENT_WITHOUT_ANSWER,
};

/** Only valid together: a date or target time needs a race distance. */
const GOAL_FIELDS = ["goal", "race_date", "target_time_s"];

const same = (a: unknown, b: unknown) =>
  canonical(a ?? null) === canonical(b ?? null);

async function restoreRun(
  runs: Pick<RunService, "dataset" | "execute">,
  from: OnboardingRun | undefined,
  to: OnboardingRun | undefined,
  context: unknown,
) {
  if (same(from, to)) return;
  const row = (await runs.dataset(context)).runProfiles[0];
  // Without a profile the change never reached it: nothing to undo.
  if (!row) return;
  const stored: Fields = storedRunFields(row);
  const target: Fields = to ? setupRunFields(to) : NEUTRAL;
  // Running answers removed altogether left the profile as it was, so there
  // is nothing to compare with: all earlier answers come back.
  const wrote: Fields | null = from ? setupRunFields(from) : null;
  const untouched = (key: string) => !wrote || same(stored[key], wrote[key]);
  const keys = [
    ...new Set([...Object.keys(wrote ?? {}), ...Object.keys(target)]),
  ].filter(
    (key) =>
      !same(stored[key], target[key]) &&
      !(wrote && same(wrote[key], target[key])) &&
      (GOAL_FIELDS.includes(key)
        ? GOAL_FIELDS.every(untouched)
        : untouched(key)),
  );
  if (!keys.length) return;
  const response = await runs.execute(
    "update_run_profile",
    {
      request_id: `setup-run-back-${row.run_profile_id}-r${row.row_revision}`,
      expected_row_revision: row.row_revision,
      ...Object.fromEntries(keys.map((key) => [key, target[key] ?? null])),
    },
    context,
  );
  if (!response.ok)
    throw new Error(response.error?.message ?? "Laufprofil nicht gespeichert.");
}

async function restoreMobility(
  mobility: Pick<MobilityService, "dataset" | "updateProfile">,
  from: MobilityPreference | undefined,
  to: MobilityPreference | undefined,
  context: unknown,
) {
  if (same(from, to)) return;
  const row = (await mobility.dataset(context)).mobilityProfiles?.[0];
  if (!row) return;
  const stored = mobilityProfileView(row).preference ?? undefined;
  const target: MobilityPreference = to ?? { wants: false };
  if (from && !same(sorted(stored), sorted(from))) return;
  const response = await mobility.updateProfile(
    {
      request_id: `setup-mobility-back-${row.mobility_profile_id}-r${row.row_revision}`,
      preference: target,
    },
    context,
  );
  if (!response.ok)
    throw new Error(
      response.error?.message ?? "Mobility-Angaben nicht gespeichert.",
    );
}

/** The order of the weekdays says nothing. */
const sorted = (preference: MobilityPreference | undefined) =>
  preference?.wants && preference.morning
    ? {
        ...preference,
        morning: {
          ...preference.morning,
          weekdays: [...preference.morning.weekdays].sort(),
        },
      }
    : preference;

export async function restoreSetupProfiles(
  runs: Pick<RunService, "dataset" | "execute">,
  mobility: Pick<MobilityService, "dataset" | "updateProfile">,
  from: Training,
  to: Training,
  context: unknown,
): Promise<void> {
  await restoreRun(runs, from.run, to.run, context);
  await restoreMobility(mobility, from.mobility, to.mobility, context);
}
