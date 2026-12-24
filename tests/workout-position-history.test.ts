/**
 * Which plan version and which history a training stands on: a session id
 * after a plan change, the same exercise on two days with different ranges,
 * and a weight or hold time the user changed in the plan. Synthetic data only.
 */
import { describe, expect, it } from "vitest";
import {
  createFixtureLogging,
  workoutFixtureDataset,
} from "../src/server/workout/fixture";
import {
  proposeActivePlan,
  proposeSession,
} from "../src/server/workout/proposal";
import { computeRecap } from "../src/analytics/recap";
import { buildSession } from "../src/server/watch/plan";
import {
  changedTargets,
  countsForPosition,
  positionDistance,
  repsAtNewLoad,
} from "../src/analytics/position-history";
import {
  ArnoldDatasetSchema,
  type ArnoldDataset,
} from "../src/shared/arnold-schema-v1";
import type { WriteResponse } from "../src/shared/workout-contract";

const TZ = "Europe/Berlin";
const base = workoutFixtureDataset();
type Item = ArnoldDataset["planItems"][number];
type Plan = ArnoldDataset["plans"][number];

const item = (
  plan: string,
  session: string,
  targets: Partial<Item> = {},
): Item => ({
  ...base.planItems[0]!,
  plan_item_id: `${plan}-${session}-${targets.exercise_id ?? "fixture-bench"}`,
  plan_version_id: plan,
  session_id: session,
  session_name: session,
  session_order: session === "mo" ? 1 : 2,
  exercise_order: 1,
  ...targets,
});
const plan = (
  id: string,
  no: number,
  activated: string,
  retired: string | null = null,
): Plan => ({
  ...base.plans[0]!,
  plan_version_id: id,
  version_no: no,
  status: retired ? "archived" : "active",
  created_at_utc: activated,
  updated_at_utc: retired ?? activated,
  activated_at_utc: activated,
  retired_at_utc: retired,
});
const make = (
  plans: Plan[],
  planItems: Item[],
  more: Partial<ArnoldDataset> = {},
) =>
  ArnoldDatasetSchema.parse({
    ...base,
    plans,
    planItems,
    ...more,
  });

const V1 = plan("v1", 1, "2026-09-01T08:00:00Z");
const V1_OLD = plan("v1", 1, "2026-09-01T08:00:00Z", "2026-10-15T08:00:00Z");
const V2 = plan("v2", 2, "2026-10-15T08:00:00Z");

const ok = (response: WriteResponse) => {
  expect(response.error, response.error?.message).toBeNull();
  return response.result!;
};
const log = async (
  r: ReturnType<typeof createFixtureLogging>,
  date: string,
  input: Record<string, unknown>,
) =>
  ok(
    await r.service.execute("log_workout", {
      request_id: crypto.randomUUID(),
      workout_date_local: date,
      timezone: TZ,
      ...input,
    }),
  );
const at = (itemId: string, load: number, ...reps: number[]) => ({
  plan_item_id: itemId,
  sets: reps.map((n) => ({ reps: n, load_kg: load })),
});
/** The same data with a second plan version in force. */
const changed = (
  data: ArnoldDataset,
  items: Item[],
  plans: Plan[] = [V1_OLD, V2],
) =>
  createFixtureLogging(
    ArnoldDatasetSchema.parse({
      ...data,
      plans,
      planItems: [...data.planItems, ...items],
    }),
  );
const bench = (data: ArnoldDataset, session: string) =>
  proposeActivePlan(data)
    .find((p) => p.session_id === session)!
    .exercises.find((e) => e.exercise_id === "fixture-bench")!;
const values = (e: { sets: { reps: number; load_kg: number | null }[] }) =>
  e.sets.map((s) => [s.reps, s.load_kg]);

