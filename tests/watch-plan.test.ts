/**
 * GAR-B2-04: the plan for the watch in parts (07 D-22). The builders are
 * checked against proposeSession on synthetic data with real UUID lengths and
 * German names; the routes against a real watch token on the test Postgres.
 */
import { afterAll, afterEach, describe, expect, it } from "vitest";
import express from "express";
import type { Server } from "node:http";
import { createHash, randomUUID } from "node:crypto";
import { catalogForPlanner } from "../src/server/plan/planner-profile.js";
import { planAlternatives } from "../src/server/plan/swaps.js";
import { catalogRow } from "../src/server/account/catalog.js";
import { STARTER_EXERCISES } from "../src/shared/exercise-starter-catalog.js";
import { readFileSync } from "node:fs";
import {
  ArnoldDatasetSchema,
  type ArnoldDataset,
  type ArnoldExercise,
  type ArnoldLoadBasis,
} from "../src/shared/arnold-schema-v1.js";
import { formatLoad } from "../src/shared/arnold-format.js";
import { WATCH_PLAN_BUDGET_BYTES } from "../src/shared/watch-contract.js";
import { demoHistoryDataset } from "../src/server/plan/demo-history.js";
import { proposeActivePlan } from "../src/server/workout/proposal.js";
import { weightStep } from "../src/analytics/progression.js";
import { estimateSessionTime } from "../src/analytics/planner/session-time.js";
import { traitsOf } from "../src/analytics/planner/exercise-traits.js";
import { WARMUP_BASE_MIN } from "../src/analytics/planner/constants.js";
import { workoutFixtureDataset } from "../src/server/workout/fixture.js";
import {
  WatchPlanDirectorySchema,
  WatchPlanSessionSchema,
} from "../src/shared/watch-contract.js";
import { nextSession } from "../src/analytics/home.js";
import { prepareAnalyticsInput } from "../src/analytics/eligibility.js";
import {
  DEFAULT_REST_S,
  buildDirectory,
  buildRecent,
  buildSession,
  etagOf,
  planMark,
  planRoutes,
  watchPlanView,
} from "../src/server/watch/plan.js";
import { LOAD_SUFFIX } from "../src/server/watch/i18n.js";
import { mountWatchApi } from "../src/server/watch/router.js";
import type { DatabaseArnoldRuntime } from "../src/server/db/runtime.js";
import {
  hashWatchToken,
  newWatchToken,
} from "../src/server/auth/watch-token.js";
import { PostgresIdentityRepository } from "../src/server/db/identity.js";
import { appDatabase, newAccount } from "./fixtures/arnold-db.js";

const TODAY = "2026-11-09";
const bytes = (value: unknown) =>
  Buffer.byteLength(JSON.stringify(value), "utf8");
const ts = "2026-01-01T00:00:00Z";
const technical = {
  created_at_utc: ts,
  updated_at_utc: ts,
  row_revision: 1,
};

/** Decodes [count, reps, load_g, side?] back into single sets. */
function decode(runs: readonly unknown[][]) {
  return runs.flatMap(([count, reps, load, side]) =>
    Array.from({ length: count as number }, () => ({
      reps,
      load_kg: load === null ? null : (load as number) / 1000,
      side: (side as string | undefined) ?? "both",
    })),
  );
}

interface Shape {
  days: number;
  perDay: number;
  alternatives: number;
  /** Five different working sets last time, without a rep range. */
  varied: boolean;
  text?: string;
}

