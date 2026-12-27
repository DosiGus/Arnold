/**
 * The copy of a user's own data and the deletion of the account with its
 * login: real HTTP, real MCP, real tokens and the real Postgres. The login
 * provider is a stand-in; all data is invented.
 */
import { createServer, type Server } from "node:http";
import { createHash, randomUUID } from "node:crypto";
import {
  Client,
  StreamableHTTPClientTransport,
  type CallToolResult,
} from "@modelcontextprotocol/client";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import {
  EXPORT_FORMAT,
  EXPORT_LINK_TTL_MS,
  EXPORT_LINK_USES,
  EXPORT_SECRET_PATHS,
  EXPORT_UNREADABLE_TABLES,
} from "../src/server/account/export";
import { LoginRemovalError } from "../src/server/account/login-removal";
import { loadAuthConfig } from "../src/server/auth/config";
import { buildAuthSurface } from "../src/server/auth/router";
import type { Database } from "../src/server/db/database";
import { PostgresIdentityRepository } from "../src/server/db/identity";
import { DatabaseArnoldRuntime } from "../src/server/db/runtime";
import { createHttpApp } from "../src/server/http";
import {
  DataExportPublicSchema,
  STORED_DATA_TABLES,
} from "../src/shared/account-contract";
import {
  dataExportLink,
  deleteConfirmation,
} from "../src/views/model/settings";
import {
  jwksDocument,
  makeRsaKey,
  signJwt,
  validClaims,
} from "./fixtures/arnold-auth";
import { appDatabase, asOwner } from "./fixtures/arnold-db";

const key = makeRsaKey("copy-issuer");
const portOf = (server: Server) => (server.address() as { port: number }).port;
const listening = (server: Server) =>
  new Promise<void>((resolve) => server.once("listening", resolve));
const closed = (server: Server) =>
  new Promise<void>((resolve) => {
    server.close(() => resolve());
    server.closeAllConnections();
  });

let issuerHttp: Server, issuer: string, db: Database;
const cleanups: (() => Promise<unknown>)[] = [];

beforeAll(async () => {
  issuerHttp = createServer((_req, res) => {
    res.setHeader("content-type", "application/json");
    res.end(JSON.stringify(jwksDocument(key)));
  }).listen(0, "127.0.0.1");
  await listening(issuerHttp);
  issuer = `http://127.0.0.1:${portOf(issuerHttp)}/`;
  db = appDatabase(10);
});
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});
afterAll(async () => {
  await closed(issuerHttp);
  await db.close();
});

/** Arnold on a free port; `removeLogin` stands in for the login provider. */
async function arnold(removeLogin?: (subject: string) => Promise<void>) {
  const http = createServer().listen(0, "127.0.0.1");
  await listening(http);
  cleanups.push(() => closed(http));
  const base = `http://127.0.0.1:${portOf(http)}`;
  const identities = new PostgresIdentityRepository(db);
  const auth = buildAuthSurface({
    config: loadAuthConfig({
      AUTH_MODE: "oidc",
      ARNOLD_PUBLIC_BASE_URL: base,
      AUTH_ISSUER: issuer,
      AUTH_JWKS_URI: `${issuer}jwks`,
    }),
    repository: identities,
    authorizationServerMetadata: {
      issuer,
      authorization_endpoint: `${issuer}authorize`,
      token_endpoint: `${issuer}token`,
      response_types_supported: ["code"],
    },
    ...(removeLogin ? { loginRemoval: { remove: removeLogin } } : {}),
  });
  const clock = { now: Date.now() };
  const runtime = new DatabaseArnoldRuntime({
    db,
    auth,
    identities,
    retentionDays: 30,
    now: () => clock.now,
  });
  http.on(
    "request",
    createHttpApp({
      env: { ARNOLD_PUBLIC_BASE_URL: base },
      auth,
      database: runtime,
    }),
  );
  const person = (name: string) => {
    const subject = `user_${name}${randomUUID().replaceAll("-", "")}`;
    const token = signJwt(
      key,
      validClaims({
        iss: issuer,
        aud: `${base}/mcp`,
        sub: subject,
        scope: "arnold.read arnold.write arnold.plan arnold.account",
      }),
    );
    let client: Client | undefined;
    return {
      subject,
      token,
      userId: async () =>
        (await identities.find(issuer, subject))?.user.user_id,
      async tool(tool: string, args: Record<string, unknown> = {}) {
        if (!client) {
          client = new Client({ name: "copy-test", version: "1" });
          await client.connect(
            new StreamableHTTPClientTransport(new URL(`${base}/mcp`), {
              requestInit: { headers: { authorization: `Bearer ${token}` } },
            }),
          );
          const open = client;
          cleanups.push(() => open.close());
        }
        return (await client.callTool({
          name: tool,
          arguments: args,
        })) as CallToolResult;
      },
    };
  };
  const download = (code: string, headers: Record<string, string> = {}) =>
    fetch(`${base}/datenkopie`, {
      method: "POST",
      headers,
      body: new URLSearchParams({ code }),
    });
  return { base, clock, person, download, runtime };
}
type Person = ReturnType<Awaited<ReturnType<typeof arnold>>["person"]>;

