/**
 * "Angaben ändern" after the setup (owner, 22.12.2026), the card's and the
 * chat's way: the answers are saved in the finished setup, a new draft holds
 * the new days exactly and waits for the yes. The active plan, the workouts
 * and the weights stay. The person is invented.
 */
import { randomUUID } from "node:crypto";
import { describe, expect, test } from "vitest";
import { catalogRow } from "../src/server/account/catalog";
import { createFixtureOnboarding } from "../src/server/onboarding/fixture";
import { planFixtureDataset } from "../src/server/plan/fixture";
import { STARTER_EXERCISES } from "../src/shared/exercise-starter-catalog";
import {
  cardProfileOf,
  cardViewOf,
  editedStateOf,
  patchOf,
  type CardProfile,
} from "../src/views/model/onboarding";
import { CARD_STRENGTH, emptyProfile } from "./helpers/stresstest-plan";

const FOUR_DAYS: Partial<CardProfile> = {
  ...CARD_STRENGTH,
  days: 4,
  trainingDays: ["mon", "wed", "fri"],
  run: true,
  runGoals: ["fitness"],
  runStand: { recent: "gt10", years: "1to3" },
  runDays: ["sat"],
  priority: "strength",
};

async function finished() {
  let now = Date.parse("2026-12-22T10:00:00Z");
  const runtime = createFixtureOnboarding({
    dataset: {
      ...planFixtureDataset("empty"),
      exercises: STARTER_EXERCISES.map((e) =>
        catalogRow(e, "2026-01-01T00:00:00Z"),
      ),
    },
    clock: () => new Date((now += 1000)),
  });
  const { onboarding: service, plans, store } = runtime;
  const request_id = () => randomUUID();
  await service.startOnboarding({ request_id: request_id() });
  const first: any = await service.updateProfile({
    request_id: request_id(),
    profile: patchOf(
      emptyProfile() as any,
      { path: "arnold_plan", healthNotice: true, ...FOUR_DAYS } as any,
    ) as any,
  });
  expect(first.ok, JSON.stringify(first.error)).toBe(true);
  const built: any = await service.buildPlanProposal({
    request_id: request_id(),
  });
  expect(built.ok, JSON.stringify(built.error)).toBe(true);
  const { plan_version_id, row_revision } = built.state.plan;
  await service.confirmPlan({
    request_id: request_id(),
    confirmation: { plan_version_id, row_revision, confirmed: true },
  } as any);
  const done: any = await service.finishSetup({ request_id: request_id() });
  expect(done.state.session.status).toBe("COMPLETED");
  const activeId = async () =>
    (await plans.context({})).active_plan_version_id!;
  const active = ((await plans.context({})) as any).plan;
  /** The week of a version: strength sessions, runs, training days. */
  const weekOf = async (id: string) => {
    const { plan } = await plans.getPlan({ plan_version_id: id });
    const runs = plan.run_sessions ?? [];
    return {
      strength: plan.sessions.length,
      runs: runs.length,
      days: new Set([...plan.sessions, ...runs].map((x) => x.preferred_weekday))
        .size,
    };
  };
  const draft = async (more: Record<string, unknown> = {}) => {
    const result: any = await plans.execute("create_training_plan", {
      request_id: request_id(),
      name: active.name,
      plan_family_id: active.plan_family_id,
      sessions: [],
      picks: [],
      ...more,
    });
    return { error: result.error, version: result.result?.plan?.version };
  };
  const change = (taps: Partial<CardProfile>) =>
    service.getOnboardingState({}).then((state) =>
      service.updateProfile({
        request_id: request_id(),
        expected_revision: state.session.revision,
        profile: patchOf(state.session.profile, taps) as any,
      }),
    );
  return { service, plans, store, activeId, weekOf, draft, change };
}

