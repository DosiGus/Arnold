/**
 * W3-07b (ARN-WP, Handbuch 4.14 "Ausnahme speichern", 4.6, A1 5, D-006,
 * U-b-32, I-11): `update_plan_draft` takes `set_plan_override` and
 * `remove_plan_override` in route v2. An exception with the user's words
 * lifts an open overridable finding (`overridden_pending`, after activation
 * `overridden`); the server sets the drawback; the audit trail and the log
 * never carry the words. Route v1 refuses the edits as before. The rule
 * files are still empty or parallel (W3-02…04), so every test hands in its
 * own rules. OR-63 A1 (week state on read, edit and activation) and A4
 * (unknown session refused) are covered here too. Invented data only.
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { DRAWBACKS } from "../src/analytics/plan-rules/codes";
import type {
  OverrideScope,
  PlanRule,
  PlanRuleCode,
  PlannerState,
} from "../src/analytics/planner/types";
import type { TrainingPlanVersion } from "../src/shared/plan-contract";
import { draft, harness, session } from "./fixtures/arnold-plan";
import { inputOf, SCAFFOLD_DATASET, scaffoldOf } from "./helpers/plan-scaffold";
import { PLANNER_MODES } from "./helpers/planner-modes";

type RuleInput = Parameters<PlanRule["check"]>[0];

afterEach(() => vi.restoreAllMocks());

/** A rule that reports `code` at every place `places` names. */
const ruleAt = (
  code: PlanRuleCode,
  places: (input: RuleInput) => OverrideScope[],
  data: Record<string, string | number | boolean | null> = {},
): PlanRule => ({
  codes: [code],
  check: (input) =>
    places(input).map((scope) => ({
      code,
      message_de: "",
      fix_hint_de: null,
      drawback_de: null,
      scope,
      data,
    })),
});

/** The run after heavy legs, at the first run of the plan (Abnahme W3-07b). */
const RUN_AFTER_LEGS = ruleAt("run_inside_heavy_leg_session", (input) =>
  input.plan.runs.slice(0, 1).map((run) => ({
    run_session_id: run.session_id,
    weekday: run.weekday ?? 1,
  })),
);

/** Too long, only at the first strength session. */
const FIRST_TOO_LONG = ruleAt("time_budget_exceeded", (input) =>
  input.plan.sessions.slice(0, 1).map((s) => ({ session_id: s.session_id })),
);

const GROUPS = ["chest", "back", "shoulders", "arms", "core", "legs"] as const;
/** Six open overridable findings, one per muscle group. */
const SIX_GROUPS = ruleAt("weekly_sets_out_of_tolerance", () =>
  GROUPS.map((muscle_group) => ({ muscle_group })),
);

const ALWAYS_HARD = ruleAt("no_rest_day", () => [{}]);

const WORDS = "Ich laufe bewusst nach dem Beintag, das passt mir so.";

/** A route v2 draft from a planned scaffold (B22: strength and runs). */
async function plannedDraft(rules: readonly PlanRule[]) {
  const h = harness("empty", {
    dataset: SCAFFOLD_DATASET,
    planner: "v2",
    planRules: rules,
  });
  const created = await h.plans.createFromScaffold(
    inputOf(scaffoldOf("B22"), { request_id: "cfs-ov" }),
  );
  expect(created.ok, JSON.stringify(created.error)).toBe(true);
  return { h, version: created.result!.plan!.version };
}

const confirmOf = (version: TrainingPlanVersion) => ({
  request_id: `act-${version.plan_version_id}-${version.row_revision}`,
  plan_version_id: version.plan_version_id,
  expected_row_revision: version.row_revision,
  confirmation: {
    plan_version_id: version.plan_version_id,
    row_revision: version.row_revision,
    confirmed: true,
  },
});

let requests = 0;
const editsOn = (version: TrainingPlanVersion, edits: unknown[]) => ({
  request_id: `ov-${++requests}`,
  plan_version_id: version.plan_version_id,
  expected_row_revision: version.row_revision,
  edits,
});

