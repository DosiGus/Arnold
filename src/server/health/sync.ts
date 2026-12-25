/**
 * Fetches and stores the daily health values (UX-015).
 *
 * Triggered when the configured user opens the overview, at most every few
 * hours (GARMIN_DAILY_REFRESH_HOURS), and right after that user gives the
 * health consent (a revocation also removed the fetch state, so that fetch
 * is never "recent"). It runs in the background: the
 * overview never waits for it, and nothing it does can make the overview
 * fail. Only the one user named in the configuration is ever fetched; the
 * user comes from the verified login, never from a tool argument.
 *
 * First fetch: the last 35 days (enough for the 28-day median). Later: from
 * the day before the oldest gap in those 35 days (that day may have been
 * incomplete) to today. A gap is a day without a value the watch measured:
 * a watch that was not synchronised for weeks delivers those days late, and
 * Garmin sends the fitness age for them all the same.
 *
 * Single-day endpoints (sleep stages, fitness age, training ...) are asked
 * only for the last 3 days, plus a backfill of at most BACKFILL_PER_FETCH
 * further days of the last 35 (BACKFILL_DAYS) for which no single-day endpoint has a stored
 * answer yet (first fetch, gaps, days from before the extended values
 * existed). A day for which Garmin had nothing is stored as EMPTY_ANSWER, so
 * it is not asked again on every fetch; only when the range answers of that
 * day have changed since (it was delivered late). That keeps the number of Garmin
 * requests per fetch small; the supplier caps it as well.
 *
 * After every successful fetch the stored answers of the last
 * FIRST_FETCH_DAYS days are read again (supplier's readStored), so a
 * corrected reading reaches the stored days without asking Garmin again.
 *
 * Writes need the active health consent (checked here, enforced again by
 * the database trigger). Every write goes through `Database.asUser`.
 */
import { BACKFILL_DAYS } from "../../analytics/planner/constants.js";
import { coversDailyValues } from "../../shared/health-consent.js";
import type { Database, Queryable } from "../db/database.js";
import type { DailyHealthConfig } from "./config.js";
import {
  DAILY_HEALTH_COLUMNS,
  type DailyHealthColumn,
  type DailyHealthDay,
  type DailyHealthFailure,
  type DailyHealthPullSource,
  type DailyHealthRaw,
  isEmptyAnswer,
} from "./source.js";

export type DailyHealthOutcome =
  "ok" | "empty" | "no_consent" | DailyHealthFailure;

export type DailyHealthRefresh =
  | { ran: false; why: "other_user" | "running" | "recent" | "no_consent" }
  | { ran: true; outcome: DailyHealthOutcome; days: number };

/** How many days the first fetch reaches back (28-day median plus margin). */
export const FIRST_FETCH_DAYS = 35;
/** Days at the end of the range that are always asked again in detail. */
export const RECENT_DETAIL_DAYS = 3;
/** The furthest the backfill of single-day values reaches back (35, U-b-9). */
export { BACKFILL_DAYS };
/** At most this many older days are filled in per fetch. */
export const BACKFILL_PER_FETCH = 7;
const HEALTH_SCOPE = "garmin_health";
const DAY_MS = 86_400_000;

export interface DailyHealthSyncOptions {
  db: Database;
  config: Extract<DailyHealthConfig, { state: "active" }>;
  source: DailyHealthPullSource;
  now?: () => number;
  /** One safe line per fetch; never the key, the token or health values. */
  log?: (line: string) => void;
}

/** The text for accounts without daily values does not cover fetching them. */
const consentToDaily = (row: { text_version: string } | undefined) =>
  row !== undefined && coversDailyValues(row.text_version);

const isoDay = (ms: number) => new Date(ms).toISOString().slice(0, 10);

/** Values only a worn and synchronised watch delivers (not the fitness age). */
const MEASURED = `coalesce(resting_hr_bpm, stress_avg, body_battery_high,
  sleep_seconds, hrv_last_night_ms, steps, kcal_total) is not null`;

/**
 * The first day to fetch: the day before the oldest gap between `earliest`
 * and `today`, never before `earliest`. Days before the very first measured
 * day are no gap. `measured` holds the measured days from `earliest` on.
 */
export function chooseFrom(
  earliest: string,
  today: string,
  firstMeasured: string | null,
  measured: Set<string>,
) {
  if (firstMeasured === null) return earliest;
  const next = (d: string) => isoDay(Date.parse(`${d}T00:00:00Z`) + DAY_MS);
  let from = firstMeasured > earliest ? firstMeasured : earliest;
  if (from > today) return earliest;
  while (from < today && measured.has(from) && measured.has(next(from)))
    from = next(from);
  return from;
}

/**
 * The days for which the single-day endpoints are asked: the last
 * RECENT_DETAIL_DAYS, then the newest days of the last BACKFILL_DAYS
 * without a stored raw answer (at most BACKFILL_PER_FETCH). Newest first.
 */