/** A complete, valid dataset with UUID ids and German names. */
function syntheticDataset(shape: Shape): ArnoldDataset {
  const base = demoHistoryDataset(TODAY);
  const plan = `plv_${randomUUID()}`;
  const exercises: ArnoldExercise[] = [];
  const planItems: ArnoldDataset["planItems"][number][] = [];
  const workouts: ArnoldDataset["workouts"][number][] = [];
  const sets: ArnoldDataset["sets"][number][] = [];
  const names = [
    "Kurzhantel-Schrägbankdrücken",
    "Überzüge am Kabelzug",
    "Rumänisches Kreuzheben",
    "Bulgarische Kniebeuge",
    "Seitheben am Kabelzug",
    "Klimmzüge mit Zusatzgewicht",
    "Rudern am Kabelzug (eng)",
    "Beinbeuger sitzend",
  ];
  const exercise = (name: string, muscle: string, family: string) => {
    const row: ArnoldExercise = {
      exercise_id: `exc_${randomUUID()}`,
      name_de: name,
      name_en: null,
      family_key: family,
      variant_key: randomUUID().slice(0, 8),
      equipment: "Kurzhantel",
      primary_muscle: muscle,
      default_load_basis: "total",
      default_execution_mode: "bilateral_simultaneous",
      default_implement_count: 1,
      status: "active",
      ...technical,
    };
    exercises.push(row);
    return row;
  };
  const history = (exerciseId: string, name: string, workoutId: string) => {
    const values = shape.varied
      ? [
          [8, 60],
          [8, 62.5],
          [7, 60],
          [6, 57.5],
          [6, 55],
        ]
      : [
          [8, 60],
          [8, 60],
          [8, 60],
          [8, 60],
        ];
    values.forEach(([reps, load], i) =>
      sets.push({
        set_id: `set_${randomUUID()}`,
        workout_id: workoutId,
        exercise_id: exerciseId,
        plan_item_id: null,
        exercise_name_snapshot: name,
        exercise_order: 1,
        set_number: i + 1,
        set_type: "working",
        reps: reps!,
        reps_basis: "total",
        load_kg: load!,
        load_basis: "total",
        implement_count: 1,
        execution_mode: "bilateral_simultaneous",
        side: "both",
        rpe: null,
        rir: null,
        notes: null,
        status: "active",
        source: "chat",
        ...technical,
      }),
    );
  };
  const workoutId = `wko_${randomUUID()}`;
  workouts.push({
    workout_id: workoutId,
    workout_date_local: "2026-11-02",
    timezone: "Europe/Berlin",
    started_at_utc: null,
    ended_at_utc: null,
    plan_version_id: null,
    session_id: null,
    session_name_snapshot: "Vorher",
    status: "completed",
    source: "chat",
    notes: null,
    ...technical,
  });
  for (let day = 0; day < shape.days; day++) {
    const session = `s_${randomUUID()}`;
    for (let n = 0; n < shape.perDay; n++) {
      const muscle = `Muskel ${day}-${n}`,
        family = `familie-${day}-${n}`;
      const main = exercise(names[n % names.length]!, muscle, family);
      history(main.exercise_id, main.name_de, workoutId);
      for (let a = 0; a < shape.alternatives; a++) {
        const alt = exercise(
          `${names[(n + a + 1) % names.length]!}`,
          muscle,
          family,
        );
        if (shape.varied) history(alt.exercise_id, alt.name_de, workoutId);
      }
      planItems.push({
        plan_item_id: `pli_${randomUUID()}`,
        plan_version_id: plan,
        session_id: session,
        session_order: day + 1,
        session_name: `Oberkörper Ä${day + 1}`,
        exercise_id: main.exercise_id,
        exercise_order: n + 1,
        target_sets: shape.varied ? 5 : 4,
        rep_min: shape.varied ? null : 6,
        rep_max: shape.varied ? null : 10,
        target_load_kg: null,
        target_load_basis: null,
        target_execution_mode: null,
        target_implement_count: null,
        rest_seconds: n === 0 ? null : 90,
        notes: shape.text ?? null,
        status: "active",
        row_revision: 1,
      });
    }
  }
  return ArnoldDatasetSchema.parse({
    ...base,
    exercises,
    plans: [
      {
        ...base.plans.find((p) => p.status === "active")!,
        plan_version_id: plan,
        plan_family_id: `plf_${randomUUID()}`,
        version_no: 1,
      },
    ],
    planItems,
    workouts,
    sets,
    goals: [],
    bodyWeights: [],
  });
}

