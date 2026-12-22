/**
 * OBP-005 over real Streamable HTTP: the proposal card edits the setup's
 * draft with `update_plan_draft`, reads alternatives with
 * `get_exercise_alternatives`, and `get_onboarding_state` shows the result.
 * The card reads results like `src/views/arnold-client.ts` (asCard).
 * Synthetic fixture data only.
 */
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  Client,
  StreamableHTTPClientTransport,
  type CallToolResult,
} from "@modelcontextprotocol/client";
import { randomUUID } from "node:crypto";
import type { Server } from "node:http";
import { createHttpApp } from "../src/server/http";
import { createFixtureOnboarding } from "../src/server/onboarding/fixture";
import { newTrackerDataset } from "../src/server/account/catalog";
import { planFixtureDataset } from "../src/server/plan/fixture";
import { requireToolAccess } from "../src/server/auth/tool-access";
import { OnboardingStateSchema } from "../src/shared/onboarding-contract";
import { PlanWriteResponseSchema } from "../src/shared/plan-contract";
import { ExerciseAlternativesSchema } from "../src/shared/exercise-alternatives-contract";
import { asCard } from "./fixtures/card-view";
import { NOTICE } from "./helpers/health-notice";

let client: Client;
let http: Server;

const rid = () => randomUUID();
const call = async (name: string, args: Record<string, unknown> = {}) =>
  asCard((await client.callTool({ name, arguments: args })) as CallToolResult);

beforeEach(async () => {
  const runtime = createFixtureOnboarding({
    dataset: newTrackerDataset(planFixtureDataset("empty").config.tracker_id),
  });
  http = createHttpApp({
    workoutRuntime: runtime,
    allowedHosts: ["127.0.0.1", "localhost"],
  }).listen(0, "127.0.0.1");
  await new Promise<void>((resolve, reject) => {
    http.once("listening", resolve);
    http.once("error", reject);
  });
  client = new Client({ name: "synthetic-proposal-tests", version: "1" });
  await client.connect(
    new StreamableHTTPClientTransport(
      new URL(
        `http://127.0.0.1:${(http.address() as { port: number }).port}/mcp`,
      ),
    ),
  );
});
afterEach(async () => {
  await client.close();
  await new Promise<void>((resolve) => http.close(() => resolve()));
});

async function proposed() {
  await call("start_arnold_onboarding", { request_id: rid() });
  await call("update_onboarding_profile", {
    request_id: rid(),
    profile: {
      path: "own_plan",
      person: {
        health_notice: NOTICE,
        sex: "female",
        body_weight_kg: 62,
        age_years: 34,
      },
      training: {
        primary_goal: "fat_loss",
        experience: "beginner",
        days_per_week: 1,
        session_minutes: 45,
        environment: "gym",
        avoided_exercise_ids: ["dumbbell-bench-press"],
      },
    },
  });
  const submitted = await call("submit_onboarding_plan_proposal", {
    request_id: rid(),
    name: "Ganzkörper",
    origin: "ai_proposal",
    sessions: [
      {
        session_name: "Ganzkörper",
        exercises: [
          {
            exercise_id: "bench-press",
            target_sets: 3,
            rep_min: 8,
            rep_max: 10,
          },
          {
            exercise_id: "leg-press",
            target_sets: 3,
            rep_min: 10,
            rep_max: 12,
          },
          { exercise_id: "push-up", target_sets: 2, rep_min: 8, rep_max: 12 },
        ],
      },
    ],
  });
  expect(submitted.isError, JSON.stringify(submitted.content)).toBeFalsy();
  return state();
}

const state = async () =>
  OnboardingStateSchema.parse(
    (await call("get_onboarding_state")).structuredContent,
  );

describe("the proposal card's tools", () => {
  it("publishes get_exercise_alternatives as a classified read for the app", async () => {
    expect(requireToolAccess("get_exercise_alternatives")).toBe(
      "ONBOARDING_PREVIEW",
    );
    const tool = (await client.listTools()).tools.find(
      (t) => t.name === "get_exercise_alternatives",
    )!;
    expect(tool).toBeDefined();
    expect(tool.annotations?.readOnlyHint).toBe(true);
    expect(tool._meta).toMatchObject({ ui: { visibility: ["app"] } });
    expect(JSON.stringify(tool.inputSchema)).toMatch(/plan_item_id/);
    // The identity comes from the token, never from an argument.
    expect(JSON.stringify(tool.inputSchema)).not.toMatch(
      /user_id|tracker_id|subject/,
    );
  });

  it("lets the card edit the proposed draft and the setup state follows", async () => {
    const before = await proposed();
    expect(before.session.status).toBe("REVIEWING_PLAN");
    expect(before.proposal!.cardio_recommended).toBe(true);
    const bench = before.plan!.sessions[0].exercises.find(
      (e) => e.exercise_id === "bench-press",
    )!;

    const alternatives = ExerciseAlternativesSchema.parse(
      (
        await call("get_exercise_alternatives", {
          plan_item_id: bench.plan_item_id,
        })
      ).structuredContent,
    );
    const ids = alternatives.alternatives.map((a) => a.exercise_id);
    expect(ids).not.toContain("dumbbell-bench-press");
    expect(ids).not.toContain("push-up");
    const choice = alternatives.alternatives[0].exercise_id;

    const written = PlanWriteResponseSchema.parse(
      (
        await call("update_plan_draft", {
          request_id: rid(),
          plan_version_id: before.plan!.plan_version_id,
          expected_row_revision: before.plan!.row_revision,
          edits: [
            {
              type: "replace_plan_exercise",
              plan_item_id: bench.plan_item_id,
              new_exercise_id: choice,
            },
            { type: "set_cardio_finisher", cardio_finisher_min: null },
          ],
        })
      ).structuredContent,
    );
    expect(written.ok, written.error?.message).toBe(true);

    const after = await state();
    expect(after.session.status).toBe("REVIEWING_PLAN");
    expect(after.plan!.row_revision).toBeGreaterThan(before.plan!.row_revision);
    const swapped = after.plan!.sessions[0].exercises.find(
      (e) => e.exercise_id === choice && e.status === "active",
    )!;
    expect(swapped.target_sets).toBe(3);
    expect(after.plan!.sessions[0].cardio_finisher_min ?? null).toBeNull();
    const details = after.proposal!.sessions[0].exercises.find(
      (e) => e.plan_item_id === swapped.plan_item_id,
    )!;
    expect(details.equipment_label).toBeTruthy();
    expect(after.progress.can_confirm_plan).toBe(true);
  });
});
