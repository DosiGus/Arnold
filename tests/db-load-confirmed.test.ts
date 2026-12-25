/**
 * Migration 018 against the real test Postgres: a start weight the user states
 * is no estimate any more, also where it equals one; the rollback script takes
 * the column and its receipts away and nothing else. All values are invented.
 */
import { randomUUID } from "node:crypto";
import pg from "pg";
import { afterAll, describe, expect, inject, it } from "vitest";
import { migrate } from "../src/server/db/migrate";
import type { PlanEdit } from "../src/shared/plan-contract";
import { appDatabase, newAccount } from "./fixtures/arnold-db.js";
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

describe("a confirmed start weight (018)", () => {
  it("is stored, survives other edits and a copy, and goes with the weight", async () => {
    const account = await newAccount(db);
    const created = await account.plans.createTrainingPlan({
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
              rep_min: 8,
              rep_max: 10,
              target_load_kg: 50,
            },
          ],
        },
      ],
    });
    expect(created.ok, created.error?.message).toBe(true);
    let plan = created.result!.plan!.version;
    const bench = () => plan.sessions[0].exercises[0];
    const edit = async (targets: Record<string, unknown>) => {
      const response = await account.plans.updatePlanDraft({
        request_id: randomUUID(),
        plan_version_id: plan.plan_version_id,
        expected_row_revision: plan.row_revision,
        edits: [
          {
            type: "update_plan_exercise_targets",
            plan_item_id: bench().plan_item_id,
            targets,
          } as PlanEdit,
        ],
      });
      expect(response.ok, response.error?.message).toBe(true);
      plan = response.result!.plan!.version;
    };
    const stored = async () =>
      (
        await db.asUser(account.userId, (c) =>
          c.query(
            "select load_confirmed from arnold.plan_items where plan_version_id = $1",
            [plan.plan_version_id],
          ),
        )
      ).rows.map((r) => r.load_confirmed);

    expect(bench()).not.toHaveProperty("load_confirmed");
    expect(await stored()).toEqual([null]);
    // The same number again: the user's word for it.
    await edit({ target_load_kg: 50 });
    expect(bench().load_confirmed).toBe(true);
    expect(await stored()).toEqual([true]);
    await edit({ target_sets: 4 });
    expect(bench().load_confirmed).toBe(true);

    const draft = plan;
    const copy = await account.plans.createPlanVersion({
      request_id: randomUUID(),
      source_plan_version_id: draft.plan_version_id,
    });
    expect(copy.ok, copy.error?.message).toBe(true);
    plan = copy.result!.plan!.version;
    expect(bench().load_confirmed).toBe(true);

    await edit({ target_load_kg: null });
    expect(bench()).not.toHaveProperty("load_confirmed");
    expect(await stored()).toEqual([null]);
  });
});

describe("rollback script 018 → 17 → 18", () => {
  it("drops the column with its receipts and applies again", async () => {
    const admin = new URL(inject("databaseAdminUrl"));
    const name = `arnold_rollback_${randomUUID().replaceAll("-", "")}`;
    await connected(admin.toString(), (c) =>
      c.query(`create database ${name}`),
    );
    const url = new URL(admin);
    url.pathname = `/${name}`;
    const state = () =>
      connected(url.toString(), async (c) => ({
        version: (
          await c.query(
            "select max(version)::int as v from arnold.schema_migrations",
          )
        ).rows[0].v,
        column: (
          await c.query(
            `select 1 from information_schema.columns
              where table_schema = 'arnold' and table_name = 'plan_items'
                and column_name = 'load_confirmed'`,
          )
        ).rowCount,
      }));
    try {
      await migrate(url.toString());
      expect((await state()).column).toBe(1);
      await rollbackTo(url.toString(), 17);
      expect(await state()).toEqual({ version: 17, column: 0 });
      expect(await migrate(url.toString())).toEqual(versionsFrom(18));
      expect((await state()).column).toBe(1);
    } finally {
      await connected(admin.toString(), (c) =>
        c.query(`drop database ${name} with (force)`),
      );
    }
  });
});
