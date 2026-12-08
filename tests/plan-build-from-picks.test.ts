/**
 * W3-06 (ARN-WP): the whole plan from scaffold and picks. Properties only,
 * no planner numbers (OR-55 F15). The check of the result (`evaluatePlan`)
 * arrives with W3-01 to W3-04 and is wired in W3-07a; here the builder must
 * take what the model picked and leave the judgement to it.
 */
import { describe, expect, it } from "vitest";
import { candidatesFor } from "../src/analytics/planner/candidates";
import { traitsOf } from "../src/analytics/planner/exercise-traits";
import type { SlotPick } from "../src/analytics/planner/types";
import { buildPlanFromPicks } from "../src/server/plan/build-from-picks";
import {
  buildStoredScaffold,
  type PlannedScaffold,
} from "../src/server/plan/scaffold";
import { RunTypeSchema } from "../src/shared/run-contract";
import { PlannedExerciseInputSchema } from "../src/shared/plan-contract";
import { B_CASES, CATALOG, MON } from "./analytics-week-planner-fixtures";

const NOW = new Date("2026-12-04T09:00:00Z");

function scaffoldOf(id: string): PlannedScaffold {
  const c = B_CASES.find((b) => b.id === id)!;
  const built = buildStoredScaffold({
    profile: c.profile,
    mode: c.mode,
    catalog: CATALOG,
    plan_start_local: c.start ?? MON,
    now: NOW,
  });
  if (built.status !== "ok") throw new Error(`${id}: ${built.status}`);
  return built.scaffold;
}

describe.each(["B01", "B22"])("%s as a whole plan from the picks", (id) => {
  const scaffold = scaffoldOf(id);
  const t = scaffold.template;
  const built = buildPlanFromPicks(scaffold, [], CATALOG);

  it("fills every place with its first candidate and binds each position to its slot", () => {
    const placed = built.strength.flatMap((s) => s.exercises);
    expect(placed.length).toBeGreaterThan(0);
    const slotIds = new Set(
      t.sessions.flatMap((s) => s.slots.map((x) => x.slot_id)),
    );
    for (const position of placed) {
      expect(slotIds.has(position.slot_id)).toBe(true);
      expect(
        PlannedExerciseInputSchema.safeParse(
          Object.fromEntries(
            Object.entries(position).filter(([k]) => k !== "slot_id"),
          ),
        ).success,
      ).toBe(true);
    }
    // A place is used at most once, and nothing is left without a reason.
    expect(new Set(placed.map((p) => p.slot_id)).size).toBe(placed.length);
    expect(built.unknown_pick_slot_ids).toEqual([]);
    for (const slot of slotIds)
      expect(
        placed.some((p) => p.slot_id === slot) ||
          built.unfilled_slot_ids.includes(slot) ||
          scaffold.standard_week.days.some((d) =>
            d.strength?.slots.some(
              (s) => s.slot_id === slot && s.sets_target === 0,
            ),
          ),
      ).toBe(true);
    // Orders are 1..n per session, and every session keeps its template key.
    for (const session of built.strength) {
      expect(session.exercises.map((e) => e.exercise_order)).toEqual(
        session.exercises.map((_, i) => i + 1),
      );
      expect(
        t.sessions.some((s) => s.session_key === session.session_key),
      ).toBe(true);
    }
  });

  it("takes the weekdays, runs, cardio and mobility from the scaffold", () => {
    for (const session of built.strength) {
      const day = t.days.find((d) => d.session_key === session.session_key);
      if (day) expect(session.preferred_weekday).toBe(day.weekday);
    }
    expect(built.runs.map((r) => r.run_slot_id)).toEqual(
      t.runs.map((r) => r.run_slot_id),
    );
    // B22 trains strength and running (E5 1.3).
    if (id === "B22") expect(built.runs.length).toBeGreaterThan(0);
    for (const run of built.runs) {
      const slot = t.runs.find((r) => r.run_slot_id === run.run_slot_id)!;
      expect(run).toMatchObject({
        placement: slot.placement,
        is_race: slot.is_race,
        preferred_weekday: slot.weekday,
        after_session_key: slot.after_session_key,
      });
      expect(RunTypeSchema.safeParse(run.run_type).success).toBe(true);
    }
    expect(built.cardio.map((c) => c.cardio_slot_id)).toEqual(
      t.cardio.map((c) => c.cardio_slot_id),
    );
    expect(built.mobility.map((m) => m.mobility_slot_id)).toEqual(
      t.mobility.map((m) => m.mobility_slot_id),
    );
    // One order across every kind of session.
    const orders = [
      ...built.strength,
      ...built.runs,
      ...built.cardio,
      ...built.mobility,
    ].map((s) => s.session_order);
    expect(new Set(orders).size).toBe(orders.length);
  });

  it("is pure: the same input gives the same plan and the scaffold is not changed", () => {
    const before = JSON.stringify(scaffold);
    expect(buildPlanFromPicks(scaffold, [], CATALOG)).toEqual(built);
    expect(JSON.stringify(scaffold)).toBe(before);
  });
});

