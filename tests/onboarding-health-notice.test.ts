/**
 * W4-01: the setup in planner v2. Run placement and the health notice are
 * required answers (R-F1-02/-03/-07, R-F109-01/-02/-04, I-24), the notice is
 * stored with the server's time and only its text version, a changed text asks
 * again, and nobody below 18 gets a plan (D-172, AB-58). In planner v1 the
 * setup stays as it was. All values are invented.
 */
import { randomUUID } from "node:crypto";
import type { Server } from "node:http";
import { afterAll, afterEach, describe, expect, it } from "vitest";
import {
  Client,
  StreamableHTTPClientTransport,
  type CallToolResult,
} from "@modelcontextprotocol/client";
import { MIN_AGE_YEARS } from "../src/analytics/planner/constants";
import { createHttpApp } from "../src/server/http";
import { PostgresOnboardingRepository } from "../src/server/db/onboarding";
import { AuthenticatedOnboardingAccessControl } from "../src/server/onboarding/access";
import { createFixtureOnboarding } from "../src/server/onboarding/fixture";
import {
  InMemoryOnboardingRepository,
  type OnboardingStateRepository,
} from "../src/server/onboarding/repository";
import { recordSetupRunProfile } from "../src/server/onboarding/run-profile";
import { OnboardingService } from "../src/server/onboarding/service";
import { planFixtureDataset } from "../src/server/plan/fixture";
import { HEALTH_NOTICE_TEXT_VERSION } from "../src/shared/health-notice";
import {
  OnboardingProfilePatchSchema,
  type OnboardingProfilePatch,
} from "../src/shared/onboarding-contract";
import {
  isProfileComplete,
  isoWeekdayOf,
  missingRequiredFields,
  placeByIsoWeekday,
} from "../src/shared/onboarding-profile";
import type { PlannerRoute } from "../src/server/planner-config";
import { PLANNER_MODES } from "./helpers/planner-modes";
import { appDatabase, newAccount } from "./fixtures/arnold-db.js";

const rid = () => randomUUID();
const STAMP = "2026-12-03T06:00:00.000Z";
const clock = () => new Date(STAMP);

const NOTICE = {
  acknowledge: true,
  text_version: HEALTH_NOTICE_TEXT_VERSION,
  adult_confirmed: true,
} as const;

const STRENGTH = {
  primary_goal: "muscle_gain",
  experience: "intermediate",
  days_per_week: 3,
  session_minutes: 60,
  environment: "gym",
} as const;

const RUN = {
  goal: "10k",
  runs_per_week: 3,
  base_minutes_per_week: 120,
  longest_run_4w_min: 45,
  preferred_environment: "outdoor",
  background: { recent: "gt10", years: "1to3" },
} as const;

/** Strength only: nothing besides the old required answers. */
const STRENGTH_ONLY: OnboardingProfilePatch = {
  path: "arnold_plan",
  training: { ...STRENGTH },
};

/** Strength plus running, with the old required answers. */
const STRENGTH_AND_RUN: OnboardingProfilePatch = {
  path: "arnold_plan",
  training: {
    ...STRENGTH,
    modules: { running: true, mobility: false, morning_routine: false },
    run: { ...RUN },
  },
};

function setup(planner: PlannerRoute) {
  const runtime = createFixtureOnboarding({ planner, clock });
  const { onboarding, onboardingRepository } = runtime;
  const update = (profile: OnboardingProfilePatch, expected?: number) =>
    onboarding.updateProfile({
      request_id: rid(),
      ...(expected !== undefined ? { expected_revision: expected } : {}),
      profile,
    });
  const start = async () => {
    const started = await onboarding.startOnboarding({ request_id: rid() });
    expect(started.ok).toBe(true);
    return started;
  };
  return {
    runtime,
    onboarding,
    repository: onboardingRepository,
    update,
    start,
  };
}

