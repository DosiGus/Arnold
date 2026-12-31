/**
 * Areas the user names as spared after the setup count from then on: in the
 * plan check, the swap lists, adjustments for a while and the mobility hints,
 * for plans with and without a week scaffold. Nothing changes by itself, and
 * a plan that already loads the area stays editable. The person is invented.
 */
import { randomUUID } from "node:crypto";
import { describe, expect, it as test } from "vitest";
import { catalogRow } from "../src/server/account/catalog";
import { withArnoldContext } from "../src/server/auth/guarded-server";
import type { AuthenticatedArnoldContext } from "../src/server/auth/identity";
import { AuthenticatedOnboardingAccessControl } from "../src/server/onboarding/access";
import { createFixtureOnboarding } from "../src/server/onboarding/fixture";
import { planFixtureDataset } from "../src/server/plan/fixture";
import { STARTER_EXERCISES } from "../src/shared/exercise-starter-catalog";
import type { OnboardingProfilePatch } from "../src/shared/onboarding-contract";
import { traitRowOf } from "../src/analytics/planner/exercise-traits";
import { summarize } from "../src/server/mcp-onboarding";
import { KNEE_LOADING_MOBILITY } from "../src/server/plan/mobility-validation";
import { buildSession, watchPlanView } from "../src/server/watch/plan";
import { STRENGTH } from "./helpers/v2-proposal";
import { BODY_CONSENT, NOTICE } from "./helpers/health-notice";

const id = () => ({ request_id: randomUUID() });
const ME = {
  userId: "user-1",
  scopes: ["arnold.read", "arnold.write", "arnold.plan"],
} as unknown as AuthenticatedArnoldContext;
/** Inside the verified user context, as every tool call runs. */
const it = (name: string, run: () => Promise<void>) =>
  test(name, () => withArnoldContext(ME, run));
/** The machines are first choice; a wished squat brings a loaded knee. */
const WITH_SQUAT: OnboardingProfilePatch["training"] = {
  ...STRENGTH,
  preferred_exercise_ids: ["squat"],
};
const DAY = 86_400_000;
const START = "2026-12-22";
const high = (exercise_id: string, area: "lower_back" | "knee") =>
  traitRowOf(exercise_id)?.area_load[area]?.level === "high";

async function account(
  person: OnboardingProfilePatch["person"] = {},
  training: OnboardingProfilePatch["training"] = STRENGTH,
) {
  let now = Date.parse(`${START}T10:00:00Z`);
  const { onboarding, plans, store } = createFixtureOnboarding({
    dataset: {
      ...planFixtureDataset("empty"),
      exercises: STARTER_EXERCISES.map((e) =>
        catalogRow(e, "2026-01-01T00:00:00Z"),
      ),
    },
    access: new AuthenticatedOnboardingAccessControl("user-1"),
    clock: () => new Date((now += 1000)),
  });
  const ok = <T extends { ok: boolean; error?: unknown }>(response: T) => {
    expect(response.ok, JSON.stringify(response.error)).toBe(true);
    return response;
  };
  const save = async (patch: OnboardingProfilePatch) =>
    ok(await onboarding.updateProfile({ ...id(), profile: patch }, ME)).state!;
  await onboarding.startOnboarding(id(), ME);
  ok(await onboarding.setBodyDataConsent({ ...id(), ...BODY_CONSENT }, ME));
  await save({
    path: "arnold_plan",
    person: { health_notice: NOTICE, sex: "male", age_years: 30, ...person },
    training,
  });
  const built = ok(await onboarding.buildPlanProposal(id(), ME)).state!.plan!;
  ok(
    await onboarding.confirmPlan(
      {
        ...id(),
        finish_later: true,
        confirmation: {
          plan_version_id: built.plan_version_id,
          row_revision: built.row_revision,
          confirmed: true,
        },
      },
      ME,
    ),
  );
  ok(await onboarding.finishSetup(id(), ME));
  const active = async () => (await plans.getPlan({}, ME)).plan;
  const derive = async () =>
    ok(
      await plans.execute(
        "create_plan_version",
        {
          ...id(),
          source_plan_version_id: (await active()).plan_version_id,
        },
        ME,
      ),
    ).result!.plan!.version;
  const edit = async (
    plan: { plan_version_id: string; row_revision: number },
    edits: unknown[],
  ) =>
    ok(
      await plans.execute(
        "update_plan_draft",
        {
          ...id(),
          plan_version_id: plan.plan_version_id,
          expected_row_revision: plan.row_revision,
          edits,
        },
        ME,
      ),
    ).result!;
  const activate = (plan: { plan_version_id: string; row_revision: number }) =>
    plans.execute(
      "activate_training_plan",
      {
        ...id(),
        plan_version_id: plan.plan_version_id,
        expected_row_revision: plan.row_revision,
        confirmation: {
          plan_version_id: plan.plan_version_id,
          row_revision: plan.row_revision,
          confirmed: true,
        },
      },
      ME,
    );
  /** An own plan without a scaffold becomes the active one. */
  const ownPlan = async (exercise_ids: string[], more: object = {}) => {
    const made = ok(
      await plans.execute(
        "create_training_plan",
        {
          ...id(),
          name: "Mein Plan",
          origin: "manual",
          sessions: [
            {
              session_name: "Einheit A",
              exercises: exercise_ids.map((exercise_id) => ({
                exercise_id,
                target_sets: 3,
                rep_min: 8,
                rep_max: 12,
              })),
            },
          ],
          ...more,
        },
        ME,
      ),
    ).result!;
    ok(await activate(made.plan!.version));
    return made;
  };
  return {
    onboarding,
    plans,
    store,
    save,
    active,
    derive,
    edit,
    activate,
    ownPlan,
    ok,
    later: (days: number) => void (now += days * DAY),
  };
}
type Account = Awaited<ReturnType<typeof account>>;

