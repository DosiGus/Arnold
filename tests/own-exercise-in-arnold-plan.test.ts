/**
 * An exercise the catalog does not have, from the words of the user to the
 * watch: created with its muscles, put into Arnold's own plan, checked,
 * confirmed, trained and counted. Synthetic data only.
 */
import { afterAll, describe, expect, it } from "vitest";
import { prepareAnalytics } from "../src/analytics/index.js";
import { computeVolume } from "../src/analytics/volume.js";
import { traitsOf } from "../src/analytics/planner/exercise-traits.js";
import { candidatesFor } from "../src/analytics/planner/candidates.js";
import { catalogForPlanner } from "../src/server/plan/planner-profile.js";
import { planAlternatives } from "../src/server/plan/swaps.js";
import { buildSession, watchPlanView } from "../src/server/watch/plan.js";
import {
  asCounted,
  isHoldExercise,
  proposeActivePlan,
  proposeExercise,
} from "../src/server/workout/proposal.js";
import { WorkoutLoggingService } from "../src/server/workout/service.js";
import type { StoredScaffold } from "../src/analytics/planner/types.js";
import { appDatabase, newAccount } from "./fixtures/arnold-db.js";
import { proposedPlan, rid, STRENGTH } from "./helpers/v2-proposal.js";

const LANDMINE = {
  name_de: "Landmine-Rudern einarmig",
  equipment: "Langhantel",
  primary_muscles: ["upper_back" as const, "lats" as const],
  secondary_muscles: ["biceps" as const],
  movement: "row" as const,
  unilateral: true,
};

async function setup() {
  const c = await proposedPlan(STRENGTH, true);
  const data = () => c.runtime.store.read();
  const items = async () => {
    const plan = (await c.state()).plan!;
    return (await data()).planItems.filter(
      (i) =>
        i.plan_version_id === plan.plan_version_id && i.status === "active",
    );
  };
  const create = async (input: Record<string, unknown>) =>
    c.runtime.service.createExercise({ request_id: rid(), ...input } as never);
  return { ...c, data, items, create };
}

