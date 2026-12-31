/**
 * Upper limits for what Arnold sends to ChatGPT and for the database work one
 * call costs, on the production path: real HTTP, real MCP, token check, real
 * Postgres, planner v2. The model reads `structuredContent` and `content` of
 * every answer, so their size is latency; every query is one network round
 * trip in production. A change that breaks a limit must say why.
 */
import { BODY_CONSENT } from "./helpers/health-notice";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createServer, type Server } from "node:http";
import { randomUUID } from "node:crypto";
import {
  Client,
  StreamableHTTPClientTransport,
  type CallToolResult,
} from "@modelcontextprotocol/client";
import { createHttpApp, MCP_LIMITS } from "../src/server/http.js";
import { buildAuthSurface } from "../src/server/auth/router.js";
import { loadAuthConfig } from "../src/server/auth/config.js";
import { fetchAuthorizationServerMetadata } from "../src/server/auth/discovery.js";
import { PostgresIdentityRepository } from "../src/server/db/identity.js";
import { DatabaseArnoldRuntime } from "../src/server/db/runtime.js";
import type { Database } from "../src/server/db/database.js";
import { HEALTH_NOTICE_TEXT_VERSION } from "../src/shared/health-notice.js";
import {
  jwksDocument,
  makeRsaKey,
  signJwt,
  validClaims,
} from "./fixtures/arnold-auth.js";
import { asCard } from "./fixtures/card-view.js";
import { appDatabase } from "./fixtures/arnold-db.js";

const key = makeRsaKey("budget-issuer");
const scopes = "arnold.read arnold.write arnold.plan arnold.account";
let issuerHttp: Server, issuer: string;
let http: Server, base: string;
let db: Database;
let client: Client;
const subject = `budget-${randomUUID()}`;
const tokenFor = (sub: string) =>
  signJwt(
    key,
    validClaims({ iss: issuer, aud: `${base}/mcp`, sub, scope: scopes }),
  );
let queries = 0;

const bytes = (value: unknown) =>
  Buffer.byteLength(JSON.stringify(value ?? null));
const listen = (server: Server) =>
  new Promise<void>((resolve, reject) => {
    server.once("listening", resolve);
    server.once("error", reject);
  });
const portOf = (server: Server) => (server.address() as { port: number }).port;

/** Counts every statement the server sends, transactions included. */
function countQueries(database: Database) {
  database.pool.on("connect", (client) => {
    const query = client.query.bind(client) as (...a: unknown[]) => unknown;
    (client as unknown as { query: unknown }).query = (...a: unknown[]) => {
      queries++;
      return query(...a);
    };
  });
}

async function call(name: string, args: Record<string, unknown> = {}) {
  const before = queries;
  const result = (await client.callTool({
    name,
    arguments: args,
  })) as CallToolResult;
  return {
    result,
    queries: queries - before,
    model: bytes(result.structuredContent) + bytes(result.content),
  };
}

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
  countQueries(db);
  const probe = createServer().listen(0, "127.0.0.1");
  await listen(probe);
  base = `http://127.0.0.1:${portOf(probe)}`;
  await new Promise<void>((resolve) => probe.close(() => resolve()));
  const config = loadAuthConfig({
    ARNOLD_ENV: "development",
    AUTH_MODE: "oidc",
    ARNOLD_PUBLIC_BASE_URL: base,
    AUTH_ISSUER: issuer,
    AUTH_JWKS_URI: `${issuer}jwks`,
    IDENTITY_STORE: "postgres",
    DATABASE_URL: "postgres://injected",
  });
  const identities = new PostgresIdentityRepository(db);
  const auth = buildAuthSurface({
    config,
    repository: identities,
    authorizationServerMetadata: await fetchAuthorizationServerMetadata({
      issuer,
    }),
  });
  const runtime = new DatabaseArnoldRuntime({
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
  client = new Client({ name: "budget", version: "1" });
  await client.connect(
    new StreamableHTTPClientTransport(new URL(`${base}/mcp`), {
      requestInit: {
        headers: {
          authorization: `Bearer ${signJwt(key, validClaims({ iss: issuer, aud: `${base}/mcp`, sub: subject, scope: scopes }))}`,
        },
      },
    }),
  );
}, 60_000);

