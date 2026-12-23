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
}>;

const isoWeekdayOf = (date: string): number =>
  new Date(`${date}T00:00:00Z`).getUTCDay() || 7;

/** True when every session of the plan has a fixed weekday. */
export const hasFixedDays = (sessions: readonly ScheduleSession[]): boolean =>
  sessions.length > 0 && sessions.every((s) => s.weekday !== null);

/**
 * The next strength session by the calendar, today included, with its day.
 * A missed session is not moved: the plan goes on. A session already trained
 * for that day (in the same week, or the evening before) is done; after any
 * strength training today the next one comes from tomorrow on. Null for a
 * plan without fixed days, where the order of the sessions decides.
 */
export function scheduledSession(
  schedule: StrengthSchedule,
  today: string,
): { session_id: string; date: string } | null {
  const { sessions, done } = schedule;
  if (!hasFixedDays(sessions)) return null;
  const trainedToday = done.some((d) => d.date_local === today);
  // Two weeks are enough: every session has a day in each of them.
  for (let offset = trainedToday ? 1 : 0; offset <= 14; offset += 1) {
    const date = addDays(today, offset);
    const weekday = isoWeekdayOf(date);
    const monday = weekStart(date);
    const eve = addDays(date, -1);
    const from = compareDate(monday, eve) < 0 ? monday : eve;
    const open = sessions.find(
      (s) =>
        s.weekday === weekday &&
        !done.some(
          (d) =>
            compareDate(d.date_local, from) >= 0 &&
            compareDate(d.date_local, date) <= 0 &&
            (d.session_id === s.session_id ||
              d.session_name === s.session_name),
        ),
    );
    if (open) return { session_id: open.session_id, date };
  }
  return null;
}