describe("an own exercise in Arnold's plan", () => {
  it("goes from its name to the watch", async () => {
    const c = await setup();
    const made = await c.create(LANDMINE);
    expect(made.ok, JSON.stringify(made.error)).toBe(true);
    const own = made.result!.exercise!;
    expect(own).toMatchObject({
      family_key: "row",
      kind: "strength",
      mechanic: "compound",
      primary_muscle: "Rücken",
      primary_muscles: ["upper_back", "lats"],
      default_load_basis: "total",
      default_execution_mode: "unilateral",
      default_implement_count: 1,
    });

    const codes = (
      await c.runtime.plans.validate({
        plan_version_id: (await c.state()).plan!.plan_version_id,
      })
    ).findings!.map((f) => f.code);

    // Into the draft, in place of the catalog's row.
    const before = (await c.items()).find((i) =>
      ["seated-cable-row", "one-arm-row", "barbell-row"].includes(
        i.exercise_id,
      ),
    )!;
    const swapped = await c.edit([
      {
        type: "replace_plan_exercise",
        plan_item_id: before.plan_item_id,
        new_exercise_id: own.exercise_id,
      },
    ]);
    expect(swapped.ok, JSON.stringify(swapped.error)).toBe(true);
    const item = (await c.items()).find(
      (i) => i.exercise_id === own.exercise_id,
    )!;
    expect(item.target_sets).toBe(before.target_sets);
    // Nobody named a weight: unknown, never 0 and never guessed.
    expect(item.target_load_kg ?? null).toBeNull();

    // The check knows its muscles and asks for nothing.
    const plan = (await c.state()).plan!;
    const checked = await c.runtime.plans.validate({
      plan_version_id: plan.plan_version_id,
    });
    expect(checked.rule_mode).toBe("planned");
    expect(checked.findings!.map((f) => f.code)).toEqual(codes);
    expect(JSON.stringify(checked.findings)).not.toContain("unknown_muscle");

    // It gets suggestions like any other exercise.
    const { alternatives } = await c.service.exerciseAlternatives({
      plan_item_id: item.plan_item_id,
    });
    expect(alternatives.length).toBeGreaterThanOrEqual(3);

    const active = await c.runtime.plans.activateTrainingPlan({
      request_id: rid(),
      plan_version_id: plan.plan_version_id,
      expected_row_revision: plan.row_revision,
      confirmation: {
        plan_version_id: plan.plan_version_id,
        row_revision: plan.row_revision,
        confirmed: true,
      },
    } as never);
    expect(active.ok, JSON.stringify(active.error)).toBe(true);

    // The next training names it and says the weight is open.
    const proposal = proposeActivePlan(await c.data()).find((p) =>
      p.exercises.some((e) => e.exercise_id === own.exercise_id),
    )!;
    const shown = proposal.exercises.find(
      (e) => e.exercise_id === own.exercise_id,
    )!;
    expect(shown.missing).toContain("load");

    // The watch has it, with the same three suggestions.
    const session = async () =>
      buildSession(
        watchPlanView((await c.data()) as never),
        item.session_id,
        "de",
      );
    const day = await session();
    const onWatch = day.items.find(
      (i) => day.cat[i.c]!.id === own.exercise_id,
    )!;
    expect(day.cat[onWatch.c]!.n).toBe(LANDMINE.name_de);
    expect(onWatch.a!.map((n) => day.cat[n]!.id)).toEqual(
      planAlternatives(await c.data(), item, {
        limit: 3,
        sameMeasure: true,
      }).map((e) => e.exercise_id),
    );

    // Trained: each side is a set, and the next proposal knows the weight.
    const started = await c.runtime.service.startWorkout({
      request_id: rid(),
      workout_date_local: "2026-12-03",
      timezone: "Europe/Berlin",
      plan_version_id: plan.plan_version_id,
      session_id: item.session_id,
      session_name: item.session_name,
    } as never);
    expect(started.ok, JSON.stringify(started.error)).toBe(true);
    const workout = started.result!.workout!;
    const logged = await c.runtime.service.logWorkoutSets({
      request_id: rid(),
      workout_id: workout.workout_id,
      sets: (["left", "right"] as const).map((side) => ({
        exercise_id: own.exercise_id,
        plan_item_id: item.plan_item_id,
        set_type: "working",
        reps: 10,
        reps_basis: "per_side",
        load_kg: 25,
        load_basis: "total",
        implement_count: 1,
        execution_mode: "unilateral",
        side,
      })),
    } as never);
    expect(logged.ok, JSON.stringify(logged.error)).toBe(true);
    const done = await c.runtime.service.completeWorkout({
      request_id: rid(),
      workout_id: workout.workout_id,
      expected_row_revision: workout.row_revision,
    } as never);
    expect(done.ok, JSON.stringify(done.error)).toBe(true);
    const again = proposeActivePlan(await c.data())
      .flatMap((p) => p.exercises)
      .find((e) => e.exercise_id === own.exercise_id)!;
    expect(again.missing).not.toContain("load");
    expect(again.sets[0]!.load_kg).toBeGreaterThan(0);
    // Its sets count for its muscles.
    const volume = computeVolume(prepareAnalytics(await c.data()));
    expect(JSON.stringify(volume)).toContain(own.exercise_id);
  });

  it("can be named for a place of a new plan", async () => {
    const c = await setup();
    const own = (await c.create(LANDMINE)).result!.exercise!;
    const open = (
      await c.create({ name_de: "Rätselrudern", equipment: "Langhantel" })
    ).result!.exercise!;
    const data = await c.data();
    const slot = (
      data.plans.at(-1)!.week_scaffold as Extract<
        StoredScaffold,
        { kind: "planned" }
      >
    ).template.sessions
      .flatMap((x) => x.slots)
      .find((x) => x.pattern === "pull_horizontal")!;
    const rebuild = (exercise_id: string) =>
      c.runtime.plans.createTrainingPlan({
        request_id: rid(),
        name: "Neuer Plan",
        origin: "ai_proposal",
        sessions: [],
        picks: [{ slot_id: slot.slot_id, exercise_id }],
      } as never);
    const refused = await rebuild(open.exercise_id);
    expect(refused.ok).toBe(false);
    expect(refused.error!.message).toContain("Rätselrudern");
    expect(refused.error!.message).toContain("Welche Muskeln");
    expect((await c.data()).plans).toEqual(data.plans);
    const built = await rebuild(own.exercise_id);
    expect(built.ok, JSON.stringify(built.error)).toBe(true);
    const id = built.result!.plan!.version.plan_version_id;
    expect(
      (await c.data()).planItems.some(
        (i) => i.plan_version_id === id && i.exercise_id === own.exercise_id,
      ),
    ).toBe(true);
  });

  it("asks for the muscles before it goes in, saves nothing, and takes them later", async () => {
    const c = await setup();
    // As older versions made them: no muscles.
    const old = (
      await c.create({
        name_de: "Schlitten schieben",
        family_key: "sled",
        variant_key: "push",
        equipment: "Schlitten",
        primary_muscle: "Beine",
        default_load_basis: "total",
        default_execution_mode: "bilateral_simultaneous",
        default_implement_count: 1,
      })
    ).result!.exercise!;
    expect(old).not.toHaveProperty("primary_muscles");
    const [first] = await c.items();
    const before = await c.data();
    const swap = () =>
      c.edit([
        {
          type: "replace_plan_exercise",
          plan_item_id: first!.plan_item_id,
          new_exercise_id: old.exercise_id,
        },
      ]);
    const refused = await swap();
    expect(refused.ok).toBe(false);
    expect(refused.error!.message).toContain("Welche Muskeln");
    expect(refused.error!.message).toContain("nichts gespeichert");
    expect(await c.data()).toEqual(before);

    // The same name with muscles completes it: same id, measuring unchanged.
    const completed = await c.create({
      name_de: "Schlitten schieben",
      equipment: "Maschine",
      primary_muscles: ["quads", "glutes"],
      movement: "squat",
    });
    expect(completed.ok, JSON.stringify(completed.error)).toBe(true);
    expect(completed.result!.exercise).toMatchObject({
      exercise_id: old.exercise_id,
      equipment: "Schlitten",
      default_load_basis: "total",
      primary_muscles: ["quads", "glutes"],
      family_key: "squat",
      row_revision: 2,
    });
    expect((await swap()).ok).toBe(true);
    // Only once: afterwards it is an exercise like any other.
    const second = await c.create({
      name_de: "Schlitten schieben",
      equipment: "Schlitten",
      primary_muscles: ["chest"],
    });
    expect(second.error?.code).toBe("EXERCISE_MATCH_FOUND");
  });

  it("never comes in by itself, only as a wish", async () => {
    const c = await setup();
    const own = (await c.create(LANDMINE)).result!.exercise!;
    const data = await c.data();
    const plan = data.plans.at(-1)!;
    const scaffold = plan.week_scaffold as Extract<
      StoredScaffold,
      { kind: "planned" }
    >;
    const slot = scaffold.template.sessions
      .flatMap((s) => s.slots)
      .find((s) => s.pattern === "pull_horizontal")!;
    const catalog = catalogForPlanner(data);
    const ids = (preferred_exercise_ids: string[]) =>
      candidatesFor(
        slot as never,
        { ...scaffold.profile, preferred_exercise_ids } as never,
        catalog,
        [],
      ).map((x) => x.exercise_id);
    expect(ids([])).not.toContain(own.exercise_id);
    expect(ids([own.exercise_id])).toContain(own.exercise_id);
  });
});

