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
}>;

export type ScheduledUnit = Readonly<{ session_id: string; date: string }>;

const isoWeekdayOf = (date: string): number =>
  new Date(`${date}T00:00:00Z`).getUTCDay() || 7;

/** True when every session of the plan has a fixed weekday. */
export const hasFixedDays = (sessions: readonly ScheduleSession[]): boolean =>
  sessions.length > 0 && sessions.every((s) => s.weekday !== null);

/**
 * The strength sessions by the calendar. `next` is the planned one, today
 * included. A session already trained for its day (in the same week, or the
 * evening before) is done. After a strength training today the next one comes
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
  const { sessions, done } = schedule;
  if (!hasFixedDays(sessions)) return null;
  const known = new Set(sessions.map((s) => s.session_id));
  // By id; by name only for a training of a session the plan no longer has.
  const trains = (d: ScheduleDone, s: ScheduleSession) =>
    d.session_id === s.session_id ||
    ((d.session_id === null || !known.has(d.session_id)) &&
      d.session_name === s.session_name);
  const openOn = (date: string, until: string) => {
    const monday = weekStart(date);
    const eve = addDays(date, -1);
    const from = compareDate(monday, eve) < 0 ? monday : eve;
    const weekday = isoWeekdayOf(date);
    return sessions.find(
      (s) =>
        s.weekday === weekday &&
        !done.some(
          (d) =>
            compareDate(d.date_local, from) >= 0 &&
            compareDate(d.date_local, until) <= 0 &&
            trains(d, s),
        ),
    );
  };

  const doneToday = done.filter((d) => d.date_local === today);
  const secondOfToday = sessions.some(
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
      if (schedule.since && compareDate(date, schedule.since) < 0) continue;
      const open = openOn(date, today);
      if (open) missed = { session_id: open.session_id, date };
    }
  return { next, missed };
}
