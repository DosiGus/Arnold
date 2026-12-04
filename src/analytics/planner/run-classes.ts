/**
 * Run classes and the number of hard runs (ARN-WP, W2-02; Handbuch 4.3, 5.4
 * 4.6, F43, F44, F51, D-027, G-13, OR-11, OR-26). Pure, no I/O.
 *
 * One function says what a run is for the week rules and the spacing table:
 * its intensity class (easy, moderate, hard), whether it counts as hard, and
 * its role for the distances (hard, long, easy). The list of hard run types
 * has one source, `shared/run-contract.ts` (`HARD_RUN_TYPES`).
 */
import { HARD_RUN_TYPES, type RunType } from "../../shared/run-contract.js";
import {
  BEGINNER_FIRST_WEEKS_DAYS,
  HARD_RUNS_ABSOLUTE_MAX,
  LEG_DEMANDING_EASY_RUN_MIN,
  MAX_HARD_RUNS_BALANCED,
  MAX_HARD_RUNS_BALANCED_ADVANCED,
  MAX_HARD_RUNS_BASE_PHASE,
  MAX_HARD_RUNS_BEGINNER,
  MAX_HARD_RUNS_STRENGTH_FOCUS,
  REENTRY_NO_HARD_ABOVE_DAYS,
  RUN_TYPE_RPE,
} from "./constants.js";
import type { IntensityClass, Level, Priority } from "./types.js";

export { RUN_TYPE_RPE };

/** The moderate class (F43): between easy and hard, but it counts as hard. */
export const MODERATE_RUN_TYPES: readonly RunType[] = [
  "fartlek",
  "progression",
];

/**
 * Intensity class of a run type (R-F43-01). Hard and moderate types are those
 * of `HARD_RUN_TYPES`; strides stay easy (R-F43-05), `free` is easy too.
 */
export function intensityClassOf(runType: RunType): IntensityClass {
  if (!HARD_RUN_TYPES.includes(runType)) return "easy";
  return MODERATE_RUN_TYPES.includes(runType) ? "moderate" : "hard";
}

/** The fields of a run that decide its class. */
export interface RunClassInput {
  readonly run_type: RunType;
  /** A race (`plan_run_sessions.is_race`); null or absent counts as no race. */
  readonly is_race?: boolean | null;
  /** Planned or actual minutes; null = unknown. */
  readonly minutes?: number | null;
}

/**
 * Does the run count as a hard unit (R-F43-02: moderate or hard)? A race never
 * does (G-13): it counts for the distances, not for `hard_runs` and
 * `hard_units`, whatever its `run_type` ("test" included).
 */
export function countsAsHard(run: RunClassInput): boolean {
  if (run.is_race === true) return false;
  return intensityClassOf(run.run_type) !== "easy";
}

/** Role of a run for the distances (F50). */
export type RunSpacingRole = "hard" | "long" | "easy";

/**
 * Role for the distances: a race and every hard-counting run are `hard` (G-13:
 * for the distances the race is a hard run), a long run and an easy run of at
 * least `LEG_DEMANDING_EASY_RUN_MIN` minutes are `long` (R-F51-04), the rest
 * is `easy`. Unknown minutes keep an easy run easy.
 */
export function spacingRoleOf(run: RunClassInput): RunSpacingRole {
  if (run.is_race === true || countsAsHard(run)) return "hard";
  if (run.run_type === "long") return "long";
  if (run.minutes != null && run.minutes >= LEG_DEMANDING_EASY_RUN_MIN)
    return "long";
  return "easy";
}

/** Hard, long or an easy run of 75 minutes or more (R-F43-03, D-047). */
export const isLegDemandingRun = (run: RunClassInput): boolean =>
  spacingRoleOf(run) !== "easy";

/** Input of `maxHardRuns` (F44). */
export interface MaxHardRunsInput {
  /** Runs per week (without a race). */
  readonly runs_per_week: number;
  readonly priority: Priority;
  readonly run_level: Level;
  /** R-F44-05: running goal "fit bleiben" without a race. */
  readonly fitness_goal: boolean;
  /** R-F44-06: base phase of a race block. */
  readonly base_phase: boolean;
  /** Days since the first run of a beginner; null = not in the first days. */
  readonly beginner_days_since_start: number | null;
  /** R-F44-07: days of pause before the week; null = no pause known. */
  readonly pause_days: number | null;
  /** R-F44-08: physical job, first 4 weeks. */
  readonly physical_job_early: boolean;
}

/**
 * Hard runs per week (R-F44-01 to -08, OR-11): `min(2, floor(runs / 2))`, then
 * the smallest cap that applies. One run gives 0, two or three give 1, four
 * or more give 2. Strength priority, a beginner, "fit bleiben", the base
 * phase and a physical job in the first weeks cap at 1; balanced caps at 1
 * unless advanced with 4 or more runs; a beginner in the first 28 days and a
 * pause of more than 14 days give 0. Never more than `HARD_RUNS_ABSOLUTE_MAX`.
 */
export function maxHardRuns(input: MaxHardRunsInput): number {
  const runs = Math.max(0, Math.floor(input.runs_per_week));
  let cap = Math.min(2, Math.floor(runs / 2));
  if (input.priority === "strength")
    cap = Math.min(cap, MAX_HARD_RUNS_STRENGTH_FOCUS);
  if (input.priority === "balanced")
    cap = Math.min(
      cap,
      input.run_level === "advanced" && runs >= 4
        ? MAX_HARD_RUNS_BALANCED_ADVANCED
        : MAX_HARD_RUNS_BALANCED,
    );
  if (input.run_level === "beginner") {
    cap = Math.min(cap, MAX_HARD_RUNS_BEGINNER);
    if (
      input.beginner_days_since_start !== null &&
      input.beginner_days_since_start < BEGINNER_FIRST_WEEKS_DAYS
    )
      cap = 0;
  }
  if (input.fitness_goal) cap = Math.min(cap, 1);
  if (input.base_phase) cap = Math.min(cap, MAX_HARD_RUNS_BASE_PHASE);
  if (input.physical_job_early) cap = Math.min(cap, 1);
  if (
    input.pause_days !== null &&
    input.pause_days > REENTRY_NO_HARD_ABOVE_DAYS
  )
    cap = 0;
  return Math.min(cap, HARD_RUNS_ABSOLUTE_MAX);
}
