/**
 * ARN-WP W0-03: the switch ARNOLD_PLANNER_V2 reaches every place a service is
 * created, in the database runtime and in the fixtures. Nothing reads the
 * value yet, so the behaviour is the same in both ways. Synthetic data only.
 */
import { afterAll, describe, expect, it } from "vitest";
import {
  Client,
  StreamableHTTPClientTransport,
  type CallToolResult,
} from "@modelcontextprotocol/client";
import {
  createConfiguredHttpApp,
  plannerStartMessage,
} from "../src/server/bootstrap";
import { DatabaseArnoldRuntime } from "../src/server/db/runtime";
import { FixtureSandboxes } from "../src/server/fixture-sandboxes";
import { createHttpApp } from "../src/server/http";
import { createReadOnlyOnboarding } from "../src/server/onboarding/fixture";
import { planFixtureDataset } from "../src/server/plan/fixture";
import {
  PLANNER_SWITCH,
  type PlannerRoute,
} from "../src/server/planner-config";
import { appDatabase, newAccount } from "./fixtures/arnold-db.js";
import { asCard } from "./fixtures/card-view";
import {
  loggingFixture,
  onboardingFixture,
  PLANNER_MODES,
  planningFixture,
} from "./helpers/planner-modes";

const db = appDatabase();
afterAll(() => db.close());

describe.each(PLANNER_MODES)("planner %s", (planner) => {
  it("is carried by every service the fixtures create", () => {
    const planning = planningFixture({ planner });
    expect(planning.plans.planner).toBe(planner);
    expect(planning.plans.adjustments.planner).toBe(planner);
    expect(planning.service.planner).toBe(planner);
    expect(planning.runs.planner).toBe(planner);
    expect(planning.mobility.planner).toBe(planner);

    const logging = loggingFixture({ planner });
    expect(logging.service.planner).toBe(planner);
    expect(logging.runs.planner).toBe(planner);
    expect(logging.mobility.planner).toBe(planner);

    const setup = onboardingFixture({ planner });
    expect(setup.onboarding.planner).toBe(planner);
    expect(setup.plans.planner).toBe(planner);
    expect(setup.plans.adjustments.planner).toBe(planner);
    expect(setup.service.planner).toBe(planner);
    expect(setup.runs.planner).toBe(planner);
    expect(setup.mobility.planner).toBe(planner);

    expect(
      createReadOnlyOnboarding(planFixtureDataset("empty"), planner).onboarding
        .planner,
    ).toBe(planner);
  });

  it("is carried by the services of the preview sandboxes", async () => {
    const auth = {
      summary: { mode: "oidc" },
      assertActive: async () => {},
    } as never;
    const sandbox = await new FixtureSandboxes(auth, planner).forUser({
      userId: "usr_a",
    } as never);
    expect(sandbox.onboarding.planner).toBe(planner);
    expect(sandbox.plans.planner).toBe(planner);
    expect(sandbox.service.planner).toBe(planner);
    expect(sandbox.runs.planner).toBe(planner);
    expect(sandbox.mobility.planner).toBe(planner);
  });

  it("is carried by the database runtime, its services and the watch plan", async () => {
    const a = await newAccount(db);
    const runtime = new DatabaseArnoldRuntime({
      planner,
      db,
      auth: {
        summary: { mode: "oidc" },
        assertActive: async () => {},
      } as never,
      identities: { trackerId: async () => a.trackerId } as never,
      retentionDays: 30,
    });
    // The watch routes read the way from this runtime (runtime.options).
    expect(runtime.options.planner).toBe(planner);
    const user = await runtime.forUser({ userId: a.userId } as never);
    expect(user.plans.planner).toBe(planner);
    expect(user.plans.adjustments.planner).toBe(planner);
    expect(user.onboarding.planner).toBe(planner);
    expect(user.service.planner).toBe(planner);
    expect(user.mobility.planner).toBe(planner);
    expect(user.runs.planner).toBe(planner);
  });
});

async function cardsFor(planner: PlannerRoute) {
  const server = createHttpApp({
    planner,
    allowedHosts: ["127.0.0.1", "localhost"],
  }).listen(0, "127.0.0.1");
  await new Promise<void>((resolve) => server.once("listening", resolve));
  const client = new Client({ name: "planner-wiring", version: "1" });
  try {
    await client.connect(
      new StreamableHTTPClientTransport(
        new URL(
          `http://127.0.0.1:${(server.address() as { port: number }).port}/mcp`,
        ),
      ),
    );
    const tools = (await client.listTools()).tools.map((t) => t.name).sort();
    const card = asCard(
      (await client.callTool({
        name: "get_arnold_dashboard",
        arguments: {},
      })) as CallToolResult,
    );
    // The read time differs per call and is no part of the card's content.
    const content = JSON.parse(
      JSON.stringify(card.structuredContent, (key, value) =>
        key === "generated_at" ? undefined : value,
      ),
    );
    return { tools, isError: card.isError, card: content };
  } finally {
    await client.close();
    await new Promise<void>((resolve) => {
      server.close(() => resolve());
      server.closeAllConnections();
    });
  }
}

describe("both ways look the same", () => {
  it("serves the same tools and the same overview card", async () => {
    const [v1, v2] = [await cardsFor("v1"), await cardsFor("v2")];
    expect(v1.isError).not.toBe(true);
    // W3-08: route v2 names itself and may carry the one-time plan offer;
    // everything else in the card is the same.
    // W6-07: route v2 may carry review offers (the fixture's plan is old).
    const { planner_route, plan_rules_offer, review_offers, ...rest } = v2.card;
    expect(review_offers === undefined || Array.isArray(review_offers)).toBe(
      true,
    );
    expect(planner_route).toBe("v2");
    expect(plan_rules_offer === undefined || plan_rules_offer === true).toBe(
      true,
    );
    const recap = rest.recap as Record<string, unknown> | null | undefined;
    if (recap) delete recap.review_offers;
    expect({ ...v2, card: rest }).toEqual(v1);
  });
});

describe("the start", () => {
  it.each([
    ["", "v1"],
    ["off", "v1"],
    ["on", "v2"],
  ])("accepts %j and names the way", async (value, planner) => {
    const message = plannerStartMessage(planner as "v1" | "v2");
    expect(message).toContain(`Weg ${planner}`);
    const app = await createConfiguredHttpApp(
      {},
      { [PLANNER_SWITCH]: value, ARNOLD_ENV: "development" },
    );
    expect(app).toBeDefined();
  });

  it.each(["ON", "yes", "1", "true", " on"])(
    "stops on the invalid value %j",
    async (value) => {
      await expect(
        createConfiguredHttpApp(
          {},
          { [PLANNER_SWITCH]: value, ARNOLD_ENV: "development" },
        ),
      ).rejects.toThrow(/ARNOLD_PLANNER_V2 hat den ungültigen Wert/);
    },
  );
});
