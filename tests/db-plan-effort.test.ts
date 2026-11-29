/**
 * Migration 013 (effort in the strength plan) against the real test Postgres:
 * role and effort target are written through the plan service (commitWrite),
 * read back unchanged, absent for an exercise without them, cleared with null,
 * kept when the exercise is swapped, and the rollback script 13 → 12 → 13
 * works. All values are invented.
 */
import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import pg from "pg";
import { afterAll, describe, expect, inject, it } from "vitest";
import { migrate } from "../src/server/db/migrate";
import { appDatabase, asOwner, newAccount } from "./fixtures/arnold-db.js";

const db = appDatabase();
afterAll(() => db.close());

type Account = Awaited<ReturnType<typeof newAccount>>;
async function createPlan(account: Account) {
  const response = await account.plans.createTrainingPlan({
    request_id: randomUUID(),
    name: "Testplan",
    origin: "ai_proposal",
    sessions: [
      {
        session_name: "Oberkörper",
        exercises: [
          {
            exercise_id: "bench-press",
            target_sets: 3,
            rep_min: 6,
            rep_max: 10,
            exercise_role: "main",
            target_rir: 2,
          },
          {
            exercise_id: "lat-pulldown",
            target_sets: 3,
            rep_min: 8,
            rep_max: 12,
          },
        ],
      },
    ],
  });
  expect(response.ok, response.error?.message).toBe(true);
  return response.result!.plan!.version;
}

describe("plan_items.exercise_role and target_rir", () => {
  it("stores role and effort target with the draft and reads them back", async () => {
    const account = await newAccount(db);
    const plan = await createPlan(account);
    const [bench, pulldown] = plan.sessions[0].exercises;
    expect(bench).toMatchObject({ exercise_role: "main", target_rir: 2 });
    // Not stated stays not stated: null to the caller, no value in the row.
    expect(pulldown).toMatchObject({ exercise_role: null, target_rir: null });
    const rows = (await account.store.read()).planItems;
    expect(rows.find((r) => r.exercise_id === "bench-press")).toMatchObject({
      exercise_role: "main",
      target_rir: 2,
    });
    const plain = rows.find((r) => r.exercise_id === "lat-pulldown")!;
    expect(plain).not.toHaveProperty("exercise_role");
    expect(plain).not.toHaveProperty("target_rir");
  });

  it("changes and clears them as targets, and a swap keeps them", async () => {
    const account = await newAccount(db);
    const plan = await createPlan(account);
    const [bench, pulldown] = plan.sessions[0].exercises;
    const edited = await account.plans.updatePlanDraft({
      request_id: randomUUID(),
      plan_version_id: plan.plan_version_id,
      expected_row_revision: plan.row_revision,
      edits: [
        {
          type: "update_plan_exercise_targets",
          plan_item_id: pulldown.plan_item_id,
          targets: { exercise_role: "secondary", target_rir: 1 },
        },
        {
          type: "update_plan_exercise_targets",
          plan_item_id: bench.plan_item_id,
          targets: { target_rir: null },
        },
      ],
    });
    expect(edited.ok, edited.error?.message).toBe(true);
    const after = edited.result!.plan!.version;
    expect(after.sessions[0].exercises[0]).toMatchObject({
      exercise_role: "main",
      target_rir: null,
    });
    expect(after.sessions[0].exercises[1]).toMatchObject({
      exercise_role: "secondary",
      target_rir: 1,
    });

    const swapped = await account.plans.updatePlanDraft({
      request_id: randomUUID(),
      plan_version_id: after.plan_version_id,
      expected_row_revision: after.row_revision,
      edits: [
        {
          type: "replace_plan_exercise",
          plan_item_id: pulldown.plan_item_id,
          new_exercise_id: "pull-up",
        },
      ],
    });
    expect(swapped.ok, swapped.error?.message).toBe(true);
    const active = swapped
      .result!.plan!.version.sessions[0].exercises.filter(
        (e) => e.status === "active",
      )
      .find((e) => e.exercise_id === "pull-up");
    expect(active).toMatchObject({ exercise_role: "secondary", target_rir: 1 });
  });

  it("refuses a role or an effort target outside its range", async () => {
    const account = await newAccount(db);
    for (const exercise of [
      { exercise_id: "bench-press", target_rir: 6 },
      { exercise_id: "bench-press", target_rir: -1 },
      { exercise_id: "bench-press", exercise_role: "finisher" },
    ]) {
      const response = await account.plans.createTrainingPlan({
        request_id: randomUUID(),
        name: "Testplan",
        origin: "ai_proposal",
        sessions: [{ session_name: "A", exercises: [exercise] }],
      });
      expect(response.ok).toBe(false);
    }
    expect((await account.store.read()).plans).toHaveLength(0);
  });
});

describe("rollback script 013 → 12 → 13", () => {
  it("drops the columns and the receipts carrying them, and 013 applies again", async () => {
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
            where table_schema = 'arnold' and table_name = 'plan_items'`,
        )
      ).rows.map((r) => r.column_name as string);
    try {
      expect(await migrate(url.toString())).toEqual([
        1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13,
      ]);
      expect(await columns()).toEqual(
        expect.arrayContaining(["exercise_role", "target_rir"]),
      );
      const userId = `usr_${randomUUID()}`;
      await exec(
        "insert into arnold.users (user_id, tracker_id) values ($1, $2)",
        [userId, `trk_${randomUUID()}`],
      );
      await exec(
        `insert into arnold.operations (user_id, request_id, fingerprint, actor, changes, result)
         values ($1, 'r-role', 'f', 'a', $2, '{}'), ($1, 'r-rir', 'f', 'a', $3, '{}'),
                ($1, 'r-plain', 'f', 'a', $4, '{}')`,
        [
          userId,
          JSON.stringify([
            {
              table: "planItems",
              before: null,
              after: { exercise_role: "main" },
            },
          ]),
          JSON.stringify([
            { table: "planItems", before: { target_rir: 2 }, after: {} },
          ]),
          JSON.stringify([{ table: "planItems", before: null, after: {} }]),
        ],
      );
      const script = await readFile("db/rollback/013_down.sql", "utf8");
      await exec(script);
      expect(await columns()).not.toContain("exercise_role");
      expect(await columns()).not.toContain("target_rir");
      // The effort a user reported for a set is part of 001 and stays.
      expect(
        (
          await exec(
            `select column_name from information_schema.columns
              where table_schema = 'arnold' and table_name = 'sets'`,
          )
        ).rows.map((r) => r.column_name),
      ).toContain("rir");
      expect(
        (await exec("select request_id from arnold.operations")).rows,
      ).toEqual([{ request_id: "r-plain" }]);
      expect(
        (
          await exec(
            "select max(version)::int as v from arnold.schema_migrations",
          )
        ).rows[0].v,
      ).toBe(12);
      await expect(exec(script)).rejects.toThrow(/not applied/);
      expect(await migrate(url.toString())).toEqual([13]);
      expect(await columns()).toContain("target_rir");
    } finally {
      await asOwner((c) => c.query(`drop database ${name} with (force)`));
    }
  });
});