describe("log_workout with a session id after a plan change", () => {
  const load = { target_load_kg: 40 };
  const row = {
    exercise_id: "fixture-pullup",
    exercise_order: 2,
    target_load_basis: "bodyweight_only" as const,
  };
  const data = (plans = [V1_OLD, V2], more: Partial<ArnoldDataset> = {}) =>
    make(
      plans,
      [
        item("v1", "mo", load),
        item("v2", "mo", { ...load, ...row, target_load_kg: null }),
      ],
      more,
    );
  const exercises = (result: { sets: { exercise_id: string }[] }) => [
    ...new Set(result.sets.map((s) => s.exercise_id)),
  ];

  it("saves the plan in force on the day, not the oldest version", async () => {
    const saved = await log(createFixtureLogging(data()), "2026-10-20", {
      session_id: "mo",
    });
    expect(saved.workout!.plan_version_id).toBe("v2");
    expect(exercises(saved)).toEqual(["fixture-pullup"]);
  });

  it("a day before the change belongs to the version of that day", async () => {
    const saved = await log(createFixtureLogging(data()), "2026-10-10", {
      session_id: "mo",
    });
    expect(saved.workout!.plan_version_id).toBe("v1");
    expect(exercises(saved)).toEqual(["fixture-bench"]);
  });

  it("positions of today's plan name it, also for a day before the change", async () => {
    const saved = await log(createFixtureLogging(data()), "2026-10-10", {
      session_id: "mo",
      exercises: [{ plan_item_id: "v2-mo-fixture-pullup", reps: 7 }],
    });
    expect(saved.workout!.plan_version_id).toBe("v2");
  });

  it("a day before every version takes the newest one", async () => {
    const saved = await log(createFixtureLogging(data()), "2026-08-10", {
      session_id: "mo",
    });
    expect(saved.workout!.plan_version_id).toBe("v2");
  });

  it("a session the plan no longer has falls back to its last version", async () => {
    const V0 = plan("v0", 1, "2026-08-01T08:00:00Z", "2026-09-01T08:00:00Z");
    const r = createFixtureLogging(
      make(
        [V0, { ...V1_OLD, version_no: 2 }, { ...V2, version_no: 3 }],
        [
          item("v0", "sa", { target_load_kg: 30 }),
          item("v1", "sa", load),
          item("v2", "mo", load),
        ],
      ),
    );
    const saved = await log(r, "2026-10-20", { session_id: "sa" });
    expect(saved.workout!.plan_version_id).toBe("v1");
  });

  it("an adjustment for a while counts on its days only", async () => {
    const temp: Plan = {
      ...V2,
      plan_version_id: "temp",
      plan_family_id: "temp-family",
      version_no: 1,
      status: "temporary",
      activated_at_utc: null,
    };
    const adjustment = {
      plan_adjustment_id: "adj",
      plan_version_id: "temp",
      base_plan_version_id: "v2",
      kind: "range",
      start_date_local: "2026-10-19",
      end_date_local: "2026-10-21",
      timezone: TZ,
      minutes_per_session: 20,
      sessions_per_week: null,
      reason: null,
      status: "confirmed",
      confirmed_at_utc: "2026-10-18T08:00:00Z",
      cancelled_at_utc: null,
      created_at_utc: "2026-10-18T08:00:00Z",
      updated_at_utc: "2026-10-18T08:00:00Z",
      row_revision: 1,
    } as NonNullable<ArnoldDataset["planAdjustments"]>[number];
    const all = make(
      [V1_OLD, V2, temp],
      [
        item("v1", "mo", load),
        item("v2", "mo", load),
        item("v2", "sa", load),
        item("temp", "mo", { ...load, target_sets: 1 }),
      ],
      { planAdjustments: [adjustment] },
    );
    const on = async (date: string, session_id: string) =>
      (await log(createFixtureLogging(all), date, { session_id })).workout!
        .plan_version_id;
    expect(await on("2026-10-20", "mo")).toBe("temp");
    expect(await on("2026-10-22", "mo")).toBe("v2");
    // Not part of the adjustment: the plan below it.
    expect(await on("2026-10-20", "sa")).toBe("v2");
  });

  it("an edited training stays with the version it was done under", async () => {
    const r = createFixtureLogging(data());
    const first = await log(r, "2026-10-20", {
      plan_version_id: "v1",
      session_id: "mo",
    });
    const second = await log(r, "2026-10-20", {
      session_id: "mo",
      replaces_workout_id: first.workout!.workout_id,
      expected_row_revision: 1,
      exercises: [at("v1-mo-fixture-bench", 42.5, 8, 8, 8)],
    });
    expect(second.workout!.plan_version_id).toBe("v1");
  });

  it("a cardio session takes the version of the day too", async () => {
    const cardio = (version: string) => ({
      plan_cardio_session_id: `c-${version}`,
      plan_version_id: version,
      session_id: "rad",
      session_order: 3,
      session_name: "Rad",
      minutes: 30,
      intensity: "easy",
      modality: "bike",
      status: "active",
      row_revision: 1,
    });
    const r = createFixtureLogging(
      data([V1_OLD, V2], {
        planCardioSessions: [
          cardio("v1"),
          cardio("v2"),
        ] as unknown as ArnoldDataset["planCardioSessions"],
      }),
    );
    const saved = await log(r, "2026-10-20", {
      kind: "cardio",
      session_id: "rad",
      minutes: 30,
    });
    expect(saved.workout!.plan_version_id).toBe("v2");
  });
});

