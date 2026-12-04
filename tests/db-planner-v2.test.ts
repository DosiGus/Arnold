/**
 * Migration 016 (planner v2, plan part) against the real test Postgres:
 * scaffold and exceptions of a plan version, hold time, superset and place
 * binding of a position, placement and race flag of a run session, own cardio
 * sessions, all through commitWrite, absent when null, frozen once the version
 * is active (I-10), kept by duplicating and replacing (I-08), invisible to
 * another account, and the rollback script 16 → 15 → 16. All values are
 * invented.
 */
import { randomUUID } from "node:crypto";
import pg from "pg";
import { afterAll, describe, expect, inject, it } from "vitest";
import { migrate } from "../src/server/db/migrate";
import { commitWrite } from "../src/server/plan/commit";
import { hideTemporary } from "../src/server/plan/domain";
import { fingerprint } from "../src/server/workout/infrastructure";
import type { EntityChange } from "../src/server/workout/infrastructure";
import type {
  ArnoldDataset,
  ArnoldPlanCardioSession,
  ArnoldPlanItem,
  ArnoldPlanRunSession,
  ArnoldPlanVersion,
} from "../src/shared/arnold-schema-v1";
import { PLAN_RULE_CODES_OVERRIDABLE } from "../src/analytics/planner/types";
import { rollbackTo, versionsFrom } from "./fixtures/migrations";
import { appDatabase, asOwner, newAccount } from "./fixtures/arnold-db.js";

const db = appDatabase();
afterAll(() => db.close());

type Account = Awaited<ReturnType<typeof newAccount>>;
const STAMP = "2026-12-03T06:00:00.000Z";
const technical = {
  created_at_utc: STAMP,
  updated_at_utc: STAMP,
  row_revision: 1,
};

/* ---------------------------------------------------------------- rows */

const scaffold = {
  format: 1,
  kind: "analysis",
  reason: "own_plan",
  planner_version: "test-1",
  created_at_utc: STAMP,
} as const;

const override = (n: number) =>
  ({
    code: PLAN_RULE_CODES_OVERRIDABLE[0],
    scope: { weekday: ((n % 7) + 1) as 1 | 2 | 3 | 4 | 5 | 6 | 7 },
    user_wording: `Ausnahme ${n}`,
    drawback_de: "Erfundener Nachteil",
    created_at: STAMP,
    plan_version: "v1",
  }) as const;

function planRow(over: Partial<ArnoldPlanVersion> = {}): ArnoldPlanVersion {
  return {
    plan_version_id: `pv-${randomUUID()}`,
    plan_family_id: `pf-${randomUUID()}`,
    version_no: 1,
    name: "Testplan",
    split_key: null,
    status: "draft",
    goal_key: null,
    days_per_week: 3,
    activated_at_utc: null,
    retired_at_utc: null,
    ...technical,
    ...over,
  };
}

function itemRow(
  planVersionId: string,
  over: Partial<ArnoldPlanItem> = {},
): ArnoldPlanItem {
  return {
    plan_item_id: `pi-${randomUUID()}`,
    plan_version_id: planVersionId,
    session_id: "sess-a",
    session_order: 1,
    session_name: "Oberkörper",
    exercise_id: "bench-press",
    exercise_order: 1,
    target_sets: 3,
    rep_min: 8,
    rep_max: 12,
    target_load_kg: null,
    target_load_basis: null,
    target_execution_mode: null,
    target_implement_count: null,
    rest_seconds: null,
    notes: null,
    status: "active",
    row_revision: 1,
    ...over,
  };
}

function runRow(
  planVersionId: string,
  over: Partial<ArnoldPlanRunSession> = {},
): ArnoldPlanRunSession {
  return {
    plan_run_session_id: `pr-${randomUUID()}`,
    plan_version_id: planVersionId,
    session_id: "sess-run",
    session_order: 5,
    session_name: "Lockerer Lauf",
    run_type: "base",
    template: { level: 1, minutes: [25, 30] },
    preferred_weekday: 4,
    status: "active",
    row_revision: 1,
    ...over,
  } as ArnoldPlanRunSession;
}

