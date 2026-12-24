/**
 * Server-side read path for the dashboard.
 *
 * The UI never talks to the database: it calls MCP tools, and this module
 * answers them from a validated `ArnoldDataset`. A read that fails never
 * falls back to other data; it becomes a failure the UI can act on.
 */
import type { HealthFetchInput } from "../analytics/health-freshness.js";
import {
  ArnoldDatasetSchema,
  strengthTrainingView,
} from "../shared/arnold-schema-v1.js";
import {
  runTrainingDates,
  type DatasetWithRunDays,
} from "../analytics/activity.js";
import type { ReadinessDay } from "../analytics/planner/types.js";
import { runRecapInputsOf } from "../analytics/recap.js";
import { completedRunsOf } from "../analytics/run-records.js";
import {
  mobilityDayInputsOf,
  type DatasetWithMobility,
} from "./mobility/day.js";
import { weekLoadExtrasOf } from "../analytics/planner/week-load.js";
import type { DatasetWithWeekLoadExtras } from "./workout/recap.js";
import {
  trainingRunsOf,
  type DatasetWithTrainingRuns,
} from "./workout/training-runs.js";
import { trainingView } from "./plan/adjustment-rules.js";
import { homeDaysOf } from "./home-cardio.js";
import type { DatasetWithHomeRuns } from "./run/home-days.js";
import { scoreRunsOf, type ScoreHealthInput } from "../analytics/scores.js";
import type { Recovery } from "../shared/write-recovery.js";
import type { HealthDayInput } from "../analytics/health-summary.js";
import type { ArnoldDataset } from "../shared/arnold-schema-v1.js";
import type { WatchDelivery } from "../shared/watch-contract.js";
import type { ArnoldStore } from "./workout/infrastructure.js";

/** Why a dataset could not be produced, in terms the UI can act on. */
export type ArnoldSourceFailure = {
  readonly code: "unavailable" | "schema_incompatible" | "unknown";
  readonly message: string;
  /** True when simply trying again can plausibly succeed. */
  readonly retryable: boolean;
  /** What the user should do next; derived from `retryable` when absent. */
  readonly recovery?: Recovery;
};

export class ArnoldSourceError extends Error {
  constructor(readonly failure: ArnoldSourceFailure) {
    super(failure.message);
    this.name = "ArnoldSourceError";
  }
}

/** Maps a read error onto the UI-facing failure taxonomy. */
export function classifyFailure(error: unknown): ArnoldSourceFailure {
  if (error instanceof ArnoldSourceError) return error.failure;
  return {
    code: "unavailable",
    message:
      "Die Trainingsdaten konnten gerade nicht geladen werden. Bitte gleich noch einmal versuchen.",
    retryable: true,
    recovery: "retry_same_request",
  };
}

/** A dataset plus when it was read. */
export type DatasetSnapshot = {
  readonly dataset: ArnoldDataset;
  readonly fetchedAt: string;
  readonly ageMs: number;
};

/** The daily values the offers may read (R-F66-04); the source decides. */
export interface ReadinessData {
  enabled: boolean;
  days: readonly ReadinessDay[];
}

