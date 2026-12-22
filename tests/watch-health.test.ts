/**
 * GAR-B2-07: device status, unpairing and health data from the watch, on the
 * real server: real ChatGPT token verification and MCP tools, real watch
 * endpoints and the test Postgres. Only the recording row of a training is
 * set up directly; uploading it is covered in watch-workouts.
 */
import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
} from "vitest";
import express from "express";
import { createServer, type Server } from "node:http";
import { randomUUID } from "node:crypto";
import {
  Client,
  StreamableHTTPClientTransport,
  type CallToolResult,
} from "@modelcontextprotocol/client";
import { createHttpApp } from "../src/server/http.js";
import { buildAuthSurface } from "../src/server/auth/router.js";
import { loadAuthConfig } from "../src/server/auth/config.js";
import { fetchAuthorizationServerMetadata } from "../src/server/auth/discovery.js";
import { PostgresIdentityRepository } from "../src/server/db/identity.js";
import { DatabaseArnoldRuntime } from "../src/server/db/runtime.js";
import type { Database } from "../src/server/db/database.js";
import { deletionSummary } from "../src/server/account/deletion.js";
import type { DailyHealthSync } from "../src/server/health/sync.js";
import { HEALTH_CONSENT_TEXT_VERSION } from "../src/server/mcp-watch.js";
import { HEALTH_CONSENT_DAILY_TEXT_VERSION } from "../src/shared/health-consent.js";
import {
  MemoryRateLimiter,
  WATCH_RATE_LIMITS,
  mountWatchApi,
} from "../src/server/watch/router.js";
import { healthRoutes } from "../src/server/watch/health.js";
import { readReadinessData } from "../src/server/workout/readiness-advice.js";
import {
  STORED_DATA_KEYS,
  STORED_DATA_TABLES,
  StoredDataSchema,
} from "../src/shared/account-contract.js";
import {
  ListGarminWatchesSchema,
  PairGarminWatchConfirmMetaSchema,
  SetGarminHealthConsentResponseSchema,
  WatchDeviceResponseSchema,
  WatchErrorSchema,
  WatchHealthResponseSchema,
  WatchPairStartResponseSchema,
  WatchPairTokenResponseSchema,
} from "../src/shared/watch-contract.js";
import { sha256 } from "../src/server/watch/pairing.js";
import {
  jwksDocument,
  makeRsaKey,
  signJwt,
  validClaims,
} from "./fixtures/arnold-auth.js";
import { appDatabase, asOwner } from "./fixtures/arnold-db.js";
import { PostgresArnoldStore } from "../src/server/db/store.js";
import { RunService } from "../src/server/run/service.js";
import { expandPrescription } from "../src/server/run/views.js";
import {
  BODY_VALUE_KEYS,
  BODY_VALUE_NOTE,
  receiptRow,
  withoutBodyValues,
} from "../src/server/workout/body-values.js";
import { DAILY_HEALTH_COLUMNS } from "../src/server/health/source.js";

const key = makeRsaKey("health-issuer");
const scopes = "arnold.read arnold.write arnold.plan arnold.account";
let issuerHttp: Server, issuer: string;
let http: Server, base: string;
let db: Database;
let runtime: DatabaseArnoldRuntime;
const clients: Client[] = [];
const extraServers: Server[] = [];

const portOf = (server: Server) => (server.address() as { port: number }).port;
const listen = (server: Server) =>
  new Promise<void>((resolve, reject) => {
    server.once("listening", resolve);
    server.once("error", reject);
  });
const close = (server: Server) =>
  new Promise<void>((resolve) => {
    if (!server?.listening) return resolve();
    server.close(() => resolve());
    server.closeAllConnections();
  });

beforeAll(async () => {
  issuerHttp = createServer((req, res) => {
    res.setHeader("content-type", "application/json");
    res.end(
      JSON.stringify(
        req.url?.includes("jwks")
          ? jwksDocument(key)
          : {
              issuer,
              authorization_endpoint: `${issuer}authorize`,
              token_endpoint: `${issuer}token`,
              response_types_supported: ["code"],
              code_challenge_methods_supported: ["S256"],
            },
      ),
    );
  }).listen(0, "127.0.0.1");
  await listen(issuerHttp);
  issuer = `http://127.0.0.1:${portOf(issuerHttp)}/`;
  db = appDatabase(10);
});
afterAll(async () => {
  await close(issuerHttp);
  await db.close();
});
beforeEach(async () => {
  const probe = createServer().listen(0, "127.0.0.1");
  await listen(probe);
  base = `http://127.0.0.1:${portOf(probe)}`;
  await close(probe);
  const identities = new PostgresIdentityRepository(db);
  const auth = buildAuthSurface({
    config: loadAuthConfig({
      ARNOLD_ENV: "development",
      AUTH_MODE: "oidc",
      ARNOLD_PUBLIC_BASE_URL: base,
      AUTH_ISSUER: issuer,
      AUTH_JWKS_URI: `${issuer}jwks`,
      IDENTITY_STORE: "postgres",
      DATABASE_URL: "postgres://injected",
    }),
    repository: identities,
    authorizationServerMetadata: await fetchAuthorizationServerMetadata({
      issuer,
    }),
  });
  runtime = new DatabaseArnoldRuntime({
    db,
    auth,
    identities,
    retentionDays: 30,
  });
  http = createHttpApp({ auth, database: runtime }).listen(
    Number(new URL(base).port),
    "127.0.0.1",
  );
  await listen(http);
});
afterEach(async () => {
  await Promise.all(clients.splice(0).map((c) => c.close()));
  await Promise.all(extraServers.splice(0).map(close));
  await close(http);
});

