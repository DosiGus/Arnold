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
 *
 * 1.4.0 (W6-09, ARN-WP): run-walk levels step up only with effort at most 5 and
 * no pain the next day (without an answer: no step up), repeat at effort 6 or
 * a skipped part (`run-walk-step.ts`); easy runs without a pulse count as too
 * hard after two in a row with effort 5 or more (`easy-effort.ts`); a hint
 * "unter etwa 78 % deines Maximalpulses" with estimated zones.
 *
 * 1.5.0 (tester round 2, 09.12.2026): runs of a planner v2 plan grow beyond
 * their stored start with their level (long run +10, easy and progression
 * runs +5 minutes per level), up to the slot's time budget, the run type's
 * largest duration and the longest run of four weeks plus 15 minutes (long
 * run: also the user's limit); not in a beginner's first four weeks, not with
 * an unknown longest run (`grownMinutesMax`).
 *
 * 1.6.0 (24.12.2026): a deload week keeps the run-walk level and takes
 * repetitions away, also for the experienced (same rhythm); no second deload
 * before three more build weeks, also when the user ran the first in full. Only
 * weeks with runs Arnold prescribed count as offered a deload: after three or
 * more of the user's own build weeks it is due at once. More run-walk runs a
 * week than before start with fewer repetitions. After a race or test (3, 5 or 7 days for
 * 5 km, 10 km, half marathon) nothing hard and no long run, no run the day
 * after, the first one easy and at most 30 minutes, 80 % of the usual volume,
 * as in the planner's week (F103).
 *
 * 1.7.0 (26.12.2026): one taper for planner and run week (`TAPER`), day by day
 * and always from the usual volume before it; one hard run stays with half the
 * repetitions, the race is one of the week's runs, no long run in the last ten
 * days, short easy runs in the last two. A deload shortens the easy runs first
 * and is never the week before the taper. After a race the volume comes back
 * step by step. Without a named weekly volume the first week is the plan's own
 * (`planStartMinutes`). Under 90 minutes a week up to 20 % more. Run-walk goes
 * on past the longest unit with fewer repetitions and ends in running without
 * breaks (`firstContinuousMinutes`).
 */
export const RUN_RULES_VERSION = "1.7.0";