export interface ArnoldDataSource {
  readonly label: string;
  readonly description: string;
  /**
   * True when the source serves invented data only.
   *
   * This decides whether the server may listen on a public address without a
   * login: a synthetic dataset has nothing to leak, real training data has
   * everything. See `requireSafeArnoldBinding`.
   */
  readonly synthetic: boolean;
  /** Validated dataset; throws `ArnoldSourceError` on any failure. */
  load(): Promise<DatasetSnapshot>;
  /**
   * Watch recordings and stored health data for these client sessions, only
   * the caller's own. Only a database source has them; without one a watch
   * workout shows no recording.
   */
  watchRecordings?(
    clientSessionIds: readonly string[],
  ): Promise<readonly WatchRecordingData[]>;
  /**
   * Watch values for the recovery score (UX-009), only the caller's own and
   * only with active consent. Only a database source has them.
   */
  scoreHealth?(referenceDate: string, now: Date): Promise<ScoreHealthInput>;
  /**
   * Stored daily Garmin values of the caller from `from` to `to` (local
   * days, inclusive), only with active consent; consent and values are read
   * together. Only a database source (or the synthetic fixture) has them.
   */
  healthDays?(from: string, to: string): Promise<HealthDaysInput>;
  /**
   * Daily values for watch offers (W6-04b): `enabled` only with an active
   * consent to the current text AND `readiness_hints` on. Only a database
   * source has them.
   */
  readinessData?(from: string, to: string): Promise<ReadinessData>;
  /**
   * UX-007: whether this dataset's plan is on the user's watch, from the
   * marks the watches confirmed. Only a database source has watches; never
   * throws (a failure is `unknown`).
   */
  watchDelivery?(dataset: ArnoldDataset): Promise<WatchDelivery>;
}

/** The daily values for the health screen, or why there are none. */
export type HealthDaysInput =
  | { status: "no_consent" }
  | {
      status: "consented";
      days: readonly HealthDayInput[];
      /** The state of the fetches; absent when the source has none. */
      fetch?: HealthFetchInput;
    };

/**
 * The watch values for the scores, failing safe: a source without them has
 * no consent to speak of, and a failed read counts as "unavailable" so only
 * the training part is used. Never a guessed value.
 */
export async function scoreHealthOf(
  source: Pick<ArnoldDataSource, "scoreHealth">,
  referenceDate: string,
  now: Date,
): Promise<ScoreHealthInput> {
  if (!source.scoreHealth) return { status: "no_consent" };
  try {
    return await source.scoreHealth(referenceDate, now);
  } catch {
    return { status: "unavailable" };
  }
}

/** One watch recording as stored (UMSETZUNG §3.3, §3.4); gaps stay null. */
export interface WatchRecordingData {
  client_session_id: string;
  started_at_utc: string;
  ended_at_utc: string;
  set_timings: readonly {
    exercise_order: number;
    set_number: number;
    side: string;
    rest_before_s: number | null;
  }[];
  /** Null without stored health data (no consent, or not sent yet). */
  health: {
    hr: {
      interval_s: number;
      start_utc: string;
      values: readonly (number | null)[];
    } | null;
    calories_kcal: number | null;
    before: WatchSnapshotData | null;
    after: WatchSnapshotData | null;
  } | null;
}
export interface WatchSnapshotData {
  at_utc: string;
  body_battery?: number | null;
  stress?: number | null;
  resting_hr?: number | null;
}

