/**
 * B10: every tool tells the client whether it only reads, whether it can
 * destroy something and whether it reaches outside Arnold. A missing hint
 * fails here, in every server profile.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  Client,
  StreamableHTTPClientTransport,
} from "@modelcontextprotocol/client";
import type { Server } from "node:http";
import { createHttpApp } from "../src/server/http";
import { ARNOLD_INSTRUCTIONS } from "../src/server/mcp-arnold";
import { TOOL_ACCESS } from "../src/server/auth/tool-access";
import { CONFIRMATION_RULES } from "../src/server/auth/confirmation-rules";
import {
  TOOL_PRESENTATION,
  hintsFor,
  presentTool,
} from "../src/server/tool-annotations";
import { missingHints } from "./fixtures/tool-hints";

/**
 * What each writing tool does to what is stored, written down a second time
 * on purpose: a changed hint has to be changed here as well. Every tool that
 * is not listed only reads.
 */
const DESTRUCTIVE = [
  "activate_training_plan",
  "archive_plan_draft",
  "archive_training_goal",
  "cancel_onboarding",
  "cancel_plan_adjustment",
  "cancel_planned_run",
  "cancel_workout",
  "confirm_plan_adjustment",
  "delete_arnold_account",
  "log_body_weight",
  "rate_run",
  "rate_workout",
  "revise_onboarding_plan",
  "revoke_body_data_consent",
  "revoke_garmin_health_consent",
  "schedule_run_week",
  "set_body_data_consent",
  "set_garmin_health_consent",
  "unpair_garmin_watch",
  "update_mobility_profile",
  "update_planned_run",
  "update_run_profile",
  "update_set",
  "update_training_goal",
  "void_body_weight",
  "void_set",
  "void_workout",
];
const WRITING_ONLY_ADDS_OR_DRAFTS = [
  "build_onboarding_plan",
  "complete_workout",
  "confirm_onboarding_plan",
  "create_exercise",
  "create_plan_adjustment",
  "create_plan_version",
  "create_training_goal",
  "create_training_plan",
  "decline_training_offer",
  "finish_arnold_setup",
  "log_mobility",
  "log_run",
  "log_workout",
  "log_workout_sets",
  "mark_recap_seen",
  "pair_garmin_watch",
  "plan_run",
  "request_onboarding_plan",
  "show_arnold_onboarding",
  "start_workout",
  "submit_onboarding_plan_proposal",
  "update_onboarding_profile",
  "update_plan_draft",
];
const APP_ONLY = [
  "get_exercise_alternatives",
  "get_health_data",
  "get_plan_card",
  "get_workout",
  "mark_recap_seen",
  "set_body_data_consent",
];

let http: Server;
let client: Client;

beforeAll(async () => {
  http = createHttpApp({ env: {} }).listen(0, "127.0.0.1");
  await new Promise<void>((resolve, reject) => {
    http.once("listening", resolve);
    http.once("error", reject);
  });
  client = new Client({ name: "annotations", version: "1" });
  await client.connect(
    new StreamableHTTPClientTransport(
      new URL(
        `http://127.0.0.1:${(http.address() as { port: number }).port}/mcp`,
      ),
    ),
  );
});
afterAll(async () => {
  await client?.close();
  await new Promise<void>((resolve) => {
    http?.close(() => resolve());
    http?.closeAllConnections();
  });
});

describe("tool safety hints (default profile)", () => {
  it("sets readOnlyHint, destructiveHint and openWorldHint on every tool", async () => {
    const { tools } = await client.listTools();
    expect(tools.length).toBeGreaterThan(20);
    expect(missingHints(tools)).toEqual([]);
  });

  it("never marks a read-only tool as destructive", async () => {
    const { tools } = await client.listTools();
    for (const tool of tools)
      if (tool.annotations?.readOnlyHint)
        expect(tool.annotations.destructiveHint, tool.name).toBe(false);
  });

  it("publishes the expected hints and a title for every tool", async () => {
    const { tools } = await client.listTools();
    for (const tool of tools) {
      const destructive = DESTRUCTIVE.includes(tool.name);
      const writes =
        destructive || WRITING_ONLY_ADDS_OR_DRAFTS.includes(tool.name);
      expect(tool.annotations, tool.name).toMatchObject({
        readOnlyHint: !writes,
        destructiveHint: destructive,
        // Arnold only ever touches the caller's own account.
        openWorldHint: false,
      });
      expect(tool.title?.trim(), tool.name).toBeTruthy();
    }
    expect(new Set(tools.map((t) => t.title)).size).toBe(tools.length);
  });

  it("covers account and watch tools with the same table", () => {
    expect(Object.keys(TOOL_PRESENTATION).sort()).toEqual(
      Object.keys(TOOL_ACCESS).sort(),
    );
    for (const [name, entry] of Object.entries(TOOL_PRESENTATION)) {
      const hints = hintsFor(entry);
      expect(hints.destructiveHint, name).toBe(DESTRUCTIVE.includes(name));
      expect(hints.readOnlyHint, name).toBe(
        !DESTRUCTIVE.includes(name) &&
          !WRITING_ONLY_ADDS_OR_DRAFTS.includes(name),
      );
      // What needs a question in the chat can take something away.
      if (CONFIRMATION_RULES[name]?.rule === "ask_in_chat")
        expect(hints.destructiveHint, name).toBe(true);
    }
    expect(() => presentTool("not_in_the_table", {})).toThrow();
  });

  it("offers the cards' own tools to the cards only", async () => {
    const { tools } = await client.listTools();
    const hidden = tools
      .filter((tool) => {
        const ui = tool._meta?.ui as { visibility?: string[] } | undefined;
        return ui?.visibility && !ui.visibility.includes("model");
      })
      .map((tool) => tool.name);
    expect(hidden.sort()).toEqual(APP_ONLY);
  });

  it("keeps internal terms and over-broad triggers out of the texts", async () => {
    const { tools } = await client.listTools();
    for (const text of [
      ARNOLD_INSTRUCTIONS,
      ...tools.map((tool) => `${tool.name}: ${tool.description}`),
    ]) {
      expect(text).not.toMatch(
        /Fixture|Aktiver Modus|arnold\.dashboard|Analytics Engine|Tombstone|Planer v\d/i,
      );
      expect(text).not.toMatch(/IMMER zuerst|'Hallo'|egal womit/i);
    }
    // Error codes belong into the error answer; findings a tool returns are data.
    const codes = tools.flatMap((tool) =>
      [...(tool.description ?? "").matchAll(/\b[A-Z]{3,}(?:_[A-Z]+)+\b/g)].map(
        (m) => `${tool.name}: ${m[0]}`,
      ),
    );
    expect(codes.filter((c) => !c.includes(": PLAN_RULE_"))).toEqual([]);
  });

  it("covers every classified tool somewhere", async () => {
    const { tools } = await client.listTools();
    const listed = new Set(tools.map((tool) => tool.name));
    // The account tools exist only in the database profile.
    const connectedOnly = [
      "delete_arnold_account",
      "export_arnold_data",
      "get_arnold_stored_data",
      "pair_garmin_watch",
      "list_garmin_watches",
      "unpair_garmin_watch",
      "revoke_garmin_health_consent",
      "set_garmin_health_consent",
    ];
    expect(
      Object.keys(TOOL_ACCESS).filter(
        (name) => !listed.has(name) && !connectedOnly.includes(name),
      ),
    ).toEqual([]);
  });
});
