/**
 * OBP-008: what the model has to read for a plan proposal, how often a call
 * reads the whole dataset, the sign that the model has started, and a chat
 * request that arrives twice. Synthetic data only.
 */
import { randomUUID } from "node:crypto";
import { describe, expect, it, vi } from "vitest";
import { catalogRow } from "../src/server/account/catalog";
import { createFixtureOnboarding } from "../src/server/onboarding/fixture";
import { DUPLICATE_PROPOSAL_MS } from "../src/server/onboarding/service";
import { planFixtureDataset } from "../src/server/plan/fixture";
import {
  CATALOG_4_NEW_IDS,
  exercisesFor,
  STARTER_EXERCISES,
} from "../src/shared/exercise-starter-catalog";
import { HEALTH_NOTICE_TEXT_VERSION } from "../src/shared/health-notice";
import type { OnboardingProfilePatch } from "../src/shared/onboarding-contract";
import type { PlannerRoute } from "../src/server/planner-config";
import { PLANNER_MODES } from "./helpers/planner-modes";

const rid = () => randomUUID();

const TRAINING = {
  primary_goal: "muscle_gain",
  experience: "intermediate",
  days_per_week: 3,
  session_minutes: 60,
  environment: "gym",
} as const;

const atHome: OnboardingProfilePatch["training"] = {
  ...TRAINING,
  environment: "home",
  equipment: ["dumbbells"],
};

/** A setup with the full starter catalog, as a real account has it. */
async function setup(
  training: OnboardingProfilePatch["training"] = TRAINING,
  path: "arnold_plan" | "own_plan" = "arnold_plan",
  planner: PlannerRoute = "v1",
) {
  let now = Date.parse("2026-11-30T10:00:00Z");
  const runtime = createFixtureOnboarding({
    dataset: {
      ...planFixtureDataset("empty"),
      exercises: STARTER_EXERCISES.map((e) =>
        catalogRow(e, "2026-01-01T00:00:00Z"),
      ),
    },
    clock: () => new Date(now),
    planner,
  });
  const service = runtime.onboarding;
  await service.startOnboarding({ request_id: rid() });
  const saved = await service.updateProfile({
    request_id: rid(),
    profile: {
      path,
      training,
      // Route v2 needs the confirmed health notice (W4-01).
      ...(planner === "v2"
        ? {
            person: {
              health_notice: {
                acknowledge: true,
                text_version: HEALTH_NOTICE_TEXT_VERSION,
                adult_confirmed: true,
              },
            },
          }
        : {}),
    },
  });
  expect(saved.ok, saved.error?.message).toBe(true);
  return {
    runtime,
    service,
    later: (ms: number) => {
      now += ms;
    },
  };
}

/** Three sessions of ids that need no equipment at all. */
const SESSIONS = ["Oberkörper", "Beine", "Ganzkörper"].map(
  (session_name, i) => ({
    session_name,
    exercises: [
      {
        exercise_id: exercisesFor("home", [])[i]!.exercise_id,
        target_sets: 3,
        rep_min: 8,
        rep_max: 12,
        rest_seconds: 90,
      },
    ],
  }),
);

const proposal = (extra: object = {}) => ({
  request_id: rid(),
  name: "Drei Tage",
  origin: "ai_proposal" as const,
  sessions: SESSIONS,
  ...extra,
});