const items = (plan: Awaited<ReturnType<Account["active"]>>) =>
  plan.sessions.flatMap((s) =>
    s.exercises
      .filter((e) => e.status === "active")
      .map((e) => ({ ...e, session_id: s.session_id })),
  );
const highFindings = (
  validation: { findings?: { code: string; class: string }[] } | null,
) =>
  (validation?.findings ?? []).filter((f) =>
    f.code.startsWith("protect_area_high_load"),
  );
const swap = (plan_item_id: string, new_exercise_id: string) => ({
  type: "replace_plan_exercise",
  plan_item_id,
  new_exercise_id,
});

describe("an area named after the setup", () => {
  it("blocks a newly chosen exercise that loads it highly", async () => {
    const a = await account();
    await a.save({ person: { protect_areas: ["knee"] } });
    const draft = await a.derive();
    const target = items(draft).find((e) => !high(e.exercise_id, "knee"))!;
    const fresh = STARTER_EXERCISES.map((e) => e.exercise_id).find(
      (x) =>
        traitRowOf(x)?.area_load.knee?.level === "high" &&
        traitRowOf(x)?.area_load.knee?.reviewed &&
        !items(draft).some((e) => e.exercise_id === x),
    )!;
    const { plan, validation } = await a.edit(draft, [
      swap(target.plan_item_id, fresh),
    ]);
    expect(highFindings(validation)).toContainEqual(
      expect.objectContaining({
        code: "protect_area_high_load",
        class: "overridable",
        data: expect.objectContaining({ exercise_id: fresh }),
      }),
    );
    const refused = await a.activate(plan!.version);
    expect(refused.error?.code).toBe("PLAN_INVALID");
    // The user's own words still lift it, as everywhere.
    const lifted = await a.edit(plan!.version, [
      {
        type: "set_plan_override",
        code: "protect_area_high_load",
        scope: { session_id: target.session_id },
        user_wording: "Ich will die trotzdem machen",
      },
    ]);
    a.ok(await a.activate(lifted.plan!.version));
  });

  it("keeps the plan editable: what is trained already is only a hint", async () => {
    const a = await account({}, WITH_SQUAT);
    await a.save({ person: { protect_areas: ["knee"] } });
    const loaded = items(await a.active()).filter((e) =>
      high(e.exercise_id, "knee"),
    );
    expect(loaded.length).toBeGreaterThan(0);
    const draft = await a.derive();
    const other = items(draft).find((e) => !high(e.exercise_id, "knee"))!;
    const { plan, validation } = await a.edit(draft, [
      {
        type: "update_plan_exercise_targets",
        plan_item_id: other.plan_item_id,
        targets: { target_sets: 2 },
      },
    ]);
    const found = highFindings(validation);
    expect(found.length).toBeGreaterThan(0);
    expect(found.every((f) => f.class === "hint")).toBe(true);
    a.ok(await a.activate(plan!.version));
    // Taking the loading exercise out works too.
    const next = await a.derive();
    const gone = await a.edit(
      next,
      items(next)
        .filter((e) => high(e.exercise_id, "knee"))
        .map((e) => ({
          type: "remove_plan_exercise",
          plan_item_id: e.plan_item_id,
        })),
    );
    expect(highFindings(gone.validation)).toEqual([]);
    a.ok(await a.activate(gone.plan!.version));
  });

  it("names the loading exercises of the active plan and changes nothing", async () => {
    const a = await account({}, WITH_SQUAT);
    const before = await a.active();
    const state = await a.save({ person: { protect_areas: ["knee"] } });
    const name = items(before).find((e) =>
      high(e.exercise_id, "knee"),
    )!.exercise_name;
    expect(state.spared_areas?.high_load.map((e) => e.name_de)).toContain(name);
    const text = summarize(state);
    expect(text).toContain(name);
    expect(text).toMatch(/dein Knie stark/);
    expect(text).toMatch(/tausch/i);
    expect(text).toMatch(/neu/i);
    expect((await a.active()).plan_version_id).toBe(before.plan_version_id);
    // Nothing to say without a spared area.
    const lifted = await a.save({ person: { protect_areas: [] } });
    expect(lifted.spared_areas).toBeUndefined();
  });

  it("reaches the swap list with the check's areas", async () => {
    const a = await account();
    await a.save({ person: { protect_areas: ["knee"] } });
    const plan = await a.active();
    for (const item of items(plan)) {
      const { alternatives } = await a.onboarding.exerciseAlternatives(
        {
          plan_version_id: plan.plan_version_id,
          plan_item_id: item.plan_item_id,
        },
        ME,
      );
      expect(alternatives.filter((e) => high(e.exercise_id, "knee"))).toEqual(
        [],
      );
    }
  });
});