const stored = (state: { session: { profile: unknown } } | null) =>
  state!.session.profile as {
    person: Record<string, unknown>;
    training: Record<string, unknown>;
  };

describe.each(PLANNER_MODES)("required answers, planner %s", (planner) => {
  it("asks the old answers in both ways", async () => {
    const { start, update } = setup(planner);
    await start();
    const saved = await update(STRENGTH_ONLY);
    expect(saved.ok, saved.error?.message).toBe(true);
    const fields = saved.state!.progress.missing_fields;
    // Strength only: no run placement is due, in neither way.
    expect(fields).not.toContain("training.run_placement");
    expect(fields.includes("person.health_notice")).toBe(planner === "v2");
  });

  it("asks the run placement and the notice only in v2 for strength plus running", async () => {
    const { start, update } = setup(planner);
    await start();
    const saved = await update(STRENGTH_AND_RUN);
    expect(saved.ok, saved.error?.message).toBe(true);
    const state = saved.state!;
    const missing = state.progress.missing_fields;
    if (planner === "v1") {
      expect(missing).toEqual([]);
      expect(state.progress.profile_complete).toBe(true);
      expect(state.allowed_events).toContain("REQUEST_PLAN");
      expect(state.open_questions.map((q) => q.id)).not.toContain(
        "person.health_notice",
      );
    } else {
      // Kevin 09.12.2026: the days are the total; no placement is asked.
      expect(missing).toEqual(["person.health_notice"]);
      expect(state.progress.profile_complete).toBe(false);
      expect(state.allowed_events).not.toContain("REQUEST_PLAN");
      expect(state.open_questions.map((q) => q.id)).toEqual([
        "person.health_notice",
      ]);
    }
  });
});

describe("planner v1 stays as it was", () => {
  it("refuses a health notice with the validation error and stores nothing", async () => {
    const { start, update, repository } = setup("v1");
    await start();
    const refused = await update({ person: { health_notice: NOTICE } });
    expect(refused.ok).toBe(false);
    expect(refused.error?.code).toBe("VALIDATION_ERROR");
    expect(
      await repository.findHealthNotice(OWNER, HEALTH_NOTICE_TEXT_VERSION),
    ).toBeUndefined();
    const state = (await setupState(refused)).state;
    expect(stored(state).person.health_notice).toBeUndefined();
  });

  it("takes a 17-year-old like before (no age rule)", async () => {
    const { start, update } = setup("v1");
    await start();
    const saved = await update({ person: { age_years: 17 } });
    expect(saved.ok, saved.error?.message).toBe(true);
  });

  it("refuses the long-run limit of the run profile", async () => {
    const { runtime } = setup("v1");
    const response = await runtime.runs.execute("update_run_profile", {
      request_id: rid(),
      long_run_minutes_max: 90,
    });
    expect(response.ok).toBe(false);
    expect(response.error?.code).toBe("VALIDATION_ERROR");
    expect((await runtime.runs.dataset(undefined)).runProfiles).toHaveLength(0);
  });
});

/** The state a failed response still carries. */
async function setupState<T extends { state: unknown }>(response: T) {
  return response as unknown as {
    state: { session: { profile: unknown } } | null;
  };
}

