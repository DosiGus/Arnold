/**
 * GAR-B2-06: a training from the watch, against the test Postgres. Real
 * watch tokens, real accounts with an active plan, the real logging service
 * and store; only the setup gate is set by the test.
 */
import { afterAll, afterEach, describe, expect, it } from "vitest";
import express from "express";
import type { Server } from "node:http";
import { createHash, randomUUID } from "node:crypto";
import {
  mapUpload,
  offsetMinutes,
  workoutRoutes,
  zoneForUpload,
} from "../src/server/watch/workouts.js";
import { cardioRoutes } from "../src/server/watch/cardio.js";
import { mountWatchApi, WatchApiError } from "../src/server/watch/router.js";
import type { DatabaseArnoldRuntime } from "../src/server/db/runtime.js";
import {
  hashWatchToken,
  newWatchToken,
} from "../src/server/auth/watch-token.js";
import {
  WatchWorkoutRequestSchema,
  WatchWorkoutResponseSchema,
} from "../src/shared/watch-contract.js";
import { readFileSync } from "node:fs";
import { appDatabase, asOwner, newAccount } from "./fixtures/arnold-db.js";

const db = appDatabase(10);
const servers: Server[] = [];
afterEach(async () => {
  await Promise.all(
    servers.splice(0).map(
      (s) =>
        new Promise<void>((resolve) => {
          s.close(() => resolve());
          s.closeAllConnections();
        }),
    ),
  );
});
afterAll(() => db.close());
const sha = (v: string) => createHash("sha256").update(v).digest();

/** Yesterday in Berlin, so the test never depends on the hour it runs. */
const day = new Intl.DateTimeFormat("en-CA", {
  timeZone: "Europe/Berlin",
}).format(new Date(Date.now() - 86_400_000));
const startedAt = `${day}T12:00:00Z`;
const endedAt = `${day}T13:00:00Z`;
const t0 = Date.parse(startedAt) / 1000;
const iso = (epochSeconds: number) =>
  new Date(epochSeconds * 1000).toISOString().replace(".000Z", "Z");
const berlinOffset = offsetMinutes("Europe/Berlin", new Date(startedAt));

type Account = Awaited<ReturnType<typeof newAccount>>;

/** An account with an active two-exercise plan and a paired watch. */
async function athlete(hold = false) {
  const account = await newAccount(db);
  const created = await account.plans.createTrainingPlan({
    request_id: randomUUID(),
    name: "Uhr-Plan",
    sessions: [
      {
        session_name: "Oberkörper",
        exercises: [
          {
            exercise_id: "bench-press",
            target_sets: 3,
            rep_min: 6,
            rep_max: 10,
            target_load_kg: 60,
          },
          {
            exercise_id: "one-arm-row",
            target_sets: 2,
            rep_min: 8,
            rep_max: 12,
            target_load_kg: 24,
          },
          ...(hold
            ? [{ exercise_id: "plank", target_sets: 2, target_seconds: 30 }]
            : []),
        ],
      },
    ],
  });
  expect(created.ok, JSON.stringify(created.error)).toBe(true);
  const version = created.result!.plan!.version;
  const activated = await account.plans.activateTrainingPlan({
    request_id: randomUUID(),
    plan_version_id: version.plan_version_id,
    expected_row_revision: version.row_revision,
    confirmation: {
      plan_version_id: version.plan_version_id,
      row_revision: version.row_revision,
      confirmed: true,
    },
  });
  expect(activated.ok, JSON.stringify(activated.error)).toBe(true);
  const data = await account.store.read();
  const items = data.planItems
    .filter((i) => i.plan_version_id === version.plan_version_id)
    .sort((a, b) => a.exercise_order - b.exercise_order);
  const device = sha(randomUUID()),
    code = sha(randomUUID()),
    token = newWatchToken();
  await db.query("select * from arnold.start_watch_pairing($1,$2,$3,600)", [
    device,
    code,
    "Forerunner 255",
  ]);
  await db.asUser(account.userId, (c) =>
    c.query("select * from arnold.approve_watch_pairing($1,$2)", [
      code,
      "Europe/Berlin",
    ]),
  );
  await db.query("select * from arnold.redeem_watch_pairing($1,$2,$3)", [
    device,
    hashWatchToken(token),
    `wdv_${randomUUID()}`,
  ]);
  return {
    ...account,
    token,
    plan: version.plan_version_id,
    session: items[0]!.session_id,
    bench: items[0]!.plan_item_id,
    row: items[1]!.plan_item_id,
    plank: items[2]?.plan_item_id,
  };
}