describe("the watch and mobility", () => {
  it("offers the watch no swap that loads the area named later", async () => {
    const a = await account({}, WITH_SQUAT);
    await a.save({ person: { protect_areas: ["lower_back"] } });
    const data = await a.store.read();
    const offered = (
      spared: Awaited<ReturnType<typeof a.onboarding.sparedToday>>,
    ) => {
      const view = watchPlanView(data, spared);
      return [...new Set(view.planItems.map((i) => i.session_id))].flatMap(
        (session_id) => {
          const { cat, items } = buildSession(view, session_id, "de");
          return items.flatMap((i) => (i.a ?? []).map((n) => cat[n]!.id));
        },
      );
    };
    expect(offered(null).some((x) => high(x, "lower_back"))).toBe(true);
    const now = offered(await a.onboarding.sparedToday(data, ME));
    expect(now.length).toBeGreaterThan(0);
    expect(now.filter((x) => high(x, "lower_back"))).toEqual([]);
  });

  const WITH_MOBILITY: OnboardingProfilePatch["training"] = {
    ...STRENGTH,
    modules: {
      strength: true,
      running: false,
      mobility: true,
      morning_routine: false,
    },
    mobility: {
      wants: true,
      stiff_areas: ["hips"],
      sessions: { per_week: 2, minutes: 30, placement: "own_days" },
      morning: null,
    },
  };
  const mobilityIds = (plan: Awaited<ReturnType<Account["active"]>>) =>
    (plan.mobility_sessions ?? []).flatMap((m) => m.template.exercise_ids);

  it("picks nothing that loads a spared knee, and says it once chosen", async () => {
    const free = await account({}, WITH_MOBILITY);
    expect(
      mobilityIds(await free.active()).some((x) =>
        KNEE_LOADING_MOBILITY.has(x),
      ),
    ).toBe(true);
    const a = await account({ protect_areas: ["knee"] }, WITH_MOBILITY);
    const ids = mobilityIds(await a.active());
    expect(ids.length).toBeGreaterThan(0);
    expect(ids.filter((x) => KNEE_LOADING_MOBILITY.has(x))).toEqual([]);
    // Named only later: the plan stays, the hint comes with the next draft.
    await free.save({ person: { protect_areas: ["knee"] } });
    const draft = await free.derive();
    const { validation } = await free.plans.getPlan(
      { plan_version_id: draft.plan_version_id },
      ME,
    );
    expect(validation!.recommendations).toContainEqual(
      expect.objectContaining({
        code: "MOBILITY_PROTECTED_AREA",
        message: expect.stringContaining("Knie"),
      }),
    );
  });
});

