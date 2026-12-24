import { afterAll, describe, expect, it } from "vitest";
import {
  ArnoldDatasetSchema,
  type ArnoldDataset,
} from "../src/shared/arnold-schema-v1";
import {
  createFixtureLogging,
  workoutFixtureDataset,
} from "../src/server/workout/fixture";
import { proposeActivePlan } from "../src/server/workout/proposal";
import { strengthAdviceFor } from "../src/server/workout/advice";
import { appDatabase, newAccount } from "./fixtures/arnold-db";
import {
  WriteResponseSchema,
  type WriteResponse,
} from "../src/shared/workout-contract";

// ARN-WP W5-02: the protocol takes hold exercises in seconds, set times from
// the phone and the chat, the session RPE, and own cardio. The block that
// refused these fields (W5-01b) is gone.

function ok(response: WriteResponse) {
  expect(response.error).toBeNull();
  expect(response.ok).toBe(true);
  WriteResponseSchema.parse(response);
  return response.result!;
}
function code(response: WriteResponse, expected: string) {
  expect(response.ok).toBe(false);
  expect(response.error?.code).toBe(expected);
  return response.error!;
}
const rid = () => crypto.randomUUID();
const technical = {
  created_at_utc: "2026-01-01T00:00:00Z",
  updated_at_utc: "2026-01-01T00:00:00Z",
  row_revision: 1,
};

/** The fixture plan plus a hold day and one planned cardio session. */
function holdDataset(): ArnoldDataset {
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
  return ArnoldDatasetSchema.parse({
    ...base,
    exercises: [
      ...base.exercises,
      // A catalog hold (table row with a hold time) and an own exercise.
      hold("soleus-wall-hold", "Demo Wandsitzen"),
      hold("fixture-plank", "Demo Unterarmstütz"),
    ],
    planItems: [
      ...base.planItems,
      {
        ...bodyweight,
        plan_item_id: "fixture-hold-1",
        plan_version_id: "fixture-plan-v1",
        session_id: "fixture-hold",
        session_order: 2,
        session_name: "Demo Halten",
        exercise_id: "fixture-plank",
        exercise_order: 1,
        target_sets: 3,
        rep_min: null,
        rep_max: null,
        target_seconds: 30,
      },
      {
        ...bodyweight,
        plan_item_id: "fixture-hold-2",
        plan_version_id: "fixture-plan-v1",
        session_id: "fixture-hold",
        session_order: 2,
        session_name: "Demo Halten",
        exercise_id: "soleus-wall-hold",
        exercise_order: 2,
        target_sets: 2,
        rep_min: null,
        rep_max: null,
        target_seconds: 40,
      },
    ],
    planCardioSessions: [
      {
        plan_cardio_session_id: "fixture-cardio-a",
        plan_version_id: "fixture-plan-v1",
        session_id: "fixture-cardio-1",
        session_order: 3,
        session_name: "Rad locker",
        preferred_weekday: 3,
        minutes: 30,
        intensity: "easy",
        modality: "bike",
        status: "active",
        row_revision: 1,
      },
    ],
  });
}
const day = (extra: Record<string, unknown> = {}) => ({
  request_id: rid(),
  workout_date_local: "2026-10-20",
  timezone: "Europe/Berlin",
  source: "ui",
  ...extra,
});
const holdSession = (extra: Record<string, unknown> = {}) =>
  day({
    plan_version_id: "fixture-plan-v1",
    session_id: "fixture-hold",
    ...extra,
  });