type Tool = (
  name: string,
  args?: Record<string, unknown>,
) => Promise<CallToolResult>;

async function chat(subject: string): Promise<Tool> {
  const client = new Client({ name: "health", version: "1" });
  await client.connect(
    new StreamableHTTPClientTransport(new URL(`${base}/mcp`), {
      requestInit: {
        headers: {
          authorization: `Bearer ${signJwt(key, validClaims({ iss: issuer, aud: `${base}/mcp`, sub: subject, scope: scopes }))}`,
        },
      },
    }),
  );
  clients.push(client);
  return async (name, args = {}) =>
    (await client.callTool({ name, arguments: args })) as CallToolResult;
}

const watch = (
  method: string,
  path: string,
  token?: string,
  body?: unknown,
  url = `${base}/api/watch/v1`,
) =>
  fetch(`${url}${path}`, {
    method,
    headers: {
      ...(body === undefined ? {} : { "content-type": "application/json" }),
      ...(token ? { authorization: `Bearer ${token}` } : {}),
    },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });

/** Lets the next poll through: the database refuses polls under 4 s. */
const waitPoll = (deviceCode: string) =>
  asOwner((c) =>
    c.query(
      "update arnold.watch_pairings set last_polled_at = now() - interval '5 seconds' where device_code_hash = $1",
      [sha256(deviceCode)],
    ),
  );

/** A signed-in user with a watch paired through ChatGPT, like a real one. */
async function athlete(name: string) {
  const tool = await chat(`${name}-${randomUUID()}`);
  const started = WatchPairStartResponseSchema.parse(
    await (
      await watch("POST", "/pair/start", undefined, {
        device_label: "Forerunner 255",
        part_number: "006-B3992-00",
        app_version: "1.0.0",
      })
    ).json(),
  );
  const args = { user_code: started.user_code, timezone: "Europe/Berlin" };
  const card = await tool("pair_garmin_watch", args);
  const { confirmation_token } = PairGarminWatchConfirmMetaSchema.parse(
    (card._meta as { arnold: { pair_garmin_watch: unknown } }).arnold
      .pair_garmin_watch,
  );
  const paired = await tool("pair_garmin_watch", {
    ...args,
    confirmation_token,
  });
  expect(paired.isError, JSON.stringify(paired.content)).toBeFalsy();
  await waitPoll(started.device_code);
  const issued = WatchPairTokenResponseSchema.parse(
    await (
      await watch("POST", "/pair/token", undefined, {
        device_code: started.device_code,
      })
    ).json(),
  ) as { access_token: string; device_id: string };
  const userId = await asOwner(
    async (c) =>
      (
        await c.query(
          "select user_id from arnold.watch_devices where device_id = $1",
          [issued.device_id],
        )
      ).rows[0].user_id as string,
  );
  return {
    tool,
    userId,
    token: issued.access_token,
    deviceId: issued.device_id,
  };
}
type Athlete = Awaited<ReturnType<typeof athlete>>;

/** The recording a watch upload leaves behind (GAR-B2-05/06). */
async function recorded(a: Athlete) {
  const session = randomUUID();
  await asOwner((c) =>
    c.query(
      `insert into arnold.workout_recordings
         (user_id, client_session_id, device_id, started_at_utc, ended_at_utc, set_timings, app_version)
       values ($1, $2, $3, '2026-11-08T17:00:00Z', '2026-11-08T18:00:00Z', '[]', '1.0.0')`,
      [a.userId, session, a.deviceId],
    ),
  );
  return session;
}

const healthRows = (userId: string) =>
  asOwner(
    async (c) =>
      (
        await c.query(
          "select client_session_id, hr, calories_kcal, before, after, extras from arnold.workout_health where user_id = $1",
          [userId],
        )
      ).rows,
  );

const consent = async (a: Athlete, granted: boolean) => {
  const result = await a.tool("set_garmin_health_consent", {
    granted,
    ...(granted ? { text_version: HEALTH_CONSENT_TEXT_VERSION } : {}),
  });
  expect(result.isError, JSON.stringify(result.content)).toBeFalsy();
  return SetGarminHealthConsentResponseSchema.parse(result.structuredContent);
};

/** Both ways to revoke: the card and the chat. */
const REVOCATIONS = {
  set_garmin_health_consent: { granted: false },
  revoke_garmin_health_consent: {},
} as const;
const revoke = async (a: Athlete, tool: keyof typeof REVOCATIONS) => {
  const result = await a.tool(tool, REVOCATIONS[tool]);
  expect(result.isError, JSON.stringify(result.content)).toBeFalsy();
  return SetGarminHealthConsentResponseSchema.parse(result.structuredContent);
};
const revocations = Object.keys(REVOCATIONS) as (keyof typeof REVOCATIONS)[];

