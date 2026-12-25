/**
 * Migration 017 (workout timing and cardio, W5-01) against the real test
 * Postgres: hold time and start and end of a set, the session RPE of a
 * workout, workouts of activity_type cardio with their result row, all
 * through commitWrite; absent when null, receipts of old writes unchanged,
 * invisible to another account, and the rollback script 17 → 16 → 17. Also
 * the contracts of the same package that need no database. All values are
 * invented.
 */
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import pg from "pg";
import { afterAll, describe, expect, inject, it } from "vitest";
import { ProgressionSchema } from "../src/analytics/progression";
import { migrate } from "../src/server/db/migrate";
import { Database, EXPECTED_SCHEMA_VERSION } from "../src/server/db/database";
import { commitWrite } from "../src/server/plan/commit";
import {
  changedDataset,
  entityId,
  fingerprint,
} from "../src/server/workout/infrastructure";
import type { EntityChange } from "../src/server/workout/infrastructure";
import {
  ARNOLD_COMPATIBLE_SCHEMA_VERSIONS,
  ARNOLD_SCHEMA_VERSION,
  ARNOLD_TABLE_HEADERS,
  ArnoldCardioResultSchema,
  ArnoldDatasetSchema,
  ArnoldSchemaVersionSchema,
  ArnoldSetSchema,
  ArnoldWorkoutSchema,
  isCardioWorkout,
  isStrengthWorkout,
  strengthTrainingView,
} from "../src/shared/arnold-schema-v1";
import type {
  ArnoldCardioResult,
  ArnoldDataset,
  ArnoldPlanCardioSession,
  ArnoldPlanVersion,
  ArnoldSet,
  ArnoldWorkout,
} from "../src/shared/arnold-schema-v1";
import { ArnoldDashboardViewSchema } from "../src/shared/arnold-view";
import { ArnoldRecapSchema } from "../src/shared/recap-contract";
import {
  DeclineTrainingOfferInputSchema,
  ProposedExerciseSchema,
  ProposedSetSchema,
  RateWorkoutInputSchema,
  UNUSUAL_SET_LIMITS,
  WorkoutContextSchema,
  WriteInputs,
  isUnusualSet,
} from "../src/shared/workout-contract";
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

function workoutRow(over: Partial<ArnoldWorkout> = {}): ArnoldWorkout {
  return {
    workout_id: `w-${randomUUID()}`,
    workout_date_local: "2026-12-03",
    timezone: "Europe/Berlin",
    started_at_utc: null,
    ended_at_utc: null,
    plan_version_id: null,
    session_id: null,
    session_name_snapshot: "Testeinheit",
    status: "completed",
    source: "chat",
    notes: null,
    ...technical,
    ...over,
  };
}

function setRow(workoutId: string, over: Partial<ArnoldSet> = {}): ArnoldSet {
  return {
    set_id: `s-${randomUUID()}`,
    workout_id: workoutId,
    exercise_id: "bench-press",
    plan_item_id: null,
    exercise_name_snapshot: "Bankdrücken",
    exercise_order: 1,
    set_number: 1,
    set_type: "working",
    reps: 8,
    reps_basis: "total",
    load_kg: 60,
    load_basis: "total",
    implement_count: 1,
    execution_mode: "bilateral_simultaneous",
    side: "both",
    rpe: null,
    rir: null,
    notes: null,
    status: "active",
    source: "chat",
    ...technical,
    ...over,
  };
}

function planRow(): ArnoldPlanVersion {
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
  };
}

function plannedCardio(planVersionId: string): ArnoldPlanCardioSession {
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
  };
}

const cardioWorkout = (over: Partial<ArnoldWorkout> = {}) =>
  workoutRow({ activity_type: "cardio", ...over });

function cardioResult(
  workoutId: string,
  over: Partial<ArnoldCardioResult> = {},
): ArnoldCardioResult {
  return {
    workout_id: workoutId,
    activity_type: "cardio",
    minutes: 35,
    intensity: "moderate",
    modality: "cross_trainer",
    result_source: "chat",
    ...technical,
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
    fingerprint: fingerprint(["test_workout_timing", id]),
    actorSubject: account.userId,
    clock: () => new Date(STAMP),
    build: () => ({
      changes,
      audit: [],
      result: { workout: null, sets: [], exercise: null, warnings: [] },
    }),
  });
}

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

/** A raw insert in the user's context, past the Zod schema. */
function rawInsert(
  userId: string,
  table: string,
  row: Record<string, unknown>,
) {
  const keys = Object.keys(row);
  return db.asUser(userId, (c) =>
    c.query(
      `insert into arnold.${table} (user_id, ${keys.join(", ")}) values ($1, ${keys
        .map((_, i) => `$${i + 2}`)
        .join(", ")})`,
      [userId, ...keys.map((k) => row[k])],
    ),
  );
}
const rawWorkout = async (
  userId: string,
  activityType: string,
  status = "completed",
) => {
  const id = randomUUID();
  await rawInsert(userId, "workouts", {
    workout_id: id,
    workout_date_local: "2026-12-03",
    timezone: "Europe/Berlin",
    status,
    source: "chat",
    ...technical,
    activity_type: activityType,
  });
  return id;
};
const rawResult = (
  userId: string,
  workoutId: string,
  over: Record<string, unknown> = {},
) =>
  rawInsert(userId, "cardio_results", {
    workout_id: workoutId,
    result_source: "chat",
    ...technical,
    ...over,
  });
const rejectsWith = (work: Promise<unknown>, code: string) =>
  expect(work).rejects.toMatchObject({ code });

/** Strength workout with two sets, stored the way it was before 017. */
async function storeStrength(account: Account) {
  const workout = workoutRow();
  const sets = [
    setRow(workout.workout_id, { set_number: 1 }),
    setRow(workout.workout_id, { set_number: 2 }),
  ];
  await write(account, [
    insert("workouts", workout),
    ...sets.map((s) => insert("sets", s)),
  ]);
  return { workout, sets };
}