describe("planner v2: the health notice (I-24, R-F109-04)", () => {
  it("stores version and the server's time, in the profile and in the notice store", async () => {
    const { start, update, repository } = setup("v2");
    await start();
    const saved = await update({ person: { health_notice: NOTICE } });
    expect(saved.ok, saved.error?.message).toBe(true);
    expect(stored(saved.state).person.health_notice).toEqual({
      text_version: HEALTH_NOTICE_TEXT_VERSION,
      acknowledged_at_utc: STAMP,
      adult_confirmed: true,
    });
    // Nothing else of the patch rides along: no "acknowledge" flag is kept.
    expect(JSON.stringify(stored(saved.state).person)).not.toContain(
      'acknowledge"',
    );
    expect(
      await repository.findHealthNotice(
        "someone-else",
        HEALTH_NOTICE_TEXT_VERSION,
      ),
    ).toBeUndefined();
    expect(
      await repository.findHealthNotice(OWNER, HEALTH_NOTICE_TEXT_VERSION),
    ).toEqual({
      text_version: HEALTH_NOTICE_TEXT_VERSION,
      acknowledged_at_utc: STAMP,
      adult_confirmed: true,
    });
  });

  it("writes nothing when the session update is refused (atomic)", async () => {
    const { start, update, repository } = setup("v2");
    await start();
    const stale = await update({ person: { health_notice: NOTICE } }, 999);
    expect(stale.ok).toBe(false);
    expect(stale.error?.code).toBe("REVISION_CONFLICT");
    expect(
      await repository.findHealthNotice(OWNER, HEALTH_NOTICE_TEXT_VERSION),
    ).toBeUndefined();
  });

  it("refuses an outdated text version, a withdrawal and a missing flag", async () => {
    const { start, update } = setup("v2");
    await start();
    const old = await update({
      person: { health_notice: { ...NOTICE, text_version: "hn-0" } },
    });
    expect(old.ok).toBe(false);
    expect(old.error?.code).toBe("HEALTH_NOTICE_REQUIRED");
    const withdrawn = await update({ person: { health_notice: null } });
    expect(withdrawn.error?.code).toBe("VALIDATION_ERROR");
    const noFlag = await update({
      person: { health_notice: { ...NOTICE, adult_confirmed: false as never } },
    });
    expect(noFlag.error?.code).toBe("VALIDATION_ERROR");
  });

  it("keeps the first confirmation of a version when it is sent again", async () => {
    const later = createFixtureOnboarding({
      planner: "v2",
      clock: (() => {
        let at = Date.parse(STAMP);
        return () => new Date((at += 60_000));
      })(),
    });
    await later.onboarding.startOnboarding({ request_id: rid() });
    const first = await later.onboarding.updateProfile({
      request_id: rid(),
      profile: { person: { health_notice: NOTICE } },
    });
    const again = await later.onboarding.updateProfile({
      request_id: rid(),
      profile: { person: { health_notice: NOTICE } },
    });
    expect(
      (
        stored(again.state).person.health_notice as {
          acknowledged_at_utc: string;
        }
      ).acknowledged_at_utc,
    ).toBe(
      (
        stored(first.state).person.health_notice as {
          acknowledged_at_utc: string;
        }
      ).acknowledged_at_utc,
    );
  });

  it("asks again when the text version of the stored confirmation is not the current one", async () => {
    const { start, update, repository } = setup("v2");
    await start();
    const saved = await update({
      ...STRENGTH_ONLY,
      person: { health_notice: NOTICE },
    });
    expect(saved.state!.progress.missing_fields).toEqual([]);
    // The text changed since: the stored confirmation names the old version.
    const record = (await repository.findLatestByOwner(OWNER))!;
    await repository.updateSession(
      {
        ...record,
        session: {
          ...record.session,
          revision: record.session.revision + 1,
          profile: {
            ...record.session.profile,
            person: {
              ...record.session.profile.person,
              health_notice: {
                text_version: "hn-0",
                acknowledged_at_utc: STAMP,
                adult_confirmed: true,
              },
            },
          },
        },
      },
      record.session.revision,
    );
    const state = await setupReadState(repository);
    expect(state.missing_fields).toEqual(["person.health_notice"]);
  });

  it("a new setup does not ask again for a text confirmed earlier", async () => {
    const { onboarding, start, update } = setup("v2");
    await start();
    await update({ person: { health_notice: NOTICE } });
    const cancelled = await onboarding.cancelOnboarding({ request_id: rid() });
    expect(cancelled.ok, cancelled.error?.message).toBe(true);
    const fresh = await start();
    expect(stored(fresh.state).person.health_notice).toMatchObject({
      text_version: HEALTH_NOTICE_TEXT_VERSION,
      acknowledged_at_utc: STAMP,
    });
  });
});

