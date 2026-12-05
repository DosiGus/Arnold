/**
 * W3-08 (ARN-WP, R-F108-03, Handbuch 4.10 Nr. 8): the overview offers an old
 * plan a rebuild with the planner rules once. In route v2
 * `get_arnold_dashboard` carries `plan_rules_offer: true` while the active
 * version has no scaffold and the source knows no "no"
 * (`offer-declined:plan-rules-offer`); a plan with a scaffold never gets it.
 * Reading writes nothing. Route v1 shows neither field. All data invented.
 */
import { afterEach, describe, expect, it } from "vitest";
import {
  Client,
  StreamableHTTPClientTransport,
  type CallToolResult,
} from "@modelcontextprotocol/client";
import type { Server } from "node:http";
import { createHttpApp } from "../src/server/http";
import {
  StaticArnoldDataSource,
  type ArnoldDataSource,
} from "../src/server/arnold-source";
import type { PlannerRoute } from "../src/server/planner-config";
import { planFixtureDataset } from "../src/server/plan/fixture";
import { ArnoldDashboardViewSchema } from "../src/shared/arnold-view";
import type { ArnoldDataset } from "../src/shared/arnold-schema-v1";
import { asCard } from "./fixtures/card-view";
import { harness } from "./fixtures/arnold-plan";
import { inputOf, SCAFFOLD_DATASET, scaffoldOf } from "./helpers/plan-scaffold";

/** A static source that also knows the receipts of declined offers. */
class SourceWithReceipts extends StaticArnoldDataSource {
  declined = new Set<string>();
  failing = false;
  asked: string[] = [];
  async offerDeclined(offerId: string): Promise<boolean> {
    this.asked.push(offerId);
    if (this.failing) throw new Error("receipts unavailable");
    return this.declined.has(offerId);
  }
}

const open: { http?: Server; client?: Client }[] = [];
afterEach(async () => {
  for (const { http, client } of open.splice(0)) {
    await client?.close();
    await new Promise<void>((resolve) => {
      http?.close(() => resolve());
      http?.closeAllConnections();
    });
  }
});

async function connect(source: ArnoldDataSource, planner: PlannerRoute) {
  const http = createHttpApp({ arnoldSource: source, planner }).listen(
    0,
    "127.0.0.1",
  );
  await new Promise<void>((resolve) => http.once("listening", resolve));
  const client = new Client({ name: "offer", version: "1" });
  await client.connect(
    new StreamableHTTPClientTransport(
      new URL(
        `http://127.0.0.1:${(http.address() as { port: number }).port}/mcp`,
      ),
    ),
  );
  open.push({ http, client });
  return client;
}

const view = async (client: Client, tool = "get_arnold_dashboard") =>
  ArnoldDashboardViewSchema.parse(
    asCard(
      (await client.callTool({ name: tool, arguments: {} })) as CallToolResult,
    ).structuredContent,
  );

/** The fixture's active plan has no scaffold: an old plan. */
const oldPlan = () => planFixtureDataset("active_ppl");

/** An active plan with a week scaffold, written by the service itself. */
async function scaffoldedActive(): Promise<ArnoldDataset> {
  const h = harness("empty", {
    dataset: SCAFFOLD_DATASET,
    planner: "v2",
    planRules: [],
  });
  const created = await h.plans.createFromScaffold(inputOf(scaffoldOf("B22")));
  expect(created.ok, JSON.stringify(created.error)).toBe(true);
  const version = created.result!.plan!.version;
  await h.ok("activate_training_plan", {
    request_id: "offer-activate",
    plan_version_id: version.plan_version_id,
    expected_row_revision: version.row_revision,
    confirmation: {
      plan_version_id: version.plan_version_id,
      row_revision: version.row_revision,
      confirmed: true,
    },
  });
  return h.dataset();
}

describe("plan_rules_offer in route v2", () => {
  it("is offered for an old plan, and names the route", async () => {
    const client = await connect(new SourceWithReceipts(oldPlan()), "v2");
    const v = await view(client);
    expect(v.plan_rules_offer).toBe(true);
    expect(v.planner_route).toBe("v2");
  });

  it("is also on the card view", async () => {
    const client = await connect(new SourceWithReceipts(oldPlan()), "v2");
    expect((await view(client, "show_arnold_dashboard")).plan_rules_offer).toBe(
      true,
    );
  });

  it("stays while no receipt says no, and asks for the right one", async () => {
    const source = new SourceWithReceipts(oldPlan());
    const client = await connect(source, "v2");
    expect((await view(client)).plan_rules_offer).toBe(true);
    expect((await view(client)).plan_rules_offer).toBe(true);
    // Other offers of the overview (W6-07/W6-10) ask for their own receipts.
    expect(source.asked.filter((id) => id === "plan-rules-offer")).toEqual([
      "plan-rules-offer",
      "plan-rules-offer",
    ]);
  });

  it("is gone after the receipt offer-declined:plan-rules-offer", async () => {
    const source = new SourceWithReceipts(oldPlan());
    source.declined.add("plan-rules-offer");
    const v = await view(await connect(source, "v2"));
    expect(v.plan_rules_offer).toBeUndefined();
    expect(v.planner_route).toBe("v2");
  });

  it("makes no offer when the receipts cannot be read", async () => {
    const source = new SourceWithReceipts(oldPlan());
    source.failing = true;
    const v = await view(await connect(source, "v2"));
    expect(v.plan_rules_offer).toBeUndefined();
  });

  it("is offered by a source that has no receipts at all", async () => {
    const client = await connect(new StaticArnoldDataSource(oldPlan()), "v2");
    expect((await view(client)).plan_rules_offer).toBe(true);
  });

  it("never comes with a plan that has a scaffold", async () => {
    const data = await scaffoldedActive();
    expect(
      data.plans.find((p) => p.status === "active")?.week_scaffold,
    ).toBeDefined();
    const v = await view(await connect(new SourceWithReceipts(data), "v2"));
    expect(v.plan_rules_offer).toBeUndefined();
  });

  it("does not come without an active plan", async () => {
    const data = { ...oldPlan(), plans: [] as ArnoldDataset["plans"] };
    const source = new SourceWithReceipts({
      ...data,
      planItems: [],
    } as ArnoldDataset);
    const v = await view(await connect(source, "v2"));
    expect(v.plan_rules_offer).toBeUndefined();
  });

  it("reading changes nothing", async () => {
    const data = oldPlan();
    const before = JSON.stringify(data);
    const source = new SourceWithReceipts(data);
    const client = await connect(source, "v2");
    await view(client);
    await view(client, "show_arnold_dashboard");
    expect(JSON.stringify(await source.load().then((s) => s.dataset))).toBe(
      before,
    );
  });
});

describe("plan_rules_offer in route v1", () => {
  it("shows neither the offer nor the route, and never asks for receipts", async () => {
    const source = new SourceWithReceipts(oldPlan());
    const v = await view(await connect(source, "v1"));
    expect(v.plan_rules_offer).toBeUndefined();
    expect(v.planner_route).toBeUndefined();
    expect(source.asked).toEqual([]);
  });
});