describe("watch plan builders (GAR-B2-04)", () => {
  it("delivers each day exactly as proposeSession proposes it", () => {
    const data = demoHistoryDataset(TODAY);
    const proposals = proposeActivePlan(data);
    expect(proposals.length).toBeGreaterThan(0);
    for (const proposal of proposals) {
      const day = buildSession(data, proposal.session_id, "de");
      expect(day.items.map((i) => i.id)).toEqual(
        proposal.exercises.map((e) => e.plan_item_id),
      );
      day.items.forEach((item, i) => {
        const expected = proposal.exercises[i]!;
        const entry = day.cat[item.c]!;
        const planItem = data.planItems.find(
          (p) => p.plan_item_id === item.id,
        )!;
        expect(entry.id).toBe(expected.exercise_id);
        expect(decode(entry.s as unknown[][])).toEqual(
          expected.sets.map((s) => ({
            reps: expected.missing.includes("reps") ? null : s.reps,
            load_kg: s.load_kg,
            side: s.side,
          })),
        );
        const exercise = data.exercises.find(
          (e) => e.exercise_id === expected.exercise_id,
        )!;
        expect(entry.g).toBe(
          Math.round(
            weightStep(exercise.equipment, expected.conventions.load_basis) *
              1000,
          ),
        );
        expect(item.r).toBe(planItem.rest_seconds ?? DEFAULT_REST_S);
        expect((item.a ?? []).length).toBeLessThanOrEqual(3);
        for (const run of entry.s) expect(run[3]).not.toBe("both");
      });
    }
  });

  it("keeps unknown values unknown, never 0, and the rest default at 120 s", () => {
    const data = structuredClone(demoHistoryDataset(TODAY)) as ArnoldDataset;
    const item = data.planItems.find(
      (i) =>
        data.plans.find((p) => p.status === "active")!.plan_version_id ===
        i.plan_version_id,
    )!;
    // A new exercise without history and without a target weight.
    const fresh: ArnoldExercise = {
      ...data.exercises.find((e) => e.exercise_id === item.exercise_id)!,
      exercise_id: "watch-fresh-exercise",
      name_de: "Neue Übung",
      family_key: "neu",
      primary_muscle: "Unterarme",
    };
    const added = {
      ...item,
      plan_item_id: "watch-fresh-item",
      exercise_id: fresh.exercise_id,
      exercise_order: 99,
      target_load_kg: null,
      rest_seconds: null,
    };
    const day = buildSession(
      ArnoldDatasetSchema.parse({
        ...data,
        exercises: [...data.exercises, fresh],
        planItems: [...data.planItems, added],
      }),
      item.session_id,
      "de",
    );
    const entry = day.items.find((i) => i.id === added.plan_item_id)!;
    expect(entry.x).toEqual(["load"]);
    expect(entry.r).toBe(120);
    expect(day.cat[entry.c]!.s.every((run) => run[2] === null)).toBe(true);
  });

  it("names the next day like the start screen and carries each day's ETag", () => {
    const data = demoHistoryDataset(TODAY);
    const directory = buildDirectory(data, "de");
    const next = nextSession(
      prepareAnalyticsInput(data, {
        from: null,
        to: null,
        exercise_ids: null,
        plan_version_ids: null,
        session_ids: null,
        workout_ids: null,
        set_types: null,
        workout_statuses: null,
      }),
    );
    expect(directory.next).toBe(next!.session_id);
    for (const day of directory.days) {
      expect(day.tag).toBe(etagOf(buildSession(data, day.id, "de")));
      expect(day.m).toBeGreaterThan(0);
    }
  });

  it("speaks German and English and words loads like arnold-format", () => {
    for (const basis of [
      "total",
      "per_implement",
      "machine_display",
      "added",
      "assistance",
    ] as ArnoldLoadBasis[])
      expect(formatLoad({ load_kg: 10, load_basis: basis })).toBe(
        `10 kg${LOAD_SUFFIX.de[basis] ? ` ${LOAD_SUFFIX.de[basis]}` : ""}`,
      );
    const data = demoHistoryDataset(TODAY);
    const id = buildDirectory(data, "de").next;
    const de = JSON.stringify(buildSession(data, id, "de"));
    const en = JSON.stringify(buildSession(data, id, "en"));
    expect(de).toContain("Letztes Mal");
    expect(en).toContain("Last time");
    expect(en).not.toContain("Letztes Mal");
  });

  it("stays within the D-22 budgets with real UUID lengths and umlauts", () => {
    const week = syntheticDataset({
      days: 7,
      perDay: 6,
      alternatives: 1,
      varied: false,
    });
    const directory = buildDirectory(week, "de");
    expect(directory.days).toHaveLength(7);
    const typical = buildSession(week, directory.days[0]!.id, "de");
    const extremeData = syntheticDataset({
      days: 1,
      perDay: 8,
      alternatives: 3,
      varied: true,
      text: "Schulterblätter zusammen, Ellbogen 45°, langsam ablassen!!",
    });
    const extreme = buildSession(
      extremeData,
      buildDirectory(extremeData, "de").next,
      "de",
    );
    expect(extreme.items.every((i) => i.a?.length === 3)).toBe(true);
    expect(extreme.cat[0]!.s).toHaveLength(5);
    const recent = buildRecent(extremeData, "de");
    expect(recent.cat).toHaveLength(10);
    const sizes = {
      directory: bytes(directory),
      typical: bytes(typical),
      extreme: bytes(extreme),
      recent: bytes(recent),
    };
    console.info("watch plan sizes (bytes)", sizes);
    expect(sizes.directory).toBeLessThanOrEqual(
      WATCH_PLAN_BUDGET_BYTES.directory,
    );
    expect(sizes.typical).toBeLessThanOrEqual(WATCH_PLAN_BUDGET_BYTES.typical);
    expect(sizes.extreme).toBeLessThanOrEqual(WATCH_PLAN_BUDGET_BYTES.extreme);
    expect(sizes.recent).toBeLessThanOrEqual(WATCH_PLAN_BUDGET_BYTES.recent);
  });
});

/* ------------------------------------------------------------- W5-03 --- */

/**
 * The fixture plan plus a hold day (two holds as a superset), a superset on
 * the push day, and own cardio sessions. Fixed ids, so fixtures stay stable.
 */