const OWNER = "synthetic-onboarding-fixture";

async function setupReadState(repository: OnboardingStateRepository) {
  const record = (await repository.findLatestByOwner(OWNER))!;
  return {
    missing_fields: missingRequiredFields(record.session.profile, "v2"),
    complete: isProfileComplete(record.session.profile, "v2"),
  };
}

describe("planner v2: the minimum age (D-172, AB-58)", () => {
  it("refuses 17 with AGE_BELOW_MINIMUM and stores nothing", async () => {
    const { start, update, onboarding } = setup("v2");
    await start();
    const refused = await update({ person: { age_years: MIN_AGE_YEARS - 1 } });
    expect(refused.ok).toBe(false);
    expect(refused.error?.code).toBe("AGE_BELOW_MINIMUM");
    expect(refused.error?.message).toMatch(/ab 18 Jahren/);
    const state = await onboarding.getOnboardingState({});
    expect(stored(state).person.age_years).toBeUndefined();
  });

  it("takes exactly 18", async () => {
    const { start, update } = setup("v2");
    await start();
    const saved = await update({ person: { age_years: MIN_AGE_YEARS } });
    expect(saved.ok, saved.error?.message).toBe(true);
    expect(stored(saved.state).person.age_years).toBe(MIN_AGE_YEARS);
  });

  it("does not let an underage answer from before the switch reach a plan", async () => {
    // A setup saved in v1 with age 17, opened by a v2 server.
    const repository = new InMemoryOnboardingRepository();
    const v1 = createFixtureOnboarding({ planner: "v1", clock, repository });
    await v1.onboarding.startOnboarding({ request_id: rid() });
    await v1.onboarding.updateProfile({
      request_id: rid(),
      profile: { ...STRENGTH_ONLY, person: { age_years: 17 } },
    });
    const v2 = createFixtureOnboarding({
      planner: "v2",
      clock,
      repository,
    });
    await expect(v2.onboarding.getBrief({})).rejects.toMatchObject({
      code: "AGE_BELOW_MINIMUM",
    });
  });
});

describe("planner v2: no plan without the new answers (R-F1-03, R-F1-07)", () => {
  it("names the notice, then the split of the days, before the brief", async () => {
    const { start, update, onboarding } = setup("v2");
    await start();
    // Changing weekdays without the numbers: the split is still open.
    await update({
      ...STRENGTH_AND_RUN,
      training: { ...STRENGTH_AND_RUN.training, days_change_weekly: true },
    });
    await expect(onboarding.getBrief({})).rejects.toMatchObject({
      code: "HEALTH_NOTICE_REQUIRED",
    });
    await update({ person: { health_notice: NOTICE } });
    await expect(onboarding.getBrief({})).rejects.toMatchObject({
      code: "PROFILE_INCOMPLETE",
    });
    const requested = await onboarding.requestPlanProposal({
      request_id: rid(),
    });
    expect(requested.ok).toBe(false);
    const placed = await update({
      training: { strength_days_per_week: 2, run: { runs_per_week: 2 } },
    });
    expect(placed.state!.progress.profile_complete).toBe(true);
    const ok = await onboarding.requestPlanProposal({ request_id: rid() });
    expect(ok.ok, ok.error?.message).toBe(true);
    expect((await onboarding.getBrief({})).task).toBeTruthy();
  });

  it("needs no run placement without strength", async () => {
    const { start, update } = setup("v2");
    await start();
    const saved = await update({
      path: "arnold_plan",
      person: { health_notice: NOTICE },
      training: {
        ...STRENGTH,
        modules: {
          strength: false,
          running: true,
          mobility: false,
          morning_routine: false,
        },
        run: { ...RUN },
      },
    });
    expect(saved.state!.progress.missing_fields).toEqual([]);
  });
});