describe("a plan without a scaffold", () => {
  it("gets the names and hints, never a block", async () => {
    const a = await account();
    await a.ownPlan(["deadlift", "leg-press"]);
    const state = await a.save({ person: { protect_areas: ["lower_back"] } });
    expect(state.spared_areas?.high_load).toEqual([
      expect.objectContaining({
        exercise_id: "deadlift",
        areas: ["lower_back"],
      }),
    ]);
    const draft = await a.derive();
    const { plan, validation } = await a.edit(draft, [
      swap(
        items(draft).find((e) => e.exercise_id === "leg-press")!.plan_item_id,
        "barbell-row",
      ),
    ]);
    const said = validation!.recommendations.filter(
      (r) => r.code === "SPARED_AREA_HINT",
    );
    expect(said).toHaveLength(1);
    expect(said[0]!.message).toMatch(/deinen unteren Rücken stark/);
    a.ok(await a.activate(plan!.version));
  });

  it("says that an own exercise cannot be judged, without a block", async () => {
    const a = await account({ protect_areas: ["lower_back"] });
    const made = await a.ownPlan(["leg-press", "custom:mine"], {
      custom_exercises: [{ key: "custom:mine", name_de: "Omas Heber" }],
    });
    const said = made.validation!.recommendations.filter((r) =>
      r.message.includes("Omas Heber"),
    );
    expect(said).toHaveLength(1);
    expect(said[0]!.message).toMatch(/kann Arnold nicht prüfen/);
    expect(
      (await a.onboarding.getOnboardingState({}, ME)).spared_areas?.unknown,
    ).toEqual(["Omas Heber"]);
  });
});

describe("a temporary area", () => {
  const temp = {
    protect_areas_temp: [{ area: "knee" as const, set_local: START }],
  };

  it("lapses in a plan built with it", async () => {
    const a = await account(temp);
    const highIds = (validation: Parameters<typeof highFindings>[0]) =>
      highFindings(validation).filter((f) => f.class === "overridable");
    const tryKnee = async () => {
      const draft = await a.derive();
      const target = items(draft)[0]!;
      const { plan, validation } = await a.edit(draft, [
        swap(target.plan_item_id, "squat"),
      ]);
      return { plan: plan!.version, blocked: highIds(validation).length > 0 };
    };
    a.later(13);
    expect((await tryKnee()).blocked).toBe(true);
    a.later(1);
    const free = await tryKnee();
    expect(free.blocked).toBe(false);
    a.ok(await a.activate(free.plan));
  });

  it("is offered again as a swap once it lapsed", async () => {
    const a = await account(temp);
    const plan = await a.active();
    const offered = async () => {
      const ids = new Set<string>();
      for (const item of items(plan))
        for (const e of (
          await a.onboarding.exerciseAlternatives(
            {
              plan_version_id: plan.plan_version_id,
              plan_item_id: item.plan_item_id,
            },
            ME,
          )
        ).alternatives)
          ids.add(e.exercise_id);
      return [...ids].filter((x) => high(x, "knee"));
    };
    expect(await offered()).toEqual([]);
    a.later(14);
    expect((await offered()).length).toBeGreaterThan(0);
  });

  it("brings the advice to have it checked from day 8 on", async () => {
    const a = await account(temp);
    const notes = async () =>
      (await a.onboarding.getOnboardingState({}, ME)).spared_areas?.notes ?? [];
    a.later(6);
    expect(await notes()).toEqual([]);
    a.later(1);
    expect(await notes()).toEqual([
      expect.stringMatching(/Knie schonst du seit mehr als einer Woche/),
    ]);
    a.later(7);
    expect(await notes()).toEqual([]);
  });
});