export function chooseDetailDates(today: string, withRaw: Set<string>) {
  const at = (back: number) =>
    isoDay(Date.parse(`${today}T00:00:00Z`) - back * DAY_MS);
  const dates: string[] = [];
  for (let back = 0; back < RECENT_DETAIL_DAYS; back++) dates.push(at(back));
  let filled = 0;
  for (
    let back = RECENT_DETAIL_DAYS;
    back < BACKFILL_DAYS && filled < BACKFILL_PER_FETCH;
    back++
  ) {
    if (withRaw.has(at(back))) continue;
    dates.push(at(back));
    filled++;
  }
  return dates;
}

export class DailyHealthSync {
  private running?: Promise<DailyHealthRefresh>;
  private readonly now: () => number;
  private readonly log: (line: string) => void;

  constructor(private readonly options: DailyHealthSyncOptions) {
    this.now = options.now ?? Date.now;
    this.log = options.log ?? ((line) => console.log(line));
  }

  /** True for the one account daily values are fetched for. */
  covers(userId: string): boolean {
    return userId === this.options.config.userId;
  }

  /** Expiry date of the key as configured, only for the account it serves. */
  keyExpiresOn(userId: string): string | null {
    return this.covers(userId)
      ? (this.options.config.keyExpiresOn ?? null)
      : null;
  }

  /** Fire and forget: never awaited by the overview, never throws. */
  onOverviewOpened(userId: string): void {
    this.inBackground(userId);
  }

  /** The same fetch, as soon as the consent is stored. */
  onConsentGranted(userId: string): void {
    this.inBackground(userId);
  }

  /**
   * False when the configured account does not exist (any more) or is not
   * active: nobody would ever get daily values. Read as that user.
   */
  async configuredUserExists(): Promise<boolean> {
    const { db, config } = this.options;
    return db.asUser(config.userId, async (c) => {
      const found = await c.query(
        `select 1 from arnold.users where user_id = $1 and status = 'ACTIVE'`,
        [config.userId],
      );
      return found.rowCount === 1;
    });
  }

  private inBackground(userId: string): void {
    if (userId !== this.options.config.userId) return;
    void this.refresh(userId).catch(() => {
      this.log(
        JSON.stringify({
          severity: "WARNING",
          message: "garmin daily fetch",
          outcome: "internal_error",
        }),
      );
    });
  }

  refresh(userId: string): Promise<DailyHealthRefresh> {
    if (userId !== this.options.config.userId)
      return Promise.resolve({ ran: false, why: "other_user" });
    if (this.running) return Promise.resolve({ ran: false, why: "running" });
    const run = this.run(userId).finally(() => {
      this.running = undefined;
    });
    this.running = run;
    return run;
  }

