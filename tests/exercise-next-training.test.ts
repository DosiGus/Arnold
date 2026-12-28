/**
 * What an answer about a plateau or records needs without the plugin skills:
 * the exercise progress carries Arnold's own recommendation, and the texts
 * lead to the records card.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  Client,
  StreamableHTTPClientTransport,
  type CallToolResult,
} from "@modelcontextprotocol/client";
import type { Server } from "node:http";
import { createHttpApp } from "../src/server/http";
import { ARNOLD_INSTRUCTIONS } from "../src/server/mcp-arnold";
import { StaticArnoldDataSource } from "../src/server/arnold-source";
import { demoHistoryDataset } from "../src/server/plan/demo-history";
import { ArnoldExerciseProgressViewSchema } from "../src/shared/arnold-view";
import {
  ArnoldDatasetSchema,
  type ArnoldDataset,
} from "../src/shared/arnold-schema-v1";
import { WorkoutContextSchema } from "../src/shared/workout-contract";
import { asCard } from "./fixtures/card-view";

const BENCH = "plan-fx-bench";
const today = new Date().toISOString().slice(0, 10);
const history = demoHistoryDataset(today);
/** The same history, but the bench press never moves: 80 kg, 7 repetitions. */
const plateau: ArnoldDataset = ArnoldDatasetSchema.parse({
  ...history,
  sets: history.sets.map((s) =>
    s.exercise_id === BENCH ? { ...s, load_kg: 80, reps: 7 } : s,
  ),
});

const source = new StaticArnoldDataSource(plateau);
let client: Client;
let http: Server;
beforeAll(async () => {
  http = createHttpApp({ arnoldSource: source }).listen(0, "127.0.0.1");
  await new Promise<void>((resolve) => http.once("listening", resolve));
  const { port } = http.address() as { port: number };
  client = new Client({ name: "next-training-tests", version: "1.0.0" });
  await client.connect(
    new StreamableHTTPClientTransport(new URL(`http://127.0.0.1:${port}/mcp`)),
  );
});
afterAll(async () => {
  await client?.close();
  await new Promise<void>((resolve) => {
    http?.close(() => resolve());
    http?.closeAllConnections();
  });
});

const progress = async (args: Record<string, unknown>) => {
  const raw = (await client.callTool({
    name: "get_arnold_exercise_progress",
    arguments: args,
  })) as CallToolResult;
  const view = ArnoldExerciseProgressViewSchema.parse(
    asCard(raw).structuredContent,
  );
  // The model reads structuredContent, not the card's part of the answer.
  expect(
    (raw.structuredContent as { next_training?: unknown }).next_training,
  ).toEqual(view.next_training);
  return view;
};

describe("next_training in the exercise progress", () => {
  it("names the lighter weight on a plateau, as get_next_workout does", async () => {
    const [next, ...others] =
      (await progress({ exercise_id: BENCH })).next_training ?? [];
    expect(others).toEqual([]);
    expect(next.progression).toMatchObject({
      decision: "reduce",
      reason: "stalled",
      change_kg: -7.5,
    });
    expect(new Set(next.sets.map((s) => s.load_kg))).toEqual(new Set([72.5]));

    const workout = WorkoutContextSchema.parse(
      asCard(
        (await client.callTool({
          name: "get_next_workout",
          arguments: {},
        })) as CallToolResult,
      ).structuredContent,
    );
    const proposed = workout.proposals
      .flatMap((p) => p.exercises)
      .find((e) => e.exercise_id === BENCH)!;
    expect(next.sets).toEqual(proposed.sets);
    expect(proposed.progression).toMatchObject(next.progression);
  });

  it("does not depend on the period asked for", async () => {
    const all = await progress({ exercise_id: BENCH });
    const old = await progress({
      exercise_id: BENCH,
      from: "2026-01-01",
      to: "2026-01-31",
    });
    expect(old.empty).toBe(true);
    expect(old.next_training).toEqual(all.next_training);
  });

  it("is absent for an exercise outside the plan", async () => {
    const view = await progress({ exercise_id: "plan-fx-dip" });
    expect(view.next_training).toBeUndefined();
  });

  it("is absent without an active plan", async () => {
    source.setDataset(
      ArnoldDatasetSchema.parse({
        ...plateau,
        plans: plateau.plans.map((p) => ({
          ...p,
          status: "archived",
          retired_at_utc: p.retired_at_utc ?? p.updated_at_utc,
        })),
      }),
    );
    try {
      const view = await progress({ exercise_id: BENCH });
      expect(view.next_training).toBeUndefined();
    } finally {
      source.setDataset(plateau);
    }
  });
});

describe("records lead to the card", () => {
  it("says so in the instructions and at the reading tool", async () => {
    expect(ARNOLD_INSTRUCTIONS).toContain(
      "„Zeig mir meine Rekorde.“: die Karte records mit show_arnold_dashboard",
    );
    const { tools } = await client.listTools();
    const text = tools.find(
      (t) => t.name === "get_arnold_dashboard",
    )?.description;
    expect(text).toContain("stattdessen show_arnold_dashboard");
  });
});
