/**
 * An adjustment for a place without weights: a heavy lift swapped for one
 * without weight takes more repetitions, for users known to be no beginners.
 * All data is synthetic (plan fixture "Push Pull Legs angepasst", pfx-v2).
 */
import { describe, expect, it } from "vitest";
import { harness, type Harness } from "./fixtures/arnold-plan";
import { B_CASES } from "./analytics-week-planner-fixtures";
import { planFixtureDataset } from "../src/server/plan/fixture";
import { newTrackerDataset } from "../src/server/account/catalog";
import type { PlannerProfileSource } from "../src/server/plan/planner-profile";
import type { Level } from "../src/analytics/planner/types";
import type { PlanAdjustmentWriteOperation } from "../src/shared/plan-adjustment-contract";

// Tuesday, 17 November 2026, 10:00 in Berlin.
const NOW = "2026-11-17T09:00:00Z";
let requests = 0;
const rid = () => `unl-${++requests}`;

const profileOf = (strength_level: Level): PlannerProfileSource => ({
  profileFor: async () => ({
    ok: true,
    profile: { ...B_CASES[0]!.profile, strength_level },
  }),
});

function at(level: Level | null) {
  const base = planFixtureDataset("active_ppl");
  const known = new Set(base.exercises.map((e) => e.exercise_id));
  return harness("active_ppl", {
    now: NOW,
    dataset: {
      ...base,
      exercises: [
        ...base.exercises,
        ...newTrackerDataset(base.config.tracker_id).exercises.filter(
          (e) => !known.has(e.exercise_id),
        ),
      ],
    },
    ...(level ? { profileSource: profileOf(level) } : {}),
  });
}

const execute = async (
  h: Harness,
  operation: PlanAdjustmentWriteOperation,
  input: Record<string, unknown>,
) => {
  const done = await h.plans.adjustments.execute(operation, {
    request_id: rid(),
    ...input,
  });
  expect(done.error, done.error?.message).toBeNull();
  return done.result!.plan_adjustment;
};

const holiday = (h: Harness, to: { bench: string; squat: string }) =>
  execute(h, "create_plan_adjustment", {
    timezone: "Europe/Berlin",
    kind: "range",
    start_date_local: "2026-11-17",
    end_date_local: "2026-12-07",
    replacements: [
      { from_exercise_id: "plan-fx-bench", to_exercise_id: to.bench },
      { from_exercise_id: "plan-fx-squat", to_exercise_id: to.squat },
    ],
  });

type View = Awaited<ReturnType<typeof holiday>>;
const reps = (view: View, id: string) => {
  const e = view.sessions
    .flatMap((s) => s.exercises)
    .find((x) => x.exercise_id === id)!;
  return [e.rep_min, e.rep_max];
};

/** What the plan itself asks of an exercise. */
async function planned(h: Harness, id: string) {
  const row = (await h.dataset()).planItems.find(
    (i) => i.plan_version_id === "pfx-v2" && i.exercise_id === id,
  )!;
  return [row.rep_min, row.rep_max];
}

const FREE = { bench: "push-up", squat: "bodyweight-squat" };

describe("swaps for exercises without weight", () => {
  it("take ten to twenty repetitions, on the card and in the plan rows", async () => {
    const h = at("advanced");
    const view = await holiday(h, FREE);
    for (const id of Object.values(FREE)) {
      expect(reps(view, id)).toEqual([10, 20]);
      const row = (await h.dataset()).planItems.find(
        (i) =>
          i.plan_version_id === view.adjustment.plan_version_id &&
          i.exercise_id === id,
      )!;
      expect([row.rep_min, row.rep_max]).toEqual([10, 20]);
    }
    // The active plan and the exercises not swapped stay as they are.
    expect(await planned(h, "plan-fx-bench")).not.toEqual([10, 20]);
    expect(reps(view, "plan-fx-legpress")).toEqual(
      await planned(h, "plan-fx-legpress"),
    );
  });

  it("keep the plan's range for beginners and an unknown level", async () => {
    for (const level of ["beginner", null] as const) {
      const h = at(level);
      const view = await holiday(h, FREE);
      expect(reps(view, "push-up")).toEqual(await planned(h, "plan-fx-bench"));
    }
  });

  it("keep it for weights and for hard exercises without weight", async () => {
    const h = at("advanced");
    const view = await holiday(h, {
      bench: "plan-fx-db-bench",
      squat: "pistol-squat",
    });
    expect(reps(view, "plan-fx-db-bench")).toEqual(
      await planned(h, "plan-fx-bench"),
    );
    expect(reps(view, "pistol-squat")).toEqual(
      await planned(h, "plan-fx-squat"),
    );
  });

  it("survive a change of the plan while the adjustment runs", async () => {
    const h = at("advanced");
    const made = (await holiday(h, FREE)).adjustment;
    await execute(h, "confirm_plan_adjustment", {
      plan_adjustment_id: made.plan_adjustment_id,
      expected_row_revision: made.row_revision,
    });
    h.advance();
    const draft = (
      await h.ok("create_plan_version", {
        request_id: rid(),
        source_plan_version_id: "pfx-v2",
      })
    ).plan!.version;
    const position = draft.sessions
      .flatMap((s) => s.exercises)
      .find((e) => e.exercise_id === "plan-fx-legpress")!;
    const edited = (
      await h.ok("update_plan_draft", {
        request_id: rid(),
        plan_version_id: draft.plan_version_id,
        expected_row_revision: draft.row_revision,
        edits: [
          {
            type: "replace_plan_exercise",
            plan_item_id: position.plan_item_id,
            new_exercise_id: "plan-fx-split-squat",
          },
        ],
      })
    ).plan!.version;
    const { activation } = await h.ok("activate_training_plan", {
      request_id: rid(),
      plan_version_id: edited.plan_version_id,
      expected_row_revision: edited.row_revision,
      confirmation: {
        plan_version_id: edited.plan_version_id,
        row_revision: edited.row_revision,
        confirmed: true,
      },
    });
    expect(activation!.adjustments).toMatchObject([{ outcome: "carried" }]);
    const list = await h.plans.adjustments.list({}, true, undefined);
    expect(reps(list.running!, "push-up")).toEqual([10, 20]);
  });
});