describe("picks", () => {
  const scaffold = scaffoldOf("B01");
  const session = scaffold.template.sessions[0]!;
  const slot = session.slots[0]!;
  const candidates = new Set(
    candidatesFor(slot, scaffold.profile, CATALOG, []).map(
      (c) => c.exercise_id,
    ),
  );

  it("takes a pick outside the candidates as it is (the check decides)", () => {
    const outside = CATALOG.find((e) => !candidates.has(e.exercise_id))!;
    const built = buildPlanFromPicks(
      scaffold,
      [{ slot_id: slot.slot_id, exercise_id: outside.exercise_id }],
      CATALOG,
    );
    const position = built.strength
      .flatMap((s) => s.exercises)
      .find((p) => p.slot_id === slot.slot_id)!;
    expect(position.exercise_id).toBe(outside.exercise_id);
  });

  it("keeps the user's own numbers and never mixes reps and seconds", () => {
    const picks: SlotPick[] = [
      {
        slot_id: slot.slot_id,
        exercise_id: [...candidates][0]!,
        target_sets: 5,
        rep_min: 3,
        rep_max: 5,
      },
    ];
    const position = buildPlanFromPicks(scaffold, picks, CATALOG)
      .strength.flatMap((s) => s.exercises)
      .find((p) => p.slot_id === slot.slot_id)!;
    expect(position).toMatchObject({
      target_sets: 5,
      rep_min: 3,
      rep_max: 5,
      target_seconds: null,
    });
  });

  it("lets the picked exercise's measure decide seconds or reps and reports a mismatch (OR-59 Nr. 1)", () => {
    const repsId = [...candidates].find(
      (id) =>
        traitsOf(CATALOG.find((e) => e.exercise_id === id)!).measure === "reps",
    )!;
    // A reps exercise with seconds in the pick stays a reps exercise.
    const asked = buildPlanFromPicks(
      scaffold,
      [{ slot_id: slot.slot_id, exercise_id: repsId, target_seconds: 40 }],
      CATALOG,
    );
    const position = asked.strength
      .flatMap((s) => s.exercises)
      .find((p) => p.slot_id === slot.slot_id)!;
    expect(position.target_seconds).toBeNull();
    expect(position.rep_min).not.toBeNull();
    expect(asked.measure_mismatch_slot_ids).toEqual([slot.slot_id]);
    // A hold exercise on a reps place is held for seconds, never for reps.
    const holdExercise = CATALOG.find(
      (e) => traitsOf(e).measure === "seconds",
    )!;
    const held = buildPlanFromPicks(
      scaffold,
      [{ slot_id: slot.slot_id, exercise_id: holdExercise.exercise_id }],
      CATALOG,
    );
    const holdPosition = held.strength
      .flatMap((s) => s.exercises)
      .find((p) => p.slot_id === slot.slot_id)!;
    expect(holdPosition).toMatchObject({
      target_seconds: traitsOf(holdExercise).hold_s,
      rep_min: null,
      rep_max: null,
    });
    expect(held.measure_mismatch_slot_ids).toEqual([slot.slot_id]);
    // A fitting pick reports nothing.
    expect(
      buildPlanFromPicks(
        scaffold,
        [{ slot_id: slot.slot_id, exercise_id: repsId }],
        CATALOG,
      ).measure_mismatch_slot_ids,
    ).toEqual([]);
  });

  it("reports a place picked twice and keeps the first pick (OR-59 Nr. 2)", () => {
    const [first, second] = [...candidates];
    const built = buildPlanFromPicks(
      scaffold,
      [
        { slot_id: slot.slot_id, exercise_id: first! },
        { slot_id: slot.slot_id, exercise_id: second ?? first! },
      ],
      CATALOG,
    );
    expect(built.duplicate_pick_slot_ids).toEqual([slot.slot_id]);
    expect(
      built.strength
        .flatMap((s) => s.exercises)
        .filter((p) => p.slot_id === slot.slot_id)
        .map((p) => p.exercise_id),
    ).toEqual([first]);
  });

  it("reports a pick on a place the week gives no sets instead of dropping it silently (OR-59 Nr. 2)", () => {
    const noSets: PlannedScaffold = {
      ...scaffold,
      standard_week: {
        ...scaffold.standard_week,
        days: scaffold.standard_week.days.map((d) =>
          d.strength
            ? {
                ...d,
                strength: {
                  ...d.strength,
                  slots: d.strength.slots.map((x) =>
                    x.slot_id === slot.slot_id ? { ...x, sets_target: 0 } : x,
                  ),
                },
              }
            : d,
        ),
      },
    };
    const built = buildPlanFromPicks(
      noSets,
      [{ slot_id: slot.slot_id, exercise_id: [...candidates][0]! }],
      CATALOG,
    );
    expect(built.zero_set_pick_slot_ids).toEqual([slot.slot_id]);
    expect(
      built.strength
        .flatMap((s) => s.exercises)
        .some((p) => p.slot_id === slot.slot_id),
    ).toBe(false);
    // Without a pick the empty place is no news.
    expect(
      buildPlanFromPicks(noSets, [], CATALOG).zero_set_pick_slot_ids,
    ).toEqual([]);
  });

  it("reports picks for places the scaffold does not have and builds them nowhere", () => {
    const built = buildPlanFromPicks(
      scaffold,
      [{ slot_id: "S99-1", exercise_id: [...candidates][0]! }],
      CATALOG,
    );
    expect(built.unknown_pick_slot_ids).toEqual(["S99-1"]);
    expect(
      built.strength
        .flatMap((s) => s.exercises)
        .some((p) => p.slot_id === "S99-1"),
    ).toBe(false);
  });

  it("leaves a place without pick and candidate unfilled instead of inventing one", () => {
    const built = buildPlanFromPicks(scaffold, [], []);
    expect(built.strength).toEqual([]);
    expect(built.unfilled_slot_ids.length).toBeGreaterThan(0);
  });
});