function cardioRow(
  planVersionId: string,
  over: Partial<ArnoldPlanCardioSession> = {},
): ArnoldPlanCardioSession {
  return {
    plan_cardio_session_id: `pc-${randomUUID()}`,
    plan_version_id: planVersionId,
    session_id: `sess-cardio-${randomUUID()}`,
    session_order: 7,
    session_name: "Rad locker",
    preferred_weekday: 6,
    minutes: 40,
    intensity: "easy",
    modality: "bike",
    status: "active",
    row_revision: 1,
    ...over,
  };
}

/* ------------------------------------------------------------- helpers */

/** Stores rows through commitWrite, the one write path. */
function write(account: Account, changes: EntityChange[], requestId?: string) {
  const id = requestId ?? randomUUID();
  return commitWrite({
    trackerId: account.trackerId,
    store: account.store,
    requestId: id,
    fingerprint: fingerprint(["test_planner_v2", id]),
    actorSubject: account.userId,
    clock: () => new Date(STAMP),
    build: () => ({
      changes,
      audit: [],
      result: { workout: null, sets: [], exercise: null, warnings: [] },
    }),
  });
}

const create = (
  account: Account,
  plan: ArnoldPlanVersion,
  ...rest: unknown[]
) =>
  write(account, [
    { table: "plans", before: null, after: plan },
    ...(rest.map((after) => ({
      ...(after as object),
    })) as unknown as EntityChange[]),
  ]);

const insert = (table: EntityChange["table"], after: unknown): EntityChange =>
  ({ table, before: null, after }) as EntityChange;
const change = (
  table: EntityChange["table"],
  before: { row_revision: number },
  after: object,
): EntityChange =>
  ({
    table,
    before,
    after: { ...before, ...after, row_revision: before.row_revision + 1 },
  }) as EntityChange;

/** A raw column value as stored, past the schema. */
const column = async (
  account: Account,
  table: string,
  col: string,
  order = "1",
) =>
  (
    await db.asUser(account.userId, (c) =>
      c.query(`select ${col} as v from arnold.${table} order by ${order}`),
    )
  ).rows.map((r) => r.v);

/** The plan made active, as the plan service does it. */
const activate = (account: Account, plan: ArnoldPlanVersion) =>
  write(account, [
    change("plans", plan, { status: "active", activated_at_utc: STAMP }),
  ]);

/* --------------------------------------------------------------- tests */

describe("plan_versions.week_scaffold and overrides", () => {
  it("stores and reads them back, and reads a plan without them as before", async () => {
    const alice = await newAccount(db);
    const plain = planRow();
    const withScaffold = planRow({
      week_scaffold: scaffold,
      overrides: [override(1), override(2)],
    });
    await write(alice, [insert("plans", plain), insert("plans", withScaffold)]);
    const data = await alice.store.read();
    const a = data.plans.find(
      (p) => p.plan_version_id === plain.plan_version_id,
    )!;
    const b = data.plans.find(
      (p) => p.plan_version_id === withScaffold.plan_version_id,
    )!;
    expect(a).toEqual(plain);
    expect(a).not.toHaveProperty("week_scaffold");
    expect(a).not.toHaveProperty("overrides");
    expect(b.week_scaffold).toEqual(scaffold);
    expect(b.overrides).toEqual([override(1), override(2)]);
    expect(
      await column(alice, "plan_versions", "week_scaffold", "seq"),
    ).toEqual([null, scaffold]);
  });

  it("refuses an empty list and more than five exceptions, in the contract and the database", async () => {
    const alice = await newAccount(db);
    for (const overrides of [[], [1, 2, 3, 4, 5, 6].map(override)])
      await expect(
        write(alice, [insert("plans", planRow({ overrides }))]),
      ).rejects.toMatchObject({ code: "VALIDATION_ERROR" });
    const plan = planRow();
    await write(alice, [insert("plans", plan)]);
    for (const [col, value] of [
      ["overrides", "[]"],
      ["week_scaffold", '{"format":1}'],
    ])
      await expect(
        db.asUser(alice.userId, (c) =>
          c.query(
            `update arnold.plan_versions set ${col} = $1::jsonb where plan_version_id = $2`,
            [value, plan.plan_version_id],
          ),
        ),
      ).rejects.toMatchObject({ code: "23514" });
  });

  it("keeps the receipt of an old write unchanged", async () => {
    const alice = await newAccount(db);
    const plan = planRow();
    const requestId = randomUUID();
    await write(alice, [insert("plans", plan)], requestId);
    const again = await write(alice, [insert("plans", plan)], requestId);
    expect(again.replayed).toBe(true);
    const stored = (
      await db.asUser(alice.userId, (c) =>
        c.query("select changes from arnold.operations where request_id = $1", [
          requestId,
        ]),
      )
    ).rows[0].changes;
    expect(stored).toEqual([{ table: "plans", before: null, after: plan }]);
  });

  it("never changes the scaffold or the exceptions of an activated version (I-10)", async () => {
    const alice = await newAccount(db);
    const plan = planRow({ week_scaffold: scaffold });
    await write(alice, [insert("plans", plan)]);
    await activate(alice, plan);
    const active = (await alice.store.read()).plans[0]!;
    expect(active.status).toBe("active");
    for (const patch of [
      { week_scaffold: { ...scaffold, planner_version: "test-2" } },
      { overrides: [override(1)] },
    ])
      await expect(
        write(alice, [change("plans", active, patch)]),
      ).rejects.toMatchObject({ code: "PERMISSION_DENIED" });
    expect((await alice.store.read()).plans[0]!.week_scaffold).toEqual(
      scaffold,
    );
  });
});

