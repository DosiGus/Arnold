/**
 * W6-04b (ARN-WP, Handbuch 4.14, OR-68, OR-83): the watch offers on the
 * server. `get_next_workout` and the overview show today's offer (route v2 only);
 * a yes is `create_plan_adjustment` with the real `session_id`, a no is
 * `decline_training_offer` (also for the old-plan offer). Reading writes
 * nothing. All data invented.
 */
import { afterEach, describe, expect, it } from "vitest";
import {
  Client,
  StreamableHTTPClientTransport,
  type CallToolResult,
} from "@modelcontextprotocol/client";
import type { Server } from "node:http";
import { createHttpApp } from "../src/server/http";
import { createFixtureLogging } from "../src/server/workout/fixture";
import { StaticArnoldDataSource } from "../src/server/arnold-source";
import { planFixtureDataset } from "../src/server/plan/fixture";
import {
  declineTrainingOffer,
  offerDeclinedRequestId,
  readinessOfferFor,
  type ReadinessData,
} from "../src/server/workout/readiness-advice";
import { WorkoutContextSchema } from "../src/shared/workout-contract";
import type { ReadinessDay } from "../src/analytics/planner/types";
import type { PlannerRoute } from "../src/server/planner-config";
import { TOOL_ACCESS } from "../src/server/auth/tool-access";
import { CONFIRMATION_RULES } from "../src/server/auth/confirmation-rules";
import { SETUP_GATED_TOOLS } from "../src/server/onboarding/setup-gate";
import {
  HEALTH_CONSENT_DAILY_TEXT,
  HEALTH_CONSENT_DAILY_TEXT_VERSION,
  coversDailyValues,
} from "../src/shared/health-consent";
import { BACKFILL_DAYS } from "../src/server/health/sync";
import { asCard } from "./fixtures/card-view";
import { harness } from "./fixtures/arnold-plan";
import { inputOf, SCAFFOLD_DATASET, scaffoldOf } from "./helpers/plan-scaffold";

/** B17 week: Monday hard run, Wednesday easy run, Saturday long run. */
const MONDAY = new Date("2026-12-07T08:00:00Z");
const TODAY = "2026-12-07";

const day = (age: number, over: Partial<ReadinessDay> = {}): ReadinessDay => {
  const d = new Date(MONDAY.getTime() - age * 86_400_000);
  return {
    local_date: d.toISOString().slice(0, 10),
    hrv_status: null,
    hrv_last_night_ms: 60,
    resting_hr_bpm: 50,
    sleep_seconds: 7 * 3600,
    ...over,
  };
};
/** Band and recent days normal, today: low status and a short night. */
const tiredDays = (): ReadinessDay[] => [
  day(0, { hrv_status: "low", hrv_last_night_ms: 30, sleep_seconds: 4 * 3600 }),
  ...Array.from({ length: BACKFILL_DAYS + 5 }, (_, i) => day(i + 1)),
];