/* --------------------------------------------------------------- tests */

describe("schema version", () => {
  it("is 17 in the server and in the migration files, and 1.3.0 in the data schema", () => {
    expect(EXPECTED_SCHEMA_VERSION).toBeGreaterThanOrEqual(17);
    expect(Math.max(...versionsFrom(1))).toBe(EXPECTED_SCHEMA_VERSION);
    expect(ARNOLD_SCHEMA_VERSION).toBe("1.3.0");
    expect(ARNOLD_COMPATIBLE_SCHEMA_VERSIONS).toEqual([
      "1.0.0",
      "1.1.0",
      "1.2.0",
      "1.3.0",
    ]);
  });

  it("still reads the versions 1.0.0 to 1.2.0 (stored receipts)", () => {
    for (const v of ["1.0.0", "1.1.0", "1.2.0", "1.3.0"])
      expect(ArnoldSchemaVersionSchema.parse(v)).toBe(v);
    expect(() => ArnoldSchemaVersionSchema.parse("1.4.0")).toThrow();
  });

  it("applies on the test database as the latest version", async () => {
    const rows = await asOwner((c) =>
      c.query("select max(version)::int as v from arnold.schema_migrations"),
    );
    expect(rows.rows[0].v).toBe(EXPECTED_SCHEMA_VERSION);
  });
});

describe("sets.duration_s, started_at_utc and ended_at_utc", () => {
  it("stores and reads them back; a set without them reads back without the keys", async () => {
    const alice = await newAccount(db);
    const { workout, sets } = await storeStrength(alice);
    const held = setRow(workout.workout_id, {
      set_number: 3,
      exercise_id: "squat",
      exercise_name_snapshot: "Kniebeuge",
      reps: 0,
      load_kg: null,
      load_basis: "bodyweight_only",
      duration_s: 45,
      started_at_utc: "2026-12-03T06:10:00.000Z",
      ended_at_utc: "2026-12-03T06:10:45Z",
    });
    await write(alice, [insert("sets", held)]);
    const data = await alice.store.read();
    expect(data.sets).toEqual([...sets, held]);
    for (const old of data.sets.slice(0, 2)) {
      expect(old).not.toHaveProperty("duration_s");
      expect(old).not.toHaveProperty("started_at_utc");
      expect(old).not.toHaveProperty("ended_at_utc");
    }
    expect(await column(alice, "sets", "duration_s", "seq")).toEqual([
      null,
      null,
      45,
    ]);
    expect(await column(alice, "sets", "started_at_utc", "seq")).toEqual([
      null,
      null,
      "2026-12-03T06:10:00.000Z",
    ]);
  });

  it("adds times to an existing set as a revision", async () => {
    const alice = await newAccount(db);
    const { sets } = await storeStrength(alice);
    await write(alice, [
      change("sets", sets[0], {
        duration_s: 30,
        started_at_utc: "2026-12-03T06:00:00Z",
        ended_at_utc: "2026-12-03T06:00:30Z",
      }),
    ]);
    const stored = (await alice.store.read()).sets[0];
    expect(stored).toMatchObject({ duration_s: 30, row_revision: 2 });
  });

  it("is checked in the database and in Zod, ended before started included", async () => {
    const alice = await newAccount(db);
    const { workout } = await storeStrength(alice);
    const raw = (over: Record<string, unknown>) =>
      rawInsert(alice.userId, "sets", {
        set_id: `s-${randomUUID()}`,
        workout_id: workout.workout_id,
        exercise_id: "bench-press",
        exercise_name_snapshot: "x",
        exercise_order: 1,
        set_number: 9,
        set_type: "working",
        reps: 1,
        reps_basis: "total",
        load_basis: "total",
        implement_count: 1,
        execution_mode: "bilateral_simultaneous",
        side: "both",
        status: "active",
        source: "chat",
        ...technical,
        ...over,
      });
    await rejectsWith(raw({ duration_s: 0 }), "23514");
    await rejectsWith(raw({ duration_s: 3601 }), "23514");
    await rejectsWith(raw({ started_at_utc: "2026-12-03 06:00" }), "23514");
    await rejectsWith(raw({ ended_at_utc: "nonsense" }), "23514");
    await expect(raw({ duration_s: 3600 })).resolves.toBeDefined();

    const base = setRow(workout.workout_id);
    const parse = (over: Partial<ArnoldSet>) =>
      ArnoldSetSchema.safeParse({ ...base, ...over });
    expect(parse({ started_at_utc: "2026-12-03T06:00:00Z" }).success).toBe(
      true,
    );
    expect(
      parse({
        started_at_utc: "2026-12-03T06:00:10Z",
        ended_at_utc: "2026-12-03T06:00:10Z",
      }).success,
    ).toBe(true);
    const reversed = parse({
      started_at_utc: "2026-12-03T06:00:10Z",
      ended_at_utc: "2026-12-03T06:00:09Z",
    });
    expect(reversed.success).toBe(false);
    expect(parse({ duration_s: 0 }).success).toBe(false);
    expect(parse({ duration_s: 3601 }).success).toBe(false);
    expect(parse({ duration_s: 1.5 }).success).toBe(false);
    // Through the write path the reversed order never reaches the database.
    await expect(
      write(alice, [
        insert("sets", {
          ...base,
          set_number: 5,
          started_at_utc: "2026-12-03T06:00:10Z",
          ended_at_utc: "2026-12-03T06:00:09Z",
        }),
      ]),
    ).rejects.toThrow();
  });

  it("keeps the receipt of an old write as it was and replays it", async () => {
    const alice = await newAccount(db);
    const workout = workoutRow();
    const set = setRow(workout.workout_id);
    const requestId = `old-${randomUUID()}`;
    await write(
      alice,
      [insert("workouts", workout), insert("sets", set)],
      requestId,
    );
    const receipt = await asOwner((c) =>
      c.query(
        `select changes from arnold.operations where user_id = $1 and request_id = $2`,
        [alice.userId, requestId],
      ),
    );
    const changes = receipt.rows[0].changes as {
      table: string;
      after: Record<string, unknown>;
    }[];
    // (A workout has its own started_at_utc and ended_at_utc since 001.)
    const after = (table: string) =>
      changes.find((c) => c.table === table)!.after;
    for (const key of ["duration_s", "started_at_utc", "ended_at_utc"])
      expect(after("sets")).not.toHaveProperty(key);
    expect(after("workouts")).not.toHaveProperty("session_rpe");
    // Same request again: replayed, nothing written twice, data unchanged.
    await write(
      alice,
      [insert("workouts", workout), insert("sets", set)],
      requestId,
    );
    expect(await alice.store.read().then((d) => d.sets)).toEqual([set]);
  });

  it("is invisible to another account", async () => {
    const alice = await newAccount(db);
    const bob = await newAccount(db);
    const { workout } = await storeStrength(alice);
    await write(alice, [
      insert(
        "sets",
        setRow(workout.workout_id, { set_number: 3, duration_s: 20 }),
      ),
    ]);
    expect(await column(bob, "sets", "duration_s")).toEqual([]);
    expect((await bob.store.read()).sets).toEqual([]);
  });
});