describe("hold exercises in seconds", () => {
  it("the proposal names seconds instead of 0 repetitions", () => {
    const r = createFixtureLogging(holdDataset());
    return r.store.read().then((data) => {
      const proposal = proposeActivePlan(data).find(
        (p) => p.session_id === "fixture-hold",
      )!;
      const [plank, wall] = proposal.exercises;
      expect(plank).toMatchObject({
        source: "plan",
        target_seconds: 30,
        missing: [],
      });
      expect(plank.sets).toHaveLength(3);
      expect(plank.sets.every((s) => s.reps === 0 && s.duration_s === 30)).toBe(
        true,
      );
      expect(plank.warmup).toBeUndefined();
      expect(wall.sets.map((s) => s.duration_s)).toEqual([40, 40]);
    });
  });

  it("walkthrough: plan -> proposal -> saved -> next proposal in seconds", async () => {
    const r = createFixtureLogging(holdDataset());
    const result = ok(await r.service.execute("log_workout", holdSession()));
    expect(result.sets).toHaveLength(5);
    for (const set of result.sets) expect(set.reps).toBe(0);
    expect(
      result.sets
        .filter((s) => s.exercise_id === "fixture-plank")
        .map((s) => s.duration_s),
    ).toEqual([30, 30, 30]);
    const next = proposeActivePlan(await r.store.read()).find(
      (p) => p.session_id === "fixture-hold",
    )!;
    expect(next.exercises[0]).toMatchObject({
      source: "last_time",
      target_seconds: 30,
    });
    expect(next.exercises[0].progression).toBeUndefined();
    expect(next.exercises[0].sets.map((s) => [s.reps, s.duration_s])).toEqual([
      [0, 30],
      [0, 30],
      [0, 30],
    ]);
  });

  it("takes the seconds the user names, with reps 0", async () => {
    const r = createFixtureLogging(holdDataset());
    const result = ok(
      await r.service.execute(
        "log_workout",
        holdSession({
          exercises: [
            {
              plan_item_id: "fixture-hold-1",
              sets: [
                { reps: 0, duration_s: 45 },
                { reps: 0, duration_s: 50 },
              ],
            },
            { plan_item_id: "fixture-hold-2", duration_s: 60 },
          ],
        }),
      ),
    );
    expect(
      result.sets
        .filter((s) => s.exercise_id === "fixture-plank")
        .map((s) => [s.reps, s.duration_s]),
    ).toEqual([
      [0, 45],
      [0, 50],
    ]);
    expect(
      result.sets
        .filter((s) => s.exercise_id === "soleus-wall-hold")
        .map((s) => [s.reps, s.duration_s]),
    ).toEqual([
      [0, 60],
      [0, 60],
    ]);
  });

  it("an old watch sends 120 'repetitions': saved without a question as 120 s", async () => {
    const r = createFixtureLogging(holdDataset());
    const result = ok(
      await r.service.execute(
        "log_workout",
        holdSession({
          exercises: [
            { plan_item_id: "fixture-hold-1", reps: 120 },
            {
              plan_item_id: "fixture-hold-2",
              sets: [{ reps: 90 }, { reps: 90 }],
            },
          ],
        }),
      ),
    );
    const plank = result.sets.filter((s) => s.exercise_id === "fixture-plank");
    expect(plank.map((s) => [s.reps, s.duration_s])).toEqual([
      [0, 120],
      [0, 120],
      [0, 120],
    ]);
    expect(result.warnings).toEqual([]);
    expect(
      result.sets
        .filter((s) => s.exercise_id === "soleus-wall-hold")
        .map((s) => [s.reps, s.duration_s]),
    ).toEqual([
      [0, 90],
      [0, 90],
    ]);
  });

  it("log_workout_sets: 120 'repetitions' of a hold are 120 s; 700 s need a yes", async () => {
    const r = createFixtureLogging(holdDataset());
    const started = ok(
      await r.service.startWorkout(
        day({ session_name: "Demo Halten", started_at_utc: undefined }),
      ),
    ).workout!;
    const set = (extra: Record<string, unknown>) => ({
      exercise_id: "soleus-wall-hold",
      set_type: "working",
      reps: 0,
      reps_basis: "total",
      load_kg: null,
      load_basis: "bodyweight_only",
      implement_count: 1,
      execution_mode: "bilateral_simultaneous",
      side: "both",
      ...extra,
    });
    const saved = ok(
      await r.service.logWorkoutSets({
        request_id: rid(),
        workout_id: started.workout_id,
        sets: [
          set({ reps: 120 }),
          set({
            duration_s: 45,
            started_at_utc: "2026-10-20T08:00:00Z",
            ended_at_utc: "2026-10-20T08:00:45Z",
          }),
        ],
      }),
    );
    expect(saved.sets.map((s) => [s.reps, s.duration_s])).toEqual([
      [0, 120],
      [0, 45],
    ]);
    expect(saved.sets[1]).toMatchObject({
      started_at_utc: "2026-10-20T08:00:00Z",
      ended_at_utc: "2026-10-20T08:00:45Z",
    });
    code(
      await r.service.logWorkoutSets({
        request_id: rid(),
        workout_id: started.workout_id,
        sets: [set({ duration_s: 700 })],
      }),
      "CONFIRMATION_REQUIRED",
    );
    ok(
      await r.service.logWorkoutSets({
        request_id: rid(),
        workout_id: started.workout_id,
        sets: [set({ duration_s: 700 })],
        confirm_unusual_values: true,
      }),
    );
  });

  it("complete_workout counts a set with seconds as a set with work", async () => {
    const r = createFixtureLogging(holdDataset());
    const started = ok(
      await r.service.startWorkout(day({ session_name: "Demo Halten" })),
    ).workout!;
    code(
      await r.service.completeWorkout({
        request_id: rid(),
        workout_id: started.workout_id,
        expected_row_revision: 1,
      }),
      "VALIDATION_ERROR",
    );
    ok(
      await r.service.logWorkoutSets({
        request_id: rid(),
        workout_id: started.workout_id,
        sets: [
          {
            exercise_id: "soleus-wall-hold",
            set_type: "working",
            reps: 0,
            reps_basis: "total",
            load_kg: null,
            load_basis: "bodyweight_only",
            implement_count: 1,
            execution_mode: "bilateral_simultaneous",
            side: "both",
            duration_s: 40,
          },
        ],
      }),
    );
    const done = ok(
      await r.service.completeWorkout({
        request_id: rid(),
        workout_id: started.workout_id,
        expected_row_revision: 1,
        session_rpe: 6,
      }),
    );
    expect(done.workout).toMatchObject({ status: "completed", session_rpe: 6 });
  });

  it("update_set: seconds change a hold set, reps alone mean seconds", async () => {
    const r = createFixtureLogging(holdDataset());
    const saved = ok(await r.service.execute("log_workout", holdSession()));
    const target = saved.sets.find((s) => s.exercise_id === "fixture-plank")!;
    const first = ok(
      await r.service.updateSet({
        request_id: rid(),
        set_id: target.set_id,
        expected_row_revision: 1,
        changes: { duration_s: 55 },
        correct_completed: true,
        correction_reason: "Tippfehler",
      }),
    ).sets[0];
    expect([first.reps, first.duration_s]).toEqual([0, 55]);
    const second = ok(
      await r.service.updateSet({
        request_id: rid(),
        set_id: target.set_id,
        expected_row_revision: 2,
        changes: { reps: 70 },
        correct_completed: true,
        correction_reason: "Tippfehler",
      }),
    ).sets[0];
    expect([second.reps, second.duration_s]).toEqual([0, 70]);
  });

  it("names seconds when a hold has no hold time and no history", async () => {
    const data = holdDataset();
    const r = createFixtureLogging(
      ArnoldDatasetSchema.parse({
        ...data,
        planItems: data.planItems.map((i) =>
          i.plan_item_id === "fixture-hold-2"
            ? { ...i, target_seconds: undefined }
            : i,
        ),
      }),
    );
    const error = code(
      await r.service.execute("log_workout", holdSession()),
      "VALIDATION_ERROR",
    );
    expect(error.message).toContain("Haltezeit in Sekunden");
    expect((await r.store.read()).workouts).toHaveLength(0);
  });

  it("missingOf: seconds count as given, and a session of 0 reps without seconds is refused", async () => {
    const r = createFixtureLogging();
    // Reps 0 and no seconds on a repetition exercise: still not a workout.
    code(
      await r.service.execute(
        "log_workout",
        day({
          plan_version_id: "fixture-plan-v1",
          session_id: "fixture-push",
          exercises: [
            { plan_item_id: "fixture-item-1", reps: 0, load_kg: 60 },
            { plan_item_id: "fixture-item-2", reps: 0, load_kg: 20 },
          ],
        }),
      ),
      "VALIDATION_ERROR",
    );
    // Seconds on a repetition exercise together with reps: refused.
    const mixed = code(
      await r.service.execute(
        "log_workout",
        day({
          plan_version_id: "fixture-plan-v1",
          session_id: "fixture-push",
          exercises: [
            {
              plan_item_id: "fixture-item-1",
              sets: [{ reps: 8, duration_s: 30 }],
              load_kg: 60,
            },
            { plan_item_id: "fixture-item-2", load_kg: 20 },
          ],
        }),
      ),
      "VALIDATION_ERROR",
    );
    expect(mixed.message).toContain("Halteübungen");
  });

  it("a hold never changes strength advice or progression", async () => {
    const r = createFixtureLogging(holdDataset());
    ok(await r.service.execute("log_workout", holdSession()));
    ok(
      await r.service.execute(
        "log_workout",
        holdSession({
          request_id: rid(),
          confirm_duplicate: true,
          workout_date_local: "2026-10-21",
        }),
      ),
    );
    const data = await r.store.read();
    const proposals = proposeActivePlan(data).find(
      (p) => p.session_id === "fixture-hold",
    )!;
    expect(proposals.exercises.every((e) => e.progression === undefined)).toBe(
      true,
    );
    const advice = strengthAdviceFor(data, new Date("2026-10-22T10:00:00Z"));
    expect(JSON.stringify(advice)).not.toContain("Wandsitzen");
    expect(JSON.stringify(advice)).not.toContain("Unterarmstütz");
  });
});

