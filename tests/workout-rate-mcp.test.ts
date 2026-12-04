import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  Client,
  StreamableHTTPClientTransport,
  type CallToolResult,
} from "@modelcontextprotocol/client";
import type { Server } from "node:http";
import { createHttpApp } from "../src/server/http";
import { createFixtureLogging } from "../src/server/workout/fixture";
import { WorkoutLoggingService } from "../src/server/workout/service";
import { DEFAULT_PLANNER } from "./helpers/planner-modes";
import type { McpServer } from "@modelcontextprotocol/server";
import type { OnboardingService } from "../src/server/onboarding/service";
import {
  SETUP_GATED_TOOLS,
  gateUntilSetUp,
} from "../src/server/onboarding/setup-gate";
import { TOOL_ACCESS } from "../src/server/auth/tool-access";
import { CONFIRMATION_RULES } from "../src/server/auth/confirmation-rules";
import {
  WriteResponseSchema,
  type WriteResponse,
} from "../src/shared/workout-contract";
import { asCard } from "./fixtures/card-view";

// ARN-WP W5-02: `rate_workout` adds the session RPE of a completed strength
// or cardio workout afterwards (Handbuch 4.14).

let client: Client, http: Server;
const write = async (name: string, args: Record<string, unknown>) =>
  WriteResponseSchema.parse(
    asCard((await client.callTool({ name, arguments: args })) as CallToolResult)
      .structuredContent,
  );
const log = async (extra: Record<string, unknown> = {}) => {
  const r = await write("log_workout", {
    request_id: crypto.randomUUID(),
    workout_date_local: "2026-10-20",
    timezone: "Europe/Berlin",
    plan_version_id: "fixture-plan-v1",
    session_id: "fixture-push",
    source: "ui",
    exercises: [
      { plan_item_id: "fixture-item-1", load_kg: 60 },
      { plan_item_id: "fixture-item-2", load_kg: 20 },
    ],
    ...extra,
  });
  expect(r.error).toBeNull();
  return r.result!.workout!;
};
beforeEach(async () => {
  http = createHttpApp({ workoutRuntime: createFixtureLogging() }).listen(
    0,
    "127.0.0.1",
  );
  await new Promise<void>((resolve, reject) => {
    http.once("listening", resolve);
    http.once("error", reject);
  });
  client = new Client({ name: "synthetic-rate-tests", version: "1" });
  await client.connect(
    new StreamableHTTPClientTransport(
      new URL(
        `http://127.0.0.1:${(http.address() as { port: number }).port}/mcp`,
      ),
    ),
  );
});
afterEach(async () => {
  await client?.close();
  await new Promise<void>((resolve) => {
    http?.close(() => resolve());
    http?.closeAllConnections();
  });
});

describe("rate_workout", () => {
  it("is registered like the other log tools and set up for access, confirmation and the setup gate", async () => {
    const { tools } = await client.listTools();
    const tool = tools.find((t) => t.name === "rate_workout")!;
    expect(tool.annotations).toMatchObject({
      readOnlyHint: false,
      destructiveHint: false,
      idempotentHint: true,
    });
    expect(TOOL_ACCESS.rate_workout).toBe("AUTHENTICATED_WRITE");
    expect(CONFIRMATION_RULES.rate_workout).toBe(
      CONFIRMATION_RULES.log_workout,
    );
    expect(SETUP_GATED_TOOLS.has("rate_workout")).toBe(true);
    // The existing workout tools keep name, annotation and required fields.
    for (const name of [
      "log_workout",
      "log_workout_sets",
      "complete_workout",
    ]) {
      const t = tools.find((x) => x.name === name)!;
      expect(t.annotations).toMatchObject({ readOnlyHint: false });
    }
    expect(
      tools.find((t) => t.name === "log_workout")!.inputSchema.required,
    ).toEqual(expect.arrayContaining(["request_id", "workout_date_local"]));
    expect(
      tools.find((t) => t.name === "complete_workout")!.inputSchema.required,
    ).toEqual(["request_id", "workout_id", "expected_row_revision"]);
  });

  it("adds the session RPE with a new revision; the same request_id gives the receipt again", async () => {
    const workout = await log();
    expect(workout.session_rpe).toBeUndefined();
    const input = {
      request_id: "rate-1",
      workout_id: workout.workout_id,
      session_rpe: 7,
    };
    const first = await write("rate_workout", input);
    expect(first.ok).toBe(true);
    expect(first.replayed).toBe(false);
    expect(first.result!.workout).toMatchObject({
      session_rpe: 7,
      row_revision: workout.row_revision + 1,
    });
    const again = await write("rate_workout", input);
    expect(again.ok).toBe(true);
    expect(again.replayed).toBe(true);
    expect(again.result!.workout!.row_revision).toBe(workout.row_revision + 1);
  });

  it("works for a cardio workout and checks expected_row_revision", async () => {
    const cardio = await log({
      kind: "cardio",
      exercises: undefined,
      plan_version_id: undefined,
      session_id: undefined,
      minutes: 30,
    });
    const stale = await write("rate_workout", {
      request_id: "rate-stale",
      workout_id: cardio.workout_id,
      session_rpe: 5,
      expected_row_revision: 99,
    });
    expect(stale.error?.code).toBe("REVISION_CONFLICT");
    const done = await write("rate_workout", {
      request_id: "rate-cardio",
      workout_id: cardio.workout_id,
      session_rpe: 0,
      expected_row_revision: cardio.row_revision,
    });
    expect(done.result!.workout!.session_rpe).toBe(0);
  });

  it("refuses an unknown workout, a workout that is not completed and a value outside 0 to 10", async () => {
    const unknown = await write("rate_workout", {
      request_id: "rate-unknown",
      workout_id: "nope",
      session_rpe: 5,
    });
    expect(unknown.error?.code).toBe("WORKOUT_NOT_FOUND");
    const started = await write("start_workout", {
      request_id: "start-open",
      workout_date_local: "2026-10-20",
      timezone: "Europe/Berlin",
      session_name: "Offen",
    });
    const open = await write("rate_workout", {
      request_id: "rate-open",
      workout_id: started.result!.workout!.workout_id,
      session_rpe: 5,
    });
    expect(open.error?.code).toBe("INVALID_STATUS_TRANSITION");
    const result = (await client.callTool({
      name: "rate_workout",
      arguments: {
        request_id: "rate-11",
        workout_id: started.result!.workout!.workout_id,
        session_rpe: 11,
      },
    })) as CallToolResult;
    expect(result.isError).toBe(true);
  });
});

