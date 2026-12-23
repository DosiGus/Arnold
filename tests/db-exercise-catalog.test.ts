/**
 * Migration 014 (exercise catalog) against the real test Postgres: a new
 * account gets the whole catalog with its classification, an account from
 * before is brought up to date once without touching the user's own exercise
 * or how an exercise is measured, and the rollback script 14 → 13 → 14
 * works. All values are invented.
 */
import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import pg from "pg";
import { afterAll, describe, expect, inject, it } from "vitest";
import { migrate } from "../src/server/db/migrate";
import { rollbackTo, versionsFrom } from "./fixtures/migrations";
import { ensureStarterCatalog } from "../src/server/db/runtime";
import { catalogRequestId } from "../src/server/account/catalog";
import {
  LATER_CATALOG_IDS,
  STARTER_EXERCISES,
} from "../src/shared/exercise-starter-catalog";
import { appDatabase, asOwner, newAccount } from "./fixtures/arnold-db.js";

const db = appDatabase();
afterAll(() => db.close());

describe("the catalog in an account", () => {
  it("gives a new account every exercise with kind, level and muscles", async () => {
    const account = await newAccount(db);
    const rows = (await account.store.read()).exercises;
    expect(rows).toHaveLength(STARTER_EXERCISES.length);
    expect(rows.find((r) => r.exercise_id === "squat")).toMatchObject({
      name_de: "Kniebeugen",
      kind: "strength",
      mechanic: "compound",
      level: "beginner",
      primary_muscles: ["quads", "glutes"],
      secondary_muscles: ["adductors", "lower_back"],
      row_revision: 1,
    });
    expect(rows.find((r) => r.exercise_id === "box-jump")).toMatchObject({
      kind: "plyometric",
      default_load_basis: "bodyweight_only",
    });
    expect(await account.store.hasOperation(catalogRequestId())).toBe(true);
    // A second start does nothing.
    await ensureStarterCatalog(
      account.store,
      account.trackerId,
      account.userId,
    );
    expect(
      (await account.store.read()).exercises.every((r) => r.row_revision === 1),
    ).toBe(true);
  });

  it("brings an account from before up to date, once, and leaves the rest alone", async () => {
    const account = await newAccount(db);
    // Turn it into an account of the first catalog: only a few exercises,
    // unclassified, one measured the user's way, plus an exercise of their own.
    await asOwner(async (c) => {
      await c.query("delete from arnold.operations where user_id = $1", [
        account.userId,
      ]);
      await c.query(
        `delete from arnold.exercises
          where user_id = $1 and exercise_id not in ('bench-press', 'goblet-squat')`,
        [account.userId],
      );
      await c.query(
        `update arnold.exercises
            set kind = null, mechanic = null, level = null,
                primary_muscles = null, secondary_muscles = null, name_en = null
          where user_id = $1`,
        [account.userId],
      );
      await c.query(
        `update arnold.exercises
            set default_load_basis = 'per_implement', default_implement_count = 2
          where user_id = $1 and exercise_id = 'goblet-squat'`,
        [account.userId],
      );
      await c.query(
        `insert into arnold.exercises (user_id, exercise_id, name_de, family_key, variant_key, equipment, primary_muscle, default_load_basis, default_execution_mode, default_implement_count, status, created_at_utc, updated_at_utc, row_revision)
         select user_id, 'custom-landmine', 'Landmine Press', 'press', 'custom-landmine', 'Langhantel', 'Schultern', 'total', 'bilateral_simultaneous', 1, 'active', created_at_utc, updated_at_utc, 1
           from arnold.exercises where user_id = $1 and exercise_id = 'bench-press'`,
        [account.userId],
      );
    });
    const before = (await account.store.read()).exercises;
    expect(before).toHaveLength(3);
    expect(
      before.find((r) => r.exercise_id === "bench-press"),
    ).not.toHaveProperty("kind");

    await ensureStarterCatalog(
      account.store,
      account.trackerId,
      account.userId,
    );

    const after = (await account.store.read()).exercises;
    expect(after).toHaveLength(STARTER_EXERCISES.length + 1);
    expect(after.find((r) => r.exercise_id === "bench-press")).toMatchObject({
      kind: "strength",
      primary_muscles: ["chest"],
      row_revision: 2,
    });
    // Measured the user's way before: stays that way.
    expect(after.find((r) => r.exercise_id === "goblet-squat")).toMatchObject({
      default_load_basis: "per_implement",
      default_implement_count: 2,
      kind: "strength",
    });
    const own = after.find((r) => r.exercise_id === "custom-landmine")!;
    expect(own).toMatchObject({ name_de: "Landmine Press", row_revision: 1 });
    expect(own).not.toHaveProperty("kind");
    expect(own).not.toHaveProperty("primary_muscles");
  });

  it("gives an account of catalog 3 every later exercise at its next start", async () => {
    const account = await newAccount(db);
    // Turn it into an account of catalog 3: the new rows are gone, the five
    // leg raises have their old muscles, the catalog's own record is cleared.
    await asOwner(async (c) => {
      await c.query("delete from arnold.operations where user_id = $1", [
        account.userId,
      ]);
      await c.query(
        "delete from arnold.exercises where user_id = $1 and exercise_id = any($2)",
        [account.userId, [...LATER_CATALOG_IDS]],
      );
      await c.query(
        `update arnold.exercises set secondary_muscles = '[]'::jsonb
          where user_id = $1 and exercise_id = 'hanging-leg-raise'`,
        [account.userId],
      );
    });
    const before = (await account.store.read()).exercises;
    expect(before).toHaveLength(
      STARTER_EXERCISES.length - LATER_CATALOG_IDS.size,
    );

    await ensureStarterCatalog(
      account.store,
      account.trackerId,
      account.userId,
    );

    const after = (await account.store.read()).exercises;
    expect(after).toHaveLength(388);
    const ids = new Set(after.map((r) => r.exercise_id));
    for (const id of LATER_CATALOG_IDS) expect(ids.has(id), id).toBe(true);
    expect(
      after.find((r) => r.exercise_id === "hanging-leg-raise")
        ?.secondary_muscles,
    ).toContain("hip_flexors");
  });

  it("refuses a kind or muscle list the table does not know", async () => {
    const account = await newAccount(db);
    const set = (sql: string) =>
      asOwner((c) =>
        c.query(
          `update arnold.exercises set ${sql} where user_id = $1 and exercise_id = 'squat'`,
          [account.userId],
        ),
      );
    await expect(set("kind = 'cardio'")).rejects.toThrow(/check/);
    await expect(set(`primary_muscles = '"quads"'`)).rejects.toThrow(/check/);
  });
});

