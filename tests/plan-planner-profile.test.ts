/**
 * W3-06 (ARN-WP): the planner profile from the stored answers, the week
 * state from the history, the catalog as the planner sees it, and the
 * supplier that hands the profile to the plan service. All values invented.
 */
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { protectedAreasOf } from "../src/analytics/planner/candidates";
import { planTemplate } from "../src/analytics/planner/template";
import {
  AuthenticatedOnboardingAccessControl,
  FixtureOnboardingAccessControl,
  createSessionToken,
  fingerprintToken,
} from "../src/server/onboarding/access";
import { createFixtureOnboarding } from "../src/server/onboarding/fixture";
import { createPlannerProfileSource } from "../src/server/onboarding/planner-source";
import {
  InMemoryOnboardingRepository,
  OnboardingRecordSchema,
  type OnboardingRecord,
} from "../src/server/onboarding/repository";
import {
  ISO_WEEKDAY,
  catalogForPlanner,
  plannerProfileFor,
  withProfilePatch,
  plannerStateFor,
  type PlannerProfileRaw,
} from "../src/server/plan/planner-profile";
import { planFixtureDataset } from "../src/server/plan/fixture";
import { PlannerProfileSchema } from "../src/shared/planner-contract";
import { PlanWriteInputs } from "../src/shared/plan-contract";
import {
  ArnoldDatasetSchema,
  type ArnoldDataset,
  type ArnoldMobilityProfile,
  type ArnoldRunProfile,
} from "../src/shared/arnold-schema-v1";
import {
  ONBOARDING_SCHEMA_VERSION,
  type OnboardingProfile,
} from "../src/shared/onboarding-contract";
import { CATALOG } from "./analytics-week-planner-fixtures";

const STAMP = "2026-12-01T08:00:00.000Z";
const NOTICE = { text_version: "hn-1", adult_confirmed: true } as const;

function setup(
  training: Partial<OnboardingProfile["training"]> = {},
  person: OnboardingProfile["person"] = {},
): OnboardingProfile {
  return {
    path: "arnold_plan",
    person,
    training: {
      primary_goal: "muscle_gain",
      experience: "intermediate",
      days_per_week: 3,
      session_minutes: 60,
      environment: "gym",
      ...training,
    },
    revision: 1,
    updated_at_utc: STAMP,
  };
}

const raw = (over: Partial<PlannerProfileRaw> = {}): PlannerProfileRaw => ({
  setup: setup(),
  run_profile: null,
  mobility_profile: null,
  health_notice: null,
  active_plan: null,
  ...over,
});

function profileOf(r: PlannerProfileRaw) {
  const result = plannerProfileFor(r);
  if (!result.ok) throw new Error(`missing ${result.missing.join(",")}`);
  return result.profile;
}

const runProfile = (over: Partial<ArnoldRunProfile> = {}): ArnoldRunProfile =>
  ({
    run_profile_id: "rp-1",
    goal: "10k",
    race_date: "2027-03-14",
    target_time_s: null,
    reference_distance_m: null,
    reference_time_s: null,
    reference_date: null,
    reference_source: null,
    running_experience_months: 24,
    runs_per_week: 3,
    long_run_weekday: 7,
    preferred_environment: "outdoor",
    base_minutes_per_week: 150,
    longest_run_4w_min: 70,
    alarm_settings: null,
    created_at_utc: STAMP,
    updated_at_utc: STAMP,
    row_revision: 1,
    ...over,
  }) as ArnoldRunProfile;

