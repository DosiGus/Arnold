/**
 * What the setup leaves behind and what it must not lose: replaced proposals,
 * a confirmed plan without an answer about the watch, goals named on the way
 * and answers changed after the setup. The person is invented.
 */
import { randomUUID } from "node:crypto";
import { describe, expect, it } from "vitest";
import { catalogRow } from "../src/server/account/catalog";
import { withArnoldContext } from "../src/server/auth/guarded-server";
import { WATCH_SCOPES } from "../src/server/auth/watch-token";
import type { AuthenticatedArnoldContext } from "../src/server/auth/identity";
import { AuthenticatedOnboardingAccessControl } from "../src/server/onboarding/access";
import { createFixtureOnboarding } from "../src/server/onboarding/fixture";
import { planFixtureDataset } from "../src/server/plan/fixture";
import { STARTER_EXERCISES } from "../src/shared/exercise-starter-catalog";
import type { OnboardingProfilePatch } from "../src/shared/onboarding-contract";
import type { InMemoryAuditLog } from "../src/server/workout/infrastructure";
import { MIXED, STRENGTH } from "./helpers/v2-proposal";
import { BODY_CONSENT, NOTICE } from "./helpers/health-notice";

const id = () => ({ request_id: randomUUID() });
const caller = (scopes?: string[], userId = "user-1") =>
  ({ userId, scopes }) as unknown as AuthenticatedArnoldContext;
const ME = caller(["arnold.read", "arnold.write", "arnold.plan"]);

/** Inside the verified user context, as every tool call runs. */
const as = (name: string, run: () => Promise<void>) =>
  it(name, () => withArnoldContext(ME, run));

async function setup(training: OnboardingProfilePatch["training"] = STRENGTH) {
  let now = Date.parse("2026-12-22T10:00:00Z");
  const runtime = createFixtureOnboarding({
    dataset: {
      ...planFixtureDataset("empty"),
      exercises: STARTER_EXERCISES.map((e) =>
        catalogRow(e, "2026-01-01T00:00:00Z"),
      ),
    },
    access: new AuthenticatedOnboardingAccessControl("user-1"),
    clock: () => new Date((now += 1000)),
  });
  const { onboarding: service, plans, store } = runtime;
  const ok = <T extends { ok: boolean; error?: unknown }>(response: T) => {
    expect(response.ok, JSON.stringify(response.error)).toBe(true);
    return response;
  };
  const begin = async () => {
    await service.startOnboarding(id(), ME);
    ok(await service.setBodyDataConsent({ ...id(), ...BODY_CONSENT }, ME));
    ok(
      await service.updateProfile(
        {
          ...id(),
          profile: {
            path: "arnold_plan",
            person: { health_notice: NOTICE, sex: "male", age_years: 30 },
            training,
          },
        },
        ME,
      ),
    );
  };
  await begin();
  const build = async (more = {}) =>
    ok(await service.buildPlanProposal({ ...id(), ...more }, ME)).state!.plan!;
  const save = (patch: OnboardingProfilePatch, more = {}) =>
    service.updateProfile({ ...id(), profile: patch, ...more }, ME);
  const confirm = async () => {
    const plan = (await service.getOnboardingState({}, ME)).plan!;
    return ok(
      await service.confirmPlan(
        {
          ...id(),
          finish_later: true,
          confirmation: {
            plan_version_id: plan.plan_version_id,
            row_revision: plan.row_revision,
            confirmed: true,
          },
        },
        ME,
      ),
    ).state!;
  };
  const finish = async () => ok(await service.finishSetup(id(), ME)).state!;
  const drafts = async () =>
    (await plans.context({}, ME)).drafts.map((d) => d.plan_version_id);
  const state = () => service.getOnboardingState({}, ME);
  return {
    runtime,
    service,
    plans,
    store,
    begin,
    later: (ms: number) => void (now += ms),
    build,
    save,
    confirm,
    finish,
    drafts,
    state,
    ok,
  };
}