describe("workouts.session_rpe", () => {
  it("stores 0 to 10, reads 0 back as 0 and null as absent", async () => {
    const alice = await newAccount(db);
    const plain = workoutRow();
    const zero = workoutRow({ session_rpe: 0 });
    const eight = workoutRow({ session_rpe: 8 });
    await write(alice, [
      insert("workouts", plain),
      insert("workouts", zero),
      insert("workouts", eight),
    ]);
    const data = await alice.store.read();
    expect(data.workouts).toEqual([plain, zero, eight]);
    expect(data.workouts[0]).not.toHaveProperty("session_rpe");
    expect(data.workouts[1].session_rpe).toBe(0);
    expect(await column(alice, "workouts", "session_rpe", "seq")).toEqual([
      null,
      0,
      8,
    ]);
  });

  it("can be added to a completed workout as a revision", async () => {
    const alice = await newAccount(db);
    const workout = workoutRow();
    await write(alice, [insert("workouts", workout)]);
    await write(alice, [change("workouts", workout, { session_rpe: 7 })]);
    expect((await alice.store.read()).workouts[0]).toMatchObject({
      session_rpe: 7,
      row_revision: 2,
    });
  });

  it("is checked in the database and in Zod", async () => {
    const alice = await newAccount(db);
    const raw = (session_rpe: number) =>
      rawInsert(alice.userId, "workouts", {
        workout_id: randomUUID(),
        workout_date_local: "2026-12-03",
        timezone: "Europe/Berlin",
        status: "completed",
        source: "chat",
        ...technical,
        session_rpe,
      });
    await rejectsWith(raw(-1), "23514");
    await rejectsWith(raw(11), "23514");
    await expect(raw(10)).resolves.toBeDefined();
    for (const bad of [-1, 11, 5.5])
      expect(
        ArnoldWorkoutSchema.safeParse({ ...workoutRow(), session_rpe: bad })
          .success,
      ).toBe(false);
  });
});