describe("plannerProfileFor (pure translation)", () => {
  it("names the missing required answers with their field paths and builds no profile", () => {
    const result = plannerProfileFor(
      raw({
        setup: setup({ days_per_week: null, session_minutes: null }),
      }),
    );
    expect(result).toEqual({
      ok: false,
      missing: ["training.days_per_week", "training.session_minutes"],
    });
    const none = plannerProfileFor(
      raw({
        setup: {
          ...setup({ primary_goal: null, environment: null }),
          path: null,
        },
      }),
    );
    expect(none.ok).toBe(false);
    if (!none.ok)
      // OR-59 Nr. 5: only the four required answers, never `path`.
      expect(none.missing).toEqual([
        "training.primary_goal",
        "training.environment",
      ]);
  });

  it("takes the environment from the places and old accounts' days and goal from the active plan", () => {
    const profile = profileOf(
      raw({
        setup: setup({
          environment: null,
          places: ["home", "outdoor"],
          days_per_week: null,
          primary_goal: null,
        }),
        active_plan: { days_per_week: 4, goal_key: "strength" },
      }),
    );
    expect(profile.environment).toBe("mixed");
    expect(profile.days_per_week).toBe(4);
    expect(profile.primary_goal).toBe("strength");
  });

  it("has run = null without the running module and a run part with it", () => {
    expect(profileOf(raw()).run).toBeNull();
    expect(profileOf(raw()).modules.running).toBe(false);
    const runner = profileOf(
      raw({
        setup: setup({
          modules: { running: true, mobility: false, morning_routine: false },
          run_placement: "split",
          run: {
            aims: ["fitness"],
            background: { recent: "gt10", years: "1to3" },
          },
        }),
      }),
    );
    expect(runner.run).not.toBeNull();
    expect(runner.run!.goal).toBe("fitness");
    expect(runner.run!.race_distance_km).toBeNull();
    expect(runner.run!.run_gap).toBe("none");
    expect(runner.run!.run_level).toBe("advanced");
  });

  it("OR-111: long experience with a break is advanced with re-entry, and beats a stored beginner", () => {
    const profile = profileOf(
      raw({
        setup: setup({
          experience: "beginner",
          strength_background: {
            recent: "irregular",
            years: "gt3",
            pause: "3to12m",
          },
          modules: { running: true, mobility: false, morning_routine: false },
          run: {
            aims: ["fitness"],
            background: { recent: "none", years: "gt3", pause: "gt12m" },
          },
        }),
      }),
    );
    expect(profile.strength_level).toBe("advanced");
    // The break, not the level, carries the re-entry (F71).
    expect(profile.strength_last_training).toBe("3to12m");
    expect(profile.run!.run_level).toBe("advanced");
    expect(profile.run!.run_gap).toBe("gt12m");
    // Under a year stays beginner; incomplete status keeps the stored level.
    expect(
      profileOf(
        raw({
          setup: setup({
            strength_background: { recent: "regular", years: "lt1" },
          }),
        }),
      ).strength_level,
    ).toBe("beginner");
    expect(
      profileOf(
        raw({
          setup: setup({
            experience: "beginner",
            strength_background: { recent: "irregular", years: "gt3" },
          }),
        }),
      ).strength_level,
    ).toBe("beginner");
  });

  it("gives health_notice = null without a confirmation and the text version with one", () => {
    expect(profileOf(raw()).health_notice).toBeNull();
    expect(
      profileOf(
        raw({ health_notice: { text_version: "hn-1", adult_confirmed: true } }),
      ).health_notice,
    ).toEqual({ text_version: "hn-1", adult_confirmed: true });
    expect(
      profileOf(
        raw({
          setup: setup(
            {},
            {
              health_notice: {
                text_version: "hn-1",
                acknowledged_at_utc: STAMP,
                adult_confirmed: true,
              },
            },
          ),
        }),
      ).health_notice,
    ).toEqual({ text_version: "hn-1", adult_confirmed: true });
  });

  it("maps the setup's weekday keys to ISO weekdays (OR-17, OR-55 F12)", () => {
    expect(Object.values(ISO_WEEKDAY)).toEqual([1, 2, 3, 4, 5, 6, 7]);
    const profile = profileOf(
      raw({
        setup: setup({
          training_days: ["fri", "mon", "wed"],
          environment: "mixed",
          place_by_weekday: { mon: "home", fri: "outdoor", tue: "home" },
          modules: { running: false, mobility: true, morning_routine: true },
          mobility: {
            wants: true,
            morning: { weekdays: ["sun", "mon"], minutes: 10 },
            sessions: null,
            stiff_areas: ["hips"],
          },
        }),
      }),
    );
    expect(profile.training_days).toEqual([1, 3, 5]);
    // Tuesday is no strength day (any more): its place does not count.
    expect(profile.place_by_weekday).toEqual({ 1: "home", 5: "outdoor" });
    expect(profile.mobility!.morning_weekdays).toEqual([1, 7]);
  });

  it("lets stored run and mobility profiles win over the setup's copies", () => {
    const mobility: ArnoldMobilityProfile = {
      mobility_profile_id: "mp-1",
      wants: true,
      morning_weekdays: [6, 2],
      morning_minutes: 15,
      sessions_placement: "own_days",
      sessions_per_week: 2,
      sessions_minutes: 20,
      stiff_areas: ["feet", "hips"],
      created_at_utc: STAMP,
      updated_at_utc: STAMP,
      row_revision: 1,
    } as ArnoldMobilityProfile;
    const profile = profileOf(
      raw({
        setup: setup({
          modules: { running: true, mobility: true, morning_routine: true },
          run_placement: "extra",
          run: { goal: "fitness", runs_per_week: 2 },
        }),
        run_profile: runProfile(),
        mobility_profile: mobility,
      }),
    );
    expect(profile.run).toMatchObject({
      goal: "10k",
      race_date: "2027-03-14",
      race_distance_km: 10,
      runs_per_week: 3,
      long_run_weekday: 7,
    });
    expect(profile.mobility).toMatchObject({
      stiff_areas: ["feet", "hips"],
      morning_weekdays: [2, 6],
      sessions_per_week: 2,
      placement: "own_days",
    });
  });

  it("no run in three months is a break of three months, whatever the answer; never is never", () => {
    const of = (pause: "none" | "lt3m" | "3to12m" | "gt12m" | "never") =>
      profileOf(
        raw({
          setup: setup({
            strength_background: { recent: "none", years: "lt1", pause },
            modules: { running: true, mobility: false, morning_routine: false },
            run: {
              aims: ["fitness"],
              background: { recent: "none", years: "lt1", pause },
            },
          }),
        }),
      );
    for (const [pause, gap] of [
      ["none", "3to12m"],
      ["lt3m", "3to12m"],
      ["3to12m", "3to12m"],
      ["gt12m", "gt12m"],
      ["never", "never"],
    ] as const) {
      const p = of(pause);
      expect(p.run!.run_gap, pause).toBe(gap);
      expect(p.strength_last_training, pause).toBe(gap);
      expect(p.run!.run_level, pause).toBe("beginner");
      expect(PlannerProfileSchema.safeParse(p).success, pause).toBe(true);
    }
  });

  it("derives inactive_3m and the last strength training only from known answers", () => {
    const of = (
      b: OnboardingProfile["training"]["strength_background"],
      run?: "none" | "gt10",
    ) =>
      profileOf(
        raw({
          setup: setup({
            strength_background: b,
            ...(run
              ? {
                  modules: {
                    running: true,
                    mobility: false,
                    morning_routine: false,
                  },
                  run: { background: { recent: run } },
                }
              : {}),
          }),
        }),
      );
    expect(of({ recent: "none", pause: "gt12m" }, "none").inactive_3m).toBe(
      true,
    );
    expect(of({ recent: "none", pause: "gt12m" }).inactive_3m).toBeNull();
    expect(of({ recent: "regular" }).inactive_3m).toBe(false);
    expect(of({ recent: "none" }, "gt10").inactive_3m).toBe(false);
    expect(of(undefined).strength_last_training).toBeNull();
    expect(
      of({ recent: "irregular", pause: "3to12m" }).strength_last_training,
    ).toBe("3to12m");
    expect(
      of({ recent: "regular", last_training: "lt3m" }).strength_last_training,
    ).toBe("lt3m");
    // AB-25: no source before W8-04.
    expect(of(undefined).safety_state).toBe("none");
    expect(of(undefined).protect_areas_temp).toEqual([]);
  });

  it("W6-08: temporary areas come from the setup, in the dataset's local day", () => {
    const entries = [
      { area: "knee", set_local: "2026-12-01" },
      { area: "ankle", set_local: "2026-12-10" },
    ] as const;
    const at = (today_local: string | null) =>
      profileOf(
        raw({
          setup: setup({}, { protect_areas_temp: [...entries] }),
          today_local,
        }),
      );
    // day 14 of the knee: still protected, and the planner's candidates see it
    expect(at("2026-12-14").protect_areas_temp).toEqual(["ankle", "knee"]);
    expect(protectedAreasOf(at("2026-12-14"))).toContain("knee");
    // day 15: the knee lapsed by itself, the ankle holds
    expect(at("2026-12-15").protect_areas_temp).toEqual(["ankle"]);
    expect(protectedAreasOf(at("2026-12-15"))).not.toContain("knee");
    // no known day: none applied, nothing guessed
    expect(at(null).protect_areas_temp).toEqual([]);
  });

  it("applies profile changes of a rebuild (9.1)", () => {
    const { profile } = withProfilePatch(profileOf(raw()), {
      days_per_week: 4,
      training_days: [4, 1],
      supersets_allowed: false,
    });
    expect(profile).toMatchObject({
      days_per_week: 4,
      training_days: [1, 4],
      supersets_allowed: false,
    });
  });

  it("gives a profile the planner can plan from once the health notice is confirmed", () => {
    const without = planTemplate(profileOf(raw()), "rebuild", CATALOG);
    expect(without.status).toBe("needs_input");
    expect(without.missing).toContain("person.health_notice");
    const template = planTemplate(
      profileOf(raw({ health_notice: NOTICE })),
      "rebuild",
      CATALOG,
    );
    expect(template.status).toBe("ok");
  });
});