/** The open finding of `code` in a validation result. */
const findingOf = (
  validation: { findings?: { code: string; scope: OverrideScope }[] } | null,
  code: string,
) => validation?.findings?.find((f) => f.code === code);

describe("set_plan_override (route v2)", () => {
  it("an exception with the user's words lifts the block of run_inside_heavy_leg_session and shows the drawback", async () => {
    const { h, version } = await plannedDraft([RUN_AFTER_LEGS]);
    const before = await h.plans.validate({
      plan_version_id: version.plan_version_id,
    });
    expect(before.activatable).toBe(false);
    const open = findingOf(before, "run_inside_heavy_leg_session")!;
    expect(open).toBeDefined();

    const result = await h.ok(
      "update_plan_draft",
      editsOn(version, [
        {
          type: "set_plan_override",
          code: "run_inside_heavy_leg_session",
          scope: open.scope,
          user_wording: `  ${WORDS}  `,
        },
      ]),
    );
    const validation = result.validation!;
    expect(validation.valid).toBe(true);
    expect(validation.activatable).toBe(true);
    expect(
      findingOf(validation, "run_inside_heavy_leg_session") as unknown as {
        status: string;
      },
    ).toMatchObject({ status: "overridden_pending" });
    // The plan card's view: words as said (trimmed), drawback by the server.
    const view = result.plan!.version.overrides!;
    expect(view).toHaveLength(1);
    expect(view[0]).toMatchObject({
      code: "run_inside_heavy_leg_session",
      scope: open.scope,
      user_wording: WORDS,
      drawback_de: DRAWBACKS.run_inside_heavy_leg_session,
    });
    expect(result.changes.map((c) => c.kind)).toContain("override_recorded");
    // Stored on the version row with time and version of the recording.
    const stored = (await h.dataset()).plans.find(
      (p) => p.plan_version_id === version.plan_version_id,
    )!;
    expect(stored.overrides![0]!.plan_version).toBe(version.plan_version_id);
    expect(stored.overrides![0]!.created_at).toBeTruthy();

    // Valid with "Plan bestätigen": after activation the status is overridden.
    const activated = await h.ok(
      "activate_training_plan",
      confirmOf(result.plan!.version),
    );
    expect(activated.plan!.version.status).toBe("active");
    const after = await h.plans.validate({
      plan_version_id: version.plan_version_id,
    });
    expect(
      findingOf(after, "run_inside_heavy_leg_session") as unknown as {
        status: string;
      },
    ).toMatchObject({ status: "overridden" });
  });

  it("records PLAN_OVERRIDE_RECORDED without the words and never logs them (W3-7)", async () => {
    const MARKER = "ZEBRAWORT";
    const lines: string[] = [];
    for (const method of ["log", "error", "warn", "info", "debug"] as const)
      vi.spyOn(console, method).mockImplementation((...args: unknown[]) => {
        lines.push(args.map(String).join(" "));
      });
    vi.spyOn(process.stdout, "write").mockImplementation((chunk: unknown) => {
      lines.push(String(chunk));
      return true;
    });
    vi.spyOn(process.stderr, "write").mockImplementation((chunk: unknown) => {
      lines.push(String(chunk));
      return true;
    });
    const { h, version } = await plannedDraft([RUN_AFTER_LEGS]);
    const open = findingOf(
      await h.plans.validate({ plan_version_id: version.plan_version_id }),
      "run_inside_heavy_leg_session",
    )!;
    const result = await h.ok(
      "update_plan_draft",
      editsOn(version, [
        {
          type: "set_plan_override",
          code: "run_inside_heavy_leg_session",
          scope: open.scope,
          user_wording: `Mir egal, ${MARKER}, ich will das so.`,
        },
      ]),
    );
    // A refused one with the words in it says nothing of them either.
    const refused = await h.write(
      "update_plan_draft",
      editsOn(result.plan!.version, [
        {
          type: "set_plan_override",
          code: "hard_units_exceeded",
          user_wording: `${MARKER} `.repeat(40),
        },
      ]),
    );
    expect(refused.error!.code).toBe("OVERRIDE_REASON_MISSING");
    expect(JSON.stringify(refused.error)).not.toContain(MARKER);

    const events = [...h.store.audit.events.values()];
    const recorded = events.filter(
      (e) => e.event_type === "PLAN_OVERRIDE_RECORDED",
    );
    expect(recorded).toHaveLength(1);
    expect(recorded[0]!.entity_id).toBe(version.plan_version_id);
    expect(recorded[0]!.changed_fields[0]).toContain(
      "run_inside_heavy_leg_session",
    );
    expect(JSON.stringify(events)).not.toContain(MARKER);
    expect(JSON.stringify(result.changes)).not.toContain(MARKER);
    expect(lines.join("\n")).not.toContain(MARKER);
  });

  it("refuses a sixth exception with OVERRIDE_LIMIT_EXCEEDED and stores nothing", async () => {
    const { h, version } = await plannedDraft([SIX_GROUPS]);
    const five = GROUPS.slice(0, 5).map((muscle_group) => ({
      type: "set_plan_override",
      code: "weekly_sets_out_of_tolerance",
      scope: { muscle_group },
      user_wording: "So viele Sätze will ich hier haben.",
    }));
    const first = await h.ok("update_plan_draft", editsOn(version, five));
    expect(first.plan!.version.overrides).toHaveLength(5);
    const sixth = await h.write(
      "update_plan_draft",
      editsOn(first.plan!.version, [
        {
          type: "set_plan_override",
          code: "weekly_sets_out_of_tolerance",
          scope: { muscle_group: "legs" },
          user_wording: "Auch hier will ich das so.",
        },
      ]),
    );
    expect(sixth.ok).toBe(false);
    expect(sixth.error!.code).toBe("OVERRIDE_LIMIT_EXCEEDED");
    const stored = (await h.dataset()).plans.find(
      (p) => p.plan_version_id === version.plan_version_id,
    )!;
    expect(stored.overrides).toHaveLength(5);
    expect(stored.row_revision).toBe(first.plan!.version.row_revision);
  });

  it("refuses an exception for a hard rule with OVERRIDE_NOT_ALLOWED and a fix hint", async () => {
    const { h, version } = await plannedDraft([ALWAYS_HARD]);
    const error = await h.fails(
      "update_plan_draft",
      editsOn(version, [
        {
          type: "set_plan_override",
          code: "no_rest_day",
          user_wording: "Ich brauche keinen Ruhetag.",
        },
      ]),
    );
    expect(error.code).toBe("OVERRIDE_NOT_ALLOWED");
    expect(error.message.length).toBeGreaterThan(0);
  });

  it("refuses words outside 5–200 characters with OVERRIDE_REASON_MISSING", async () => {
    const { h, version } = await plannedDraft([RUN_AFTER_LEGS]);
    for (const user_wording of ["ok", " ".repeat(10), "x".repeat(201)]) {
      const error = await h.fails(
        "update_plan_draft",
        editsOn(version, [
          {
            type: "set_plan_override",
            code: "hard_units_exceeded",
            user_wording,
          },
        ]),
      );
      expect(error.code).toBe("OVERRIDE_REASON_MISSING");
    }
  });

  it("refuses the same code and place twice (OR-58 Nr. 4)", async () => {
    const { h, version } = await plannedDraft([FIRST_TOO_LONG]);
    const scope = { session_id: version.sessions[0]!.session_id };
    const edit = {
      type: "set_plan_override",
      code: "time_budget_exceeded",
      scope,
      user_wording: "Ich nehme mir die Zeit dafür.",
    };
    const error = await h.fails(
      "update_plan_draft",
      editsOn(version, [edit, edit]),
    );
    expect(error.code).toBe("OVERRIDE_NOT_ALLOWED");
  });

  it("OR-63 A4: refuses a scope with an unknown session or run with OVERRIDE_NOT_ALLOWED, not override_unused", async () => {
    const { h, version } = await plannedDraft([FIRST_TOO_LONG, RUN_AFTER_LEGS]);
    const unknownSession = await h.fails(
      "update_plan_draft",
      editsOn(version, [
        {
          type: "set_plan_override",
          code: "time_budget_exceeded",
          scope: { session_id: "gibt-es-nicht" },
          user_wording: "Ich nehme mir die Zeit dafür.",
        },
      ]),
    );
    expect(unknownSession.code).toBe("OVERRIDE_NOT_ALLOWED");
    const unknownRun = await h.fails(
      "update_plan_draft",
      editsOn(version, [
        {
          type: "set_plan_override",
          code: "run_inside_heavy_leg_session",
          // A strength session is no run.
          scope: {
            run_session_id: version.sessions[0]!.session_id,
            weekday: 1,
          },
          user_wording: WORDS,
        },
      ]),
    );
    expect(unknownRun.code).toBe("OVERRIDE_NOT_ALLOWED");
    const stored = (await h.dataset()).plans.find(
      (p) => p.plan_version_id === version.plan_version_id,
    )!;
    expect(stored.overrides).toBeUndefined();
    expect(stored.row_revision).toBe(version.row_revision);
  });

  it("stores nothing where no open finding is, with the hint override_unused", async () => {
    const { h, version } = await plannedDraft([FIRST_TOO_LONG]);
    expect(version.sessions.length).toBeGreaterThan(1);
    const result = await h.ok(
      "update_plan_draft",
      editsOn(version, [
        {
          type: "set_plan_override",
          code: "time_budget_exceeded",
          scope: { session_id: version.sessions[1]!.session_id },
          user_wording: "Ich nehme mir die Zeit dafür.",
        },
      ]),
    );
    expect(result.plan!.version.overrides).toBeUndefined();
    expect(result.warnings.join(" ")).toContain("override_unused");
    expect(result.warnings.join(" ")).not.toContain("Zeit dafür");
    expect(result.changes.map((c) => c.kind)).not.toContain(
      "override_recorded",
    );
    expect(
      [...h.store.audit.events.values()].some(
        (e) => e.event_type === "PLAN_OVERRIDE_RECORDED",
      ),
    ).toBe(false);
    const stored = (await h.dataset()).plans.find(
      (p) => p.plan_version_id === version.plan_version_id,
    )!;
    expect(stored.overrides).toBeUndefined();
  });

  it("refuses an exception on a draft without a planned scaffold (analysis mode)", async () => {
    const h = harness("active_ppl", { planner: "v2" });
    const version = await draft(h, [session("Training A")]);
    const error = await h.fails(
      "update_plan_draft",
      editsOn(version, [
        {
          type: "set_plan_override",
          code: "hard_units_exceeded",
          user_wording: "Ich will das trotzdem so.",
        },
      ]),
    );
    expect(error.code).toBe("OVERRIDE_NOT_ALLOWED");
  });
});

