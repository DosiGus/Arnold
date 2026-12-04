/**
 * Leg load of plan sessions as the checked week has them (ARN-WP W3-01c,
 * W3-09b): one counting for `evaluate` (load per weekday, hard units) and the
 * distance rules (a session without weekday, A-1). Pure and deterministic.
 *
 * Positions left as created count with the week's sets and RIR
 * (`weekValuesOf`), own changes as stored. An unknown exercise has no muscles
 * and high damage (unknown is not 0, G-15).
 */
import { legLoadOfDay } from "../planner/leg-load.js";
import type {
  CountedItem,
  ExerciseTraits,
  LegLoad,
  PlanUnderCheck,
  RuleInput,
} from "../planner/types.js";
import { weekValuesOf } from "./rules-volume.js";

type Session = PlanUnderCheck["sessions"][number];
type Item = Session["items"][number];

/** Stand-in traits of an unknown exercise: no jumps, high damage (unknown is not 0). */
export const UNKNOWN_TRAITS: ExerciseTraits = {
  exercise_id: "",
  pattern: "isolation_lower",
  leg_damage: "high",
  area_load: {},
  core_type: null,
  runner_slot_types: [],
  measure: "reps",
  hold_s: null,
  plyo: null,
  delt_head: null,
  push_angle: null,
  isolation_group: null,
  main_ok: false,
  compound: false,
  unilateral: false,
  long_setup: false,
  derived: true,
};

/** Lookups by exercise id; an unknown exercise has no muscles (→ unknown). */
export function lookups(plan: PlanUnderCheck) {
  const traits = new Map<string, ExerciseTraits>();
  const muscles = new Map<string, { primary: string[]; secondary: string[] }>();
  for (const session of plan.sessions)
    for (const item of session.items) {
      const known = item.catalog.known && item.traits !== null;
      if (!traits.has(item.exercise_id) || !known)
        traits.set(item.exercise_id, item.traits ?? UNKNOWN_TRAITS);
      if (!muscles.has(item.exercise_id) || !known)
        muscles.set(
          item.exercise_id,
          known
            ? {
                primary: [...item.primary_muscles],
                secondary: [...item.secondary_muscles],
              }
            : { primary: [], secondary: [] },
        );
    }
  return {
    traits: (id: string) => traits.get(id) ?? UNKNOWN_TRAITS,
    muscles: (id: string) => muscles.get(id) ?? { primary: [], secondary: [] },
  };
}

/** The counting of one check: counted positions and the load of sessions. */
export function dayLoadCounter(
  input: Pick<RuleInput, "plan" | "scaffold" | "week">,
) {
  const { traits, muscles } = lookups(input.plan);
  const weekValues = weekValuesOf(input);
  const countedOf = (item: Item): CountedItem => {
    const values = weekValues.get(item.plan_item_id);
    return {
      exercise_id: item.exercise_id,
      sets: values?.sets ?? item.sets,
      target_rir: values === undefined ? item.target_rir : values.target_rir,
      reps_max: item.reps_max,
      target_seconds: item.target_seconds,
      warmup_drill: false,
    };
  };
  const loadOf = (sessions: readonly Session[]): LegLoad =>
    legLoadOfDay(
      sessions.flatMap((s) => s.items.map(countedOf)),
      traits,
      muscles,
    );
  return { traits, muscles, countedOf, loadOf };
}