afterAll(async () => {
  await client?.close();
  await new Promise<void>((resolve) => {
    http?.close(() => resolve());
    http?.closeAllConnections();
  });
  await new Promise<void>((resolve) => issuerHttp.close(() => resolve()));
  await db.close();
});

const PROFILE = {
  path: "arnold_plan",
  person: {
    health_notice: {
      acknowledge: true,
      text_version: HEALTH_NOTICE_TEXT_VERSION,
      adult_confirmed: true,
    },
    sex: "male",
    body_weight_kg: 80,
    age_years: 30,
  },
  training: {
    modules: {
      strength: true,
      running: true,
      mobility: false,
      morning_routine: false,
    },
    primary_goal: "muscle_gain",
    training_days: ["mon", "wed", "fri"],
    session_minutes: 90,
    places: ["gym"],
    strength_background: { recent: "regular", years: "gt3", pause: "none" },
    run_placement: "split",
    run: {
      aims: ["fitness"],
      weekdays: ["tue", "sat"],
      background: { recent: "gt10", years: "1to3" },
    },
  },
};

/** The whole tool list, once per conversation: names, texts and schemas. */
const TOOL_LIST_MAX_BYTES = 250_000;

/**
 * What the model may read of one answer (bytes) and what one call may cost
 * (statements, transactions included). Measured, plus some room.
 */
const BUDGET: Record<string, { bytes: number; queries: number }> = {
  "refused before the setup": { bytes: 1_000, queries: 5 },
  show_arnold_onboarding: { bytes: 9_000, queries: 17 },
  update_onboarding_profile: { bytes: 9_000, queries: 12 },
  get_onboarding_state: { bytes: 9_000, queries: 5 },
  build_onboarding_plan: { bytes: 4_000, queries: 80 },
  "get_onboarding_state with a draft": { bytes: 36_000, queries: 8 },
  confirm_onboarding_plan: { bytes: 32_000, queries: 90 },
  finish_arnold_setup: { bytes: 32_000, queries: 9 },
  // On a strength day (the profile trains mon, wed, fri) the overview and the
  // next workout also read the consent to readiness hints, in a transaction of
  // its own (3 statements).
  show_arnold_dashboard: { bytes: 12_000, queries: 16 },
  get_arnold_dashboard: { bytes: 12_000, queries: 16 },
  get_next_workout: { bytes: 36_000, queries: 10 },
  get_training_plan: { bytes: 18_000, queries: 5 },
  get_plan_editor_context: { bytes: 65_000, queries: 12 },
  get_plan_card: { bytes: 23_000, queries: 8 },
  get_run_week: { bytes: 5_000, queries: 8 },
};