const draftInput = async (s: Awaited<ReturnType<typeof setup>>) => {
  const { plan } = await s.plans.getPlan({
    plan_version_id: (await s.state()).plan!.plan_version_id,
  });
  return {
    name: "Mein eigener Entwurf",
    origin: "manual",
    sessions: [
      {
        session_name: "Einheit A",
        exercises: [
          {
            exercise_id: plan.sessions[0]!.exercises[0]!.exercise_id,
            target_sets: 3,
            rep_min: 8,
            rep_max: 12,
          },
        ],
      },
    ],
  };
};

describe("a proposal replaced in the setup (B1)", () => {
  as("is archived with an audit entry, the new one stays", async () => {
    const s = await setup();
    const first = await s.build();
    const second = await s.build({ rebuild: true });
    expect(second.plan_version_id).not.toBe(first.plan_version_id);
    expect(await s.drafts()).toEqual([second.plan_version_id]);
    const events = [...(s.store.audit as InMemoryAuditLog).events.values()];
    const operations = [
      ...(s.store as unknown as { operations: Map<string, any> }).operations,
    ].flatMap(([, o]) => o.audit);
    expect(
      [...events, ...operations].filter(
        (e) =>
          e.event_type === "PLAN_DRAFT_ARCHIVED" &&
          e.entity_id === first.plan_version_id,
      ),
    ).not.toHaveLength(0);
  });

  as(
    "is archived by the repeated request when the first was interrupted",
    async () => {
      const s = await setup();
      await s.build();
      const archive = s.plans.archivePlanDraft.bind(s.plans);
      s.plans.archivePlanDraft = async () => {
        throw new Error("unterbrochen");
      };
      const request = { ...id(), rebuild: true };
      const second = s.ok(
        await s.service.buildPlanProposal(request, ME),
      ).state!;
      expect(await s.drafts()).toHaveLength(2);
      s.plans.archivePlanDraft = archive;
      const again = await s.service.buildPlanProposal(request, ME);
      expect(again.replayed).toBe(true);
      expect(await s.drafts()).toEqual([second.plan!.plan_version_id]);
    },
  );

  as(
    "left over from before is cleaned up at the finish, the user's own draft is not",
    async () => {
      const s = await setup();
      await s.build();
      const archive = s.plans.archivePlanDraft.bind(s.plans);
      s.plans.archivePlanDraft = async () => {
        throw new Error("alter Stand");
      };
      await s.build({ rebuild: true });
      s.plans.archivePlanDraft = archive;
      const own = s.ok(
        await s.plans.createTrainingPlan(
          { ...id(), ...(await draftInput(s)) },
          ME,
        ),
      ).result!.plan!.version.plan_version_id;
      expect(await s.drafts()).toHaveLength(3);
      await s.confirm();
      await s.finish();
      expect(await s.drafts()).toEqual([own]);
    },
  );
});