describe("session RPE", () => {
  it("log_workout stores session_rpe on the workout", async () => {
    const r = createFixtureLogging();
    const result = ok(
      await r.service.execute("log_workout", {
        ...day({
          plan_version_id: "fixture-plan-v1",
          session_id: "fixture-push",
        }),
        exercises: [
          { plan_item_id: "fixture-item-1", load_kg: 60 },
          { plan_item_id: "fixture-item-2", load_kg: 20 },
        ],
        session_rpe: 8,
      }),
    );
    expect(result.workout?.session_rpe).toBe(8);
  });
});

describe("own cardio", () => {
  const cardio = (extra: Record<string, unknown> = {}) =>
    day({ kind: "cardio", session_name: undefined, ...extra });

  it("chat: saved as workout of kind cardio with minutes and intensity, assigned to the planned session", async () => {
    const r = createFixtureLogging(holdDataset());
    const result = ok(
      await r.service.execute(
        "log_workout",
        cardio({
          source: "chat",
          minutes: 35,
          intensity: "easy",
          modality: "bike",
          session_rpe: 4,
        }),
      ),
    );
    expect(result.sets).toEqual([]);
    expect(result.workout).toMatchObject({
      activity_type: "cardio",
      status: "completed",
      session_rpe: 4,
      plan_version_id: "fixture-plan-v1",
      session_id: "fixture-cardio-1",
      session_name_snapshot: "Rad locker",
      source: "chat",
    });
    const data = await r.store.read();
    expect(data.cardioResults).toEqual([
      expect.objectContaining({
        workout_id: result.workout!.workout_id,
        plan_version_id: "fixture-plan-v1",
        session_id: "fixture-cardio-1",
        minutes: 35,
        intensity: "easy",
        modality: "bike",
        result_source: "chat",
      }),
    ]);
  });

  it("card: result source card; unknown minutes stay unknown", async () => {
    const r = createFixtureLogging(holdDataset());
    const result = ok(
      await r.service.execute("log_workout", cardio({ modality: "bike" })),
    );
    const row = (await r.store.read()).cardioResults![0];
    expect(row.result_source).toBe("card");
    expect(row.minutes).toBeUndefined();
    expect(row.intensity).toBeUndefined();
    expect(row.session_id).toBe("fixture-cardio-1");
    expect(result.workout?.activity_type).toBe("cardio");
    // Not a strength workout: no strength volume, no strength day.
    const events = [
      ...(
        r.store.audit as unknown as {
          events: Map<string, { event_type: string }>;
        }
      ).events.values(),
    ].map((e) => e.event_type);
    expect(events).toEqual(
      expect.arrayContaining(["WORKOUT_LOGGED", "CARDIO_LOGGED"]),
    );
  });

  it("a different device or a free name is free cardio; a second one the same week is free too", async () => {
    const r = createFixtureLogging(holdDataset());
    const rowing = ok(
      await r.service.execute(
        "log_workout",
        cardio({ modality: "rowing", minutes: 20 }),
      ),
    );
    expect(rowing.workout).toMatchObject({
      plan_version_id: null,
      session_id: null,
      session_name_snapshot: "Cardio",
    });
    ok(await r.service.execute("log_workout", cardio({ modality: "bike" })));
    const again = ok(
      await r.service.execute(
        "log_workout",
        cardio({ modality: "bike", minutes: 25 }),
      ),
    );
    expect(again.workout?.session_id).toBeNull();
  });

  it("the same cardio twice needs a yes; kind cardio with exercises is refused", async () => {
    const r = createFixtureLogging(holdDataset());
    ok(
      await r.service.execute(
        "log_workout",
        cardio({ modality: "walking", minutes: 40 }),
      ),
    );
    code(
      await r.service.execute(
        "log_workout",
        cardio({ modality: "walking", minutes: 40 }),
      ),
      "DUPLICATE_WORKOUT",
    );
    ok(
      await r.service.execute(
        "log_workout",
        cardio({ modality: "walking", minutes: 40, confirm_duplicate: true }),
      ),
    );
    code(
      await r.service.execute("log_workout", {
        ...cardio(),
        exercises: [{ exercise_id: "fixture-bench" }],
      }),
      "VALIDATION_ERROR",
    );
  });

  it("the same planned unit twice a day needs a yes, whatever the minutes", async () => {
    const r = createFixtureLogging(holdDataset());
    const unit = { session_id: "fixture-cardio-1", modality: "bike" };
    ok(
      await r.service.execute("log_workout", cardio({ ...unit, minutes: 30 })),
    );
    const again = cardio({ ...unit, minutes: 25 });
    code(await r.service.execute("log_workout", again), "DUPLICATE_WORKOUT");
    ok(
      await r.service.execute("log_workout", {
        ...again,
        request_id: rid(),
        confirm_duplicate: true,
      }),
    );
  });

  it("refuses a cardio session id that is not in the plan", async () => {
    const r = createFixtureLogging(holdDataset());
    code(
      await r.service.execute(
        "log_workout",
        cardio({
          plan_version_id: "fixture-plan-v1",
          session_id: "does-not-exist",
        }),
      ),
      "VALIDATION_ERROR",
    );
  });
});