describe("what one call costs", () => {
  it("keeps the tool list small", async () => {
    const list = await client.listTools();
    expect(bytes(list)).toBeLessThan(TOOL_LIST_MAX_BYTES);
    // Whole contracts here once made the list 1.7 MB.
    for (const tool of list.tools)
      expect(bytes(tool.outputSchema), tool.name).toBeLessThan(3_000);
  });

  it("stays within its budget from the setup to the first training", async () => {
    const used = new Set<string>();
    const within = async (
      budget: string,
      name: string,
      args: Record<string, unknown> = {},
      refused = false,
    ) => {
      const m = await call(name, args);
      used.add(budget);
      expect(!!m.result.isError, JSON.stringify(m.result.content)).toBe(
        refused,
      );
      expect(m.model, `${budget}: bytes`).toBeLessThanOrEqual(
        BUDGET[budget]!.bytes,
      );
      expect(m.queries, `${budget}: queries`).toBeLessThanOrEqual(
        BUDGET[budget]!.queries,
      );
      return m.result;
    };
    const id = () => ({ request_id: randomUUID() });
    const tz = { timezone: "Europe/Berlin" };
    await within("refused before the setup", "show_arnold_dashboard", {}, true);
    await within("show_arnold_onboarding", "show_arnold_onboarding");
    const consent = await call("set_body_data_consent", {
      ...id(),
      ...BODY_CONSENT,
    });
    expect(consent.result.isError).toBeFalsy();
    await within("update_onboarding_profile", "update_onboarding_profile", {
      ...id(),
      profile: PROFILE,
    });
    await within("get_onboarding_state", "get_onboarding_state");
    const built = await within(
      "build_onboarding_plan",
      "build_onboarding_plan",
      id(),
    );
    await within("get_onboarding_state with a draft", "get_onboarding_state");
    const plan = (
      built._meta?.arnold as {
        onboarding_view: {
          state: { plan: { plan_version_id: string; row_revision: number } };
        };
      }
    ).onboarding_view.state.plan;
    await within("confirm_onboarding_plan", "confirm_onboarding_plan", {
      ...id(),
      confirmation: {
        plan_version_id: plan.plan_version_id,
        row_revision: plan.row_revision,
        confirmed: true,
      },
    });
    await within("finish_arnold_setup", "finish_arnold_setup", id());
    await within("show_arnold_dashboard", "show_arnold_dashboard", tz);
    await within("get_arnold_dashboard", "get_arnold_dashboard", tz);
    const workout = await within("get_next_workout", "get_next_workout");
    await within("get_training_plan", "get_training_plan");
    await within("get_plan_editor_context", "get_plan_editor_context");
    await within("get_plan_card", "get_plan_card");
    await within("get_run_week", "get_run_week", tz);
    expect([...used].sort()).toEqual(Object.keys(BUDGET).sort());

    // The model can name every exercise of the plan; the card gets them all.
    const seen = workout.structuredContent as {
      exercises: { exercise_id: string }[];
      plan_items: { exercise_id: string }[];
    };
    const named = new Set(seen.exercises.map((e) => e.exercise_id));
    for (const item of seen.plan_items)
      expect(named.has(item.exercise_id), item.exercise_id).toBe(true);
    const whole = asCard(workout).structuredContent as {
      exercises: unknown[];
      plans: { week_scaffold?: unknown }[];
    };
    expect(whole.exercises.length).toBeGreaterThan(300);
    expect(whole.plans[0]!.week_scaffold).toBeDefined();
  }, 120_000);
});

describe("the rate limit on /mcp", () => {
  it("stops one looping account and leaves the others alone", async () => {
    const ping = (token: string) =>
      fetch(`${base}/mcp`, {
        method: "POST",
        headers: {
          authorization: `Bearer ${token}`,
          "content-type": "application/json",
          accept: "application/json, text/event-stream",
        },
        body: JSON.stringify({ jsonrpc: "2.0", id: 7, method: "ping" }),
      });
    const looping = tokenFor(`loop-${randomUUID()}`);
    const statuses: number[] = [];
    for (let i = 0; i < MCP_LIMITS.requestsPerAccountMinute; i += 50)
      statuses.push(
        ...(await Promise.all(
          Array.from({ length: 50 }, async () => {
            const res = await ping(looping);
            await res.arrayBuffer();
            return res.status;
          }),
        )),
      );
    expect(new Set(statuses)).toEqual(new Set([200]));
    const refused = await ping(looping);
    expect(refused.status).toBe(429);
    expect(Number(refused.headers.get("retry-after"))).toBeGreaterThan(0);
    expect(await refused.json()).toMatchObject({
      id: 7,
      error: { code: -32000 },
    });
    // Same address, another account.
    expect((await ping(tokenFor(`calm-${randomUUID()}`))).status).toBe(200);
  }, 60_000);
});
