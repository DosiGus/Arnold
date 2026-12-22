import type { PlannerRoute } from "./planner-config.js";
import { logProtocolStep, logServerError } from "./tool-log.js";
import { writeModeFromEnv } from "./workout/fixture.js";
import { createFixtureOnboarding } from "./onboarding/fixture.js";
import { demoPreviewDataset } from "./plan/demo-history.js";
import { localDayOf } from "./reference-day.js";
import type { WorkoutLoggingService } from "./workout/service.js";
import type { RunService } from "./run/service.js";
import type { MobilityService } from "./mobility/service.js";
import type { TrainingPlanService } from "./plan/service.js";
import type { OnboardingService } from "./onboarding/service.js";
import { createMcpExpressApp } from "@modelcontextprotocol/express";
import {
  NodeStreamableHTTPServerTransport,
  toNodeHandler,
  toWebRequest,
} from "@modelcontextprotocol/node";
import {
  createMcpHandler,
  isLegacyRequest,
  type McpServer,
} from "@modelcontextprotocol/server";
import { AsyncLocalStorage } from "node:async_hooks";
import type { NextFunction, Request, Response } from "express";
import { resolve } from "node:path";
import { ARNOLD_UI_CONTRACT } from "../shared/arnold-view.js";
import { createArnoldMcpServer } from "./mcp-arnold.js";
import type { ArnoldDataSource } from "./arnold-source.js";
import { requireSafeArnoldBinding } from "./storage-config.js";
import { loadAuthConfig } from "./auth/config.js";
import { buildAuthSurface, type AuthSurface } from "./auth/router.js";
import { ArnoldAuthError } from "./auth/errors.js";
import type { DatabaseArnoldRuntime } from "./db/runtime.js";
import { registerAccountTools } from "./account/mcp-account.js";
import { registerWatchTools } from "./mcp-watch.js";
import {
  dashboardResourceUri,
  uiDomain,
  type PreviewUi,
} from "./ui-resource.js";
import { withArnoldContext } from "./auth/guarded-server.js";
import { FixtureSandboxes } from "./fixture-sandboxes.js";
import { demoHealthDays } from "./health/demo.js";
import { MemoryRateLimiter, mountWatchApi } from "./watch/router.js";
import { withRequestReads } from "./db/request-reads.js";
import { ARNOLD_VERSION } from "./version.js";

export interface ServerOptions {
  env?: NodeJS.ProcessEnv;
  /** Signed-in users with their data in Postgres (`arnold_database`). */
  database?: DatabaseArnoldRuntime;
  previewUi?: PreviewUi;
  /**
   * The way the server plans (ARNOLD_PLANNER_V2, read once at start). With a
   * database runtime it must match the runtime's own value; the synthetic
   * profile builds its fixtures with it and uses v1 when it is omitted.
   */
  planner?: PlannerRoute;
  /** A fixed read-only source; for tests. */
  arnoldSource?: ArnoldDataSource;
  workoutRuntime?: {
    source: ArnoldDataSource;
    service: WorkoutLoggingService;
    runs?: RunService;
    mobility?: MobilityService;
    /** Task 005 plan management over the same source; omitted leaves plans read-only. */
    plans?: TrainingPlanService;
    /** Task 006 onboarding over the same source; omitted publishes no onboarding. */
    onboarding?: OnboardingService;
    actorContext?: (request: Request) => Promise<unknown>;
  };
  root?: string;
  allowedOrigins?: string[];
  allowedHosts?: string[];
  host?: string;
  /**
   * Task 007 identity surface. Built from the environment when omitted, which
   * in development means `AUTH_MODE=open` — no bearer validation and no
   * protected-resource advertisement, which is what the synthetic and
   * read-only profiles run with.
   */
  auth?: AuthSurface;
}
/**
 * With nothing configured the server runs the synthetic fixture profile:
 * invented data in memory, every tool available, no account involved.
 * Any explicit `STORAGE_MODE` or injected runtime is left exactly as given.
 */
