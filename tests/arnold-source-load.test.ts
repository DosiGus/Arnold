/**
 * W6-03b (OR-82): the week load counts own cardio, the recorded run effort and
 * mobility (0 AU); unknown stays unknown, route v1 gets no new field.
 */
import { describe, expect, it } from "vitest";
import { storeSource } from "../src/server/arnold-source";
import { weekLoadFor } from "../src/server/workout/recap";
import {
  weekLoadExtrasOf,
  type WeekLoadExtras,
} from "../src/analytics/planner/week-load";
import { demoHistoryDataset } from "../src/server/plan/demo-history";
import type { ArnoldDataset } from "../src/shared/arnold-schema-v1";

// 2026-10-26 is a Monday.
const REF = "2026-10-29";
const stamp = (day: string) => `${day}T10:00:00.000Z`;

const workout = (
  id: string,
  day: string,
  type: "cardio" | "run" | "mobility",
  extra: Record<string, unknown> = {},
) => ({
  workout_id: id,
  workout_date_local: day,
  status: "completed",
  activity_type: type,
  created_at_utc: stamp(day),
  updated_at_utc: stamp(day),
  ...extra,
});

function base(extra: Record<string, unknown>): ArnoldDataset {
  return {
    workouts: [],
    sets: [],
    plans: [
      {
        plan_version_id: "pv",
        status: "active",
        week_scaffold: { kind: "planned", reference_load_au: 300 },
      },
    ],
    ...extra,
  } as unknown as ArnoldDataset;
}

const cardio = (id: string, minutes: number | undefined, intensity?: string) =>
  ({
    workout_id: id,
    activity_type: "cardio",
    result_source: "chat",
    ...(minutes === undefined ? {} : { minutes }),
    ...(intensity ? { intensity } : {}),
  }) as const;

describe("week load: cardio, run effort, mobility (W6-03b)", () => {
  it("own cardio counts with the session RPE, else the planned RPE by intensity", () => {
    const dataset = base({
      workouts: [
        workout("c1", "2026-10-26", "cardio", { session_rpe: 5 }),
        workout("c2", "2026-10-27", "cardio"),
      ],
      cardioResults: [cardio("c1", 30, "easy"), cardio("c2", 40, "hard")],
    });
    const load = weekLoadFor(dataset, REF);
    // 5 x 30 (recorded) + 7 x 40 (hard, planned).
    expect(load?.week_load_au).toBe(430);
    expect(load?.sessions.map((s) => s.rpe_source)).toEqual([
      "session_rpe",
      "planned",
    ]);
  });

  it("a cardio unit without minutes is unknown, not 0", () => {
    const dataset = base({
      workouts: [workout("c1", "2026-10-26", "cardio")],
      cardioResults: [cardio("c1", undefined, "easy")],
    });
    expect(weekLoadFor(dataset, REF)).toBeUndefined();
  });

  it("a run uses its recorded RPE, else the planned RPE by type", () => {
    const run = (id: string, rpe: number | null) => ({
      workout_id: id,
      run_type: "base",
      rpe,
    });
    const inputs = (id: string, day: string) => ({
      workout_id: id,
      date: day,
      run_type: "base",
      distance_m: 8000,
      duration_s: 3600,
      hr_avg_bpm: null,
    });
    const dataset = base({
      runs: [run("r1", 6), run("r2", null)],
      runScoreInputs: [inputs("r1", "2026-10-26"), inputs("r2", "2026-10-28")],
    });
    const load = weekLoadFor(dataset, REF);
    // 6 x 60 recorded + 3 x 60 planned (easy run).
    expect(load?.week_load_au).toBe(540);
    expect(load?.sessions.map((s) => s.rpe_source)).toEqual([
      "run_rpe",
      "planned",
    ]);
  });

  it("mobility is a known 0 AU and adds nothing", () => {
    const dataset = base({
      workouts: [
        workout("m1", "2026-10-26", "mobility"),
        workout("c1", "2026-10-27", "cardio", { session_rpe: 4 }),
      ],
      cardioResults: [cardio("c1", 30)],
    });
    const load = weekLoadFor(dataset, REF);
    expect(load?.week_load_au).toBe(120);
    expect(load?.sessions.find((s) => s.kind === "mobility")).toMatchObject({
      load_au: 0,
      rpe_source: "none",
    });
  });

  it("without any data there is no week load", () => {
    expect(weekLoadFor(base({}), REF)).toBeUndefined();
  });

  it("carried extras give the same result as reading the raw dataset", () => {
    const raw = base({
      workouts: [workout("c1", "2026-10-26", "cardio", { session_rpe: 5 })],
      cardioResults: [cardio("c1", 30)],
    });
    const carried = {
      ...base({}),
      weekLoadExtras: weekLoadExtrasOf(raw),
    } as ArnoldDataset;
    expect(weekLoadFor(carried, REF)).toEqual(weekLoadFor(raw, REF));
  });
});

describe("the store source carries the extras (W6-03b)", () => {
  const sourceOf = (dataset: ArnoldDataset) =>
    storeSource({ read: async () => dataset } as never, {
      synthetic: true,
      label: "t",
      description: "t",
    });
  const NOW = new Date("2026-10-29T12:00:00Z");

  it("the extras are not enumerable, so readers and comparisons see the dataset as before", async () => {
    const loaded = await sourceOf(demoHistoryDataset(REF, NOW)).load();
    expect(Object.keys(loaded.dataset)).not.toContain("weekLoadExtras");
    expect({ ...loaded.dataset }).not.toHaveProperty("weekLoadExtras");
  });

  it("carries done cardio next to the strength view", async () => {
    const demo = demoHistoryDataset(REF, NOW);
    const day = "2026-10-27";
    const dataset = {
      ...demo,
      workouts: [
        ...demo.workouts,
        {
          ...demo.workouts[0],
          workout_id: "c_extra",
          workout_date_local: day,
          activity_type: "cardio",
          session_rpe: 5,
          started_at_utc: null,
          ended_at_utc: null,
          plan_version_id: null,
          session_id: null,
          row_revision: 1,
        },
      ],
      cardioResults: [
        ...(demo.cardioResults ?? []),
        {
          ...cardio("c_extra", 30, "easy"),
          created_at_utc: stamp(day),
          updated_at_utc: stamp(day),
          row_revision: 1,
        },
      ],
    } as unknown as ArnoldDataset;
    const loaded = await sourceOf(dataset).load();
    const extras = (loaded.dataset as { weekLoadExtras?: WeekLoadExtras })
      .weekLoadExtras;
    expect(extras?.cardio).toContainEqual({
      date_local: day,
      minutes: 30,
      intensity: "easy",
      session_rpe: 5,
    });
  });
});