const arnoldMeta = (result: CallToolResult) =>
  (result._meta as { arnold: Record<string, unknown> }).arnold;

async function linkOf(person: Person) {
  const result = await person.tool("export_arnold_data");
  expect(result.isError, JSON.stringify(result.content)).toBeFalsy();
  const link = dataExportLink(arnoldMeta(result))!;
  const code = new URL(link.url).searchParams.get("code")!;
  return { result, link, code };
}

/** Invented rows with a marker in tables of every kind. */
async function seed(person: Person, marker: string) {
  await person.tool("show_arnold_onboarding");
  const userId = (await person.userId())!;
  const device = `wdv_${randomUUID()}`;
  await asOwner(async (c) => {
    const at = "2026-11-02T10:00:00.000Z";
    await c.query(
      `insert into arnold.workouts (user_id, workout_id, workout_date_local, timezone, status, source, notes, created_at_utc, updated_at_utc, row_revision)
       select $1, 'w' || n, '2026-11-02', 'Europe/Berlin', 'completed', 'chat', $2 || n, $3, $3, 1 from generate_series(1, 450) n`,
      [userId, `${marker} "Notiz" ä\n`, at],
    );
    await c.query(
      `insert into arnold.watch_devices (user_id, device_id, token_hash, label, timezone) values ($1, $2, $3, $4, 'Europe/Berlin')`,
      [userId, device, createHash("sha256").update(marker).digest(), marker],
    );
    await c.query(
      `insert into arnold.health_consents (user_id, scope, text_version, granted_at) values ($1, 'garmin_health', $2, now())`,
      [userId, marker],
    );
    await c.query(
      `insert into arnold.health_daily (user_id, local_date, source, resting_hr_bpm) values ($1, '2026-11-02', 'garmin_personal', 51)`,
      [userId],
    );
  });
  return { userId, device };
}

const ALL_TABLES = Object.values(STORED_DATA_TABLES).flat();
const countOf = (userId: string, table: string) =>
  asOwner(
    async (c) =>
      (
        await c.query<{ n: number }>(
          `select count(*)::int as n from arnold.${table} where user_id = $1`,
          [userId],
        )
      ).rows[0]!.n,
  );

type Copy = {
  format: string;
  nutzerkennung: string;
  daten: Record<
    string,
    { bezeichnung: string; tabellen: Record<string, Record<string, unknown>[]> }
  >;
};

