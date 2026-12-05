/**
 * Step target as a hint (ARN-WP W6-08, Handbuch 4.5a, F95).
 *
 * Pure: no I/O, no clock. The target is a hint beside the plan, never part
 * of the scaffold, never a block and never a limit. Without watch steps it is
 * "no_watch_data" and unknown stays unknown (no zero is invented).
 *
 * Rules: R-F95-03 (target = round500(min(avg7 + 1000, goal)); average at or
 * above the goal gives praise and no new target), R-F95-04 (+1000 at most
 * every 14 days and only with the target hit on at least 5 of 7 days),
 * R-F95-05 (no watch data: a fixed sentence, no increase logic), R-F95-06
 * (the watch's own step goal is mentioned).
 *
 * U18 (R-F95-03 against R-F95-04), as proposed: the first target comes from
 * avg7; afterwards only the 14-day grid raises it by STEP_INCREASE.
 */
import {
  STEP_HIT_DAYS,
  STEP_INCREASE,
  STEP_INCREASE_INTERVAL_DAYS,
  STEP_TARGET,
} from "./constants.js";

export interface StepDay {
  local_date: string;
  steps: number | null;
}

export interface StepTargetInput {
  today_local: string;
  /** Watch daily values; missing days are missing. */
  days: readonly StepDay[];
  /** Under 60 or unknown: 10000; from 60: 8000. */
  age_years: number | null;
  /** R-F95-06: the step goal the user has on the watch. */
  garmin_step_goal: number | null;
  previous: { target: number; set_local: string } | null;
}

export interface StepTargetResult {
  status: "target" | "praise" | "keep" | "no_watch_data";
  /** A target value, not a limit; null without data. */
  target: number | null;
  avg7: number | null;
  hit_days_of_7: number | null;
  /** 10000 or 8000 (STEP_TARGET). */
  goal: number;
  garmin_goal_mentioned: boolean;
  message_de: string;
}

const WINDOW_DAYS = 7;
const DAY_MS = 24 * 60 * 60 * 1000;

const dayNo = (date: string): number => {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date))
    throw new RangeError(`Kein Kalendertag: ${date}`);
  const n = Date.parse(`${date}T00:00:00Z`);
  if (Number.isNaN(n)) throw new RangeError(`Kein Kalendertag: ${date}`);
  return Math.round(n / DAY_MS);
};

/** Rounds to the nearest 500 (a half rounds up). */
export function round500(value: number): number {
  return Math.round(value / 500) * 500;
}

const thousands = (n: number): string =>
  String(Math.round(n)).replace(/\B(?=(\d{3})+(?!\d))/g, ".");

export const NO_WATCH_MESSAGE_DE =
  "7.000–8.000 Schritte am Tag sind ein guter Anfang";

/**
 * The seven local days before today (today is not over yet). A day without a
 * value is missing; fewer than seven days with values mean no basis.
 */
function lastSeven(
  days: readonly StepDay[],
  today_local: string,
): number[] | null {
  const today = dayNo(today_local);
  const byDay = new Map<number, number>();
  for (const d of days) {
    if (d.steps === null || !Number.isFinite(d.steps) || d.steps < 0) continue;
    byDay.set(dayNo(d.local_date), d.steps);
  }
  const values: number[] = [];
  for (let n = today - WINDOW_DAYS; n < today; n++) {
    const v = byDay.get(n);
    if (v === undefined) return null;
    values.push(v);
  }
  return values;
}

export function stepTarget(input: StepTargetInput): StepTargetResult {
  const goal =
    input.age_years !== null && input.age_years >= 60
      ? STEP_TARGET.from_60
      : STEP_TARGET.under_60;
  const garmin =
    input.garmin_step_goal !== null && input.garmin_step_goal > 0
      ? input.garmin_step_goal
      : null;
  const garminNote =
    garmin === null
      ? ""
      : ` Auf deiner Uhr steht ein Tagesziel von ${thousands(garmin)} Schritten; daran kannst du dich gern orientieren.`;
  const values = lastSeven(input.days, input.today_local);
  if (values === null)
    return {
      status: "no_watch_data",
      target: null,
      avg7: null,
      hit_days_of_7: null,
      goal,
      garmin_goal_mentioned: garmin !== null,
      message_de: `${NO_WATCH_MESSAGE_DE}.${garminNote}`,
    };

  const avg7 = values.reduce((s, v) => s + v, 0) / WINDOW_DAYS;
  const reference = input.previous?.target ?? goal;
  const hit = values.filter((v) => v >= reference).length;
  const base = {
    avg7,
    hit_days_of_7: hit,
    goal,
    garmin_goal_mentioned: garmin !== null,
  };

  if (avg7 >= goal)
    return {
      ...base,
      status: "praise",
      target: input.previous?.target ?? goal,
      message_de: `Du liegst im Schnitt bei ${thousands(avg7)} Schritten am Tag und damit über ${thousands(goal)}. Das ist gut für Gesundheit und Ausdauer, ein neues Ziel brauchst du nicht.${garminNote}`,
    };

  if (input.previous === null) {
    const target = round500(Math.min(avg7 + STEP_INCREASE, goal));
    return {
      ...base,
      status: "target",
      target,
      message_de: `Dein Schnitt der letzten Woche: ${thousands(avg7)} Schritte am Tag. Als nächstes Ziel passen etwa ${thousands(target)} Schritte, ein Zielwert und keine Obergrenze. Gut für Gesundheit und Ausdauer.${garminNote}`,
    };
  }

  const since = dayNo(input.today_local) - dayNo(input.previous.set_local);
  if (since >= STEP_INCREASE_INTERVAL_DAYS && hit >= STEP_HIT_DAYS.days) {
    const target = round500(
      Math.min(input.previous.target + STEP_INCREASE, goal),
    );
    return {
      ...base,
      status: "target",
      target,
      message_de: `Du hast ${thousands(input.previous.target)} Schritte an ${hit} von ${STEP_HIT_DAYS.of_days} Tagen erreicht. Als nächstes Ziel passen etwa ${thousands(target)} Schritte, ein Zielwert und keine Obergrenze.${garminNote}`,
    };
  }
  return {
    ...base,
    status: "keep",
    target: input.previous.target,
    message_de: `Bleib bei etwa ${thousands(input.previous.target)} Schritten am Tag; gesteigert wird frühestens nach ${STEP_INCREASE_INTERVAL_DAYS} Tagen und wenn du das Ziel an ${STEP_HIT_DAYS.days} von ${STEP_HIT_DAYS.of_days} Tagen schaffst.${garminNote}`,
  };
}
