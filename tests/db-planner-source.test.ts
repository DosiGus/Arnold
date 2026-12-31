/**
 * W3-06 (ARN-WP) against the real test Postgres: the newest completed setup
 * of an account (A1 K3), and the planner profile supplier on top of it with
 * the stored run profile and the health notice table. Only the account's own
 * rows are visible (row level security). All values are invented.
 */
import { HEALTH_NOTICE_TEXT_VERSION } from "../src/shared/health-notice";
import { randomUUID } from "node:crypto";
import { afterAll, describe, expect, it } from "vitest";
import { PostgresOnboardingRepository } from "../src/server/db/onboarding";
import { commitWrite } from "../src/server/plan/commit";
import {
  AuthenticatedOnboardingAccessControl,
  createSessionToken,
  fingerprintToken,
} from "../src/server/onboarding/access";
import { createPlannerProfileSource } from "../src/server/onboarding/planner-source";
import {
  OnboardingRecordSchema,
  type OnboardingRecord,
} from "../src/server/onboarding/repository";
import {
  fingerprint,
  type EntityChange,
} from "../src/server/workout/infrastructure";
import type { ArnoldRunProfile } from "../src/shared/arnold-schema-v1";
import { ONBOARDING_SCHEMA_VERSION } from "../src/shared/onboarding-contract";
import { appDatabase, newAccount } from "./fixtures/arnold-db.js";

const db = appDatabase();
afterAll(() => db.close());

type Account = Awaited<ReturnType<typeof newAccount>>;
const STAMP = "2026-12-03T06:00:00.000Z";

function setupRecord(
  account: Account,
  status: "COMPLETED" | "COLLECTING_PROFILE",
  updated: string,
  days: number,
): OnboardingRecord {
  return OnboardingRecordSchema.parse({
    session: {
      onboarding_session_id: randomUUID(),
      status,
      current_step: "welcome",
      schema_version: ONBOARDING_SCHEMA_VERSION,
      created_at_utc: "2026-11-01T10:00:00Z",
      updated_at_utc: updated,
      expires_at_utc: "2027-12-01T10:00:00Z",
      revision: 1,
      profile: {
        path: "arnold_plan",
        person: {},
        training: {
          primary_goal: "general_fitness",
          experience: "beginner",
          days_per_week: days,
          session_minutes: 45,
          environment: "home",
          modules: { running: true, mobility: false, morning_routine: false },
          run_placement: "extra",
          run: { goal: "fitness", runs_per_week: 1 },
        },
        revision: 1,
        updated_at_utc: updated,
      },
      plan_draft_reference: null,
      confirmed_plan_reference: null,
      handoff_status: "not_ready",
      last_error: null,
      tracker_id: account.trackerId,
    },
    token_fingerprint: fingerprintToken(createSessionToken()),
    owner_subject: account.userId,
    applied: {},
  });
}

function insertRunProfile(account: Account) {
  const id = randomUUID();
  const row = {
    run_profile_id: `rp-${id}`,
    goal: "5k",
    race_date: "2027-04-18",
    target_time_s: null,
    reference_distance_m: null,
    reference_time_s: null,
    reference_date: null,
    reference_source: null,
    running_experience_months: 6,
    runs_per_week: 3,
    long_run_weekday: 6,
    preferred_environment: "outdoor",
    base_minutes_per_week: 90,
    longest_run_4w_min: 40,
    alarm_settings: null,
    created_at_utc: STAMP,
    updated_at_utc: STAMP,
    row_revision: 1,
  } as ArnoldRunProfile;
  return commitWrite({
    trackerId: account.trackerId,
    store: account.store,
    requestId: id,
    fingerprint: fingerprint(["test_planner_source", id]),
    actorSubject: account.userId,
    clock: () => new Date(STAMP),
    build: () => ({
      changes: [
        { table: "runProfiles", before: null, after: row } as EntityChange,
      ],
      audit: [],
      result: { workout: null, sets: [], exercise: null, warnings: [] },
    }),
  });
}

describe("findLatestCompletedByOwner (Postgres)", () => {
  it("is the newest completed setup of the account, never an open one or another account's", async () => {
    const alice = await newAccount(db);
    const bob = await newAccount(db);
    const repo = new PostgresOnboardingRepository(db, alice.userId);
    const older = setupRecord(alice, "COMPLETED", "2026-11-02T10:00:00Z", 2);
    const newer = setupRecord(alice, "COMPLETED", "2026-11-05T10:00:00Z", 3);
    const open = setupRecord(
      alice,
      "COLLECTING_PROFILE",
      "2026-11-20T10:00:00Z",
      5,
    );
    for (const r of [older, newer, open]) await repo.createSession(r);
    expect(
      (await repo.findLatestCompletedByOwner(alice.userId))?.session
        .onboarding_session_id,
    ).toBe(newer.session.onboarding_session_id);
    expect(
      (await repo.findLatestByOwner(alice.userId))?.session
        .onboarding_session_id,
    ).toBe(open.session.onboarding_session_id);
    // Bob's repository sees none of Alice's rows, even with her subject.
    const bobs = new PostgresOnboardingRepository(db, bob.userId);
    expect(await bobs.findLatestCompletedByOwner(alice.userId)).toBeUndefined();
    expect(await bobs.findLatestCompletedByOwner(bob.userId)).toBeUndefined();
  });
});

describe("planner profile supplier (Postgres)", () => {
  it("builds the profile from the completed setup, the run profile and the notice table", async () => {
    const alice = await newAccount(db);
    const repo = new PostgresOnboardingRepository(db, alice.userId);
    const done = setupRecord(alice, "COMPLETED", "2026-11-05T10:00:00Z", 3);
    await repo.createSession(done);
    // The confirmation lives in its own table, written with a setup update.
    await repo.updateSession(
      { ...done, session: { ...done.session, revision: 2 } },
      1,
      [],
      {
        text_version: HEALTH_NOTICE_TEXT_VERSION,
        acknowledged_at_utc: STAMP,
        adult_confirmed: true,
      },
    );
    await insertRunProfile(alice);
    const source = createPlannerProfileSource({
      repository: repo,
      access: new AuthenticatedOnboardingAccessControl(alice.userId),
      read: () => alice.store.read(),
    });
    const result = await source.profileFor({ userId: alice.userId });
    expect(result?.ok).toBe(true);
    if (!result?.ok) return;
    expect(result.profile).toMatchObject({
      days_per_week: 3,
      environment: "home",
      health_notice: {
        text_version: HEALTH_NOTICE_TEXT_VERSION,
        adult_confirmed: true,
      },
      run: {
        goal: "5k",
        race_distance_km: 5,
        runs_per_week: 3,
        long_run_weekday: 6,
      },
    });
    // Another identity is refused, never answered with Alice's profile.
    const bob = await newAccount(db);
    await expect(source.profileFor({ userId: bob.userId })).rejects.toThrow();
  });
});
