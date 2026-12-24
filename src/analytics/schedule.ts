/**
 * Which planned strength session falls on which day, for plans whose sessions
 * all have a fixed weekday. Pure, no clock: the day comes in as `YYYY-MM-DD`.
 * The overview, the training card, the chat text and the mobility after
 * strength all read this one answer.
 */
import { addDays, compareDate, weekStart } from "./period.js";

export type ScheduleSession = Readonly<{
  session_id: string;
  session_name: string;
  /** ISO weekday, 1 = Monday; null: no fixed day. */
  weekday: number | null;
}>;

export type ScheduleDone = Readonly<{
  date_local: string;
  session_id: string | null;
  session_name: string | null;
}>;

/** What a plan and its history say about strength days. */
export type StrengthSchedule = Readonly<{
  /** In plan order. */
  sessions: readonly ScheduleSession[];
  /** Completed strength trainings. */
  done: readonly ScheduleDone[];
  /** Day the plan began; an earlier day of this week was never missed. */
  since?: string | null;
  /**
   * The sessions that count from `from` on: the plan again, once an adjustment
   * for a while is over.
   */
  then?: Readonly<{ from: string; sessions: readonly ScheduleSession[] }>;
  /**
   * Days on which an adjustment for a while applied, with the sessions it
   * kept: what it left out was not due there.
   */
  adjusted?: readonly Readonly<{
    from: string;
    to: string;
    session_ids: ReadonlySet<string>;
  }>[];
}>;

export type ScheduledUnit = Readonly<{ session_id: string; date: string }>;

const isoWeekdayOf = (date: string): number =>
  new Date(`${date}T00:00:00Z`).getUTCDay() || 7;

/** True when every session of the plan has a fixed weekday. */
export const hasFixedDays = (sessions: readonly ScheduleSession[]): boolean =>
  sessions.length > 0 && sessions.every((s) => s.weekday !== null);

/**
 * The strength sessions by the calendar. `next` is the planned one, today
 * included. A session already trained for its day in the same week is done;
 * for a Monday session the Sunday evening before counts too, unless that
 * training caught up the old week. After a strength training today the next one comes
 * from tomorrow on, unless that training was one of today's sessions and a
 * second one of today is still open. `missed` is the first open session of
 * this week's earlier days; it is offered only on a day without a session of
 * its own, the plan itself does not move. Null for a plan without fixed days,
 * where the order of the sessions decides.
 */
export function scheduledSession(
  schedule: StrengthSchedule,
  today: string,
): { next: ScheduledUnit; missed: ScheduledUnit | null } | null {
  const { sessions, done, since } = schedule;
  if (!hasFixedDays(sessions)) return null;
  const then =
    schedule.then && hasFixedDays(schedule.then.sessions)
      ? schedule.then
      : undefined;
  const sessionsOn = (date: string) =>
    then && compareDate(date, then.from) >= 0 ? then.sessions : sessions;
  const known = new Set(
    [...sessions, ...(then?.sessions ?? [])].map((s) => s.session_id),
  );
  // By id; by name only for a training of a session the plan no longer has.
  const trains = (d: ScheduleDone, s: ScheduleSession) =>
    d.session_id === s.session_id ||
    ((d.session_id === null || !known.has(d.session_id)) &&
      d.session_name === s.session_name);
  const trainedBetween = (s: ScheduleSession, from: string, until: string) =>
    done.some(
      (d) =>
        compareDate(d.date_local, from) >= 0 &&
        compareDate(d.date_local, until) <= 0 &&
        trains(d, s),
    );
  // Trained on the Sunday before `monday` for the new week: only when the old
  // week needed it no more. Else it was the old week's catch-up.
  const trainedAhead = (s: ScheduleSession, monday: string): boolean => {
    const sunday = addDays(monday, -1);
    if (!trainedBetween(s, sunday, sunday)) return false;
    const before = addDays(monday, -7);
    return (
      (!!since && compareDate(before, since) < 0) ||
      trainedBetween(s, before, addDays(sunday, -1)) ||
      trainedAhead(s, before)
    );
  };
  const dueOn = (s: ScheduleSession, date: string) => {
    const a = schedule.adjusted?.find(
      (d) => compareDate(d.from, date) <= 0 && compareDate(date, d.to) <= 0,
    );
    return !a || a.session_ids.has(s.session_id);
  };
  const openOn = (date: string, until: string) => {
    const monday = weekStart(date);
    const weekday = isoWeekdayOf(date);
    return sessionsOn(date).find(
      (s) =>
        s.weekday === weekday &&
        // Only for days gone by; the days ahead go by `sessionsOn`.
        (compareDate(date, today) >= 0 || dueOn(s, date)) &&
        !trainedBetween(s, monday, until) &&
        !(weekday === 1 && trainedAhead(s, monday)),
    );
  };

  const doneToday = done.filter((d) => d.date_local === today);
  const secondOfToday = sessionsOn(today).some(
    (s) =>
      s.weekday === isoWeekdayOf(today) && doneToday.some((d) => trains(d, s)),
  );
  let next: ScheduledUnit | null = null;
  // Two weeks are enough: every session has a day in each of them.
  const first = doneToday.length && !secondOfToday ? 1 : 0;
  for (let offset = first; offset <= 14 && !next; offset += 1) {
    const date = addDays(today, offset);
    const open = openOn(date, date);
    if (open) next = { session_id: open.session_id, date };
  }
  if (!next) return null;

  let missed: ScheduledUnit | null = null;
  if (!doneToday.length && next.date !== today)
    for (
      let date = weekStart(today);
      compareDate(date, today) < 0 && !missed;
      date = addDays(date, 1)
    ) {
      if (since && compareDate(date, since) < 0) continue;
      const open = openOn(date, today);
      if (open) missed = { session_id: open.session_id, date };
    }
  return { next, missed };
}
