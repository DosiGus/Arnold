/**
 * `/mcp` answers both protocol eras: clients of the 2026-07-28 revision call
 * without a handshake, earlier clients keep `initialize`. ChatGPT probed the
 * new way before every call and fell back after a 400, four requests a call.
 */
import { readFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import { afterEach, describe, expect, it } from "vitest";
import {
  Client,
  StreamableHTTPClientTransport,
  type CallToolResult,
} from "@modelcontextprotocol/client";
import {
  createHttpApp,
  mcpModernEnabled,
  mcpTimeoutFrom,
  MCP_LIMITS,
} from "../src/server/http.js";
import type { ArnoldDataSource } from "../src/server/arnold-source.js";
import { planFixtureDataset } from "../src/server/plan/fixture.js";
import { ARNOLD_VERSION } from "../src/server/version.js";

let http: Server | undefined;
let client: Client | undefined;

async function start(env: NodeJS.ProcessEnv = {}) {
  http = createServer(createHttpApp({ planner: "v2", env })).listen(
    0,
    "127.0.0.1",
  );
  await new Promise<void>((resolve) => http!.once("listening", resolve));
  return `http://127.0.0.1:${(http.address() as { port: number }).port}`;
}

/** A client whose requests are recorded as "method status". */
async function connect(base: string, mode: "legacy" | "auto") {
  const seen: string[] = [];
  const recording: typeof fetch = async (input, init) => {
    const response = await fetch(input, init);
    let method = "";
    try {
      method = (JSON.parse(String(init?.body)) as { method: string }).method;
    } catch {
      // A request without a JSON body (GET, DELETE).
    }
    // Only the POSTs count; the optional GET stream is not a round trip.
    if (init?.method === "POST") seen.push(`${method} ${response.status}`);
    return response;
  };
  client = new Client(
    { name: "era-test", version: "1" },
    { versionNegotiation: { mode } },
  );
  await client.connect(
    new StreamableHTTPClientTransport(new URL(`${base}/mcp`), {
      fetch: recording,
    }),
  );
  return seen;
}

afterEach(async () => {
  await client?.close().catch(() => {});
  client = undefined;
  await new Promise<void>((resolve) => {
    if (!http) return resolve();
    http.close(() => resolve());
    http.closeAllConnections();
  });
  http = undefined;
});

describe("protocol eras on /mcp", () => {
  it("serves a 2026-07-28 client without handshake and without a refusal", async () => {
    const seen = await connect(await start(), "auto");
    const result = (await client!.callTool({
      name: "get_training_plan",
      arguments: {},
    })) as CallToolResult;
    expect(result.isError).toBeFalsy();
    expect(result.structuredContent).toBeDefined();
    expect(client!.getNegotiatedProtocolVersion()).toBe("2026-07-28");
    expect(seen).toEqual(["server/discover 200", "tools/call 200"]);
    expect((await client!.listTools()).tools.length).toBeGreaterThan(50);
  });

  it("keeps the handshake for earlier clients", async () => {
    const seen = await connect(await start(), "legacy");
    const result = (await client!.callTool({
      name: "get_training_plan",
      arguments: {},
    })) as CallToolResult;
    expect(result.isError).toBeFalsy();
    expect(seen).toEqual([
      "initialize 200",
      "notifications/initialized 202",
      "tools/call 200",
    ]);
  });

  it("falls back to the handshake when the new way is switched off", async () => {
    const seen = await connect(
      await start({ ARNOLD_MCP_MODERN: "off" }),
      "auto",
    );
    expect(seen[0]).toBe("server/discover 400");
    expect(seen.slice(1)).toEqual([
      "initialize 200",
      "notifications/initialized 202",
    ]);
    const result = (await client!.callTool({
      name: "get_training_plan",
      arguments: {},
    })) as CallToolResult;
    expect(result.isError).toBeFalsy();
  });

  it("answers a subscription stream at once instead of holding the request open", async () => {
    const base = await start();
    const response = await fetch(`${base}/mcp`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        accept: "application/json, text/event-stream",
        "mcp-protocol-version": "2026-07-28",
        "mcp-method": "subscriptions/listen",
      },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 7,
        method: "subscriptions/listen",
        params: {
          _meta: {
            "io.modelcontextprotocol/protocolVersion": "2026-07-28",
            "io.modelcontextprotocol/clientInfo": { name: "t", version: "1" },
            "io.modelcontextprotocol/clientCapabilities": {},
          },
        },
      }),
      signal: AbortSignal.timeout(5000),
    });
    const body = (await response.json()) as { id: number; error: unknown };
    expect(body.id).toBe(7);
    expect(body.error).toMatchObject({ code: -32601 });
  });
});

describe("the time limit on /mcp", () => {
  it("answers in time, survives the late answer and serves the next call", async () => {
    let slow = true;
    const source: ArnoldDataSource = {
      synthetic: true,
      label: "slow",
      description: "slow",
      load: async () => {
        if (slow) await new Promise((r) => setTimeout(r, 1_400));
        return { dataset: planFixtureDataset() } as never;
      },
    };
    http = createServer(
      createHttpApp({
        arnoldSource: source,
        env: { MCP_TIMEOUT_MS: "1000" },
      }),
    ).listen(0, "127.0.0.1");
    await new Promise<void>((resolve) => http!.once("listening", resolve));
    const unhandled: unknown[] = [];
    const note = (e: unknown) => unhandled.push(e);
    process.on("unhandledRejection", note);
    const call = () =>
      fetch(
        `http://127.0.0.1:${(http!.address() as { port: number }).port}/mcp`,
        {
          method: "POST",
          headers: {
            "content-type": "application/json",
            accept: "application/json, text/event-stream",
          },
          body: JSON.stringify({
            jsonrpc: "2.0",
            id: 3,
            method: "tools/call",
            params: { name: "get_next_workout", arguments: {} },
          }),
        },
      );
    const late = await call();
    expect(late.status).toBe(504);
    expect(await late.json()).toMatchObject({ id: 3, error: { code: -32001 } });
    await new Promise((r) => setTimeout(r, 800));
    slow = false;
    const next = await call();
    expect(next.status).toBe(200);
    expect(await next.text()).toContain("exercises");
    process.off("unhandledRejection", note);
    expect(unhandled).toEqual([]);
  });
});

describe("settings of /mcp", () => {
  it("reads the switch and the time limit strictly", () => {
    expect(mcpModernEnabled({})).toBe(true);
    expect(mcpModernEnabled({ ARNOLD_MCP_MODERN: "on" })).toBe(true);
    expect(mcpModernEnabled({ ARNOLD_MCP_MODERN: "off" })).toBe(false);
    expect(() => mcpModernEnabled({ ARNOLD_MCP_MODERN: "nein" })).toThrow();
    expect(mcpTimeoutFrom({})).toBe(MCP_LIMITS.timeoutMs);
    expect(mcpTimeoutFrom({ MCP_TIMEOUT_MS: "20000" })).toBe(20000);
    for (const bad of ["0", "12", "abc", "9999999"])
      expect(() => mcpTimeoutFrom({ MCP_TIMEOUT_MS: bad }), bad).toThrow();
  });

  it("reports one version: package.json, plugin and /health agree", async () => {
    const read = (file: string) =>
      (JSON.parse(readFileSync(file, "utf8")) as { version: string }).version;
    expect(ARNOLD_VERSION).toBe(read("package.json"));
    expect(read("plugins/arnold/plugin.json")).toBe(ARNOLD_VERSION);
    const health = (await (await fetch(`${await start()}/health`)).json()) as {
      version: string;
    };
    expect(health.version).toBe(ARNOLD_VERSION);
  });
});
