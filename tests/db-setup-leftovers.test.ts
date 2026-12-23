/**
 * Against the real Postgres: the drafts a setup created are found by their
 * receipts, for this account only; and the SQL in docs/BETRIEB.md makes
 * setups readable again for the version before `previous_answers`,
 * `added_goals` and `skipped_questions`. All values are invented.
 */
import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { afterAll, describe, expect, it } from "vitest";
import { PostgresOnboardingRepository } from "../src/server/db/onboarding";
import {
  OnboardingRecordSchema,
  type OnboardingRecord,
} from "../src/server/onboarding/repository";
import {
  ONBOARDING_SCHEMA_VERSION,
  OnboardingProfileSchema,
  OnboardingSessionRecordSchema,
  TrainingSchema,
} from "../src/shared/onboarding-contract";
import { emptyProfile } from "./helpers/stresstest-plan";
import { appDatabase, asOwner, newAccount } from "./fixtures/arnold-db";

const db = appDatabase();
afterAll(() => db.close());

/** The strict schema of the version before these fields. */
const OldRecordSchema = OnboardingRecordSchema.omit({
  previous_answers: true,
}).extend({
  session: OnboardingSessionRecordSchema.extend({
    profile: OnboardingProfileSchema.extend({
      training: TrainingSchema.omit({
        added_goals: true,
        skipped_questions: true,
      }),
    }),
  }),
});

describe("the drafts of the setup", () => {
  it("are found by the receipt, only those and only the own ones", async () => {
    const [me, other] = [await newAccount(db), await newAccount(db)];
    const create = async (account: typeof me, request_id: string) => {
      const response = await account.plans.createTrainingPlan({
        request_id,
        name: "Testplan",
        origin: "ai_proposal",
        sessions: [
          {
            session_name: "Einheit A",
            exercises: [
              {
                exercise_id: "bench-press",
                target_sets: 3,
                rep_min: 8,
                rep_max: 12,
              },
            ],
          },
        ],
      });
      expect(response.ok, response.error?.message).toBe(true);
      return response.result!.plan!.version.plan_version_id;
    };
    const proposal = await create(me, `onb-plan-${randomUUID()}`);
    await create(me, randomUUID());
    await create(other, `onb-plan-${randomUUID()}`);
    expect(await me.store.plansCreatedBy("onb-plan-")).toEqual([proposal]);
    expect(await me.plans.openDraftsOf("onb-plan-", new Set())).toMatchObject([
      { plan_version_id: proposal, edited: false },
    ]);
    expect(
      await me.plans.openDraftsOf("onb-plan-", new Set([proposal])),
    ).toEqual([]);
  });
});

describe("the rollback of the setup fields (docs/BETRIEB.md)", () => {
  it("leaves a record the old strict schema reads, nothing else lost", async () => {
    const { userId, trackerId } = await newAccount(db);
    const now = "2026-12-23T10:00:00.000Z";
    const empty = emptyProfile();
    const record: OnboardingRecord = OnboardingRecordSchema.parse({
      session: {
        onboarding_session_id: `onb-${randomUUID()}`,
        status: "COLLECTING_PROFILE",
        current_step: "profile",
        schema_version: ONBOARDING_SCHEMA_VERSION,
        created_at_utc: now,
        updated_at_utc: now,
        expires_at_utc: "2027-12-23T10:00:00.000Z",
        revision: 1,
        profile: {
          ...empty,
          training: {
            ...empty.training,
            days_per_week: 3,
            added_goals: [{ kind: "body_weight", target_value: 78 }],
            skipped_questions: ["strength:protect"],
          },
        },
        plan_draft_reference: null,
        confirmed_plan_reference: null,
        handoff_status: "not_ready",
        last_error: null,
        tracker_id: trackerId,
      },
      token_fingerprint: "a".repeat(64),
      owner_subject: userId,
      applied: { start: 1 },
      previous_answers: { active_plan_version_id: null, profile: empty },
    });
    await new PostgresOnboardingRepository(db, userId).createSession(record);

    const guide = await readFile(
      new URL("../docs/BETRIEB.md", import.meta.url),
      "utf8",
    );
    const sql = /```sql\s+(update arnold\.onboarding_sessions[^`]+)```/.exec(
      guide,
    )![1]!;
    // Undone at the end: the test database is shared.
    const read = await asOwner(async (client) => {
      const stored = async () =>
        (
          await client.query(
            "select record from arnold.onboarding_sessions where user_id = $1",
            [userId],
          )
        ).rows[0].record;
      await client.query("begin");
      const before = await stored();
      await client.query(sql);
      const after = await stored();
      await client.query("rollback");
      return { before, after };
    });
    expect(OldRecordSchema.safeParse(read.before).success).toBe(false);
    const old = OldRecordSchema.parse(read.after);
    const { previous_answers: _kept, ...rest } = record;
    const {
      added_goals: _goals,
      skipped_questions: _skipped,
      ...training
    } = record.session.profile.training;
    expect(old).toEqual({
      ...rest,
      session: {
        ...record.session,
        profile: { ...record.session.profile, training },
      },
    });
  });
});