describe("planner v2: the voluntary answers are stored (D-161, D-163)", () => {
  it("keeps pause, daily life, long run, place per day, cardio and shift answers", async () => {
    const { start, update } = setup("v2");
    await start();
    const saved = await update({
      path: "arnold_plan",
      person: { protect_areas: ["ankle"] },
      training: {
        ...STRENGTH,
        environment: "gym",
        strength_background: {
          recent: "none",
          pause: "gt12m",
          last_training: "gt12m",
        },
        job: "sitting",
        place_by_weekday: { mon: "gym", sat: "outdoor" },
        current_cardio_minutes_week: 90,
        days_change_weekly: true,
        priority_override: "balanced",
        supersets_allowed: false,
        short_rests_by_choice: true,
        cardio_finisher_wanted: true,
        modules: { running: true, mobility: false, morning_routine: false },
        run: { ...RUN, long_run_minutes_max: 80, long_run_minutes_firm: true },
      },
    });
    expect(saved.ok, saved.error?.message).toBe(true);
    const training = stored(saved.state).training as Record<string, any>;
    expect(training.strength_background.last_training).toBe("gt12m");
    expect(training.job).toBe("sitting");
    expect(training.place_by_weekday).toEqual({ mon: "gym", sat: "outdoor" });
    expect(training.current_cardio_minutes_week).toBe(90);
    expect(training.days_change_weekly).toBe(true);
    expect(training.priority_override).toBe("balanced");
    expect(training.supersets_allowed).toBe(false);
    expect(training.short_rests_by_choice).toBe(true);
    expect(training.cardio_finisher_wanted).toBe(true);
    expect(training.run.long_run_minutes_max).toBe(80);
    expect(training.run.long_run_minutes_firm).toBe(true);
    expect(stored(saved.state).person.protect_areas).toEqual(["ankle"]);
  });

  it("maps the weekday keys to ISO weekdays (OR-17)", () => {
    expect(isoWeekdayOf("mon")).toBe(1);
    expect(isoWeekdayOf("sun")).toBe(7);
    expect(
      placeByIsoWeekday({
        place_by_weekday: { mon: "gym", wed: "home", sun: "outdoor" },
      } as never),
    ).toEqual({ 1: "gym", 3: "home", 7: "outdoor" });
    expect(placeByIsoWeekday({} as never)).toBeNull();
    expect(placeByIsoWeekday({ place_by_weekday: {} } as never)).toBeNull();
  });

  it("stores the long-run limit in the run profile in v2", async () => {
    const { runtime } = setup("v2");
    const response = await runtime.runs.execute("update_run_profile", {
      request_id: rid(),
      long_run_minutes_max: 90,
      long_run_minutes_firm: true,
    });
    expect(response.ok, response.error?.message).toBe(true);
    const [profile] = (await runtime.runs.dataset(undefined)).runProfiles;
    expect(profile.long_run_minutes_max).toBe(90);
    expect(profile.long_run_minutes_firm).toBe(true);
  });
});

describe("the setup hands the long-run limit to the run profile", () => {
  const run = { ...RUN, long_run_minutes_max: 75, long_run_minutes_firm: true };
  it("v2 stores it", async () => {
    const { runtime } = setup("v2");
    await recordSetupRunProfile(runtime.runs, run, "onb-test", undefined);
    const [profile] = (await runtime.runs.dataset(undefined)).runProfiles;
    expect(profile.long_run_minutes_max).toBe(75);
    expect(profile.long_run_minutes_firm).toBe(true);
  });
  it("v1 leaves it out and still saves the rest", async () => {
    const { runtime } = setup("v1");
    await recordSetupRunProfile(runtime.runs, run, "onb-test", undefined);
    const [profile] = (await runtime.runs.dataset(undefined)).runProfiles;
    expect(profile.long_run_minutes_max).toBeUndefined();
    expect(profile.runs_per_week).toBe(3);
  });
});