const deviceStatus = async (a: Athlete) => {
  const response = await watch("GET", "/device", a.token);
  expect(response.status).toBe(200);
  return WatchDeviceResponseSchema.parse(await response.json());
};

const errorOf = async (response: Response) =>
  WatchErrorSchema.parse(await response.json()).error;

const health = {
  hr: {
    interval_s: 5,
    start_utc: "2026-11-08T17:00:00Z",
    values: [92, 95, 0, 118, 0],
  },
  calories_kcal: 312,
  before: { at_utc: "2026-11-08T16:59:00Z", body_battery: 64, stress: null },
  after: { at_utc: "2026-11-08T18:01:00Z", body_battery: 48 },
  extras: { training_effect_aerobic: 2.1 },
};

describe("health data from the watch (GAR-B2-07)", () => {
  it("refuses health data without consent and stores nothing", async () => {
    const alice = await athlete("alice");
    const session = await recorded(alice);
    const status = await deviceStatus(alice);
    expect(status).toMatchObject({
      device_id: alice.deviceId,
      paired: true,
      health_consent: false,
    });
    // A watch paired before the account key existed learns it here.
    expect(status.account_key).toMatch(/^[0-9a-f]{24}$/);
    expect(
      Math.abs(Date.parse(status.server_time_utc) - Date.now()),
    ).toBeLessThan(5_000);
    const refused = await watch(
      "PUT",
      `/workouts/${session}/health`,
      alice.token,
      health,
    );
    expect(refused.status).toBe(403);
    expect(await errorOf(refused)).toMatchObject({
      code: "CONSENT_REQUIRED",
      retryable: false,
    });
    expect(await healthRows(alice.userId)).toEqual([]);

    // Consent only to the current text; an old version changes nothing.
    const outdated = await alice.tool("set_garmin_health_consent", {
      granted: true,
      text_version: "alt",
    });
    expect(outdated.isError).toBe(true);
    expect(JSON.stringify(outdated.content)).toContain(
      HEALTH_CONSENT_TEXT_VERSION,
    );
    const missing = await alice.tool("set_garmin_health_consent", {
      granted: true,
    });
    expect(missing.isError).toBe(true);
    expect((await deviceStatus(alice)).health_consent).toBe(false);
    expect(
      (await watch("PUT", `/workouts/${session}/health`, alice.token, health))
        .status,
    ).toBe(403);
  });

  it("stores with consent: pending first, gaps stay gaps, a resend replaces, a revocation deletes", async () => {
    const alice = await athlete("alice");
    expect(await consent(alice, true)).toEqual({
      granted: true,
      text_version: HEALTH_CONSENT_TEXT_VERSION,
      deleted_health_records: 0,
    });
    expect((await deviceStatus(alice)).health_consent).toBe(true);

    // The training has not arrived yet.
    const session = randomUUID();
    const early = await watch(
      "PUT",
      `/workouts/${session}/health`,
      alice.token,
      health,
    );
    expect(early.status).toBe(409);
    expect(await errorOf(early)).toMatchObject({
      code: "WORKOUT_PENDING",
      retryable: true,
    });
    expect(await healthRows(alice.userId)).toEqual([]);

    await asOwner((c) =>
      c.query(
        `insert into arnold.workout_recordings
           (user_id, client_session_id, device_id, started_at_utc, ended_at_utc, set_timings, app_version)
         values ($1, $2, $3, '2026-11-08T17:00:00Z', '2026-11-08T18:00:00Z', '[]', '1.0.0')`,
        [alice.userId, session, alice.deviceId],
      ),
    );
    const stored = await watch(
      "PUT",
      `/workouts/${session}/health`,
      alice.token,
      health,
    );
    expect(stored.status).toBe(200);
    expect(WatchHealthResponseSchema.parse(await stored.json())).toMatchObject({
      session_uuid: session,
      stored: true,
    });
    const [row] = await healthRows(alice.userId);
    // 0 is no measurement: stored as a gap, never as a value.
    expect(row.hr).toEqual({
      interval_s: 5,
      start_utc: "2026-11-08T17:00:00Z",
      values: [92, 95, null, 118, null],
    });
    expect(row.calories_kcal).toBe(312);
    // Missing values stay missing, null stays null; nothing becomes 0.
    expect(row.before).toEqual({
      at_utc: "2026-11-08T16:59:00Z",
      body_battery: 64,
      stress: null,
    });
    expect(row.after).toEqual({
      at_utc: "2026-11-08T18:01:00Z",
      body_battery: 48,
    });

    // Upsert: a resend replaces everything, still one row.
    const resend = await watch(
      "PUT",
      `/workouts/${session}/health`,
      alice.token,
      {
        hr: { interval_s: 5, start_utc: "2026-11-08T17:00:00Z", values: [100] },
      },
    );
    expect(resend.status).toBe(200);
    const rows = await healthRows(alice.userId);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      hr: { values: [100] },
      calories_kcal: null,
      before: null,
      after: null,
      extras: null,
    });

    // Invalid input stores nothing.
    for (const [path, body] of [
      [`/workouts/not-a-uuid/health`, health],
      [`/workouts/${session}/health`, { ...health, steps: 1 }],
      [`/workouts/${session}/health`, { calories_kcal: -1 }],
    ] as const) {
      const bad = await watch("PUT", path, alice.token, body);
      expect(bad.status, path).toBe(422);
    }
    expect((await healthRows(alice.userId))[0].hr.values).toEqual([100]);

    // Revocation deletes the stored values; the training stays.
    expect(await consent(alice, false)).toEqual({
      granted: false,
      text_version: HEALTH_CONSENT_TEXT_VERSION,
      deleted_health_records: 1,
    });
    expect(await healthRows(alice.userId)).toEqual([]);
    expect((await deviceStatus(alice)).health_consent).toBe(false);
    const recordings = await asOwner(
      async (c) =>
        (
          await c.query(
            "select count(*)::int as n from arnold.workout_recordings where user_id = $1",
            [alice.userId],
          )
        ).rows[0].n,
    );
    expect(recordings).toBe(1);
    const after = await watch(
      "PUT",
      `/workouts/${session}/health`,
      alice.token,
      health,
    );
    expect(after.status).toBe(403);
    expect(await healthRows(alice.userId)).toEqual([]);
  });

  it.each(revocations)(
    "takes calories and training effect of runs the watch recorded along with a revocation (%s)",
    async (tool) => {
      const alice = await athlete("alice");
      const bob = await athlete("bob");
      await consent(alice, true);
      const stamp = "2026-11-08T17:00:00.000Z";
      const run = (userId: string, id: string, source: "watch" | "chat") =>
        asOwner(async (c) => {
          await c.query(
            `insert into arnold.workouts (user_id, workout_id, workout_date_local, timezone, status, source, created_at_utc, updated_at_utc, row_revision, activity_type)
           values ($1, $2, '2026-11-08', 'Europe/Berlin', 'completed', 'sync', $3, $3, 1, 'run')`,
            [userId, id, stamp],
          );
          await c.query(
            `insert into arnold.runs (user_id, workout_id, run_type, environment, result_source, timer_s, calories_kcal, te_aerobic, created_at_utc, updated_at_utc, row_revision)
           values ($1, $2, 'base', 'outdoor', $4, 1800, 400, 3.1, $3, $3, 1)`,
            [userId, id, stamp, source],
          );
        });
      await run(alice.userId, "run-watch", "watch");
      await run(alice.userId, "run-chat", "chat");
      await run(bob.userId, "run-bob", "watch");

      expect((await revoke(alice, tool)).deleted_health_records).toBe(1);
      const stored = await asOwner(
        async (c) =>
          (
            await c.query(
              `select workout_id, timer_s, calories_kcal, te_aerobic, row_revision from arnold.runs
              where user_id = any($1) order by workout_id`,
              [[alice.userId, bob.userId]],
            )
          ).rows,
      );
      const kept = { timer_s: 1800, calories_kcal: 400, te_aerobic: 3.1 };
      expect(stored).toEqual([
        { workout_id: "run-bob", ...kept, row_revision: 1 },
        // told in the chat, not measured by the watch
        { workout_id: "run-chat", ...kept, row_revision: 1 },
        {
          workout_id: "run-watch",
          timer_s: 1800,
          calories_kcal: null,
          te_aerobic: null,
          row_revision: 2,
        },
      ]);
    },
  );

  it("keeps accounts apart: another watch, consent or revocation never touches them", async () => {
    const alice = await athlete("alice");
    const bob = await athlete("bob");
    await consent(alice, true);
    await consent(bob, true);
    const session = await recorded(alice);
    expect(
      (await watch("PUT", `/workouts/${session}/health`, alice.token, health))
        .status,
    ).toBe(200);

    // Bob's watch cannot attach values to Alice's training.
    const foreign = await watch(
      "PUT",
      `/workouts/${session}/health`,
      bob.token,
      { calories_kcal: 1 },
    );
    expect(foreign.status).toBe(409);
    expect(await errorOf(foreign)).toMatchObject({ code: "WORKOUT_PENDING" });
    expect(await healthRows(bob.userId)).toEqual([]);
    expect((await healthRows(alice.userId))[0].calories_kcal).toBe(312);

    // Bob revoking deletes nothing of Alice's, and her consent stays.
    expect((await consent(bob, false)).deleted_health_records).toBe(0);
    expect(await healthRows(alice.userId)).toHaveLength(1);
    expect((await deviceStatus(alice)).health_consent).toBe(true);
    expect((await deviceStatus(bob)).health_consent).toBe(false);
  });

  it("lets the chat revoke but never grant", async () => {
    const alice = await athlete("alice");
    const { tools } = await clients.at(-1)!.listTools();
    const named = (name: string) => tools.find((t) => t.name === name)!;
    expect(named("set_garmin_health_consent")._meta?.ui).toEqual({
      visibility: ["app"],
    });
    const revoke = named("revoke_garmin_health_consent");
    expect(revoke._meta?.ui).toBeUndefined();
    expect(Object.keys(revoke.inputSchema.properties ?? {})).toEqual([]);

    await consent(alice, true);
    const session = await recorded(alice);
    await watch("PUT", `/workouts/${session}/health`, alice.token, health);
    const result = await alice.tool("revoke_garmin_health_consent");
    expect(
      SetGarminHealthConsentResponseSchema.parse(result.structuredContent),
    ).toMatchObject({ granted: false, deleted_health_records: 1 });
    expect(await healthRows(alice.userId)).toEqual([]);
    expect((await deviceStatus(alice)).health_consent).toBe(false);
  });

  it("shows the consent in the watch list for the account card (GAR-B5-01)", async () => {
    const alice = await athlete("alice");
    const listed = async () =>
      ListGarminWatchesSchema.parse(
        (await alice.tool("list_garmin_watches")).structuredContent,
      ).health_consent;
    expect(await listed()).toEqual({
      granted: false,
      text_version: null,
      current_text_version: HEALTH_CONSENT_TEXT_VERSION,
    });
    await consent(alice, true);
    expect(await listed()).toEqual({
      granted: true,
      text_version: HEALTH_CONSENT_TEXT_VERSION,
      current_text_version: HEALTH_CONSENT_TEXT_VERSION,
    });
    await consent(alice, false);
    expect((await listed()).granted).toBe(false);
  });

  it("lets the watch sign itself out with DELETE /device", async () => {
    const alice = await athlete("alice");
    const removed = await watch("DELETE", "/device", alice.token);
    expect(removed.status).toBe(200);
    expect(await removed.json()).toMatchObject({ unpaired: true });
    const again = await watch("GET", "/device", alice.token);
    expect(again.status).toBe(401);
    expect(await errorOf(again)).toMatchObject({ code: "AUTH_REQUIRED" });
    const listed = ListGarminWatchesSchema.parse(
      (await alice.tool("list_garmin_watches")).structuredContent,
    );
    expect(listed.watches).toEqual([]);
  });

  it("covers every table with user data in the stored data answer", async () => {
    const tables = await asOwner(async (c) =>
      (
        await c.query<{ table_name: string }>(
          `select t.table_name from information_schema.tables t
              join information_schema.columns c using (table_schema, table_name)
              where t.table_schema = 'arnold' and t.table_type = 'BASE TABLE'
                and c.column_name = 'user_id'`,
        )
      ).rows.map((r) => r.table_name),
    );
    expect(tables.sort()).toEqual(
      Object.values(STORED_DATA_TABLES).flat().sort(),
    );
  });

  it("names watches, recordings and health data in stored data and the deletion summary", async () => {
    const alice = await athlete("alice");
    await consent(alice, true);
    const session = await recorded(alice);
    await watch("PUT", `/workouts/${session}/health`, alice.token, health);
    const data = StoredDataSchema.parse(
      (await alice.tool("get_arnold_stored_data")).structuredContent,
    );
    const byKey = Object.fromEntries(data.items.map((i) => [i.key, i]));
    expect(byKey.garmin_watches).toMatchObject({
      label: "Gekoppelte Uhren",
      count: 1,
    });
    expect(byKey.watch_recordings).toMatchObject({
      label: "Uhr-Aufzeichnungen",
      count: 1,
    });
    expect(byKey.watch_health).toMatchObject({
      label: "Messwerte von der Uhr",
      count: 1,
    });
    expect(byKey.watch_health!.newest_at).not.toBeNull();
    expect(byKey.health_consent).toMatchObject({ count: 1 });
    // Every kind is named, also the ones this user has nothing of.
    expect(data.items.map((i) => i.key).sort()).toEqual(
      [...STORED_DATA_KEYS].sort(),
    );
    expect(byKey.garmin_daily_values).toMatchObject({ count: 0 });
    expect(deletionSummary().stored_items.join(" ")).toMatch(
      /Garmin-Uhren.*Trainingsaufzeichnungen.*Messwerte/,
    );
  });
});