describe("rollback script 014 → 13 → 14", () => {
  it("drops the columns and the receipts carrying them, keeps the exercises, and 014 applies again", async () => {
    const admin = new URL(inject("databaseAdminUrl"));
    const name = `arnold_rollback_${randomUUID().replaceAll("-", "")}`;
    await asOwner((c) => c.query(`create database ${name}`));
    const url = new URL(admin);
    url.pathname = `/${name}`;
    const exec = async (sql: string, params: unknown[] = []) => {
      const client = new pg.Client({ connectionString: url.toString() });
      await client.connect();
      try {
        return await client.query(sql, params);
      } finally {
        await client.end();
      }
    };
    const columns = async () =>
      (
        await exec(
          `select column_name from information_schema.columns
            where table_schema = 'arnold' and table_name = 'exercises'`,
        )
      ).rows.map((r) => r.column_name as string);
    const NEW = [
      "kind",
      "mechanic",
      "level",
      "primary_muscles",
      "secondary_muscles",
    ];
    try {
      expect(await migrate(url.toString())).toEqual(versionsFrom(1));
      expect(await columns()).toEqual(expect.arrayContaining(NEW));
      const userId = `usr_${randomUUID()}`;
      await exec(
        "insert into arnold.users (user_id, tracker_id) values ($1, $2)",
        [userId, `trk_${randomUUID()}`],
      );
      await exec(
        `insert into arnold.exercises (user_id, exercise_id, name_de, family_key, variant_key, equipment, primary_muscle, default_load_basis, default_execution_mode, default_implement_count, kind, primary_muscles, status, created_at_utc, updated_at_utc, row_revision)
         values ($1, 'box-jump', 'Box Jumps', 'jump', 'box-jump', 'Körpergewicht', 'Beine', 'bodyweight_only', 'bilateral_simultaneous', 1, 'plyometric', '["quads"]', 'active', '2026-11-29T10:00:00.000Z', '2026-11-29T10:00:00.000Z', 1)`,
        [userId],
      );
      await exec(
        `insert into arnold.operations (user_id, request_id, fingerprint, actor, changes, result)
         values ($1, 'exercise-catalog-v2', 'f', 'a', '[]', '{}'),
                ($1, 'r-kind', 'f', 'a', $2, '{}'),
                ($1, 'r-muscles', 'f', 'a', $3, '{}'),
                ($1, 'r-plain', 'f', 'a', $4, '{}')`,
        [
          userId,
          JSON.stringify([
            { table: "exercises", before: null, after: { kind: "strength" } },
          ]),
          JSON.stringify([
            {
              table: "exercises",
              before: { secondary_muscles: ["glutes"] },
              after: {},
            },
          ]),
          JSON.stringify([
            { table: "exercises", before: null, after: { name_de: "Eigene" } },
          ]),
        ],
      );
      await rollbackTo(url.toString(), 14);
      const script = await readFile("db/rollback/014_down.sql", "utf8");
      await exec(script);
      for (const column of NEW) expect(await columns()).not.toContain(column);
      // The exercise stays: plans and sets may refer to it.
      expect(
        (await exec("select exercise_id from arnold.exercises")).rows,
      ).toEqual([{ exercise_id: "box-jump" }]);
      expect(
        (await exec("select request_id from arnold.operations")).rows,
      ).toEqual([{ request_id: "r-plain" }]);
      expect(
        (
          await exec(
            "select max(version)::int as v from arnold.schema_migrations",
          )
        ).rows[0].v,
      ).toBe(13);
      await expect(exec(script)).rejects.toThrow(/not applied/);
      expect(await migrate(url.toString())).toEqual(versionsFrom(14));
      expect(await columns()).toEqual(expect.arrayContaining(NEW));
    } finally {
      await asOwner((c) => c.query(`drop database ${name} with (force)`));
    }
  });
});