describe("copy of the own data", () => {
  it("holds every row of the caller, nobody else's and no check values", async () => {
    const { person, download } = await arnold();
    const alice = person("alice");
    const bob = person("bob");
    const a = await seed(alice, "MARKE-ALICE");
    await seed(bob, "MARKE-BOB");

    const { result, link, code } = await linkOf(alice);
    // The model learns that there is a link, never the link.
    DataExportPublicSchema.parse(result.structuredContent);
    expect(
      JSON.stringify([result.structuredContent, result.content]),
    ).not.toContain(code);

    const page = await fetch(link.url);
    expect(page.status).toBe(200);
    const html = await page.text();
    expect(html).toContain('method="post"');
    expect(html).not.toContain("MARKE-ALICE");
    expect(page.headers.get("cache-control")).toBe("no-store");
    expect(page.headers.get("content-security-policy")).toContain(
      "default-src 'none'",
    );

    const file = await download(code);
    expect(file.status).toBe(200);
    expect(file.headers.get("content-encoding")).toBe("gzip");
    expect(file.headers.get("cache-control")).toBe("no-store");
    expect(file.headers.get("content-disposition")).toMatch(
      /^attachment; filename="arnold-datenkopie-\d{4}-\d{2}-\d{2}\.json"$/,
    );
    const text = await file.text();
    const copy = JSON.parse(text) as Copy;
    expect(copy.format).toBe(EXPORT_FORMAT);
    expect(copy.nutzerkennung).toBe(a.userId);
    expect(Object.keys(copy.daten).sort()).toEqual(
      Object.keys(STORED_DATA_TABLES).sort(),
    );
    const tables = Object.assign(
      {},
      ...Object.values(copy.daten).map((d) => d.tabellen),
    ) as Record<string, Record<string, unknown>[]>;
    expect(Object.keys(tables).sort()).toEqual(
      ALL_TABLES.filter((t) => !EXPORT_UNREADABLE_TABLES.includes(t)).sort(),
    );
    for (const [table, rows] of Object.entries(tables))
      expect(rows.length, table).toBe(await countOf(a.userId, table));
    // More rows than one batch, in the order they were written.
    expect(tables.workouts!.map((w) => w.workout_id)).toEqual(
      Array.from({ length: 450 }, (_, i) => `w${i + 1}`),
    );
    expect(tables.workouts![0]!.notes).toBe('MARKE-ALICE "Notiz" ä\n1');
    expect(tables.identity_connections![0]!.subject).toBe(alice.subject);
    expect(tables.health_daily![0]).toMatchObject({
      resting_hr_bpm: 51,
      steps: null,
    });
    expect(text).not.toContain("MARKE-BOB");
    expect(text).not.toContain(bob.subject);
    expect(text).not.toMatch(/token_hash|token_fingerprint/);
    expect(tables.onboarding_sessions).toHaveLength(1);

    const plain = await download(code, { "accept-encoding": "identity" });
    expect(plain.headers.get("content-encoding")).toBeNull();
    expect(((await plain.json()) as Copy).nutzerkennung).toBe(a.userId);
  });

  it("knows every column that holds the check value of a credential", async () => {
    const columns = await asOwner(
      async (c) =>
        (
          await c.query<{ t: string; c: string }>(
            `select table_name as t, column_name as c from information_schema.columns
              where table_schema = 'arnold' and column_name ~ 'hash|secret|token|password'
                and table_name = any($1::text[])`,
            [ALL_TABLES.filter((t) => !EXPORT_UNREADABLE_TABLES.includes(t))],
          )
        ).rows,
    );
    for (const { t, c } of columns)
      expect(
        (EXPORT_SECRET_PATHS[t] ?? []).map((path) => path.join(".")),
        `${t}.${c}`,
      ).toContain(c);
    expect(columns.length).toBeGreaterThan(0);
  });

  it("ends a link after its time, its uses, a newer link and refuses guesses", async () => {
    const { base, clock, person, download } = await arnold();
    const alice = person("alice");
    const first = (await linkOf(alice)).code;
    const second = (await linkOf(alice)).code;
    expect((await download(first)).status).toBe(404);
    for (let i = 0; i < EXPORT_LINK_USES; i++)
      expect((await download(second)).status).toBe(200);
    expect((await download(second)).status).toBe(404);

    const third = (await linkOf(alice)).code;
    clock.now += EXPORT_LINK_TTL_MS;
    expect((await download(third)).status).toBe(404);
    for (const guess of ["", "x".repeat(43), '"><script>alert(1)</script>']) {
      expect((await download(guess)).status).toBe(404);
      const page = await fetch(
        `${base}/datenkopie?code=${encodeURIComponent(guess)}`,
      );
      expect(page.status).toBe(404);
      expect(await page.text()).not.toContain("<script");
    }
    // Another site cannot trigger the download.
    const fourth = (await linkOf(alice)).code;
    expect(
      (await download(fourth, { origin: "https://evil.example" })).status,
    ).toBe(403);
  });
});

