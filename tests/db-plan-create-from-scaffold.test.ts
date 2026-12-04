/**
 * W3-07a (ARN-WP, Handbuch 4.6 "Schreiben") against the real test Postgres:
 * `createFromScaffold` stores version, bound scaffold, positions with
 * `slot_id`, runs with placement and race flag and own cardio sessions in
 * one transaction; the plan check reads them back the same way (planned
 * mode); a dry run writes no row; another account sees nothing. All values
 * are invented.
 */
import { afterAll, describe, expect, it } from "vitest";
import { TrainingPlanService } from "../src/server/plan/service";
import { appDatabase, asOwner, newAccount } from "./fixtures/arnold-db.js";
import { NO_SETUP } from "./fixtures/arnold-plan";
import { inputOf, scaffoldOf } from "./helpers/plan-scaffold";

const db = appDatabase();
afterAll(() => db.close());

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
    mode: "database",
    trackerId: account.trackerId,
    store: account.store,
    authorization,
  });
  plans.usePlannerProfileSource(NO_SETUP);
  return { ...account, plans };
}

const countRows = (userId: string) =>
  asOwner(async (client) => {
    const count = async (table: string) =>
      Number(
        (
          await client.query(
            `select count(*)::int as n from arnold.${table} where user_id = $1`,
            [userId],
          )
        ).rows[0].n,
      );
    return {
      plans: await count("plan_versions"),
      items: await count("plan_items"),
      runs: await count("plan_run_sessions"),
      cardio: await count("plan_cardio_sessions"),
    };
  });

describe("createFromScaffold in the database", () => {
  const scaffold = scaffoldOf("B22");

  it("writes nothing in a dry run", async () => {
    const account = await v2Account();
    const before = await countRows(account.userId);
    const response = await account.plans.createFromScaffold(
      inputOf(scaffold, { dry_run: true, request_id: "db-dry" }),
    );
    expect(response.ok, JSON.stringify(response.error)).toBe(true);
    expect(await countRows(account.userId)).toEqual(before);
  });

  it("stores scaffold, slot ids, run placement and cardio in one write and checks it in planned mode", async () => {
    const account = await v2Account();
    const input = inputOf(scaffold, { request_id: "db-cfs" });
    const response = await account.plans.createFromScaffold(input);
    expect(response.ok, JSON.stringify(response.error)).toBe(true);
    const id = response.result!.plan!.version.plan_version_id;
    const data = await account.store.read();
    const plan = data.plans.find((p) => p.plan_version_id === id)!;
    expect(plan.week_scaffold?.kind).toBe("planned");
    const items = data.planItems.filter((i) => i.plan_version_id === id);
    expect(items.length).toBeGreaterThan(0);
    expect(items.every((i) => typeof i.slot_id === "string")).toBe(true);
    const runs = data.planRunSessions.filter((r) => r.plan_version_id === id);
    expect(runs.length).toBe(input.built.runs.length);
    expect(runs.every((r) => r.placement !== undefined)).toBe(true);
    expect(
      (data.planCardioSessions ?? []).filter((c) => c.plan_version_id === id)
        .length,
    ).toBe(input.built.cardio.length);
    const checked = await account.plans.validate({ plan_version_id: id });
    expect(checked.rule_mode).toBe("planned");
    expect(checked.findings).toEqual(response.result!.validation!.findings);
    // Repeating the request returns the stored receipt.
    const again = await account.plans.createFromScaffold(input);
    expect(again.replayed).toBe(true);
    // Another account sees nothing of it.
    const other = await v2Account();
    expect(
      (await other.store.read()).plans.some((p) => p.plan_version_id === id),
    ).toBe(false);
  });
});
