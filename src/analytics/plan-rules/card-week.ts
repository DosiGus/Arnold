/**
 * The plan card's week from the plan as it is now (not from the days of the
 * scaffold): minutes of every weekday and the facts the two explaining
 * sentences state. A session the user moved, shortened or removed counts
 * where and as it stands. Pure, no I/O.
 */
import type { IsoWeekday, RuleInput } from "../planner/types.js";
import { weekdayOfRun } from "./rules-week.js";

export interface CardDay {
  /** Minutes that count (strength block, runs, own cardio); null = unknown
   * or nothing planned. */
  minutes: number | null;
  /** OR-108: voluntary extras on top (mobility, cardio finisher, combined run). */
  optional: number;
  /** Strength blocks of the day alone; null = none planned or unknown. */
  strength_minutes: number | null;
  /** Runs of the day alone (not the combined run); null = none or unknown. */
  run_minutes: number | null;
}

const total = (units: readonly (number | null)[]) =>
  units.length === 0 || units.some((m) => m === null)
    ? null
    : (units as number[]).reduce((a, b) => a + b, 0);

type Input = Pick<RuleInput, "plan" | "scaffold" | "week" | "session_minutes">;

/** A run's minutes: the checked week's while the run is as the scaffold has it. */
function runMinutes(input: Input, run: RuleInput["plan"]["runs"][number]) {
  const slotId = Object.entries(input.scaffold?.bindings ?? {})
    .find(([key, id]) => key.startsWith("r:") && id === run.session_id)?.[0]
    .slice(2);
  const slot = input.scaffold?.template.runs.find(
    (r) => r.run_slot_id === slotId,
  );
  if (
    !slot ||
    run.run_type !== slot.run_type ||
    run.minutes !== slot.minutes_max
  )
    return run.minutes;
  const planned = input.week?.days
    .flatMap((d) => d.runs)
    .find((r) => r.run_slot_id === slot.run_slot_id);
  return planned?.minutes ?? run.minutes;
}

/** Seven days, Monday first. */
export function cardDaysOf(input: Input): CardDay[] {
  const { plan } = input;
  const sessions = plan.sessions.filter((s) => s.items.length > 0);
  return Array.from({ length: 7 }, (_, i) => {
    const day = (i + 1) as IsoWeekday;
    const units: (number | null)[] = [];
    const strengthUnits: (number | null)[] = [];
    const runUnits: (number | null)[] = [];
    let optional = 0;
    for (const session of sessions.filter((s) => s.weekday === day)) {
      const time = input.session_minutes[session.session_id];
      units.push(time?.strength_minutes ?? null);
      strengthUnits.push(time?.strength_minutes ?? null);
      optional += time?.extra_minutes ?? 0;
    }
    for (const run of plan.runs) {
      // A combined run is part of its session's extras.
      if (
        run.placement === "after_strength" &&
        sessions.some((s) => s.session_id === run.after_session_id)
      )
        continue;
      if (weekdayOfRun(run, plan) === day) {
        units.push(runMinutes(input, run));
        runUnits.push(runMinutes(input, run));
      }
    }
    for (const cardio of plan.cardio.filter((c) => c.weekday === day))
      units.push(cardio.minutes);
    return {
      minutes: total(units),
      optional,
      strength_minutes: total(strengthUnits),
      run_minutes: total(runUnits),
    };
  });
}
