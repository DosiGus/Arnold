/**
 * How current the daily Garmin values are, whether the last fetch worked and
 * how long the personal key still lasts. Pure, no I/O, no clock: the reference
 * day comes from the caller. Nothing is claimed without its source: no fetch
 * record is no fetch state, no known expiry date is no number of days.
 */
import { daysBetween, isCalendarDate } from "./period.js";

/** Last night's values arrive during the day, so yesterday still counts. */
export const HEALTH_CURRENT_DAYS = 1;
/** From this many days on the expiry of the key is a clear warning. */
export const HEALTH_KEY_WARN_DAYS = 14;

/** True when `newest` is today or yesterday. Unknown is not current. */
export function healthValuesCurrent(
  newest: string | null,
  referenceDate: string,
): boolean {
  return (
    newest !== null && daysBetween(newest, referenceDate) <= HEALTH_CURRENT_DAYS
  );
}

/**
 * The newest day up to `referenceDate` with a heart value (HRV or resting
 * pulse): the signal every watch offer rests on.
 */
export function newestHeartDay(
  days: readonly {
    local_date: string;
    hrv_status?: string | null;
    hrv_last_night_ms: number | null;
    resting_hr_bpm: number | null;
  }[],
  referenceDate: string,
): string | null {
  let newest: string | null = null;
  for (const d of days)
    if (
      d.local_date <= referenceDate &&
      (newest === null || d.local_date > newest) &&
      ((d.hrv_status ?? null) !== null ||
        d.hrv_last_night_ms !== null ||
        d.resting_hr_bpm !== null)
    )
      newest = d.local_date;
  return newest;
}

export interface HealthFetchInput {
  /** `last_outcome` of the last fetch; null before the first one. */
  last_outcome: string | null;
  /** Calendar day of the last successful fetch. */
  last_success_date: string | null;
  /** Newest stored day with a value, however old. */
  last_value_date: string | null;
  /** Expiry of the personal key as configured; null when nobody named it. */
  key_expires_on: string | null;
}

export interface HealthFreshness {
  /** `key_refused`: Garmin no longer accepts the key. Null: nothing known. */
  fetch: "ok" | "failing" | "key_refused" | null;
  last_value_date: string | null;
  stale: boolean;
  /** Whole days until the key expires (0 today, negative after). */
  key_days_left: number | null;
  key_expires_on: string | null;
  key_expiring: boolean;
}

export function healthFreshness(
  input: HealthFetchInput,
  referenceDate: string,
): HealthFreshness {
  const o = input.last_outcome;
  const fetch =
    o === "ok" || o === "empty"
      ? "ok"
      : o === "key_expired" || o === "key_invalid"
        ? "key_refused"
        : o === "rate_limited" ||
            o === "upstream_error" ||
            o === "network_error"
          ? "failing"
          : null;
  // A fetch that worked after the named date proves the date wrong (a new key
  // whose date nobody updated): then nothing is claimed.
  const known =
    input.key_expires_on !== null &&
    isCalendarDate(input.key_expires_on) &&
    !(
      input.last_success_date !== null &&
      input.last_success_date > input.key_expires_on
    )
      ? input.key_expires_on
      : null;
  const left = known === null ? null : daysBetween(referenceDate, known);
  return {
    fetch,
    last_value_date: input.last_value_date,
    stale:
      input.last_value_date !== null &&
      !healthValuesCurrent(input.last_value_date, referenceDate),
    key_days_left: left,
    key_expires_on: known,
    key_expiring: left !== null && left <= HEALTH_KEY_WARN_DAYS,
  };
}