describe("tool surface per route (4.10 Nr. 9 und 10)", () => {
  let client: Client;
  let http: Server;

  async function listen(planner: PlannerRoute) {
    const runtime = createFixtureOnboarding({
      planner,
      dataset: planFixtureDataset("empty"),
    });
    http = createHttpApp({
      workoutRuntime: runtime,
      allowedHosts: ["127.0.0.1", "localhost"],
    }).listen(0, "127.0.0.1");
    await new Promise<void>((resolve, reject) => {
      http.once("listening", resolve);
      http.once("error", reject);
    });
    client = new Client({ name: "synthetic-w4-01", version: "1" });
    await client.connect(
      new StreamableHTTPClientTransport(
        new URL(
          `http://127.0.0.1:${(http.address() as { port: number }).port}/mcp`,
        ),
      ),
    );
  }

  afterEach(async () => {
    await client.close();
    await new Promise<void>((resolve) => http.close(() => resolve()));
  });

  const description = async () =>
    (await client.listTools()).tools.find(
      (tool) => tool.name === "update_onboarding_profile",
    )!.description!;

  it("v1: reports planner_route v1 and names no new question", async () => {
    await listen("v1");
    const text = await description();
    for (const word of [
      "run_placement",
      "health_notice",
      "Gesundheitshinweis",
      "place_by_weekday",
      "long_run_minutes_max",
      "AGE_BELOW_MINIMUM",
    ])
      expect(text).not.toContain(word);
    const shown = (await client.callTool({
      name: "show_arnold_onboarding",
      arguments: {},
    })) as CallToolResult;
    expect(
      (shown.structuredContent as { planner_route?: string }).planner_route,
    ).toBe("v1");
  });

  it("v2: reports planner_route v2 and names the new questions", async () => {
    await listen("v2");
    const text = await description();
    for (const word of [
      "strength_days_per_week",
      "health_notice",
      "place_by_weekday",
      "long_run_minutes_max",
      "AGE_BELOW_MINIMUM",
      HEALTH_NOTICE_TEXT_VERSION,
    ])
      expect(text).toContain(word);
    const shown = (await client.callTool({
      name: "show_arnold_onboarding",
      arguments: {},
    })) as CallToolResult;
    expect(
      (shown.structuredContent as { planner_route?: string }).planner_route,
    ).toBe("v2");
  });
});

/* ------------------------------------------------------------- Postgres */

describe("the notice store on Postgres (OR-15)", () => {
  const db = appDatabase();
  afterAll(() => db.close());

  async function open(account: Awaited<ReturnType<typeof newAccount>>) {
    const repository = new PostgresOnboardingRepository(db, account.userId);
    const service = new OnboardingService({
      planner: "v2",
      trackerId: account.trackerId,
      repository,
      access: new AuthenticatedOnboardingAccessControl(account.userId),
      read: () => account.store.read(),
      audit: account.store.audit,
      clock,
    });
    return { repository, service, context: { userId: account.userId } };
  }

  it("writes the confirmation with the session update and reads it back", async () => {
    const account = await newAccount(db);
    const { repository, service, context } = await open(account);
    await service.openOnboarding(context);
    expect(
      await repository.findHealthNotice(
        account.userId,
        HEALTH_NOTICE_TEXT_VERSION,
      ),
    ).toBeUndefined();
    const saved = await service.updateProfile(
      { request_id: rid(), profile: { person: { health_notice: NOTICE } } },
      context,
    );
    expect(saved.ok, saved.error?.message).toBe(true);
    expect(
      await repository.findHealthNotice(
        account.userId,
        HEALTH_NOTICE_TEXT_VERSION,
      ),
    ).toEqual({
      text_version: HEALTH_NOTICE_TEXT_VERSION,
      acknowledged_at_utc: STAMP,
      adult_confirmed: true,
    });
    // Another version is not confirmed by this one.
    expect(
      await repository.findHealthNotice(account.userId, "hn-2"),
    ).toBeUndefined();
  });

  it("does not show the confirmation to another account", async () => {
    const alice = await newAccount(db);
    const bob = await newAccount(db);
    const a = await open(alice);
    await a.service.openOnboarding(a.context);
    await a.service.updateProfile(
      { request_id: rid(), profile: { person: { health_notice: NOTICE } } },
      a.context,
    );
    const b = await open(bob);
    expect(
      await b.repository.findHealthNotice(
        bob.userId,
        HEALTH_NOTICE_TEXT_VERSION,
      ),
    ).toBeUndefined();
  });

  it("stores nothing for a refused update", async () => {
    const account = await newAccount(db);
    const { repository, service, context } = await open(account);
    await service.openOnboarding(context);
    const stale = await service.updateProfile(
      {
        request_id: rid(),
        expected_revision: 999,
        profile: { person: { health_notice: NOTICE } },
      },
      context,
    );
    expect(stale.ok).toBe(false);
    expect(
      await repository.findHealthNotice(
        account.userId,
        HEALTH_NOTICE_TEXT_VERSION,
      ),
    ).toBeUndefined();
  });
});

