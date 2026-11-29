/**
 * Goals Arnold suggests when a setup plan is ready: from what the user named
 * as their current performance, for exercises that are in the plan.
 *
 * Pure and deterministic: the card shows exactly the goals the server later
 * creates. Nothing is guessed: without a named figure there is no goal.
 *
 *   - Strength (squat, deadlift, bench, overhead press): the named weight
 *     plus 30 % (Kevin, 29.11.2026), rounded to the barbell's 2.5 kg, as an
 *     `exercise_load` goal (the heaviest weight lifted).
 *   - Pull-ups at bodyweight: the named repetitions plus 30 %, at least 3
 *     more, as an `exercise_reps` goal.
 *   - Running: the named time 8 % faster over the same distance, as a
 *     `run_time_for_distance` goal; only from a reference Arnold reads paces
 *     from (recent, 3 to 21.1 km). 30 % would be out of reach for a runner.
 *
 * At most three, mixed: the first lift in the plan, pull-ups, the run, then
 * further lifts.
 */
import { referenceVdot, type RunReference } from "./running/vdot.js";

export const SUGGESTED_GOALS_MAX = 3;
export const STRENGTH_GOAL_FACTOR = 1.3;
export const PULL_UP_GOAL_FACTOR = 1.3;
export const PULL_UP_GOAL_MIN_STEP = 3;
export const RUN_GOAL_FACTOR = 0.92;

/** The lifts a setup asks for, in the order goals are picked. */
export const GOAL_LIFTS = [
  "squat",
  "deadlift",
  "bench-press",
  "overhead-press",
] as const;
export const PULL_UP_ID = "pull-up";

export type SuggestedGoal = Readonly<{
  /** Stable key, also what the card stores when the user deselects it. */
  key: string;
  kind: "exercise_load" | "exercise_reps" | "run_time_for_distance";
  exercise_id: string | null;
  run_distance_m: number | null;
  /** The user's named value: kg, repetitions or seconds. */
  from: number;
  target_value: number;
}>;

export type GoalSuggestionInput = {
  /** Named weights per catalog id, in the current form (kg × reps). */
  known_loads: Partial<Record<string, { kg: number; reps: number }>>;
  known_pull_up?: { added_kg: number; reps: number } | null;
  run_reference?: RunReference | null;
  /** Running is part of the setup. */
  running: boolean;
  /** Catalog ids of the active exercises in the proposed plan. */
  plan_exercise_ids: readonly string[];
  /** The user's local calendar day. */
  today: string;
};

export const goalKey = (
  kind: SuggestedGoal["kind"],
  subject: string | number,
) => `${kind}:${subject}`;

const roundTo = (value: number, step: number) =>
  Math.round(value / step) * step;

export function suggestSetupGoals(input: GoalSuggestionInput): SuggestedGoal[] {
  const inPlan = new Set(input.plan_exercise_ids);
  const lifts: SuggestedGoal[] = [];
  for (const lift of GOAL_LIFTS) {
    const figure = input.known_loads[lift];
    if (!figure || !inPlan.has(lift)) continue;
    lifts.push({
      key: goalKey("exercise_load", lift),
      kind: "exercise_load",
      exercise_id: lift,
      run_distance_m: null,
      from: figure.kg,
      target_value: roundTo(figure.kg * STRENGTH_GOAL_FACTOR, 2.5),
    });
  }

  const others: SuggestedGoal[] = [];
  const pullUp = input.known_pull_up;
  if (pullUp && pullUp.added_kg === 0 && inPlan.has(PULL_UP_ID))
    others.push({
      key: goalKey("exercise_reps", PULL_UP_ID),
      kind: "exercise_reps",
      exercise_id: PULL_UP_ID,
      run_distance_m: null,
      from: pullUp.reps,
      target_value: Math.max(
        pullUp.reps + PULL_UP_GOAL_MIN_STEP,
        Math.ceil(pullUp.reps * PULL_UP_GOAL_FACTOR),
      ),
    });

  const ref = input.run_reference;
  if (
    input.running &&
    ref &&
    ref.distance_m !== null &&
    ref.time_s !== null &&
    referenceVdot(ref, input.today).value !== null
  )
    others.push({
      key: goalKey("run_time_for_distance", ref.distance_m),
      kind: "run_time_for_distance",
      exercise_id: null,
      run_distance_m: ref.distance_m,
      from: ref.time_s,
      target_value: roundTo(ref.time_s * RUN_GOAL_FACTOR, 5),
    });

  return [...lifts.slice(0, 1), ...others, ...lifts.slice(1)].slice(
    0,
    SUGGESTED_GOALS_MAX,
  );
}