/** A time of day holds any number up to 59 by chance; it is no reading. */
const TIMESTAMP =
  /\d{4}-\d\d-\d\d[T ]\d\d:\d\d(:\d\d(\.\d+)?)?(Z|[+-]\d\d(:?\d\d)?)?/g;

/** Every number in every row this user owns, by table, times left out. */
async function numbersOf(userId: string) {
  return asOwner(async (c) => {
    const tables = (
      await c.query<{ name: string }>(
        `select c.table_name as name
           from information_schema.columns c
           join information_schema.tables t using (table_schema, table_name)
          where c.table_schema = 'arnold' and c.column_name = 'user_id'
            and t.table_type = 'BASE TABLE' order by 1`,
      )
    ).rows.map((r) => r.name);
    const found = new Map<string, Set<number>>();
    for (const table of tables) {
      const seen = new Set<number>();
      const walk = (v: unknown): void => {
        if (typeof v === "number") seen.add(v);
        else if (typeof v === "string") {
          // Also a number inside a text or a JSON string.
          const text = v.replace(TIMESTAMP, " ");
          for (const n of text.match(/(?<![\w.-])\d+(\.\d+)?(?![\w.-])/g) ?? [])
            seen.add(Number(n));
        } else if (v && typeof v === "object") Object.values(v).forEach(walk);
      };
      const rows = await c.query<{ row: unknown }>(
        // seq is a running number of all rows, no data of the user.
        `select to_jsonb(t) - 'seq' as row from arnold.${table} t where user_id = $1`,
        [userId],
      );
      rows.rows.forEach((r) => walk(r.row));
      found.set(table, seen);
    }
    return found;
  });
}

