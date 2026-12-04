/**
 * W3-07a (ARN-WP, Handbuch 3.5 "Kein stilles Zurückfallen", 4.6 "Fehler",
 * OR-59 Nr. 6): in route v2 a failing planner or plan check ends the call
 * with PLANNER_FAILED, and so does a missing profile supplier. There is no
 * v1 attempt and nothing is written. A failing supplier fails the call too;
 * it never turns into "no profile". Route v1 needs no supplier.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { PlannerInputError } from "../src/analytics/planner/template";
import type { PlanRule } from "../src/analytics/planner/types";
import { PlanError } from "../src/server/plan/errors";
import { runValidationIssues } from "../src/server/plan/run-validation";
import { draft, harness, session } from "./fixtures/arnold-plan";
import { inputOf, scaffoldOf, SCAFFOLD_DATASET } from "./helpers/plan-scaffold";

vi.mock("../src/server/plan/run-validation", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("../src/server/plan/run-validation")>();
  return {
    ...actual,
    runValidationIssues: vi.fn(actual.runValidationIssues),
  };
});

beforeEach(() => {
  vi.mocked(runValidationIssues).mockClear();
});

const throwing = (error: () => Error): PlanRule => ({
  codes: ["no_rest_day"],
  check: () => {
    throw error();
  },
});

async function rejection(promise: Promise<unknown>) {
  try {
    await promise;
  } catch (error) {
    return error;
  }
  throw new Error("expected a rejection");
}

describe.each([
  ["a planner invariant", () => new PlannerInputError("broken invariant")],
  ["any other error", () => new Error("boom")],
])("a check that throws %s", (_name, error) => {
  it("ends a read with PLANNER_FAILED, without the v1 check", async () => {
    const h = harness(undefined, { planner: "v2" });
    const version = await draft(h);
    const failing = harness(undefined, {
      planner: "v2",
      dataset: await h.dataset(),
      planRules: [throwing(error)],
    });
    const failure = await rejection(
      failing.plans.validate({ plan_version_id: version.plan_version_id }),
    );
    expect(failure).toBeInstanceOf(PlanError);
    expect((failure as PlanError).code).toBe("PLANNER_FAILED");
    expect((failure as PlanError).message).not.toContain("boom");
    expect(runValidationIssues).not.toHaveBeenCalled();
  });

  it("ends a write with PLANNER_FAILED and stores nothing", async () => {
    const h = harness(undefined, {
      planner: "v2",
      planRules: [throwing(error)],
    });
    const before = await h.dataset();
    const response = await h.write("create_training_plan", {
      request_id: "fail-1",
      name: "Testplan",
      sessions: [session("Training A")],
    });
    expect(response.ok).toBe(false);
    expect(response.error!.code).toBe("PLANNER_FAILED");
    expect(response.error!.retryable).toBe(false);
    expect((await h.dataset()).plans.length).toBe(before.plans.length);
    expect(runValidationIssues).not.toHaveBeenCalled();
  });

  it("ends createFromScaffold with PLANNER_FAILED, dry run or not", async () => {
    const h = harness("empty", {
      planner: "v2",
      dataset: SCAFFOLD_DATASET,
      planRules: [throwing(error)],
    });
    const scaffold = scaffoldOf("B01");
    for (const dry_run of [true, false]) {
      const response = await h.plans.createFromScaffold(
        inputOf(scaffold, { dry_run, request_id: `cfs-${dry_run}` }),
      );
      expect(response.error?.code).toBe("PLANNER_FAILED");
    }
    expect((await h.dataset()).plans).toEqual([]);
  });
});

describe("the profile supplier in route v2 (OR-59 Nr. 6)", () => {
  it("fails closed without a supplier: reads, writes and createFromScaffold", async () => {
    const seeded = harness(undefined, { planner: "v2" });
    const version = await draft(seeded);
    const h = harness(undefined, {
      planner: "v2",
      dataset: await seeded.dataset(),
      profileSource: null,
    });
    const read = await rejection(
      h.plans.validate({ plan_version_id: version.plan_version_id }),
    );
    expect((read as PlanError).code).toBe("PLANNER_FAILED");
    const draftRead = await rejection(
      h.plans.getPlan({ plan_version_id: version.plan_version_id }),
    );
    expect((draftRead as PlanError).code).toBe("PLANNER_FAILED");
    const write = await h.write("create_training_plan", {
      request_id: "no-source",
      name: "Noch ein Plan",
      sessions: [session("Training B")],
    });
    expect(write.error?.code).toBe("PLANNER_FAILED");
    const scaffolded = await h.plans.createFromScaffold(
      inputOf(scaffoldOf("B01")),
    );
    expect(scaffolded.error?.code).toBe("PLANNER_FAILED");
  });

  it("fails a call whose supplier throws instead of checking without a profile", async () => {
    const h = harness(undefined, {
      planner: "v2",
      profileSource: {
        profileFor: async () => {
          throw new Error("identity");
        },
      },
    });
    const response = await h.write("create_training_plan", {
      request_id: "supplier-throws",
      name: "Testplan",
      sessions: [session("Training A")],
    });
    expect(response.ok).toBe(false);
    expect(response.error!.code).toBe("PERMISSION_DENIED");
  });

  it("needs no supplier in route v1", async () => {
    const h = harness(undefined, { planner: "v1", profileSource: null });
    const version = await draft(h);
    const result = await h.plans.validate({
      plan_version_id: version.plan_version_id,
    });
    expect(result.rule_mode).toBeUndefined();
    expect(runValidationIssues).toHaveBeenCalled();
  });
});
