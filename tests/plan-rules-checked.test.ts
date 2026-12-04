/**
 * W3-07a (ARN-WP, Handbuch 4.6 "Prüfen", I-14, I-25, E5 W3-4): the plan
 * check inside `TrainingPlanService.checked`. Route v2 runs `evaluatePlan`
 * on every version and maps its findings onto PLAN_RULE_VIOLATION /
 * PLAN_RULE_HINT; drafts save with findings, activation blocks. Route v1 is
 * unchanged. The rule files are still empty (W3-02…W3-04), so the tests hand
 * in their own rules (`planRules` → `evaluatePlanWith`); with the merged
 * rules nothing here changes.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { PlanRule, PlanRuleCode } from "../src/analytics/planner/types";
import { newTrackerDataset } from "../src/server/account/catalog";
import { planFixtureDataset } from "../src/server/plan/fixture";
import { asStored } from "../src/server/plan/plan-under-check";
import type { PlannerProfileSource } from "../src/server/plan/planner-profile";
import { runValidationIssues } from "../src/server/plan/run-validation";
import { ArnoldDatasetSchema } from "../src/shared/arnold-schema-v1";
import { B_CASES } from "./analytics-week-planner-fixtures";
import { draft, harness, NO_SETUP, session } from "./fixtures/arnold-plan";
import { inputOf, scaffoldOf } from "./helpers/plan-scaffold";

vi.mock("../src/server/plan/run-validation", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("../src/server/plan/run-validation")>();
  return {
    ...actual,
    runValidationIssues: vi.fn(actual.runValidationIssues),
  };
});

/** A rule that reports `code` whenever `when` holds (default: always). */
const ruleOf = (
  code: PlanRuleCode,
  when: Parameters<PlanRule["check"]>[0] extends infer I
    ? (input: I) => boolean
    : never = () => true,
  data: (
    input: Parameters<PlanRule["check"]>[0],
  ) => Record<string, string | number | boolean | null> = () => ({}),
): PlanRule => ({
  codes: [code],
  check: (input) =>
    when(input)
      ? [
          {
            code,
            message_de: "",
            fix_hint_de: null,
            drawback_de: null,
            scope: {},
            data: data(input),
          },
        ]
      : [],
});

/** The fixture tracker with the whole starter catalog and its Berlin workouts. */
const BERLIN = (() => {
  const base = planFixtureDataset("active_ppl");
  const known = new Set(base.exercises.map((e) => e.exercise_id));
  return ArnoldDatasetSchema.parse({
    ...base,
    exercises: [
      ...base.exercises,
      ...newTrackerDataset(base.config.tracker_id).exercises.filter(
        (e) => !known.has(e.exercise_id),
      ),
    ],
  });
})();

const PROFILE: PlannerProfileSource = {
  profileFor: async () => ({
    ok: true,
    profile: B_CASES.find((b) => b.id === "B01")!.profile,
  }),
};

const confirmOf = (version: {
  plan_version_id: string;
  row_revision: number;
}) => ({
  request_id: `act-${version.plan_version_id}`,
  plan_version_id: version.plan_version_id,
  expected_row_revision: version.row_revision,
  confirmation: {
    plan_version_id: version.plan_version_id,
    row_revision: version.row_revision,
    confirmed: true,
  },
});

const RUN_EDITS = [
  {
    type: "add_run_session",
    session_name: "Tempo",
    run_type: "tempo",
    preferred_weekday: 2,
  },
  {
    type: "add_run_session",
    session_name: "Intervalle",
    run_type: "intervals",
    preferred_weekday: 3,
  },
  {
    type: "add_run_session",
    session_name: "Hügel",
    run_type: "hills",
    preferred_weekday: 5,
  },
];

beforeEach(() => {
  vi.mocked(runValidationIssues).mockClear();
});

