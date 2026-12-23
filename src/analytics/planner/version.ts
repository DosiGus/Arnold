/**
 * Versions of the weekly planner (ARN-WP, W1-01, Handbuch 5.4).
 * A version rises only when a stored format changes (Handbuch 7.1).
 */

/**
 * Planner output stored with a plan (`WeekTemplate.planner_version`).
 * pl-2 (23.12.2026): same format, but the plan's runs carry a warm-up and a
 * voluntary cool-down (`running/run-routine.ts`). A copy of a plan keeps the
 * version it was built with, so plans of pl-1 stay as they were.
 */
export const PLANNER_VERSION = "pl-2";
/** Register of check codes and their rules. */
export const PLAN_RULES_VERSION = "pr-1";
/** The single session time model (F63). */
export const SESSION_TIME_VERSION = "st-1";