describe("what create_exercise makes of the words", () => {
  const traits = async (input: Record<string, unknown>) => {
    const c = await setup();
    const made = await c.create(input);
    expect(made.ok, JSON.stringify(made.error)).toBe(true);
    const row = made.result!.exercise!;
    return {
      row,
      t: traitsOf(catalogForPlanner({ exercises: [row] })[0]!),
    };
  };

  it("counts a hold in seconds, also when logged", async () => {
    const c = await setup();
    const own = (
      await c.create({
        name_de: "Hängender L-Sitz",
        equipment: "Klimmzugstange",
        primary_muscles: ["abs"],
        measure: "seconds",
      })
    ).result!.exercise!;
    expect(own.family_key).toBe("hold");
    const t = traitsOf(catalogForPlanner({ exercises: [own] })[0]!);
    expect(t).toMatchObject({ measure: "seconds", pattern: "core" });
    const contradiction = await c.create({
      name_de: "Noch ein Halten",
      equipment: "Körpergewicht",
      movement: "hold",
      measure: "reps",
    });
    expect(contradiction.error?.code).toBe("VALIDATION_ERROR");
  });

  it("no leg load for an upper body exercise, some for a leg curl", async () => {
    const press = await traits({
      name_de: "Landmine-Drücken",
      equipment: "Langhantel",
      primary_muscles: ["shoulders"],
      movement: "press",
    });
    expect(press.t).toMatchObject({
      pattern: "push_vertical",
      leg_damage: "none",
    });
    const curl = await traits({
      name_de: "Beinbeuger mit Gleitern",
      equipment: "Körpergewicht",
      primary_muscles: ["hamstrings"],
      movement: "curl",
    });
    expect(curl.t).toMatchObject({
      pattern: "knee_flexion",
      leg_damage: "medium",
    });
    expect(curl.row.default_load_basis).toBe("bodyweight_only");
  });

  it("counts dumbbells per hand and reads what is needed", async () => {
    const { row } = await traits({
      name_de: "Kreuzheber-Trizepsdrücken",
      equipment: "Kurzhantel, Hantelbank",
      primary_muscles: ["triceps"],
      movement: "extension",
    });
    expect(row).toMatchObject({
      default_load_basis: "per_implement",
      default_implement_count: 2,
    });
    expect(catalogForPlanner({ exercises: [row] })[0]!.needs.sort()).toEqual([
      "bench",
      "dumbbells",
    ]);
  });
});