describe("the same exercise on a heavy and a light day", () => {
  const heavy = { rep_min: 5, rep_max: 6, target_sets: 4 };
  const light = { rep_min: 12, rep_max: 15, target_sets: 3 };
  const week = (version: string, more: Partial<Item> = {}) => [
    item(version, "mo", { ...heavy, ...more }),
    item(version, "sa", { ...light, ...more }),
  ];
  const mo = "v1-mo-fixture-bench";
  const sa = "v1-sa-fixture-bench";
  async function trained() {
    const r = createFixtureLogging(make([V1], week("v1")));
    await log(r, "2026-10-05", {
      session_id: "mo",
      exercises: [at(mo, 110, 6, 6, 6, 6)],
    });
    await log(r, "2026-10-10", {
      session_id: "sa",
      exercises: [at(sa, 80, 13, 13, 12)],
    });
    return r;
  }

  it("each day goes on from its own weight", async () => {
    const data = await (await trained()).store.read();
    expect(values(bench(data, "mo"))[0]).toEqual([5, 112.5]);
    expect(values(bench(data, "sa"))).toEqual([
      [14, 80],
      [14, 80],
      [13, 80],
    ]);
  });

  it("saves what it proposed, with and without last time's values", async () => {
    const r = await trained();
    const as = await log(r, "2026-10-12", { session_id: "mo" });
    expect(as.sets.map((s) => s.load_kg)).toEqual([112.5, 112.5, 112.5, 112.5]);
    const same = await log(r, "2026-10-17", {
      session_id: "sa",
      same_as_last_time: true,
    });
    expect(same.sets.map((s) => [s.reps, s.load_kg])).toEqual([
      [13, 80],
      [13, 80],
      [12, 80],
    ]);
  });

  it("holds across a new version, and across a rebuilt plan with new sessions", async () => {
    const data = await (await trained()).store.read();
    const next = await changed(data, week("v2")).store.read();
    expect(values(bench(next, "mo"))[0]).toEqual([5, 112.5]);
    expect(values(bench(next, "sa"))[0]).toEqual([14, 80]);
    const rebuilt = await changed(data, [
      item("v2", "a", { ...light, rep_min: 10 }),
      item("v2", "b", { ...heavy, rep_min: 4 }),
    ]).store.read();
    expect(bench(rebuilt, "a").sets[0]!.load_kg).toBe(80);
    expect(bench(rebuilt, "b").sets[0]!.load_kg).toBe(112.5);
  });

  it("one day left, or an adjustment with one day, keeps its own history", async () => {
    const data = await (await trained()).store.read();
    const single = await changed(data, [item("v2", "mo", heavy)]).store.read();
    expect(values(bench(single, "mo"))[0]).toEqual([5, 112.5]);
    const adjusted = {
      ...data,
      planItems: [...data.planItems, item("temp", "mo", heavy)],
      planAdjustments: [
        { plan_version_id: "temp", base_plan_version_id: "v1" },
      ] as unknown as ArnoldDataset["planAdjustments"],
    };
    expect(
      values(proposeSession(adjusted, "temp", "mo")!.exercises[0]!)[0],
    ).toEqual([5, 112.5]);
  });

  it("without own history: the plan's weight, else what reached the range, else asked", async () => {
    const start = async (more: Partial<Item>, load: number, reps: number) => {
      const r = createFixtureLogging(make([V1], week("v1", more)));
      const day = reps > 6 ? "sa" : "mo";
      await log(r, "2026-10-05", {
        session_id: day,
        exercises: [at(day === "sa" ? sa : mo, load, reps, reps, reps)],
      });
      return r.store.read();
    };
    const planned = bench(await start({ target_load_kg: 70 }, 110, 6), "sa");
    expect(planned.source).toBe("plan");
    expect(planned.sets[0]!.load_kg).toBe(70);
    // 80 kg for 13 is surely enough for 5: a real weight, on the light side.
    expect(bench(await start({}, 80, 13), "mo").sets[0]!.load_kg).toBe(80);
    // 110 kg for 6 says nothing certain about 12 to 15.
    expect(bench(await start({}, 110, 6), "sa").missing).toEqual(["load"]);
  });

  it("converts a named lift with the start weight table", async () => {
    const data = make([V1], week("v1", { exercise_id: "squat" }), {
      exercises: [
        ...base.exercises,
        { ...base.exercises[0]!, exercise_id: "squat", name_de: "Kniebeuge" },
      ],
    });
    const r = createFixtureLogging(data);
    await log(r, "2026-10-05", {
      session_id: "mo",
      exercises: [at("v1-mo-squat", 110, 6, 6, 6, 6)],
    });
    const squat = proposeActivePlan(await r.store.read())[1]!.exercises[0]!;
    expect(squat.missing).toEqual([]);
    expect(squat.sets[0]!.load_kg).toBeGreaterThan(70);
    expect(squat.sets[0]!.load_kg).toBeLessThan(90);
  });

  it("two days with the same range share one history as before", async () => {
    const same = { rep_min: 8, rep_max: 12 };
    const r = createFixtureLogging(
      make([V1], [item("v1", "mo", same), item("v1", "sa", same)]),
    );
    await log(r, "2026-10-05", {
      session_id: "mo",
      exercises: [at(mo, 60, 12, 12, 12)],
    });
    expect(values(bench(await r.store.read(), "sa"))[0]).toEqual([8, 62.5]);
  });

  it("the recap and the watch speak about the day's own weight", async () => {
    const r = await trained();
    const data = await r.store.read();
    const home = {
      records: [],
      streak: { weekly_goal: null, weeks: [] },
    } as unknown as Parameters<typeof computeRecap>[1];
    const core = computeRecap(
      data,
      home,
      proposeActivePlan(data),
      "2026-10-10",
    )!;
    expect(core.next_session_id).toBe("sa");
    expect(core.suggestion).toMatchObject({ next_load_kg: 80, next_reps: 14 });
    const heavyDay = JSON.stringify(buildSession(data, "mo", "de").items);
    expect(heavyDay).toContain("110");
    expect(heavyDay).not.toContain("80");
  });
});

