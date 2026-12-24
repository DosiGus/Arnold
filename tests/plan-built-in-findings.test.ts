/**
 * What the build itself broke stays locked until it is fixed; only what the
 * user changes later is a hint (review of 23.12.2026). And a new build of the
 * same plan keeps the days the user gave single units. Invented data only.
 */
import { describe, expect, it } from "vitest";
import { MOBILITY_EXERCISE_IDS } from "../src/shared/mobility-catalog";
import type {
  PlanEdit,
  PlanValidationResult,
  TrainingPlanVersion,
} from "../src/shared/plan-contract";
import { harness } from "./fixtures/arnold-plan";
import { inputOf, SCAFFOLD_DATASET, scaffoldOf } from "./helpers/plan-scaffold";
import { MIXED, proposedPlan, rid, STRENGTH } from "./helpers/v2-proposal";

type Harness = ReturnType<typeof harness>;
const CODE = "leg_load_above_skeleton";

/** B22 with heavy leg work on a day the week keeps free of it. */
async function broken() {
  const h = harness("empty", { dataset: SCAFFOLD_DATASET });
  const scaffold = scaffoldOf("B22");
  const day = scaffold.template.days.find(
    (d) =>
      d.leg_load !== "heavy" &&
      scaffold.template.sessions.some((s) => s.weekday === d.weekday),
  )!;
  const input = inputOf(scaffold);
  const session = input.built.strength.find(
    (s) => s.preferred_weekday === day.weekday,
  )!;
  const heavy = {
    ...session.exercises[0]!,
    exercise_id: "squat",
    target_sets: 8,
  };
  const response = await h.plans.createFromScaffold({
    ...input,
    built: {
      ...input.built,
      strength: input.built.strength.map((s) =>
        s === session
          ? { ...s, exercises: [heavy, ...s.exercises.slice(1)] }
          : s,
      ),
    },
  });
  expect(response.error).toBeNull();
  const plan = response.result!.plan!.version;
  expect(hard(response.result!.validation!)).toContain(CODE);
  const bad = plan.sessions.find((s) => s.preferred_weekday === day.weekday)!;
  return { h, plan, bad };
}

async function clean() {
  const h = harness("empty", { dataset: SCAFFOLD_DATASET });
  const r = await h.plans.createFromScaffold(inputOf(scaffoldOf("B22")));
  expect(r.result!.validation!.activatable).toBe(true);
  return { h, plan: r.result!.plan!.version };
}

async function edit(h: Harness, v: TrainingPlanVersion, edits: PlanEdit[]) {
  const r = await h.write("update_plan_draft", {
    request_id: rid(),
    plan_version_id: v.plan_version_id,
    expected_row_revision: v.row_revision,
    edits,
  });
  expect(r.error, JSON.stringify(r.error)).toBeNull();
  return { plan: r.result!.plan!.version, validation: r.result!.validation! };
}

const activate = (h: Harness, v: TrainingPlanVersion) =>
  h.write("activate_training_plan", {
    request_id: rid(),
    plan_version_id: v.plan_version_id,
    expected_row_revision: v.row_revision,
    confirmation: {
      plan_version_id: v.plan_version_id,
      row_revision: v.row_revision,
      confirmed: true,
    },
  });

const hard = (v: PlanValidationResult) =>
  v.findings!.filter((f) => f.class === "hard").map((f) => f.code);

const rename = (v: TrainingPlanVersion, session_name = "Neu benannt") =>
  ({
    type: "rename_session",
    session_id: v.sessions[0]!.session_id,
    session_name,
  }) as PlanEdit;
const mobility = {
  type: "add_mobility_session",
  session_name: "Beweglich",
  kind: "session",
  minutes: 15,
  weekdays: [1],
  exercise_ids: MOBILITY_EXERCISE_IDS.slice(0, 5),
} as unknown as PlanEdit;
/** The model writes the same sessions once more. */
const rewrite = (v: TrainingPlanVersion) =>
  ({
    type: "replace_draft_sessions",
    sessions: v.sessions.map((s) => ({
      session_name: s.session_name,
      preferred_weekday: s.preferred_weekday,
      exercises: s.exercises
        .filter((e) => e.status === "active")
        .map((e) => ({
          exercise_id: e.exercise_id,
          target_sets: e.target_sets,
          ...(e.target_seconds
            ? { target_seconds: e.target_seconds }
            : { rep_min: e.rep_min ?? 8, rep_max: e.rep_max ?? 12 }),
        })),
    })),
  }) as unknown as PlanEdit;