function withDefaultProfile(options: ServerOptions): NodeJS.ProcessEnv {
  const env = options.env ?? process.env;
  if (
    env.STORAGE_MODE !== undefined ||
    env.ARNOLD_WRITE_MODE !== undefined ||
    options.database ||
    options.arnoldSource ||
    options.workoutRuntime
  )
    return env;
  return {
    ...env,
    STORAGE_MODE: "arnold_fixture",
    ARNOLD_WRITE_MODE: "fixture",
  };
}
/**
 * How many reverse proxies in front of Arnold may set `X-Forwarded-*`.
 *
 * Behind a TLS-terminating platform (Cloud Run, a load balancer) the request
 * reaches Node as plain HTTP, so without this the same-origin check below
 * compares `https://…` from the browser against `http://…` and refuses the
 * server's own preview. Off by default: trusting forwarded headers on a
 * directly exposed process would let any client claim to be HTTPS. Anything
 * but a small whole number stops the start.
 */
export function parseTrustProxy(value: string | undefined): number {
  if (value === undefined || value === "") return 0;
  if (!/^\d+$/.test(value) || Number(value) > 10)
    throw new Error(
      "TRUST_PROXY muss die Zahl der vorgeschalteten Proxys sein (0 bis 10, Cloud Run: 1).",
    );
  return Number(value);
}
/** Fixed routes to fixed files; nothing from the request picks a path. */
export const LEGAL_PAGES: Readonly<Record<string, string>> = Object.freeze({
  "/datenschutz": "datenschutz.html",
  "/bedingungen": "bedingungen.html",
  "/support": "support.html",
  // 404 until an approved version lies in public/legal/.
  "/impressum": "impressum.html",
});

/**
 * The token OpenAI asks for to verify the domain of a plugin submission. It
 * is public by design (served to anyone); null without the variable, and a
 * malformed value stops the start.
 */
export function openaiChallengeFrom(env: NodeJS.ProcessEnv): string | null {
  const raw = env.OPENAI_APPS_CHALLENGE_TOKEN;
  if (raw === undefined || raw === "") return null;
  if (!/^[A-Za-z0-9._~+/=-]{1,256}$/.test(raw))
    throw new Error(
      "OPENAI_APPS_CHALLENGE_TOKEN muss genau das Token aus dem OpenAI-Portal sein, ohne Leerzeichen, Anführungszeichen oder Zeilenumbruch.",
    );
  return raw;
}

/** The release id for /health. A malformed value stops the start. */
export function releaseFrom(env: NodeJS.ProcessEnv): string | null {
  const raw = env.ARNOLD_RELEASE;
  if (raw === undefined || raw === "") return null;
  if (!/^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/.test(raw))
    throw new Error(
      "ARNOLD_RELEASE darf nur Buchstaben, Ziffern, Punkt, Bindestrich und Unterstrich enthalten (höchstens 64 Zeichen).",
    );
  return raw;
}

/**
 * Whether a JSON-RPC body opens the overview: show_arnold_dashboard without
 * a card. Only the tool name and the absence of `card` are looked at.
 */
export function opensOverview(body: unknown): boolean {
  const calls = Array.isArray(body) ? body : [body];
  return calls.some((call) => {
    const message = call as {
      method?: unknown;
      params?: { name?: unknown; arguments?: { card?: unknown } };
    } | null;
    return (
      message?.method === "tools/call" &&
      message.params?.name === "show_arnold_dashboard" &&
      (message.params.arguments?.card ?? null) === null
    );
  });
}

/** The server of the request in flight, for the 2026-07-28 handler. */
const modernServer = new AsyncLocalStorage<McpServer>();

/**
 * Limits on `/mcp`. Per account: one tool call is up to four requests on the
 * earlier protocol way, and an open card reads its state every few seconds;
 * 600 a minute is several times what one person with several open cards
 * produces, and stops a client that loops.
 */