describe("activity type cardio and cardio_results", () => {
  it("writes a free cardio workout with its result and reads both back", async () => {
    const alice = await newAccount(db);
    const before = await alice.store.read();
    // Nothing cardio yet: the dataset looks like before 017.
    expect(before).not.toHaveProperty("cardioResults");
    const workout = cardioWorkout({ session_rpe: 6 });
    const result = cardioResult(workout.workout_id);
    await write(alice, [
      insert("workouts", workout),
      insert("cardioResults", result),
    ]);
    const data = await alice.store.read();
    expect(data.workouts).toEqual([workout]);
    expect(data.cardioResults).toEqual([result]);
    expect(data.cardioResults![0]).not.toHaveProperty("plan_version_id");
    expect(data.sets).toEqual([]);
    expect(await column(alice, "cardio_results", "plan_version_id")).toEqual([
      null,
    ]);
  });

  it("reads minutes, intensity and modality as absent when unknown (never 0)", async () => {
    const alice = await newAccount(db);
    const workout = cardioWorkout();
    const bare = cardioResult(workout.workout_id);
    const { minutes: _m, intensity: _i, modality: _o, ...unknown } = bare;
    await write(alice, [
      insert("workouts", workout),
      insert("cardioResults", unknown),
    ]);
    const stored = (await alice.store.read()).cardioResults![0];
    expect(stored).toEqual(unknown);
    expect(stored).not.toHaveProperty("minutes");
    expect(await column(alice, "cardio_results", "minutes")).toEqual([null]);
  });

  it("passes the check of the activity types with a reference to plan_cardio_sessions", async () => {
    const alice = await newAccount(db);
    const plan = planRow();
    const planned = plannedCardio(plan.plan_version_id);
    const workout = cardioWorkout({
      plan_version_id: plan.plan_version_id,
      session_id: planned.session_id,
    });
    const result = cardioResult(workout.workout_id, {
      plan_version_id: plan.plan_version_id,
      session_id: planned.session_id,
    });
    await write(alice, [
      insert("plans", plan),
      insert("planCardioSessions", planned),
      insert("workouts", workout),
      insert("cardioResults", result),
    ]);
    const data = await alice.store.read();
    expect(data.cardioResults).toEqual([result]);
    expect(data.workouts[0].session_id).toBe(planned.session_id);
    // The strength view sees none of it.
    const view = strengthTrainingView(data);
    expect(view.workouts).toEqual([]);
    expect(view).not.toHaveProperty("cardioResults");
    expect(view).not.toHaveProperty("planCardioSessions");
  });

  it("refuses a cardio workout that breaks the checks of the activity types", async () => {
    const alice = await newAccount(db);
    const plan = planRow();
    const planned = plannedCardio(plan.plan_version_id);
    await write(alice, [
      insert("plans", plan),
      insert("planCardioSessions", planned),
    ]);
    // No result row.
    const lonely = cardioWorkout();
    await expect(write(alice, [insert("workouts", lonely)])).rejects.toThrow();
    // A reference that is no cardio session of the version.
    const stray = cardioWorkout({
      plan_version_id: plan.plan_version_id,
      session_id: "sess-unknown",
    });
    await expect(
      write(alice, [
        insert("workouts", stray),
        insert(
          "cardioResults",
          cardioResult(stray.workout_id, {
            plan_version_id: plan.plan_version_id,
            session_id: "sess-unknown",
          }),
        ),
      ]),
    ).rejects.toThrow();
    // The result points elsewhere than its workout.
    const other = cardioWorkout({
      plan_version_id: plan.plan_version_id,
      session_id: planned.session_id,
    });
    await expect(
      write(alice, [
        insert("workouts", other),
        insert("cardioResults", cardioResult(other.workout_id)),
      ]),
    ).rejects.toThrow();
    // A result without a cardio workout, and a cardio workout with sets.
    const strength = workoutRow();
    await expect(
      write(alice, [
        insert("workouts", strength),
        insert("cardioResults", cardioResult(strength.workout_id)),
      ]),
    ).rejects.toThrow();
    const withSets = cardioWorkout();
    await expect(
      write(alice, [
        insert("workouts", withSets),
        insert("cardioResults", cardioResult(withSets.workout_id)),
        insert("sets", setRow(withSets.workout_id)),
      ]),
    ).rejects.toThrow();
    // Never in progress.
    expect(
      ArnoldWorkoutSchema.safeParse(cardioWorkout({ status: "in_progress" }))
        .success,
    ).toBe(false);
    expect((await alice.store.read()).workouts).toEqual([]);
  });

  it("is checked in the database like mobility results", async () => {
    const alice = await newAccount(db);
    const strength = await rawWorkout(alice.userId, "strength");
    const run = await rawWorkout(alice.userId, "run");
    await rejectsWith(rawResult(alice.userId, strength), "23503");
    await rejectsWith(rawResult(alice.userId, run), "23503");
    await rejectsWith(rawResult(alice.userId, randomUUID()), "23503");
    const cardio = await rawWorkout(alice.userId, "cardio");
    await rejectsWith(
      rawResult(alice.userId, cardio, { activity_type: "strength" }),
      "23514",
    );
    await rejectsWith(rawResult(alice.userId, cardio, { minutes: 0 }), "23514");
    await rejectsWith(
      rawResult(alice.userId, cardio, { minutes: 601 }),
      "23514",
    );
    await rejectsWith(
      rawResult(alice.userId, cardio, { intensity: "brutal" }),
      "23514",
    );
    await rejectsWith(
      rawResult(alice.userId, cardio, { modality: "swimming" }),
      "23514",
    );
    await rejectsWith(
      rawResult(alice.userId, cardio, { result_source: "ui" }),
      "23514",
    );
    // Plan reference only as a pair.
    await rejectsWith(
      rawResult(alice.userId, cardio, { plan_version_id: "pv-x" }),
      "23514",
    );
    await expect(rawResult(alice.userId, cardio)).resolves.toBeDefined();
    // One result per workout.
    await rejectsWith(rawResult(alice.userId, cardio), "23505");
    // A cardio workout is never in progress; a planned one is not blocked
    // by the database (only mobility is).
    await rejectsWith(
      rawWorkout(alice.userId, "cardio", "in_progress"),
      "23514",
    );
    await expect(
      rawWorkout(alice.userId, "cardio", "cancelled"),
    ).resolves.toBeDefined();
    // The old kinds still pass, an unknown one does not.
    await expect(rawWorkout(alice.userId, "mobility")).resolves.toBeDefined();
    await rejectsWith(rawWorkout(alice.userId, "swimming"), "23514");
  });

  it("belongs to its owner: another account sees, changes and deletes nothing", async () => {
    const alice = await newAccount(db);
    const bob = await newAccount(db);
    const workout = cardioWorkout();
    await write(alice, [
      insert("workouts", workout),
      insert("cardioResults", cardioResult(workout.workout_id)),
    ]);
    expect(await column(bob, "cardio_results", "workout_id")).toEqual([]);
    expect((await bob.store.read()).workouts).toEqual([]);
    expect(await bob.store.read()).not.toHaveProperty("cardioResults");
    const changed = await db.asUser(bob.userId, (c) =>
      c.query("update arnold.cardio_results set row_revision = 9"),
    );
    expect(changed.rowCount).toBe(0);
    // Bob cannot hang a result of his own on Alice's workout.
    await rejectsWith(
      rawResult(bob.userId, workout.workout_id, { activity_type: "cardio" }),
      "23503",
    );
    // The server role may not delete, truncate or restructure the table.
    for (const statement of [
      "delete from arnold.cardio_results",
      "truncate arnold.cardio_results",
      "alter table arnold.cardio_results add column x int",
    ])
      await expect(
        db.asUser(alice.userId, (c) => c.query(statement)),
        statement,
      ).rejects.toMatchObject({ code: expect.stringMatching(/^42/) });
    // Without a user context nothing is visible.
    const anonymous = await asOwner((c) =>
      c.query(
        "select count(*)::int as n from arnold.cardio_results where user_id = $1",
        [bob.userId],
      ),
    );
    expect(anonymous.rows[0].n).toBe(0);
  });

  it("goes with the account on deletion", async () => {
    const alice = await newAccount(db);
    const workout = cardioWorkout();
    await write(alice, [
      insert("workouts", workout),
      insert("cardioResults", cardioResult(workout.workout_id)),
    ]);
    expect(await alice.identities.remove(alice.userId)).toBe(true);
    const left = await asOwner((c) =>
      c.query(
        "select count(*)::int as n from arnold.cardio_results where user_id = $1",
        [alice.userId],
      ),
    );
    expect(left.rows[0].n).toBe(0);
  });

  it("keeps a result with its workout (stable identity, one key)", async () => {
    const alice = await newAccount(db);
    const workout = cardioWorkout();
    const result = cardioResult(workout.workout_id);
    await write(alice, [
      insert("workouts", workout),
      insert("cardioResults", result),
    ]);
    // entityId keys a cardio result by its workout, also when it carries
    // a plan version (the cardio session branch comes first, plan version
    // last).
    expect(entityId(result)).toBe(workout.workout_id);
    expect(
      entityId(
        cardioResult(workout.workout_id, {
          plan_version_id: "pv-1",
          session_id: "sess-1",
        }),
      ),
    ).toBe(workout.workout_id);
    // Minutes can be corrected as a revision; the workout cannot move.
    await write(alice, [change("cardioResults", result, { minutes: 50 })]);
    expect((await alice.store.read()).cardioResults![0]).toMatchObject({
      minutes: 50,
      row_revision: 2,
    });
    const data = await alice.store.read();
    expect(() =>
      changedDataset(data, [
        change("cardioResults", data.cardioResults![0], {
          workout_id: "other",
        }),
      ]),
    ).toThrow();
  });
});