describe("route v1 (unchanged)", () => {
  it("keeps the run-week hints, calls the old check and carries no findings", async () => {
    const h = harness();
    const version = await draft(h);
    const edited = await h.ok("update_plan_draft", {
      request_id: "runs-v1",
      plan_version_id: version.plan_version_id,
      expected_row_revision: version.row_revision,
      edits: RUN_EDITS,
    });
    const result = await h.plans.validate({
      plan_version_id: edited.plan!.version.plan_version_id,
    });
    expect(runValidationIssues).toHaveBeenCalled();
    // Without a run profile the old check answers with its own hint.
    expect(
      result.recommendations.some((w) => w.code === "RUN_PROFILE_MISSING"),
    ).toBe(true);
    expect(result.findings).toBeUndefined();
    expect(result.rule_mode).toBeUndefined();
  });
});

describe("route v2: planned mode", () => {
  const scaffold = scaffoldOf("B01");

  it("saves a draft with a hard finding; validate shows PLAN_RULE_VIOLATION; activation blocks with PLAN_INVALID", async () => {
    const h = harness("empty", {
      dataset: BERLIN,
      planner: "v2",
      planRules: [ruleOf("no_rest_day")],
    });
    const response = await h.plans.createFromScaffold(inputOf(scaffold));
    expect(response.ok).toBe(true);
    const version = response.result!.plan!.version;
    const result = await h.plans.validate({
      plan_version_id: version.plan_version_id,
    });
    expect(result.rule_mode).toBe("planned");
    expect(result.valid).toBe(false);
    expect(result.activatable).toBe(false);
    expect(result.errors).toContainEqual(
      expect.objectContaining({
        code: "PLAN_RULE_VIOLATION",
        severity: "error",
        field: "no_rest_day",
      }),
    );
    expect(result.findings).toHaveLength(1);
    const activation = await h.write(
      "activate_training_plan",
      confirmOf(version),
    );
    expect(activation.error?.code).toBe("PLAN_INVALID");
  });

  it("maps hints to PLAN_RULE_HINT recommendations that never block", async () => {
    const h = harness("empty", {
      dataset: BERLIN,
      planner: "v2",
      planRules: [ruleOf("pattern_uncovered")],
    });
    const response = await h.plans.createFromScaffold(inputOf(scaffold));
    const validation = response.result!.validation!;
    expect(validation.valid).toBe(true);
    expect(validation.recommendations).toContainEqual(
      expect.objectContaining({
        code: "PLAN_RULE_HINT",
        field: "pattern_uncovered",
      }),
    );
    const version = response.result!.plan!.version;
    const activation = await h.write(
      "activate_training_plan",
      confirmOf(version),
    );
    expect(activation.ok).toBe(true);
  });

  it("checks again on every change of the draft (E5 W3-4)", async () => {
    const target =
      inputOf(scaffold).built.strength[0]!.exercises[0]!.exercise_id;
    const h = harness("empty", {
      dataset: BERLIN,
      planner: "v2",
      planRules: [
        ruleOf("no_rest_day", (input) =>
          input.plan.sessions.some((s) =>
            s.items.some((i) => i.exercise_id === target),
          ),
        ),
      ],
    });
    const response = await h.plans.createFromScaffold(inputOf(scaffold));
    const version = response.result!.plan!.version;
    expect(response.result!.validation!.valid).toBe(false);
    const edits = version.sessions
      .flatMap((s) => s.exercises)
      .filter((e) => e.exercise_id === target)
      .map((e) => ({
        type: "remove_plan_exercise",
        plan_item_id: e.plan_item_id,
      }));
    const edited = await h.ok("update_plan_draft", {
      request_id: "edit-1",
      plan_version_id: version.plan_version_id,
      expected_row_revision: version.row_revision,
      edits,
    });
    expect(edited.validation!.rule_mode).toBe("planned");
    expect(edited.validation!.valid).toBe(true);
    expect(edited.validation!.findings).toEqual([]);
  });

  it("checks a week shortly before and after midnight UTC as the same local day", async () => {
    const today = ruleOf("pattern_uncovered", undefined, (input) => ({
      today: input.context.week_state?.today_local ?? null,
    }));
    const dayAt = async (instant: string) => {
      const h = harness("empty", {
        dataset: BERLIN,
        planner: "v2",
        now: instant,
        planRules: [today],
      });
      const response = await h.plans.createFromScaffold(inputOf(scaffold));
      return response.result!.validation!.findings![0]!.data.today;
    };
    // 23:30 UTC on Sunday is already Monday in Berlin, like 00:30 UTC.
    expect(await dayAt("2026-12-06T23:30:00Z")).toBe("2026-12-07");
    expect(await dayAt("2026-12-07T00:30:00Z")).toBe("2026-12-07");
  });

  it("never calls the old run-week check and shows no RUN_WEEK_RULE (I-25)", async () => {
    const h = harness(undefined, { planner: "v2" });
    const version = await draft(h);
    const edited = await h.ok("update_plan_draft", {
      request_id: "runs-v2",
      plan_version_id: version.plan_version_id,
      expected_row_revision: version.row_revision,
      edits: RUN_EDITS,
    });
    const result = await h.plans.validate({
      plan_version_id: edited.plan!.version.plan_version_id,
    });
    await h.plans.getPlan({
      plan_version_id: edited.plan!.version.plan_version_id,
    });
    expect(runValidationIssues).not.toHaveBeenCalled();
    expect(
      [...result.warnings, ...result.recommendations].some(
        (w) => w.code === "RUN_WEEK_RULE" || w.code === "RUN_PROFILE_MISSING",
      ),
    ).toBe(false);
    expect(result.rule_mode).toBe("analysis");
  });
});