/** The watch API for these accounts; each token reaches only its own. */
async function serve(accounts: Account[], setupRequired = () => false) {
  const byUser = new Map(accounts.map((a) => [a.userId, a]));
  const runtime = {
    options: { db, auth: { assertActive: async () => {} } },
    forUser: async (context: { userId: string }) => {
      const account = byUser.get(context.userId)!;
      return {
        onboarding: { setupRequired: async () => setupRequired() },
        store: account.store,
        service: account.logging,
      };
    },
    exclusive: <T>(_c: unknown, action: () => Promise<T>) => action(),
  } as unknown as DatabaseArnoldRuntime;
  const app = express();
  app.use(express.json());
  mountWatchApi(app, {
    runtime,
    routes: [...workoutRoutes(runtime), ...cardioRoutes(runtime)],
  });
  const server = app.listen(0, "127.0.0.1");
  servers.push(server);
  await new Promise<void>((resolve) => server.once("listening", resolve));
  const url = `http://127.0.0.1:${(server.address() as { port: number }).port}/api/watch/v1`;
  return (token: string, body: unknown, lang = "de", path = "/workouts") =>
    fetch(url + path, {
      method: "POST",
      headers: {
        authorization: `Bearer ${token}`,
        "content-type": "application/json",
        "accept-language": lang,
        "x-arnold-watch": "1.0.0/006-B3992-00",
      },
      body: JSON.stringify(body),
    });
}

const set = (
  reps: number,
  load_g: number | null,
  at: number,
  side: "both" | "left" | "right" | "alternating" = "both",
) => ({ reps, load_g, side, t0: t0 + at, t1: t0 + at + 40 });

function request(a: Awaited<ReturnType<typeof athlete>>, extra = {}) {
  return {
    request_id: `gw_${randomUUID()}`,
    session_uuid: randomUUID(),
    plan_version_id: a.plan,
    session_id: a.session,
    workout_date_local: day,
    utc_offset_min: berlinOffset,
    started_at_utc: startedAt,
    ended_at_utc: endedAt,
    exercises: [
      {
        plan_item_id: a.bench,
        exercise_id: "bench-press",
        sets: [set(8, 62500, 60), set(8, 62500, 220), set(7, 62500, 380)],
      },
      {
        plan_item_id: a.row,
        exercise_id: "one-arm-row",
        sets: [set(10, 24000, 600, "left"), set(10, 24000, 660, "right")],
      },
    ],
    ...extra,
  };
}