  private async run(userId: string): Promise<DailyHealthRefresh> {
    const { db, source, config } = this.options;
    const now = this.now();
    const earliest = isoDay(now - (FIRST_FETCH_DAYS - 1) * DAY_MS);
    const state = await db.asUser(userId, async (c) => {
      const consent = await c.query<{ text_version: string }>(
        `select text_version from arnold.health_consents
          where user_id = $1 and scope = $2 and revoked_at is null`,
        [userId, HEALTH_SCOPE],
      );
      const sync = await c.query<{ last_attempt_at: Date }>(
        `select last_attempt_at from arnold.health_daily_sync where user_id = $1`,
        [userId],
      );
      const first = await c.query<{ d: string | null }>(
        `select min(local_date) as d from arnold.health_daily
          where user_id = $1 and ${MEASURED}`,
        [userId],
      );
      const measured = await c.query<{ d: string }>(
        `select local_date as d from arnold.health_daily
          where user_id = $1 and local_date >= $2 and ${MEASURED}`,
        [userId, earliest],
      );
      // Only answers of the single-day endpoints count: the required range
      // answers are stored for every day of the fetched range. An answer from
      // before the range answers last changed is out of date.
      const rawDays = await c.query<{ d: string }>(
        `select local_date as d from arnold.health_daily_raw
          where user_id = $1 and local_date >= $2
          group by local_date
         having $3::text[] is null
             or max(received_at) filter (where endpoint = any($3::text[]))
                >= coalesce(max(received_at) filter (where endpoint <> all($3::text[])), '-infinity')`,
        [
          userId,
          isoDay(now - (BACKFILL_DAYS - 1) * DAY_MS),
          source.detailEndpoints ? [...source.detailEndpoints] : null,
        ],
      );
      return {
        consent: consentToDaily(consent.rows[0]),
        lastAttempt: sync.rows[0]?.last_attempt_at ?? null,
        firstMeasured: first.rows[0]?.d ?? null,
        measured: new Set(measured.rows.map((r) => r.d)),
        rawDays: new Set(rawDays.rows.map((r) => r.d)),
      };
    });
    if (!state.consent) return { ran: false, why: "no_consent" };
    if (
      state.lastAttempt &&
      now - state.lastAttempt.getTime() < config.refreshHours * 3_600_000
    )
      return { ran: false, why: "recent" };

    // Garmin's days are the user's local days; the UTC date is today or
    // yesterday for them, so the next fetch picks up the rest.
    const to = isoDay(now);
    const detailDates = chooseDetailDates(to, state.rawDays);
    // The range also has to reach the backfilled days.
    const oldest = detailDates[detailDates.length - 1];
    let from = chooseFrom(earliest, to, state.firstMeasured, state.measured);
    if (oldest < from) from = oldest;

    const result = await source.fetchDays(from, to, { detailDates });
    const outcome = await db.asUser(userId, async (c) => {
      let outcome: DailyHealthOutcome = result.ok
        ? result.rateLimited
          ? "rate_limited"
          : result.days.length > 0
            ? "ok"
            : "empty"
        : result.failure;
      let stored = 0;
      let reread = 0;
      const raw = result.ok ? (result.raw ?? []) : [];
      if (result.ok && (result.days.length > 0 || raw.length > 0)) {
        // Holding the consent row: a revocation waits until this is done.
        const consent = await c.query<{ text_version: string }>(
          `select text_version from arnold.health_consents
            where user_id = $1 and scope = $2 and revoked_at is null for share`,
          [userId, HEALTH_SCOPE],
        );
        if (!consentToDaily(consent.rows[0])) outcome = "no_consent";
        else {
          for (const day of result.days) {
            await storeDay(c, userId, source.kind, day);
            stored++;
          }
          for (const entry of raw)
            await storeRaw(
              c,
              userId,
              entry,
              source.detailEndpoints?.includes(entry.endpoint) ?? false,
            );
          reread = await rereadStored(c, userId, source, earliest);
        }
      }
      // A failed fetch has no endpoint outcomes: the last known ones stay.
      const endpoints = result.ok
        ? JSON.stringify(result.endpoints ?? {})
        : null;
      await c.query(
        `insert into arnold.health_daily_sync
           (user_id, source, last_attempt_at, last_success_at, last_outcome, endpoint_outcomes)
         values ($1, $2, $3, case when $4 in ('ok', 'empty') then $3::timestamptz end, $4,
                 coalesce($5::jsonb, '{}'::jsonb))
         on conflict (user_id) do update set
           source = excluded.source,
           last_attempt_at = excluded.last_attempt_at,
           last_success_at = coalesce(excluded.last_success_at, arnold.health_daily_sync.last_success_at),
           last_outcome = excluded.last_outcome,
           endpoint_outcomes = case when $5::jsonb is null
             then arnold.health_daily_sync.endpoint_outcomes
             else excluded.endpoint_outcomes end`,
        [userId, source.kind, new Date(now), outcome, endpoints],
      );
      return {
        outcome,
        stored,
        reread,
        endpoints: result.ok ? (result.endpoints ?? {}) : undefined,
      };
    });
    this.log(
      JSON.stringify({
        severity:
          outcome.outcome === "ok" || outcome.outcome === "empty"
            ? "INFO"
            : "WARNING",
        message: "garmin daily fetch",
        outcome: outcome.outcome,
        days: outcome.stored,
        reread: outcome.reread,
        // Endpoint names with ok/empty/unavailable/error: no values, no text.
        ...(outcome.endpoints ? { endpoints: outcome.endpoints } : {}),
      }),
    );
    return { ran: true, outcome: outcome.outcome, days: outcome.stored };
  }
}

const COLUMNS = Object.keys(DAILY_HEALTH_COLUMNS) as DailyHealthColumn[];

// Built once from the column list: every value column, unknown (null) never
// overwrites a known value. Reading stored answers again keeps received_at
// (nothing new arrived).
const upsertDay = (
  received: "excluded" | "kept",
) => `insert into arnold.health_daily
       (user_id, local_date, source, received_at, ${COLUMNS.join(", ")})
     values ($1, $2, $3, now(), ${COLUMNS.map((_, i) => `$${i + 4}`).join(", ")})
     on conflict (user_id, local_date) do update set
       source = excluded.source,
       received_at = ${received === "excluded" ? "excluded.received_at" : "arnold.health_daily.received_at"},
       ${COLUMNS.map((k) => `${k} = coalesce(excluded.${k}, arnold.health_daily.${k})`).join(",\n       ")}`;
const UPSERT_DAY = upsertDay("excluded");
const REREAD_DAY = upsertDay("kept");

/**
 * Inserts or updates one day. A value Garmin no longer sends stays as it
 * was (unknown is no reason to forget a known value).
 */