describe("plan_items.superset_group, target_seconds and slot_id", () => {
  it("stores and reads them, absent when null, and refuses a hold with repetitions", async () => {
    const alice = await newAccount(db);
    const plan = planRow();
    const hold = itemRow(plan.plan_version_id, {
      exercise_id: "squat",
      rep_min: null,
      rep_max: null,
      target_seconds: 45,
      superset_group: 2,
      slot_id: "slot-core",
    });
    const plain = itemRow(plan.plan_version_id, { exercise_order: 2 });
    await write(alice, [
      insert("plans", plan),
      insert("planItems", hold),
      insert("planItems", plain),
    ]);
    const items = (await alice.store.read()).planItems;
    expect(items).toEqual([hold, plain]);
    for (const key of ["target_seconds", "superset_group", "slot_id"])
      expect(items[1]).not.toHaveProperty(key);
    expect(
      await column(
        alice,
        "plan_items",
        "slot_id, target_seconds, superset_group",
      ),
    ).toBeDefined();
    await expect(
      write(alice, [
        insert(
          "planItems",
          itemRow(plan.plan_version_id, {
            target_seconds: 30,
            exercise_order: 3,
          }),
        ),
      ]),
    ).rejects.toMatchObject({ code: "VALIDATION_ERROR" });
    // The database refuses the same without the contract in front.
    await expect(
      db.asUser(alice.userId, (c) =>
        c.query(
          `update arnold.plan_items set target_seconds = 30 where plan_item_id = $1`,
          [plain.plan_item_id],
        ),
      ),
    ).rejects.toMatchObject({ code: "23514" });
    for (const [col, value] of [
      ["superset_group", 21],
      ["target_seconds", 4],
      ["slot_id", ""],
    ])
      await expect(
        db.asUser(alice.userId, (c) =>
          c.query(
            `update arnold.plan_items set ${col} = $1 where plan_item_id = $2`,
            [value, hold.plan_item_id],
          ),
        ),
      ).rejects.toMatchObject({ code: "23514" });
  });

  it("drops slot_id on a duplicated session and keeps it on a replaced exercise (I-08)", async () => {
    const alice = await newAccount(db);
    const plan = planRow();
    const item = itemRow(plan.plan_version_id, {
      slot_id: "slot-chest",
      superset_group: 1,
    });
    await write(alice, [insert("plans", plan), insert("planItems", item)]);

    const duplicated = await alice.plans.updatePlanDraft({
      request_id: randomUUID(),
      plan_version_id: plan.plan_version_id,
      expected_row_revision: 1,
      edits: [
        {
          type: "duplicate_session",
          session_id: "sess-a",
          session_name: "Kopie",
        },
      ],
    });
    expect(duplicated.ok, duplicated.error?.message).toBe(true);
    const copy = (await alice.store.read()).planItems.find(
      (row) => row.session_name === "Kopie",
    )!;
    // The copy is no place of the template (OR-68); the group label stays.
    expect(copy.slot_id).toBeUndefined();
    expect(copy.superset_group).toBe(1);

    const replaced = await alice.plans.updatePlanDraft({
      request_id: randomUUID(),
      plan_version_id: plan.plan_version_id,
      expected_row_revision: duplicated.result!.plan!.version.row_revision,
      edits: [
        {
          type: "replace_plan_exercise",
          plan_item_id: item.plan_item_id,
          new_exercise_id: "squat",
        },
      ],
    });
    expect(replaced.ok, replaced.error?.message).toBe(true);
    const now = (await alice.store.read()).planItems.filter(
      (row) => row.exercise_id === "squat" && row.status === "active",
    );
    expect(now).toHaveLength(1);
    expect(now[0]!.slot_id).toBe("slot-chest");
  });

  it("freezes them with the version", async () => {
    const alice = await newAccount(db);
    const plan = planRow();
    const item = itemRow(plan.plan_version_id, { slot_id: "slot-a" });
    await write(alice, [insert("plans", plan), insert("planItems", item)]);
    await activate(alice, plan);
    await expect(
      write(alice, [change("planItems", item, { slot_id: "slot-b" })]),
    ).rejects.toMatchObject({ code: "PERMISSION_DENIED" });
  });
});