describe("remove_plan_override (route v2)", () => {
  it("takes the exception off, records PLAN_OVERRIDE_REMOVED and the finding is open again", async () => {
    const { h, version } = await plannedDraft([FIRST_TOO_LONG]);
    const scope = { session_id: version.sessions[0]!.session_id };
    const set = await h.ok(
      "update_plan_draft",
      editsOn(version, [
        {
          type: "set_plan_override",
          code: "time_budget_exceeded",
          scope,
          user_wording: "Ich nehme mir die Zeit dafür.",
        },
      ]),
    );
    expect(set.validation!.activatable).toBe(true);
    const removed = await h.ok(
      "update_plan_draft",
      editsOn(set.plan!.version, [
        { type: "remove_plan_override", code: "time_budget_exceeded", scope },
      ]),
    );
    expect(removed.plan!.version.overrides).toBeUndefined();
    expect(removed.validation!.activatable).toBe(false);
    expect(removed.changes.map((c) => c.kind)).toContain("override_removed");
    const events = [...h.store.audit.events.values()];
    expect(events.map((e) => e.event_type)).toContain("PLAN_OVERRIDE_REMOVED");
    expect(JSON.stringify(events)).not.toContain("Zeit dafür");
    // One that does not exist is refused, never skipped.
    const error = await h.fails(
      "update_plan_draft",
      editsOn(removed.plan!.version, [
        { type: "remove_plan_override", code: "time_budget_exceeded", scope },
      ]),
    );
    expect(error.code).toBe("VALIDATION_ERROR");
  });
});