const freeDay = (v: TrainingPlanVersion) => {
  const used = [...v.sessions, ...(v.run_sessions ?? [])].map(
    (s) => s.preferred_weekday,
  );
  return [1, 2, 3, 4, 5, 6, 7].find((d) => !used.includes(d))!;
};
const move = (session_id: string, preferred_weekday: number) =>
  ({
    type: "set_session_weekday",
    session_id,
    preferred_weekday,
  }) as PlanEdit;

describe("a plan built against the rules", () => {
  it.each([
    ["renaming", rename],
    ["mobility", () => mobility],
    ["writing the sessions again", rewrite],
  ] as const)("stays locked after %s, twice", async (_name, change) => {
    const { h, plan } = await broken();
    const first = await edit(h, plan, [change(plan)]);
    expect(hard(first.validation)).toContain(CODE);
    const second = await edit(h, first.plan, [rename(first.plan, "Nochmal")]);
    expect(hard(second.validation)).toContain(CODE);
    expect((await activate(h, second.plan)).error?.code).toBe("PLAN_INVALID");
  });

  it("stays locked when the broken session only moves", async () => {
    const { h, plan, bad } = await broken();
    const moved = await edit(h, plan, [move(bad.session_id, freeDay(plan))]);
    expect(hard(moved.validation)).toContain(CODE);
  });

  it("stays locked as a copy", async () => {
    const { h, plan } = await broken();
    const copy = await h.write("create_plan_version", {
      request_id: rid(),
      source_plan_version_id: plan.plan_version_id,
    });
    expect(hard(copy.result!.validation!)).toContain(CODE);
    const version = copy.result!.plan!.version;
    const renamed = await edit(h, version, [rename(version)]);
    expect(hard(renamed.validation)).toContain(CODE);
  });

  it.each([
    ["in its family", {}],
    ["as a plan of its own", { as_new_family: true }],
  ])("stays locked when archived first and then copied %s", async (_n, how) => {
    const { h, plan } = await broken();
    const archived = await h.write("archive_plan_draft", {
      request_id: rid(),
      plan_version_id: plan.plan_version_id,
      expected_row_revision: plan.row_revision,
    });
    expect(archived.error).toBeNull();
    const copy = await h.write("create_plan_version", {
      request_id: rid(),
      source_plan_version_id: plan.plan_version_id,
      ...how,
    });
    if ("as_new_family" in how) {
      expect(copy.error?.code).toBe("PLAN_INVALID");
      return;
    }
    const version = copy.result!.plan!.version;
    expect(hard(copy.result!.validation!)).toContain(CODE);
    expect((await activate(h, version)).error?.code).toBe("PLAN_INVALID");
  });

  it("is not copied into a plan of its own until it is fixed", async () => {
    const { h, plan, bad } = await broken();
    const own = (v: TrainingPlanVersion) =>
      h.write("create_plan_version", {
        request_id: rid(),
        source_plan_version_id: v.plan_version_id,
        as_new_family: true,
      });
    const renamed = await edit(h, plan, [rename(plan)]);
    const before = (await h.store.read()).plans.length;
    const refused = await own(renamed.plan);
    expect(refused.error?.code).toBe("PLAN_INVALID");
    expect(refused.error!.message).toContain("Behebe das zuerst im Entwurf");
    expect(refused.error!.details!.join()).toContain(CODE);
    expect((await h.store.read()).plans.length).toBe(before);
    const heavy = bad.exercises.find((e) => e.exercise_id === "squat")!;
    const fixed = await edit(h, renamed.plan, [
      { type: "remove_plan_exercise", plan_item_id: heavy.plan_item_id },
    ]);
    expect((await own(fixed.plan)).error).toBeNull();
    // A clean plan the user changed, as a draft and active.
    const c = await clean();
    const moved = await edit(c.h, c.plan, [
      move(c.plan.sessions[0]!.session_id, freeDay(c.plan)),
    ]);
    for (const step of ["draft", "active"]) {
      if (step === "active")
        expect((await activate(c.h, moved.plan)).error).toBeNull();
      const copy = await c.h.write("create_plan_version", {
        request_id: rid(),
        source_plan_version_id: moved.plan.plan_version_id,
        as_new_family: true,
      });
      expect(copy.error, step).toBeNull();
    }
  });

  it("is free once it is fixed, and a later move is a hint again", async () => {
    const { h, plan, bad } = await broken();
    const heavy = bad.exercises.find((e) => e.exercise_id === "squat")!;
    const fixed = await edit(h, plan, [
      {
        type: "remove_plan_exercise",
        plan_item_id: heavy.plan_item_id,
      },
    ]);
    expect(hard(fixed.validation)).toEqual([]);
    const moved = await edit(h, fixed.plan, [
      move(fixed.plan.sessions[0]!.session_id, freeDay(plan)),
    ]);
    expect(hard(moved.validation)).toEqual([]);
    expect((await activate(h, moved.plan)).error).toBeNull();
  });
});