describe("catalogForPlanner", () => {
  it("keeps the catalog's requirements and treats an own exercise's unknown equipment as unknown", () => {
    const dataset = planFixtureDataset("empty");
    const own = {
      ...dataset.exercises[0]!,
      exercise_id: "own-sled",
      name_de: "Schlitten schieben",
      equipment: "Schlitten",
      kind: undefined,
      mechanic: undefined,
      level: undefined,
      primary_muscles: ["quads" as const],
      secondary_muscles: undefined,
    };
    const catalog = catalogForPlanner({
      exercises: [...dataset.exercises, own],
    });
    const byId = new Map(catalog.map((e) => [e.exercise_id, e]));
    for (const starter of CATALOG) {
      const mapped = byId.get(starter.exercise_id);
      if (!mapped) continue;
      expect(mapped.needs).toEqual(starter.needs);
      expect(mapped.muscle_group).toBe(starter.muscle_group);
    }
    const sled = byId.get("own-sled")!;
    expect(sled.needs).toEqual(["unknown_equipment"]);
    expect(sled.kind).toBeNull();
    expect(sled.muscle_group).toBe("legs");
  });

  it("reads no equipment only from 'ohne Geräte'/'ohne Ausrüstung', not from a bare 'ohne' (OR-59 Nr. 4)", () => {
    const dataset = planFixtureDataset("empty");
    const own = (id: string, equipment: string) => ({
      ...dataset.exercises[0]!,
      exercise_id: id,
      equipment,
      kind: undefined,
      mechanic: undefined,
      level: undefined,
      primary_muscles: ["quads" as const],
      secondary_muscles: undefined,
    });
    const byId = new Map(
      catalogForPlanner({
        exercises: [
          own("own-free", "ohne Geräte"),
          own("own-free2", "Ohne Ausrüstung"),
          own("own-bench", "Schlitten ohne Gurt"),
        ],
      }).map((e) => [e.exercise_id, e]),
    );
    expect(byId.get("own-free")!.needs).toEqual([]);
    expect(byId.get("own-free2")!.needs).toEqual([]);
    expect(byId.get("own-bench")!.needs).toEqual(["unknown_equipment"]);
  });
});