describe("a revoked consent leaves no reading anywhere", () => {
  // Numbers that appear nowhere else in the data of this account.
  const HR = { avg: 139, max: 191, zones: [101, 123, 141, 163, 177, 193] };
  const ZONE_S = [611, 617, 619, 631, 641];
  const READINGS = [
    ...[HR.avg, HR.max, ...HR.zones, ...ZONE_S],
    ...[733, 3.7, 1.3], // calories, training effect
    ...[149, 187], // heart rate of the segments
    ...[151, 734, 67], // strength: heart rate, calories, body battery
    ...[53, 37], // daily values
  ];
  const IN_TARGET = 1427;

  it.each(revocations)(
    "searches every table of the user after saving, rating and revoking (%s)",
    async (tool) => {
      const alice = await athlete("alice");
      await consent(alice, true);
      const trackerId = (await new PostgresIdentityRepository(db).trackerId(
        alice.userId,
      ))!;
      const store = new PostgresArnoldStore(db, alice.userId, trackerId);
      let allowed = true;
      const runs = new RunService({
        mode: "database",
        trackerId,
        store,
        authorization: {
          authorize: async () => ({
            subject: alice.userId,
            trackerId,
            verified: true,
            kind: "authenticated",
            permissions: ["write", "correct_completed"],
          }),
        },
        healthConsent: async () => allowed,
      });
      const day = new Date().toISOString().slice(0, 10);
      const planned = await runs.execute("plan_run", {
        request_id: randomUUID(),
        timezone: "UTC",
        workout_date_local: day,
        run_type: "base",
        minutes: 45,
      });
      expect(planned.ok, JSON.stringify(planned.error)).toBe(true);
      const id = planned.result!.run!.workout_id;
      const slots = expandPrescription(
        (await store.read()).runs.find((r) => r.workout_id === id)!
          .prescription!,
      );
      expect(slots.some((s) => s.tuple[3] === 1 || s.tuple[3] === 3)).toBe(
        true,
      );
      const ended = Date.now() - 60_000;
      const iso = (ms: number) =>
        new Date(ms).toISOString().replace(/\.\d{3}Z$/, "Z");
      const request = {
        request_id: `gr_${randomUUID()}`,
        session_uuid: randomUUID(),
        planned_workout_id: id,
        workout_date_local: day,
        utc_offset_min: 0,
        started_at_utc: iso(ended - 3_600_000),
        ended_at_utc: iso(ended),
        environment: "outdoor",
        run_type: "base",
        timer_s: 3_600,
        elapsed_s: 3_600,
        distance_m: 9_000,
        distance_source: "gps",
        splits: [],
        pauses: 0,
        calories_kcal: 733,
        te_aerobic: 3.7,
        te_anaerobic: 1.3,
        hr: {
          avg: HR.avg,
          max: HR.max,
          zone_s: ZONE_S,
          zones: HR.zones,
          zones_sport: "running",
        },
        segments: slots.map((slot, i) => ({
          i,
          rep: slot.repetition,
          kind: slot.tuple[0],
          st: 0,
          t: 1_500,
          dm: 3_000,
          tz: IN_TARGET,
          hr: [149, 187],
        })),
      };
      const saved = await runs.saveWatchRun(request, undefined, "UTC");
      expect(saved, JSON.stringify(saved)).toMatchObject({
        ok: true,
        value: { replayed: false, hr_discarded: false },
      });
      // A later change journals the row before and after it.
      const rated = await runs.setWatchRpe(
        request.session_uuid,
        { request_id: randomUUID(), rpe: 6 },
        undefined,
      );
      expect(rated.ok).toBe(true);
      const session = await recorded(alice);
      const put = await watch(
        "PUT",
        `/workouts/${session}/health`,
        alice.token,
        {
          ...health,
          hr: { ...health.hr, values: [151] },
          calories_kcal: 734,
          before: { at_utc: "2026-11-08T16:59:00Z", body_battery: 67 },
        },
      );
      expect(put.status).toBe(200);
      await asOwner(async (c) => {
        await c.query(
          `insert into arnold.run_hr_zones (user_id, zones_id, sport, bounds, recorded_at_utc, workout_id)
         values ($1, 'z', 'running', $2, $3, $4)`,
          [alice.userId, HR.zones, request.started_at_utc, id],
        );
        await c.query(
          `insert into arnold.health_daily (user_id, local_date, source, resting_hr_bpm, hrv_last_night_ms)
         values ($1, $2, 'garmin_personal', 53, 37)`,
          [alice.userId, day],
        );
        await c.query(
          `insert into arnold.health_daily_raw (user_id, local_date, endpoint, payload)
         values ($1, $2, 'daily_sleep', '{"restingHeartRate": 53}')`,
          [alice.userId, day],
        );
      });

      // The search finds what is stored, and the journal never had it.
      const before = await numbersOf(alice.userId);
      const all = new Set([...before.values()].flatMap((s) => [...s]));
      for (const n of [...READINGS, IN_TARGET])
        expect(all, `${n}`).toContain(n);
      for (const table of ["operations", "audit_events"])
        for (const n of [...READINGS, IN_TARGET])
          expect(before.get(table), `${table} ${n}`).not.toContain(n);
      const journal = await asOwner(
        async (c) =>
          (
            await c.query(
              "select changes::text as t from arnold.operations where user_id = $1 and request_id = $2",
              [alice.userId, request.request_id],
            )
          ).rows[0].t as string,
      );
      expect(journal).toContain(BODY_VALUE_NOTE);
      expect(journal).toContain('"timer_s": 3600');

      // The same upload again is still the same run.
      const again = () => runs.saveWatchRun(request, undefined, "UTC");
      expect(await again()).toMatchObject({
        ok: true,
        value: { replayed: true },
      });

      expect(
        (await revoke(alice, tool)).deleted_health_records,
      ).toBeGreaterThan(0);
      for (const [table, seen] of await numbersOf(alice.userId))
        for (const n of [...READINGS, IN_TARGET])
          expect(seen, `${table} still holds ${n}`).not.toContain(n);
      const kept = (await store.read()).runs.find((r) => r.workout_id === id)!;
      expect(kept).toMatchObject({ timer_s: 3_600, rpe: 6 });
      expect(await again()).toMatchObject({
        ok: true,
        value: { replayed: true },
      });

      // Without the consent an older app still sends the readings of the next
      // run: it is saved, they are not.
      allowed = false;
      const next = await runs.execute("plan_run", {
        request_id: randomUUID(),
        timezone: "UTC",
        workout_date_local: day,
        run_type: "base",
        minutes: 45,
        confirm_duplicate: true,
      });
      expect(next.ok, JSON.stringify(next.error)).toBe(true);
      const later = await runs.saveWatchRun(
        {
          ...request,
          request_id: `gr_${randomUUID()}`,
          session_uuid: randomUUID(),
          planned_workout_id: next.result!.run!.workout_id,
          distance_m: 9_100,
        },
        undefined,
        "UTC",
      );
      expect(later, JSON.stringify(later)).toMatchObject({
        ok: true,
        value: { hr_discarded: true },
      });
      for (const [table, seen] of await numbersOf(alice.userId))
        for (const n of [...READINGS, IN_TARGET])
          expect(seen, `${table} holds ${n} without consent`).not.toContain(n);
    },
  );

  it("still recognises a receipt written before the readings were left out", async () => {
    const row = {
      workout_id: "w",
      row_revision: 1,
      timer_s: 60,
      hr_status: "recorded",
      hr_avg_bpm: 139,
      hr_max_bpm: 191,
      hr_zone_seconds: ZONE_S,
      calories_kcal: null,
    };
    expect(receiptRow(withoutBodyValues(row))).toEqual(receiptRow(row));
    expect(receiptRow(row)).toMatchObject({ timer_s: 60, hr_avg_bpm: null });
    // Unknown stays unknown, and a pace target is no reading.
    expect(withoutBodyValues(row)).toMatchObject({ calories_kcal: null });
    const lap = (target_type: string) =>
      withoutBodyValues({ target_type, time_in_target_s: 5 });
    expect(lap("pace")).toMatchObject({ time_in_target_s: 5 });
    for (const target of ["hr_zone", "hr_bpm"])
      expect(lap(target)).toMatchObject({ time_in_target_s: BODY_VALUE_NOTE });
    // An audited field keeps its two sides.
    expect(
      withoutBodyValues({
        changes: { hr_avg_bpm: { before: null, after: 9 } },
      }),
    ).toEqual({
      changes: { hr_avg_bpm: { before: null, after: BODY_VALUE_NOTE } },
    });
  });

  it("knows every body value of the stored tables", async () => {
    const columns = await asOwner(async (c) =>
      (
        await c.query<{ name: string }>(
          `select distinct column_name as name from information_schema.columns
              where table_schema = 'arnold' and table_name in
                (select table_name from information_schema.columns
                  where table_schema = 'arnold' and column_name = 'row_revision')`,
        )
      ).rows.map((r) => r.name),
    );
    expect(columns).toContain("hr_avg_bpm");
    // hr_status says whether there was a reading, not which.
    expect(
      columns.filter(
        (name) =>
          /(^|_)(hr|bpm|kcal|te|hrv|stress|battery|sleep|spo2|vo2max)(_|$)/.test(
            name,
          ) &&
          name !== "hr_status" &&
          !BODY_VALUE_KEYS.has(name),
      ),
    ).toEqual([]);
    expect(
      Object.keys(DAILY_HEALTH_COLUMNS).filter((k) => !BODY_VALUE_KEYS.has(k)),
    ).toEqual(["steps", "distance_m"]);
  });
});