describe("rate_workout: a second value is a correction", () => {
  const rate = (
    service: WorkoutLoggingService,
    workoutId: string,
    rpe: number,
    id: string,
  ) =>
    service.execute("rate_workout", {
      request_id: id,
      workout_id: workoutId,
      session_rpe: rpe,
    }) as Promise<WriteResponse>;

  it("without the correction actor the second, different value is refused; with it, it is saved", async () => {
    const full = createFixtureLogging();
    const store = full.store;
    const make = (permissions: readonly ("write" | "correct_completed")[]) =>
      new WorkoutLoggingService({
        planner: DEFAULT_PLANNER,
        mode: "fixture",
        trackerId: "arnold-fixture-tracker",
        store,
        authorization: {
          async authorize(trackerId: string) {
            return {
              subject: "synthetic-fixture",
              trackerId,
              permissions,
              verified: true as const,
              kind: "fixture" as const,
            };
          },
        },
      });
    const plain = make(["write"]);
    const corrector = make(["write", "correct_completed"]);
    const saved = await plain.execute("log_workout", {
      request_id: crypto.randomUUID(),
      workout_date_local: "2026-10-20",
      timezone: "Europe/Berlin",
      plan_version_id: "fixture-plan-v1",
      session_id: "fixture-push",
      exercises: [
        { plan_item_id: "fixture-item-1", load_kg: 60 },
        { plan_item_id: "fixture-item-2", load_kg: 20 },
      ],
    });
    const id = saved.result!.workout!.workout_id;
    expect((await rate(plain, id, 6, "r1")).ok).toBe(true);
    const second = await rate(plain, id, 8, "r2");
    expect(second.ok).toBe(false);
    expect(second.error?.code).toBe("PERMISSION_DENIED");
    expect(
      (await store.read()).workouts.find((w) => w.workout_id === id)
        ?.session_rpe,
    ).toBe(6);
    const fixed = await rate(corrector, id, 8, "r3");
    expect(fixed.ok).toBe(true);
    expect(fixed.result!.workout!.session_rpe).toBe(8);
  });
});

describe("rate_workout before the account is set up", () => {
  it("answers SETUP_REQUIRED and runs nothing", async () => {
    const handlers = new Map<string, (...a: unknown[]) => Promise<unknown>>();
    const server = {
      registerTool(name: string, _c: unknown, h: never) {
        handlers.set(name, h);
        return {};
      },
    } as unknown as McpServer;
    let ran = false;
    gateUntilSetUp(server, {
      setupRequired: async () => true,
    } as unknown as OnboardingService).registerTool(
      "rate_workout",
      {},
      async () => {
        ran = true;
        return { content: [] };
      },
    );
    const result = (await handlers.get("rate_workout")!()) as {
      isError: boolean;
      _meta: { arnold: { code: string } };
    };
    expect(result.isError).toBe(true);
    expect(result._meta.arnold.code).toBe("SETUP_REQUIRED");
    expect(ran).toBe(false);
  });
});