describe("dataset checks of the cardio kind without a database", () => {
  const configOf = async () => {
    const alice = await newAccount(db);
    return alice.store.read();
  };

  it("accepts a dataset of version 1.2.0 without any cardio list and reads it as before", async () => {
    const data = await configOf();
    const parsed = ArnoldDatasetSchema.safeParse(data);
    expect(parsed.success).toBe(true);
    const legacy = ArnoldDatasetSchema.safeParse({
      ...data,
      workouts: [workoutRow()],
    });
    expect(legacy.success).toBe(true);
    expect(isStrengthWorkout(workoutRow())).toBe(true);
    expect(isCardioWorkout(workoutRow())).toBe(false);
    expect(isCardioWorkout(cardioWorkout())).toBe(true);
    expect(isStrengthWorkout(cardioWorkout())).toBe(false);
  });

  it("lists the new columns in the headers", () => {
    expect(ARNOLD_TABLE_HEADERS.WORKOUTS).toContain("session_rpe");
    expect(ARNOLD_TABLE_HEADERS.SETS).toEqual(
      expect.arrayContaining(["duration_s", "started_at_utc", "ended_at_utc"]),
    );
    expect(ARNOLD_TABLE_HEADERS.CARDIO_RESULTS).toEqual([
      "workout_id",
      "activity_type",
      "plan_version_id",
      "session_id",
      "minutes",
      "intensity",
      "modality",
      "result_source",
      "created_at_utc",
      "updated_at_utc",
      "row_revision",
    ]);
  });

  it("refuses a result without both plan fields or with a wrong kind", () => {
    const base = cardioResult("w-1");
    expect(ArnoldCardioResultSchema.safeParse(base).success).toBe(true);
    expect(
      ArnoldCardioResultSchema.safeParse({ ...base, plan_version_id: "pv" })
        .success,
    ).toBe(false);
    expect(
      ArnoldCardioResultSchema.safeParse({ ...base, minutes: 0 }).success,
    ).toBe(false);
    expect(
      ArnoldCardioResultSchema.safeParse({ ...base, activity_type: "run" })
        .success,
    ).toBe(false);
    expect(
      ArnoldCardioResultSchema.safeParse({ ...base, result_source: "ui" })
        .success,
    ).toBe(false);
  });

  it("keeps a cardio dataset out of the template", async () => {
    const data = await configOf();
    const workout = cardioWorkout();
    const dataset: ArnoldDataset = {
      ...data,
      workouts: [workout],
      cardioResults: [cardioResult(workout.workout_id)],
    };
    expect(ArnoldDatasetSchema.safeParse(dataset).success).toBe(true);
    const template = ArnoldDatasetSchema.safeParse({
      ...dataset,
      config: { ...dataset.config, file_role: "MASTER_TEMPLATE" },
    });
    expect(template.success).toBe(false);
  });
});