describe("plan_run_sessions.placement, after_session_id and is_race", () => {
  it("stores and reads them, absent when null", async () => {
    const alice = await newAccount(db);
    const plan = planRow();
    const strength = itemRow(plan.plan_version_id);
    const after = runRow(plan.plan_version_id, {
      placement: "after_strength",
      after_session_id: "sess-a",
      session_id: "sess-run-1",
    });
    const race = runRow(plan.plan_version_id, {
      placement: "own_day",
      is_race: true,
      session_id: "sess-run-2",
    });
    const plain = runRow(plan.plan_version_id, { session_id: "sess-run-3" });
    await write(alice, [
      insert("plans", plan),
      insert("planItems", strength),
      insert("planRunSessions", after),
      insert("planRunSessions", race),
      insert("planRunSessions", plain),
    ]);
    const runs = (await alice.store.read()).planRunSessions;
    expect(runs).toEqual([after, race, plain]);
    for (const key of ["placement", "after_session_id", "is_race"])
      expect(runs[2]).not.toHaveProperty(key);
    expect(runs[1]).not.toHaveProperty("after_session_id");
  });

  it("couples after_session_id to after_strength and to a strength session of the version", async () => {
    const alice = await newAccount(db);
    const plan = planRow();
    await write(alice, [
      insert("plans", plan),
      insert("planItems", itemRow(plan.plan_version_id)),
    ]);
    for (const over of [
      { placement: "after_strength" as const },
      { placement: "own_day" as const, after_session_id: "sess-a" },
      { placement: "after_strength" as const, after_session_id: "gone" },
    ])
      await expect(
        write(alice, [
          insert("planRunSessions", runRow(plan.plan_version_id, over)),
        ]),
      ).rejects.toMatchObject({ code: "VALIDATION_ERROR" });
    await expect(
      db.asUser(alice.userId, (c) =>
        c.query(
          `insert into arnold.plan_run_sessions (user_id, plan_run_session_id, plan_version_id, session_id,
             session_order, session_name, run_type, template, preferred_weekday, status, row_revision, placement)
           values ($1, 'x', $2, 'r', 6, 'Lauf', 'base', '{"level":1}', 1, 'active', 1, 'after_strength')`,
          [alice.userId, plan.plan_version_id],
        ),
      ),
    ).rejects.toMatchObject({ code: "23514" });
  });
});

