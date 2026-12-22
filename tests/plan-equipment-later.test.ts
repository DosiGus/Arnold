/**
 * Equipment at home bought after the setup: a finished account gets it into a
 * new plan with `profile_changes.equipment`, activates it and trains with it.
 * The person is invented.
 */
import { randomUUID } from "node:crypto";
import { expect, test } from "vitest";
import { catalogRow } from "../src/server/account/catalog";
import { createFixtureOnboarding } from "../src/server/onboarding/fixture";
import { planFixtureDataset } from "../src/server/plan/fixture";
import { STARTER_EXERCISES } from "../src/shared/exercise-starter-catalog";
import { patchOf } from "../src/views/model/onboarding";
import { CARD_STRENGTH, emptyProfile } from "./helpers/stresstest-plan";

const NOW = new Date("2026-12-22T10:00:00Z");

async function finishedAtHome() {
  const runtime = createFixtureOnboarding({
    dataset: {
      ...planFixtureDataset("empty"),
      exercises: STARTER_EXERCISES.map((e) =>
        catalogRow(e, "2026-01-01T00:00:00Z"),
      ),
    },
    clock: () => NOW,
  });
  const service = runtime.onboarding;
  await service.startOnboarding({ request_id: randomUUID() });
  await service.updateProfile({
    request_id: randomUUID(),
    profile: patchOf(
      emptyProfile() as any,
      {
        path: "arnold_plan",
        healthNotice: true,
        ...CARD_STRENGTH,
        places: ["home"],
        equipment: [],
      } as any,
    ) as any,
  });
  const built: any = await service.buildPlanProposal({
    request_id: randomUUID(),
  });
  expect(built.ok, JSON.stringify(built.error)).toBe(true);
  const { plan_version_id, row_revision } = built.state.plan;
  const confirmed: any = await service.confirmPlan({
    request_id: randomUUID(),
    confirmation: { plan_version_id, row_revision, confirmed: true },
  } as any);
  expect(confirmed.ok, JSON.stringify(confirmed.error)).toBe(true);
  const done: any = await service.finishSetup({ request_id: randomUUID() });
  expect(done.state.session.status).toBe("COMPLETED");
  return runtime;
}

test("a finished account adds equipment: the new plan uses it and can be activated", async () => {
  const { plans, store } = await finishedAtHome();
  const active = ((await plans.context({})) as any).plan;
  const equipmentOf = async (plan_version_id: string) => {
    const { planItems, exercises } = await store.read();
    return new Set(
      planItems
        .filter((i) => i.plan_version_id === plan_version_id)
        .map(
          (i) =>
            exercises.find((e) => e.exercise_id === i.exercise_id)!.equipment,
        ),
    );
  };
  const before = await equipmentOf(active.plan_version_id);

  const result: any = await plans.execute("create_training_plan", {
    request_id: randomUUID(),
    name: "Mit Hanteln",
    sessions: [],
    plan_family_id: active.plan_family_id,
    profile_changes: { equipment: ["dumbbells", "pull_up_bar"] },
  });
  expect(result.error, JSON.stringify(result.error)).toBeNull();
  const draft = result.result.plan.version;
  const after = await equipmentOf(draft.plan_version_id);
  expect([...after].some((e) => !before.has(e))).toBe(true);
  // The plan the user trains with is untouched until the yes.
  expect((await plans.context({})).active_plan_version_id).toBe(
    active.plan_version_id,
  );
  const activated: any = await plans.execute("activate_training_plan", {
    request_id: randomUUID(),
    plan_version_id: draft.plan_version_id,
    expected_row_revision: draft.row_revision,
    confirmation: {
      plan_version_id: draft.plan_version_id,
      row_revision: draft.row_revision,
      confirmed: true,
    },
  });
  expect(activated.error, JSON.stringify(activated.error)).toBeNull();
});

test("an unknown piece of equipment is refused, nothing is stored", async () => {
  const { plans, store } = await finishedAtHome();
  const count = (await store.read()).plans.length;
  const result: any = await plans.execute("create_training_plan", {
    request_id: randomUUID(),
    name: "Mit Raumschiff",
    sessions: [],
    profile_changes: { equipment: ["spaceship"] },
  } as any);
  expect(result.error.code).toBe("VALIDATION_ERROR");
  expect((await store.read()).plans.length).toBe(count);
});
