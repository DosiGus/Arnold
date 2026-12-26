import { addDays, compareDate, daysBetween } from "../period.js";
import { TAPER_LAST_HARD_DAYS_BEFORE } from "../planner/constants.js";

/**
 * The units of the plan that are not done yet in one calendar week (Monday to
 * Sunday), for the week view: what the plan holds, on which day, without
 * anything being stored. Pure: plan units, confirmed adjustments, the
 * trainings of the week and today in.
 *
 * A unit is done (or called off) once a training of the week is of it, on any
 * day. A unit with a fixed weekday stands on that day, one without is named
 * without a day. While an adjustment for a while applies, its strength units
 * replace the plan's on its days.
 */

export type PlanUnitKind = "strength" | "run" | "cardio";

/** One training unit of a plan version. */
export interface PlanWeekUnit {
  readonly kind: PlanUnitKind;
  readonly session_id: string;
  readonly name: string;
  /** 1 = Monday … 7 = Sunday; null = no fixed day. */
  readonly weekday: number | null;
  readonly order: number;
  /** A hard or a long run; absent = no. */
  readonly demanding?: boolean;
}

/** The race in the run profile, as far as the week view needs it. */
export interface PlanWeekRace {
  readonly date: string;
  /** Last day without hard and long runs after it (F103). */
  readonly until: string;
}

/** A confirmed adjustment for a while that touches the week. */
export interface PlanWeekAdjustment {
  readonly start: string;
  readonly end: string;
  /** One single day: its unit is due on that day, whatever its weekday. */
  readonly today_only: boolean;
  /** The strength units it trains instead; runs stay as planned. */
  readonly units: readonly PlanWeekUnit[];
}

/** A stored training of the week: done, planned or called off. */
export interface PlanWeekTraining {
  readonly kind: PlanUnitKind;
  readonly session_id: string | null;
  readonly name: string | null;
  readonly date: string;
  /** True when it was really done, not only planned or called off. */
  readonly completed?: boolean;
}

export interface OpenPlanUnit {
  readonly kind: PlanUnitKind;
  readonly session_id: string;
  readonly name: string;
  /** Null: no fixed day. */
  readonly date: string | null;
  /** `missed`: its day (or the whole week) is over. */
  readonly status: "planned" | "missed";
  /** True when an adjustment for a while changes this unit. */
  readonly adjusted: boolean;
}

export interface OpenPlanUnitsInput {
  /** Monday of the week. */
  readonly week_start: string;
  readonly today: string;
  /** First day the plan counts; earlier days hold nothing of it. */
  readonly since: string;
  readonly units: readonly PlanWeekUnit[];
  readonly adjustments?: readonly PlanWeekAdjustment[];
  readonly trainings: readonly PlanWeekTraining[];
  /** A race near this week; absent or null = none. */
  readonly race?: PlanWeekRace | null;
}

/**
 * Units that give way to the race (F47, F103): nothing on the race day, no
 * run the day before and the day after, nothing hard or long in the last two
 * days and while recovering. They are neither open nor missed.
 */
function givesWay(unit: PlanWeekUnit, date: string, race: PlanWeekRace) {
  const left = daysBetween(date, race.date);
  if (left === 0) return true;
  if (unit.kind !== "run") return false;
  if (Math.abs(left) === 1) return true;
  return (
    unit.demanding === true &&
    left < TAPER_LAST_HARD_DAYS_BEFORE &&
    compareDate(date, race.until) <= 0
  );
}

const key = (u: { kind: PlanUnitKind; session_id: string }) =>
  `${u.kind}:${u.session_id}`;