async function storeDay(
  c: Queryable,
  userId: string,
  source: string,
  day: DailyHealthDay,
  statement = UPSERT_DAY,
) {
  await c.query(statement, [
    userId,
    day.local_date,
    source,
    ...COLUMNS.map((k) => day[k]),
  ]);
}

/**
 * Reads the stored answers from `from` on again (supplier's readStored) and
 * stores the days: a value read now replaces the stored one, unknown keeps
 * it (storeDay). Inside the transaction that holds the consent row. Returns
 * the number of days written.
 */
async function rereadStored(
  c: Queryable,
  userId: string,
  source: DailyHealthPullSource,
  from: string,
): Promise<number> {
  if (!source.readStored) return 0;
  const rows = await c.query<DailyHealthRaw>(
    `select local_date, endpoint, payload from arnold.health_daily_raw
      where user_id = $1 and local_date >= $2`,
    [userId, from],
  );
  const days = source.readStored(rows.rows);
  for (const day of days)
    await storeDay(c, userId, source.kind, day, REREAD_DAY);
  return days.length;
}

/**
 * Stores one cleaned Garmin answer (replacing the one of the same day and
 * endpoint; EMPTY_ANSWER never replaces a real answer). `received_at` says
 * when a single-day endpoint was last asked, and when a range answer last
 * changed: that is how a day delivered late is noticed. In a savepoint: an
 * answer the database refuses (size, text it cannot hold) is dropped on its
 * own and never takes the day values with it.
 * The missing consent is no refused answer: it surfaces.
 */
async function storeRaw(
  c: Queryable,
  userId: string,
  entry: DailyHealthRaw,
  detail: boolean,
) {
  await c.query("savepoint health_raw");
  try {
    await c.query(
      `insert into arnold.health_daily_raw (user_id, local_date, endpoint, payload, received_at)
       values ($1, $2, $3, $4::jsonb, now())
       on conflict (user_id, local_date, endpoint) do update set
         payload = case when $5::boolean then arnold.health_daily_raw.payload
                        else excluded.payload end,
         received_at = excluded.received_at
       where $6::boolean
          or (not $5::boolean
              and arnold.health_daily_raw.payload is distinct from excluded.payload)`,
      [
        userId,
        entry.local_date,
        entry.endpoint,
        JSON.stringify(entry.payload),
        isEmptyAnswer(entry.payload),
        detail,
      ],
    );
    await c.query("release savepoint health_raw");
  } catch (error) {
    if (/health consent/i.test(String((error as Error).message))) throw error;
    await c.query("rollback to savepoint health_raw");
  }
}

// Numeric columns come back from the database as text: cast to numbers.
const SELECT_COLUMNS = `local_date, ${COLUMNS.map((k) =>
  DAILY_HEALTH_COLUMNS[k] === "num" ? `${k}::float8 as ${k}` : k,
).join(", ")}`;

/**
 * The stored days of the user from `from` to `to` (both inclusive, YYYY-MM-DD;
 * `to` optional), oldest first, with every value column. Read only, for use
 * inside a transaction of `Database.asUser` (the analyses). Unknown is null.
 */
export async function selectDailyHealth(
  c: Queryable,
  userId: string,
  from: string,
  to?: string,
): Promise<DailyHealthDay[]> {
  const rows = await c.query<DailyHealthDay>(
    `select ${SELECT_COLUMNS}
       from arnold.health_daily
      where user_id = $1 and local_date >= $2 and local_date <= $3
      order by local_date`,
    [userId, from, to ?? "9999-12-31"],
  );
  return rows.rows;
}

/** Reads the stored days of the current user from `from` on, newest last. */
export async function readDailyHealth(
  db: Database,
  userId: string,
  from: string,
): Promise<DailyHealthDay[]> {
  return db.asUser(userId, (c) => selectDailyHealth(c, userId, from));
}

/** Reads the stored days of the current user from `from` to `to`, oldest first. */
export async function readDailyHealthRange(
  db: Database,
  userId: string,
  from: string,
  to: string,
): Promise<DailyHealthDay[]> {
  return db.asUser(userId, (c) => selectDailyHealth(c, userId, from, to));
}

/**
 * The cleaned Garmin answers of the user for a period, to read the days again
 * when a field name turns out different from the assumed one.
 */
export async function readDailyHealthRaw(
  db: Database,
  userId: string,
  from: string,
  to: string,
  endpoint?: string,
): Promise<DailyHealthRaw[]> {
  return db.asUser(userId, async (c) => {
    const rows = await c.query<DailyHealthRaw>(
      `select local_date, endpoint, payload
         from arnold.health_daily_raw
        where user_id = $1 and local_date >= $2 and local_date <= $3
          and ($4::text is null or endpoint = $4)
        order by local_date, endpoint`,
      [userId, from, to, endpoint ?? null],
    );
    return rows.rows;
  });
}
