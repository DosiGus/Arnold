/**
 * The user decides (owner, 23.12.2026): a unit moved to another day, an
 * exercise added or an own timed exercise is at most a hint, never a lock.
 * A plan Arnold builds keeps every guard rail; safety stays hard for both.
 */
import { describe, expect, it } from "vitest";
import {
  PLAN_RULES,
  USER_CHANGE_HINTS,
} from "../src/analytics/plan-rules/codes";
import { evaluatePlanWith } from "../src/analytics/plan-rules/evaluate";
import type { PlanRuleCode, PlanRule } from "../src/analytics/planner/types";
import { planUnderCheck } from "../src/server/plan/plan-under-check";
import { ArnoldDatasetSchema } from "../src/shared/arnold-schema-v1";
import type {
  PlanEdit,
  PlanValidationResult,
  TrainingPlanVersion,
} from "../src/shared/plan-contract";
import { ArnoldCallError } from "../src/views/arnold-client";
import { editErrorText } from "../src/views/onboarding/use-plan-edit";
import { setupErrorText } from "../src/views/onboarding/use-setup";
import { harness } from "./fixtures/arnold-plan";
import { inputOf, SCAFFOLD_DATASET, scaffoldOf } from "./helpers/plan-scaffold";
import { MIXED, proposedPlan, rid } from "./helpers/v2-proposal";

/** An own exercise for the legs, as the account stores it. */
const OWN_ID = "own-wall-sit-test";
const DATASET = ArnoldDatasetSchema.parse({
  ...SCAFFOLD_DATASET,
  exercises: [
    ...SCAFFOLD_DATASET.exercises,
    {
      ...SCAFFOLD_DATASET.exercises.find((e) => e.exercise_id === "squat")!,
      exercise_id: OWN_ID,
      name_de: "Eigenes Wandsitzen",
      default_load_basis: "bodyweight_only",
    },
  ],
});

type Harness = ReturnType<typeof harness>;

async function built(id: string) {
  const h = harness("empty", { dataset: DATASET });
  const response = await h.plans.createFromScaffold(inputOf(scaffoldOf(id)));
  expect(response.error).toBeNull();
  return { h, result: response.result!, plan: response.result!.plan!.version };
}

async function edit(h: Harness, v: TrainingPlanVersion, edits: PlanEdit[]) {
  const r = await h.write("update_plan_draft", {
    request_id: rid(),
    plan_version_id: v.plan_version_id,
    expected_row_revision: v.row_revision,
    edits,
  });
  expect(r.error, JSON.stringify(r.error)).toBeNull();
  return { plan: r.result!.plan!.version, validation: r.result!.validation! };
}

const activate = (h: Harness, v: TrainingPlanVersion) =>
  h.write("activate_training_plan", {
    request_id: rid(),
    plan_version_id: v.plan_version_id,
    expected_row_revision: v.row_revision,
    confirmation: {
      plan_version_id: v.plan_version_id,
      row_revision: v.row_revision,
      confirmed: true,
    },
  });

const hard = (v: PlanValidationResult) =>
  v.findings!.filter((f) => f.class === "hard").map((f) => f.code);
/** Hints that come from the user's own change of day or distance. */
const aboutTheMove = (v: PlanValidationResult) =>
  v.findings!.filter((f) => {
    const kind = USER_CHANGE_HINTS[f.code]?.kind;
    return kind === "comparison" || kind === "spacing";
  });

describe("a unit moved to another day", () => {
  it.each(["B01", "B05", "B13", "B17", "B22"])(
    "%s: any session or run on any day is at most one hint",
    async (id) => {
      const { h, result, plan } = await built(id);
      expect(hard(result.validation!)).toEqual([]);
      let v = plan;
      let hints = 0;
      for (const session of [...plan.sessions, ...(plan.run_sessions ?? [])])
        for (const preferred_weekday of [1, 2, 3, 4, 5, 6, 7]) {
          const moved = await edit(h, v, [
            {
              type: "set_session_weekday",
              session_id: session.session_id,
              preferred_weekday,
            },
          ]);
          v = moved.plan;
          // Only the rest day may lock.
          expect(
            hard(moved.validation).filter((code) => code !== "no_rest_day"),
          ).toEqual([]);
          const said = aboutTheMove(moved.validation);
          expect(said.length).toBeLessThanOrEqual(1);
          hints += said.length;
        }
      expect(hints).toBeGreaterThan(0);
    },
  );

  it("is taken over, and a copy of that plan stays free too", async () => {
    const { h, plan } = await built("B22");
    const session = plan.sessions[0]!;
    const used = new Set(
      [...plan.sessions, ...(plan.run_sessions ?? [])].map(
        (s) => s.preferred_weekday,
      ),
    );
    const free = [1, 2, 3, 4, 5, 6, 7].find((d) => !used.has(d))!;
    const moved = await edit(h, plan, [
      {
        type: "set_session_weekday",
        session_id: session.session_id,
        preferred_weekday: free,
      },
    ]);
    expect(moved.validation.activatable).toBe(true);
    expect((await activate(h, moved.plan)).error).toBeNull();

    const copy = await h.write("create_plan_version", {
      request_id: rid(),
      source_plan_version_id: moved.plan.plan_version_id,
    });
    const version = copy.result!.plan!.version;
    expect(version.row_revision).toBe(1);
    expect(copy.result!.validation!.activatable).toBe(true);
    expect((await activate(h, version)).error).toBeNull();
  });

  it("can be confirmed in the setup", async () => {
    const c = await proposedPlan(MIXED);
    const before = await c.state();
    const moved = await c.edit([
      {
        type: "set_session_weekday",
        session_id: before.plan!.sessions[0]!.session_id,
        preferred_weekday: 7,
      },
    ]);
    expect(moved.ok).toBe(true);
    const state = await c.state();
    const confirmed = await c.service.confirmPlan({
      request_id: rid(),
      expected_revision: state.session.revision,
      confirmation: {
        plan_version_id: state.plan!.plan_version_id,
        row_revision: state.plan!.row_revision,
        confirmed: true,
      },
    });
    expect(confirmed.error).toBeNull();
  });
});