describe("plan_cardio_sessions", () => {
  it("is written and read like a mobility routine, absent as a list without rows", async () => {
    const alice = await newAccount(db);
    const bob = await newAccount(db);
    const plan = planRow();
    const fixed = cardioRow(plan.plan_version_id);
    const free = cardioRow(plan.plan_version_id, {
      preferred_weekday: undefined,
      modality: "walking",
    });
    // A dataset without cardio rows looks as before.
    await write(alice, [insert("plans", plan)]);
    expect(await alice.store.read()).not.toHaveProperty("planCardioSessions");
    await write(alice, [
      insert("planCardioSessions", fixed),
      insert("planCardioSessions", free),
    ]);
    const data = await alice.store.read();
    expect(data.planCardioSessions).toEqual([fixed, free]);
    expect(data.planCardioSessions![1]).not.toHaveProperty("preferred_weekday");
    // Another account sees nothing, not even through raw SQL.
    expect(await bob.store.read()).not.toHaveProperty("planCardioSessions");
    expect(
      await column(bob, "plan_cardio_sessions", "plan_cardio_session_id"),
    ).toEqual([]);
    // The strength view leaves the list out.
    const { strengthTrainingView } =
      await import("../src/shared/arnold-schema-v1");
    expect(strengthTrainingView(data)).not.toHaveProperty("planCardioSessions");
  });

  it("changes two rows of the same version separately (entityId)", async () => {
    const alice = await newAccount(db);
    const plan = planRow();
    const a = cardioRow(plan.plan_version_id, { minutes: 30 });
    const b = cardioRow(plan.plan_version_id, {
      minutes: 45,
      modality: "rowing",
    });
    await write(alice, [
      insert("plans", plan),
      insert("planCardioSessions", a),
      insert("planCardioSessions", b),
    ]);
    await write(alice, [change("planCardioSessions", b, { minutes: 60 })]);
    const rows = (await alice.store.read()).planCardioSessions!;
    expect(
      rows.find((r) => r.plan_cardio_session_id === a.plan_cardio_session_id),
    ).toEqual(a);
    expect(
      rows.find((r) => r.plan_cardio_session_id === b.plan_cardio_session_id),
    ).toMatchObject({ minutes: 60, row_revision: 2 });
    // Tombstone instead of delete.
    await write(alice, [
      change(
        "planCardioSessions",
        rows.find((r) => r.minutes === 60)!,
        {
          status: "removed",
        },
      ),
    ]);
    expect(
      (await alice.store.read()).planCardioSessions!.map((r) => r.status),
    ).toEqual(["active", "removed"]);
  });

  it("is frozen once the version is active", async () => {
    const alice = await newAccount(db);
    const plan = planRow();
    const row = cardioRow(plan.plan_version_id);
    await write(alice, [
      insert("plans", plan),
      insert("planCardioSessions", row),
    ]);
    await activate(alice, plan);
    await expect(
      write(alice, [change("planCardioSessions", row, { minutes: 20 })]),
    ).rejects.toMatchObject({ code: "PERMISSION_DENIED" });
    await expect(
      write(alice, [
        insert("planCardioSessions", cardioRow(plan.plan_version_id)),
      ]),
    ).rejects.toMatchObject({ code: "PERMISSION_DENIED" });
  });

  it("shares the session names with strength, run and mobility, and checks its values", async () => {
    const alice = await newAccount(db);
    const plan = planRow();
    await write(alice, [
      insert("plans", plan),
      insert("planItems", itemRow(plan.plan_version_id)),
      insert("planRunSessions", runRow(plan.plan_version_id)),
    ]);
    for (const session_id of ["sess-a", "sess-run"])
      await expect(
        write(alice, [
          insert(
            "planCardioSessions",
            cardioRow(plan.plan_version_id, { session_id }),
          ),
        ]),
      ).rejects.toMatchObject({ code: "VALIDATION_ERROR" });
    for (const over of [
      { minutes: 5 },
      { minutes: 91 },
      { intensity: "brutal" },
      { modality: "swimming" },
      { preferred_weekday: 8 },
    ])
      await expect(
        write(alice, [
          insert("planCardioSessions", {
            ...cardioRow(plan.plan_version_id),
            ...over,
          }),
        ]),
      ).rejects.toMatchObject({ code: "VALIDATION_ERROR" });
    await expect(
      db.asUser(alice.userId, (c) =>
        c.query(
          `insert into arnold.plan_cardio_sessions (user_id, plan_cardio_session_id, plan_version_id,
             session_id, session_order, session_name, minutes, intensity, modality, status, row_revision)
           values ($1, 'x', $2, 'c', 1, 'Rad', 5, 'easy', 'bike', 'active', 1)`,
          [alice.userId, plan.plan_version_id],
        ),
      ),
    ).rejects.toMatchObject({ code: "23514" });
  });

  it("is hidden with a temporary version", () => {
    const keep = planRow();
    const temporary = planRow({ status: "temporary" });
    const dataset = {
      plans: [keep, temporary],
      planItems: [],
      planCardioSessions: [
        cardioRow(keep.plan_version_id),
        cardioRow(temporary.plan_version_id),
      ],
    } as unknown as ArnoldDataset;
    expect(
      hideTemporary(dataset).planCardioSessions!.map((r) => r.plan_version_id),
    ).toEqual([keep.plan_version_id]);
    // Without the list, nothing is added.
    expect(
      hideTemporary({
        plans: [temporary],
        planItems: [],
      } as unknown as ArnoldDataset),
    ).not.toHaveProperty("planCardioSessions");
  });
});