describe("superset pairs in the built plan (I-16, OR-68)", () => {
  /** B01 with the first session's pairs set to `pairs` (slot indexes). */
  const withPairs = (pairs: Array<[number, number | string]>) => {
    const scaffold = structuredClone(scaffoldOf("B01")) as PlannedScaffold;
    const session = scaffold.template.sessions[0]!;
    const id = (i: number | string) =>
      typeof i === "string" ? i : session.slots[i]!.slot_id;
    session.superset_pairs = pairs.map(([a, b]) => [id(a), id(b)]);
    const built = buildPlanFromPicks(scaffold, [], CATALOG);
    return built.strength.find((s) => s.session_key === session.session_key)!
      .exercises;
  };

  it("keeps a pair of two neighbouring places", () => {
    const exercises = withPairs([[0, 1]]);
    expect(exercises[0]!.superset_group).toBe(1);
    expect(exercises[1]!.superset_group).toBe(1);
  });

  it("leaves the group out when the places are not neighbours", () => {
    const exercises = withPairs([[0, 2]]);
    expect(exercises.every((e) => e.superset_group === undefined)).toBe(true);
  });

  it("leaves the group out when only one member was built", () => {
    const exercises = withPairs([[0, "slot-that-was-skipped"]]);
    expect(exercises.every((e) => e.superset_group === undefined)).toBe(true);
  });
});

describe("no exercise twice in a session (stress test 13)", () => {
  const scaffold = scaffoldOf("B01");
  const free = buildPlanFromPicks(scaffold, [], CATALOG);
  const [first, second] = free.strength[0]!.exercises;
  const sessionOf = (built: typeof free) => built.strength[0]!.exercises;

  it("reports the second place that names the same exercise", () => {
    const built = buildPlanFromPicks(
      scaffold,
      [
        { slot_id: first!.slot_id, exercise_id: first!.exercise_id },
        { slot_id: second!.slot_id, exercise_id: first!.exercise_id },
      ],
      CATALOG,
    );
    expect(built.repeated_exercise_slot_ids).toEqual([second!.slot_id]);
    expect(free.repeated_exercise_slot_ids).toEqual([]);
  });

  it("fills an unpicked place around a pick instead of doubling it", () => {
    const built = buildPlanFromPicks(
      scaffold,
      [{ slot_id: second!.slot_id, exercise_id: first!.exercise_id }],
      CATALOG,
    );
    const ids = sessionOf(built).map((e) => e.exercise_id);
    expect(new Set(ids).size).toBe(ids.length);
    expect(built.repeated_exercise_slot_ids).toEqual([]);
  });
});