describe("contracts of the workout, recap and overview (all fields optional)", () => {
  it("accepts set times in the log inputs and leaves them out without", () => {
    const set = {
      set_type: "working",
      reps: 0,
      reps_basis: "total",
      load_kg: null,
      load_basis: "bodyweight_only",
      implement_count: 1,
      execution_mode: "bilateral_simultaneous",
      side: "both",
      exercise_id: "plank",
    };
    expect(
      WriteInputs.log_workout_sets.safeParse({
        request_id: "r",
        workout_id: "w",
        sets: [set],
      }).success,
    ).toBe(true);
    const timed = WriteInputs.log_workout_sets.parse({
      request_id: "r",
      workout_id: "w",
      sets: [
        {
          ...set,
          duration_s: 45,
          started_at_utc: "2026-12-03T06:10:00Z",
          ended_at_utc: "2026-12-03T06:10:45Z",
        },
      ],
    });
    expect(timed.sets[0].duration_s).toBe(45);
    for (const bad of [0, 3601])
      expect(
        WriteInputs.log_workout_sets.safeParse({
          request_id: "r",
          workout_id: "w",
          sets: [{ ...set, duration_s: bad }],
        }).success,
      ).toBe(false);
  });

  it("takes session_rpe in log_workout and complete_workout, 0 to 10", () => {
    const log = {
      request_id: "r",
      workout_date_local: "2026-12-03",
      timezone: "Europe/Berlin",
      session_id: "s",
    };
    expect(WriteInputs.log_workout.safeParse(log).success).toBe(true);
    expect(
      WriteInputs.log_workout.parse({ ...log, session_rpe: 0 }).session_rpe,
    ).toBe(0);
    expect(
      WriteInputs.log_workout.safeParse({ ...log, session_rpe: 11 }).success,
    ).toBe(false);
    const complete = {
      request_id: "r",
      workout_id: "w",
      expected_row_revision: 1,
    };
    expect(WriteInputs.complete_workout.safeParse(complete).success).toBe(true);
    expect(
      WriteInputs.complete_workout.safeParse({ ...complete, session_rpe: 7 })
        .success,
    ).toBe(true);
    expect(
      WriteInputs.complete_workout.safeParse({ ...complete, session_rpe: -1 })
        .success,
    ).toBe(false);
  });

  it("takes a cardio entry in log_workout and refuses mixing it with strength", () => {
    const base = {
      request_id: "r",
      workout_date_local: "2026-12-03",
      timezone: "Europe/Berlin",
    };
    const cardio = WriteInputs.log_workout.parse({
      ...base,
      kind: "cardio",
      minutes: 40,
      intensity: "easy",
      modality: "bike",
      session_rpe: 5,
    });
    expect(cardio).toMatchObject({ kind: "cardio", minutes: 40 });
    // Everything stays optional: unknown minutes are not 0.
    expect(
      WriteInputs.log_workout.safeParse({ ...base, kind: "cardio" }).success,
    ).toBe(true);
    // With a reference to the planned session.
    expect(
      WriteInputs.log_workout.safeParse({
        ...base,
        kind: "cardio",
        plan_version_id: "pv",
        session_id: "sess-cardio",
        minutes: 30,
      }).success,
    ).toBe(true);
    for (const bad of [
      { kind: "cardio", exercises: [{ exercise_id: "bench-press" }] },
      { kind: "cardio", same_as_last_time: true },
      { kind: "cardio", minutes: 0 },
      { kind: "cardio", minutes: 601 },
      { kind: "cardio", intensity: "brutal" },
      { kind: "cardio", modality: "swimming" },
      { kind: "run" },
      { minutes: 30 },
      { intensity: "easy" },
      { modality: "bike" },
    ])
      expect(
        WriteInputs.log_workout.safeParse({ ...base, ...bad }).success,
        JSON.stringify(bad),
      ).toBe(false);
  });

  it("has the inputs of rate_workout and decline_training_offer", () => {
    expect(
      RateWorkoutInputSchema.safeParse({
        request_id: "r",
        workout_id: "w",
        session_rpe: 9,
      }).success,
    ).toBe(true);
    expect(
      RateWorkoutInputSchema.safeParse({
        request_id: "r",
        workout_id: "w",
        session_rpe: 11,
      }).success,
    ).toBe(false);
    expect(
      RateWorkoutInputSchema.safeParse({ request_id: "r", workout_id: "w" })
        .success,
    ).toBe(false);
    expect(
      DeclineTrainingOfferInputSchema.safeParse({
        request_id: "r",
        offer_id: "plan-rules-offer",
      }).success,
    ).toBe(true);
    expect(
      DeclineTrainingOfferInputSchema.safeParse({ request_id: "r" }).success,
    ).toBe(false);
    // Not registered as write operations yet (tool access is W5-02/W6-04b).
    expect(Object.keys(WriteInputs)).toContain("rate_workout"); // W5-02 (OR-39)
    expect(Object.keys(WriteInputs)).not.toContain("decline_training_offer");
  });

  it("limits a held set to 600 seconds before the user must confirm", () => {
    expect(UNUSUAL_SET_LIMITS.duration_s).toBe(600);
    expect(isUnusualSet({ reps: 0, duration_s: 600 })).toBe(false);
    expect(isUnusualSet({ reps: 0, duration_s: 601 })).toBe(true);
    expect(isUnusualSet({ reps: 100, load_kg: 60 })).toBe(false);
    expect(isUnusualSet({ reps: 101 })).toBe(true);
    // Unchanged without a hold time.
    expect(UNUSUAL_SET_LIMITS.reps).toBe(100);
    expect(UNUSUAL_SET_LIMITS.load_kg).toBe(500);
  });

  it("carries hold time in the proposal, optional", () => {
    expect(
      ProposedSetSchema.safeParse({ reps: 0, load_kg: null, side: "both" })
        .success,
    ).toBe(true);
    expect(
      ProposedSetSchema.parse({
        reps: 0,
        load_kg: null,
        side: "both",
        duration_s: 40,
      }).duration_s,
    ).toBe(40);
    const exercise = {
      plan_item_id: null,
      exercise_id: "plank",
      exercise_name: "Unterarmstütz",
      conventions: {
        load_basis: "bodyweight_only",
        execution_mode: "bilateral_simultaneous",
        implement_count: 1,
        reps_basis: "total",
      },
      sets: [{ reps: 0, load_kg: null, side: "both", duration_s: 40 }],
      source: "plan",
      last_date: null,
      target_sets: 3,
      rep_min: null,
      rep_max: null,
      missing: [],
    };
    expect(ProposedExerciseSchema.safeParse(exercise).success).toBe(true);
    expect(
      ProposedExerciseSchema.parse({ ...exercise, target_seconds: 40 })
        .target_seconds,
    ).toBe(40);
    expect(
      ProposedExerciseSchema.safeParse({ ...exercise, target_seconds: 4 })
        .success,
    ).toBe(false);
    void ProgressionSchema;
  });

  const offer = {
    offer_id: "2026-12-03:sess-1:lighter",
    kind: "lighter",
    groups: ["heart", "sleep"],
    message_de: "Heute lieber leichter?",
    apply: {
      tool: "create_plan_adjustment",
      input: { kind: "today", lighter: true },
    },
  };
  const hint = {
    exercise_id: "bench-press",
    kind: "short_rests",
    message_de: "Du pausierst kürzer als geplant.",
  };
  const load = {
    week_start_local: "2026-11-30",
    sessions: [
      {
        date_local: "2026-12-01",
        kind: "cardio",
        status: "done",
        minutes: 40,
        minutes_source: "duration",
        rpe: 5,
        rpe_source: "session_rpe",
        load_au: 200,
      },
      {
        date_local: "2026-12-02",
        kind: "strength",
        status: "planned",
        minutes: null,
        minutes_source: null,
        rpe: null,
        rpe_source: null,
        load_au: null,
      },
    ],
    week_load_au: null,
    known_share: 0.5,
    reference_load_au: null,
    ratio: null,
    finding: null,
    low_weeks_in_row: 0,
  };

  it("lets get_next_workout carry readiness_offer and rest_hint next to advice", () => {
    const shape = WorkoutContextSchema.shape;
    expect(Object.keys(shape)).toEqual(
      expect.arrayContaining(["advice", "readiness_offer", "rest_hint"]),
    );
    expect(shape.readiness_offer.safeParse(offer).success).toBe(true);
    expect(shape.readiness_offer.safeParse(undefined).success).toBe(true);
    expect(shape.readiness_offer.safeParse(null).success).toBe(true);
    expect(
      shape.readiness_offer.safeParse({ ...offer, apply: null, kind: "move" })
        .success,
    ).toBe(true);
    expect(
      shape.readiness_offer.safeParse({ ...offer, kind: "rest" }).success,
    ).toBe(false);
    expect(shape.rest_hint.safeParse(hint).success).toBe(true);
    expect(shape.rest_hint.safeParse({ ...hint, kind: "other" }).success).toBe(
      false,
    );
  });

  it("lets the overview carry week_load, rest_hint, readiness_offer and shortened", () => {
    const shape = ArnoldDashboardViewSchema.shape;
    expect(shape.week_load.safeParse(load).success).toBe(true);
    expect(shape.week_load.safeParse(undefined).success).toBe(true);
    expect(shape.week_load.safeParse({ ...load, finding: "bad" }).success).toBe(
      false,
    );
    expect(shape.rest_hint.safeParse(hint).success).toBe(true);
    expect(shape.readiness_offer.safeParse(offer).success).toBe(true);
    expect(
      shape.shortened.safeParse([
        { session_id: "s", dropped: ["pi-1"], steps: [1, 2], fits: true },
      ]).success,
    ).toBe(true);
    expect(
      shape.shortened.safeParse([{ session_id: "s", dropped: [] }]).success,
    ).toBe(false);
  });

  it("lets the recap carry rest_hint and week_load, and keeps old recaps valid", () => {
    const recap = {
      workout_id: "w-1",
      date: "2026-12-03",
      title: "Oberkörper",
      from_watch: false,
      exercise_count: 5,
      working_set_count: 15,
      records: [],
      week_goal: null,
      suggestion: null,
      next_session_id: null,
    };
    expect(ArnoldRecapSchema.safeParse(recap).success).toBe(true);
    expect(
      ArnoldRecapSchema.safeParse({
        ...recap,
        rest_hint: hint,
        week_load: load,
      }).success,
    ).toBe(true);
    expect(
      ArnoldRecapSchema.safeParse({
        ...recap,
        week_load: { ...load, ratio: -1 },
      }).success,
    ).toBe(false);
  });
});