describe("a proposal nothing in the session points to (B1)", () => {
  const edit = async (s: Awaited<ReturnType<typeof setup>>, id_: string) => {
    const { plan } = await s.plans.getPlan({ plan_version_id: id_ });
    s.ok(
      await s.plans.updatePlanDraft(
        {
          ...id(),
          plan_version_id: id_,
          expected_row_revision: plan.row_revision,
          edits: [{ type: "update_plan_metadata", name: "Weitergeführt" }],
        },
        ME,
      ),
    );
  };

  as("goes with the next setup after a cancelled one", async () => {
    const s = await setup();
    await s.build();
    s.ok(await s.service.cancelOnboarding(id(), ME));
    // Cancelling alone replaces nothing.
    expect(await s.drafts()).toHaveLength(1);
    await s.begin();
    const next = await s.build();
    expect(await s.drafts()).toEqual([next.plan_version_id]);
  });

  as("goes with the next setup after an expired one", async () => {
    const s = await setup();
    await s.build();
    s.later(3 * 24 * 3600_000);
    await s.begin();
    const next = await s.build();
    expect(await s.drafts()).toEqual([next.plan_version_id]);
  });

  as("goes after more writes than the session remembers", async () => {
    const s = await setup();
    const first = await s.build();
    const archive = s.plans.archivePlanDraft.bind(s.plans);
    s.plans.archivePlanDraft = async () => {
      throw new Error("unterbrochen");
    };
    await s.build({ rebuild: true });
    s.plans.archivePlanDraft = archive;
    for (let i = 0; i < 70; i++)
      s.ok(await s.save({ training: { session_minutes: i % 2 ? 60 : 45 } }));
    expect(await s.drafts()).toContain(first.plan_version_id);
    const last = await s.build({ rebuild: true });
    expect(await s.drafts()).toEqual([last.plan_version_id]);
  });

  as("goes when the session was not saved after it", async () => {
    const s = await setup();
    const { onboardingRepository: repository } = s.runtime;
    const save = repository.updateSession.bind(repository);
    const create = s.plans.createFromScaffold.bind(s.plans);
    s.plans.createFromScaffold = (async (...args: any[]) => {
      const made = await (create as any)(...args);
      if (!args[0].dry_run)
        repository.updateSession = async () => {
          throw new Error("Verbindung verloren");
        };
      return made;
    }) as typeof create;
    expect((await s.service.buildPlanProposal(id(), ME)).ok).toBe(false);
    repository.updateSession = save;
    s.plans.createFromScaffold = create;
    expect(await s.drafts()).toHaveLength(1);
    const next = await s.build();
    expect(await s.drafts()).toEqual([next.plan_version_id]);
  });

  as("stays when the user carried it on after the setup ended", async () => {
    const s = await setup();
    const first = await s.build();
    s.ok(await s.service.cancelOnboarding(id(), ME));
    await edit(s, first.plan_version_id);
    await s.begin();
    const next = await s.build();
    expect((await s.drafts()).sort()).toEqual(
      [first.plan_version_id, next.plan_version_id].sort(),
    );
  });

  as("goes when the user edited it and then had it rebuilt", async () => {
    const s = await setup();
    const first = await s.build();
    await edit(s, first.plan_version_id);
    const next = await s.build({ rebuild: true });
    expect(await s.drafts()).toEqual([next.plan_version_id]);
  });

  as(
    "goes with a later draft of a finished account, only when Arnold's and unedited",
    async () => {
      for (const edited of [false, true]) {
        const s = await setup();
        const left = await s.build();
        // An older server left it open: the clean-up did not run.
        const archive = s.plans.archivePlanDraft.bind(s.plans);
        s.plans.archivePlanDraft = async () => {
          throw new Error("unterbrochen");
        };
        const plan = await s.build({ rebuild: true });
        await s.confirm();
        await s.finish();
        s.plans.archivePlanDraft = archive;
        if (edited) await edit(s, left.plan_version_id);
        expect(await s.drafts()).toEqual([left.plan_version_id]);
        const made = s.ok(
          await s.plans.createPlanVersion(
            { ...id(), source_plan_version_id: plan.plan_version_id },
            ME,
          ),
        ).result!.plan!.version;
        expect((await s.drafts()).sort()).toEqual(
          (edited
            ? [left.plan_version_id, made.plan_version_id]
            : [made.plan_version_id]
          ).sort(),
        );
      }
    },
  );

  as("never touches the active plan", async () => {
    const s = await setup();
    const plan = await s.build();
    await s.confirm();
    await s.finish();
    await s.finish();
    expect((await s.plans.context({}, ME)).active_plan_version_id).toBe(
      plan.plan_version_id,
    );
  });
});