describe("a clean plan the user changes", () => {
  it("stays free: moved, renamed, written again, copied from the active plan", async () => {
    const { h, plan } = await clean();
    const moved = await edit(h, plan, [
      move(plan.sessions[0]!.session_id, freeDay(plan)),
    ]);
    expect(moved.validation.activatable).toBe(true);
    const renamed = await edit(h, moved.plan, [rename(moved.plan)]);
    expect(renamed.validation.activatable).toBe(true);
    expect((await activate(h, renamed.plan)).error).toBeNull();

    const copy = await h.write("create_plan_version", {
      request_id: rid(),
      source_plan_version_id: renamed.plan.plan_version_id,
    });
    expect(copy.result!.validation!.activatable).toBe(true);
    const version = copy.result!.plan!.version;
    const again = await edit(h, version, [
      move(version.sessions[1]!.session_id, freeDay(version)),
    ]);
    const last = await edit(h, again.plan, [mobility]);
    expect(last.validation.activatable).toBe(true);
    expect((await activate(h, last.plan)).error).toBeNull();
  });
});

/** Session of the scaffold → its weekday in the plan. */
async function daysBySession(
  read: () => Promise<{ plans: readonly unknown[] }>,
  v: TrainingPlanVersion,
) {
  const row = (await read()).plans.find(
    (p: any) => p.plan_version_id === v.plan_version_id,
  ) as any;
  const { template, bindings } = row.week_scaffold;
  return Object.fromEntries(
    template.sessions.map((s: any) => [
      `${s.session_key} ${s.template}`,
      v.sessions.find((x) => x.session_id === bindings[`s:${s.session_key}`])
        ?.preferred_weekday,
    ]),
  ) as Record<string, number>;
}