describe("rollback script 017 → 16 → 17", () => {
  it("confirms the name of the inline check of the activity types", async () => {
    const names = await asOwner((c) =>
      c.query(
        `select conname from pg_constraint
          where conrelid = 'arnold.workouts'::regclass and contype = 'c'`,
      ),
    );
    const conname = names.rows.map((r) => r.conname);
    expect(conname).toContain("workouts_activity_type_check");
    expect(conname).toContain("workouts_cardio_not_in_progress");
  });

  it("drops what 017 added, with the receipts carrying it, and 017 applies again", async () => {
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
    const version = async () =>
      (
        await exec(
          "select max(version)::int as v from arnold.schema_migrations",
        )
      ).rows[0].v;
    const local = new Database({
      url: (() => {
        const u = new URL(inject("databaseUrl"));
        u.pathname = `/${name}`;
        return u.toString();
      })(),
    });
    try {
      await migrate(url.toString());
      expect(await version()).toBe(EXPECTED_SCHEMA_VERSION);
      expect(await columnsOf("sets")).toEqual(
        expect.arrayContaining([
          "duration_s",
          "started_at_utc",
          "ended_at_utc",
        ]),
      );
      expect(await columnsOf("workouts")).toContain("session_rpe");
      expect(await columnsOf("health_consents")).toContain("readiness_hints");
      expect(await tableExists("cardio_results")).toBe(true);
      await expect(local.assertReady()).resolves.toBeUndefined();

      const userId = `usr_${randomUUID()}`;
      await exec(
        "insert into arnold.users (user_id, tracker_id) values ($1, $2)",
        [userId, `trk_${randomUUID()}`],
      );
      await exec(
        `insert into arnold.exercises (user_id, exercise_id, name_de, family_key, variant_key,
           equipment, primary_muscle, default_load_basis, default_execution_mode,
           default_implement_count, status, created_at_utc, updated_at_utc, row_revision)
         values ($1, 'ex', 'Übung', 'f', 'v', 'bw', 'chest', 'total', 'bilateral_simultaneous', 1,
           'active', 'x', 'x', 1)`,
        [userId],
      );
      const workout = (id: string, kind: string, rpe: number | null) =>
        exec(
          `insert into arnold.workouts (user_id, workout_id, workout_date_local, timezone, status,
             source, created_at_utc, updated_at_utc, row_revision, activity_type, session_rpe)
           values ($1, $2, '2026-12-03', 'Europe/Berlin', 'completed', 'chat', 'x', 'x', 1, $3, $4)`,
          [userId, id, kind, rpe],
        );
      await workout("w-strength", "strength", 7);
      await workout("w-mobility", "mobility", null);
      await workout("w-cardio", "cardio", 5);
      await exec(
        `insert into arnold.cardio_results (user_id, workout_id, minutes, intensity, modality,
           result_source, created_at_utc, updated_at_utc, row_revision)
         values ($1, 'w-cardio', 30, 'easy', 'bike', 'chat', 'x', 'x', 1)`,
        [userId],
      );
      await exec(
        `insert into arnold.sets (user_id, set_id, workout_id, exercise_id, exercise_name_snapshot,
           exercise_order, set_number, set_type, reps, reps_basis, load_basis, implement_count,
           execution_mode, side, status, source, created_at_utc, updated_at_utc, row_revision,
           duration_s, started_at_utc, ended_at_utc)
         values ($1, 's1', 'w-strength', 'ex', 'Übung', 1, 1, 'working', 0, 'total', 'bodyweight_only',
           1, 'bilateral_simultaneous', 'both', 'active', 'chat', 'x', 'x', 1, 45,
           '2026-12-03T06:00:00Z', '2026-12-03T06:00:45Z')`,
        [userId],
      );
      await exec(
        `insert into arnold.health_consents (user_id, scope, text_version, granted_at, readiness_hints)
         values ($1, 'garmin_health', 't', now(), true)`,
        [userId],
      );
      const receipt = (requestId: string, changes: object[]) =>
        exec(
          `insert into arnold.operations (user_id, request_id, fingerprint, actor, changes, result)
           values ($1, $2, 'f', 'a', $3, '{}')`,
          [userId, requestId, JSON.stringify(changes)],
        );
      await receipt("r-set-hold", [
        { table: "sets", before: null, after: { duration_s: 45 } },
      ]);
      await receipt("r-set-start", [
        { table: "sets", before: { started_at_utc: "x" }, after: {} },
      ]);
      await receipt("r-set-end", [
        { table: "sets", before: null, after: { ended_at_utc: "x" } },
      ]);
      await receipt("r-rpe", [
        { table: "workouts", before: null, after: { session_rpe: 7 } },
      ]);
      await receipt("r-rpe-before", [
        { table: "workouts", before: { session_rpe: 7 }, after: {} },
      ]);
      await receipt("r-cardio-workout", [
        { table: "workouts", before: null, after: { activity_type: "cardio" } },
      ]);
      await receipt("r-cardio-result", [
        { table: "cardioResults", before: null, after: {} },
      ]);
      // Receipts without the new fields stay.
      await receipt("r-plain-set", [
        { table: "sets", before: null, after: { reps: 8 } },
      ]);
      await receipt("r-plain-workout", [
        { table: "workouts", before: null, after: { status: "completed" } },
      ]);
      await receipt("r-mobility", [
        {
          table: "workouts",
          before: null,
          after: { activity_type: "mobility" },
        },
      ]);
      await receipt("r-mixed-plan", [
        { table: "plans", before: null, after: {} },
      ]);

      await rollbackTo(url.toString(), 17);
      const script = readFileSync("db/rollback/017_down.sql", "utf8");
      await exec(script);

      expect(await version()).toBe(16);
      expect(await columnsOf("sets")).not.toEqual(
        expect.arrayContaining(["duration_s"]),
      );
      for (const col of ["duration_s", "started_at_utc", "ended_at_utc"])
        expect(await columnsOf("sets")).not.toContain(col);
      expect(await columnsOf("workouts")).not.toContain("session_rpe");
      expect(await columnsOf("health_consents")).not.toContain(
        "readiness_hints",
      );
      expect(await tableExists("cardio_results")).toBe(false);
      // Cardio is gone; strength, mobility and the set stay.
      expect(
        (
          await exec(
            "select workout_id from arnold.workouts order by workout_id",
          )
        ).rows,
      ).toEqual([{ workout_id: "w-mobility" }, { workout_id: "w-strength" }]);
      expect((await exec("select set_id, reps from arnold.sets")).rows).toEqual(
        [{ set_id: "s1", reps: 0 }],
      );
      expect(
        (
          await exec(
            "select request_id from arnold.operations order by request_id",
          )
        ).rows,
      ).toEqual([
        { request_id: "r-mixed-plan" },
        { request_id: "r-mobility" },
        { request_id: "r-plain-set" },
        { request_id: "r-plain-workout" },
      ]);
      // The old check is back: cardio no longer fits, mobility does.
      await expect(
        exec(
          `insert into arnold.workouts (user_id, workout_id, workout_date_local, timezone, status,
             source, created_at_utc, updated_at_utc, row_revision, activity_type)
           values ($1, 'w-new', '2026-12-03', 'Europe/Berlin', 'completed', 'chat', 'x', 'x', 1, 'cardio')`,
          [userId],
        ),
      ).rejects.toMatchObject({ code: "23514" });
      expect(await version()).toBe(16);
      // A server built for schema 17 refuses to start on schema 16.
      await expect(local.assertReady()).rejects.toThrow(
        new RegExp(`Version 16, erwartet ${EXPECTED_SCHEMA_VERSION}`),
      );
      // A second run refuses instead of half-applying.
      await expect(exec(script)).rejects.toThrow(/not applied/);

      // 017 applies again, on top of the data that stayed.
      expect(await migrate(url.toString())).toEqual(versionsFrom(17));
      expect(await version()).toBe(EXPECTED_SCHEMA_VERSION);
      expect(await tableExists("cardio_results")).toBe(true);
      expect(
        (
          await exec(
            "select session_rpe, count(*)::int as n from arnold.workouts group by 1",
          )
        ).rows,
      ).toEqual([{ session_rpe: null, n: 2 }]);
      await expect(local.assertReady()).resolves.toBeUndefined();
    } finally {
      await local.close();
      await asOwner((c) => c.query(`drop database ${name} with (force)`));
    }
  });
});
