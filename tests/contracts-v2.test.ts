/**
 * W1-03: the tool contracts of the weekly planner v2 (ARN-WP).
 *
 * Every new field is optional, lists only grow at the end, and no tool behaves
 * differently. Where a tool does not take a new field yet, it refuses it with
 * VALIDATION_ERROR instead of skipping it.
 */
import { afterEach, describe, expect, it } from "vitest";
import {
  Client,
  StreamableHTTPClientTransport,
  type CallToolResult,
} from "@modelcontextprotocol/client";
import { randomUUID } from "node:crypto";
import type { Server } from "node:http";
import { createHttpApp } from "../src/server/http";
import {
  createFixturePlanning,
  planFixtureDataset,
} from "../src/server/plan/fixture";
import { createFixtureOnboarding } from "../src/server/onboarding/fixture";
import {
  PLAN_VALIDATION_CODES,
  PlanContextSchema,
  PlanEditSchema,
  PlanErrorCodeSchema,
  PlanValidationResultSchema,
  PlanWriteInputs,
  PlanWriteResponseSchema,
  PlannedExerciseTargetsSchema,
  PLAN_CHANGE_KINDS,
  TrainingPlanVersionSchema,
} from "../src/shared/plan-contract";
import {
  PlanAdjustmentErrorCodeSchema,
  PlanAdjustmentInputs,
} from "../src/shared/plan-adjustment-contract";
import {
  ONBOARDING_ERROR_CODES,
  ONBOARDING_VALIDATION_CODES,
  OnboardingBriefSchema,
  OnboardingProfilePatchSchema,
  OnboardingResponseSchema,
  OPEN_QUESTION_IDS,
  PersonPatchSchema,
  PersonSchema,
  StrengthBackgroundSchema,
  TrainingPatchSchema,
  requiredFieldsFor,
  MISSING_FIELD_CODE,
  type OnboardingModules,
  type OnboardingProfile,
} from "../src/shared/onboarding-contract";
import {
  HEALTH_NOTICE_ADULT_DE,
  HEALTH_NOTICE_TEXT_DE,
  HEALTH_NOTICE_TEXT_VERSION,
} from "../src/shared/health-notice";
import {
  RunProfileViewSchema,
  RunWriteInputs,
} from "../src/shared/run-contract";
import { ArnoldDashboardViewSchema } from "../src/shared/arnold-view";
import { PLAN_RULE_CODES } from "../src/analytics/planner/constants";
import { missingRequiredFields } from "../src/shared/onboarding-profile";
import { planChangeRows } from "../src/shared/plan-change-rows";
import type { PlanChange } from "../src/shared/plan-contract";
import { asCard } from "./fixtures/card-view";

const sessions = [
  {
    session_name: "A",
    exercises: [{ exercise_id: "ex-1", target_sets: 3 }],
  },
];
const base = { request_id: "r1", name: "Plan", sessions };

/** PLAN_VALIDATION_CODES as of main 2e6cee4 (OR-14): must stay the start. */
const OLD_PLAN_VALIDATION_CODES = [
  "PLAN_VERSION_NOT_FOUND",
  "PLAN_NOT_A_DRAFT",
  "NO_SESSION",
  "NO_ACTIVE_EXERCISE",
  "EMPTY_SESSION",
  "UNKNOWN_EXERCISE",
  "RETIRED_EXERCISE",
  "INCONSISTENT_SESSION",
  "DUPLICATE_SESSION_ORDER",
  "DUPLICATE_EXERCISE_ORDER",
  "DUPLICATE_PLAN_ITEM_ID",
  "INVALID_SET_COUNT",
  "INVALID_REP_RANGE",
  "INVALID_REST",
  "INVALID_TARGET_LOAD",
  "INVALID_EXECUTION",
  "LOAD_BASIS_MISMATCH",
  "UNSUPPORTED_STRUCTURE",
  "SCHEMA_VERSION_MISMATCH",
  "DUPLICATE_EXERCISE_IN_SESSION",
  "DAYS_PER_WEEK_MISMATCH",
  "MISSING_TARGET_SETS",
  "WIDE_REP_RANGE",
  "RUN_WEEK_RULE",
  "RUN_INTERFERENCE",
  "RUN_PROFILE_MISSING",
  "MOBILITY_STIFF_AREA_UNCOVERED",
  "MOBILITY_PROTECTED_AREA",
  "MOBILITY_PROFILE_MISSING",
];