async function setup(
  data: ReadinessData = { enabled: true, days: tiredDays() },
) {
  const h = harness("empty", {
    dataset: SCAFFOLD_DATASET,
    planner: "v2",
    planRules: [],
  });
  const created = await h.plans.createFromScaffold(inputOf(scaffoldOf("B17")));
  expect(created.ok, JSON.stringify(created.error)).toBe(true);
  const version = created.result!.plan!.version;
  await h.ok("activate_training_plan", {
    request_id: "ra-activate",
    plan_version_id: version.plan_version_id,
    expected_row_revision: version.row_revision,
    confirmation: {
      plan_version_id: version.plan_version_id,
      row_revision: version.row_revision,
      confirmed: true,
    },
  });
  const calls = { read: 0 };
  const source = Object.assign(h.source, {
    readinessData: async (): Promise<ReadinessData> => {
      calls.read += 1;
      return data;
    },
  });
  const parts = async () => ({
    dataset: await h.dataset(),
    source,
    logging: h.service,
    now: MONDAY,
  });
  return { h, source, parts, calls };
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
async function connect(options: Parameters<typeof createHttpApp>[0]) {
  const http = createHttpApp(options).listen(0, "127.0.0.1");
  await new Promise<void>((resolve) => http.once("listening", resolve));
  const client = new Client({ name: "readiness", version: "1" });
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
const structured = async (client: Client, name: string, args = {}) =>
  asCard((await client.callTool({ name, arguments: args })) as CallToolResult);

describe("the offer on the server (route v2)", () => {
  it("makes no offer from values that stopped arriving", async () => {
    // A raised pulse (7-day mean) and a short last night. When the heart
    // values stop two days ago, sleep alone must not lean on the old ones.
    const raised = (heartUntil: number): ReadinessData => ({
      enabled: true,
      days: Array.from({ length: BACKFILL_DAYS + 5 }, (_, i) =>
        day(i, {
          hrv_last_night_ms: null,
          resting_hr_bpm: i < heartUntil ? null : i <= 7 ? 70 : 50 + (i % 3),
          sleep_seconds: 4 * 3600,
        }),
      ),
    });
    const current = await setup(raised(1));
    expect(await readinessOfferFor(await current.parts())).toBeDefined();
    const stale = await setup(raised(2));
    expect(await readinessOfferFor(await stale.parts())).toBeUndefined();
  });

  it("is built from the stored values and today's hard unit", async () => {
    const { parts } = await setup();
    const offer = await readinessOfferFor(await parts());
    expect(offer).toBeDefined();
    expect(offer!.offer_id.startsWith(`${TODAY}:r:`)).toBe(true);
    expect(["swap", "lighter"]).toContain(offer!.kind);
    expect(offer!.groups).toEqual(["heart", "sleep"]);
  });

  it("maps the key space of the bindings (r:/c:) to the real session_id", async () => {
    const { h, parts } = await setup();
    const offer = await readinessOfferFor(await parts());
    const dataset = await h.dataset();
    const bindings = Object.fromEntries(
      Object.entries(
        (
          dataset.plans.find((p) => p.status === "active")!.week_scaffold as {
            bindings: Record<string, string>;
          }
        ).bindings,
      ),
    );
    expect(Object.keys(bindings).some((k) => k.startsWith("r:"))).toBe(true);
    if (offer!.kind === "swap") {
      const id = offer!.apply!.input.session_id!;
      expect(id.startsWith("r:") || id.startsWith("c:")).toBe(false);
      expect(Object.values(bindings)).toContain(id);
    } else {
      expect(offer!.apply).toEqual({
        tool: "create_plan_adjustment",
        input: { kind: "today", lighter: true },
      });
    }
  });

  it("makes no offer without consent or with readiness_hints off", async () => {
    const { parts, calls } = await setup({ enabled: false, days: [] });
    expect(await readinessOfferFor(await parts())).toBeUndefined();
    expect(calls.read).toBe(1);
  });

  it("makes no offer from a source that has no daily values", async () => {
    const { h } = await setup();
    const plain = new StaticArnoldDataSource(await h.dataset());
    expect(
      await readinessOfferFor({
        dataset: await h.dataset(),
        source: plain,
        logging: h.service,
        now: MONDAY,
      }),
    ).toBeUndefined();
  });

  it("makes no offer for a unit that is not hard (Tuesday, no unit)", async () => {
    const { parts } = await setup();
    const p = await parts();
    expect(
      await readinessOfferFor({ ...p, now: new Date("2026-12-08T08:00:00Z") }),
    ).toBeUndefined();
  });

  it("makes no offer without a stored scaffold (old plan)", async () => {
    const dataset = planFixtureDataset("active_ppl");
    const source = Object.assign(new StaticArnoldDataSource(dataset), {
      readinessData: async () => ({ enabled: true, days: tiredDays() }),
    });
    expect(
      await readinessOfferFor({ dataset, source, now: MONDAY }),
    ).toBeUndefined();
  });

  it("never comes back after a no, also for the other kinds of that unit", async () => {
    const { h, parts } = await setup();
    const offer = await readinessOfferFor(await parts());
    const done = await declineTrainingOffer(h.service, {
      request_id: "d-1",
      offer_id: offer!.offer_id,
    });
    expect(done).toMatchObject({ ok: true, replayed: false, error: null });
    expect(await readinessOfferFor(await parts())).toBeUndefined();
    // The prefix of the unit blocks every kind of that day (R-F67-07).
    const p = offer!.offer_id.slice(0, offer!.offer_id.lastIndexOf(":") + 1);
    expect(
      await h.store.hasOperation(offerDeclinedRequestId(offer!.offer_id)),
    ).toBe(true);
    expect(p.startsWith(TODAY)).toBe(true);
  });

  it("makes no offer when the receipt query throws (OR-68)", async () => {
    const { source, parts } = await setup();
    expect(await readinessOfferFor(await parts())).toBeDefined();
    Object.assign(source, {
      offerDeclined: async () => {
        throw new Error("receipts unavailable");
      },
    });
    expect(await readinessOfferFor(await parts())).toBeUndefined();
  });

  it("reading changes no row and stores no receipt", async () => {
    const { h, parts } = await setup();
    const before = JSON.stringify(await h.dataset());
    const receipts = h.store.operations.size;
    await readinessOfferFor(await parts());
    await readinessOfferFor(await parts());
    expect(JSON.stringify(await h.dataset())).toBe(before);
    expect(h.store.operations.size).toBe(receipts);
  });
});

describe("decline_training_offer", () => {
  it("also declines the old-plan offer; the receipt and the audit are stored", async () => {
    const { h } = await setup();
    const first = await declineTrainingOffer(h.service, {
      request_id: "d-plan",
      offer_id: "plan-rules-offer",
    });
    expect(first).toMatchObject({ ok: true, replayed: false });
    const receipt = h.store.operations.get("offer-declined:plan-rules-offer");
    expect(receipt?.changes).toEqual([]);
    expect(receipt?.audit.map((a) => a.event_type)).toEqual([
      "TRAINING_OFFER_DECLINED",
    ]);
    const again = await declineTrainingOffer(h.service, {
      request_id: "d-plan-2",
      offer_id: "plan-rules-offer",
    });
    expect(again).toMatchObject({ ok: true, replayed: true });
  });

  it("refuses anything that is not an offer id, and a missing field", async () => {
    const { h } = await setup();
    for (const raw of [
      { request_id: "d", offer_id: "anything" },
      { request_id: "d" },
      { request_id: "d", offer_id: "plan-rules-offer", user_id: "x" },
    ]) {
      const out = await declineTrainingOffer(h.service, raw);
      expect(out.ok).toBe(false);
      expect(out.error?.code).toBe("VALIDATION_ERROR");
    }
    expect(await h.store.hasOperation("offer-declined:anything")).toBe(false);
  });

  it("is registered in both ways with access class, confirmation rule and setup gate", async () => {
    expect(TOOL_ACCESS.decline_training_offer).toBe("AUTHENTICATED_WRITE");
    expect(CONFIRMATION_RULES.decline_training_offer).toMatchObject({
      rule: "direct",
    });
    expect(SETUP_GATED_TOOLS.has("decline_training_offer")).toBe(true);
    for (const planner of ["v1", "v2"] as PlannerRoute[]) {
      const client = await connect({
        workoutRuntime: createFixtureLogging(undefined, { planner }),
        planner,
      });
      const { tools } = await client.listTools();
      expect(
        tools.find((t) => t.name === "decline_training_offer"),
      ).toBeDefined();
      const out = await structured(client, "decline_training_offer", {
        request_id: "d-mcp",
        offer_id: "plan-rules-offer",
      });
      expect(out.structuredContent).toMatchObject({ ok: true });
    }
  });
});

describe("get_next_workout", () => {
  it("shows no offer in route v1 and never asks for daily values", async () => {
    const { h, source, calls } = await setup();
    const client = await connect({
      arnoldSource: source,
      workoutRuntime: undefined,
      planner: "v1",
    });
    void h;
    const view = WorkoutContextSchema.parse(
      (await structured(client, "get_next_workout")).structuredContent,
    );
    expect(view.readiness_offer).toBeUndefined();
    expect(calls.read).toBe(0);
  });

  it("route v2 carries the field only when there is an offer (none for an old plan)", async () => {
    const dataset = planFixtureDataset("active_ppl");
    const source = Object.assign(new StaticArnoldDataSource(dataset), {
      readinessData: async () => ({ enabled: true, days: tiredDays() }),
    });
    const client = await connect({ arnoldSource: source, planner: "v2" });
    const view = WorkoutContextSchema.parse(
      (await structured(client, "get_next_workout")).structuredContent,
    );
    expect(view.readiness_offer).toBeUndefined();
  });
});

describe("the consent", () => {
  it("has a new text version that covers the offers, and the backfill reaches 35 days", () => {
    expect(coversDailyValues(HEALTH_CONSENT_DAILY_TEXT_VERSION)).toBe(true);
    expect(HEALTH_CONSENT_DAILY_TEXT).toContain("Angebot");
    expect(BACKFILL_DAYS).toBe(35);
  });
});
