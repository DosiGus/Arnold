/**
 * W3-07a (ARN-WP, Handbuch 4.6 "Schreiben"): the internal entry
 * `createFromScaffold` writes a draft from a planned scaffold and the plan
 * its picks make, in one commitWrite transaction, and can check without
 * writing (dry run). Properties only, no planner numbers (OR-55 F15).
 */
import { describe, expect, it } from "vitest";
import type { PlanRule } from "../src/analytics/planner/types";
import { buildPlanFromPicks } from "../src/server/plan/build-from-picks";
import { harness } from "./fixtures/arnold-plan";
import {
  SCAFFOLD_CATALOG as CATALOG,
  SCAFFOLD_DATASET as DATASET,
  inputOf,
  scaffoldOf,
} from "./helpers/plan-scaffold";

const NOW = new Date("2026-12-04T09:00:00Z");

/** Rows a write leaves behind: plan rows, positions, runs, cardio. */
async function rowCounts(h: ReturnType<typeof harness>) {
  const data = await h.dataset();
  return {
    plans: data.plans.length,
    items: data.planItems.length,
    runs: data.planRunSessions.length,
    cardio: (data.planCardioSessions ?? []).length,
  };
}

/** A hard finding on every plan (planned mode), for "saved with a finding". */
const ALWAYS_HARD: PlanRule = {
  codes: ["no_rest_day"],
  check: () => [
    {
      code: "no_rest_day",
      message_de: "",
      fix_hint_de: null,
      drawback_de: null,
      scope: {},
      data: {},
    },
  ],
};

/**
 * An overridable finding on the first session of every plan (the only
 * overridable rule is the protected area; it names a session).
 */
const ALWAYS_OVERRIDABLE: PlanRule = {
  codes: ["protect_area_high_load"],
  check: (input) => [
    {
      code: "protect_area_high_load",
      message_de: "",
      fix_hint_de: null,
      drawback_de: null,
      scope: { session_id: input.plan.sessions[0]!.session_id },
      data: {},
    },
  ],
};