describe("an own timed exercise", () => {
  it("counts in seconds and does not lock, also on a day of its own", async () => {
    const { h, plan } = await built("B01");
    const hold = {
      exercise_id: OWN_ID,
      target_sets: 3,
      target_seconds: 40,
      rest_seconds: 60,
    };
    const added = await edit(h, plan, [
      {
        type: "add_plan_exercise",
        session_id: plan.sessions[0]!.session_id,
        ...hold,
      },
      {
        type: "add_session",
        session_name: "Extra",
        preferred_weekday: 6,
        exercises: [hold],
      },
    ] as PlanEdit[]);
    expect(hard(added.validation)).toEqual([]);
    expect((await activate(h, added.plan)).error).toBeNull();
  });
});

describe("what stays hard, and how it is said", () => {
  it("no rest day: names the reason and the way out, everywhere", async () => {
    const { h, plan } = await built("B01");
    const used = new Set(plan.sessions.map((s) => s.preferred_weekday));
    const full = await edit(
      h,
      plan,
      [1, 2, 3, 4, 5, 6, 7]
        .filter((d) => !used.has(d))
        .map((preferred_weekday) => ({
          type: "add_run_session" as const,
          session_name: `Lauf ${"abcdefg"[preferred_weekday - 1]}`,
          run_type: "base" as const,
          preferred_weekday,
        })),
    );
    expect(hard(full.validation)).toEqual(["no_rest_day"]);
    const refused = await activate(h, full.plan);
    expect(refused.error!.code).toBe("PLAN_INVALID");
    expect(refused.error!.message).toBe(
      "Der Plan lässt sich so nicht übernehmen. Jede Woche braucht mindestens einen Ruhetag. Nimm eine Einheit heraus, damit ein Tag der Woche frei bleibt.",
    );
    expect(refused.error!.details).toEqual([
      "PLAN_RULE_VIOLATION: no_rest_day: Jede Woche braucht mindestens einen Ruhetag. Nimm eine Einheit heraus, damit ein Tag der Woche frei bleibt.",
    ]);
    const { code, message, details } = refused.error!;
    // The card shows it with and without the details.
    for (const lines of [[], details])
      expect(
        editErrorText(
          new ArnoldCallError("activate", code, message, false, lines),
        ),
      ).toContain("Nimm eine Einheit heraus");
  });

  it("names session and exercise of a missing repetition range", async () => {
    const { h, plan } = await built("B01");
    const session = plan.sessions[0]!;
    const added = await edit(h, plan, [
      {
        type: "add_plan_exercise",
        session_id: session.session_id,
        exercise_id: OWN_ID,
        target_sets: 3,
      },
    ] as PlanEdit[]);
    expect(hard(added.validation)).toEqual(["rep_range_missing"]);
    const refused = await activate(h, added.plan);
    expect(refused.error!.message).toContain(
      `${session.session_name}, Eigenes Wandsitzen: Bei einer Übung fehlt der Wiederholungsbereich. Trage für die Übung einen Wiederholungsbereich oder eine Haltezeit ein.`,
    );
  });

  it("the setup card repeats the reason of a refused confirmation", () => {
    expect(
      setupErrorText(
        new ArnoldCallError(
          "confirm_onboarding_plan",
          "PLAN_PROPOSAL_INVALID",
          "Der Plan lässt sich so nicht bestätigen. Jede Woche braucht mindestens einen Ruhetag.",
        ),
      ),
    ).toContain("Ruhetag");
  });

  it("every hard code: open on Arnold's plan, a hint only where the user may choose", async () => {
    const { plan } = await built("B01");
    const scaffold = scaffoldOf("B01");
    const check = (code: PlanRuleCode, user_changed: boolean) => {
      const rule: PlanRule = {
        codes: [code],
        check: () => [
          {
            code,
            message_de: "",
            fix_hint_de: null,
            drawback_de: null,
            scope: {},
            data: {},
          },
        ],
      };
      return evaluatePlanWith(
        [rule],
        planUnderCheck(plan, { slot_ids: new Map() }, DATASET.exercises),
        scaffold,
        scaffold.profile,
        [],
        {
          week_state: null,
          version_state: "draft",
          hints_already_reported: [],
          user_changed,
        },
      );
    };
    const locked: string[] = [];
    for (const { code } of PLAN_RULES.filter((r) => r.class === "hard")) {
      expect(check(code, false).passes, code).toBe(false);
      if (!check(code, true).passes) locked.push(code);
    }
    expect(locked.sort()).toEqual([
      "age_below_minimum",
      "missing_required_input",
      "no_rest_day",
      "race_beyond_half_marathon",
      "rep_range_missing",
      "unknown_exercise",
      "warning_sign_active",
    ]);
  });
});
