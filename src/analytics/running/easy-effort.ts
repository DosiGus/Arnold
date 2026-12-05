import type { RunType } from "../../shared/run-contract.js";
import { EASY_HR_MAX_PCT_DEFAULT } from "../planner/constants.js";
import { RUN_TYPE_RPE, type RunExperience } from "./catalog.js";
import type { HrZoneSource, HrZones } from "./zones.js";

/**
 * Easy runs that were too hard (W6-09, R-F91-02, R-F91-04, R-F49-02 to -05).
 * With heart-rate data an easy run is too hard when more than a fifth of its
 * zone time lay above the easy limit; without it the feeling decides: two easy
 * runs in a row with an effort of 5 or more. The pulse counts for "too hard",
 * the feeling for "too easy" (R-F91-04). Unknown stays unknown: a run with
 * neither pulse nor effort never counts. Pure: no I/O, no invented bpm.
 */

/** An easy run is too hard with more than this share of its zone time above the easy limit. */
export const EASY_TOO_HARD_SHARE = 0.2;
/** Easy run types whose heart rate is checked ("lockere Läufe zu hart"). */
export const EASY_CHECK_TYPES: readonly RunType[] = [
  "recovery",
  "base",
  "long",
  "run_walk",
];
/** R-F91-02: without a pulse an effort of at least this on an easy run is "too hard". */
export const EASY_RPE_HINT_MIN = 5;
/** Easy runs the decision looks at. */
export const EASY_RUNS_CONSIDERED = 2;

export interface EasyEffortRun {
  readonly workout_date_local: string;
  readonly run_type: RunType;
  readonly rpe: number | null;
  readonly hr_status: "recorded" | "none" | "discarded" | null;
  /** Share of the zone time above the easy limit, 0 to 1; null without zone times. */
  readonly share_above_cap: number | null;
}

export interface EasyEffortInput {
  /** Newest first; only completed easy runs (`EASY_CHECK_TYPES`). */
  readonly history: readonly EasyEffortRun[];
  readonly experience: RunExperience;
  readonly zone_source: HrZoneSource;
}

export interface EasyEffortResult {
  /** Hint "langsamer laufen". */
  readonly slow_down: boolean;
  readonly basis: "heart_rate" | "rpe" | "none";
  /** Beginners only. */
  readonly suggest_walk_breaks: boolean;
  /** R-F91-04: the pulse counts for "too hard", the feeling for "too easy". */
  readonly too_easy_by_feel: boolean;
  readonly message_de: string | null;
  /** The shares behind a verdict by pulse (empty for the feeling). */
  readonly shares: readonly number[];
}

type Basis = EasyEffortResult["basis"];

const pct = (value: number) => `${Math.round(value * 100)} %`;

const withPulse = (run: EasyEffortRun): number | null =>
  run.hr_status === "recorded" ? run.share_above_cap : null;

/** The limit the share is counted above, in words. */
const limitText = (source: HrZoneSource) =>
  source === "max_hr_default"
    ? "über etwa 78 % deines Maximalpulses"
    : "über Zone 2";

/** Verdict "slower": the hint, and walking breaks for beginners. */
function slowDown(
  input: EasyEffortInput,
  basis: Basis,
  shares: readonly number[],
  detail: string,
): EasyEffortResult {
  const beginner = input.experience === "beginner";
  return {
    slow_down: true,
    basis,
    suggest_walk_breaks: beginner,
    too_easy_by_feel: false,
    message_de: `${detail}: langsamer laufen${beginner ? " und Gehpausen einbauen" : ""}.`,
    shares,
  };
}

/** No "slower" hint; still says whether the feeling was too easy. */
function quiet(
  input: EasyEffortInput,
  basis: Basis,
  shares: readonly number[],
): EasyEffortResult {
  const pair = input.history.slice(0, EASY_RUNS_CONSIDERED);
  const tooEasy =
    pair.length === EASY_RUNS_CONSIDERED &&
    pair.every(
      (run) =>
        run.rpe !== null && run.rpe < RUN_TYPE_RPE[run.run_type].range[0],
    );
  return {
    slow_down: false,
    basis,
    suggest_walk_breaks: false,
    too_easy_by_feel: tooEasy,
    message_de: tooEasy
      ? "Die letzten zwei lockeren Läufe fühlten sich sehr leicht an. Das Tempo bleibt locker, mehr gibt es über die Stufe."
      : null,
    shares,
  };
}

export function easyEffort(input: EasyEffortInput): EasyEffortResult {
  // Pulse first: the two newest easy runs that have zone times.
  const shares = input.history
    .map(withPulse)
    .filter((share): share is number => share !== null)
    .slice(0, EASY_RUNS_CONSIDERED);
  if (shares.length === EASY_RUNS_CONSIDERED) {
    if (shares.every((share) => share > EASY_TOO_HARD_SHARE))
      return slowDown(
        input,
        "heart_rate",
        shares,
        `Lockere Läufe waren zu hart (${shares.map(pct).join(" und ")} der Zeit ${limitText(input.zone_source)})`,
      );
    return quiet(input, "heart_rate", shares);
  }

  // No pulse for two runs: the two newest easy runs one after the other, by feeling.
  const pair = input.history.slice(0, EASY_RUNS_CONSIDERED);
  if (pair.length < EASY_RUNS_CONSIDERED) return quiet(input, "none", []);
  const hard = pair.map((run) => {
    const share = withPulse(run);
    if (share !== null) return share > EASY_TOO_HARD_SHARE; // pulse beats feeling
    return run.rpe === null ? null : run.rpe >= EASY_RPE_HINT_MIN;
  });
  if (hard.some((value) => value === null)) return quiet(input, "none", []);
  if (hard.every(Boolean))
    return slowDown(
      input,
      "rpe",
      [],
      `Zwei lockere Läufe nacheinander fühlten sich anstrengend an (Anstrengung ${pair.map((run) => run.rpe ?? "mit Puls bewertet").join(" und ")})`,
    );
  return quiet(input, "rpe", []);
}

/**
 * The easy limit of a run: 78 % of an estimated maximum heart rate when the
 * zones are Garmin's default (R-F49-02), else the upper bound of zone 2 of the
 * profile (R-F49-03). The watch alarm stays on zone 2 either way. Never a bpm
 * that is not known.
 */
export function easyHrCap(
  zones: HrZones,
  max_hr: number | null,
): {
  source: HrZoneSource;
  cap_bpm: number | null;
  cap_pct: number | null;
  hint_de: string | null;
} {
  if (zones.source === "max_hr_default")
    return {
      source: zones.source,
      cap_bpm:
        max_hr === null
          ? null
          : Math.round((max_hr * EASY_HR_MAX_PCT_DEFAULT) / 100),
      cap_pct: EASY_HR_MAX_PCT_DEFAULT,
      hint_de: `locker, unter etwa ${EASY_HR_MAX_PCT_DEFAULT} % deines Maximalpulses`,
    };
  if (zones.source === "profile" && zones.bounds)
    return {
      source: zones.source,
      cap_bpm: zones.bounds[2],
      cap_pct: null,
      hint_de: null,
    };
  return { source: zones.source, cap_bpm: null, cap_pct: null, hint_de: null };
}