export const MCP_LIMITS = {
  requestsPerAccountMinute: 600,
  /** Below the host's own limit, above every measured call (planning: 1–2 s). */
  timeoutMs: 50_000,
} as const;

/** MCP_TIMEOUT_MS: whole milliseconds from 1 s to 5 min; else the start stops. */
export function mcpTimeoutFrom(env: NodeJS.ProcessEnv): number {
  const raw = env.MCP_TIMEOUT_MS;
  if (raw === undefined || raw === "") return MCP_LIMITS.timeoutMs;
  if (!/^\d+$/.test(raw) || Number(raw) < 1000 || Number(raw) > 300_000)
    throw new Error(
      "MCP_TIMEOUT_MS muss eine ganze Zahl von 1000 bis 300000 sein.",
    );
  return Number(raw);
}

/**
 * ARNOLD_MCP_MODERN: `off` answers clients of the 2026-07-28 revision as
 * before (they fall back to the handshake). On unless switched off.
 */
export function mcpModernEnabled(env: NodeJS.ProcessEnv): boolean {
  const raw = env.ARNOLD_MCP_MODERN;
  if (raw === undefined || raw === "" || raw === "on") return true;
  if (raw === "off") return false;
  throw new Error("ARNOLD_MCP_MODERN muss on oder off sein.");
}

const methodOf = (body: unknown) =>
  body && typeof body === "object" && !Array.isArray(body)
    ? (body as { method?: unknown }).method
    : undefined;

/** The id to echo in an error answer; null for batches and notifications. */
function requestIdOf(body: unknown): string | number | null {
  const id =
    body && typeof body === "object" && !Array.isArray(body)
      ? (body as { id?: unknown }).id
      : undefined;
  return typeof id === "string" || typeof id === "number" ? id : null;
}

/** Whether the request belongs to the handshake era (see the SDK's predicate). */
async function isLegacyMcp(req: Request): Promise<boolean> {
  if (req.method !== "POST") return true;
  return isLegacyRequest(await toWebRequest(req, req.body), req.body);
}