describe("a confirmed plan without an answer about the watch (B2)", () => {
  as("opens Arnold and activates exactly that plan", async () => {
    const s = await setup(MIXED);
    const plan = await s.build();
    expect(await s.service.setupRequired(ME)).toBe(true);
    expect((await s.confirm()).session.status).toBe("READY_TO_FINISH");
    expect(await s.service.setupRequired(ME)).toBe(false);
    expect((await s.state()).session.status).toBe("COMPLETED");
    expect((await s.plans.context({}, ME)).active_plan_version_id).toBe(
      plan.plan_version_id,
    );
    // The card that is still open finishes without an error.
    expect((await s.finish()).session.status).toBe("COMPLETED");
  });

  as("stays closed when the confirmed plan was changed since", async () => {
    const s = await setup();
    await s.build();
    await s.confirm();
    const plan = (await s.state()).plan!;
    s.ok(
      await s.plans.updatePlanDraft(
        {
          ...id(),
          plan_version_id: plan.plan_version_id,
          expected_row_revision: plan.row_revision,
          edits: [{ type: "update_plan_metadata", name: "Anders" }],
        },
        ME,
      ),
    );
    expect(await s.service.setupRequired(ME)).toBe(true);
    expect((await s.plans.context({}, ME)).active_plan_version_id).toBeNull();
  });

  as("stays closed for a caller who is not the account", async () => {
    const s = await setup();
    await s.build();
    await s.confirm();
    const other = caller([...ME.scopes], "user-2");
    expect(await s.service.setupRequired(other)).toBe(true);
    expect((await s.state()).session.status).toBe("READY_TO_FINISH");
  });

  as("stays closed for a caller without the right to plans", async () => {
    const s = await setup();
    await s.build();
    await s.confirm();
    for (const who of [
      caller(["arnold.read"]),
      caller(["arnold.read", "arnold.write"]),
      // The watch token's scopes.
      caller(Object.values(WATCH_SCOPES)),
      caller([]),
      // Nothing stated at all.
      caller(),
    ]) {
      expect(await s.service.setupRequired(who)).toBe(true);
      expect(await s.service.setupAwaitsFinish(who)).toBe(true);
      await s.service.settleConfirmedSetup(who);
      expect((await s.state()).session.status).toBe("READY_TO_FINISH");
      expect((await s.plans.context({}, ME)).active_plan_version_id).toBeNull();
    }
    expect(await s.service.setupRequired(ME)).toBe(false);
    // Once finished, reading is open to them too.
    expect(await s.service.setupRequired(caller(["arnold.read"]))).toBe(false);
  });

  as("finishes before a plan tool answers", async () => {
    const s = await setup();
    await s.build();
    await s.confirm();
    await s.service.settleConfirmedSetup(ME);
    expect((await s.state()).session.status).toBe("COMPLETED");
  });
});

describe("a goal named during the setup (B3)", () => {
  const goals = async (s: Awaited<ReturnType<typeof setup>>) =>
    (await s.store.read()).goals.map((g) => [
      g.kind,
      g.exercise_id,
      g.run_distance_m ?? null,
      g.target_value,
    ]);

  as(
    "is kept, leaves the proposal valid and is created at the finish",
    async () => {
      const s = await setup({
        ...STRENGTH,
        known_loads: { squat: { kg: 100, reps: 5 } },
      });
      await s.build();
      const saved = s.ok(
        await s.save({
          training: {
            added_goals: [
              {
                kind: "exercise_load",
                exercise_id: "squat",
                target_value: 150,
              },
              { kind: "body_weight", target_value: 78 },
              {
                kind: "run_time_for_distance",
                run_distance_m: 5000,
                target_value: 1500,
              },
            ],
          },
        }),
      ).state!;
      expect(saved.plan_outdated).toBeUndefined();
      await s.confirm();
      await s.finish();
      // The user's own figure wins over the suggestion for the same exercise.
      expect((await goals(s)).sort()).toEqual(
        [
          ["exercise_load", "squat", null, 150],
          ["body_weight", null, null, 78],
          ["run_time_for_distance", null, 5000, 1500],
        ].sort(),
      );
      await s.finish();
      expect(await goals(s)).toHaveLength(3);
    },
  );

  as("refuses at once what could not be created later", async () => {
    const s = await setup();
    for (const goal of [
      { kind: "exercise_load", exercise_id: "gibt-es-nicht", target_value: 50 },
      { kind: "exercise_load", target_value: 50 },
      { kind: "run_time_for_distance", target_value: 1500 },
      { kind: "exercise_reps", exercise_id: "squat", target_value: 2.5 },
    ])
      expect(
        (await s.save({ training: { added_goals: [goal] } } as any)).ok,
        JSON.stringify(goal),
      ).toBe(false);
    expect(
      (await s.state()).session.profile.training.added_goals,
    ).toBeUndefined();
  });
});