describe("route v2: analysis mode (plans without a scaffold)", () => {
  it("drops the profile rules without a profile and keeps them hard with one", async () => {
    const rules = [ruleOf("warning_sign_active"), ruleOf("no_rest_day")];
    const without = harness(undefined, {
      planner: "v2",
      profileSource: NO_SETUP,
      planRules: rules,
    });
    const plain = await without.plans.validate({
      plan_version_id: (await draft(without)).plan_version_id,
    });
    expect(plain.rule_mode).toBe("analysis");
    expect(plain.findings!.map((f) => f.code)).toEqual(["no_rest_day"]);
    // Analysis mode: everything but the five data rules is a hint.
    expect(plain.findings![0]!.status).toBe("analysis");
    expect(plain.valid).toBe(true);

    const withProfile = harness(undefined, {
      planner: "v2",
      profileSource: PROFILE,
      planRules: rules,
    });
    const version = await draft(withProfile);
    const checked = await withProfile.plans.validate({
      plan_version_id: version.plan_version_id,
    });
    expect(checked.findings!.map((f) => f.code)).toEqual([
      "warning_sign_active",
      "no_rest_day",
    ]);
    expect(checked.valid).toBe(false);
    expect(checked.errors).toContainEqual(
      expect.objectContaining({
        code: "PLAN_RULE_VIOLATION",
        field: "warning_sign_active",
      }),
    );
    const activation = await withProfile.write(
      "activate_training_plan",
      confirmOf(version),
    );
    expect(activation.error?.code).toBe("PLAN_INVALID");
  });

  it("checks the editor context and a draft read the same way", async () => {
    const h = harness(undefined, {
      planner: "v2",
      planRules: [ruleOf("unknown_exercise")],
    });
    const version = await draft(h, [session("Training A")]);
    const read = await h.plans.getPlan({
      plan_version_id: version.plan_version_id,
    });
    const context = await h.plans.context({
      plan_version_id: version.plan_version_id,
    });
    expect(read.validation!.findings).toEqual(context.validation!.findings);
    expect(read.validation!.valid).toBe(false);
  });
});

describe("same rule inputs when writing and reading a plan", () => {
  it("hands the rules scaffold, exceptions and profile in the stored jsonb key order", () => {
    const written = {
      weekly_sets: { chest: 7, back: 6, shoulders: 6.5, legs: 9 },
      overrides: [{ scope: { muscle_group: "back", session_id: "s" } }],
    };
    const stored = asStored(written);
    // Postgres jsonb: shorter keys first, then by bytes.
    expect(Object.keys(stored)).toEqual(["overrides", "weekly_sets"]);
    expect(Object.keys(stored.weekly_sets)).toEqual([
      "back",
      "legs",
      "chest",
      "shoulders",
    ]);
    expect(Object.keys(stored.overrides[0].scope)).toEqual([
      "session_id",
      "muscle_group",
    ]);
    expect(stored).toEqual(written);
    // A value read back keeps its order.
    expect(JSON.stringify(asStored(stored))).toBe(JSON.stringify(stored));
  });
});
