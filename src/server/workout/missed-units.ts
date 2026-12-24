/**
 * Missed planned units of the last 14 days for the overload signal L4
 * (R-F86-06). Said to the user as "you missed several", so whatever is not
 * certain counts as not missed:
 *
 *   - only weeks that are over: until Sunday a unit can still be caught up;
 *   - per kind and week, so a unit done on another day of it is done;
 *   - no day before the plan began, nor that day itself, and no day of an
 *     earlier plan; each day by the version that applied on it;
 *   - nothing an adjustment for a while left out, and no run on its days;
 *   - only units the version still has, and in a week with entered runs only
 *     those entered.
 *
 * Unknown (null) without a stored week scaffold.
 */
import {
  adjustedDaysOf,
  adjustedOn,
  leftOutOn,
} from "../../analytics/adjusted-days.js";
import {
  addDays,
  compareDate,
  localDateOf,
  weekStart,
} from "../../analytics/period.js";
import { OVERLOAD_L4_MISSED } from "../../analytics/planner/constants.js";
import type { WeekScaffold } from "../../analytics/planner/types.js";
import {
  isRunWorkout,
  isStrengthWorkout,
  type ArnoldDataset,
} from "../../shared/arnold-schema-v1.js";
import { asStored } from "../plan/plan-under-check.js";

type Version = ArnoldDataset["plans"][number];
type Unit = { date: string; kind: "strength" | "run"; session_id: string };

/** The planned units of one version in the week of `monday`. */
function unitsOf(
  dataset: ArnoldDataset,
  version: Version,
  week: WeekScaffold,
  monday: string,
): Unit[] {
  const scaffold = asStored(version.week_scaffold ?? null);
  if (scaffold?.kind !== "planned") return [];
  const of = <T extends { plan_version_id: string; status: string }>(
    rows: readonly T[],
  ) =>
    rows.filter(
      (r) =>
        r.plan_version_id === version.plan_version_id && r.status === "active",
    );
  const items = of(dataset.planItems);
  const runs = of(dataset.planRunSessions ?? []);
  const unit = (
    kind: Unit["kind"],
    key: string,
    planned: string,
  ): Unit | null => {
    const id = scaffold.bindings[key];
    const rows = (kind === "strength" ? items : runs).filter(
      (r) => r.session_id === id,
    );
    if (id === undefined || !rows.length) return null;
    // The user may have moved the session to another weekday.
    const weekday = rows.find((r) => r.preferred_weekday)?.preferred_weekday;
    return {
      date: weekday ? addDays(monday, weekday - 1) : planned,
      kind,
      session_id: id,
    };
  };
  return week.days
    .filter((d) => !d.skipped)
    .flatMap((d) => [
      d.strength
        ? unit("strength", `s:${d.strength.session_key}`, d.date_local)
        : null,
      ...d.runs.map((r) => unit("run", `r:${r.run_slot_id}`, d.date_local)),
    ])
    .filter((u) => u !== null);
}

export function missedUnitsIn14(
  dataset: ArnoldDataset,
  plan: Version,
  today: string,
  zone: string,
  /** The version's week as it stood on its Monday. */
  weekOf: (
    version: Version,
    monday: string,
    began: string,
  ) => WeekScaffold | null,
): number | null {
  const from = addDays(today, -(OVERLOAD_L4_MISSED.in_days - 1));
  const thisWeek = weekStart(today);
  const versions = dataset.plans
    .flatMap((version) =>
      version.activated_at_utc === null
        ? []
        : [{ version, since: localDateOf(version.activated_at_utc, zone) }],
    )
    .sort((a, b) =>
      a.version.activated_at_utc! < b.version.activated_at_utc! ? 1 : -1,
    );
  const own = versions.filter(
    (v) => v.version.plan_family_id === plan.plan_family_id,
  );
  const began = own.at(-1)?.since;
  if (began === undefined) return null;
  const adjusted = adjustedDaysOf(dataset);
  const training = dataset.workouts.filter(
    (w) => isStrengthWorkout(w) || isRunWorkout(w),
  );
  const prescribed = new Set(
    (dataset.runs ?? []).filter((r) => r.prescription).map((r) => r.workout_id),
  );

  let missed = 0;
  for (
    let monday = weekStart(from);
    compareDate(monday, thisWeek) < 0;
    monday = addDays(monday, 7)
  ) {
    const sunday = addDays(monday, 6);
    const weeks = new Map<Version, Unit[]>();
    const versionOn = (date: string) =>
      versions.find((v) => compareDate(v.since, date) <= 0)?.version;
    const planned: Unit[] = [];
    for (let i = 0; i < 7; i += 1) {
      const date = addDays(monday, i);
      const version = versionOn(date);
      if (
        !version ||
        version.plan_family_id !== plan.plan_family_id ||
        compareDate(date, began) <= 0
      )
        continue;
      let units = weeks.get(version);
      if (!units) {
        const week = weekOf(version, monday, began);
        if (!week) return null;
        units = unitsOf(dataset, version, week, monday);
        weeks.set(version, units);
      }
      const stoodIn = adjustedOn(adjusted, date).length > 0;
      planned.push(
        ...units.filter(
          (u) =>
            u.date === date &&
            (u.kind === "strength"
              ? !leftOutOn(adjusted, date, u.session_id)
              : !stoodIn),
        ),
      );
    }
    // A unit moved within the week by a change of the plan is not two.
    const last = [...weeks.values()].at(-1) ?? [];
    const inWeek = training.filter(
      (w) =>
        compareDate(w.workout_date_local, monday) >= 0 &&
        compareDate(w.workout_date_local, sunday) <= 0,
    );
    const open = (
      kind: Unit["kind"],
      is: (w: (typeof training)[number]) => boolean,
    ) => {
      const units = planned.filter((u) => u.kind === kind);
      const done = inWeek.filter((w) => is(w) && w.status === "completed");
      const inWindow = (date: string) => compareDate(date, from) >= 0;
      return Math.max(
        0,
        Math.min(
          Math.min(units.length, last.filter((u) => u.kind === kind).length) -
            done.length,
          units.filter((u) => inWindow(u.date)).length -
            done.filter((w) => inWindow(w.workout_date_local)).length,
        ),
      );
    };
    missed += open("strength", isStrengthWorkout);
    const runs = inWeek.filter(isRunWorkout);
    const entered = runs.some(
      (w) => w.status === "planned" || prescribed.has(w.workout_id),
    );
    missed += entered
      ? Math.min(
          open("run", isRunWorkout),
          runs.filter((w) => w.status === "planned").length,
        )
      : open("run", isRunWorkout);
  }
  return missed;
}