describe("answers changed after the setup (B7)", () => {
  const done = async (training = MIXED) => {
    const s = await setup(training);
    await s.build();
    await s.confirm();
    await s.finish();
    return s;
  };
  const restore = (s: Awaited<ReturnType<typeof setup>>, request = id()) =>
    s.service.updateProfile({ ...request, restore_previous: true }, ME);

  as(
    "can be taken back to those of the active plan, over several changes",
    async () => {
      const s = await done();
      const before = (await s.state()).session.profile.training;
      expect((await s.state()).answers_restorable).toBeUndefined();
      s.ok(await s.save({ training: { session_minutes: 45 } }));
      s.ok(await s.save({ training: { run: { longest_run_4w_min: 70 } } }));
      expect((await s.store.read()).runProfiles[0]!.longest_run_4w_min).toBe(
        70,
      );
      expect((await s.state()).answers_restorable).toBe(true);
      const request = id();
      const back = s.ok(await restore(s, request)).state!;
      expect(back.session.profile.training).toEqual(before);
      expect(back.answers_restorable).toBeUndefined();
      expect((await s.store.read()).runProfiles[0]!.longest_run_4w_min).toBe(
        45,
      );
      // The health notice stays, a repeat changes nothing.
      expect(back.session.profile.person.health_notice).toBeTruthy();
      const again = s.ok(await restore(s, request));
      expect(again.replayed).toBe(true);
      expect(again.state!.session.revision).toBe(back.session.revision);
    },
  );

  as("clears run answers that did not exist before", async () => {
    const s = await done();
    s.ok(
      await s.save({
        training: {
          run: { base_minutes_per_week: 95, long_run_minutes_max: 80 },
        },
      }),
    );
    const run = async () => (await s.store.read()).runProfiles[0]!;
    const before = (await s.state()).session.profile.training.run;
    expect((await run()).long_run_minutes_max).toBe(80);
    s.ok(await restore(s));
    const after = (await s.state()).session.profile.training.run!;
    expect(after).not.toEqual(before);
    expect(after.long_run_minutes_max).toBeUndefined();
    expect((await run()).long_run_minutes_max).toBeUndefined();
    expect((await run()).base_minutes_per_week).toBe(
      after.base_minutes_per_week ?? null,
    );
  });

  as("takes the running experience back with its answer", async () => {
    const s = await done();
    const months = async () =>
      (await s.store.read()).runProfiles[0]!.running_experience_months;
    expect(await months()).toBe(12);
    s.ok(
      await s.save({
        training: { run: { background: { recent: "gt10", years: "gt3" } } },
      }),
    );
    expect(await months()).toBe(36);
    s.ok(await restore(s));
    expect(await months()).toBe(12);
  });

  as("takes a newly created run profile back to neutral values", async () => {
    const s = await done(STRENGTH);
    expect((await s.store.read()).runProfiles).toHaveLength(0);
    s.ok(await s.save({ training: MIXED }));
    const made = (await s.store.read()).runProfiles[0]!;
    expect(made.longest_run_4w_min).not.toBeNull();
    s.ok(await restore(s));
    expect((await s.state()).session.profile.training.run).toBeUndefined();
    expect((await s.store.read()).runProfiles[0]).toMatchObject({
      goal: "fitness",
      race_date: null,
      base_minutes_per_week: null,
      longest_run_4w_min: null,
      reference_time_s: null,
    });
  });

  as("keeps what the user set in the run profile itself since", async () => {
    const s = await done();
    s.ok(await s.save({ training: { run: { longest_run_4w_min: 70 } } }));
    const row = (await s.store.read()).runProfiles[0]!;
    s.ok(
      await s.runtime.runs.execute(
        "update_run_profile",
        {
          ...id(),
          expected_row_revision: row.row_revision,
          longest_run_4w_min: 90,
        },
        ME,
      ),
    );
    s.ok(await restore(s));
    expect((await s.store.read()).runProfiles[0]!.longest_run_4w_min).toBe(90);
  });

  as("keeps it as well when the running answers were removed", async () => {
    const s = await done();
    const row = (await s.store.read()).runProfiles[0]!;
    s.ok(
      await s.runtime.runs.execute(
        "update_run_profile",
        {
          ...id(),
          expected_row_revision: row.row_revision,
          longest_run_4w_min: 90,
        },
        ME,
      ),
    );
    s.ok(
      await s.save({
        training: {
          secondary_goals: [],
          modules: { ...MIXED!.modules, running: false },
          run: null,
        },
      } as OnboardingProfilePatch),
    );
    s.ok(await restore(s));
    expect((await s.store.read()).runProfiles[0]!.longest_run_4w_min).toBe(90);
  });

  as("takes a mobility answer back as well", async () => {
    const s = await done(STRENGTH);
    s.ok(
      await s.save({
        training: {
          mobility: {
            wants: true,
            morning: { weekdays: ["mon"], minutes: 10 },
            sessions: null,
            stiff_areas: [],
          },
        },
      }),
    );
    expect((await s.store.read()).mobilityProfiles![0]!.wants).toBe(true);
    s.ok(await restore(s));
    expect((await s.store.read()).mobilityProfiles![0]!.wants).toBe(false);
  });

  as("never takes the weight or spared areas back", async () => {
    const s = await done();
    s.ok(
      await s.save({
        person: { body_weight_kg: 81, protect_areas: ["knee"] },
      } as OnboardingProfilePatch),
    );
    // Nothing about the training changed: nothing to take back.
    expect((await s.state()).answers_restorable).toBeUndefined();
    s.ok(await s.save({ training: { session_minutes: 45 } }));
    s.ok(await s.save({ person: { body_weight_kg: 80 } }));
    const back = s.ok(await restore(s)).state!.session.profile;
    expect(back.person.body_weight_kg).toBe(80);
    expect(back.person.protect_areas).toEqual(["knee"]);
    expect(back.training.session_minutes).not.toBe(45);
  });

  as("can be repeated when the run profile could not be written", async () => {
    const s = await done();
    s.ok(await s.save({ training: { run: { longest_run_4w_min: 70 } } }));
    const execute = s.runtime.runs.execute.bind(s.runtime.runs);
    s.runtime.runs.execute = (async () => {
      throw new Error("unterbrochen");
    }) as unknown as typeof execute;
    const request = id();
    expect((await restore(s, request)).ok).toBe(false);
    expect((await s.state()).answers_restorable).toBe(true);
    s.runtime.runs.execute = execute;
    s.ok(await restore(s, request));
    expect((await s.store.read()).runProfiles[0]!.longest_run_4w_min).toBe(45);
  });

  as(
    "offers nothing without a change, before the finish or once another plan is active",
    async () => {
      const open = await setup();
      expect((await restore(open)).ok).toBe(false);
      const s = await done(STRENGTH);
      expect((await restore(s)).ok).toBe(false);
      s.ok(await s.save({ training: { session_minutes: 45 } }));
      const draft = s.ok(
        await s.plans.createTrainingPlan(
          { ...id(), ...(await draftInput(s)) },
          ME,
        ),
      ).result!.plan!.version;
      s.ok(
        await s.plans.activateTrainingPlan(
          {
            ...id(),
            plan_version_id: draft.plan_version_id,
            expected_row_revision: draft.row_revision,
            confirmation: {
              plan_version_id: draft.plan_version_id,
              row_revision: draft.row_revision,
              confirmed: true,
            },
          },
          ME,
        ),
      );
      expect((await s.state()).answers_restorable).toBeUndefined();
      expect((await restore(s)).ok).toBe(false);
    },
  );
});