describe("a weight or hold time the user changed in the plan", () => {
  const mo = "v1-mo-fixture-bench";
  async function trained(target: number | null = 40, reps = [9, 9, 9]) {
    const r = createFixtureLogging(
      make([V1], [item("v1", "mo", { target_load_kg: target })]),
    );
    await log(r, "2026-10-10", {
      session_id: "mo",
      exercises: [at(mo, 40, ...reps)],
    });
    return r.store.read();
  }

  it("applies the next time, then the progression goes on", async () => {
    const r = changed(await trained(), [
      item("v2", "mo", { target_load_kg: 45 }),
    ]);
    expect(values(bench(await r.store.read(), "mo"))).toEqual([
      [8, 45],
      [8, 45],
      [8, 45],
    ]);
    const saved = await log(r, "2026-10-20", { session_id: "mo" });
    expect(saved.sets.map((s) => s.load_kg)).toEqual([45, 45, 45]);
    const after = bench(await r.store.read(), "mo");
    expect(after.source).toBe("progression");
    expect(values(after)[0]).toEqual([9, 45]);
  });

  it("a lighter weight keeps the repetitions; last time's values stay on request", async () => {
    const r = changed(await trained(), [
      item("v2", "mo", { target_load_kg: 35 }),
    ]);
    expect(values(bench(await r.store.read(), "mo"))[0]).toEqual([9, 35]);
    const same = await log(r, "2026-10-20", {
      session_id: "mo",
      same_as_last_time: true,
    });
    expect(same.sets[0]!.load_kg).toBe(40);
  });

  it("survives another version that only copies it", async () => {
    const r = changed(
      await trained(),
      [
        item("v2", "mo", { target_load_kg: 45 }),
        item("v3", "mo", { target_load_kg: 45 }),
      ],
      [
        V1_OLD,
        plan("v2", 2, "2026-10-15T08:00:00Z", "2026-10-16T08:00:00Z"),
        plan("v3", 3, "2026-10-16T08:00:00Z"),
      ],
    );
    expect(bench(await r.store.read(), "mo").sets[0]!.load_kg).toBe(45);
  });

  it("a copied weight never overrides the history", async () => {
    const r = changed(await trained(30), [
      item("v2", "mo", { target_load_kg: 30 }),
    ]);
    expect(values(bench(await r.store.read(), "mo"))[0]).toEqual([10, 40]);
  });

  it("a weight on an open position counts only where Arnold cannot have filled it", async () => {
    const load = async (target: number, reps?: number[]) => {
      const r = changed(await trained(null, reps), [
        item("v2", "mo", { target_load_kg: target }),
      ]);
      return bench(await r.store.read(), "mo").sets[0]!.load_kg;
    };
    expect(await load(45)).toBe(45);
    // The weight of the history itself, and a possible estimate.
    expect(await load(40)).toBe(40);
    expect(await load(55, [6, 6, 6])).toBe(40);
  });

  it("a rebuilt plan with new sessions is no change by the user", async () => {
    const r = changed(await trained(), [
      item("v2", "neu", { target_load_kg: 55 }),
    ]);
    expect(bench(await r.store.read(), "neu").sets[0]!.load_kg).toBe(40);
  });

  it("two days with the same range take the new weight once", async () => {
    const r = changed(await trained(), [
      item("v1", "sa", { target_load_kg: 40 }),
      item("v2", "mo", { target_load_kg: 45 }),
      item("v2", "sa", { target_load_kg: 45 }),
    ]);
    await log(r, "2026-10-19", {
      session_id: "mo",
      exercises: [at("v2-mo-fixture-bench", 47.5, 9, 9, 9)],
    });
    expect(values(bench(await r.store.read(), "sa"))[0]).toEqual([10, 47.5]);
  });

  it("a new hold time applies the next time", async () => {
    const hold = (seconds: number) => ({
      exercise_id: "fixture-pullup",
      rep_min: null,
      rep_max: null,
      target_seconds: seconds,
      target_load_basis: "bodyweight_only" as const,
    });
    const first = createFixtureLogging(
      make([V1], [item("v1", "mo", hold(30))]),
    );
    await log(first, "2026-10-10", {
      session_id: "mo",
      exercises: [{ plan_item_id: "v1-mo-fixture-pullup", duration_s: 35 }],
    });
    const seconds = async (r: typeof first) =>
      proposeActivePlan(await r.store.read())[0]!.exercises[0]!.sets[0]!
        .duration_s;
    expect(await seconds(first)).toBe(35);
    const r = changed(await first.store.read(), [item("v2", "mo", hold(45))]);
    expect(await seconds(r)).toBe(45);
    await log(r, "2026-10-20", {
      session_id: "mo",
      exercises: [{ plan_item_id: "v2-mo-fixture-pullup", duration_s: 40 }],
    });
    expect(await seconds(r)).toBe(40);
  });
});