function holdDataset(withCardio = true): ArnoldDataset {
  const base = workoutFixtureDataset();
  const bodyweight = {
    target_load_kg: null,
    target_load_basis: "bodyweight_only",
    target_execution_mode: "bilateral_simultaneous",
    target_implement_count: 1,
    rest_seconds: 60,
    notes: null,
    status: "active",
    row_revision: 1,
  };
  const hold = (id: string, name: string) => ({
    ...technical,
    exercise_id: id,
    name_de: name,
    name_en: null,
    equipment: "bodyweight",
    family_key: id,
    variant_key: "fixture",
    primary_muscle: "Demo",
    default_load_basis: "bodyweight_only",
    default_execution_mode: "bilateral_simultaneous",
    default_implement_count: 1,
    status: "active",
  });
  const holdItem = (n: number, id: string, seconds: number, sets: number) => ({
    ...bodyweight,
    plan_item_id: `fixture-hold-${n}`,
    plan_version_id: "fixture-plan-v1",
    session_id: "fixture-hold",
    session_order: 2,
    session_name: "Demo Halten",
    exercise_id: id,
    exercise_order: n,
    target_sets: sets,
    rep_min: null,
    rep_max: null,
    target_seconds: seconds,
    superset_group: 1,
  });
  const cardio = (n: string, extra: Record<string, unknown>) => ({
    plan_cardio_session_id: `fixture-cardio-${n}`,
    plan_version_id: "fixture-plan-v1",
    session_id: `fixture-cardio-session-${n}`,
    session_order: 3,
    session_name: "Rad locker",
    minutes: 30,
    intensity: "easy",
    modality: "bike",
    status: "active",
    row_revision: 1,
    ...extra,
  });
  return ArnoldDatasetSchema.parse({
    ...base,
    plans: [
      ...base.plans,
      {
        ...base.plans[0]!,
        plan_version_id: "fixture-plan-v0",
        version_no: 2,
        status: "archived",
        retired_at_utc: "2026-01-02T00:00:00Z",
      },
    ],
    exercises: [
      ...base.exercises,
      hold("soleus-wall-hold", "Demo Wandsitzen"),
      hold("fixture-plank", "Demo Unterarmstütz"),
    ],
    planItems: [
      ...base.planItems.map((i) => ({
        ...i,
        target_load_kg: i.target_load_basis === "bodyweight_only" ? null : 40,
        superset_group: 2,
      })),
      holdItem(1, "fixture-plank", 30, 3),
      holdItem(2, "soleus-wall-hold", 40, 2),
    ],
    ...(withCardio
      ? {
          planCardioSessions: [
            cardio("b", {
              session_order: 5,
              minutes: 25,
              intensity: "moderate",
              modality: "cross_trainer",
            }),
            cardio("a", { session_order: 4, preferred_weekday: 3 }),
            cardio("gone", { session_order: 6, status: "removed" }),
            cardio("other", { plan_version_id: "fixture-plan-v0" }),
          ],
        }
      : {}),
  });
}

const fixtureFile = (name: string) =>
  new URL(`./fixtures/watch/${name}.json`, import.meta.url);
const readFixture = (name: string) =>
  JSON.parse(readFileSync(fixtureFile(name), "utf8"));
const sha16 = (value: unknown) =>
  createHash("sha256").update(JSON.stringify(value)).digest("hex").slice(0, 16);