describe("a new build keeps the user's days", () => {
  it.each(["B02", "B05", "B22"])(
    "%s: two sessions swapped stay swapped, and the plan can be taken over",
    async (id) => {
      const h = harness("empty", { dataset: SCAFFOLD_DATASET });
      const first = await h.plans.createFromScaffold(inputOf(scaffoldOf(id)));
      const plan = first.result!.plan!.version;
      const planned = await daysBySession(() => h.store.read(), plan);
      const [a, b] = plan.sessions;
      const swapped = await edit(h, plan, [
        move(a!.session_id, b!.preferred_weekday!),
        move(b!.session_id, a!.preferred_weekday!),
      ]);
      const wanted = await daysBySession(() => h.store.read(), swapped.plan);
      expect(wanted).not.toEqual(planned);
      expect((await activate(h, swapped.plan)).error).toBeNull();

      let family = swapped.plan;
      // Twice: the second build reads the first one's days.
      for (const request_id of ["again-1", "again-2"]) {
        const next = await h.plans.createFromScaffold(
          inputOf(scaffoldOf(id), {
            request_id,
            plan_family_id: family.plan_family_id,
          }),
        );
        expect(next.error).toBeNull();
        const version = next.result!.plan!.version;
        expect(await daysBySession(() => h.store.read(), version)).toEqual(
          wanted,
        );
        expect(hard(next.result!.validation!)).toEqual([]);
        // A run after strength is on the day of its session.
        for (const run of version.run_sessions ?? [])
          if (run.after_session_id)
            expect(
              version.sessions.find(
                (s) => s.session_id === run.after_session_id,
              )!.preferred_weekday,
            ).toBe(run.preferred_weekday);
        expect((await activate(h, version)).error).toBeNull();
        family = version;
      }
    },
  );

  it("does not free what the new build broke itself", async () => {
    const { h, plan } = await clean();
    const [a, b] = plan.sessions;
    const swapped = await edit(h, plan, [
      move(a!.session_id, b!.preferred_weekday!),
      move(b!.session_id, a!.preferred_weekday!),
    ]);
    const input = inputOf(scaffoldOf("B22"), {
      request_id: "again",
      plan_family_id: swapped.plan.plan_family_id,
      previous_plan_version_id: swapped.plan.plan_version_id,
    });
    const next = await h.plans.createFromScaffold({
      ...input,
      built: {
        ...input.built,
        strength: input.built.strength.map((s) => ({
          ...s,
          exercises: [
            { ...s.exercises[0]!, exercise_id: "squat", target_sets: 8 },
            ...s.exercises.slice(1),
          ],
        })),
      },
    });
    expect(next.error).toBeNull();
    expect(next.result!.validation!.activatable).toBe(false);
  });

  it("leaves the planner's days where the user changed none or the day is gone", async () => {
    const { h, plan } = await clean();
    const planned = await daysBySession(() => h.store.read(), plan);
    const moved = await edit(h, plan, [
      // No training day of the answers.
      move(plan.sessions[0]!.session_id, freeDay(plan)),
    ]);
    const next = await h.plans.createFromScaffold(
      inputOf(scaffoldOf("B22"), {
        request_id: "again",
        plan_family_id: moved.plan.plan_family_id,
        previous_plan_version_id: moved.plan.plan_version_id,
      }),
    );
    const version = next.result!.plan!.version;
    expect(await daysBySession(() => h.store.read(), version)).toEqual(planned);
    const row = (await h.store.read()).plans.find(
      (p) => p.plan_version_id === version.plan_version_id,
    ) as any;
    expect(row.week_scaffold.built_in_findings).toBeUndefined();
  });

  /** B02: upper Mon, lower Tue, upper Thu, lower Fri. */
  async function afterMoves(moves: [number, number][], id = "B02") {
    const h = harness("empty", { dataset: SCAFFOLD_DATASET });
    const first = await h.plans.createFromScaffold(inputOf(scaffoldOf(id)));
    const plan = first.result!.plan!.version;
    const planned = await daysBySession(() => h.store.read(), plan);
    const moved = await edit(
      h,
      plan,
      moves.map(([i, day]) => move(plan.sessions[i]!.session_id, day)),
    );
    const again = async (over: object) => {
      const next = await h.plans.createFromScaffold(
        inputOf(scaffoldOf(id), {
          request_id: rid(),
          plan_family_id: plan.plan_family_id,
          ...over,
        }),
      );
      expect(next.error).toBeNull();
      const version = next.result!.plan!.version;
      return {
        version,
        days: await daysBySession(() => h.store.read(), version),
        said: next.result!.warnings.join(" "),
        codes: next.result!.validation!.findings!.map((f) => f.code),
      };
    };
    return { h, plan, planned, moved: moved.plan, again };
  }

  it("does not push legs next to legs for a day the user only doubled up", async () => {
    const t = await afterMoves([[0, 5]]);
    const next = await t.again({
      previous_plan_version_id: t.moved.plan_version_id,
    });
    expect(next.days).toEqual(t.planned);
    expect(next.codes).not.toContain("heavy_legs_back_to_back");
    expect(next.said).toMatch(/Nicht übernommen.*Oberkörper am Freitag/);
    expect(next.said).not.toContain("Wie in deinem bisherigen Plan");
  });

  it("tells the card until the draft is edited", async () => {
    const t = await afterMoves([[0, 4]]);
    const { version } = await t.again({
      previous_plan_version_id: t.moved.plan_version_id,
    });
    const told = async () =>
      (
        await t.h.plans.compare({
          from_plan_version_id: t.moved.plan_version_id,
          to_plan_version_id: version.plan_version_id,
        })
      ).kept_days;
    expect(await told()).toEqual([
      "Wie in deinem bisherigen Plan gelegt: Oberkörper am Donnerstag.",
      "Dafür mitverschoben: Oberkörper am Montag.",
    ]);
    await edit(t.h, version, [rename(version)]);
    expect(await told()).toBeUndefined();
  });

  it("says nothing about a session the new week does not have", async () => {
    const t = await afterMoves([[1, 6]]);
    const next = await t.h.plans.createFromScaffold(
      // Full body only: no upper or lower day.
      inputOf(scaffoldOf("B01"), {
        request_id: rid(),
        plan_family_id: t.plan.plan_family_id,
        previous_plan_version_id: t.moved.plan_version_id,
      }),
    );
    expect(next.error).toBeNull();
    expect(next.result!.warnings.join(" ")).not.toContain("Nicht übernommen");
  });

  it("takes a harmless trade and names the session that moved along", async () => {
    const t = await afterMoves([[0, 4]]);
    const next = await t.again({
      previous_plan_version_id: t.moved.plan_version_id,
    });
    expect(Object.values(next.days)).toEqual([4, 2, 1, 5]);
    expect(next.said).toContain("gelegt: Oberkörper am Donnerstag.");
    expect(next.said).toContain("mitverschoben: Oberkörper am Montag.");
    expect(next.said).not.toContain("Nicht übernommen");
  });

  it("reads the active version, a draft only when it is named", async () => {
    const h = harness("empty", { dataset: SCAFFOLD_DATASET });
    const first = await h.plans.createFromScaffold(inputOf(scaffoldOf("B02")));
    const plan = first.result!.plan!.version;
    const planned = await daysBySession(() => h.store.read(), plan);
    expect((await activate(h, plan)).error).toBeNull();
    const copy = await h.write("create_plan_version", {
      request_id: rid(),
      source_plan_version_id: plan.plan_version_id,
    });
    const v = copy.result!.plan!.version;
    const [a, b] = v.sessions;
    const left = await edit(h, v, [
      move(a!.session_id, b!.preferred_weekday!),
      move(b!.session_id, a!.preferred_weekday!),
    ]);
    const build = async (over: object) =>
      (
        await h.plans.createFromScaffold(
          inputOf(scaffoldOf("B02"), {
            request_id: rid(),
            plan_family_id: plan.plan_family_id,
            ...over,
          }),
        )
      ).result!.plan!.version;
    const read = () => h.store.read();
    expect(await daysBySession(read, await build({}))).toEqual(planned);
    expect(
      await daysBySession(
        read,
        await build({ previous_plan_version_id: left.plan.plan_version_id }),
      ),
    ).toEqual(await daysBySession(read, left.plan));
  });

  it.each([
    ["strength", STRENGTH],
    ["strength and running", MIXED],
  ])("in the setup, %s: built again after a swap", async (_name, training) => {
    const c = await proposedPlan(training);
    const read = () => c.runtime.store.read();
    const plan = (await c.state()).plan!;
    const [a, b] = plan.sessions;
    const done = await c.edit([
      move(a!.session_id, b!.preferred_weekday!),
      move(b!.session_id, a!.preferred_weekday!),
    ]);
    expect(done.error).toBeNull();
    const wanted = await daysBySession(read, (await c.state()).plan!);
    const again = await c.service.buildPlanProposal({
      request_id: rid(),
      rebuild: true,
    });
    expect(again.error).toBeNull();
    const next = (await c.state()).plan!;
    expect(next.plan_version_id).not.toBe(plan.plan_version_id);
    expect(await daysBySession(read, next)).toEqual(wanted);
    // Said above the plan, and gone once the user edits it.
    const limits = async () =>
      ((await c.state()).plan_insights?.limits_de ?? []).join(" ");
    expect(await limits()).toContain("Wie in deinem bisherigen Plan gelegt:");
    expect((await c.edit([rename(next)])).error).toBeNull();
    expect(await limits()).not.toContain("bisherigen Plan");
  });
});