describe("W6-08: temporary protected areas in the setup", () => {
  const person = (
    protect_areas_temp: unknown,
  ): OnboardingProfilePatch["person"] =>
    ({ protect_areas_temp }) as OnboardingProfilePatch["person"];

  it("planner v1 refuses the new field with VALIDATION_ERROR and stores nothing", async () => {
    const { start, update } = setup("v1");
    await start();
    const saved = await update({
      path: "arnold_plan",
      person: person([{ area: "knee", set_local: "2026-12-03" }]),
      training: { ...STRENGTH },
    });
    expect(saved.ok).toBe(false);
    expect(saved.error?.code).toBe("VALIDATION_ERROR");
  });

  it("planner v2 stores only area and day, one entry per area, newest day", async () => {
    const { start, update } = setup("v2");
    await start();
    const saved = await update({
      path: "arnold_plan",
      person: {
        health_notice: NOTICE,
        ...person([
          { area: "knee", set_local: "2026-12-01" },
          { area: "knee", set_local: "2026-12-03" },
          { area: "ankle", set_local: "2026-12-02" },
        ]),
      },
      training: { ...STRENGTH },
    });
    expect(saved.ok, saved.error?.message).toBe(true);
    expect(stored(saved.state).person.protect_areas_temp).toEqual([
      { area: "ankle", set_local: "2026-12-02" },
      { area: "knee", set_local: "2026-12-03" },
    ]);
  });

  it("an empty list lifts every temporary area (the user lifts it)", async () => {
    const { start, update } = setup("v2");
    await start();
    await update({
      path: "arnold_plan",
      person: {
        health_notice: NOTICE,
        ...person([{ area: "knee", set_local: "2026-12-03" }]),
      },
      training: { ...STRENGTH },
    });
    const cleared = await update({ person: person([]) });
    expect(cleared.ok, cleared.error?.message).toBe(true);
    expect(stored(cleared.state).person.protect_areas_temp).toBeUndefined();
  });

  it("no free text can be stored with an entry (schema is strict)", () => {
    const parsed = OnboardingProfilePatchSchema.safeParse({
      person: {
        protect_areas_temp: [
          { area: "knee", set_local: "2026-12-03", note: "stechender Schmerz" },
        ],
      },
    });
    expect(parsed.success).toBe(false);
    expect(
      OnboardingProfilePatchSchema.safeParse({
        person: { protect_areas_temp: [{ area: "knee", set_local: "heute" }] },
      }).success,
    ).toBe(false);
    expect(
      OnboardingProfilePatchSchema.safeParse({
        person: {
          protect_areas_temp: [{ area: "knee", set_local: "2026-12-03" }],
        },
      }).success,
    ).toBe(true);
  });
});