describe("watch plan with hold, superset and cardio (W5-03)", () => {
  it("without any of them: the same answer as before, plus the ramp", () => {
    // The answer production gives for the demo plan before app 0.4.0 (German); the
    // ramp (w, app 0.4.0) is the only addition, so without it nothing differs.
    // The directory carries the tags of the days, so its mark moved with them.
    const demo = demoHistoryDataset(TODAY);
    const directory = buildDirectory(demo, "de");
    // The swaps (a) changed on purpose with the ranking shared with the plan
    // card; everything else of a day is what it was before that (these three
    // hashes were taken from the code before). A new mark makes the watch load
    // the days again.
    expect(directory.v).toBe("5a6b0c6fb776ba56");
    expect(sha16(directory)).toBe("32304d838169bf41");
    expect(
      directory.days.map((d) => {
        const { cat, ...day } = buildSession(demo, d.id, "de");
        return sha16({
          ...day,
          items: day.items.map(({ w: _w, a: _a, c, ...i }) => ({
            ...i,
            c: cat[c],
          })),
        });
      }),
    ).toEqual(["4f59f3066556bb57", "d20901469a277e50", "1469ac9a165fa424"]);
    const text = JSON.stringify([
      directory,
      ...directory.days.map((d) => buildSession(demo, d.id, "de")),
    ]);
    expect(text).not.toMatch(/"cardio"|"hs"|"sg"/);
    // A plan without cardio is read the same through the cardio-aware view.
    expect(watchPlanView(demo)).toBe(demo);
  });

  it("the exercise the day is built around carries its ramp, as the plugin shows it", () => {
    const demo = demoHistoryDataset(TODAY);
    const proposals = proposeActivePlan(demo);
    let ramps = 0;
    for (const { id } of buildDirectory(demo, "de").days) {
      const day = buildSession(demo, id, "de");
      const shown = proposals.find((p) => p.session_id === id)!.exercises;
      for (const item of day.items) {
        const warmup = shown.find((e) => e.plan_item_id === item.id)!.warmup;
        expect(item.w).toEqual(
          warmup?.map((s) => [s.reps, Math.round(s.load_kg * 1000)]),
        );
        if (!item.w) continue;
        ramps += 1;
        // lighter than the first working set, which stays what it was
        const first = day.cat[item.c]!.s[0]!;
        expect(item.w.every(([, load]) => load < first[2]!)).toBe(true);
      }
      expect(day.items.filter((i) => i.w).length).toBeLessThanOrEqual(1);
    }
    expect(ramps).toBeGreaterThan(0);
  });

  it("items carry hs and sg; the seconds also stand as repetitions for old watches", () => {
    const view = watchPlanView(holdDataset());
    const day = buildSession(view, "fixture-hold", "de");
    expect(WatchPlanSessionSchema.parse(day)).toEqual(day);
    expect(day.items).toMatchObject([
      { id: "fixture-hold-1", hs: 30, sg: 1 },
      { id: "fixture-hold-2", hs: 40, sg: 1 },
    ]);
    expect(day.cat[day.items[0]!.c]!.s).toEqual([[3, 30, null]]);
    expect(day.cat[day.items[1]!.c]!.s).toEqual([[2, 40, null]]);
    expect(day.items[0]!.x).toBeUndefined();
    // A superset on a normal day: sg without hs.
    const push = buildSession(view, "fixture-push", "de");
    expect(push.items.map((i) => [i.hs, i.sg])).toEqual([
      [undefined, 2],
      [undefined, 2],
    ]);
  });

  it("the directory lists own cardio for display; days and next stay strength days", () => {
    const view = watchPlanView(holdDataset());
    const directory = buildDirectory(view, "de");
    expect(WatchPlanDirectorySchema.parse(directory)).toEqual(directory);
    expect(directory.cardio).toEqual([
      { wd: 3, m: 30, int: "easy", mod: "bike", o: 4 },
      { m: 25, int: "moderate", mod: "cross_trainer", o: 5 },
    ]);
    expect(directory.days.map((d) => d.id)).toEqual([
      "fixture-push",
      "fixture-hold",
    ]);
    expect(["fixture-push", "fixture-hold"]).toContain(directory.next);
    // Removed sessions and other plan versions never show.
    expect(JSON.stringify(directory)).not.toContain("gone");
  });

  it("says when a cardio session was last done and how much cardio follows a strength day (0.4.0)", () => {
    const data = holdDataset();
    const done = (date: string, session: string, status = "completed") => ({
      workout_id: `w-${date}-${session}-${status}`,
      activity_type: "cardio" as const,
      workout_date_local: date,
      timezone: "Europe/Berlin",
      started_at_utc: null,
      ended_at_utc: null,
      plan_version_id: "fixture-plan-v1",
      session_id: session,
      session_name_snapshot: "Rad",
      status,
      source: "chat",
      notes: null,
      created_at_utc: "2026-07-01T10:00:00Z",
      updated_at_utc: "2026-07-01T10:00:00Z",
      row_revision: 1,
    });
    const view = watchPlanView({
      ...data,
      planItems: data.planItems.map((i) =>
        i.session_id === "fixture-push" && i.exercise_order === 1
          ? { ...i, cardio_finisher_min: 15 }
          : i,
      ),
      workouts: [
        ...data.workouts,
        done("2026-07-01", "fixture-cardio-session-a"),
        done("2026-07-08", "fixture-cardio-session-a"),
        done("2026-07-09", "fixture-cardio-session-a", "voided"),
      ],
    } as never);
    const directory = buildDirectory(view, "de");
    expect(WatchPlanDirectorySchema.parse(directory)).toEqual(directory);
    expect(directory.cr).toBe(1);
    expect(directory.cardio!.map((c) => c.ld)).toEqual([
      "2026-07-08",
      undefined,
    ]);
    expect(directory.days.map((d) => d.cf)).toEqual([15, undefined]);
    // The watch loads again after a session told in the chat.
    expect(directory.v).not.toBe(planMark(watchPlanView(data)));
  });

  it("names the weekday of each strength day, and when the next one was last done (0.4.0)", () => {
    const data = holdDataset();
    const plain = buildDirectory(watchPlanView(data), "de");
    expect(plain.days.every((d) => d.wd === undefined && d.ld === undefined)) // no fixed days
      .toBe(true);
    const weekdays = { "fixture-push": 1, "fixture-hold": 4 } as const;
    const done = (date: string, session: string, status = "completed") => ({
      ...demoHistoryDataset(TODAY).workouts[0]!,
      workout_id: `w-${date}-${session}-${status}`,
      workout_date_local: date,
      plan_version_id: "fixture-plan-v1",
      session_id: session,
      status,
    });
    const view = watchPlanView({
      ...data,
      planItems: data.planItems.map((i) => ({
        ...i,
        preferred_weekday: weekdays[i.session_id as keyof typeof weekdays],
      })),
      workouts: [
        done("2026-07-06", "fixture-push"),
        done("2026-07-02", "fixture-hold"),
        done("2026-06-25", "fixture-hold"),
        done("2026-07-09", "fixture-hold", "voided"),
      ],
    } as never);
    const directory = buildDirectory(view, "de");
    expect(WatchPlanDirectorySchema.parse(directory)).toEqual(directory);
    expect(directory.next).toBe("fixture-hold");
    expect(directory.days.map((d) => [d.id, d.wd, d.ld])).toEqual([
      ["fixture-push", 1, undefined],
      ["fixture-hold", 4, "2026-07-02"],
    ]);
  });

  it("offers as a swap only what the plan's own limits allow", () => {
    const demo = demoHistoryDataset(TODAY);
    const active = demo.plans.find((p) => p.status === "active")!;
    const limited = (over: Record<string, unknown>) =>
      ({
        ...demo,
        plans: demo.plans.map((p) =>
          p !== active
            ? p
            : {
                ...p,
                week_scaffold: {
                  kind: "planned",
                  profile: {
                    environment: "gym",
                    equipment: [],
                    protect_areas: [],
                    protect_areas_temp: [],
                    avoided_exercise_ids: [],
                    preferred_exercise_ids: [],
                    secondary_goals: [],
                    modules: { running: false },
                    ...over,
                  },
                },
              },
        ),
      }) as unknown as typeof demo;
    const swaps = (data: typeof demo) =>
      buildDirectory(data, "de").days.flatMap(({ id }) => {
        const day = buildSession(data, id, "de");
        return day.items.flatMap((i) => (i.a ?? []).map((c) => day.cat[c]!.id));
      });
    // The day itself: no limits leave it as it was, a ruled-out exercise goes.
    const free = swaps(demo);
    expect(free.length).toBeGreaterThan(0);
    expect(swaps(limited({}))).toEqual(free);
    expect(swaps(limited({ avoided_exercise_ids: [free[0]] }))).not.toContain(
      free[0],
    );
    // The whole catalog against one limit at a time, for a squat.
    const rows = STARTER_EXERCISES.map((e) => catalogRow(e, ts));
    const item = {
      ...demo.planItems.find(
        (i) =>
          i.plan_version_id === active.plan_version_id && i.status === "active",
      )!,
      exercise_id: "squat",
      target_seconds: undefined,
    };
    const offered = (over: Record<string, unknown>) =>
      catalogForPlanner({
        exercises: planAlternatives(
          { ...limited(over), exercises: rows, planItems: [item] },
          item,
          { limit: 6 },
        ),
      });
    const heavyKnee = (list: ReturnType<typeof offered>) =>
      list.filter((e) => traitsOf(e).area_load.knee?.level === "high").length;
    expect(heavyKnee(offered({}))).toBeGreaterThan(0);
    for (const field of ["protect_areas", "protect_areas_temp"]) {
      const left = offered({ [field]: ["knee"] });
      expect(left.length).toBeGreaterThan(0);
      expect(heavyKnee(left)).toBe(0);
    }
    // At home only what the equipment allows. "mixed" without a place for the
    // day: only what works at both, as the plan check and the card do (before,
    // the watch then ignored the equipment).
    for (const environment of ["home", "mixed"]) {
      const some = offered({ environment, equipment: ["dumbbells"] });
      expect(some.length).toBeGreaterThan(0);
      expect(some.every((e) => e.needs.every((n) => n === "dumbbells"))).toBe(
        true,
      );
    }
  });

  it("shows the first three of the plan card's list, in the same unit", () => {
    const demo = demoHistoryDataset(TODAY);
    const { days } = buildDirectory(demo, "de");
    let compared = 0;
    for (const { id } of days) {
      const day = buildSession(demo, id, "de");
      for (const shown of day.items) {
        const item = demo.planItems.find((i) => i.plan_item_id === shown.id)!;
        const card = planAlternatives(demo, item, {
          limit: 6,
          sameMeasure: true,
        }).map((e) => e.exercise_id);
        expect((shown.a ?? []).map((c) => day.cat[c]!.id)).toEqual(
          card.filter((e) => day.cat.some((c) => c.id === e)).slice(0, 3),
        );
        compared += card.length;
      }
    }
    expect(compared).toBeGreaterThan(0);
  });

  it("cardio moves the plan mark; without it the mark is the strength one", () => {
    const withCardio = watchPlanView(holdDataset(true));
    const without = watchPlanView(holdDataset(false));
    expect(planMark(withCardio)).not.toBe(planMark(without));
    expect(buildDirectory(withCardio, "de").v).toBe(planMark(withCardio));
    expect(buildDirectory(without, "de")).not.toHaveProperty("cardio");
  });

  it("takes the minutes from the time model", () => {
    const view = watchPlanView(holdDataset());
    const v2 = buildDirectory(view, "de");
    const hold = view.planItems.filter((i) => i.session_id === "fixture-hold");
    // Two holds as one superset block: rounds 3, work (30+10) and (40+10) per
    // round, the longest rest per round, warm-up 5 min, no main lift.
    const expected = estimateSessionTime({
      items: hold.map((i) => ({
        plan_item_id: i.plan_item_id,
        traits: {
          ...traitsOf({
            exercise_id: i.exercise_id,
            name_de: "",
            status: "active",
            family_key: i.exercise_id,
            muscle_group: "Demo",
            primary_muscles: [],
            secondary_muscles: [],
            mechanic: null,
            kind: null,
            level: null,
            needs: [],
            default_execution_mode: "bilateral_simultaneous",
          }),
          measure: "seconds" as const,
        },
        role: null,
        sets: i.target_sets,
        reps_min: null,
        reps_max: null,
        target_seconds: i.target_seconds ?? null,
        rest_seconds: i.rest_seconds,
        superset_group: 1,
        exercise_order: i.exercise_order,
      })),
      warmup_sets_main: null,
      general_warmup_min: WARMUP_BASE_MIN,
      cardio_finisher_min: null,
      mobility_after_min: null,
      combine_run_min: null,
      budget_min: null,
    }).minutes;
    expect(expected).not.toBeNull();
    expect(Number.isInteger(expected)).toBe(true);
    expect(v2.days.find((d) => d.id === "fixture-hold")!.m).toBe(expected);
    expect(v2.v).toBe(planMark(view));
  });

  it("unknown sets stay unknown minutes in way v2 (never 0)", () => {
    const data = holdDataset(false);
    const unknown = ArnoldDatasetSchema.parse({
      ...data,
      planItems: data.planItems.map((i) =>
        i.plan_item_id === "fixture-item-1" ? { ...i, target_sets: null } : i,
      ),
    });
    expect(
      buildDirectory(unknown, "de").days.find((d) => d.id === "fixture-push")!
        .m,
    ).toBeNull();
  });

  it("stays within the directory and day budgets with seven cardio entries and superset items", () => {
    const week = syntheticDataset({
      days: 7,
      perDay: 6,
      alternatives: 1,
      varied: false,
    });
    const plan = week.plans.find((p) => p.status === "active")!;
    const cardio = Array.from({ length: 7 }, (_, i) => ({
      plan_cardio_session_id: `pcs_${randomUUID()}`,
      plan_version_id: plan.plan_version_id,
      session_id: `s_${randomUUID()}`,
      session_order: 10 + i,
      session_name: "Cardio",
      preferred_weekday: i + 1,
      minutes: 90,
      intensity: "moderate" as const,
      modality: "cross_trainer" as const,
      status: "active" as const,
      row_revision: 1,
    }));
    const full = ArnoldDatasetSchema.parse({
      ...week,
      planItems: week.planItems.map((i) => ({
        ...i,
        superset_group: 1 + (i.exercise_order % 3),
        // From app 0.4.0 every day carries its weekday and its cardio.
        preferred_weekday: 1,
        cardio_finisher_min: 30,
      })),
      planCardioSessions: cardio,
    });
    const view = watchPlanView(full);
    const directory = buildDirectory(view, "de");
    // Seven strength days leave room for some cardio only: the display list
    // gives way, the days never do.
    expect(directory.days).toHaveLength(7);
    expect(directory.cardio?.length ?? 0).toBeLessThan(7);
    expect(bytes(directory)).toBeLessThanOrEqual(
      WATCH_PLAN_BUDGET_BYTES.directory,
    );
    // Four strength days and three cardio sessions fit completely.
    const fewer = ArnoldDatasetSchema.parse({
      ...full,
      planItems: full.planItems.filter((i) =>
        directory.days.slice(0, 4).some((d) => d.id === i.session_id),
      ),
      planCardioSessions: cardio.slice(0, 3),
    });
    const small = buildDirectory(watchPlanView(fewer), "de");
    expect(small.days).toHaveLength(4);
    expect(small.cardio).toHaveLength(3);
    expect(bytes(small)).toBeLessThanOrEqual(WATCH_PLAN_BUDGET_BYTES.directory);
    const day = buildSession(view, directory.days[0]!.id, "de");
    expect(day.items.every((i) => i.sg !== undefined)).toBe(true);
    expect(bytes(day)).toBeLessThanOrEqual(WATCH_PLAN_BUDGET_BYTES.typical);
  });

  it("matches the fixtures the watch app builds against", () => {
    const view = watchPlanView(holdDataset());
    const directory = buildDirectory(view, "de");
    const day = buildSession(view, "fixture-hold", "de");
    expect(readFixture("directory-cardio")).toEqual(directory);
    expect(readFixture("hold-superset-day")).toEqual(day);
  });
});