/** The tail of a list after its old entries, which must not move. */
const tail = (list: readonly string[], lastOld: string) =>
  list.slice(list.indexOf(lastOld) + 1);

describe("W1-03 contracts: all new fields are optional", () => {
  it("accepts the old create_training_plan input and keeps it strict", () => {
    const schema = PlanWriteInputs.create_training_plan;
    expect(schema.safeParse(base).success).toBe(true);
    expect(
      schema.safeParse({
        ...base,
        picks: [{ slot_id: "s1", exercise_id: "e1" }],
        overrides: [{ code: PLAN_RULE_CODES[0], user_wording: "mein Wunsch" }],
        profile_changes: { days_per_week: 4 },
      }).success,
    ).toBe(true);
  });

  it("refuses week_scaffold in the input of create_training_plan (I-12)", () => {
    const result = PlanWriteInputs.create_training_plan.safeParse({
      ...base,
      week_scaffold: { kind: "analysis" },
    });
    expect(result.success).toBe(false);
  });

  it("limits picks to 80 and overrides to 5", () => {
    const pick = { slot_id: "s", exercise_id: "e" };
    const override = { code: PLAN_RULE_CODES[0], user_wording: "x" };
    const schema = PlanWriteInputs.create_training_plan;
    expect(
      schema.safeParse({ ...base, picks: Array(81).fill(pick) }).success,
    ).toBe(false);
    expect(
      schema.safeParse({ ...base, overrides: Array(6).fill(override) }).success,
    ).toBe(false);
  });

  it("parses hold time and superset as optional, nullish targets without slot_id", () => {
    const targets = PlannedExerciseTargetsSchema.partial();
    expect(targets.safeParse({ target_sets: 3 }).success).toBe(true);
    expect(
      targets.safeParse({ target_seconds: 30, superset_group: 2 }).success,
    ).toBe(true);
    expect(
      targets.safeParse({ target_seconds: null, superset_group: null }).success,
    ).toBe(true);
    expect(targets.safeParse({ target_seconds: 4 }).success).toBe(false);
    expect("slot_id" in PlannedExerciseTargetsSchema.shape).toBe(false);
    expect(targets.safeParse({ slot_id: "x" }).success).toBe(false);
  });

  it("parses the new plan edits and still the old ones", () => {
    const edits = [
      {
        type: "set_plan_override",
        code: PLAN_RULE_CODES[0],
        user_wording: "Ich will das so",
      },
      { type: "remove_plan_override", code: PLAN_RULE_CODES[0] },
      {
        type: "add_cardio_session",
        minutes: 30,
        intensity: "easy",
        modality: "bike",
        preferred_weekday: 3,
      },
      { type: "update_cardio_session", session_id: "c1", minutes: 45 },
      { type: "remove_cardio_session", session_id: "c1" },
      { type: "remove_session", session_id: "s1" },
    ];
    for (const edit of edits)
      expect(PlanEditSchema.safeParse(edit).success, edit.type).toBe(true);
    expect(
      PlanEditSchema.safeParse({
        type: "add_cardio_session",
        minutes: 5,
        intensity: "easy",
        modality: "bike",
      }).success,
    ).toBe(false);
  });

  it("adds session_id to create_plan_adjustment as an optional field", () => {
    const schema = PlanAdjustmentInputs.create_plan_adjustment;
    const old = {
      request_id: "r",
      timezone: "Europe/Berlin",
      kind: "today",
      minutes_per_session: 30,
    };
    expect(schema.safeParse(old).success).toBe(true);
    expect(schema.safeParse({ ...old, session_id: "s1" }).success).toBe(true);
  });

  it("adds the long run fields to update_run_profile and its view", () => {
    const schema = RunWriteInputs.update_run_profile;
    expect(
      schema.safeParse({ request_id: "r", runs_per_week: 3 }).success,
    ).toBe(true);
    expect(
      schema.safeParse({
        request_id: "r",
        long_run_minutes_max: 90,
        long_run_minutes_firm: true,
      }).success,
    ).toBe(true);
    expect(
      schema.safeParse({ request_id: "r", long_run_minutes_max: 20 }).success,
    ).toBe(false);
    expect(
      "long_run_minutes_max" in RunProfileViewSchema.shape &&
        RunProfileViewSchema.shape.long_run_minutes_max.isOptional(),
    ).toBe(true);
  });

  it("adds the dashboard offer fields as optional", () => {
    const shape = ArnoldDashboardViewSchema.shape;
    expect(shape.plan_rules_offer.isOptional()).toBe(true);
    expect(shape.planner_route.isOptional()).toBe(true);
  });

  it("accepts the new onboarding fields and refuses adult_confirmed false", () => {
    expect(
      TrainingPatchSchema.safeParse({
        priority_override: "running",
        place_by_weekday: { mon: "gym" },
        days_change_weekly: false,
        current_cardio_minutes_week: 60,
        supersets_allowed: true,
        short_rests_by_choice: true,
        cardio_finisher_wanted: false,
        run: { long_run_minutes_max: 90, long_run_minutes_firm: true },
      }).success,
    ).toBe(true);
    expect(
      StrengthBackgroundSchema.safeParse({ last_training: "lt3m" }).success,
    ).toBe(true);
    const notice = {
      acknowledge: true,
      text_version: HEALTH_NOTICE_TEXT_VERSION,
      adult_confirmed: true,
    };
    expect(PersonPatchSchema.safeParse({ health_notice: notice }).success).toBe(
      true,
    );
    expect(
      PersonPatchSchema.safeParse({
        health_notice: { ...notice, adult_confirmed: false },
      }).success,
    ).toBe(false);
    expect(
      PersonSchema.safeParse({
        health_notice: {
          text_version: "hn-1",
          acknowledged_at_utc: "2026-12-03T10:00:00.000Z",
          adult_confirmed: true,
        },
      }).success,
    ).toBe(true);
    expect(
      OnboardingProfilePatchSchema.safeParse({ person: { age_years: 30 } })
        .success,
    ).toBe(true);
  });

  it("keeps week_plan optional in the onboarding brief", () => {
    expect(OnboardingBriefSchema.shape.week_plan.isOptional()).toBe(true);
    expect(OnboardingBriefSchema.shape.planner_route.isOptional()).toBe(true);
  });

  it("exports the health notice texts with the version hn-1", () => {
    expect(HEALTH_NOTICE_TEXT_VERSION).toBe("hn-1");
    expect(HEALTH_NOTICE_TEXT_DE).toMatch(/ärztlich abklären/);
    expect(HEALTH_NOTICE_ADULT_DE).toMatch(/18/);
  });
});