/** The dashboard's view of a store: every read is fresh. */
export function storeSource(
  store: ArnoldStore,
  options: { synthetic: boolean; label: string; description: string },
): ArnoldDataSource {
  return {
    synthetic: options.synthetic,
    label: options.label,
    description: options.description,
    async load() {
      let raw: ArnoldDataset;
      try {
        raw = await store.read();
      } catch (error) {
        throw new ArnoldSourceError(classifyFailure(error));
      }
      const parsed = ArnoldDatasetSchema.safeParse(raw);
      if (!parsed.success)
        throw new ArnoldSourceError({
          code: "schema_incompatible",
          message:
            "Die gespeicherten Trainingsdaten passen nicht zum erwarteten Format.",
          retryable: false,
          recovery: "contact_support",
        });
      // Completed runs reach the dashboard only as calendar days (RUN-022):
      // the dates are read here, from this user's own rows, and travel with
      // the strength-only dataset.
      const runDays = runTrainingDates(parsed.data);
      // The scores (UX-009) also need distance, duration and type of the
      // completed runs; nothing else reads these summaries.
      const runScores = scoreRunsOf(parsed.data);
      // UX-014: the recap after a run reads the same way.
      const runRecaps = runRecapInputsOf(parsed.data);
      // Running records and running goals read the completed runs whole.
      const runRecords = completedRunsOf(parsed.data);
      const strength = strengthTrainingView(parsed.data);
      const withDays: DatasetWithRunDays = runDays.length
        ? {
            ...strength,
            runTrainingDates: runDays,
            ...(runScores.length ? { runScoreInputs: runScores } : {}),
            ...(runRecaps.length ? { runRecapInputs: runRecaps } : {}),
            ...(runRecords.length ? { runRecordInputs: runRecords } : {}),
          }
        : strength;
      // The start screen also needs planned runs and whether the plan that
      // applies now has run sessions.
      const homeRuns = homeDaysOf(trainingView(parsed.data, new Date()));
      const withRuns: DatasetWithRunDays & DatasetWithHomeRuns =
        homeRuns.has_run_plan || homeRuns.runs.length || homeRuns.own_cardio
          ? { ...withDays, homeRuns }
          : withDays;
      // MOB-005: the mobility facts travel next to the strength view, as the
      // run days do, only where mobility exists at all (anything else stays
      // byte-identical). The plan that applies now is the one a running
      // adjustment for a while stands in with.
      const mobilityData =
        parsed.data.mobilityProfiles?.length ||
        parsed.data.planMobilitySessions?.length ||
        parsed.data.mobilityResults?.length;
      const withMobility: DatasetWithRunDays & DatasetWithMobility =
        mobilityData
          ? {
              ...withRuns,
              mobilityDay: mobilityDayInputsOf(
                trainingView(parsed.data, new Date()),
              ),
            }
          : withRuns;
      // W6-03b: the week load also counts own cardio, the recorded run effort
      // and done mobility, which the strength view leaves out. The field is
      // not enumerable, so the strength readers and their comparisons see the
      // dataset exactly as before; a copy that drops it falls back to the
      // lower bound (no cardio, no run effort), never to a wrong value.
      const dataset: DatasetWithRunDays &
        DatasetWithMobility &
        DatasetWithWeekLoadExtras &
        DatasetWithTrainingRuns = { ...withMobility };
      Object.defineProperty(dataset, "weekLoadExtras", {
        value: weekLoadExtrasOf(parsed.data),
        enumerable: false,
      });
      // The offers judge planned and done runs too; without them every
      // planned run would look missed.
      Object.defineProperty(dataset, "trainingRuns", {
        value: trainingRunsOf(parsed.data),
        enumerable: false,
      });
      return {
        // Dashboard, analytics and workout lists read strength training
        // only; runs and planned workouts are left out (RUN-003).
        dataset,
        fetchedAt: new Date().toISOString(),
        ageMs: 0,
      };
    },
  };
}

/** In-memory source over a fixed dataset; used by tests. */
export class StaticArnoldDataSource implements ArnoldDataSource {
  /** Holds only the dataset it was constructed with. */
  readonly synthetic = true;
  readonly label: string;
  readonly description: string;
  private failure?: ArnoldSourceFailure;
  constructor(
    private dataset: ArnoldDataset,
    options: {
      label?: string;
      description?: string;
      failure?: ArnoldSourceFailure;
    } = {},
  ) {
    this.label = options.label ?? "Arnold · Testdaten";
    this.description =
      options.description ??
      "Synthetische Arnold-Daten; ausschließlich lesend.";
    this.failure = options.failure;
  }
  /** Lets a test flip the source into a failing state at runtime. */
  setFailure(failure?: ArnoldSourceFailure) {
    this.failure = failure;
  }
  setDataset(dataset: ArnoldDataset) {
    this.dataset = dataset;
  }
  async load(): Promise<DatasetSnapshot> {
    if (this.failure) throw new ArnoldSourceError(this.failure);
    return {
      dataset: this.dataset,
      fetchedAt: new Date().toISOString(),
      ageMs: 0,
    };
  }
}