describe("the brief only holds what the model chooses from", () => {
  it("leaves out avoided exercises and those the equipment does not allow", async () => {
    const possible = exercisesFor("home", ["dumbbells"]).map(
      (e) => e.exercise_id,
    );
    const avoided = possible[0]!;
    const needsMore = STARTER_EXERCISES.find(
      (e) => !possible.includes(e.exercise_id),
    )!.exercise_id;
    const preferred = STARTER_EXERCISES.filter(
      (e) => !possible.includes(e.exercise_id),
    )[1]!.exercise_id;
    const { service } = await setup({
      ...atHome,
      avoided_exercise_ids: [avoided],
      preferred_exercise_ids: [preferred],
    });
    const brief = await service.getBrief({});
    const ids = brief.exercise_catalog.map((e) => e.exercise_id);
    expect(ids).not.toContain(avoided);
    expect(ids).not.toContain(needsMore);
    expect(ids).toContain(preferred);
    // Catalog 4 stays out of the brief unless preferred (W1-04).
    expect(ids.length).toBe(
      possible.filter((id) => !CATALOG_4_NEW_IDS.has(id)).length - 1 + 1,
    );
    const entry = brief.exercise_catalog[0]!;
    expect(Object.keys(entry)).not.toContain("default_load_basis");
    expect(entry).toMatchObject({
      name_de: expect.any(String),
      equipment: expect.any(String),
      primary_muscle: expect.any(String),
    });
    expect(brief.exercise_catalog.some((e) => e.kind === "strength")).toBe(
      false,
    );
  });

  it("keeps the catalog of before catalog 4 for the user's own plan", async () => {
    const { service } = await setup(atHome, "own_plan");
    const brief = await service.getBrief({});
    expect(brief.exercise_catalog.length).toBe(
      STARTER_EXERCISES.length - CATALOG_4_NEW_IDS.size,
    );
  });

  it("offers an account without preferences exactly the 182 exercises of before catalog 4", async () => {
    const before = STARTER_EXERCISES.slice(0, 182).map((e) => e.exercise_id);
    // The 138 new ids are the rest of the list, and none of them is offered.
    expect(
      STARTER_EXERCISES.slice(182)
        .map((e) => e.exercise_id)
        .sort(),
    ).toEqual([...CATALOG_4_NEW_IDS].sort());
    const { service } = await setup(TRAINING);
    const brief = await service.getBrief({});
    expect(brief.exercise_catalog.map((e) => e.exercise_id)).toEqual(before);
  });

  it("offers a new exercise the user prefers", async () => {
    const preferred = [...CATALOG_4_NEW_IDS][0]!;
    const { service } = await setup({
      ...TRAINING,
      preferred_exercise_ids: [preferred],
    });
    const brief = await service.getBrief({});
    const ids = brief.exercise_catalog.map((e) => e.exercise_id);
    expect(ids).toContain(preferred);
    expect(ids).toHaveLength(183);
  });

  it("still accepts any catalog exercise in a proposal", async () => {
    const { service } = await setup(atHome);
    const brief = await service.getBrief({});
    const offered = new Set(brief.exercise_catalog.map((e) => e.exercise_id));
    const other = STARTER_EXERCISES.find((e) => !offered.has(e.exercise_id))!;
    const submitted = await service.submitPlanProposal(
      proposal({
        sessions: SESSIONS.map((s, i) =>
          i
            ? s
            : {
                ...s,
                exercises: [
                  { ...s.exercises[0]!, exercise_id: other.exercise_id },
                ],
              },
        ),
      }),
    );
    expect(submitted.ok, submitted.error?.message).toBe(true);
  });
});

describe("dataset reads per call", () => {
  it("reads the catalog at most once per call", async () => {
    const { runtime, service } = await setup();
    const read = vi.spyOn(runtime.store, "read");
    const count = async (call: () => Promise<unknown>) => {
      read.mockClear();
      await call();
      return read.mock.calls.length;
    };

    await service.requestPlanProposal({ request_id: rid() });
    expect(await count(() => service.getOnboardingState({}))).toBe(0);
    expect(await count(() => service.getBrief({}))).toBe(1);
    let ok = false;
    const submit = await count(async () => {
      ok = (await service.submitPlanProposal(proposal())).ok;
    });
    expect(ok).toBe(true);
    // The catalog and the draft the answer shows. The write itself reads
    // inside its transaction, which is the plan service's part.
    expect(submit).toBe(2);
    // The same two for a state with a draft.
    expect(await count(() => service.getOnboardingState({}))).toBe(2);
  });
});