describe("failed watch token checks per address (M037)", () => {
  it("answers 429 after 60 failed checks a minute and lets the address through again later", async () => {
    const alice = await athlete("alice");
    let now = 1_000_000;
    const limiter = new MemoryRateLimiter(() => now);
    const app = express();
    app.use(express.json());
    mountWatchApi(app, { runtime, routes: healthRoutes(runtime), limiter });
    const server = app.listen(0, "127.0.0.1");
    extraServers.push(server);
    await listen(server);
    const url = `http://127.0.0.1:${portOf(server)}/api/watch/v1`;
    const wrong = `arn_w_${"A".repeat(43)}`;

    // A working token does not count towards the limit.
    expect(
      (await watch("GET", "/device", alice.token, undefined, url)).status,
    ).toBe(200);
    for (let i = 0; i < WATCH_RATE_LIMITS.failedAuthPerIpMinute; i++)
      expect(
        (
          await watch(
            "GET",
            "/device",
            i % 2 ? wrong : undefined,
            undefined,
            url,
          )
        ).status,
      ).toBe(401);
    const limited = await watch("GET", "/device", wrong, undefined, url);
    expect(limited.status).toBe(429);
    expect(Number(limited.headers.get("retry-after"))).toBeGreaterThan(0);
    expect(await errorOf(limited)).toMatchObject({
      code: "RATE_LIMITED",
      retryable: true,
    });
    // The address is held before the database is asked, for every token.
    expect(
      (await watch("GET", "/device", alice.token, undefined, url)).status,
    ).toBe(429);

    now += 60_001;
    expect(
      (await watch("GET", "/device", alice.token, undefined, url)).status,
    ).toBe(200);
    expect((await watch("GET", "/device", wrong, undefined, url)).status).toBe(
      401,
    );
  });
});