describe("an older own exercise", () => {
  const old = (over: Record<string, unknown> = {}) => ({
    name_de: "Turm halten",
    name_en: "Tower",
    family_key: "sled",
    variant_key: "old",
    equipment: "Schlitten",
    primary_muscle: "Bauch",
    default_load_basis: "total",
    default_execution_mode: "bilateral_simultaneous",
    default_implement_count: 1,
    ...over,
  });

  it("is completed by its own German name only", async () => {
    const c = await setup();
    const made = (await c.create(old())).result!.exercise!;
    // The new name is the old one's English name: ask, do not merge.
    const crossed = await c.create({
      name_de: "Tower",
      equipment: "Schlitten",
      primary_muscles: ["abs"],
    });
    expect(crossed.error?.code).toBe("EXERCISE_MATCH_FOUND");
    expect(
      (await c.data()).exercises.find(
        (e) => e.exercise_id === made.exercise_id,
      ),
    ).toEqual(made);
  });

  it("says that it stays in repetitions when a hold is asked for", async () => {
    const c = await setup();
    await c.create(old());
    const done = await c.create({
      name_de: "Turm halten",
      equipment: "Schlitten",
      primary_muscles: ["abs"],
      measure: "seconds",
    });
    expect(done.result!.exercise!.family_key).toBe("sled");
    const text = done.result!.warnings.join(" ");
    expect(text).toContain("weiter in Wiederholungen");
    expect(text).toContain("target_seconds");
    expect(text).not.toContain("Bewegung");
  });

  it("with the free text family hold stays in repetitions where they are planned or logged", () => {
    const own = { exercise_id: "own-old", family_key: "hold" };
    expect(isHoldExercise(own, { rep_min: 8, rep_max: 12 })).toBe(false);
    expect(isHoldExercise(own, { target_seconds: 30 })).toBe(true);
    expect(isHoldExercise(own)).toBe(true);
    const logged = { exercise_id: "own-old", status: "active", reps: 10 };
    expect(isHoldExercise(asCounted({ sets: [logged] } as never, own))).toBe(
      false,
    );
    // A catalog hold: repetitions of an old plan mean seconds, as before.
    expect(
      isHoldExercise(
        { exercise_id: "plank", family_key: "hold" },
        { rep_min: 30, rep_max: 45 },
      ),
    ).toBe(true);
  });

  it("proposes the planned repetitions for it", async () => {
    const c = await setup();
    const own = (await c.create(old({ family_key: "hold" }))).result!.exercise!;
    const data = await c.data();
    const shown = proposeExercise(data, own, {
      // The rows come in no order: the first may be done one side at a time.
      ...data.planItems[0]!,
      target_execution_mode: "bilateral_simultaneous",
      exercise_id: own.exercise_id,
      target_sets: 3,
      rep_min: 8,
      rep_max: 12,
      target_seconds: undefined,
    });
    expect(shown.sets).toHaveLength(3);
    expect(shown.sets.every((x) => x.reps >= 8 && !x.duration_s)).toBe(true);
    expect(shown.missing).not.toContain("reps");
  });
});

describe("in the database", () => {
  const db = appDatabase();
  afterAll(() => db.close());

  it("stores and completes an own exercise for its account only", async () => {
    const account = await newAccount(db);
    const service = new WorkoutLoggingService({
      mode: "database",
      trackerId: account.trackerId,
      store: account.store,
      authorization: {
        authorize: async () => ({
          subject: account.userId,
          trackerId: account.trackerId,
          verified: true as const,
          kind: "authenticated" as const,
          permissions: ["write" as const],
        }),
      },
    });
    const first = await service.createExercise({
      request_id: rid(),
      name_de: "Schlitten schieben",
      equipment: "Schlitten",
    });
    expect(first.ok, JSON.stringify(first.error)).toBe(true);
    const id = first.result!.exercise!.exercise_id;
    const input = {
      request_id: rid(),
      name_de: "Schlitten schieben",
      equipment: "Schlitten",
      primary_muscles: ["quads" as const],
      movement: "squat" as const,
    };
    const second = await service.createExercise(input);
    expect(second.ok, JSON.stringify(second.error)).toBe(true);
    expect((await service.createExercise(input)).replayed).toBe(true);
    const row = (await account.store.read()).exercises.find(
      (e) => e.exercise_id === id,
    )!;
    expect(row).toMatchObject({ primary_muscles: ["quads"], row_revision: 2 });
    const other = await newAccount(db);
    expect(
      (await other.store.read()).exercises.some((e) => e.exercise_id === id),
    ).toBe(false);
  });
});
