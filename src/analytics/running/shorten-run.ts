/**
 * A run shortened to the time that is left (ARN-WP, W6-10; Handbuch 4.5a,
 * R-F65-06). Pure. Applies to runs of 20 to 30 minutes:
 * - an easy run keeps its 5 minutes of warming up, the main part gets shorter;
 * - a hard run keeps at least 8 minutes of warming up and drops repetitions;
 *   when the time does not fit that, it becomes an easy run;
 * - a long run is no long run any more at this length, it becomes an easy run.
 * Below 20 minutes the rule does not apply (`fits` false): the caller offers
 * something else (mobility, walking), this function never invents a run.
 */
import { intensityClassOf } from "../planner/run-classes.js";
import type { RunType } from "../../shared/run-contract.js";

/** Minutes of warming up that stay in an easy run. */
export const SHORT_EASY_WARMUP_MIN = 5;
/** Minimum warming up before a hard run. */
export const SHORT_HARD_WARMUP_MIN = 8;
/**
 * Least total time a hard run still makes sense in: warming up 8, main part
 * of at least 12 and 5 of cooling down. Local assumption, no E2 figure.
 */
export const SHORT_HARD_MIN_TOTAL_MIN = 25;
/** The range the rule is written for (lower end). */
export const SHORT_RUN_MIN = 20;

export interface ShortenedRun {
  minutes: number;
  run_type: RunType;
  warmup_min: number;
  /** Time after the warming up (main part and cooling down). */
  main_min: number;
  /** Hard run only: repetitions are dropped. */
  drop_repetitions: boolean;
  /** False below 20 minutes: no shortened run exists. */
  fits: boolean;
}

export function shortenRun(
  run_type: RunType,
  available_min: number,
): ShortenedRun {
  const minutes = Math.max(0, Math.floor(available_min));
  if (minutes < SHORT_RUN_MIN)
    return {
      minutes,
      run_type,
      warmup_min: 0,
      main_min: 0,
      drop_repetitions: false,
      fits: false,
    };
  const hard = intensityClassOf(run_type) !== "easy";
  if (hard && minutes >= SHORT_HARD_MIN_TOTAL_MIN)
    return {
      minutes,
      run_type,
      warmup_min: SHORT_HARD_WARMUP_MIN,
      main_min: minutes - SHORT_HARD_WARMUP_MIN,
      drop_repetitions: true,
      fits: true,
    };
  const easyType: RunType = hard || run_type === "long" ? "base" : run_type;
  return {
    minutes,
    run_type: easyType,
    warmup_min: SHORT_EASY_WARMUP_MIN,
    main_min: minutes - SHORT_EASY_WARMUP_MIN,
    drop_repetitions: false,
    fits: true,
  };
}