export function createHttpApp(options: ServerOptions = {}) {
  const root = options.root ?? process.cwd();
  const env = withDefaultProfile(options);
  const mcpTimeoutMs = mcpTimeoutFrom(env);
  const release = releaseFrom(env);
  const openaiChallenge = openaiChallengeFrom(env);
  const mode = writeModeFromEnv(env);
  const planner: PlannerRoute =
    options.database?.options.planner ?? options.planner ?? "v1";
  if (
    options.database &&
    options.planner !== undefined &&
    options.planner !== options.database.options.planner
  )
    throw new Error(
      "Der Planungsweg des HTTP-Endpunkts und der Datenbank-Runtime muss derselbe sein.",
    );
  if (
    options.database &&
    (options.arnoldSource || options.workoutRuntime || mode !== "disabled")
  )
    throw new Error(
      "Arnold mit Datenbank benötigt einen eigenen Datenpfad ohne Fixture-Schreibmodus.",
    );
  const runtime: NonNullable<ServerOptions["workoutRuntime"]> | undefined =
    options.workoutRuntime ??
    (mode === "fixture" && !options.arnoldSource
      ? // The full synthetic runtime, not just the logger: a deployment wired
        // from the environment must expose the plan editor and the onboarding
        // too, or two thirds of the product are simply absent from the tool
        // list and a connected client cannot reach them.
        // With invented history, so the start screen has something to show.
        // "Today" of the history is the calendar day of the demo user (Berlin),
        // not the UTC day: for the first hour after midnight they differ.
        withDemoHealth(
          createFixtureOnboarding({
            dataset: demoPreviewDataset(
              localDayOf(new Date(), "Europe/Berlin"),
              new Date(),
            ),
            planner,
          }),
        )
      : undefined);
  if (runtime && options.arnoldSource)
    throw new Error(
      "Workout-Runtime muss denselben Lese- und Schreibpfad besitzen.",
    );
  // Exactly one data path is active per process: the synthetic fixture
  // runtime, a fixed test source, or the per-user database runtime.
  const arnoldSource = runtime?.source ?? options.arnoldSource;
  if (!arnoldSource && !options.database)
    throw new Error(
      "STORAGE_MODE muss arnold_fixture oder arnold_database sein.",
    );
  const host = options.host ?? env.HOST ?? "127.0.0.1";
  const allowedHosts = options.allowedHosts ??
    env.ALLOWED_HOSTS?.split(",")
      .map((s) => s.trim())
      .filter(Boolean) ?? ["localhost", "127.0.0.1", "[::1]"];
  const allowedOrigins =
    options.allowedOrigins ??
    env.ALLOWED_ORIGINS?.split(",")
      .map((s) => s.trim())
      .filter(Boolean) ??
    [];
  // Built before the binding check, because whether a public address is
  // acceptable depends on whether bearer validation is actually active.
  const auth =
    options.auth ?? buildAuthSurface({ config: loadAuthConfig(env) });
  if (
    options.previewUi &&
    (auth.summary.mode !== "oidc" ||
      !options.database?.options.identities.restrictedUserId)
  )
    throw new Error(
      "Die ChatGPT-Vorschau benötigt OAuth und genau ein freigegebenes Konto.",
    );
  // The card resources carry the app's own origin; none without a configured
  // address (the development default is no origin to announce).
  // Independent of the auth branch: bootstrap always passes its own `auth`,
  // having checked this very variable with loadAuthConfig.
  const uiOrigin = uiDomain(env.ARNOLD_PUBLIC_BASE_URL);
  if (
    options.database &&
    (auth.summary.mode !== "oidc" || options.database.options.auth !== auth)
  )
    throw new Error(
      "Datenbank-Runtime und HTTP-Endpunkt benötigen dieselbe aktive Authentifizierung.",
    );
  // A synthetic fixture behind a login: one invented dataset per user rather
  // than one shared by everyone who signs in. Only for the fixture this file
  // built itself; an injected runtime is used exactly as given.
  const sandboxes =
    auth.summary.mode === "oidc" &&
    !options.workoutRuntime &&
    !options.database &&
    runtime?.service.mode === "fixture"
      ? new FixtureSandboxes(auth, planner)
      : undefined;
  requireSafeArnoldBinding({
    synthetic: arnoldSource?.synthetic ?? false,
    authenticated: auth.summary.mode === "oidc",
    host,
    allowedHosts,
    allowedOrigins,
  });
  const app = createMcpExpressApp({
    host,
    allowedHosts,
    allowedOrigins: [
      ...new Set([
        ...allowedHosts,
        ...allowedOrigins.map((origin) => new URL(origin).hostname),
      ]),
    ],
  });
  app.disable("x-powered-by");
  const trustProxy = parseTrustProxy(env.TRUST_PROXY);
  if (trustProxy > 0) app.set("trust proxy", trustProxy);
  app.use((req, res, next) => {
    res.setHeader("X-Content-Type-Options", "nosniff");
    res.setHeader("Cache-Control", "no-store");
    const origin = req.get("origin");
    // MCP clients without Origin (Inspector, ChatGPT server-to-server) are supported.
    // Browser mutations are limited to same-origin or explicitly allowed local hosts.
    if (
      origin &&
      origin !== `${req.protocol}://${req.get("host")}` &&
      !allowedOrigins.includes(origin)
    ) {
      res.status(403).json({
        error:
          "Origin nicht erlaubt. Für lokale Test-Hosts ALLOWED_ORIGINS konfigurieren.",
      });
      return;
    }
    if (origin) {
      res.setHeader("Access-Control-Allow-Origin", origin);
      res.setHeader("Vary", "Origin");
      res.setHeader(
        "Access-Control-Allow-Methods",
        "GET, POST, DELETE, OPTIONS",
      );
      res.setHeader(
        "Access-Control-Allow-Headers",
        "Authorization, Content-Type, Mcp-Session-Id, Mcp-Protocol-Version, Last-Event-ID",
      );
      res.setHeader(
        "Access-Control-Expose-Headers",
        "Mcp-Session-Id, Mcp-Protocol-Version",
      );
    }
    if (req.method === "OPTIONS") {
      res.sendStatus(204);
      return;
    }
    next();
  });
  // Discovery first: an unauthenticated client must be able to read the
  // protected-resource document in order to learn how to authenticate.
  if (auth.metadataRouter) app.use(auth.metadataRouter);
  app.get("/health", async (_req, res) => {
    const healthy = options.database
      ? await options.database.options.db.ping()
      : true;
    // A configured account that no longer exists would otherwise stay silent.
    const orphaned =
      healthy &&
      (await options.database?.options.dailyHealth
        ?.configuredUserExists()
        .catch(() => true)) === false;
    res.status(healthy ? 200 : 503).json({
      status: healthy ? "ok" : "error",
      database: options.database
        ? healthy
          ? "ok"
          : "unavailable"
        : "not_configured",
      // Garmin daily values (UX-015): off, unavailable:<reason> or active.
      garmin_daily: orphaned
        ? "unavailable:unknown_user"
        : (options.database?.options.dailyHealthStatus ?? "off"),
      app: "arnold",
      auth: auth.summary.mode,
      // Whether this instance serves made-up data. That is the source's own
      // answer: reporting `false` for a synthetic fixture would tell an
      // operator checking whether real training data is exposed exactly the
      // wrong thing.
      synthetic: options.database ? false : arnoldSource!.synthetic,
      source: options.database ? "arnold_database" : "arnold_fixture",
      ui_contract: ARNOLD_UI_CONTRACT,
      version: ARNOLD_VERSION,
      // The deployed commit, set by the deploy (ARNOLD_RELEASE); null locally.
      release,
    });
  });
  // Domain check of the plugin submission: only the token, as plain text.
  app.get("/.well-known/openai-apps-challenge", (_req, res) => {
    res
      .type("text/plain; charset=utf-8")
      .setHeader("Cache-Control", "no-store");
    if (openaiChallenge === null) res.status(404).send("Nicht eingerichtet.");
    else res.send(openaiChallenge);
  });
  // Privacy notice, terms, support and imprint. Content comes from
  // public/legal/ (owned by operations); a missing file is a 404, never a
  // placeholder. Static HTML only: no scripts, no external resources.
  for (const [path, file] of Object.entries(LEGAL_PAGES))
    app.get(path, (_req, res) => {
      res.setHeader(
        "Content-Security-Policy",
        "default-src 'none'; style-src 'unsafe-inline'; img-src 'self' data:; base-uri 'none'; form-action 'none'; frame-ancestors 'none'",
      );
      res.sendFile(
        resolve(root, "public/legal", file),
        {
          dotfiles: "allow",
          headers: { "Cache-Control": "public, max-age=300" },
        },
        (error) => {
          if (!error) return;
          if (!res.headersSent)
            res
              .status(404)
              .type("text/plain; charset=utf-8")
              .send("Diese Seite ist noch nicht verfügbar.");
        },
      );
    });
  // The local test host (official AppBridge) is the only page. "/" and
  // "/preview" lead there and keep the query, which chooses the card
  // (`?onboarding=1`, `?card=goals`). Only this one fixed file is ever sent;
  // `dotfiles: "allow"` is needed because the checkout itself may sit under a
  // hidden directory (a worktree in `.claude/…`), which `sendFile` would
  // otherwise refuse as a dotfile path.
  app.get(["/", "/preview"], (req, res) => {
    const query = req.originalUrl.slice(req.path.length);
    res.redirect(`/host${query}`);
  });
  app.get("/host", (_req, res) =>
    res.sendFile(resolve(root, "dist/views/host/host.html"), {
      dotfiles: "allow",
    }),
  );
  // The card bundles the tools point at (a leftover ARNOLD_UI is checked).
  const uiFiles = cardUiFiles(root, process.env.ARNOLD_UI);
  // Clients of the 2026-07-28 revision need no handshake: they send the call
  // itself (or one `server/discover`) with the protocol version in `_meta`.
  // Answering that saves the refused probe, `initialize` and
  // `notifications/initialized` in front of every call. Clients of the
  // earlier revisions keep the stateless handshake below. Both ways build the
  // same server per request and pass the same bearer gate and tool guard.
  const modernMcp = mcpModernEnabled(env)
    ? toNodeHandler(
        createMcpHandler(
          () => {
            const server = modernServer.getStore();
            if (!server)
              throw new Error("MCP-Server außerhalb einer Anfrage verlangt.");
            return server;
          },
          {
            legacy: "reject",
            // One JSON answer per call, as on the earlier way.
            responseMode: "json",
            onerror: (error) => logServerError("mcp modern request", error),
            logger: { debug() {}, warn() {} },
          },
        ),
        { onerror: (error) => logServerError("mcp modern request", error) },
      )
    : undefined;
  const mcpLimiter = new MemoryRateLimiter();
  app.all("/mcp", auth.bearerGate, async (req, res) => {
    logProtocolStep(req.body);
    const perUser = options.database ?? sandboxes;
    // The caller is resolved once per request; the runtime and the tool
    // guard below get the same answer for the same verified token.
    const context = perUser ? await auth.resolveRequest(req) : undefined;
    // Per account, never per address: many ChatGPT users share addresses.
    if (context) {
      const hit = mcpLimiter.hit(
        `mcp:${context.userId}`,
        MCP_LIMITS.requestsPerAccountMinute,
        60_000,
      );
      if (!hit.allowed) {
        res.setHeader("Retry-After", String(hit.retryAfterS));
        res.status(429).json({
          jsonrpc: "2.0",
          id: requestIdOf(req.body),
          error: {
            code: -32000,
            message: `Zu viele Anfragen in kurzer Zeit. Bitte in ${hit.retryAfterS} Sekunden erneut versuchen.`,
          },
        });
        return;
      }
    }
    // A call that hangs is answered instead of leaving the client waiting.
    const deadline = setTimeout(() => {
      if (res.headersSent) return;
      logServerError("mcp request timed out", { code: "MCP_TIMEOUT" });
      res.status(504).json({
        jsonrpc: "2.0",
        id: requestIdOf(req.body),
        error: {
          code: -32001,
          message:
            "Arnold hat nicht rechtzeitig geantwortet. Bitte noch einmal versuchen.",
        },
      });
    }, mcpTimeoutMs);
    res.on("close", () => clearTimeout(deadline));
    const handle = async () => {
      const userRuntime = options.database
        ? await (async (database) => {
            // UX-015: opening the overview may start a background fetch of
            // the daily health values. Never awaited, never fails the call.
            if (database.options.dailyHealth && opensOverview(req.body))
              database.options.dailyHealth.onOverviewOpened(context!.userId);
            return database.forUser(context!);
          })(options.database)
        : sandboxes
          ? await sandboxes.forUser(context!)
          : runtime;
      const requestSource = userRuntime?.source ?? arnoldSource;
      const server = createArnoldMcpServer(
        requestSource!,
        uiFiles,
        undefined,
        userRuntime?.service,
        userRuntime && "actorContext" in userRuntime
          ? await userRuntime.actorContext?.(req)
          : undefined,
        userRuntime?.plans,
        userRuntime?.onboarding,
        auth.guard,
        userRuntime?.runs,
        userRuntime?.mobility,
        uiOrigin,
        options.previewUi,
        planner,
      );
      if (options.database) {
        const uri = dashboardResourceUri(uiFiles.dashboard, options.previewUi);
        registerAccountTools(server, options.database, uri);
        registerWatchTools(server, options.database, uri);
      }
      try {
        if (modernMcp && !(await isLegacyMcp(req))) {
          // A stream that stays open would hold this user's request queue.
          if (methodOf(req.body) === "subscriptions/listen") {
            void server.close().catch(() => {});
            res.status(200).json({
              jsonrpc: "2.0",
              id: requestIdOf(req.body),
              error: {
                code: -32601,
                message: "subscriptions/listen wird nicht angeboten.",
              },
            });
            return;
          }
          res.on("close", () => void server.close().catch(() => {}));
          await modernServer.run(server, () => modernMcp(req, res, req.body));
          return;
        }
        const transport = new NodeStreamableHTTPServerTransport({
          sessionIdGenerator: undefined,
          enableJsonResponse: true,
        });
        res.on("close", () => {
          void transport.close().catch(() => {});
          void server.close().catch(() => {});
        });
        await server.connect(transport);
        await transport.handleRequest(req, res, req.body);
      } catch (error) {
        logServerError("mcp request failed", error);
        if (!res.headersSent)
          res.status(500).json({
            jsonrpc: "2.0",
            id: null,
            error: { code: -32603, message: "Interner MCP-Fehler." },
          });
      }
    };
    // Reads of this one request are fetched once (see request-reads.ts).
    const scoped = () => withRequestReads(handle);
    if (perUser) {
      if (req.method === "POST") await perUser.exclusive(context!, scoped);
      else await withArnoldContext(context!, scoped);
    } else await scoped();
  });
  // The watch API exists only for signed-in users with a database (07 D-07).
  if (options.database && auth.summary.mode === "oidc" && !options.previewUi)
    mountWatchApi(app, { runtime: options.database });
  app.use((_req, res) => res.status(404).json({ error: "Nicht gefunden." }));
  app.use((error: Error, _req: Request, res: Response, _next: NextFunction) => {
    // Type and status only: a body-parser message quotes the request body.
    logServerError("http request failed", error);
    if (
      !res.headersSent &&
      options.previewUi &&
      error instanceof ArnoldAuthError
    ) {
      res.status(403).json({ error: error.publicMessage });
      return;
    }
    const bodyError = error as Error & { status?: number; type?: string };
    if (!res.headersSent && bodyError.type === "entity.parse.failed") {
      res.status(400).json({ error: "Ungültiger JSON-Request." });
      return;
    }
    if (!res.headersSent && bodyError.status === 413) {
      res.status(413).json({ error: "Request zu groß." });
      return;
    }
    if (!res.headersSent)
      res
        .status(500)
        .json({ error: "Serverfehler. Build und Serverprotokoll prüfen." });
  });
  return app;
}

/**
 * The card bundles the MCP tools hand out: one self-contained file per view in
 * dist/views. The former `ARNOLD_UI=legacy` interface is gone; a setting that
 * asks for anything but `skybridge` stops the start instead of silently
 * serving something else.
 */
export function cardUiFiles(
  root: string,
  setting: string | undefined,
): { dashboard: string; onboarding: string } {
  const mode = setting?.trim() || "skybridge";
  if (mode !== "skybridge")
    throw new Error(
      `ARNOLD_UI="${mode}" ist unbekannt. Erlaubt: skybridge (die Angabe kann entfallen).`,
    );
  return {
    dashboard: resolve(root, "dist/views/dashboard/dashboard.html"),
    onboarding: resolve(root, "dist/views/onboarding/onboarding.html"),
  };
}

/** The demo runtime's invented watch values (fixture mode only). */
function withDemoHealth<R extends { source: ArnoldDataSource }>(runtime: R): R {
  Object.assign(runtime.source, { healthDays: demoHealthDays });
  return runtime;
}