describe("a finished account changes its answers", () => {
  test("4 to 6 days, more runs, another focus: a draft, then the yes", async () => {
    const a = await finished();
    const before = await a.activeId();
    expect(await a.weekOf(before)).toEqual({ strength: 3, runs: 1, days: 4 });
    const data = await a.store.read();

    const saved: any = await a.change({
      days: 6,
      trainingDays: ["mon", "thu"],
      runDays: ["tue", "wed", "fri", "sat"],
      priority: "running",
    });
    expect(saved.ok, JSON.stringify(saved.error)).toBe(true);
    // Still set up; the card shows the new answers when opened again.
    expect(saved.state.session.status).toBe("COMPLETED");
    expect(await a.service.setupRequired()).toBe(false);
    expect(cardProfileOf(saved.state.session.profile)).toMatchObject({
      days: 6,
      trainingDays: ["mon", "thu"],
      runDays: ["tue", "wed", "fri", "sat"],
      priority: "running",
    });
    // Saving alone changes no plan.
    expect(await a.activeId()).toBe(before);
    expect((await a.store.read()).plans.length).toBe(data.plans.length);
    expect((await a.store.read()).runProfiles[0]!.runs_per_week).toBe(4);

    const { error, version } = await a.draft();
    expect(error, JSON.stringify(error)).toBeNull();
    expect(await a.weekOf(version.plan_version_id)).toEqual({
      strength: 2,
      runs: 4,
      days: 6,
    });
    const row = (await a.store.read()).plans.find(
      (p) => p.plan_version_id === version.plan_version_id,
    ) as any;
    expect(row.week_scaffold.profile.priority_override).toBe("running");
    expect(row.week_scaffold.template.priority).toBe("running");
    // The plan the user trains with is the old one until the yes.
    expect(version.status).toBe("draft");
    expect(await a.activeId()).toBe(before);
    expect(await a.weekOf(before)).toEqual({ strength: 3, runs: 1, days: 4 });

    const activated: any = await a.plans.execute("activate_training_plan", {
      request_id: randomUUID(),
      plan_version_id: version.plan_version_id,
      expected_row_revision: version.row_revision,
      confirmation: {
        plan_version_id: version.plan_version_id,
        row_revision: version.row_revision,
        confirmed: true,
      },
    });
    expect(activated.error, JSON.stringify(activated.error)).toBeNull();
    expect(await a.activeId()).toBe(version.plan_version_id);
    // What was trained stays as it was.
    const after = await a.store.read();
    expect(after.workouts).toEqual(data.workouts);
    expect(after.sets).toEqual(data.sets);
  });

  test("sessions the user swapped stay swapped in the new draft", async () => {
    const a = await finished();
    const days = async (id: string) =>
      (await a.plans.getPlan({ plan_version_id: id })).plan.sessions
        .map((s) => [
          s.session_name.replace(/ \S*(tag|woch)$/, ""),
          s.preferred_weekday,
        ])
        .sort();
    const { plan } = await a.plans.getPlan({
      plan_version_id: await a.activeId(),
    });
    const copy: any = await a.plans.execute("create_plan_version", {
      request_id: randomUUID(),
      source_plan_version_id: plan.plan_version_id,
    });
    const v = copy.result.plan.version;
    const [x, y] = v.sessions;
    const swapped: any = await a.plans.execute("update_plan_draft", {
      request_id: randomUUID(),
      plan_version_id: v.plan_version_id,
      expected_row_revision: v.row_revision,
      edits: [
        [x.session_id, y.preferred_weekday],
        [y.session_id, x.preferred_weekday],
      ].map(([session_id, preferred_weekday]) => ({
        type: "set_session_weekday",
        session_id,
        preferred_weekday,
      })),
    });
    const version = swapped.result.plan.version;
    const active: any = await a.plans.execute("activate_training_plan", {
      request_id: randomUUID(),
      plan_version_id: version.plan_version_id,
      expected_row_revision: version.row_revision,
      confirmation: {
        plan_version_id: version.plan_version_id,
        row_revision: version.row_revision,
        confirmed: true,
      },
    });
    expect(active.error, JSON.stringify(active.error)).toBeNull();
    const wanted = await days(version.plan_version_id);
    expect(wanted).not.toEqual(await days(plan.plan_version_id));

    await a.change({ minutes: 45 });
    const next = await a.draft();
    expect(next.error, JSON.stringify(next.error)).toBeNull();
    expect(await days(next.version.plan_version_id)).toEqual(wanted);
    // What the card "Planänderung" says above the changes.
    const compared = await a.plans.compare({
      from_plan_version_id: version.plan_version_id,
      to_plan_version_id: next.version.plan_version_id,
    });
    expect(compared.kept_days?.[0]).toContain("Wie in deinem bisherigen Plan");
  });

  test("the chat's way without weekdays: profile_changes hold exactly or ask", async () => {
    const a = await finished();
    const open = await a.draft({ profile_changes: { days_per_week: 6 } });
    expect(open.error.code).toBe("VALIDATION_ERROR");
    expect(open.error.message).toContain("Wie viele Krafttage");
    const { error, version } = await a.draft({
      profile_changes: {
        days_per_week: 6,
        strength_days_per_week: 2,
        run: { runs_per_week: 4 },
        priority_override: "running",
      },
    });
    expect(error, JSON.stringify(error)).toBeNull();
    expect(await a.weekOf(version.plan_version_id)).toEqual({
      strength: 2,
      runs: 4,
      days: 6,
    });
  });

  test("answers that do not fit are refused, nothing is stored", async () => {
    const a = await finished();
    const before = await a.service.getOnboardingState({});
    const over: any = await a.change({ days: 2 });
    expect(over.ok).toBe(false);
    expect(over.error.code).toBe("PROFILE_INCOMPLETE");
    expect(over.error.message).toContain("4 Trainingstage gewählt");
    const path: any = await a.service.updateProfile({
      request_id: randomUUID(),
      profile: { path: "own_plan" },
    });
    expect(path.ok).toBe(false);
    const after = await a.service.getOnboardingState({});
    expect(after.session.revision).toBe(before.session.revision);
    // The card says the same before anything is sent.
    const view = cardViewOf(
      editedStateOf(before, patchOf(before.session.profile, { days: 2 })),
      "later",
    );
    expect(view.canCreatePlan).toBe(false);
  });

  test("a change leaves what was changed in the run profile alone", async () => {
    const a = await finished();
    const run = (await a.store.read()).runProfiles[0]!;
    await a.change({ minutes: 45 });
    expect((await a.store.read()).runProfiles[0]).toEqual(run);
  });

  test("the new draft keeps the weights and fills new ones like the setup", async () => {
    const a = await finished();
    const planOf = async (id: string) =>
      (await a.plans.getPlan({ plan_version_id: id })).plan;
    const rows = (plan: Awaited<ReturnType<typeof planOf>>) =>
      plan.sessions.flatMap((s) => s.exercises);
    const old = await planOf(await a.activeId());
    const loaded = rows(old).filter((e) => e.target_load_kg !== null);
    expect(loaded.length).toBeGreaterThan(3);

    // The user's own weight for one exercise, taken over into the plan.
    const own = loaded.find(
      (e) =>
        rows(old).filter((x) => x.exercise_id === e.exercise_id).length < 2,
    )!;
    const copy: any = await a.plans.createPlanVersion({
      request_id: randomUUID(),
      source_plan_version_id: old.plan_version_id,
    });
    const draft = copy.result.plan.version;
    const position = rows(draft).find(
      (e) => e.exercise_id === own.exercise_id,
    )!;
    const edited: any = await a.plans.updatePlanDraft({
      request_id: randomUUID(),
      plan_version_id: draft.plan_version_id,
      expected_row_revision: draft.row_revision,
      edits: [
        {
          type: "update_plan_exercise_targets",
          plan_item_id: position.plan_item_id,
          targets: { target_load_kg: 33 },
        },
      ],
    });
    const { plan_version_id, row_revision } = edited.result.plan.version;
    const activated: any = await a.plans.activateTrainingPlan({
      request_id: randomUUID(),
      plan_version_id,
      expected_row_revision: row_revision,
      confirmation: { plan_version_id, row_revision, confirmed: true },
    });
    expect(activated.error, JSON.stringify(activated.error)).toBeNull();

    // The card's rebuild, with nothing changed.
    const { error, version } = await a.draft();
    expect(error, JSON.stringify(error)).toBeNull();
    const now = rows(await planOf(version.plan_version_id));
    for (const e of loaded) {
      const again = now.filter((x) => x.exercise_id === e.exercise_id);
      for (const x of again)
        expect(x.target_load_kg, e.exercise_id).not.toBeNull();
    }
    expect(
      now.find((x) => x.exercise_id === own.exercise_id)!.target_load_kg,
    ).toBe(33);
    // Arnold's estimates stay marked, the user's weight is not one.
    const card = await a.service.planCard({
      plan_version_id: version.plan_version_id,
    });
    const marked = new Set(card.load_estimates.map((e) => e.plan_item_id));
    expect(marked.size).toBeGreaterThan(2);
    expect(
      now.some(
        (x) => x.exercise_id === own.exercise_id && marked.has(x.plan_item_id),
      ),
    ).toBe(false);
    const compared = await a.plans.compare({
      from_plan_version_id: plan_version_id,
      to_plan_version_id: version.plan_version_id,
    });
    expect(
      compared.changes.filter((c) => c.field === "target_load_kg"),
    ).toEqual([]);

    // Another week: what is new there gets a start weight, too.
    await a.change({ days: 6, trainingDays: ["mon", "tue", "thu", "fri"] });
    const wider = await a.draft();
    const card2 = await a.service.planCard({
      plan_version_id: wider.version.plan_version_id,
    });
    const known = new Set(rows(old).map((e) => e.exercise_id));
    const fresh = rows(card2.plan!).filter(
      (e) => !known.has(e.exercise_id) && e.target_load_kg !== null,
    );
    expect(fresh.length).toBeGreaterThan(0);
  });
});