describe("deleting the account with its login", () => {
  const confirmOf = async (person: Person) =>
    deleteConfirmation(arnoldMeta(await person.tool("delete_arnold_account")))!;

  it("deletes rows and login, ends watch and link, and refuses the old token", async () => {
    const removed: string[] = [];
    const { base, person, download } = await arnold(async (subject) => {
      removed.push(subject);
    });
    const alice = person("alice");
    const bob = person("bob");
    const a = await seed(alice, `A-${randomUUID()}`);
    const b = await seed(bob, `B-${randomUUID()}`);
    const { code } = await linkOf(alice);
    const health = (await (await fetch(`${base}/health`)).json()) as object;
    expect(health).toMatchObject({ login_deletion: "on" });

    const confirm = await confirmOf(alice);
    expect(confirm.summary.login_remains).toBeUndefined();
    expect(removed).toEqual([]);
    const done = await alice.tool("delete_arnold_account", {
      confirmation_token: confirm.confirmation_token,
    });
    expect(done.structuredContent).toEqual({ stage: "deleted" });
    expect(removed).toEqual([alice.subject]);
    for (const table of ALL_TABLES)
      expect(await countOf(a.userId, table), table).toBe(0);
    expect((await download(code)).status).toBe(404);

    // The token is still valid for a while: no new empty account from it.
    const refused = await fetch(`${base}/mcp`, {
      method: "POST",
      headers: {
        authorization: `Bearer ${alice.token}`,
        "content-type": "application/json",
        accept: "application/json, text/event-stream",
      },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }),
    });
    expect(refused.status).toBe(401);
    expect(refused.headers.get("www-authenticate")).toContain("Bearer");
    expect(await alice.userId()).toBeUndefined();

    expect(await countOf(b.userId, "workouts")).toBe(450);
    expect((await bob.tool("get_arnold_stored_data")).isError).toBeFalsy();
  });

  it("deletes nothing when the provider refuses, and works on the next try", async () => {
    let refuse = true;
    const { person } = await arnold(async () => {
      if (refuse) throw new LoginRemovalError("unreachable");
    });
    const alice = person("alice");
    const { userId } = await seed(alice, "A");
    const failed = await alice.tool("delete_arnold_account", {
      confirmation_token: (await confirmOf(alice)).confirmation_token,
    });
    expect(failed.isError).toBe(true);
    expect(arnoldMeta(failed)).toMatchObject({
      code: "LOGIN_REMOVAL_FAILED",
      recovery: "start_over",
    });
    expect(JSON.stringify(failed.content)).toContain("nichts gelöscht");
    expect(await countOf(userId, "workouts")).toBe(450);
    expect(await countOf(userId, "watch_devices")).toBe(1);

    refuse = false;
    const done = await alice.tool("delete_arnold_account", {
      confirmation_token: (await confirmOf(alice)).confirmation_token,
    });
    expect(done.structuredContent).toEqual({ stage: "deleted" });
    expect(await countOf(userId, "users")).toBe(0);
  });

  it("says that the login stays when no provider key is configured", async () => {
    const { base, person } = await arnold();
    const alice = person("alice");
    const first = await alice.tool("delete_arnold_account");
    expect(deleteConfirmation(arnoldMeta(first))!.summary.login_remains).toBe(
      true,
    );
    expect(JSON.stringify(first.content)).toContain("WorkOS bleibt");
    const health = (await (await fetch(`${base}/health`)).json()) as object;
    expect(health).toMatchObject({ login_deletion: "off" });
  });
});