describe("health_notice_acknowledgements", () => {
  it("is own-user, insert only, with a checked text version", async () => {
    const alice = await newAccount(db);
    const bob = await newAccount(db);
    const insertRow = (account: Account, version: string, adult = true) =>
      db.asUser(account.userId, (c) =>
        c.query(
          `insert into arnold.health_notice_acknowledgements
             (user_id, text_version, acknowledged_at_utc, adult_confirmed)
           values ($1, $2, '2026-12-03T06:00:00Z', $3)`,
          [account.userId, version, adult],
        ),
      );
    await insertRow(alice, "hn-1");
    await expect(insertRow(alice, "hn-1")).rejects.toMatchObject({
      code: "23505",
    });
    await expect(insertRow(alice, "v1")).rejects.toMatchObject({
      code: "23514",
    });
    await expect(insertRow(alice, "hn-2", false)).rejects.toMatchObject({
      code: "23514",
    });
    expect(
      await column(bob, "health_notice_acknowledgements", "text_version"),
    ).toEqual([]);
    await expect(
      db.asUser(alice.userId, (c) =>
        c.query("delete from arnold.health_notice_acknowledgements"),
      ),
    ).rejects.toMatchObject({ code: "42501" });
  });
});

describe("rollback script 016 → 15 → 16", () => {
  it("confirms the name of the inline check of 009", async () => {
    const names = await asOwner((c) =>
      c.query(
        `select conname from pg_constraint
          where conrelid = 'arnold.mobility_profiles'::regclass and contype = 'c'`,
      ),
    );
    expect(names.rows.map((r) => r.conname)).toContain(
      "mobility_profiles_stiff_areas_check",
    );
  });

  it("drops what 016 added, with the receipts carrying it, and 016 applies again", async () => {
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
    const columnsOf = async (table: string) =>
      (
        await exec(
          `select column_name from information_schema.columns
            where table_schema = 'arnold' and table_name = $1`,
          [table],
        )
      ).rows.map((r) => r.column_name as string);
    const tableExists = async (table: string) =>
      (
        await exec(
          `select 1 from information_schema.tables where table_schema = 'arnold' and table_name = $1`,
          [table],
        )
      ).rowCount === 1;
    const added: Record<string, string[]> = {
      plan_versions: ["week_scaffold", "overrides"],
      plan_items: ["superset_group", "target_seconds", "slot_id"],
      plan_run_sessions: ["placement", "after_session_id", "is_race"],
      run_profiles: ["long_run_minutes_max", "long_run_minutes_firm"],
    };
    try {
      await migrate(url.toString());
      for (const [table, cols] of Object.entries(added))
        expect(await columnsOf(table)).toEqual(expect.arrayContaining(cols));
      expect(await tableExists("plan_cardio_sessions")).toBe(true);
      expect(await tableExists("health_notice_acknowledgements")).toBe(true);

      const userId = `usr_${randomUUID()}`;
      await exec(
        "insert into arnold.users (user_id, tracker_id) values ($1, $2)",
        [userId, `trk_${randomUUID()}`],
      );
      await exec(
        `insert into arnold.mobility_profiles (user_id, mobility_profile_id, wants, stiff_areas,
           morning_weekdays, morning_minutes, created_at_utc, updated_at_utc, row_revision)
         values ($1, 'mp', true, array['hips','feet','adductors'], array[1], 5, 'x', 'x', 1)`,
        [userId],
      );
      const receipt = (requestId: string, change: object) =>
        exec(
          `insert into arnold.operations (user_id, request_id, fingerprint, actor, changes, result)
           values ($1, $2, 'f', 'a', $3, '{}')`,
          [userId, requestId, JSON.stringify([change])],
        );
      await receipt("r-scaffold", {
        table: "plans",
        before: null,
        after: { week_scaffold: { format: 1 } },
      });
      await receipt("r-overrides", {
        table: "plans",
        before: { overrides: [] },
        after: {},
      });
      await receipt("r-slot", {
        table: "planItems",
        before: null,
        after: { slot_id: "s" },
      });
      await receipt("r-hold", {
        table: "planItems",
        before: null,
        after: { target_seconds: 30 },
      });
      await receipt("r-superset", {
        table: "planItems",
        before: { superset_group: 1 },
        after: {},
      });
      await receipt("r-placement", {
        table: "planRunSessions",
        before: null,
        after: { placement: "own_day" },
      });
      await receipt("r-race", {
        table: "planRunSessions",
        before: null,
        after: { is_race: true },
      });
      await receipt("r-long", {
        table: "runProfiles",
        before: null,
        after: { long_run_minutes_max: 90 },
      });
      await receipt("r-cardio", {
        table: "planCardioSessions",
        before: null,
        after: {},
      });
      // Receipts without the new fields stay.
      await receipt("r-plain", { table: "plans", before: null, after: {} });
      await receipt("r-item", {
        table: "planItems",
        before: null,
        after: { preferred_weekday: 2 },
      });
      await receipt("r-run", {
        table: "planRunSessions",
        before: null,
        after: { preferred_weekday: 3 },
      });

      // Later migrations are undone first; for 016 itself this is a no-op.
      await rollbackTo(url.toString(), 16);
      const script = (await import("node:fs")).readFileSync(
        "db/rollback/016_down.sql",
        "utf8",
      );
      await exec(script);
      for (const [table, cols] of Object.entries(added))
        for (const col of cols)
          expect(await columnsOf(table)).not.toContain(col);
      expect(await tableExists("plan_cardio_sessions")).toBe(false);
      expect(await tableExists("health_notice_acknowledgements")).toBe(false);
      expect(
        (
          await exec(
            "select request_id from arnold.operations order by request_id",
          )
        ).rows,
      ).toEqual([
        { request_id: "r-item" },
        { request_id: "r-plain" },
        { request_id: "r-run" },
      ]);
      expect(
        (await exec("select stiff_areas from arnold.mobility_profiles")).rows[0]
          .stiff_areas,
      ).toEqual(["hips"]);
      // The old limit of 8 areas is back.
      await expect(
        exec(`update arnold.mobility_profiles set stiff_areas = array['feet']`),
      ).rejects.toMatchObject({ code: "23514" });
      expect(
        (
          await exec(
            "select max(version)::int as v from arnold.schema_migrations",
          )
        ).rows[0].v,
      ).toBe(15);
      await expect(exec(script)).rejects.toThrow(/not applied/);

      expect(await migrate(url.toString())).toEqual(versionsFrom(16));
      for (const [table, cols] of Object.entries(added))
        expect(await columnsOf(table)).toEqual(expect.arrayContaining(cols));
      expect(await tableExists("plan_cardio_sessions")).toBe(true);
      await exec(
        `update arnold.mobility_profiles set stiff_areas = array['feet']`,
      );
    } finally {
      await asOwner((c) => c.query(`drop database ${name} with (force)`));
    }
  });
});
