import { describe, expect, test } from "vitest";
import {
  LADDERS,
  ladderStep,
  type LadderSession,
  type LadderStepInput,
} from "../src/analytics/planner/ladder";
import { STARTER_EXERCISES } from "../src/shared/exercise-starter-catalog";

const session = (
  date: string,
  reps: Array<number | null>,
  extra: Partial<LadderSession> = {},
): LadderSession => ({
  date_local: date,
  lighter: false,
  sets: reps.map((r) => ({ reps: r, hold_s: null, reps_clean: null })),
  effort_rir: null,
  ...extra,
});
const hold = (date: string, secs: Array<number | null>): LadderSession => ({
  date_local: date,
  lighter: false,
  sets: secs.map((s) => ({ reps: null, hold_s: s, reps_clean: null })),
  effort_rir: null,
});
const input = (over: Partial<LadderStepInput>): LadderStepInput => ({
  exercise_id: "push-up",
  sessions: [],
  rep_max: 15,
  hold_max_s: null,
  is_leg: false,
  allowed: () => true,
  pain_reported: false,
  ...over,
});

describe("LADDERS", () => {
  test("every id is in the catalog", () => {
    const catalog = new Set(STARTER_EXERCISES.map((e) => e.exercise_id));
    for (const [name, steps] of Object.entries(LADDERS))
      for (const id of steps)
        expect(catalog.has(id), `${name}: ${id}`).toBe(true);
  });
});

describe("ladderStep", () => {
  const top = [
    session("2026-11-10", [15, 15, 15]),
    session("2026-11-06", [15, 15, 16]),
  ];
  test("steps up after the top twice in a row", () => {
    const r = ladderStep(input({ sessions: top, rep_min: 8 }));
    expect(r).toMatchObject({
      status: "step_up",
      reason: "ceiling_reached_twice",
      to_id: "decline-push-up",
      restart: { reps_min: 8, hold_s: null },
    });
  });
  test("stays with one session at the top, or an unknown value", () => {
    expect(ladderStep(input({ sessions: top.slice(0, 1) })).reason).toBe(
      "too_few_sessions",
    );
    const unknown = [session("2026-11-10", [15, null]), top[1]];
    expect(ladderStep(input({ sessions: unknown })).status).toBe("stay");
  });
  test("a lighter session neither counts nor breaks the streak", () => {
    const light = session("2026-11-08", [8, 8], { lighter: true });
    const r = ladderStep(input({ sessions: [top[0], light, top[1]] }));
    expect(r.status).toBe("step_up");
  });
  test("no step up with a pain report", () => {
    const r = ladderStep(input({ sessions: top, pain_reported: true }));
    expect(r).toMatchObject({ status: "stay", reason: "pain_reported" });
  });
  test("steps over steps that are not allowed", () => {
    const r = ladderStep(
      input({ sessions: top, allowed: (id) => id !== "decline-push-up" }),
    );
    expect(r.to_id).toBe("close-grip-push-up");
  });
  test("last step or nothing allowed: an intermediate variation, not on lighter days", () => {
    const last = ladderStep(
      input({ exercise_id: "archer-push-up", sessions: top }),
    );
    expect(last).toMatchObject({
      status: "stay",
      reason: "intermediate_variation",
      intermediate: "eccentric_3s",
    });
    const lightFirst = ladderStep(
      input({
        exercise_id: "archer-push-up",
        sessions: [{ ...top[0], lighter: true }, ...top],
      }),
    );
    expect(lightFirst.reason).toBe("last_step");
    expect(lightFirst.intermediate).toBeNull();
    const none = ladderStep(input({ sessions: top, allowed: () => false }));
    expect(none.intermediate).toBe("eccentric_3s");
  });
  test("more than 25 clean reps (legs 30) steps up at once, as a working set with RIR <= 2", () => {
    const clean = (n: number) => [
      {
        ...session("2026-11-10", [12]),
        sets: [{ reps: 12, hold_s: null, reps_clean: n }],
      },
    ];
    expect(ladderStep(input({ sessions: clean(26) }))).toMatchObject({
      status: "step_up",
      reason: "reps_clean_over_limit",
      counts_as_working_set_rir_max: 2,
    });
    expect(ladderStep(input({ sessions: clean(25) })).status).toBe("stay");
    const legs = (n: number) =>
      ladderStep(
        input({
          exercise_id: "bodyweight-squat",
          is_leg: true,
          sessions: clean(n),
        }),
      );
    expect(legs(30).status).toBe("stay");
    expect(legs(31).status).toBe("step_up");
  });
  test("a hold exercise reads hold_s", () => {
    const r = ladderStep(
      input({
        exercise_id: "plank",
        rep_max: null,
        hold_max_s: 45,
        hold_min_s: 20,
        sessions: [hold("2026-11-10", [45, 46]), hold("2026-11-06", [50])],
      }),
    );
    expect(r).toMatchObject({
      status: "step_up",
      to_id: "hollow-hold",
      restart: { reps_min: null, hold_s: 20 },
    });
    const short = ladderStep(
      input({
        exercise_id: "plank",
        rep_max: null,
        hold_max_s: 45,
        sessions: [hold("2026-11-10", [45, 30]), hold("2026-11-06", [45])],
      }),
    );
    expect(short.status).toBe("stay");
  });
  test("an exercise that is on no ladder, and no ceiling", () => {
    expect(
      ladderStep(input({ exercise_id: "bench-press", sessions: top })).status,
    ).toBe("not_on_ladder");
    expect(ladderStep(input({ sessions: top, rep_max: null })).reason).toBe(
      "no_ceiling",
    );
  });
});