describe("watch upload mapping (GAR-B2-06)", () => {
  it("picks the paired zone, else Etc/GMT±H, else refuses (D-10)", () => {
    const winter = new Date("2026-11-09T12:00:00Z"),
      summer = new Date("2026-07-01T12:00:00Z");
    expect(zoneForUpload("Europe/Berlin", 60, winter)).toBe("Europe/Berlin");
    expect(zoneForUpload("Europe/Berlin", 120, summer)).toBe("Europe/Berlin");
    expect(zoneForUpload("Europe/Berlin", 120, winter)).toBe("Etc/GMT-2");
    expect(zoneForUpload("Europe/Berlin", -300, winter)).toBe("Etc/GMT+5");
    expect(zoneForUpload("Europe/Berlin", 0, winter)).toBe("Etc/GMT");
    expect(() => zoneForUpload("Europe/Berlin", 330, winter)).toThrow(
      WatchApiError,
    );
  });

  it("turns grams into kg, skips what the watch did not do and orders the timings", () => {
    const items = [
      { plan_item_id: "a", exercise_order: 1 },
      { plan_item_id: "b", exercise_order: 2 },
      { plan_item_id: "c", exercise_order: 3 },
    ].map((i) => ({
      ...i,
      plan_version_id: "p",
      session_id: "s",
      status: "active",
    }));
    const { input, timings } = mapUpload(
      {
        request_id: "gw_1",
        session_uuid: randomUUID(),
        plan_version_id: "p",
        session_id: "s",
        workout_date_local: day,
        utc_offset_min: 60,
        started_at_utc: startedAt,
        ended_at_utc: endedAt,
        exercises: [
          // Extra exercise first on the watch, saved last.
          { exercise_id: "x", sets: [set(12, null, 900)] },
          { plan_item_id: "c", exercise_id: "swap", sets: [set(5, 100000, 0)] },
          { plan_item_id: "a", skip: true },
        ],
      },
      { planItems: items as never },
      "Europe/Berlin",
    );
    expect(input.exercises).toEqual([
      { exercise_id: "x", sets: [{ reps: 12, side: "both" }] },
      {
        plan_item_id: "c",
        exercise_id: "swap",
        sets: [{ reps: 5, load_kg: 100, side: "both" }],
      },
      { plan_item_id: "a", skip: true },
      { plan_item_id: "b", skip: true },
    ]);
    expect(timings.map((t) => [t.exercise_order, t.rest_before_s])).toEqual([
      [1, null],
      [2, 860],
    ]);
  });

  it("takes held seconds, session RPE and a superset order the way the plan says (W5-03)", () => {
    const items = ["a", "b"].map((id, i) => ({
      plan_item_id: id,
      exercise_order: i + 1,
      plan_version_id: "p",
      session_id: "s",
      status: "active",
    }));
    const { input, timings } = mapUpload(
      {
        request_id: "gw_2",
        session_uuid: randomUUID(),
        plan_version_id: "p",
        session_id: "s",
        workout_date_local: day,
        utc_offset_min: 60,
        started_at_utc: startedAt,
        ended_at_utc: endedAt,
        srpe: 7,
        exercises: [
          // A superset: the watch alternates, the exercises are listed apart.
          {
            plan_item_id: "b",
            exercise_id: "plank",
            sets: [
              { ...set(0, null, 50), d: 45 },
              { ...set(0, null, 170), d: 40 },
            ],
          },
          {
            plan_item_id: "a",
            exercise_id: "bench-press",
            sets: [set(8, 60000, 0), set(8, 60000, 120)],
          },
        ],
      },
      { planItems: items as never },
      "Europe/Berlin",
    );
    expect(input.session_rpe).toBe(7);
    expect(input.exercises).toEqual([
      {
        plan_item_id: "b",
        exercise_id: "plank",
        sets: [
          { reps: 0, duration_s: 45, side: "both" },
          { reps: 0, duration_s: 40, side: "both" },
        ],
      },
      {
        plan_item_id: "a",
        exercise_id: "bench-press",
        sets: [
          { reps: 8, load_kg: 60, side: "both" },
          { reps: 8, load_kg: 60, side: "both" },
        ],
      },
    ]);
    // Times are keyed by plan order (exercise_order), set number and side,
    // and run in time order across the alternating exercises.
    expect(
      timings.map((t) => [
        t.exercise_order,
        t.set_number,
        t.side,
        t.started_at_utc,
        t.ended_at_utc,
      ]),
    ).toEqual([
      [1, 1, "both", iso(t0), iso(t0 + 40)],
      [2, 1, "both", iso(t0 + 50), iso(t0 + 90)],
      [1, 2, "both", iso(t0 + 120), iso(t0 + 160)],
      [2, 2, "both", iso(t0 + 170), iso(t0 + 210)],
    ]);
    expect(timings.map((t) => t.rest_before_s)).toEqual([null, 10, 30, 10]);
  });

  it("maps the upload fixture of the new watch: seconds, srpe, times in plan order (W5-03)", () => {
    const upload = WatchWorkoutRequestSchema.parse(
      JSON.parse(
        readFileSync(
          new URL("./fixtures/watch/upload-hold.json", import.meta.url),
          "utf8",
        ),
      ),
    );
    const planItems = ["fixture-hold-1", "fixture-hold-2"].map((id, i) => ({
      plan_item_id: id,
      plan_version_id: "fixture-plan-v1",
      session_id: "fixture-hold",
      exercise_order: i + 1,
      status: "active",
    }));
    const { input, timings } = mapUpload(
      upload,
      { planItems: planItems as never },
      "Europe/Berlin",
    );
    expect(input.session_rpe).toBe(7);
    expect(input.exercises.map((e) => (e as { sets: object[] }).sets)).toEqual([
      [
        { reps: 0, duration_s: 35, side: "both" },
        { reps: 0, duration_s: 31, side: "both" },
      ],
      [{ reps: 0, duration_s: 40, side: "both" }],
    ]);
    expect(timings.map((t) => [t.exercise_order, t.set_number])).toEqual([
      [1, 1],
      [2, 1],
      [1, 2],
    ]);
  });

  it("leaves an old upload as it is: no srpe, reps stay reps (they mean seconds for a hold)", () => {
    const { input } = mapUpload(
      {
        request_id: "gw_3",
        session_uuid: randomUUID(),
        plan_version_id: "p",
        session_id: "s",
        workout_date_local: day,
        utc_offset_min: 60,
        started_at_utc: startedAt,
        ended_at_utc: endedAt,
        exercises: [{ exercise_id: "plank", sets: [set(60, null, 0)] }],
      },
      { planItems: [] },
      "Europe/Berlin",
    );
    expect(input).not.toHaveProperty("session_rpe");
    expect(input.exercises).toEqual([
      { exercise_id: "plank", sets: [{ reps: 60, side: "both" }] },
    ]);
  });
});