export function openPlanUnits(input: OpenPlanUnitsInput): OpenPlanUnit[] {
  const { week_start, today, since } = input;
  const week_end = addDays(week_start, 6);
  const dayOf = (weekday: number | null) =>
    weekday === null ? null : addDays(week_start, weekday - 1);
  const adjustments = (input.adjustments ?? []).filter(
    (a) =>
      compareDate(a.start, week_end) <= 0 &&
      compareDate(a.end, week_start) >= 0,
  );
  const within = (date: string, a: PlanWeekAdjustment) =>
    compareDate(a.start, date) <= 0 && compareDate(date, a.end) <= 0;
  const covered = (date: string) => adjustments.some((a) => within(date, a));

  const base = new Map(input.units.map((u) => [key(u), u]));
  const all = new Map(base);
  for (const a of adjustments)
    for (const u of a.units) if (!all.has(key(u))) all.set(key(u), u);

  // Which units the trainings of the week are of.
  const done = new Set<string>();
  const unlinked: PlanWeekTraining[] = [];
  const trainings = [...input.trainings].sort((a, b) =>
    compareDate(a.date, b.date),
  );
  for (const t of trainings) {
    const byId =
      t.session_id === null
        ? undefined
        : all.get(key({ kind: t.kind, session_id: t.session_id }));
    // A strength workout of an older version of the plan is known by name.
    const match =
      byId ??
      (t.kind === "strength" && t.name !== null
        ? [...all.values()].find(
            (u) =>
              u.kind === "strength" && u.name === t.name && !done.has(key(u)),
          )
        : undefined);
    if (match) done.add(key(match));
    else if (t.kind !== "strength") unlinked.push(t);
  }
  // A run or cardio entered without a plan unit counts for that day's one.
  const openOfKind = (kind: PlanUnitKind) =>
    [...base.values()]
      .filter((u) => u.kind === kind && !done.has(key(u)))
      .filter((u) => {
        const date = dayOf(u.weekday);
        return date === null || compareDate(date, since) >= 0;
      })
      .sort((a, b) => a.order - b.order);
  const later: PlanWeekTraining[] = [];
  for (const t of unlinked) {
    const unit = openOfKind(t.kind).find((u) => dayOf(u.weekday) === t.date);
    if (unit) done.add(key(unit));
    else if (t.kind === "run" && t.completed) later.push(t);
  }
  // A run done on another day counts for the closest open run of the week.
  for (const t of later) {
    if (compareDate(t.date, since) < 0) continue;
    // A unit without a day is further than any day of the week.
    const distance = (u: PlanWeekUnit) => {
      const date = dayOf(u.weekday);
      return date === null ? 7 : Math.abs(daysBetween(date, t.date));
    };
    const unit = openOfKind("run").sort((a, b) => distance(a) - distance(b))[0];
    if (unit) done.add(key(unit));
  }

  // The first day of the week that is still ahead.
  const ahead = [today, week_start, since].reduce((a, b) =>
    compareDate(a, b) >= 0 ? a : b,
  );
  const uncovered: string[] = [];
  for (let d = ahead; compareDate(d, week_end) <= 0; d = addDays(d, 1))
    if (!covered(d)) uncovered.push(d);
  const weekOver = compareDate(week_end, today) < 0;

  const out: (OpenPlanUnit & { order: number })[] = [];
  const add = (u: PlanWeekUnit, date: string | null, adjusted: boolean) => {
    if (date !== null && compareDate(date, since) < 0) return;
    if (date !== null && input.race && givesWay(u, date, input.race)) return;
    out.push({
      kind: u.kind,
      session_id: u.session_id,
      name: u.name,
      date,
      status:
        weekOver || (date !== null && compareDate(date, today) < 0)
          ? "missed"
          : "planned",
      adjusted,
      order: u.order,
    });
  };

  for (const [id, unit] of all) {
    if (done.has(id)) continue;
    const own = base.get(id);
    if (unit.kind !== "strength") {
      add(unit, dayOf(unit.weekday), false);
      continue;
    }
    const changed = adjustments.flatMap((a) => {
      const u = a.units.find((x) => key(x) === id);
      return u ? [{ a, u }] : [];
    });
    // A single day first: its unit is due on that day.
    const now = changed.find(
      (c) => c.a.today_only && compareDate(c.a.end, today) >= 0,
    );
    if (now) {
      add(now.u, now.a.start, true);
      continue;
    }
    const inPlace = changed.find((c) => {
      const date = dayOf(c.u.weekday);
      return date !== null && within(date, c.a);
    });
    if (inPlace) {
      add(inPlace.u, dayOf(inPlace.u.weekday), true);
      continue;
    }
    const date = own ? dayOf(own.weekday) : null;
    if (date !== null && !covered(date)) {
      add(own!, date, false);
      continue;
    }
    const running = changed.find((c) => compareDate(c.a.end, today) >= 0);
    if (running) {
      add(running.u, null, true);
      continue;
    }
    if (!own) continue;
    if (date === null) {
      // Without a day: still open while the plan has days left this week.
      if (weekOver || uncovered.length) add(own, null, false);
    } else if (
      // Only today's session was swapped: this one stays open this week.
      compareDate(date, today) >= 0 &&
      adjustments.some((a) => a.today_only && within(date, a))
    )
      add(own, null, false);
  }

  return out
    .sort(
      (a, b) =>
        (a.date ?? "9999").localeCompare(b.date ?? "9999") ||
        Number(a.kind !== "strength") - Number(b.kind !== "strength") ||
        a.order - b.order,
    )
    .map(({ order: _order, ...u }) => u);
}