describe("plannerStateFor", () => {
  const dataset = planFixtureDataset("empty");
  const workout = (
    id: string,
    date: string,
    activity: "strength" | "run",
    started: string,
  ) => ({
    workout_id: id,
    workout_date_local: date,
    timezone: "Europe/Berlin",
    started_at_utc: started,
    ended_at_utc: started,
    plan_version_id: null,
    session_id: null,
    session_name_snapshot: null,
    status: "completed" as const,
    source: "manual_import" as const,
    notes: null,
    created_at_utc: started,
    updated_at_utc: started,
    row_revision: 1,
    activity_type: activity,
  });
  const runRow = (id: string, minutes: number) => ({
    workout_id: id,
    run_type: "base",
    environment: "outdoor",
    prescription: null,
    rationale: null,
    rules_version: null,
    timer_s: minutes * 60,
    elapsed_s: minutes * 60,
    distance_m: null,
    distance_source: null,
    ascent_m: null,
    descent_m: null,
    cadence_spm: null,
    calories_kcal: null,
    te_aerobic: null,
    te_anaerobic: null,
    rpe: null,
    splits_100m: null,
    pause_count: null,
    result_source: null,
    hr_status: null,
    hr_avg_bpm: null,
    hr_max_bpm: null,
    hr_zone_seconds: null,
    created_at_utc: STAMP,
    updated_at_utc: STAMP,
    row_revision: 1,
  });
  const profile = profileOf(
    raw({
      health_notice: NOTICE,
      setup: setup({
        modules: { running: true, mobility: false, morning_routine: false },
        run_placement: "split",
        run: {
          runs_per_week: 2,
          longest_run_4w_min: 40,
          base_minutes_per_week: 80,
          background: { recent: "gt10", years: "1to3" },
        },
      }),
    }),
  );
  const template = planTemplate(profile, "rebuild", CATALOG);
  expect(template.status).toBe("ok");

  it("counts by workout_date_local and the dataset's time zone, never by UTC", () => {
    // Local Monday 07.12. in Berlin is still Sunday 06.12. in UTC.
    const now = new Date("2026-12-06T23:30:00Z");
    // Only the two lists the state reads; the run rows are trimmed.
    const history = {
      workouts: [
        // Started on Sunday evening UTC, but the local day is Monday.
        workout("w-1", "2026-12-07", "strength", "2026-12-06T23:05:00Z"),
        workout("w-2", "2026-12-02", "run", "2026-12-02T17:00:00Z"),
        workout("w-3", "2026-11-30", "run", "2026-11-30T17:00:00Z"),
      ],
      runs: [runRow("w-2", 45), runRow("w-3", 30)],
    } as unknown as ArnoldDataset;
    const state = plannerStateFor({
      template,
      profile,
      dataset: history,
      timezone: "Europe/Berlin",
      now,
      plan_start_local: "2026-11-30",
    });
    expect(state.today_local).toBe("2026-12-07");
    expect(state.week_start_local).toBe("2026-12-07");
    expect(state.completed).toEqual({ strength: 1, runs: 2, mobility: 0 });
    expect(state.strength_gap_days).toBe(0);
    expect(state.run_gap_days).toBe(5);
    expect(state.last_week_run_minutes).toBe(75);
    expect(state.longest_30d_min).toBe(45);
    // In UTC the same instant is a Sunday of the week before.
    const utc = plannerStateFor({
      template,
      profile,
      dataset: history,
      timezone: "UTC",
      now,
      plan_start_local: "2026-11-30",
    });
    expect(utc.week_start_local).toBe("2026-11-30");
    expect(utc.completed.strength).toBe(0);
  });

  it("keeps unknown values unknown (null, not 0) without history", () => {
    const state = plannerStateFor({
      template,
      profile,
      dataset,
      timezone: "Europe/Berlin",
      now: new Date("2026-12-09T10:00:00Z"),
      plan_start_local: "2026-12-07",
    });
    expect(state).toMatchObject({
      week_start_local: "2026-12-07",
      strength_gap_days: null,
      run_gap_days: null,
      longest_30d_min: null,
      last_week_run_minutes: null,
      days_to_race: null,
      lighter_week: null,
      // OR-59 Nr. 3: no record of the block start → unknown, not week 1.
      run_build_week: null,
      leg_block_week: null,
    });
  });

  it("starts the leg block anew (week 1) only after a strength break over 28 days", () => {
    const history = {
      ...dataset,
      workouts: [
        {
          ...(planFixtureDataset().workouts.find(
            (w) => w.status === "completed",
          ) as (typeof dataset.workouts)[number]),
          workout_id: "w-old",
          workout_date_local: "2026-10-01",
          status: "completed" as const,
        },
      ],
    };
    const state = plannerStateFor({
      template,
      profile,
      dataset: history,
      timezone: "Europe/Berlin",
      now: new Date("2026-12-09T10:00:00Z"),
      plan_start_local: "2026-12-07",
    });
    expect(state.strength_gap_days).toBeGreaterThan(28);
    expect(state.leg_block_week).toBe(1);
    expect(state.run_build_week).toBeNull();
  });
});