describe("W1-03 contracts: lists only grow at the end", () => {
  it("appends the plan finding codes", () => {
    expect(tail(PLAN_VALIDATION_CODES, "MOBILITY_PROFILE_MISSING")).toEqual([
      "PLAN_RULE_VIOLATION",
      "PLAN_RULE_HINT",
      "INVALID_HOLD",
      "INVALID_SUPERSET",
    ]);
    expect(
      PLAN_VALIDATION_CODES.slice(0, OLD_PLAN_VALIDATION_CODES.length),
    ).toEqual(OLD_PLAN_VALIDATION_CODES);
  });

  it("appends the thrown plan error codes", () => {
    const codes = PlanErrorCodeSchema.options;
    expect(tail(codes, "STORAGE_UNAVAILABLE")).toEqual([
      "OVERRIDE_NOT_ALLOWED",
      "OVERRIDE_REASON_MISSING",
      "OVERRIDE_LIMIT_EXCEEDED",
      "PLANNER_FAILED",
      "CARDIO_EDIT_INVALID",
    ]);
    expect(codes[0]).toBe("VALIDATION_ERROR");
  });

  it("appends the change kinds and the adjustment error code", () => {
    expect(tail(PLAN_CHANGE_KINDS, "execution_changed")).toEqual([
      "override_recorded",
      "override_removed",
      "superset_changed",
    ]);
    expect(
      tail(PlanAdjustmentErrorCodeSchema.options, "STORAGE_UNAVAILABLE"),
    ).toEqual(["TOO_SHORT_FOR_STRENGTH"]);
  });

  it("appends the onboarding codes", () => {
    expect(tail(ONBOARDING_VALIDATION_CODES, "MISSING_HAS_MAT")).toEqual([
      "PLAN_RULE_VIOLATION",
      "PLAN_RULE_HINT",
      "MISSING_RUN_PLACEMENT",
      "MISSING_HEALTH_NOTICE",
      "MISSING_MODULES",
    ]);
    expect(tail(ONBOARDING_ERROR_CODES, "DUPLICATE_OPERATION")).toEqual([
      "HEALTH_NOTICE_REQUIRED",
      "AGE_BELOW_MINIMUM",
      "PLANNER_FAILED",
      "OVERRIDE_NOT_ALLOWED",
      "OVERRIDE_REASON_MISSING",
      "OVERRIDE_LIMIT_EXCEEDED",
    ]);
    expect(tail(OPEN_QUESTION_IDS, "training.morning_minutes")).toEqual([
      "training.run_placement",
      "person.health_notice",
      "training.modules",
      "training.equipment",
    ]);
    expect(MISSING_FIELD_CODE["training.run_placement"]).toBe(
      "MISSING_RUN_PLACEMENT",
    );
    expect(MISSING_FIELD_CODE["person.health_notice"]).toBe(
      "MISSING_HEALTH_NOTICE",
    );
  });
});

