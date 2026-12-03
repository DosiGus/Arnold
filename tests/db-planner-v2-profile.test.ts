/**
 * Migration 016, profile part, against the real test Postgres: the long run
 * of the run profile (limit and "firm", absent when null), up to 10 stiff
 * areas of the mobility profile (`feet` on the SQL level), and the health
 * notice confirmation (one row per text version, only with adult_confirmed,
 * written in the transaction of the setup update, invisible to another
 * account). All values are invented.
 */
import { randomUUID } from "node:crypto";
import { afterAll, describe, expect, it } from "vitest";
import { deletionSummary } from "../src/server/account/deletion";
import { PostgresOnboardingRepository } from "../src/server/db/onboarding";
import { commitWrite } from "../src/server/plan/commit";
import { OnboardingService } from "../src/server/onboarding/service";
import { AuthenticatedOnboardingAccessControl } from "../src/server/onboarding/access";
import { fingerprint } from "../src/server/workout/infrastructure";
import type {
  AuditEvent,
  EntityChange,
} from "../src/server/workout/infrastructure";
import type { HealthNoticeRow } from "../src/server/onboarding/repository";
import type { ArnoldRunProfile } from "../src/shared/arnold-schema-v1";
import { DEFAULT_PLANNER } from "./helpers/planner-modes";
import { appDatabase, asOwner, newAccount } from "./fixtures/arnold-db.js";

const db = appDatabase();
afterAll(() => db.close());

type Account = Awaited<ReturnType<typeof newAccount>>;
const STAMP = "2026-12-03T06:00:00.000Z";

function profile(over: Partial<ArnoldRunProfile> = {}): ArnoldRunProfile {
  return {
    run_profile_id: `rp-${randomUUID()}`,
    goal: "fitness",
    race_date: null,
    target_time_s: null,
    reference_distance_m: null,
    reference_time_s: null,
    reference_date: null,
    reference_source: null,
    running_experience_months: 12,
    runs_per_week: 2,
    long_run_weekday: 7,
    preferred_environment: "outdoor",
    base_minutes_per_week: null,
    longest_run_4w_min: null,
    alarm_settings: null,
    created_at_utc: STAMP,
    updated_at_utc: STAMP,
    row_revision: 1,
    ...over,
  } as ArnoldRunProfile;
}

function write(account: Account, changes: EntityChange[]) {
  const id = randomUUID();
  return commitWrite({
    trackerId: account.trackerId,
    store: account.store,
    requestId: id,
    fingerprint: fingerprint(["test_planner_v2_profile", id]),
    actorSubject: account.userId,
    clock: () => new Date(STAMP),
    build: () => ({
      changes,
      audit: [],
      result: { workout: null, sets: [], exercise: null, warnings: [] },
    }),
  });
}

const insertProfile = (account: Account, row: ArnoldRunProfile) =>
  write(account, [
    { table: "runProfiles", before: null, after: row } as EntityChange,
  ]);

const notice = (over: Partial<HealthNoticeRow> = {}): HealthNoticeRow => ({
  text_version: "hn-1",
  acknowledged_at_utc: STAMP,
  adult_confirmed: true,
  ...over,
});

describe("long run in the run profile", () => {
  it("stores limit and 'firm' and reads them back", async () => {
    const alice = await newAccount(db);
    await insertProfile(
      alice,
      profile({ long_run_minutes_max: 90, long_run_minutes_firm: true }),
    );
    const [row] = (await alice.store.read()).runProfiles;
    expect(row.long_run_minutes_max).toBe(90);
    expect(row.long_run_minutes_firm).toBe(true);
    const sql = await db.asUser(alice.userId, (c) =>
      c.query(
        "select long_run_minutes_max as m, long_run_minutes_firm as f from arnold.run_profiles",
      ),
    );
    expect(sql.rows).toEqual([{ m: 90, f: true }]);
  });

  it("reads a profile without the fields back without them, not as null", async () => {
    const alice = await newAccount(db);
    await insertProfile(alice, profile());
    const [row] = (await alice.store.read()).runProfiles;
    expect("long_run_minutes_max" in row).toBe(false);
    expect("long_run_minutes_firm" in row).toBe(false);
    const sql = await db.asUser(alice.userId, (c) =>
      c.query(
        "select long_run_minutes_max as m, long_run_minutes_firm as f from arnold.run_profiles",
      ),
    );
    expect(sql.rows).toEqual([{ m: null, f: null }]);
  });

  it("refuses a limit outside 30 to 240 minutes", async () => {
    const alice = await newAccount(db);
    for (const bad of [29, 241])
      await expect(
        insertProfile(alice, profile({ long_run_minutes_max: bad })),
      ).rejects.toBeDefined();
    expect((await alice.store.read()).runProfiles).toHaveLength(0);
  });

  it("does not show another account's profile", async () => {
    const alice = await newAccount(db);
    const bob = await newAccount(db);
    await insertProfile(alice, profile({ long_run_minutes_max: 60 }));
    expect((await bob.store.read()).runProfiles).toHaveLength(0);
  });
});

