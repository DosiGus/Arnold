/**
 * Migration 015 (weekday and cardio of a strength session) against the real
 * test Postgres: both values are written through the plan service
 * (commitWrite), read back, absent without them, cleared with null, shared by
 * every position of the session, invisible to another account, and the
 * rollback script 15 → 14 → 15 works. All values are invented.
 */
import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import pg from "pg";
import { afterAll, describe, expect, inject, it } from "vitest";
import { migrate } from "../src/server/db/migrate";
import { rollbackTo, versionsFrom } from "./fixtures/migrations";
import type { PlanEdit } from "../src/shared/plan-contract";
import { appDatabase, asOwner, newAccount } from "./fixtures/arnold-db.js";

const db = appDatabase();
afterAll(() => db.close());

type Account = Awaited<ReturnType<typeof newAccount>>;

const exercise = (exercise_id: string) => ({
  exercise_id,
  target_sets: 3,
  rep_min: 8,
  rep_max: 12,
});

async function createPlan(account: Account) {
  const response = await account.plans.createTrainingPlan({
    request_id: randomUUID(),
    name: "Testplan",
    origin: "ai_proposal",
    sessions: [
      {
        session_name: "Oberkörper",
        preferred_weekday: 2,
        cardio_finisher_min: 15,
        exercises: [exercise("bench-press"), exercise("lat-pulldown")],
      },
      { session_name: "Beine", exercises: [exercise("squat")] },
    ],
  });
  expect(response.ok, response.error?.message).toBe(true);
  return response.result!.plan!.version;
}

type Plan = Awaited<ReturnType<typeof createPlan>>;

async function update(account: Account, plan: Plan, edits: PlanEdit[]) {
  const response = await account.plans.updatePlanDraft({
    request_id: randomUUID(),
    plan_version_id: plan.plan_version_id,
    expected_row_revision: plan.row_revision,
    edits,
  });
  expect(response.ok, response.error?.message).toBe(true);
  return response.result!.plan!.version;
}

/** The two columns as stored, per exercise. */
const stored = async (account: Account) =>
  (
    await db.asUser(account.userId, (c) =>
      c.query(
        `select exercise_id, preferred_weekday, cardio_finisher_min
           from arnold.plan_items order by exercise_id`,
      ),
    )
  ).rows;

const row = (
  exercise_id: string,
  preferred_weekday: number | null,
  cardio_finisher_min: number | null,
) => ({ exercise_id, preferred_weekday, cardio_finisher_min });

