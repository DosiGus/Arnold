/**
 * W3-07b (ARN-WP, E5 W3-2) against the real test Postgres: an exception set
 * with `update_plan_draft` is stored on the version row in the same
 * transaction as its audit event and receipt; the audit rows never hold the
 * user's words (I-11); a repeated request returns the receipt; a derived
 * draft keeps scaffold and exception; removing it writes its own event;
 * another account sees nothing. The tests hand in their own rule (the rule
 * files are merged in parallel). All values are invented.
 */
import { afterAll, describe, expect, it } from "vitest";
import type { PlanRule } from "../src/analytics/planner/types";
import { TrainingPlanService } from "../src/server/plan/service";
import { appDatabase, asOwner, newAccount } from "./fixtures/arnold-db.js";
import { NO_SETUP } from "./fixtures/arnold-plan";
import { inputOf, scaffoldOf } from "./helpers/plan-scaffold";

const db = appDatabase();
afterAll(() => db.close());

const MARKER = "QUOKKAWORT";
const WORDS = `Ich will das so, ${MARKER}, auch wenn es länger dauert.`;

/** The protected area (the only overridable rule), at the first session. */
const FIRST_PROTECTED: PlanRule = {
  codes: ["protect_area_high_load"],
  check: (input) =>
    input.plan.sessions.slice(0, 1).map((s) => ({
      code: "protect_area_high_load",
      message_de: "",
      fix_hint_de: null,
      drawback_de: null,
      scope: { session_id: s.session_id },
      data: {},
    })),
};

async function v2Account() {
  const account = await newAccount(db);
  const authorization = {
    authorize: async () => ({
      subject: account.userId,
      trackerId: account.trackerId,
      verified: true as const,
      kind: "authenticated" as const,
      permissions: ["write" as const, "correct_completed" as const],
    }),
  };
  const plans = new TrainingPlanService({
    planner: "v2",
    planRules: [FIRST_PROTECTED],
    mode: "database",
    trackerId: account.trackerId,
    store: account.store,
    authorization,
  });
  plans.usePlannerProfileSource(NO_SETUP);
  return { ...account, plans };
}

/** The audit rows of a user as stored (owner view, for the test only). */
const auditRows = (userId: string) =>
  asOwner(
    async (client) =>
      (
        await client.query(
          `select event_type, event::text as event from arnold.audit_events where user_id = $1`,
          [userId],
        )
      ).rows as { event_type: string; event: string }[],
  );

describe("exceptions in the database", () => {
  it("stores, replays, copies and removes an exception; the audit rows never hold the words", async () => {
    const account = await v2Account();
    const created = await account.plans.createFromScaffold(
      inputOf(scaffoldOf("B22"), { request_id: "db-ov-cfs" }),
    );
    expect(created.ok, JSON.stringify(created.error)).toBe(true);
    const version = created.result!.plan!.version;
    expect(created.result!.validation!.activatable).toBe(false);
    const scope = { session_id: version.sessions[0]!.session_id };

    const request = {
      request_id: "db-ov-set",
      plan_version_id: version.plan_version_id,
      expected_row_revision: version.row_revision,
      edits: [
        {
          type: "set_plan_override",
          code: "protect_area_high_load",
          scope,
          user_wording: WORDS,
        },
      ],
    };
    const set = await account.plans.execute("update_plan_draft", request);
    expect(set.ok, JSON.stringify(set.error)).toBe(true);
    expect(set.result!.validation!.activatable).toBe(true);

    // Read back from Postgres: words, drawback, version of recording.
    const data = await account.store.read();
    const row = data.plans.find(
      (p) => p.plan_version_id === version.plan_version_id,
    )!;
    expect(row.overrides).toHaveLength(1);
    expect(row.overrides![0]).toMatchObject({
      code: "protect_area_high_load",
      scope,
      user_wording: WORDS,
      plan_version: version.plan_version_id,
    });
    expect(row.overrides![0]!.drawback_de.length).toBeGreaterThan(0);
    const checked = await account.plans.validate({
      plan_version_id: version.plan_version_id,
    });
    expect(checked.findings?.[0]?.status).toBe("overridden_pending");

    // The same request returns its receipt and writes nothing twice.
    const again = await account.plans.execute("update_plan_draft", request);
    expect(again.replayed).toBe(true);

    let audit = await auditRows(account.userId);
    expect(
      audit.filter((r) => r.event_type === "PLAN_OVERRIDE_RECORDED"),
    ).toHaveLength(1);
    expect(audit.some((r) => r.event.includes(MARKER))).toBe(false);

    // A derived draft of the family keeps scaffold and exception.
    const derived = await account.plans.execute("create_plan_version", {
      request_id: "db-ov-derive",
      source_plan_version_id: version.plan_version_id,
    });
    expect(derived.ok, JSON.stringify(derived.error)).toBe(true);
    const copy = (await account.store.read()).plans.find(
      (p) =>
        p.plan_version_id === derived.result!.plan!.version.plan_version_id,
    )!;
    expect(copy.week_scaffold?.kind).toBe("planned");
    expect(copy.overrides?.[0]?.user_wording).toBe(WORDS);
    expect(copy.overrides?.[0]?.plan_version).toBe(version.plan_version_id);

    // Removing it writes its own event, again without the words.
    const current = set.result!.plan!.version;
    const removed = await account.plans.execute("update_plan_draft", {
      request_id: "db-ov-remove",
      plan_version_id: current.plan_version_id,
      expected_row_revision: current.row_revision,
      edits: [
        { type: "remove_plan_override", code: "protect_area_high_load", scope },
      ],
    });
    expect(removed.ok, JSON.stringify(removed.error)).toBe(true);
    expect(
      (await account.store.read()).plans.find(
        (p) => p.plan_version_id === version.plan_version_id,
      )!.overrides,
    ).toBeUndefined();
    audit = await auditRows(account.userId);
    expect(audit.map((r) => r.event_type)).toContain("PLAN_OVERRIDE_REMOVED");
    expect(audit.some((r) => r.event.includes(MARKER))).toBe(false);

    // Another account sees nothing of it.
    const other = await v2Account();
    expect(
      (await other.store.read()).plans.some(
        (p) => p.plan_version_id === version.plan_version_id,
      ),
    ).toBe(false);
  });

  it("refuses an unknown session in the scope and stores nothing (OR-63 A4)", async () => {
    const account = await v2Account();
    const created = await account.plans.createFromScaffold(
      inputOf(scaffoldOf("B22"), { request_id: "db-ov-a4" }),
    );
    const version = created.result!.plan!.version;
    const response = await account.plans.execute("update_plan_draft", {
      request_id: "db-ov-a4-set",
      plan_version_id: version.plan_version_id,
      expected_row_revision: version.row_revision,
      edits: [
        {
          type: "set_plan_override",
          code: "protect_area_high_load",
          scope: { session_id: "keine-einheit" },
          user_wording: WORDS,
        },
      ],
    });
    expect(response.ok).toBe(false);
    expect(response.error!.code).toBe("OVERRIDE_NOT_ALLOWED");
    const row = (await account.store.read()).plans.find(
      (p) => p.plan_version_id === version.plan_version_id,
    )!;
    expect(row.overrides).toBeUndefined();
    expect(row.row_revision).toBe(version.row_revision);
  });
});
