/**
 * Setups stored before the question on the equipment at home (22.12.2026):
 * an open one leads to the question and keeps its draft, a finished one keeps
 * planning, in the studio where there is one. All people are invented.
 */
import { randomUUID } from "node:crypto";
import { expect, test } from "vitest";
import { catalogRow } from "../src/server/account/catalog";
import { createFixtureOnboarding } from "../src/server/onboarding/fixture";
import { InMemoryOnboardingRepository } from "../src/server/onboarding/repository";
import { planFixtureDataset } from "../src/server/plan/fixture";
import { plannerProfileFor } from "../src/server/plan/planner-profile";
import { STARTER_EXERCISES } from "../src/shared/exercise-starter-catalog";
import { cardViewOf, patchOf } from "../src/views/model/onboarding";
import { CARD_STRENGTH, emptyProfile } from "./helpers/stresstest-plan";

const NOW = new Date("2026-12-22T10:00:00Z");

/** A repository whose stored setups can lose the answer, as before. */
class OldRepository extends InMemoryOnboardingRepository {
  async forgetEquipment() {
    const records = await this.load();
    for (const r of records) delete r.session.profile.training.equipment;
    await this.store(records);
  }
}

async function oldSetup(places: string[]) {
  const repository = new OldRepository();
  const { onboarding: service } = createFixtureOnboarding({
    planner: "v2",
    repository,
    dataset: {
      ...planFixtureDataset("empty"),
      exercises: STARTER_EXERCISES.map((e) =>
        catalogRow(e, "2026-01-01T00:00:00Z"),
      ),
    },
    clock: () => NOW,
  });
  await service.startOnboarding({ request_id: randomUUID() });
  const saved: any = await service.updateProfile({
    request_id: randomUUID(),
    profile: patchOf(
      emptyProfile() as any,
      {
        path: "arnold_plan",
        healthNotice: true,
        ...CARD_STRENGTH,
        places,
        equipment: ["dumbbells"],
      } as any,
    ) as any,
  });
  expect(saved.ok).toBe(true);
  const built: any = await service.buildPlanProposal({
    request_id: randomUUID(),
  });
  expect(built.ok).toBe(true);
  await repository.forgetEquipment();
  return { service, repository };
}

test.each([[["home"]], [["gym", "home"]]])(
  "open setup with a draft, %j: the question is open, the answer leads on",
  async (places) => {
    const { service } = await oldSetup(places);
    const state: any = await service.getOnboardingState({});
    expect(state.session.status).toBe("REVIEWING_PLAN");
    expect(state.plan.sessions.length).toBeGreaterThan(0);
    expect(state.progress.missing_fields).toEqual(["training.equipment"]);
    expect(state.open_questions.map((q: any) => q.id)).toContain(
      "training.equipment",
    );
    const view: any = cardViewOf(state, "open", "2026-12-22", "v2");
    expect(view.profile.equipment).toBeUndefined();

    const refused: any = await service.buildPlanProposal({
      request_id: randomUUID(),
      rebuild: true,
    });
    expect(refused.error.code).toBe("PROFILE_INCOMPLETE");
    expect(refused.state.progress.missing_fields).toEqual([
      "training.equipment",
    ]);

    const answered: any = await service.updateProfile({
      request_id: randomUUID(),
      profile: { training: { equipment: [] } } as any,
    });
    expect(answered.ok).toBe(true);
    const built: any = await service.buildPlanProposal({
      request_id: randomUUID(),
      rebuild: true,
    });
    expect(built.ok, JSON.stringify(built.error)).toBe(true);
  },
);

test("finished setup without the answer: planned for the studio if there is one", async () => {
  const { service } = await oldSetup(["gym", "home"]);
  const setup = ((await service.getOnboardingState({})) as any).session.profile;
  const raw = (places: string[]) =>
    plannerProfileFor({
      setup: {
        ...setup,
        training: { ...setup.training, places, environment: undefined },
      },
      run_profile: null,
      mobility_profile: null,
      health_notice: null,
      active_plan: null,
    } as any) as any;
  expect(raw(["gym", "home"])).toMatchObject({
    ok: true,
    profile: { environment: "gym", strength_at_gym_for_bare_home: true },
  });
  expect(raw(["home"])).toMatchObject({
    ok: true,
    profile: { environment: "home", equipment: [] },
  });
});