describe.each(["B01", "B22"])("createFromScaffold for %s", (id) => {
  const scaffold = scaffoldOf(id);

  it("writes version, bound scaffold, positions with slot_id, runs with placement and cardio in one write", async () => {
    const h = harness("empty", { dataset: DATASET, planner: "v2" });
    const input = inputOf(scaffold);
    const response = await h.plans.createFromScaffold(input);
    expect(response.ok, JSON.stringify(response.error)).toBe(true);
    const data = await h.dataset();
    const version = response.result!.plan!.version;
    expect(version.status).toBe("draft");
    const plan = data.plans.find(
      (p) => p.plan_version_id === version.plan_version_id,
    )!;
    expect(plan.week_scaffold?.kind).toBe("planned");
    const bindings =
      plan.week_scaffold?.kind === "planned" ? plan.week_scaffold.bindings : {};
    // Every bound session exists in the version, every key has its prefix.
    const sessionIds = new Set([
      ...version.sessions.map((s) => s.session_id),
      ...(version.run_sessions ?? []).map((s) => s.session_id),
      ...(version.cardio_sessions ?? []).map((s) => s.session_id),
    ]);
    for (const [key, sessionId] of Object.entries(bindings)) {
      expect(key).toMatch(/^[srcm]:/);
      expect(sessionIds.has(sessionId)).toBe(true);
    }
    // Every position carries the slot it was built for.
    const items = data.planItems.filter(
      (i) => i.plan_version_id === version.plan_version_id,
    );
    const built = input.built.strength.flatMap((s) => s.exercises);
    expect(built.length).toBeGreaterThan(0);
    expect(items.length).toBe(built.length);
    expect(items.map((i) => i.slot_id).sort()).toEqual(
      built.map((e) => e.slot_id).sort(),
    );
    // Runs keep placement and race flag; cardio sessions are rows of their own.
    const runs = data.planRunSessions.filter(
      (r) => r.plan_version_id === version.plan_version_id,
    );
    expect(runs.length).toBe(input.built.runs.length);
    for (const run of runs) {
      expect(run.placement).toBeDefined();
      expect(typeof run.is_race).toBe("boolean");
      if (run.placement === "after_strength")
        expect(
          version.sessions.some((s) => s.session_id === run.after_session_id),
        ).toBe(true);
    }
    expect(
      (data.planCardioSessions ?? []).filter(
        (c) => c.plan_version_id === version.plan_version_id,
      ).length,
    ).toBe(input.built.cardio.length);
    expect(response.result!.validation!.rule_mode).toBe("planned");
    // Audit: the plan, the draft, sessions and positions, one operation id.
    const audit = [...h.store.audit.events.values()];
    const events = audit.filter((e) => e.operation_id === "cfs-1");
    expect(events.map((e) => e.event_type)).toEqual(
      expect.arrayContaining(["PLAN_CREATED", "PLAN_DRAFT_CREATED"]),
    );
  });

  it("writes nothing in a dry run (row counts before and after are equal) and still checks", async () => {
    const h = harness("empty", {
      dataset: DATASET,
      planner: "v2",
      planRules: [ALWAYS_HARD],
    });
    const before = await rowCounts(h);
    const response = await h.plans.createFromScaffold(
      inputOf(scaffold, { dry_run: true }),
    );
    expect(response.ok, JSON.stringify(response.error)).toBe(true);
    expect(await rowCounts(h)).toEqual(before);
    expect(h.store.audit.events.size).toBe(0);
    const validation = response.result!.validation!;
    expect(validation.valid).toBe(false);
    expect(validation.errors.map((e) => e.code)).toContain(
      "PLAN_RULE_VIOLATION",
    );
    expect(response.result!.warnings.join(" ")).toContain("Trockenlauf");
    // The dry run left no receipt: the same request_id now writes.
    const written = await h.plans.createFromScaffold(inputOf(scaffold));
    expect(written.ok).toBe(true);
    expect(written.replayed).toBe(false);
  });

  it("returns the stored receipt for the same request_id without checking again", async () => {
    const h = harness("empty", { dataset: DATASET, planner: "v2" });
    const first = await h.plans.createFromScaffold(inputOf(scaffold));
    const counts = await rowCounts(h);
    const again = await h.plans.createFromScaffold(inputOf(scaffold));
    expect(again.ok).toBe(true);
    expect(again.replayed).toBe(true);
    expect(again.result).toEqual(first.result);
    expect(await rowCounts(h)).toEqual(counts);
    // Another payload under the same id is refused.
    const other = await h.plans.createFromScaffold(
      inputOf(scaffold, { name: "Anderer Plan" }),
    );
    expect(other.ok).toBe(false);
    expect(other.error!.code).toBe("DUPLICATE_OPERATION");
  });

  it("saves a draft with a finding; only activation blocks with PLAN_INVALID", async () => {
    const h = harness("empty", {
      dataset: DATASET,
      planner: "v2",
      planRules: [ALWAYS_HARD],
    });
    const response = await h.plans.createFromScaffold(inputOf(scaffold));
    expect(response.ok).toBe(true);
    const version = response.result!.plan!.version;
    expect(response.result!.validation!.valid).toBe(false);
    const activation = await h.write("activate_training_plan", {
      request_id: "act-1",
      plan_version_id: version.plan_version_id,
      expected_row_revision: version.row_revision,
      confirmation: {
        plan_version_id: version.plan_version_id,
        row_revision: version.row_revision,
        confirmed: true,
      },
    });
    expect(activation.ok).toBe(false);
    expect(activation.error!.code).toBe("PLAN_INVALID");
    expect(activation.error!.details.join(" ")).toContain("no_rest_day");
  });

  it("stores exceptions with the user's wording and the server's drawback; they lift the finding of the draft", async () => {
    const h = harness("empty", {
      dataset: DATASET,
      planner: "v2",
      planRules: [ALWAYS_OVERRIDABLE],
    });
    const input = inputOf(scaffold);
    const response = await h.plans.createFromScaffold({
      ...input,
      overrides: [
        {
          code: "protect_area_high_load",
          scope: { session_id: input.built.strength[0]!.session_key },
          user_wording: "Ich will trotz Schonung bewusst so trainieren.",
        },
      ],
    });
    expect(response.ok, JSON.stringify(response.error)).toBe(true);
    const validation = response.result!.validation!;
    expect(validation.valid).toBe(true);
    expect(validation.findings?.[0]?.status).toBe("overridden_pending");
    const data = await h.dataset();
    const plan = data.plans.find(
      (p) =>
        p.plan_version_id === response.result!.plan!.version.plan_version_id,
    )!;
    expect(plan.overrides).toHaveLength(1);
    expect(plan.overrides![0]!.drawback_de.length).toBeGreaterThan(0);
    expect(plan.overrides![0]!.plan_version).toBe(plan.plan_version_id);
  });

  it("refuses an exception without the user's wording and writes nothing", async () => {
    const h = harness("empty", { dataset: DATASET, planner: "v2" });
    const before = await rowCounts(h);
    const input = inputOf(scaffold);
    const response = await h.plans.createFromScaffold({
      ...input,
      overrides: [
        {
          code: "protect_area_high_load",
          scope: { session_id: input.built.strength[0]!.session_key },
          user_wording: "",
        },
      ],
    });
    expect(response.ok).toBe(false);
    expect(response.error!.code).toBe("OVERRIDE_REASON_MISSING");
    expect(await rowCounts(h)).toEqual(before);
  });
});

describe("createFromScaffold outside its route", () => {
  const scaffold = scaffoldOf("B01");

  it("is refused in route v1 and writes nothing", async () => {
    const h = harness("empty", { dataset: DATASET, planner: "v1" });
    const before = await rowCounts(h);
    const response = await h.plans.createFromScaffold(inputOf(scaffold));
    expect(response.ok).toBe(false);
    expect(response.error!.code).toBe("VALIDATION_ERROR");
    expect(await rowCounts(h)).toEqual(before);
  });

  it("refuses an analysis scaffold", async () => {
    const h = harness("empty", { dataset: DATASET, planner: "v2" });
    const response = await h.plans.createFromScaffold(
      inputOf(scaffold, {
        scaffold: {
          format: 1,
          kind: "analysis",
          reason: "own_plan",
          planner_version: scaffold.planner_version,
          created_at_utc: NOW.toISOString(),
        },
      }),
    );
    expect(response.ok).toBe(false);
    expect(response.error!.code).toBe("VALIDATION_ERROR");
  });

  it("reports picks it could not take as they were instead of dropping them", async () => {
    const h = harness("empty", { dataset: DATASET, planner: "v2" });
    const slot = scaffold.template.sessions[0]!.slots[0]!;
    const first = buildPlanFromPicks(scaffold, [], CATALOG).strength[0]!
      .exercises[0]!.exercise_id;
    const built = buildPlanFromPicks(
      scaffold,
      [
        { slot_id: "S99-1", exercise_id: first },
        { slot_id: slot.slot_id, exercise_id: first },
        { slot_id: slot.slot_id, exercise_id: first },
      ],
      CATALOG,
    );
    const response = await h.plans.createFromScaffold(
      inputOf(scaffold, { built }),
    );
    expect(response.ok).toBe(true);
    const warnings = response.result!.warnings.join(" ");
    expect(warnings).toContain("S99-1");
    expect(warnings).toContain(slot.slot_id);
  });
});
