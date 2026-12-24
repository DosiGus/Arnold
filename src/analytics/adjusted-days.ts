/**
 * The days on which an adjustment for a while stood in for the plan, also
 * after it is over. What it left out on these days was never due, so nobody
 * missed it. Pure, no clock.
 */
import type {
  ArnoldDataset,
  ArnoldPlanAdjustment,
} from "../shared/arnold-schema-v1.js";
import {
  addDays,
  compareDate,
  isSingleDayAdjustment,
  localDateOf,
  weekStart,
} from "./period.js";

export type AdjustedDays = Readonly<{
  from: string;
  /** Last day; for one called off early the day before that. */
  to: string;
  /** The strength sessions that stayed, by id. */
  session_ids: ReadonlySet<string>;
  /** Training days per week while it applied; null when unknown. */
  days_per_week: number | null;
}>;

/**
 * The last day an adjustment applied: one called off early ends the day
 * before that. Null when it never applied.
 */
function lastDayOf(a: ArnoldPlanAdjustment): string | null {
  if (a.confirmed_at_utc === null) return null;
  let to = a.end_date_local;
  if (a.status === "cancelled") {
    if (a.cancelled_at_utc === null) return null;
    const last = addDays(localDateOf(a.cancelled_at_utc, a.timezone), -1);
    if (compareDate(last, to) < 0) to = last;
  }
  return compareDate(to, a.start_date_local) < 0 ? null : to;
}

/**
 * True when this very adjustment stood in for the plan on `date`. It does so
 * from the day it was confirmed: the successor after a plan change keeps the
 * first day of the old one, but the days before the change belong to that.
 * The day of the change (or of calling it off) belongs to what applies from
 * then on, as the day a plan is activated belongs to the new plan. So at most
 * one adjustment answers for a day.
 */
export function stoodInOn(a: ArnoldPlanAdjustment, date: string): boolean {
  const to = lastDayOf(a);
  return (
    to !== null &&
    compareDate(a.start_date_local, date) <= 0 &&
    compareDate(localDateOf(a.confirmed_at_utc!, a.timezone), date) <= 0 &&
    compareDate(date, to) <= 0
  );
}

/**
 * Every adjustment that applied or applies, by its days. One of a single day
 * leaves nothing out ("today shorter") and is not listed.
 */
export function adjustedDaysOf(
  dataset: Pick<ArnoldDataset, "plans" | "planItems"> &
    Partial<Pick<ArnoldDataset, "planAdjustments">>,
): AdjustedDays[] {
  return (dataset.planAdjustments ?? []).flatMap((a) => {
    const to = lastDayOf(a);
    if (to === null || isSingleDayAdjustment(a)) return [];
    return [
      {
        from: a.start_date_local,
        to,
        session_ids: new Set(
          dataset.planItems
            .filter(
              (i) =>
                i.plan_version_id === a.plan_version_id &&
                i.status === "active",
            )
            .map((i) => i.session_id),
        ),
        days_per_week:
          dataset.plans.find((p) => p.plan_version_id === a.plan_version_id)
            ?.days_per_week ?? null,
      },
    ];
  });
}

type LeavingOut = Omit<AdjustedDays, "days_per_week">;

/**
 * The adjustments that stood in for the plan on `date`. After a change of the
 * plan there are two for the days before it: the one called off by the change
 * and its successor, which keeps the first day.
 */
export const adjustedOn = <T extends LeavingOut>(
  days: readonly T[],
  date: string,
): T[] =>
  days.filter(
    (a) => compareDate(a.from, date) <= 0 && compareDate(date, a.to) <= 0,
  );

/** True when an adjustment left the session out on `date`: it was not due. */
export const leftOutOn = (
  days: readonly LeavingOut[],
  date: string,
  session_id: string,
): boolean =>
  adjustedOn(days, date).some((a) => !a.session_ids.has(session_id));

/**
 * The training days that make a week count: the plan's weekly goal, and in a
 * week with an adjustment for a while the lower one it was agreed on. While
 * an adjustment stands in for the plan, `goal` is its own; the weeks without
 * it are measured by the plan again.
 */
export function weekGoalOf(
  dataset: Parameters<typeof adjustedDaysOf>[0],
  goal: number | null,
): (week: string) => number | null {
  const adjusted = adjustedDaysOf(dataset);
  if (goal === null || !adjusted.length) return () => goal;
  const active = dataset.plans.find((p) => p.status === "active");
  const running = (dataset.planAdjustments ?? []).find(
    (a) => a.plan_version_id === active?.plan_version_id,
  );
  const usual =
    (running &&
      dataset.plans.find(
        (p) => p.plan_version_id === running.base_plan_version_id,
      )?.days_per_week) ||
    goal;
  return (week) =>
    adjusted
      .filter(
        (a) =>
          compareDate(weekStart(a.from), week) <= 0 &&
          compareDate(week, a.to) <= 0,
      )
      .reduce((least, a) => Math.min(least, a.days_per_week ?? least), usual);
}