describe("plan_items.preferred_weekday and cardio_finisher_min", () => {
  it("stores them on every position of the session and reads them back", async () => {
    const account = await newAccount(db);
    const plan = await createPlan(account);
    expect(
      plan.sessions.map((s) => [s.preferred_weekday, s.cardio_finisher_min]),
    ).toEqual([
      [2, 15],
      [null, null],
    ]);
    expect(await stored(account)).toEqual([
      row("bench-press", 2, 15),
      row("lat-pulldown", 2, 15),
      row("squat", null, null),
    ]);
    // Not stated reads back without the field.
    const squat = (await account.store.read()).planItems.find(
      (r) => r.exercise_id === "squat",
    )!;
    expect(squat).not.toHaveProperty("preferred_weekday");
    expect(squat).not.toHaveProperty("cardio_finisher_min");
  });

  it("changes and clears them, and a new exercise joins the session", async () => {
    const account = await newAccount(db);
    const plan = await createPlan(account);
    const [upper, legs] = plan.sessions;
    const moved = await update(account, plan, [
      {
        type: "set_session_weekday",
        session_id: legs!.session_id,
        preferred_weekday: 5,
      },
      { type: "set_cardio_finisher", cardio_finisher_min: 20 },
      {
        type: "add_plan_exercise",
        session_id: legs!.session_id,
        exercise_id: "leg-press",
        target_sets: 3,
        rep_min: 8,
        rep_max: 12,
      },
    ]);
    expect(await stored(account)).toEqual([
      row("bench-press", 2, 20),
      row("lat-pulldown", 2, 20),
      row("leg-press", 5, 20),
      row("squat", 5, 20),
    ]);

    const cleared = await update(account, moved, [
      {
        type: "set_session_weekday",
        session_id: upper!.session_id,
        preferred_weekday: null,
      },
      { type: "set_cardio_finisher", cardio_finisher_min: null },
    ]);
    expect(
      cleared.sessions.map((s) => [s.preferred_weekday, s.cardio_finisher_min]),
    ).toEqual([
      [null, null],
      [5, null],
    ]);
    expect(await stored(account)).toEqual([
      row("bench-press", null, null),
      row("lat-pulldown", null, null),
      row("leg-press", 5, null),
      row("squat", 5, null),
    ]);
  });

  it("refuses values outside the ranges, in the service and in the table", async () => {
    const account = await newAccount(db);
    for (const settings of [
      { preferred_weekday: 0 },
      { preferred_weekday: 8 },
      { cardio_finisher_min: 4 },
      { cardio_finisher_min: 31 },
    ]) {
      const response = await account.plans.createTrainingPlan({
        request_id: randomUUID(),
        name: "Testplan",
        origin: "ai_proposal",
        sessions: [
          {
            session_name: "A",
            ...settings,
            exercises: [exercise("bench-press")],
          },
        ],
      });
      expect(response.ok).toBe(false);
    }
    expect((await account.store.read()).plans).toHaveLength(0);

    await createPlan(account);
    for (const assignment of [
      "preferred_weekday = 8",
      "cardio_finisher_min = 31",
    ])
      await expect(
        db.asUser(account.userId, (c) =>
          c.query(`update arnold.plan_items set ${assignment}`),
        ),
      ).rejects.toThrow(/check/);
  });

  it("hides them from another account and lets it change nothing", async () => {
    const owner = await newAccount(db);
    const stranger = await newAccount(db);
    const plan = await createPlan(owner);
    const before = await stored(owner);

    expect(await stored(stranger)).toEqual([]);
    const written = await db.asUser(stranger.userId, (c) =>
      c.query(
        `update arnold.plan_items
            set preferred_weekday = 7, cardio_finisher_min = 30
          where user_id = $1`,
        [owner.userId],
      ),
    );
    expect(written.rowCount).toBe(0);
    for (const edit of [
      {
        type: "set_session_weekday" as const,
        session_id: plan.sessions[0]!.session_id,
        preferred_weekday: 7,
      },
      { type: "set_cardio_finisher" as const, cardio_finisher_min: 30 },
    ]) {
      const response = await stranger.plans.updatePlanDraft({
        request_id: randomUUID(),
        plan_version_id: plan.plan_version_id,
        expected_row_revision: plan.row_revision,
        edits: [edit],
      });
      expect(response.ok).toBe(false);
    }
    expect(await stored(owner)).toEqual(before);
  });
});

describe("rollback script 015 → 14 → 15", () => {
  it("drops the columns and the receipts carrying them, and 015 applies again", async () => {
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
    const added = ["preferred_weekday", "cardio_finisher_min"];
    try {
      await migrate(url.toString());
      expect(await columns()).toEqual(expect.arrayContaining(added));
      const userId = `usr_${randomUUID()}`;
      await exec(
        "insert into arnold.users (user_id, tracker_id) values ($1, $2)",
        [userId, `trk_${randomUUID()}`],
      );
      const receipt = (requestId: string, change: object) =>
        exec(
          `insert into arnold.operations (user_id, request_id, fingerprint, actor, changes, result)
           values ($1, $2, 'f', 'a', $3, '{}')`,
          [userId, requestId, JSON.stringify([change])],
        );
      await receipt("r-day", {
        table: "planItems",
        before: null,
        after: { preferred_weekday: 2 },
      });
      await receipt("r-cardio", {
        table: "planItems",
        before: { cardio_finisher_min: 15 },
        after: {},
      });
      await receipt("r-plain", { table: "planItems", before: null, after: {} });
      // A run session's weekday is older (004) and its receipts stay.
      await receipt("r-run", {
        table: "planRunSessions",
        before: null,
        after: { preferred_weekday: 3 },
      });

      // Later migrations are undone first; for 015 itself this is a no-op.
      await rollbackTo(url.toString(), 15);
      const script = await readFile("db/rollback/015_down.sql", "utf8");
      await exec(script);
      for (const column of added) expect(await columns()).not.toContain(column);
      expect(
        (
          await exec(
            "select request_id from arnold.operations order by request_id",
          )
        ).rows,
      ).toEqual([{ request_id: "r-plain" }, { request_id: "r-run" }]);
      expect(
        (
          await exec(
            "select max(version)::int as v from arnold.schema_migrations",
          )
        ).rows[0].v,
      ).toBe(14);
      await expect(exec(script)).rejects.toThrow(/not applied/);
      expect(await migrate(url.toString())).toEqual(versionsFrom(15));
      expect(await columns()).toEqual(expect.arrayContaining(added));
    } finally {
      await asOwner((c) => c.query(`drop database ${name} with (force)`));
    }
  });
});