describe("up to 10 stiff areas", () => {
  const insertMobility = (account: Account, areas: string[]) =>
    db.asUser(account.userId, (c) =>
      c.query(
        `insert into arnold.mobility_profiles (user_id, mobility_profile_id, wants, morning_weekdays, morning_minutes,
           sessions_placement, sessions_per_week, sessions_minutes, stiff_areas, created_at_utc, updated_at_utc, row_revision)
         values ($1, $2, true, '{1,3}', 10, null, null, null, $3, $4, $4, 1)`,
        [account.userId, randomUUID(), areas, STAMP],
      ),
    );

  it("accepts feet and adductors and exactly 10 areas on the SQL level", async () => {
    const alice = await newAccount(db);
    await expect(
      insertMobility(alice, [
        "neck",
        "shoulders",
        "upper_back",
        "lower_back",
        "hips",
        "hamstrings",
        "calves_ankles",
        "wrists",
        "feet",
        "adductors",
      ]),
    ).resolves.toBeDefined();
  });

  it("still refuses an unknown area and an 11th entry", async () => {
    const alice = await newAccount(db);
    await expect(insertMobility(alice, ["knees"])).rejects.toMatchObject({
      code: "23514",
    });
    await expect(
      insertMobility(alice, [
        "feet",
        "feet",
        "hips",
        "neck",
        "wrists",
        "hips",
        "feet",
        "neck",
        "wrists",
        "hips",
        "feet",
      ]),
    ).rejects.toMatchObject({ code: "23514" });
  });
});

