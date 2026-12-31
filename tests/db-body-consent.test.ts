/**
 * Migration 019 against the real test Postgres: the function deletes exactly
 * the caller's body weight and body weight goals, nobody else may call it, and
 * the rollback script takes the consents and the function away and nothing
 * else. All values are invented.
 */
import { randomUUID } from "node:crypto";
import pg from "pg";
import { afterAll, describe, expect, inject, it } from "vitest";
import { migrate } from "../src/server/db/migrate";
import { appDatabase, asOwner, newAccount } from "./fixtures/arnold-db.js";
import { rollbackTo, versionsFrom } from "./fixtures/migrations";

const db = appDatabase();
afterAll(() => db.close());

const connected = async <T>(
  url: string,
  run: (client: pg.Client) => Promise<T>,
) => {
  const client = new pg.Client({ connectionString: url });
  await client.connect();
  try {
    return await run(client);
  } finally {
    await client.end();
  }
};

describe("erase_body_data (019)", () => {
  it("deletes the caller's weight entries and weight goals only", async () => {
    const [mine, theirs] = [await newAccount(db), await newAccount(db)];
    await asOwner(async (c) => {
      for (const { userId } of [mine, theirs]) {
        await c.query(
          `insert into arnold.body_weights
             (user_id, body_weight_id, measured_on, weight_kg, status, source,
              created_at_utc, updated_at_utc, row_revision)
           values ($1, 'bw-1', '2026-12-01', 80, 'active', 'chat', 'x', 'x', 1),
                  ($1, 'bw-2', '2026-12-01', 81, 'voided', 'chat', 'x', 'x', 2)`,
          [userId],
        );
        await c.query(
          `insert into arnold.goals
             (user_id, goal_id, kind, exercise_id, target_value, status,
              created_at_utc, updated_at_utc, row_revision)
           values ($1, 'g-1', 'body_weight', null, 75, 'active', 'x', 'x', 1),
                  ($1, 'g-2', 'body_weight', null, 77, 'archived', 'x', 'x', 1),
                  ($1, 'g-3', 'exercise_reps', 'bench-press', 12, 'active', 'x', 'x', 1)`,
          [userId],
        );
      }
    });
    const left = (userId: string) =>
      asOwner(async (c) => ({
        weights: (
          await c.query("select 1 from arnold.body_weights where user_id=$1", [
            userId,
          ])
        ).rowCount,
        goals: (
          await c.query(
            "select goal_id from arnold.goals where user_id=$1 order by 1",
            [userId],
          )
        ).rows.map((r) => r.goal_id),
      }));
    await db.asUser(mine.userId, (c) =>
      c.query("select arnold.erase_body_data()"),
    );
    expect(await left(mine.userId)).toEqual({ weights: 0, goals: ["g-3"] });
    expect(await left(theirs.userId)).toEqual({
      weights: 2,
      goals: ["g-1", "g-2", "g-3"],
    });
  });

  it("refuses a call without a user", async () => {
    await expect(
      connected(inject("databaseUrl"), (c) =>
        c.query("select arnold.erase_body_data()"),
      ),
    ).rejects.toThrow(/No user/);
  });

  it("may be run by arnold_app and by no one else", async () => {
    const grants = await asOwner((c) =>
      c.query(
        `select grantee from information_schema.routine_privileges
          where routine_schema = 'arnold' and routine_name = 'erase_body_data'
            and grantee <> (select tableowner from pg_tables
                             where schemaname = 'arnold' and tablename = 'users')`,
      ),
    );
    expect(grants.rows.map((r) => r.grantee)).toEqual(["arnold_app"]);
  });
});

describe("rollback script 019 → 18 → 19", () => {
  it("removes the consents and the function, keeps the answers, applies again", async () => {
    const admin = new URL(inject("databaseAdminUrl"));
    const name = `arnold_rollback_${randomUUID().replaceAll("-", "")}`;
    await connected(admin.toString(), (c) =>
      c.query(`create database ${name}`),
    );
    const url = new URL(admin);
    url.pathname = `/${name}`;
    const user = `usr_${randomUUID()}`;
    const consent = {
      text_version: "bd-1",
      granted_at_utc: "2026-12-01T08:00:00Z",
    };
    const person = { age_years: 30, body_consent: consent };
    const functions = async () =>
      connected(url.toString(), async (c) =>
        Number(
          (
            await c.query(
              "select count(*) from pg_proc where proname = 'erase_body_data'",
            )
          ).rows[0].count,
        ),
      );
    try {
      await migrate(url.toString());
      expect(await functions()).toBe(1);
      await connected(url.toString(), async (c) => {
        await c.query("insert into arnold.users (user_id) values ($1)", [user]);
        await c.query(
          `insert into arnold.onboarding_sessions
             (user_id, onboarding_session_id, owner_subject, status, revision,
              expires_at, updated_at, record)
           values ($1, 'both', $1, 'COMPLETED', 1, now(), now(), $2),
                  ($1, 'none', $1, 'COMPLETED', 1, now(), now(), $3)`,
          [
            user,
            {
              session: { profile: { person } },
              previous_answers: { profile: { person } },
            },
            { session: { profile: { person: { sex: "male" } } } },
          ],
        );
      });
      await rollbackTo(url.toString(), 18);
      expect(await functions()).toBe(0);
      const records = await connected(url.toString(), (c) =>
        c.query(
          "select record from arnold.onboarding_sessions order by onboarding_session_id",
        ),
      );
      expect(records.rows.map((r) => r.record)).toEqual([
        {
          session: { profile: { person: { age_years: 30 } } },
          previous_answers: { profile: { person: { age_years: 30 } } },
        },
        { session: { profile: { person: { sex: "male" } } } },
      ]);
      expect(await migrate(url.toString())).toEqual(versionsFrom(19));
      expect(await functions()).toBe(1);
    } finally {
      await connected(admin.toString(), (c) =>
        c.query(`drop database ${name} with (force)`),
      );
    }
  });
});