describe.each(PLANNER_MODES)("the brief, planner %s (W4-02)", (planner) => {
  it("reads the data once per brief", async () => {
    const { runtime, service } = await setup(TRAINING, "arnold_plan", planner);
    const read = vi.spyOn(runtime.store, "read");
    await service.getBrief({});
    expect(read).toHaveBeenCalledTimes(1);
  });

  it("marks the start once the brief of the open request was read", async () => {
    const { service } = await setup(TRAINING, "arnold_plan", planner);
    await service.getBrief({});
    const asked = await service.requestPlanProposal({ request_id: rid() });
    expect(asked.ok, asked.error?.message).toBe(true);
    expect(asked.state!.plan_build_started).toBeUndefined();
    const brief = await service.getBrief({});
    // Route v1 hands the catalog, route v2 the week with places.
    expect(brief.exercise_catalog.length > 0).toBe(planner === "v1");
    expect(brief.week_plan !== undefined).toBe(planner === "v2");
    const state = await service.getOnboardingState({});
    expect(state.plan_build_started).toBe(true);
    expect(state.session.revision).toBe(asked.state!.session.revision);
  });
});

describe("the sign that the model has started", () => {
  it("appears once the brief of the open request was read", async () => {
    const { service } = await setup();
    // A brief before the request is not a start of it.
    await service.getBrief({});
    const asked = await service.requestPlanProposal({ request_id: rid() });
    expect(asked.state!.plan_build_started).toBeUndefined();
    await service.getBrief({});
    const state = await service.getOnboardingState({});
    expect(state.plan_build_started).toBe(true);
    // Reading the brief must not turn the model's next write into a conflict.
    expect(state.session.revision).toBe(asked.state!.session.revision);
    const submitted = await service.submitPlanProposal(
      proposal({ expected_revision: asked.state!.session.revision }),
    );
    expect(submitted.ok, submitted.error?.message).toBe(true);
    expect(submitted.state!.plan_build_started).toBeUndefined();

    // A new request starts without the sign.
    const again = await service.requestPlanProposal({ request_id: rid() });
    expect(again.state!.plan_build_started).toBeUndefined();
  });
});

describe("a chat request that arrives twice", () => {
  const draftOf = (state: Awaited<ReturnType<typeof setup>>) =>
    state.service
      .getOnboardingState({})
      .then((s) => s.session.plan_draft_reference!.plan_version_id);

  it("does not create a second draft", async () => {
    const run = await setup();
    await run.service.requestPlanProposal({ request_id: rid() });
    await run.service.submitPlanProposal(proposal());
    const first = await draftOf(run);
    run.later(60_000);
    const second = await run.service.submitPlanProposal(
      proposal({ name: "Noch einmal" }),
    );
    expect(second).toMatchObject({ ok: true, replayed: true });
    expect(await draftOf(run)).toBe(first);
    expect((await run.runtime.plans.list({})).total_versions).toBe(1);
  });

  it("allows a new proposal after a new step or after a while", async () => {
    const run = await setup();
    await run.service.submitPlanProposal(proposal());
    const first = await draftOf(run);

    await run.service.requestPlanProposal({ request_id: rid() });
    const rebuilt = await run.service.submitPlanProposal(proposal());
    expect(rebuilt).toMatchObject({ ok: true, replayed: false });
    const second = await draftOf(run);
    expect(second).not.toBe(first);

    await run.service.updateProfile({
      request_id: rid(),
      profile: { training: { session_minutes: 45 } },
    });
    const changed = await run.service.submitPlanProposal(proposal());
    expect(changed).toMatchObject({ ok: true, replayed: false });
    const third = await draftOf(run);
    expect(third).not.toBe(second);

    run.later(DUPLICATE_PROPOSAL_MS);
    const late = await run.service.submitPlanProposal(proposal());
    expect(late).toMatchObject({ ok: true, replayed: false });
    expect(await draftOf(run)).not.toBe(third);
  });
});