describe("watch plan routes (GAR-B2-04)", () => {
  const db = appDatabase();
  const servers: Server[] = [];
  afterEach(async () => {
    await Promise.all(
      servers.splice(0).map(
        (s) =>
          new Promise<void>((resolve) => {
            s.close(() => resolve());
            s.closeAllConnections();
          }),
      ),
    );
  });
  afterAll(() => db.close());
  const sha = (v: string) => createHash("sha256").update(v).digest();

  /**
   * The real token check against Postgres, with the user's data replaced by
   * a fixed dataset and a fixed setup state.
   */
  async function serve(dataset: ArnoldDataset | null, setupRequired = false) {
    const account = await newAccount(db);
    const identities = new PostgresIdentityRepository(db);
    const auth = {
      assertActive: async () => {},
    };
    const runtime = {
      options: { db, auth, identities },
      forUser: async () => ({
        onboarding: {
          setupRequired: async () => setupRequired,
          sparedToday: async () => null,
        },
        store: { read: async () => dataset ?? demoHistoryDataset(TODAY) },
      }),
      exclusive: <T>(_c: unknown, action: () => Promise<T>) => action(),
    } as unknown as DatabaseArnoldRuntime;
    const device = sha(randomUUID()),
      code = sha(randomUUID()),
      token = newWatchToken();
    await db.query("select * from arnold.start_watch_pairing($1,$2,$3,600)", [
      device,
      code,
      "Forerunner 255",
    ]);
    await db.asUser(account.userId, (c) =>
      c.query("select * from arnold.approve_watch_pairing($1,$2)", [
        code,
        "Europe/Berlin",
      ]),
    );
    await db.query("select * from arnold.redeem_watch_pairing($1,$2,$3)", [
      device,
      hashWatchToken(token),
      `wdv_${randomUUID()}`,
    ]);
    const app = express();
    app.use(express.json());
    mountWatchApi(app, { runtime, routes: planRoutes(runtime) });
    const server = app.listen(0, "127.0.0.1");
    servers.push(server);
    await new Promise<void>((resolve) => server.once("listening", resolve));
    const base = `http://127.0.0.1:${(server.address() as { port: number }).port}/api/watch/v1`;
    const get = (path: string, headers: Record<string, string> = {}) =>
      fetch(`${base}${path}`, {
        headers: { authorization: `Bearer ${token}`, ...headers },
      });
    return { base, get };
  }

  it("serves directory, day and recent with ETag and 304", async () => {
    const { get } = await serve(null);
    const directory = await get("/plan", { "accept-language": "de-DE,de" });
    expect(directory.status).toBe(200);
    const tag = directory.headers.get("etag")!;
    const body = await directory.json();
    expect(tag).toBe(etagOf(body));
    expect(
      (
        await get("/plan", {
          "accept-language": "de-DE,de",
          "if-none-match": tag,
        })
      ).status,
    ).toBe(304);
    // Another language is another body, so the old tag does not match.
    expect((await get("/plan", { "if-none-match": tag })).status).toBe(200);
    const day = await get(`/plan/sessions/${body.next}`, {
      "accept-language": "de",
    });
    expect(day.status).toBe(200);
    expect(day.headers.get("etag")).toBe(
      body.days.find((d: { id: string }) => d.id === body.next).tag,
    );
    const again = await get(`/plan/sessions/${body.next}`, {
      "accept-language": "de",
      "if-none-match": day.headers.get("etag")!,
    });
    expect(again.status).toBe(304);
    expect(await again.text()).toBe("");
    const recent = await get("/plan/recent");
    expect(recent.status).toBe(200);
    expect((await recent.json()).cat.length).toBeLessThanOrEqual(10);
    expect((await get("/plan/sessions/unknown-day")).status).toBe(404);
  });

  it("answers SETUP_REQUIRED and NO_ACTIVE_PLAN in the watch error shape", async () => {
    const setup = await serve(null, true);
    const refused = await setup.get("/plan", { "accept-language": "de" });
    expect(refused.status).toBe(409);
    expect((await refused.json()).error).toMatchObject({
      code: "SETUP_REQUIRED",
      message: "Schließe zuerst die Einrichtung in ChatGPT ab.",
    });
    const demo = demoHistoryDataset(TODAY);
    const noPlan = await serve(
      ArnoldDatasetSchema.parse({
        ...demo,
        plans: demo.plans.map((p) => ({
          ...p,
          status: "archived" as const,
          retired_at_utc: p.retired_at_utc ?? "2026-11-01T00:00:00Z",
        })),
      }),
    );
    const response = await noPlan.get("/plan/sessions/x");
    expect(response.status).toBe(404);
    expect((await response.json()).error.code).toBe("NO_ACTIVE_PLAN");
  });

  it("serves the cardio list in the directory and keeps NO_ACTIVE_PLAN without strength days (W5-03)", async () => {
    const { get } = await serve(holdDataset());
    const directory = await (await get("/plan")).json();
    expect(directory.cardio).toHaveLength(2);
    expect(directory.days.map((d: { id: string }) => d.id)).toEqual([
      "fixture-push",
      "fixture-hold",
    ]);
    const cardioOnly = await serve(
      ArnoldDatasetSchema.parse({ ...holdDataset(), planItems: [] }),
    );
    const none = await cardioOnly.get("/plan");
    expect(none.status).toBe(404);
    expect((await none.json()).error.code).toBe("NO_ACTIVE_PLAN");
  });

  it("refuses a request without watch token", async () => {
    const { base } = await serve(null);
    expect((await fetch(`${base}/plan`)).status).toBe(401);
  });
});