describe("OR-13: change rows for the new change kinds", () => {
  it("gives every new kind one readable row", () => {
    const change = (kind: PlanChange["kind"]): PlanChange => ({
      kind,
      session_id: null,
      session_name: "Push",
      plan_item_id: null,
      exercise_id: null,
      exercise_name: "Bankdrücken",
      field: null,
      before: null,
      after: null,
      label: "x",
    });
    const rows = planChangeRows([
      change("override_recorded"),
      change("override_removed"),
      change("superset_changed"),
    ]);
    expect(rows).toHaveLength(3);
    expect(rows.map((row) => row.label)).toEqual([
      "Ausnahme gespeichert",
      "Ausnahme entfernt",
      "Push · Bankdrücken · Supersatz geändert",
    ]);
  });
});

describe("W1-03 contracts: requiredFieldsFor and the route", () => {
  const strengthRun: OnboardingModules = {
    running: true,
    mobility: false,
    morning_routine: false,
  };
  const strengthOnly: OnboardingModules = {
    running: false,
    mobility: false,
    morning_routine: false,
  };

  it("returns exactly the old answers without a route", () => {
    for (const modules of [strengthOnly, strengthRun]) {
      const old = requiredFieldsFor("arnold_plan", modules);
      expect(requiredFieldsFor("arnold_plan", modules, "v1")).toEqual(old);
      expect(old).not.toContain("training.run_placement");
      expect(old).not.toContain("person.health_notice");
    }
    expect(requiredFieldsFor(null, undefined, "v2")).toEqual(["path"]);
    expect(requiredFieldsFor("own_plan", undefined, "v2")).toEqual([]);
  });

  it("adds the two answers only for route v2", () => {
    expect(requiredFieldsFor("arnold_plan", strengthRun, "v2")).toEqual(
      expect.arrayContaining([
        "training.run_placement",
        "person.health_notice",
      ]),
    );
    const noRun = requiredFieldsFor("arnold_plan", strengthOnly, "v2");
    expect(noRun).toContain("person.health_notice");
    expect(noRun).not.toContain("training.run_placement");
    const v1 = requiredFieldsFor("arnold_plan", strengthRun);
    expect(requiredFieldsFor("arnold_plan", strengthRun, "v2")).toEqual(
      expect.arrayContaining(v1),
    );
  });

  it("does not report the new answers as missing in route v1", () => {
    const profile = {
      path: "arnold_plan",
      person: {},
      training: {
        primary_goal: "muscle_gain",
        experience: "intermediate",
        days_per_week: 3,
        session_minutes: 60,
        environment: "gym",
      },
      revision: 1,
      updated_at_utc: null,
    } as const;
    expect(
      missingRequiredFields(profile as unknown as OnboardingProfile),
    ).toEqual([]);
  });
});

/* -------------------------------------------- services refuse, never skip */

let http: Server | undefined;
let client: Client | undefined;

afterEach(async () => {
  await client?.close();
  await new Promise<void>((resolve) =>
    http ? http.close(() => resolve()) : resolve(),
  );
  http = undefined;
  client = undefined;
});

async function connect(
  runtime: NonNullable<Parameters<typeof createHttpApp>[0]>["workoutRuntime"],
) {
  http = createHttpApp({
    workoutRuntime: runtime,
    allowedHosts: ["127.0.0.1", "localhost"],
  }).listen(0, "127.0.0.1");
  await new Promise<void>((resolve, reject) => {
    http!.once("listening", resolve);
    http!.once("error", reject);
  });
  client = new Client({ name: "contracts-v2-tests", version: "1" });
  await client.connect(
    new StreamableHTTPClientTransport(
      new URL(
        `http://127.0.0.1:${(http.address() as { port: number }).port}/mcp`,
      ),
    ),
  );
}

