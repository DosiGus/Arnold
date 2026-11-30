/**
 * Migration 013 (effort in the strength plan) against the real test Postgres:
 * role and effort target are written through the plan service (commitWrite),
 * read back unchanged, absent for an exercise without them, cleared with null,
 * kept when the exercise is swapped; the mark "lighter week" of an adjustment
 * for a while is stored as true or not at all; and the rollback script
 * 13 → 12 → 13 works. All values are invented.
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
            set_scheme: "top_backoff",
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
    expect(bench).toMatchObject({
      exercise_role: "main",
      target_rir: 2,
      set_scheme: "top_backoff",
    });
    // Not stated stays not stated: null to the caller, no value in the row.
    expect(pulldown).toMatchObject({
      exercise_role: null,
      target_rir: null,
      set_scheme: null,
    });
    const rows = (await account.store.read()).planItems;
    expect(rows.find((r) => r.exercise_id === "bench-press")).toMatchObject({
      exercise_role: "main",
      target_rir: 2,
      set_scheme: "top_backoff",
    });
    const plain = rows.find((r) => r.exercise_id === "lat-pulldown")!;
    expect(plain).not.toHaveProperty("exercise_role");
    expect(plain).not.toHaveProperty("target_rir");
    expect(plain).not.toHaveProperty("set_scheme");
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
      { exercise_id: "bench-press", set_scheme: "pyramid" },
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

describe("plan_adjustments.lighter", () => {
  const STAMP = "2026-11-17T08:00:00.000Z";
  const version = async (account: Account, status: "active" | "temporary") => {
    const id = `pv_${randomUUID()}`;
    await db.asUser(account.userId, (c) =>
      c.query(
        `insert into arnold.plan_versions (user_id, plan_version_id, plan_family_id, version_no, name, status, activated_at_utc, created_at_utc, updated_at_utc, row_revision)
         values ($1, $2, $3, 1, 'Testplan', $4, $5, $6, $6, 1)`,
        [
          account.userId,
          id,
          `pf_${randomUUID()}`,
          status,
          status === "active" ? STAMP : null,
          STAMP,
        ],
      ),
    );
    return id;
  };
  const adjustment = (
    account: Account,
    temp: string,
    base: string,
    start: string,
    lighter: boolean | null,
  ) =>
    db.asUser(account.userId, (c) =>
      c.query(
        `insert into arnold.plan_adjustments (user_id, plan_adjustment_id, plan_version_id, base_plan_version_id, kind, start_date_local, end_date_local, timezone, lighter, status, created_at_utc, updated_at_utc, row_revision)
         values ($1, $2, $3, $4, 'range', $5, $5, 'Europe/Berlin', $6, 'draft', $7, $7, 1)`,
        [
          account.userId,
          `pa_${randomUUID()}`,
          temp,
          base,
          start,
          lighter,
          STAMP,
        ],
      ),
    );

  it("reads a lighter week back as true and an ordinary adjustment without the field", async () => {
    const account = await newAccount(db);
    const base = await version(account, "active");
    await adjustment(
      account,
      await version(account, "temporary"),
      base,
      "2026-11-20",
      true,
    );
    await adjustment(
      account,
      await version(account, "temporary"),
      base,
      "2026-11-27",
      null,
    );
    const rows = (await account.store.read()).planAdjustments;
    expect(rows).toHaveLength(2);
    const [light, plain] = [...rows].sort((a, b) =>
      a.start_date_local < b.start_date_local ? -1 : 1,
    );
    expect(light.lighter).toBe(true);
    expect(plain).not.toHaveProperty("lighter");
  });

  it("stores only true: false is refused by the table", async () => {
    const account = await newAccount(db);
    const base = await version(account, "active");
    const temp = await version(account, "temporary");
    await expect(
      adjustment(account, temp, base, "2026-11-20", false),
    ).rejects.toThrow(/check/);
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
            where table_schema = 'arnold'
              and table_name in ('plan_items', 'plan_adjustments')`,
        )
      ).rows.map((r) => r.column_name as string);
    try {
      expect(await migrate(url.toString())).toEqual([
        1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15,
      ]);
      expect(await columns()).toEqual(
        expect.arrayContaining([
          "exercise_role",
          "target_rir",
          "set_scheme",
          "lighter",
        ]),
      );
      const userId = `usr_${randomUUID()}`;
      await exec(
        "insert into arnold.users (user_id, tracker_id) values ($1, $2)",
        [userId, `trk_${randomUUID()}`],
      );
      await exec(
        `insert into arnold.operations (user_id, request_id, fingerprint, actor, changes, result)
         values ($1, 'r-role', 'f', 'a', $2, '{}'), ($1, 'r-rir', 'f', 'a', $3, '{}'),
                ($1, 'r-plain', 'f', 'a', $4, '{}'), ($1, 'r-lighter', 'f', 'a', $5, '{}'),
                ($1, 'r-adjusted', 'f', 'a', $6, '{}')`,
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
          JSON.stringify([
            {
              table: "planAdjustments",
              before: null,
              after: { lighter: true },
            },
          ]),
          JSON.stringify([
            { table: "planAdjustments", before: null, after: { kind: "week" } },
          ]),
        ],
      );
      await exec(await readFile("db/rollback/015_down.sql", "utf8"));
      await exec(await readFile("db/rollback/014_down.sql", "utf8"));
      const script = await readFile("db/rollback/013_down.sql", "utf8");
      await exec(script);
      expect(await columns()).not.toContain("exercise_role");
      expect(await columns()).not.toContain("target_rir");
      expect(await columns()).not.toContain("lighter");
      expect(await columns()).not.toContain("set_scheme");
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
        (
          await exec(
            "select request_id from arnold.operations order by request_id",
          )
        ).rows,
      ).toEqual([{ request_id: "r-adjusted" }, { request_id: "r-plain" }]);
      expect(
        (
          await exec(
            "select max(version)::int as v from arnold.schema_migrations",
          )
        ).rows[0].v,
      ).toBe(12);
      await expect(exec(script)).rejects.toThrow(/not applied/);
      expect(await migrate(url.toString())).toEqual([13, 14, 15]);
      expect(await columns()).toContain("target_rir");
      expect(await columns()).toContain("lighter");
    } finally {
      await asOwner((c) => c.query(`drop database ${name} with (force)`));
    }
  });
});
