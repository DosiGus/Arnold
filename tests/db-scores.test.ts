/**
 * UX-009: the watch values for the recovery score against the real test
 * Postgres. Only with active consent, only the caller's own rows, and a
 * revocation stops them at once. All values are invented; the instant is
 * fixed, nothing depends on the clock.
 */
import { DEFAULT_PLANNER } from "./helpers/planner-modes";
import { afterAll, describe, expect, it } from "vitest";
import {
  DatabaseUserRuntime,
  readHealthDays,
  readScoreHealth,
} from "../src/server/db/runtime";
import { appDatabase, newAccount } from "./fixtures/arnold-db.js";

const db = appDatabase();
afterAll(() => db.close());

type Account = Awaited<ReturnType<typeof newAccount>>;
const NOW = new Date("2026-11-16T07:00:00Z");

const grant = (a: Account) =>
  db.asUser(a.userId, (c) =>
    c.query(
      `insert into arnold.health_consents (user_id, scope, text_version, granted_at)
       values ($1, 'garmin_health', 'test', now())`,
      [a.userId],
    ),
  );
const revoke = (a: Account) =>
  db.asUser(a.userId, (c) =>
    c.query(
      `update arnold.health_consents set revoked_at = now()
        where user_id = $1 and scope = 'garmin_health' and revoked_at is null`,
      [a.userId],
    ),
  );
const insertDay = (a: Account, date: string, values: Record<string, number>) =>
  db.asUser(a.userId, (c) =>
    c.query(
      `insert into arnold.health_daily
         (user_id, local_date, source, resting_hr_bpm, sleep_score, hrv_last_night_ms, body_battery_high)
       values ($1, $2, 'garmin_personal', $3, $4, $5, $6)`,
      [
        a.userId,
        date,
        values.resting ?? null,
        values.sleep ?? null,
        values.hrv ?? null,
        values.battery ?? null,
      ],
    ),
  );

describe("readScoreHealth", () => {
  it("reads nothing without consent", async () => {
    const a = await newAccount(db);
    expect(await readScoreHealth(db, a.userId, "2026-11-16", NOW)).toEqual({
      status: "no_consent",
    });
  });

  it("reads only the caller's own days inside the window", async () => {
    const alice = await newAccount(db);
    const bob = await newAccount(db);
    await grant(alice);
    await grant(bob);
    await insertDay(alice, "2026-11-16", { resting: 52, sleep: 81, hrv: 47 });
    await insertDay(alice, "2026-10-01", { resting: 49 }); // too old
    await insertDay(bob, "2026-11-16", { resting: 61 });
    const health = await readScoreHealth(db, alice.userId, "2026-11-16", NOW);
    expect(health).toEqual({
      status: "consented",
      daily: [
        {
          local_date: "2026-11-16",
          resting_hr_bpm: 52,
          body_battery_high: null,
          body_battery_end_of_day: null,
          sleep_seconds: null,
          sleep_score: 81,
          hrv_last_night_ms: 47,
        },
      ],
      before: [],
      now_utc: NOW.toISOString(),
    });
  });

  it("stops at once after a revocation", async () => {
    const a = await newAccount(db);
    await grant(a);
    await insertDay(a, "2026-11-15", { battery: 70 });
    expect(
      (await readScoreHealth(db, a.userId, "2026-11-16", NOW)).status,
    ).toBe("consented");
    await revoke(a);
    expect(await readScoreHealth(db, a.userId, "2026-11-16", NOW)).toEqual({
      status: "no_consent",
    });
  });
});

describe("Health Data values come only where they are fetched", () => {
  it("has a source only for an account daily values are fetched for", async () => {
    const a = await newAccount(db);
    const auth = { assertActive: async () => {} } as never;
    const create = (dailyValues = false) =>
      DatabaseUserRuntime.create(
        db,
        a.userId,
        a.trackerId,
        auth,
        dailyValues,
        DEFAULT_PLANNER,
      );
    expect((await create()).source.healthDays).toBeUndefined();
    expect((await create(true)).source.healthDays).toBeDefined();
  });
});

describe("readHealthDays (Health Data card)", () => {
  it("reads nothing without consent", async () => {
    const a = await newAccount(db);
    await grant(a);
    await insertDay(a, "2026-11-15", { resting: 50 });
    await revoke(a);
    expect(
      await readHealthDays(db, a.userId, "2026-11-10", "2026-11-16"),
    ).toEqual({ status: "no_consent" });
  });

  it("reads only the caller's own days of the window, unknown as null", async () => {
    const alice = await newAccount(db);
    const bob = await newAccount(db);
    await grant(alice);
    await grant(bob);
    await insertDay(alice, "2026-11-16", { resting: 52, sleep: 81 });
    await insertDay(alice, "2026-11-09", { resting: 49 }); // before the window
    await insertDay(bob, "2026-11-16", { resting: 61 });
    const read = await readHealthDays(
      db,
      alice.userId,
      "2026-11-10",
      "2026-11-16",
    );
    expect(read.status).toBe("consented");
    if (read.status !== "consented") return;
    expect(read.days).toHaveLength(1);
    expect(read.days[0]).toMatchObject({
      local_date: "2026-11-16",
      resting_hr_bpm: 52,
      sleep_score: 81,
      steps: null,
      vo2max_running: null,
    });
  });

  it("tells how the last fetch ended and which day has the newest values", async () => {
    const a = await newAccount(db);
    await grant(a);
    await insertDay(a, "2026-11-01", { resting: 49 });
    await db.asUser(a.userId, (c) =>
      c.query(
        `insert into arnold.health_daily_sync (user_id, source, last_attempt_at, last_success_at, last_outcome)
         values ($1, 'garmin_personal', '2026-11-16T08:00:00Z', '2026-11-02T08:00:00Z', 'key_expired')`,
        [a.userId],
      ),
    );
    const read = await readHealthDays(
      db,
      a.userId,
      "2026-11-10",
      "2026-11-16",
      "2026-12-01",
    );
    expect(read).toEqual({
      status: "consented",
      days: [],
      fetch: {
        last_outcome: "key_expired",
        last_success_date: "2026-11-02",
        last_value_date: "2026-11-01",
        key_expires_on: "2026-12-01",
      },
    });
  });
});