describe("POST /workouts (GAR-B2-06)", () => {
  it("keeps a training whose dial stood on 0 kg, and proposes no 0 kg from it", async () => {
    const a = await athlete();
    const post = await serve([a]);
    const body = request(a);
    body.exercises[0]!.sets = [set(8, 0, 60), set(8, 0, 220), set(8, 0, 380)];
    const saved = await post(a.token, body);
    expect(saved.status).toBe(201);
    const response = WatchWorkoutResponseSchema.parse(await saved.json());
    expect(response.summary.next.map((n) => n.message).join()).not.toMatch(
      /Nächstes Mal 0/,
    );
    const stored = (await a.store.read()).sets.filter(
      (s) => s.exercise_id === "bench-press",
    );
    expect(stored.map((s) => s.load_kg)).toEqual([0, 0, 0]);
  });

  it("saves a training from the watch with records and next time, and replays it", async () => {
    const a = await athlete();
    const post = await serve([a]);
    const body = request(a);
    const saved = await post(a.token, body);
    expect(saved.status).toBe(201);
    const response = WatchWorkoutResponseSchema.parse(await saved.json());
    expect(response.replayed).toBe(false);
    expect(response.summary.next.map((n) => n.exercise_id).sort()).toEqual([
      "bench-press",
      "one-arm-row",
    ]);
    expect(response.summary.next[0]!.message).toMatch(/^Nächstes Mal /);
    const data = await a.store.read();
    const workout = data.workouts.find(
      (w) => w.workout_id === response.workout_id,
    )!;
    expect(workout).toMatchObject({
      source: "sync",
      client_session_id: body.session_uuid,
      timezone: "Europe/Berlin",
      workout_date_local: day,
      started_at_utc: startedAt,
      ended_at_utc: endedAt,
    });
    const sets = data.sets.filter((s) => s.workout_id === workout.workout_id);
    expect(sets.map((s) => [s.exercise_id, s.side, s.reps, s.load_kg])).toEqual(
      [
        ["bench-press", "both", 8, 62.5],
        ["bench-press", "both", 8, 62.5],
        ["bench-press", "both", 7, 62.5],
        ["one-arm-row", "left", 10, 24],
        ["one-arm-row", "right", 10, 24],
      ],
    );
    const again = await post(a.token, body);
    expect(again.status).toBe(200);
    expect(WatchWorkoutResponseSchema.parse(await again.json())).toMatchObject({
      workout_id: response.workout_id,
      replayed: true,
    });
    expect(
      (await a.store.read()).workouts.filter((w) => w.status === "completed"),
    ).toHaveLength(1);
    // Same request id, other content: refused, nothing written.
    const changed = await post(a.token, {
      ...body,
      exercises: [{ ...body.exercises[0], sets: [set(9, 62500, 60)] }],
    });
    expect(changed.status).toBe(409);
    expect((await changed.json()).error.code).toBe("DUPLICATE_OPERATION");
  });

  it("saves held seconds and the session RPE of the new watch, and old seconds-as-reps (W5-03)", async () => {
    const a = await athlete(true);
    expect(a.plank).toBeDefined();
    const post = await serve([a]);
    const holdSets = (extra: object[]) => [
      {
        plan_item_id: a.bench,
        exercise_id: "bench-press",
        sets: [set(8, 62500, 60)],
      },
      { plan_item_id: a.plank, exercise_id: "plank", sets: extra },
    ];
    const fresh = await post(a.token, {
      ...request(a, { srpe: 8 }),
      exercises: holdSets([
        { ...set(0, null, 200), d: 35 },
        { ...set(0, null, 300), d: 31 },
      ]),
    });
    expect(fresh.status, JSON.stringify(await fresh.clone().json())).toBe(201);
    const newId = (await fresh.json()).workout_id as string;
    const data = await a.store.read();
    expect(data.workouts.find((w) => w.workout_id === newId)?.session_rpe).toBe(
      8,
    );
    expect(
      data.sets
        .filter((s) => s.workout_id === newId && s.exercise_id === "plank")
        .map((s) => [s.reps, s.duration_s]),
    ).toEqual([
      [0, 35],
      [0, 31],
    ]);
    // An old watch sends the seconds as reps and no srpe: same result shape.
    const old = await post(a.token, {
      ...request(a),
      exercises: holdSets([set(33, null, 200), set(30, null, 300)]),
      confirm_duplicate: true,
    });
    expect(old.status, JSON.stringify(await old.clone().json())).toBe(201);
    const oldId = (await old.json()).workout_id as string;
    const after = await a.store.read();
    expect(
      after.sets
        .filter((s) => s.workout_id === oldId && s.exercise_id === "plank")
        .map((s) => [s.reps, s.duration_s]),
    ).toEqual([
      [0, 33],
      [0, 30],
    ]);
    expect(
      after.workouts.find((w) => w.workout_id === oldId)?.session_rpe,
    ).toBeUndefined();
  });

  it("asks before a second training of the same day and saves it with a new request id", async () => {
    const a = await athlete();
    const post = await serve([a]);
    // The same session logged in ChatGPT before.
    const chat = await a.logging.execute("log_workout", {
      request_id: randomUUID(),
      workout_date_local: day,
      timezone: "Europe/Berlin",
      plan_version_id: a.plan,
      session_id: a.session,
    });
    expect(chat.ok, JSON.stringify(chat.error)).toBe(true);
    const body = request(a);
    const duplicate = await post(a.token, body);
    expect(duplicate.status).toBe(409);
    expect((await duplicate.json()).error).toMatchObject({
      code: "DUPLICATE_WORKOUT",
      retryable: false,
    });
    const confirmed = await post(a.token, {
      ...body,
      request_id: `gw_${randomUUID()}`,
      confirm_duplicate: true,
    });
    expect(confirmed.status).toBe(201);
  });

  it("asks for unusual values and refuses future dates", async () => {
    const a = await athlete();
    const post = await serve([a]);
    const heavy = request(a);
    heavy.exercises[0]!.sets = [set(5, 600000, 60)];
    const unusual = await post(a.token, heavy);
    expect(unusual.status).toBe(422);
    expect((await unusual.json()).error.code).toBe("CONFIRMATION_REQUIRED");
    expect(
      (
        await post(a.token, {
          ...heavy,
          request_id: `gw_${randomUUID()}`,
          confirm_unusual_values: true,
        })
      ).status,
    ).toBe(201);
    const tomorrow = new Intl.DateTimeFormat("en-CA", {
      timeZone: "Europe/Berlin",
    }).format(new Date(Date.now() + 2 * 86_400_000));
    const future = await post(
      a.token,
      request(a, {
        workout_date_local: tomorrow,
        started_at_utc: `${tomorrow}T12:00:00Z`,
        ended_at_utc: `${tomorrow}T13:00:00Z`,
        utc_offset_min: offsetMinutes(
          "Europe/Berlin",
          new Date(`${tomorrow}T12:00:00Z`),
        ),
      }),
    );
    expect(future.status).toBe(422);
    expect((await future.json()).error.code).toBe("DATE_IN_FUTURE");
  });

  it("treats a resend after a change in ChatGPT as sent, and reports SCHEMA_MISMATCH when the stored rows are gone", async () => {
    const a = await athlete();
    const post = await serve([a]);
    const body = request(a);
    const saved = WatchWorkoutResponseSchema.parse(
      await (await post(a.token, body)).json(),
    );
    const replaced = await a.logging.execute("log_workout", {
      request_id: randomUUID(),
      workout_date_local: day,
      timezone: "Europe/Berlin",
      plan_version_id: a.plan,
      session_id: a.session,
      replaces_workout_id: saved.workout_id,
      expected_row_revision: 1,
    });
    expect(replaced.ok, JSON.stringify(replaced.error)).toBe(true);
    // Rows moved on (voided): the receipt still holds, the upload arrived.
    const resent = await post(a.token, body);
    expect(resent.status).toBe(200);
    expect(await resent.json()).toMatchObject({
      workout_id: saved.workout_id,
      replayed: true,
    });
    // Rows of the receipt gone: the data no longer matches it.
    await asOwner((c) =>
      c.query(
        "delete from arnold.sets where user_id = $1 and workout_id = $2",
        [a.userId, saved.workout_id],
      ),
    );
    const mismatch = await post(a.token, body);
    expect(mismatch.status).toBe(409);
    expect((await mismatch.json()).error).toMatchObject({
      code: "SCHEMA_MISMATCH",
      retryable: false,
    });
  });

  it("hands the recording to the training that replaces it; a resend adds nothing", async () => {
    const a = await athlete(),
      bob = await athlete();
    const post = await serve([a, bob]);
    const body = request(a);
    const upload = async (who: typeof a, what: object) =>
      WatchWorkoutResponseSchema.parse(
        await (await post(who.token, what)).json(),
      );
    const old = await upload(a, body);
    const foreign = await upload(bob, request(bob));
    const write = (tool: string, input: object) =>
      a.logging.execute(tool as "void_workout", {
        request_id: randomUUID(),
        ...input,
      });
    // The card: started, one set, finished next to the watch's training.
    const started = await write("start_workout", {
      workout_date_local: day,
      timezone: "Europe/Berlin",
      plan_version_id: a.plan,
      session_id: a.session,
      session_name: "Oberkörper",
    });
    expect(started.ok, JSON.stringify(started.error)).toBe(true);
    const id = started.result!.workout!.workout_id;
    const logged = await write("log_workout_sets", {
      workout_id: id,
      sets: [
        {
          exercise_id: "bench-press",
          plan_item_id: a.bench,
          exercise_order: 1,
          set_type: "working",
          reps: 8,
          reps_basis: "total",
          load_kg: 60,
          load_basis: "total",
          implement_count: 1,
          execution_mode: "bilateral_simultaneous",
          side: "both",
        },
      ],
    });
    expect(logged.ok, JSON.stringify(logged.error)).toBe(true);
    const back = (replaced_by_workout_id: string) =>
      write("void_workout", {
        workout_id: old.workout_id,
        expected_row_revision: 1,
        correction_reason: "Ersetzt.",
        replaced_by_workout_id,
      });
    // Not finished yet, itself, or another account's: nothing happens.
    expect((await back(id)).error?.code).toBe("INVALID_STATUS_TRANSITION");
    expect((await back(old.workout_id)).error?.code).toBe(
      "INVALID_STATUS_TRANSITION",
    );
    expect((await back(foreign.workout_id)).error?.code).toBe(
      "WORKOUT_NOT_FOUND",
    );
    const workout = async (key: string) =>
      (await a.store.read()).workouts.find((w) => w.workout_id === key)!;
    const finished = await write("complete_workout", {
      workout_id: id,
      expected_row_revision: (await workout(id)).row_revision,
      confirm_duplicate: true,
    });
    expect(finished.ok, JSON.stringify(finished.error)).toBe(true);
    expect((await workout(old.workout_id)).status).toBe("completed");
    const done = await back(id);
    expect(done.ok, JSON.stringify(done.error)).toBe(true);
    expect((await workout(old.workout_id)).status).toBe("voided");
    expect(await workout(id)).toMatchObject({
      status: "completed",
      client_session_id: body.session_uuid,
    });
    // The same upload again, and the same recording as a new request.
    const resent = await post(a.token, body);
    expect(resent.status).toBe(200);
    expect(await resent.json()).toMatchObject({ replayed: true });
    const again = await post(a.token, {
      ...body,
      request_id: `gw_${randomUUID()}`,
    });
    expect(again.ok).toBe(false);
    const all = (await a.store.read()).workouts;
    expect(all.map((w) => w.status).sort()).toEqual(["completed", "voided"]);
  });

  it("answers SETUP_REQUIRED and refuses offsets that fit no zone", async () => {
    const a = await athlete();
    const blocked = await serve([a], () => true);
    const setup = await blocked(a.token, request(a));
    expect(setup.status).toBe(409);
    expect((await setup.json()).error.code).toBe("SETUP_REQUIRED");
    const post = await serve([a]);
    const odd = await post(a.token, request(a, { utc_offset_min: 330 }));
    expect(odd.status).toBe(422);
    expect((await odd.json()).error.code).toBe("VALIDATION_ERROR");
    expect((await a.store.read()).workouts).toHaveLength(0);
  });

  it("keeps every watch to its own account (cross-user)", async () => {
    const alice = await athlete(),
      bob = await athlete();
    const post = await serve([alice, bob]);
    // Bob's watch with Alice's plan ids: Bob has no such plan.
    const foreign = await post(bob.token, request(alice));
    expect(foreign.status).toBe(422);
    expect((await alice.store.read()).workouts).toHaveLength(0);
    expect((await bob.store.read()).workouts).toHaveLength(0);
    const own = await post(bob.token, request(bob));
    expect(own.status).toBe(201);
    expect((await alice.store.read()).workouts).toHaveLength(0);
    expect((await bob.store.read()).workouts).toHaveLength(1);
  });
});