describe("health notice confirmation", () => {
  async function openSetup() {
    const account = await newAccount(db);
    const repository = new PostgresOnboardingRepository(db, account.userId);
    const service = new OnboardingService({
      planner: DEFAULT_PLANNER,
      trackerId: account.trackerId,
      repository,
      access: new AuthenticatedOnboardingAccessControl(account.userId),
      read: () => account.store.read(),
      audit: account.store.audit,
    });
    await service.openOnboarding({ userId: account.userId });
    const record = (await repository.findLatestByOwner(account.userId))!;
    const next = () => ({
      ...record,
      session: { ...record.session, revision: record.session.revision + 1 },
    });
    return { account, repository, record, next };
  }
  const rows = (userId: string) =>
    asOwner(
      async (c) =>
        (
          await c.query(
            "select text_version, acknowledged_at_utc, adult_confirmed from arnold.health_notice_acknowledgements where user_id = $1 order by text_version",
            [userId],
          )
        ).rows,
    );

  it("is written together with the session update, only version, time and the adult flag", async () => {
    const { account, repository, record, next } = await openSetup();
    await repository.updateSession(
      next(),
      record.session.revision,
      [],
      notice(),
    );
    expect(await rows(account.userId)).toEqual([
      {
        text_version: "hn-1",
        acknowledged_at_utc: STAMP,
        adult_confirmed: true,
      },
    ]);
  });

  it("can be read back with the setup's reader, by version", async () => {
    const { account, repository, record, next } = await openSetup();
    expect(
      await repository.findHealthNotice(account.userId, "hn-1"),
    ).toBeUndefined();
    await repository.updateSession(
      next(),
      record.session.revision,
      [],
      notice(),
    );
    expect(await repository.findHealthNotice(account.userId, "hn-1")).toEqual(
      notice(),
    );
    expect(
      await repository.findHealthNotice(account.userId, "hn-2"),
    ).toBeUndefined();
  });

  it("stores nothing when the session update fails", async () => {
    const { account, repository, record, next } = await openSetup();
    const broken = {
      operation_id: "op-broken",
      event_type: "ONBOARDING_PROFILE_UPDATED",
      entity_id: null,
    } as unknown as AuditEvent;
    await expect(
      repository.updateSession(
        next(),
        record.session.revision,
        [broken],
        notice(),
      ),
    ).rejects.toThrow();
    // A stale revision is refused as well.
    await expect(
      repository.updateSession(
        next(),
        record.session.revision + 5,
        [],
        notice(),
      ),
    ).rejects.toThrow();
    expect(await rows(account.userId)).toEqual([]);
  });

  it("keeps the first confirmation of a text version and adds a new version as a new row", async () => {
    const { account, repository, record, next } = await openSetup();
    await repository.updateSession(
      next(),
      record.session.revision,
      [],
      notice(),
    );
    const again = (await repository.findLatestByOwner(account.userId))!;
    await repository.updateSession(
      {
        ...again,
        session: { ...again.session, revision: again.session.revision + 1 },
      },
      again.session.revision,
      [],
      notice({ acknowledged_at_utc: "2026-12-04T06:00:00.000Z" }),
    );
    const third = (await repository.findLatestByOwner(account.userId))!;
    await repository.updateSession(
      {
        ...third,
        session: { ...third.session, revision: third.session.revision + 1 },
      },
      third.session.revision,
      [],
      notice({ text_version: "hn-2" }),
    );
    expect(
      (await rows(account.userId)).map((r) => [
        r.text_version,
        r.acknowledged_at_utc,
      ]),
    ).toEqual([
      ["hn-1", STAMP],
      ["hn-2", STAMP],
    ]);
  });

  it("refuses a confirmation without adult_confirmed = true and a malformed version or time", async () => {
    const { account } = await openSetup();
    const insert = (version: string, time: string, adult: boolean) =>
      db.asUser(account.userId, (c) =>
        c.query(
          `insert into arnold.health_notice_acknowledgements (user_id, text_version, acknowledged_at_utc, adult_confirmed)
           values ($1, $2, $3, $4)`,
          [account.userId, version, time, adult],
        ),
      );
    await expect(insert("hn-3", STAMP, false)).rejects.toMatchObject({
      code: "23514",
    });
    await expect(insert("v3", STAMP, true)).rejects.toMatchObject({
      code: "23514",
    });
    await expect(insert("hn-3", "heute", true)).rejects.toMatchObject({
      code: "23514",
    });
    expect(await rows(account.userId)).toEqual([]);
  });

  it("is invisible and unwritable for another account", async () => {
    const { account, repository, record, next } = await openSetup();
    await repository.updateSession(
      next(),
      record.session.revision,
      [],
      notice(),
    );
    const bob = await newAccount(db);
    const seen = await db.asUser(bob.userId, (c) =>
      c.query("select * from arnold.health_notice_acknowledgements"),
    );
    expect(seen.rowCount).toBe(0);
    await expect(
      db.asUser(bob.userId, (c) =>
        c.query(
          `insert into arnold.health_notice_acknowledgements (user_id, text_version, acknowledged_at_utc, adult_confirmed)
           values ($1, 'hn-9', $2, true)`,
          [account.userId, STAMP],
        ),
      ),
    ).rejects.toMatchObject({ code: "42501" });
  });

  it("has RLS own_rows, select and insert for arnold_app, and nothing for anon and authenticated", async () => {
    const info = await asOwner(async (c) => {
      const policy = await c.query(
        "select policyname from pg_policies where schemaname = 'arnold' and tablename = 'health_notice_acknowledgements'",
      );
      const rls = await c.query(
        "select relrowsecurity as on from pg_class where oid = 'arnold.health_notice_acknowledgements'::regclass",
      );
      const privileges = await c.query<{
        grantee: string;
        privilege_type: string;
      }>(
        `select grantee, privilege_type from information_schema.role_table_grants
          where table_schema = 'arnold' and table_name = 'health_notice_acknowledgements'
            and grantee in ('arnold_app', 'anon', 'authenticated')
          order by grantee, privilege_type`,
      );
      return {
        policy: policy.rows,
        rls: rls.rows[0].on,
        privileges: privileges.rows,
      };
    });
    expect(info.rls).toBe(true);
    expect(info.policy).toEqual([{ policyname: "own_rows" }]);
    expect(info.privileges).toEqual([
      { grantee: "arnold_app", privilege_type: "INSERT" },
      { grantee: "arnold_app", privilege_type: "SELECT" },
    ]);
  });
});

describe("what the user is told", () => {
  it("names cardio sessions and the health notice confirmations in the deletion overview", () => {
    const text = deletionSummary().stored_items.join("\n");
    expect(text).toMatch(/Cardio-Einheiten/);
    expect(text).toMatch(/Gesundheitshinweis/);
  });
});
