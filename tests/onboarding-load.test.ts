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
  LATER_CATALOG_IDS,
  exercisesFor,
  STARTER_EXERCISES,
} from "../src/shared/exercise-starter-catalog";
import { HEALTH_NOTICE_TEXT_VERSION } from "../src/shared/health-notice";
import type { OnboardingProfilePatch } from "../src/shared/onboarding-contract";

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
  path: "arnold_plan" | "own_plan" = "own_plan",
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
  });
  const service = runtime.onboarding;
  await service.startOnboarding({ request_id: rid() });
  const saved = await service.updateProfile({
    request_id: rid(),
    profile: {
      path,
      training,
      // Route v2 needs the confirmed health notice (W4-01).
      person: {
        health_notice: {
          acknowledge: true,
          text_version: HEALTH_NOTICE_TEXT_VERSION,
          adult_confirmed: true,
        },
      },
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
  it("offers the user's own plan the 182 exercises of before catalog 4", async () => {
    const before = STARTER_EXERCISES.slice(0, 182).map((e) => e.exercise_id);
    // The 138 new ids are the rest of the list, and none of them is offered.
    expect(
      STARTER_EXERCISES.slice(182)
        .map((e) => e.exercise_id)
        .sort(),
    ).toEqual([...LATER_CATALOG_IDS].sort());
    const { service } = await setup(TRAINING);
    const brief = await service.getBrief({});
    expect(brief.exercise_catalog.map((e) => e.exercise_id)).toEqual(before);
  });

  it("offers a new exercise the user prefers", async () => {
    const preferred = [...LATER_CATALOG_IDS][0]!;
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
    // The catalog once, the open drafts this proposal may replace, and the
    // draft, its place in the week and its check for the answer; the database
    // store reads once for all after the write. The write itself reads inside
    // its transaction.
    expect(submit).toBeLessThanOrEqual(6);
    expect(
      await count(() => service.getOnboardingState({})),
    ).toBeLessThanOrEqual(5);
  });
});

describe("the brief (W4-02)", () => {
  it("reads the data once per brief", async () => {
    const { runtime, service } = await setup(TRAINING, "arnold_plan");
    const read = vi.spyOn(runtime.store, "read");
    await service.getBrief({});
    expect(read).toHaveBeenCalledTimes(1);
  });

  it("marks the start once the brief of the open request was read", async () => {
    const { service } = await setup(TRAINING, "arnold_plan");
    await service.getBrief({});
    const asked = await service.requestPlanProposal({ request_id: rid() });
    expect(asked.ok, asked.error?.message).toBe(true);
    expect(asked.state!.plan_build_started).toBeUndefined();
    const brief = await service.getBrief({});
    // The week with places, not the catalog.
    expect(brief.exercise_catalog.length > 0).toBe(false);
    expect(brief.week_plan !== undefined).toBe(true);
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
