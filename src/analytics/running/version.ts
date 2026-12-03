/**
 * Version of the running plan rules (D-RUN-03): zones, VDOT paces, the run
 * type catalog and the prescription rules in `src/analytics/running` (the
 * metrics have their own `RUN_METRICS_VERSION`). Every prescription carries
 * it. Bump it whenever a bound, a table value, a threshold, a text that
 * decides something or a rule changes, so stored prescriptions stay
 * explainable (semantic versioning: major = a rule that changes what is
 * allowed, minor = new run types or options, patch = wording).
 *
 * 1.2.0 (RUN-013): long run share of the week depends on the number of runs
 * (30/35/40/50 % at 5+/4/3/2 runs, `longShareMax`); at the volume cap the
 * week planner shortens sessions to their minimum first (hard ones first) and
 * drops a session (a hard one first) only when every other one is at minimum.
 *
 * 1.3.0 (W2-02, ARN-WP): fartlek and progression count as hard runs (D-027);
 * the leg load of a strength day comes from the planner (`legLoadOfDay`: calf
 * raises do not count, deadlift does, low reps in reserve make a day heavy,
 * an unlogged one unknown); the week planner asks the one distance table
 * (`planner/spacing.ts`).
 */
export const RUN_RULES_VERSION = "1.3.0";