describe("compare_plan_versions names exceptions", () => {
  it("shows a recorded exception in changes and headline, without the words", async () => {
    const { h, version } = await plannedDraft([FIRST_TOO_LONG]);
    const derived = await h.ok("create_plan_version", {
      request_id: "ov-derive",
      source_plan_version_id: version.plan_version_id,
    });
    const copy = derived.plan!.version;
    await h.ok(
      "update_plan_draft",
      editsOn(copy, [
        {
          type: "set_plan_override",
          code: "time_budget_exceeded",
          scope: { session_id: copy.sessions[0]!.session_id },
          user_wording: "Ich nehme mir die Zeit dafür.",
        },
      ]),
    );
    const comparison = await h.plans.compare({
      from_plan_version_id: version.plan_version_id,
      to_plan_version_id: copy.plan_version_id,
    });
    expect(comparison.changes.map((c) => c.kind)).toEqual([
      "override_recorded",
    ]);
    expect(comparison.headline).toEqual(["1 Ausnahme aufgenommen"]);
    expect(JSON.stringify(comparison)).not.toContain("Zeit dafür");
  });
});

describe.each(PLANNER_MODES)("exception edits, planner %s", (planner) => {
  it(
    planner === "v1"
      ? "route v1 refuses them with VALIDATION_ERROR as before"
      : "route v2 takes them",
    async () => {
      // The same stored draft with a planned scaffold, read by either route.
      const { h: source, version } = await plannedDraft([FIRST_TOO_LONG]);
      const h = harness("empty", {
        dataset: await source.dataset(),
        planner,
        planRules: [FIRST_TOO_LONG],
      });
      const response = await h.write(
        "update_plan_draft",
        editsOn(version, [
          {
            type: "set_plan_override",
            code: "time_budget_exceeded",
            scope: { session_id: version.sessions[0]!.session_id },
            user_wording: "Ich nehme mir die Zeit dafür.",
          },
        ]),
      );
      if (planner === "v1") {
        expect(response.ok).toBe(false);
        expect(response.error!.code).toBe("VALIDATION_ERROR");
        expect(response.error!.message).toContain("set_plan_override");
      } else {
        expect(response.ok, JSON.stringify(response.error)).toBe(true);
        expect(response.result!.plan!.version.overrides).toHaveLength(1);
      }
    },
  );
});

describe("OR-63 A1: the plan check always gets the week state in route v2", () => {
  it("passes week_state on read, edit and activation", async () => {
    const seen: Array<{ step: string; state: PlannerState | null }> = [];
    let step = "create";
    const SPY: PlanRule = {
      codes: ["hard_units_exceeded"],
      check: (input) => {
        seen.push({ step, state: input.context.week_state });
        return [];
      },
    };
    const { h, version } = await plannedDraft([SPY]);
    step = "read";
    await h.plans.getPlan({ plan_version_id: version.plan_version_id });
    step = "validate";
    await h.plans.validate({ plan_version_id: version.plan_version_id });
    step = "edit";
    const edited = await h.ok(
      "update_plan_draft",
      editsOn(version, [
        {
          type: "update_plan_metadata",
          name: "Plan mit Woche",
        },
      ]),
    );
    step = "activate";
    await h.ok("activate_training_plan", confirmOf(edited.plan!.version));
    for (const wanted of ["read", "validate", "edit", "activate"]) {
      const calls = seen.filter((s) => s.step === wanted);
      expect(calls.length, wanted).toBeGreaterThan(0);
      for (const call of calls) expect(call.state, wanted).not.toBeNull();
    }
  });
});