/* ------------------------------------------------------------ the supplier */

function stored(
  id: string,
  owner: string,
  status: "COLLECTING_PROFILE" | "COMPLETED",
  updated: string,
  profile: OnboardingProfile,
): OnboardingRecord {
  return OnboardingRecordSchema.parse({
    session: {
      onboarding_session_id: id,
      status,
      current_step: "welcome",
      schema_version: ONBOARDING_SCHEMA_VERSION,
      created_at_utc: "2026-11-01T10:00:00Z",
      updated_at_utc: updated,
      expires_at_utc: "2027-12-01T10:00:00Z",
      revision: 1,
      profile,
      plan_draft_reference: null,
      confirmed_plan_reference: null,
      handoff_status: "not_ready",
      last_error: null,
      tracker_id: "arnold-plan-fixture-tracker",
    },
    token_fingerprint: fingerprintToken(createSessionToken()),
    owner_subject: owner,
    applied: {},
  });
}

describe("planner profile supplier (I-12, K3)", () => {
  const ctx = (userId: string) => ({ userId }) as never;

  it("finds the newest completed setup per owner, ignoring open and other owners' ones", async () => {
    const repository = new InMemoryOnboardingRepository();
    await repository.createSession(
      stored(
        "s-old",
        "user-a",
        "COMPLETED",
        "2026-11-02T10:00:00Z",
        setup({ days_per_week: 2 }),
      ),
    );
    await repository.createSession(
      stored(
        "s-new",
        "user-a",
        "COMPLETED",
        "2026-11-05T10:00:00Z",
        setup({ days_per_week: 4 }),
      ),
    );
    await repository.createSession(
      stored(
        "s-b",
        "user-b",
        "COMPLETED",
        "2026-11-09T10:00:00Z",
        setup({ days_per_week: 5 }),
      ),
    );
    expect(
      (await repository.findLatestCompletedByOwner("user-a"))?.session
        .onboarding_session_id,
    ).toBe("s-new");
    expect(
      await repository.findLatestCompletedByOwner("user-c"),
    ).toBeUndefined();

    const source = createPlannerProfileSource({
      repository,
      access: new AuthenticatedOnboardingAccessControl("user-a"),
      read: async () => planFixtureDataset("empty"),
    });
    const result = await source.profileFor(ctx("user-a"));
    expect(result?.ok && result.profile.days_per_week).toBe(4);
  });

  it("takes the identity only from the verified context and fails closed", async () => {
    const repository = new InMemoryOnboardingRepository();
    await repository.createSession(
      stored("s-b", "user-b", "COMPLETED", "2026-11-09T10:00:00Z", setup()),
    );
    const source = createPlannerProfileSource({
      repository,
      access: new AuthenticatedOnboardingAccessControl("user-a"),
      read: async () => planFixtureDataset("empty"),
    });
    // Another identity, or none, is refused; it never selects user-b's setup.
    await expect(source.profileFor(ctx("user-b"))).rejects.toThrow();
    await expect(source.profileFor(undefined)).rejects.toThrow();
    // The caller has no setup of its own: no profile, never someone else's.
    expect(await source.profileFor(ctx("user-a"))).toBeNull();
    // Tool inputs carry no profile or scaffold (I-12): strict objects refuse them.
    const create = {
      request_id: "11111111-1111-4111-8111-111111111111",
      name: "Plan",
      sessions: [],
    };
    expect(PlanWriteInputs.create_training_plan.safeParse(create).success).toBe(
      true,
    );
    for (const extra of ["profile", "week_scaffold", "planner_profile"])
      expect(
        PlanWriteInputs.create_training_plan.safeParse({
          ...create,
          [extra]: {},
        }).success,
      ).toBe(false);
  });

  it("uses the open setup's answers while it runs, and the stored profiles after it", async () => {
    const repository = new InMemoryOnboardingRepository();
    const runner = setup({
      modules: { running: true, mobility: false, morning_routine: false },
      run_placement: "split",
      run: { goal: "fitness", runs_per_week: 2 },
    });
    await repository.createSession(
      stored("s-done", "user-a", "COMPLETED", "2026-11-02T10:00:00Z", runner),
    );
    const dataset = ArnoldDatasetSchema.parse({
      ...planFixtureDataset("empty"),
      runProfiles: [runProfile()],
    });
    const source = createPlannerProfileSource({
      repository,
      access: new AuthenticatedOnboardingAccessControl("user-a"),
      read: async () => dataset,
      clock: () => new Date("2026-12-01T10:00:00Z"),
    });
    const after = await source.profileFor(ctx("user-a"));
    expect(after?.ok && after.profile.run?.goal).toBe("10k");
    await repository.createSession(
      stored(
        "s-open",
        "user-a",
        "COLLECTING_PROFILE",
        "2026-11-20T10:00:00Z",
        runner,
      ),
    );
    const during = await source.profileFor(ctx("user-a"));
    expect(during?.ok && during.profile.run?.goal).toBe("fitness");
    expect(during?.ok && during.profile.run?.runs_per_week).toBe(2);
  });

  it("is hung into the fixture services, without changing a setup", async () => {
    const fixture = createFixtureOnboarding();
    // The fixture subject has no setup yet: the supplier answers null.
    const source = createPlannerProfileSource({
      repository: fixture.onboardingRepository,
      access: new FixtureOnboardingAccessControl(),
      read: () => fixture.store.read(),
    });
    expect(await source.profileFor(undefined)).toBeNull();
    expect(typeof fixture.plans.usePlannerProfileSource).toBe("function");
  });
});

describe("module boundaries", () => {
  it("the plan service and its modules import nothing from server/onboarding", () => {
    const dir = join(__dirname, "../src/server/plan");
    for (const file of readdirSync(dir).filter((f) => f.endsWith(".ts"))) {
      const text = readFileSync(join(dir, file), "utf8");
      expect(text, file).not.toMatch(/from\s+["']\.\.\/onboarding\//);
    }
  });
});