describe("position history rules", () => {
  const p = (session_id: string | null, lo: number | null, hi = lo) => ({
    session_id,
    rep_min: lo,
    rep_max: hi,
  });
  it("prefers the range over the session, and the session among overlaps", () => {
    const done = p("a", 5, 6);
    expect(positionDistance(done, p("b", 5, 6))).toBe(0);
    expect(positionDistance(done, p("b", 6, 8))).toBeLessThan(
      positionDistance(done, p("a", 12, 15)),
    );
    expect(positionDistance(done, p("a", 6, 8))).toBeLessThan(
      positionDistance(done, p("b", 6, 8)),
    );
    expect(positionDistance(p("a", null), p("b", null))).toBe(0);
  });
  it("a single position takes every history", () => {
    expect(countsForPosition(p("a", 5, 6), p("z", 20, 30), [], [])).toBe(true);
  });
  it("starts a harder weight at the bottom of the range", () => {
    const range = { rep_min: 8, rep_max: 12, last_reps: 14 };
    expect(repsAtNewLoad({ ...range, harder: true })).toBe(8);
    expect(repsAtNewLoad({ ...range, harder: false })).toBe(12);
    expect(
      repsAtNewLoad({
        rep_min: null,
        rep_max: null,
        last_reps: 9,
        harder: true,
      }),
    ).toBe(9);
  });
  it("an opened weight is no change", () => {
    expect(
      changedTargets({ target_load_kg: null }, { target_load_kg: 40 }, () => 1),
    ).toEqual({});
  });
});