describe("an adjustment for a while", () => {
  const range = (from: string, to: string) => ({
    ...id(),
    timezone: "Europe/Berlin",
    kind: "range",
    start_date_local: "2026-12-28",
    end_date_local: "2027-01-10",
    replacements: [{ from_exercise_id: from, to_exercise_id: to }],
  });
  const confirmInput = (view: {
    adjustment: { plan_adjustment_id: string; row_revision: number };
  }) => ({
    ...id(),
    plan_adjustment_id: view.adjustment.plan_adjustment_id,
    expected_row_revision: view.adjustment.row_revision,
  });

  it("says it when made and wants the user's words to be confirmed", async () => {
    const a = await account();
    await a.save({ person: { protect_areas: ["lower_back"] } });
    const from = items(await a.active()).find(
      (e) => !high(e.exercise_id, "lower_back"),
    )!.exercise_id;
    const made = a.ok(
      await a.plans.adjustments.execute(
        "create_plan_adjustment",
        range(from, "deadlift"),
        ME,
      ),
    ).result!.plan_adjustment;
    expect(made.spared_hints?.join(" ")).toMatch(
      /Kreuzheben.*deinen unteren Rücken stark/,
    );
    const refused = await a.plans.adjustments.execute(
      "confirm_plan_adjustment",
      confirmInput(made),
      ME,
    );
    expect(refused.error?.message).toMatch(/deinen unteren Rücken stark/);
    const insisted = a.ok(
      await a.plans.adjustments.execute(
        "create_plan_adjustment",
        {
          ...range(from, "deadlift"),
          spared_area_wording: "Ich will trotzdem Kreuzheben machen",
        },
        ME,
      ),
    ).result!.plan_adjustment;
    a.ok(
      await a.plans.adjustments.execute(
        "confirm_plan_adjustment",
        confirmInput(insisted),
        ME,
      ),
    );
  });

  it("only hints at what the plan has already and over a plan without a scaffold", async () => {
    const a = await account();
    await a.ownPlan(["seated-cable-row", "leg-press"]);
    await a.save({ person: { protect_areas: ["lower_back"] } });
    const made = a.ok(
      await a.plans.adjustments.execute(
        "create_plan_adjustment",
        range("seated-cable-row", "deadlift"),
        ME,
      ),
    ).result!.plan_adjustment;
    expect(made.spared_hints).toHaveLength(1);
    a.ok(
      await a.plans.adjustments.execute(
        "confirm_plan_adjustment",
        confirmInput(made),
        ME,
      ),
    );
  });

  /** Made and confirmed; `more` overrides what `range` gives. */
  const adjust = async (a: Account, more: object) => {
    const made = a.ok(
      await a.plans.adjustments.execute(
        "create_plan_adjustment",
        { ...range("", ""), replacements: undefined, ...more },
        ME,
      ),
    ).result!.plan_adjustment;
    a.ok(
      await a.plans.adjustments.execute(
        "confirm_plan_adjustment",
        confirmInput(made),
        ME,
      ),
    );
    return made;
  };
  const onto = (from: string, to: string) => ({
    replacements: [{ from_exercise_id: from, to_exercise_id: to }],
  });
  /** What the card says before, and the answer after taking a draft over. */
  const takeOver = async (
    a: Account,
    draft: { plan_version_id: string; row_revision: number },
  ) => {
    const compared = await a.plans.compare(
      {
        from_plan_version_id: (await a.active()).plan_version_id,
        to_plan_version_id: draft.plan_version_id,
      },
      ME,
    );
    const done = a.ok(await a.activate(draft)).result!;
    expect(done.activation!.adjustments).toEqual(compared.adjustments);
    return compared.adjustments!;
  };
  /** The plan built anew from today's answers: new session ids. */
  const rebuild = async (a: Account) => {
    const { name, plan_family_id } = await a.active();
    return a.ok(
      await a.plans.execute(
        "create_training_plan",
        { ...id(), name, plan_family_id, sessions: [], picks: [] },
        ME,
      ),
    ).result!.plan!.version;
  };
  const inAdjustment = async (a: Account) => {
    const { adjustments } = await a.plans.adjustments.list({}, true, ME);
    return adjustments
      .filter((v) => v.adjustment.status === "confirmed")
      .flatMap((v) => v.sessions.flatMap((s) => s.exercises))
      .map((e) => e.exercise_id);
  };
  const fewerSets = async (a: Account, not: string) => {
    const draft = await a.derive();
    const other = items(draft).find((e) => e.exercise_id !== not)!;
    return (
      await a.edit(draft, [
        {
          type: "update_plan_exercise_targets",
          plan_item_id: other.plan_item_id,
          targets: { target_sets: 2 },
        },
      ])
    ).plan!.version;
  };

  it("is named with a new report, running or to come, with the way out", async () => {
    for (const [start, days] of [
      [START, /bis So\. 10\.01\./],
      ["2026-12-28", /vom Mo\. 28\.12\. bis So\. 10\.01\./],
    ] as const) {
      const a = await account();
      const from = items(await a.active())[0]!.exercise_id;
      await adjust(a, { ...onto(from, "squat"), start_date_local: start });
      const state = await a.save({
        person: { protect_areas_temp: [{ area: "knee", set_local: START }] },
      });
      expect(state.spared_areas?.high_load).toEqual([]);
      expect(state.spared_areas?.adjustments).toMatchObject([
        {
          running: start === START,
          high_load: [{ exercise_id: "squat", areas: ["knee"] }],
        },
      ]);
      const text = summarize(state);
      expect(text).toMatch(/In der Anpassung .*dein Knie stark/);
      expect(text).toMatch(days);
      expect(text).toMatch(/absagen \(cancel_plan_adjustment/);
    }
  });

  it("is not named for what the active plan has as well", async () => {
    const a = await account({}, WITH_SQUAT);
    await adjust(a, { lighter: true });
    const state = await a.save({ person: { protect_areas: ["knee"] } });
    expect(state.spared_areas?.high_load.length).toBeGreaterThan(0);
    expect(state.spared_areas?.adjustments).toBeUndefined();
  });

  it("carries a swap confirmed earlier and says what it loads", async () => {
    const a = await account();
    const from = items(await a.active()).find(
      (e) => !high(e.exercise_id, "lower_back"),
    )!.exercise_id;
    await adjust(a, onto(from, "deadlift"));
    await a.save({ person: { protect_areas: ["lower_back"] } });
    const [effect] = await takeOver(a, await fewerSets(a, from));
    expect(effect!.outcome).toBe("carried");
    expect(effect!.message).toMatch(/Kreuzheben.*deinen unteren Rücken stark/);
    expect(effect!.message).toMatch(/sag die Anpassung ab/);
    expect(await inAdjustment(a)).toContain("deadlift");
  });

  it("says nothing about load without a spared area", async () => {
    const a = await account();
    const from = items(await a.active())[0]!.exercise_id;
    await adjust(a, onto(from, "squat"));
    const [effect] = await takeOver(a, await fewerSets(a, from));
    expect(effect!.message).not.toMatch(/stark/);
  });

  it("follows a plan built anew around a sore knee when it only saves time", async () => {
    for (const how of [
      { minutes_per_session: 30 },
      { sessions_per_week: 2 },
      { lighter: true },
    ]) {
      const a = await account({}, WITH_SQUAT);
      expect((await a.active()).sessions.length).toBeGreaterThan(1);
      await adjust(a, how);
      expect(await inAdjustment(a)).toContain("squat");
      await a.save({
        person: { protect_areas_temp: [{ area: "knee", set_local: START }] },
      });
      const [effect] = await takeOver(a, await rebuild(a));
      expect(effect!.outcome, JSON.stringify(how)).toBe("carried");
      const now = await inAdjustment(a);
      expect(now.length).toBeGreaterThan(0);
      expect(now.filter((e) => high(e, "knee"))).toEqual([]);
      const plan = items(await a.active()).map((e) => e.exercise_id);
      expect(now.every((e) => plan.includes(e))).toBe(true);
      expect(effect!.message).not.toMatch(/stark/);
    }
  });

  it("names what a copy that stays as it is loads highly", async () => {
    const a = await account({}, WITH_SQUAT);
    const plan = items(await a.active()).map((e) => e.exercise_id);
    const from = plan.find((e) => e !== "squat")!;
    const to = STARTER_EXERCISES.map((e) => e.exercise_id).find(
      (e) =>
        !plan.includes(e) && !high(e, "knee") && traitRowOf(e) !== undefined,
    )!;
    // A month with a swap cannot be worked out again.
    await adjust(a, {
      ...onto(from, to),
      kind: "month",
      start_date_local: undefined,
      end_date_local: undefined,
    });
    expect(await inAdjustment(a)).toContain("squat");
    await a.save({ person: { protect_areas: ["knee"] } });
    const [effect] = await takeOver(a, await rebuild(a));
    expect(effect!.outcome).toBe("unchanged");
    expect(effect!.message).toMatch(/dein Knie stark/);
  });

  it("is worked out again when it was made around an area named later", async () => {
    for (const how of [
      { minutes_per_session: 30 },
      { kind: "month", start_date_local: undefined, end_date_local: undefined },
    ]) {
      const a = await account({}, WITH_SQUAT);
      await a.save({ person: { protect_areas: ["knee"] } });
      await adjust(a, how);
      const [effect] = await takeOver(a, await fewerSets(a, "squat"));
      expect(effect!.outcome, JSON.stringify(how)).toBe("carried");
    }
  });
});