describe("against the real database", () => {
  const db = appDatabase();
  afterAll(() => db.close());
  const today = "2026-10-20";
  const when = { workout_date_local: today, timezone: "Europe/Berlin" };

  it("saves hold seconds, own cardio and the session RPE, and reads them back", async () => {
    const alice = await newAccount(db);
    const strength = ok(
      await alice.logging.execute("log_workout", {
        request_id: rid(),
        ...when,
        session_name: "Halten",
        exercises: [
          // Reps alone from an old watch: 120 means 120 seconds.
          { exercise_id: "soleus-wall-hold", sets: [{ reps: 120 }] },
          {
            exercise_id: "bench-press",
            sets: [{ reps: 8, load_kg: 60 }],
          },
        ],
        session_rpe: 6,
      }),
    );
    const hold = strength.sets.find(
      (s) => s.exercise_id === "soleus-wall-hold",
    );
    expect([hold?.reps, hold?.duration_s]).toEqual([0, 120]);
    const cardio = ok(
      await alice.logging.execute("log_workout", {
        request_id: rid(),
        ...when,
        kind: "cardio",
        minutes: 30,
        intensity: "easy",
        modality: "bike",
        source: "chat",
      }),
    ).workout!;
    const rated = ok(
      await alice.logging.execute("rate_workout", {
        request_id: "rate-db",
        workout_id: cardio.workout_id,
        session_rpe: 5,
      }),
    ).workout!;
    expect(rated.row_revision).toBe(cardio.row_revision + 1);
    const data = await alice.store.read();
    expect(data.cardioResults).toEqual([
      expect.objectContaining({
        workout_id: cardio.workout_id,
        minutes: 30,
        intensity: "easy",
        modality: "bike",
        result_source: "chat",
      }),
    ]);
    expect(
      data.workouts.find((w) => w.workout_id === cardio.workout_id),
    ).toMatchObject({ activity_type: "cardio", session_rpe: 5 });
    expect(
      data.sets.find((s) => s.exercise_id === "soleus-wall-hold")?.duration_s,
    ).toBe(120);
    const replay = await alice.logging.execute("rate_workout", {
      request_id: "rate-db",
      workout_id: cardio.workout_id,
      session_rpe: 5,
    });
    expect(replay.replayed).toBe(true);
  });
});
