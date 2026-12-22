/**
 * Body values (heart rate, calories, training effect, daily values of the
 * watch) belong in their own tables only, where a revoked consent deletes
 * them. The journal (`arnold.operations`, `arnold.audit_events`) is append
 * only for the server, so a value written there would outlive the
 * revocation. Every store therefore passes what it journals through
 * `withoutBodyValues`: the value is replaced by a neutral note.
 *
 * A receipt is still read back to recognise a repeated request. For that,
 * `receiptRow` brings a stored and a journaled row to the same form.
 */
import { DAILY_HEALTH_COLUMNS } from "../health/source.js";

export const BODY_VALUE_NOTE = "[Messwert, nicht protokolliert]";

/** Fields of a journaled row that hold a body value. */
export const BODY_VALUE_KEYS: ReadonlySet<string> = new Set([
  "hr_avg_bpm",
  "hr_max_bpm",
  "hr_zone_seconds",
  "calories_kcal",
  "te_aerobic",
  "te_anaerobic",
  // Daily values never pass the journal today. Left out are the two names
  // that mean something else in a plan or a run.
  ...Object.keys(DAILY_HEALTH_COLUMNS).filter(
    (key) => key !== "distance_m" && key !== "steps",
  ),
]);

/** Targets that are met by heart rate: the time in them is a reading too. */
export const HEART_RATE_TARGETS: readonly string[] = ["hr_zone", "hr_bpm"];

type Row = Record<string, unknown>;

const isBodyValue = (key: string, row: Row) =>
  BODY_VALUE_KEYS.has(key) ||
  (key === "time_in_target_s" &&
    HEART_RATE_TARGETS.includes(String(row.target_type)));

/** An audited field is `{ before, after }`; anything else is the value. */
const hide = (value: unknown, by: unknown): unknown => {
  if (value === null || value === undefined) return value;
  if (typeof value === "object" && "before" in value && "after" in value)
    return { before: hide(value.before, by), after: hide(value.after, by) };
  return by;
};

function replace(value: unknown, by: unknown): unknown {
  if (Array.isArray(value)) return value.map((v) => replace(v, by));
  if (value === null || typeof value !== "object") return value;
  const row = value as Row;
  return Object.fromEntries(
    Object.entries(row).map(([key, v]) => [
      key,
      isBodyValue(key, row) ? hide(v, by) : replace(v, by),
    ]),
  );
}

/** What the journal keeps: the same data, body values replaced by the note. */
export const withoutBodyValues = (value: unknown): unknown =>
  replace(value, BODY_VALUE_NOTE);

/**
 * A row, stored or journaled, without its body values. Null instead of the
 * note, and no "recorded" heart rate, so the row still passes its schema.
 */
export function receiptRow<T>(value: T): T {
  const plain = (v: unknown): unknown => {
    if (Array.isArray(v)) return v.map(plain);
    if (v === null || typeof v !== "object") return v;
    return Object.fromEntries(
      Object.entries(v).map(([key, x]) => [
        key,
        key === "hr_status" && x === "recorded" ? "not_provided" : plain(x),
      ]),
    );
  };
  return plain(replace(value, null)) as T;
}
