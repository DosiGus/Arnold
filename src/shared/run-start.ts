/**
 * The cautious running start the setup derives from the card's running
 * status (Kevin, 26.11.2026: the card asks the status, not the minutes).
 *
 * Only planning settings are derived, never measurements: how many runs a
 * week the plan starts with and where they are planned by default. Weekly
 * minutes and the longest run stay unknown unless the user named them, and
 * the run engine reads unknown as beginner (`runExperience`).
 *
 * Pure, no I/O.
 */
import type { OnboardingRun } from "./onboarding-contract.js";

/** A selected weekday represents one requested run. */
export function explicitRunsPerWeekOf(
  run: Pick<OnboardingRun, "weekdays" | "runs_per_week"> | undefined,
): number | null {
  const weekdays = new Set(run?.weekdays).size;
  return weekdays > 0 ? weekdays : (run?.runs_per_week ?? null);
}

/** Planned runs a week when the user named none: more only after regular running. */
export function runsPerWeekOf(
  run:
    | Pick<OnboardingRun, "weekdays" | "runs_per_week" | "background">
    | undefined,
): number | null {
  const explicit = explicitRunsPerWeekOf(run);
  if (explicit !== null) return explicit;
  const recent = run?.background?.recent;
  if (recent === undefined) return null;
  return recent === "gt10" ? 3 : 2;
}

/**
 * Months of running behind the card's "how long" answer: the least the answer
 * says, so 0 for under a year. No answer is no number.
 */
export function runningMonthsOf(
  run: Pick<OnboardingRun, "background"> | undefined,
): number | null {
  const years = run?.background?.years;
  if (years === "lt1") return 0;
  if (years === "1to3") return 12;
  return years === "gt3" ? 36 : null;
}

/** Where runs are planned when the user named no place: outside. */
export const RUN_ENVIRONMENT_WITHOUT_ANSWER = "outdoor" as const;

/** How runs share the week with strength (`training.run_placement`). */
export type RunPlacement = "split" | "combine" | "extra";

/** How many strength and run sessions a week, and on how many days. */
export type WeekSessionSplit = {
  /** The stated placement; null when unanswered (planned like `extra`). */
  placement: RunPlacement | null;
  strength_sessions: number;
  run_sessions: number;
  /** Days with training: the stated days, plus extra run days for `extra`. */
  training_days: number;
};

/**
 * The week the setup answers describe (OBP-001, Kevin 30.11.2026).
 *
 * With strength and running chosen, `run_placement` decides what
 * `days_per_week` counts:
 * - `split`: all training days. Runs = min(runs a week, floor(days / 2)), at
 *   least 1; strength = days − runs, at least 1.
 * - `combine`: strength days; easy runs follow the strength training on
 *   those days, no extra days (at most one run a day).
 * - `extra` or unanswered: strength days; runs come on extra days.
 * Strength alone: the days are strength sessions. Running alone: the stated
 * runs a week (`runs_per_week`), placement without effect.
 *
 * Pure, no I/O.
 */
export function weekSessionSplit(input: {
  strength: boolean;
  running: boolean;
  days_per_week: number | null | undefined;
  run_placement?: RunPlacement | null;
  /** Runs a week from `runsPerWeekOf`; unknown plans 2. */
  runs_per_week: number | null | undefined;
}): WeekSessionSplit {
  const days = input.days_per_week ?? 0;
  const runs = input.running ? (input.runs_per_week ?? 2) : 0;
  const placement =
    input.strength && input.running ? (input.run_placement ?? null) : null;
  if (!input.strength)
    return {
      placement,
      strength_sessions: 0,
      run_sessions: runs,
      training_days: runs,
    };
  if (!input.running)
    return {
      placement,
      strength_sessions: days,
      run_sessions: 0,
      training_days: days,
    };
  if (placement === "split") {
    const run = Math.max(1, Math.min(runs, Math.floor(days / 2)));
    return {
      placement,
      strength_sessions: Math.max(1, days - run),
      run_sessions: run,
      training_days: days,
    };
  }
  if (placement === "combine")
    return {
      placement,
      strength_sessions: days,
      run_sessions: Math.min(runs, days),
      training_days: days,
    };
  return {
    placement,
    strength_sessions: days,
    run_sessions: runs,
    training_days: days + runs,
  };
}