const call = async (name: string, args: Record<string, unknown> = {}) =>
  asCard((await client!.callTool({ name, arguments: args })) as CallToolResult);

describe("W1-03 services: unsupported fields are refused", () => {
  it("refuses picks, overrides and profile_changes in create_training_plan", async () => {
    await connect(createFixturePlanning(planFixtureDataset("active_ppl")));
    const extras: Record<string, unknown>[] = [
      { picks: [{ slot_id: "s1", exercise_id: "e1" }] },
      {
        overrides: [{ code: PLAN_RULE_CODES[0], user_wording: "mein Wunsch" }],
      },
      { profile_changes: { days_per_week: 4 } },
    ];
    for (const extra of extras) {
      const response = PlanWriteResponseSchema.parse(
        (
          await call("create_training_plan", {
            request_id: randomUUID(),
            name: "Neu",
            sessions: [],
            ...extra,
          })
        ).structuredContent,
      );
      expect(response.ok).toBe(false);
      expect(response.error?.code).toBe("VALIDATION_ERROR");
    }
  });

  it("refuses the new edits on a draft and leaves the draft unchanged", async () => {
    await connect(createFixturePlanning(planFixtureDataset("active_ppl")));
    const created = PlanWriteResponseSchema.parse(
      (
        await call("create_plan_version", {
          request_id: randomUUID(),
          source_plan_version_id: "pfx-v2",
        })
      ).structuredContent,
    );
    const draft = created.result!.plan!.version;
    const edits: Record<string, unknown>[] = [
      {
        type: "set_plan_override",
        code: PLAN_RULE_CODES[0],
        user_wording: "Ich will das so",
      },
      { type: "remove_plan_override", code: PLAN_RULE_CODES[0] },
      {
        type: "add_cardio_session",
        minutes: 30,
        intensity: "easy",
        modality: "bike",
      },
      { type: "update_cardio_session", session_id: "x", minutes: 40 },
      { type: "remove_cardio_session", session_id: "x" },
    ];
    for (const edit of edits) {
      const response = PlanWriteResponseSchema.parse(
        (
          await call("update_plan_draft", {
            request_id: randomUUID(),
            plan_version_id: draft.plan_version_id,
            expected_row_revision: draft.row_revision,
            edits: [edit],
          })
        ).structuredContent,
      );
      expect(response.ok, String(edit.type)).toBe(false);
      expect(response.error?.code, String(edit.type)).toBe("VALIDATION_ERROR");
    }
    const after = PlanContextSchema.parse(
      (
        await call("get_plan_editor_context", {
          plan_version_id: draft.plan_version_id,
        })
      ).structuredContent,
    );
    expect(after.plan?.row_revision).toBe(draft.row_revision);
  });

  it("parses old plan answers without any new field", async () => {
    await connect(createFixturePlanning(planFixtureDataset("active_ppl")));
    const context = PlanContextSchema.parse(
      (await call("get_plan_editor_context")).structuredContent,
    );
    expect(context.slots).toBeUndefined();
    expect(context.planner_route).toBeUndefined();
    expect(TrainingPlanVersionSchema.safeParse(context.plan).success).toBe(
      true,
    );
    const validation = (
      await call("validate_training_plan", {
        plan_version_id: context.plan!.plan_version_id,
      })
    ).structuredContent;
    const parsed = PlanValidationResultSchema.parse(validation);
    expect(parsed.findings).toBeUndefined();
    expect(parsed.rule_mode).toBeUndefined();
  });

  it("refuses picks and overrides in submit_onboarding_plan_proposal", async () => {
    await connect(
      createFixtureOnboarding({ dataset: planFixtureDataset("empty") }),
    );
    const base = {
      name: "Plan",
      origin: "ai_proposal",
      sessions: [],
    };
    for (const extra of [
      { picks: [{ slot_id: "s1", exercise_id: "e1" }] },
      {
        overrides: [{ code: PLAN_RULE_CODES[0], user_wording: "mein Wunsch" }],
      },
    ]) {
      const response = OnboardingResponseSchema.parse(
        (
          await call("submit_onboarding_plan_proposal", {
            request_id: randomUUID(),
            ...base,
            ...extra,
          })
        ).structuredContent,
      );
      expect(response.ok).toBe(false);
      expect(response.error?.code).toBe("VALIDATION_ERROR");
    }
  });
});