describe("switch for training offers (W6-04c)", () => {
  const range = ["2026-12-01", "2026-12-05"] as const;
  const insertDay = (userId: string) =>
    asOwner((c) =>
      c.query(
        `insert into arnold.health_daily (user_id, local_date, source, resting_hr_bpm, hrv_status, hrv_last_night_ms, sleep_seconds)
         values ($1, '2026-12-03', 'garmin_personal', 52, 'low', 31, 14400)`,
        [userId],
      ),
    );
  // Offers come from daily values, so only their account can switch them on.
  const daily = new Set<string>();
  beforeEach(() => {
    runtime.options.dailyHealth = {
      covers: (id: string) => daily.has(id),
      keyExpiresOn: () => null,
      onConsentGranted: () => {},
      onOverviewOpened: () => {},
    } as unknown as DailyHealthSync;
  });
  afterEach(() => {
    delete runtime.options.dailyHealth;
  });
  const setHints = (a: Athlete, readiness_hints?: boolean) =>
    a.tool("set_garmin_health_consent", {
      granted: true,
      text_version: HEALTH_CONSENT_DAILY_TEXT_VERSION,
      ...(readiness_hints === undefined ? {} : { readiness_hints }),
    });

  it("stores readiness_hints, reports it and reads daily values only with it on", async () => {
    const alice = await athlete("alice");
    daily.add(alice.userId);
    const read = () => readReadinessData(db, alice.userId, ...range);
    // No consent: nothing.
    expect(await read()).toEqual({ enabled: false, days: [] });

    // Consent without the switch: still nothing, and the switch is off.
    const plain = SetGarminHealthConsentResponseSchema.parse(
      (await setHints(alice)).structuredContent,
    );
    expect(plain.readiness_hints).toBeUndefined();
    await insertDay(alice.userId);
    expect(await read()).toEqual({ enabled: false, days: [] });

    // Switch on: the daily values appear, tier A only.
    const on = SetGarminHealthConsentResponseSchema.parse(
      (await setHints(alice, true)).structuredContent,
    );
    expect(on.readiness_hints).toBe(true);
    const status = ListGarminWatchesSchema.parse(
      (await alice.tool("list_garmin_watches")).structuredContent,
    );
    expect(status.health_consent.readiness_hints).toBe(true);
    expect(await read()).toEqual({
      enabled: true,
      days: [
        {
          local_date: "2026-12-03",
          hrv_status: "low",
          hrv_last_night_ms: 31,
          resting_hr_bpm: 52,
          sleep_seconds: 14400,
        },
      ],
    });

    // An outdated text version of the consent: nothing.
    await asOwner((c) =>
      c.query(
        "update arnold.health_consents set text_version = 'alt' where user_id = $1",
        [alice.userId],
      ),
    );
    expect(await read()).toEqual({ enabled: false, days: [] });

    // A revocation switches it off and deletes the values.
    await setHints(alice, true);
    expect((await read()).enabled).toBe(true);
    await consent(alice, false);
    expect(await read()).toEqual({ enabled: false, days: [] });
  });

  it("asks an account without daily values only for the watch's own values", async () => {
    const bob = await athlete("bob");
    expect((await setHints(bob)).isError).toBe(true);
    const hints = await bob.tool("set_garmin_health_consent", {
      granted: true,
      text_version: HEALTH_CONSENT_TEXT_VERSION,
      readiness_hints: true,
    });
    expect(hints.isError).toBe(true);
    expect((await deviceStatus(bob)).health_consent).toBe(false);
    await consent(bob, true);
    expect((await deviceStatus(bob)).health_consent).toBe(true);
  });

  it("refuses the switch on a revocation", async () => {
    const alice = await athlete("alice");
    const result = await alice.tool("set_garmin_health_consent", {
      granted: false,
      readiness_hints: true,
    });
    expect(result.isError).toBe(true);
  });
});
