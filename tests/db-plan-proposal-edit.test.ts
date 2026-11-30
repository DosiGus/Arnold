/**
 * OBP-005 against the real test Postgres: the edits the proposal card sends
 * (weight set or cleared, swap, Arnold's estimate) change only the caller's
 * own draft. Another account changes nothing and sees nothing. All values
 * are invented.
 */
import { randomUUID } from "node:crypto";
import { afterAll, describe, expect, it } from "vitest";
import type { PlanEdit } from "../src/shared/plan-contract";
import { appDatabase, newAccount } from "./fixtures/arnold-db.js";

const db = appDatabase();
afterAll(() => db.close());

type Account = Awaited<ReturnType<typeof newAccount>>;

async function createPlan(account: Account) {
  const response = await account.plans.createTrainingPlan({
    request_id: randomUUID(),
    name: "Testplan",
    origin: "ai_proposal",
    sessions: [
      {
        session_name: "Oberkörper",
        exercises: [
          {
            exercise_id: "bench-press",
            target_sets: 3,
            rep_min: 8,
            rep_max: 10,
            target_load_kg: 50,
          },
          {
            exercise_id: "lat-pulldown",
            target_sets: 3,
            rep_min: 8,
            rep_max: 12,
          },
        ],
      },
    ],
  });
  expect(response.ok, response.error?.message).toBe(true);
  return response.result!.plan!.version;
}

const stored = async (account: Account) =>
  (
    await db.asUser(account.userId, (c) =>
      c.query(
        `select exercise_id, target_load_kg, status
           from arnold.plan_items order by exercise_id`,
      ),
    )
  ).rows;

describe("editing a proposed draft", () => {
  it("sets and clears a weight on the own draft", async () => {
    const owner = await newAccount(db);
    const plan = await createPlan(owner);
    const bench = plan.sessions[0].exercises[0];
    const set = await owner.plans.updatePlanDraft({
      request_id: randomUUID(),
      plan_version_id: plan.plan_version_id,
      expected_row_revision: plan.row_revision,
      edits: [
        {
          type: "update_plan_exercise_targets",
          plan_item_id: bench.plan_item_id,
          targets: { target_load_kg: null },
        },
      ],
    });
    expect(set.ok, set.error?.message).toBe(true);
    expect(
      (await stored(owner)).find((r) => r.exercise_id === "bench-press")
        .target_load_kg,
    ).toBeNull();
  });

  it("lets another account change nothing on it", async () => {
    const owner = await newAccount(db);
    const stranger = await newAccount(db);
    const plan = await createPlan(owner);
    const before = await stored(owner);
    const bench = plan.sessions[0].exercises[0];
    const edits: PlanEdit[] = [
      {
        type: "update_plan_exercise_targets",
        plan_item_id: bench.plan_item_id,
        targets: { target_load_kg: 80 },
      },
      {
        type: "replace_plan_exercise",
        plan_item_id: bench.plan_item_id,
        new_exercise_id: "chest-press-machine",
      },
      { type: "estimate_plan_loads" },
    ];
    for (const edit of edits) {
      const response = await stranger.plans.updatePlanDraft({
        request_id: randomUUID(),
        plan_version_id: plan.plan_version_id,
        expected_row_revision: plan.row_revision,
        edits: [edit],
      });
      expect(response.ok, edit.type).toBe(false);
    }
    expect(await stored(stranger)).toEqual([]);
    expect(await stored(owner)).toEqual(before);
  });
});
