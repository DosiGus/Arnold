import { describe, expect, it } from "vitest";
import { createFixtureLogging } from "../src/server/workout/fixture";

// ARN-WP W5-01b: until W5-02 the workout service refuses the new optional
// fields (cardio, session RPE, set times, hold seconds) instead of dropping
// them silently. W5-02 removes this file together with the guard.
const base = (extra: Record<string, unknown> = {}) => ({
  request_id: crypto.randomUUID(),
  workout_date_local: "2026-10-20",
  timezone: "Europe/Berlin",
  plan_version_id: "fixture-plan-v1",
  session_id: "fixture-push",
  source: "ui",
  ...extra,
});
const items = [
  { plan_item_id: "fixture-item-1", load_kg: 60 },
  { plan_item_id: "fixture-item-2", load_kg: 20 },
];
const cardio = () => ({
  request_id: crypto.randomUUID(),
  workout_date_local: "2026-10-20",
  timezone: "Europe/Berlin",
  source: "ui",
  session_name: "Rad",
  kind: "cardio",
});

describe("W5-01b: new log fields are refused until W5-02", () => {
  it.each([
    ["kind cardio", () => cardio()],
    ["minutes", () => ({ ...cardio(), minutes: 30 })],
    ["intensity", () => ({ ...cardio(), intensity: "easy" })],
    ["modality", () => ({ ...cardio(), modality: "bike" })],
    [
      "session_rpe on log_workout",
      () => base({ exercises: items, session_rpe: 7 }),
    ],
    [
      "duration_s on an exercise",
      () =>
        base({
          exercises: [{ plan_item_id: "fixture-item-1", duration_s: 30 }],
        }),
    ],
    [
      "duration_s on a set",
      () =>
        base({
          exercises: [
            {
              plan_item_id: "fixture-item-1",
              sets: [{ reps: 0, duration_s: 30 }],
            },
          ],
        }),
    ],
  ])("log_workout: %s", async (_name, make) => {
    const r = createFixtureLogging();
    const res = await r.service.execute("log_workout", make());
    expect(res.ok).toBe(false);
    expect(res.error?.code).toBe("VALIDATION_ERROR");
    expect(res.error?.message).toContain("nichts gespeichert");
    expect((await r.store.read()).workouts).toHaveLength(0);
  });

  it("complete_workout: session_rpe", async () => {
    const r = createFixtureLogging();
    const res = await r.service.execute("complete_workout", {
      request_id: crypto.randomUUID(),
      workout_id: "w",
      expected_row_revision: 1,
      session_rpe: 7,
    });
    expect(res.error?.code).toBe("VALIDATION_ERROR");
    expect(res.error?.message).toContain("nichts gespeichert");
  });

  it("update_set: duration_s", async () => {
    const r = createFixtureLogging();
    const res = await r.service.execute("update_set", {
      request_id: crypto.randomUUID(),
      set_id: "s",
      expected_row_revision: 1,
      changes: { duration_s: 30 },
    });
    expect(res.error?.code).toBe("VALIDATION_ERROR");
    expect(res.error?.message).toContain("nichts gespeichert");
  });

  it("log_workout_sets: set times", async () => {
    const r = createFixtureLogging();
    const res = await r.service.execute("log_workout_sets", {
      request_id: crypto.randomUUID(),
      workout_id: "w",
      source: "ui",
      sets: [
        {
          exercise_id: "fixture-bench",
          set_type: "working",
          reps: 0,
          reps_basis: "total",
          load_kg: null,
          load_basis: "total",
          implement_count: 1,
          execution_mode: "bilateral_simultaneous",
          side: "both",
          duration_s: 30,
        },
      ],
    });
    expect(res.error?.code).toBe("VALIDATION_ERROR");
    expect(res.error?.message).toContain("nichts gespeichert");
  });

  it("old input works as before", async () => {
    const r = createFixtureLogging();
    const res = await r.service.execute(
      "log_workout",
      base({ exercises: items }),
    );
    expect(res.error).toBeNull();
    expect(res.ok).toBe(true);
    expect((await r.store.read()).workouts).toHaveLength(1);
  });
});