describe("cardio from the watch (0.4.0)", () => {
  /** An athlete whose plan has two own cardio sessions. */
  async function withCardio() {
    const a = await athlete();
    await asOwner(async (c) => {
      for (const [id, order, modality] of [
        ["bike", 11, "bike"],
        ["row", 12, "rowing"],
      ] as const)
        await c.query(
          `insert into arnold.plan_cardio_sessions (user_id, plan_cardio_session_id, plan_version_id,
             session_id, session_order, session_name, preferred_weekday, minutes, intensity, modality, status, row_revision)
           values ($1, $2, $3, $4, $5, $6, null, 30, 'easy', $7, 'active', 1)`,
          [
            a.userId,
            `pc-${id}-${a.userId}`,
            a.plan,
            `cs-${id}-${a.userId}`,
            order,
            `Einheit ${id}`,
            modality,
          ],
        );
    });
    const post = await serve([a]);
    return {
      a,
      send: (body: unknown) => post(a.token, body, "de", "/cardio"),
    };
  }
  const cardio = (extra: object = {}) => ({
    request_id: `gw_${randomUUID()}`,
    session_uuid: randomUUID(),
    workout_date_local: day,
    utc_offset_min: berlinOffset,
    started_at_utc: startedAt,
    ended_at_utc: endedAt,
    timer_s: 1_790,
    ...extra,
  });

  it("ticks off the planned session, once, with a recording for the heart rate", async () => {
    const { a, send } = await withCardio();
    const body = cardio({
      plan_version_id: a.plan,
      order: 12,
      mod: "rowing",
      srpe: 0,
    });
    const first = await send(body);
    expect(first.status, JSON.stringify(await first.clone().json())).toBe(201);
    const saved = WatchWorkoutResponseSchema.parse(await first.json());
    const again = await send(body);
    expect(again.status).toBe(200);
    expect(await again.json()).toMatchObject({
      workout_id: saved.workout_id,
      replayed: true,
    });
    const data = await a.store.read();
    expect(data.workouts).toHaveLength(1);
    expect(data.workouts[0]).toMatchObject({
      activity_type: "cardio",
      status: "completed",
      source: "sync",
      plan_version_id: a.plan,
      session_id: `cs-row-${a.userId}`,
      session_name_snapshot: "Einheit row",
      client_session_id: body.session_uuid,
      workout_date_local: day,
    });
    expect(data.cardioResults).toHaveLength(1);
    expect(data.cardioResults![0]).toMatchObject({
      minutes: 30,
      modality: "rowing",
      result_source: "watch",
    });
    // How hard it was is unknown, not what the plan wanted.
    expect(data.cardioResults![0]!.intensity).toBeUndefined();
    expect(data.workouts[0]!.session_rpe).toBe(0);
    const rows = await asOwner((c) =>
      c.query(
        "select set_timings from arnold.workout_recordings where user_id = $1 and client_session_id = $2",
        [a.userId, body.session_uuid],
      ),
    );
    expect(rows.rows).toEqual([{ set_timings: [] }]);
  });

  it("cardio after strength and free cardio tick off nothing they are not", async () => {
    const { a, send } = await withCardio();
    expect((await send(cardio({ after_strength: true }))).status).toBe(201);
    expect((await send(cardio({ timer_s: 20 }))).status).toBe(201);
    // A session the plan no longer has is kept as a free one, not refused.
    expect(
      (await send(cardio({ plan_version_id: a.plan, order: 99 }))).status,
    ).toBe(201);
    const data = await a.store.read();
    expect(data.workouts.map((w) => w.session_id)).toEqual([null, null, null]);
    expect(data.workouts.every((w) => (w.session_rpe ?? null) === null)).toBe(
      true,
    );
    expect(data.workouts.map((w) => w.session_name_snapshot).sort()).toEqual([
      "Cardio",
      "Cardio",
      "Cardio nach dem Krafttraining",
    ]);
    // Less than a minute counts as one, and an unknown device stays unknown.
    expect(data.cardioResults!.map((r) => r.minutes).sort()).toEqual([
      1, 30, 30,
    ]);
    expect(data.cardioResults!.every((r) => r.modality === undefined)).toBe(
      true,
    );
  });

  it("asks before a twin and refuses what does not fit the contract", async () => {
    const { a, send } = await withCardio();
    expect((await send(cardio({ after_strength: true }))).status).toBe(201);
    const twin = cardio({ after_strength: true });
    const asked = await send(twin);
    expect(asked.status).toBe(409);
    expect(await asked.json()).toMatchObject({
      error: { code: "DUPLICATE_WORKOUT" },
    });
    expect((await send({ ...twin, confirm_duplicate: true })).status).toBe(201);
    for (const bad of [
      { order: 11 },
      { after_strength: true, plan_version_id: a.plan, order: 11 },
      { timer_s: 0 },
      { mod: "swimming" },
      { calories_kcal: 200 },
      { ended_at_utc: `${day}T11:00:00Z` },
    ])
      expect((await send(cardio(bad))).status, JSON.stringify(bad)).toBe(422);
    expect((await a.store.read()).workouts).toHaveLength(2);
  });
});

describe("effort (one question at the end)", () => {
  it("the effort of the whole workout is never written to a set", async () => {
    const a = await athlete();
    const post = await serve([a]);
    const answer = await post(a.token, request(a, { srpe: 9 }));
    expect(answer.status).toBe(201);
    const data = await a.store.read();
    expect(data.workouts[0]!.session_rpe).toBe(9);
    expect(data.sets.length).toBeGreaterThan(0);
    for (const s of data.sets) {
      expect(s.rir ?? null).toBeNull();
      expect(s.rpe ?? null).toBeNull();
    }
  });
});
