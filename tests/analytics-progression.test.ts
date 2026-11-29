import { describe, expect, it } from "vitest";
import {
  deloadLoad,
  effortOf,
  recommendProgression,
  sessionsToBuildOn,
  stalledSessions,
  weightStep,
  type ProgressionInput,
  type ProgressionSession,
} from "../src/analytics/progression";

type Set = { reps: number; load_kg: number | null; side?: string };

/** Sessions newest first: one entry per session, `[load, reps...]`. */
const sessions = (
  ...list: [number | null, ...number[]][]
): ProgressionSession<Set>[] =>
  list.map(([load, ...reps], i) => ({
    date: `2026-11-${String(20 - i).padStart(2, "0")}`,
    sets: reps.map((r) => ({ reps: r, load_kg: load, side: "both" })),
  }));

const barbell = (
  list: ProgressionSession<Set>[],
  over: Partial<ProgressionInput<Set>> = {},
): ProgressionInput<Set> => ({
  sessions: list,
  load_basis: "total",
  rep_min: 8,
  rep_max: 10,
  step_kg: 2.5,
  ...over,
});

const recommended = (input: ProgressionInput<Set>) => {
  const result = recommendProgression(input);
  if (result.status !== "recommended")
    throw new Error(`not recommended: ${result.reason}`);
  return result;
};

describe("double progression", () => {
  it("adds one step and goes back to the bottom when every set reached the top", () => {
    const r = recommended(barbell(sessions([80, 10, 10, 10])));
    expect(r.progression.decision).toBe("increase");
    expect(r.progression.reason).toBe("all_sets_at_top");
    expect(r.progression.change_kg).toBe(2.5);
    expect(r.sets).toEqual([
      { reps: 8, load_kg: 82.5, side: "both" },
      { reps: 8, load_kg: 82.5, side: "both" },
      { reps: 8, load_kg: 82.5, side: "both" },
    ]);
    expect(r.progression.last_sets).toEqual([
      { reps: 10, load_kg: 80 },
      { reps: 10, load_kg: 80 },
      { reps: 10, load_kg: 80 },
    ]);
    expect(r.progression.last_date).toBe("2026-11-20");
  });

  it("keeps the weight and asks for one more repetition per set within the range", () => {
    const r = recommended(barbell(sessions([80, 10, 9, 8])));
    expect(r.progression.decision).toBe("more_reps");
    expect(r.progression.change_kg).toBe(0);
    expect(r.sets.map((s) => [s.load_kg, s.reps])).toEqual([
      [80, 10],
      [80, 10],
      [80, 9],
    ]);
  });

  it("never asks for more than the top of the range", () => {
    const r = recommended(barbell(sessions([80, 12, 10, 7])));
    expect(r.progression.decision).toBe("more_reps");
    expect(r.sets.map((s) => s.reps)).toEqual([10, 10, 8]);
  });

  it("treats a fixed number of repetitions as a range of one", () => {
    const top = recommended(
      barbell(sessions([60, 5, 5, 5]), { rep_min: 5, rep_max: 5 }),
    );
    expect(top.progression.decision).toBe("increase");
    expect(top.sets.map((s) => [s.load_kg, s.reps])[0]).toEqual([62.5, 5]);
    const onlyMax = recommended(
      barbell(sessions([60, 10, 10]), { rep_min: null, rep_max: 10 }),
    );
    expect(onlyMax.progression).toMatchObject({ rep_min: 10, rep_max: 10 });
    expect(onlyMax.progression.decision).toBe("increase");
  });

  it("raises every set of a pyramid by the same step", () => {
    const r = recommended(
      barbell([
        {
          date: "2026-11-20",
          sets: [
            { reps: 10, load_kg: 60 },
            { reps: 10, load_kg: 65 },
            { reps: 10, load_kg: 70 },
          ],
        },
      ]),
    );
    expect(r.sets.map((s) => s.load_kg)).toEqual([62.5, 67.5, 72.5]);
  });

  it("uses the equipment's step and never drifts off two decimals", () => {
    const dumbbell = recommended(
      barbell(sessions([22, 12, 12]), {
        load_basis: "per_implement",
        rep_min: 10,
        rep_max: 12,
        step_kg: 2,
      }),
    );
    expect(dumbbell.sets[0]).toMatchObject({ load_kg: 24, reps: 10 });
    const odd = recommended(barbell(sessions([47.3, 10, 10])));
    expect(odd.sets[0].load_kg).toBe(49.8);
  });
});

describe("when the weight goes down", () => {
  it("takes about 10 % off after missing the range twice", () => {
    const r = recommended(barbell(sessions([80, 6, 6, 5], [80, 7, 6, 6])));
    expect(r.progression.decision).toBe("reduce");
    expect(r.progression.reason).toBe("missed_range");
    expect(r.progression.change_kg).toBe(-7.5);
    expect(r.sets.map((s) => [s.load_kg, s.reps])).toEqual([
      [72.5, 8],
      [72.5, 8],
      [72.5, 8],
    ]);
  });

  it("gives a single bad day another try", () => {
    const r = recommended(barbell(sessions([80, 6, 6, 5], [80, 9, 9, 8])));
    expect(r.progression.decision).toBe("more_reps");
    expect(r.sets.map((s) => s.reps)).toEqual([7, 7, 6]);
  });

  it("counts a session as missed only when most sets fell short", () => {
    const r = recommended(barbell(sessions([80, 8, 8, 6], [80, 8, 8, 6])));
    expect(r.progression.decision).not.toBe("reduce");
  });

  it("deloads after three sessions without progress at the same weight", () => {
    // Oldest to newest 24 → 24 → 25 → 25 reps: the gain two sessions ago
    // ends the count at one.
    const list = sessions(
      [80, 9, 8, 8],
      [80, 9, 8, 8],
      [80, 8, 8, 8],
      [80, 8, 8, 8],
    );
    expect(stalledSessions(list)).toBe(1);
    expect(recommended(barbell(list)).progression.decision).toBe("more_reps");
    // A worse session is no progress either.
    expect(
      stalledSessions(
        sessions([80, 9, 8, 8], [80, 9, 8, 8], [80, 9, 9, 8], [80, 9, 9, 8]),
      ),
    ).toBe(3);

    const flat = sessions(
      [80, 9, 8, 8],
      [80, 9, 8, 8],
      [80, 9, 8, 8],
      [80, 9, 8, 8],
    );
    expect(stalledSessions(flat)).toBe(3);
    const r = recommended(barbell(flat));
    expect(r.progression).toMatchObject({
      decision: "reduce",
      reason: "stalled",
      stalled_sessions: 3,
    });
    expect(r.sets[0]).toMatchObject({ load_kg: 72.5, reps: 8 });
  });

  it("never deloads twice in a row: a lighter session starts a new count", () => {
    const list = sessions(
      [72.5, 9, 8, 8],
      [80, 9, 8, 8],
      [80, 9, 8, 8],
      [80, 9, 8, 8],
    );
    expect(stalledSessions(list)).toBe(0);
    expect(recommended(barbell(list)).progression.decision).toBe("more_reps");
  });

  it("does not count a heavier session as a stall", () => {
    const list = sessions([82.5, 8, 8, 8], [80, 10, 10, 10]);
    expect(stalledSessions(list)).toBe(0);
  });

  it("keeps the lightest step and builds repetitions instead of going to zero", () => {
    expect(deloadLoad(80, 2.5)).toBe(72.5);
    expect(deloadLoad(6, 2)).toBe(4);
    expect(deloadLoad(2, 2)).toBeNull();
    const r = recommended(
      barbell(sessions([2, 5, 5], [2, 5, 5]), {
        load_basis: "per_implement",
        step_kg: 2,
      }),
    );
    expect(r.progression.decision).toBe("more_reps");
    expect(r.sets.map((s) => [s.load_kg, s.reps])).toEqual([
      [2, 6],
      [2, 6],
    ]);
  });
});

describe("bodyweight and assistance", () => {
  const body = (list: ProgressionSession<Set>[]) =>
    barbell(list, { load_basis: "bodyweight_only", rep_min: 8, rep_max: 12 });

  it("progresses by repetitions and says when the top is reached", () => {
    const more = recommended(body(sessions([null, 10, 9])));
    expect(more.progression.decision).toBe("more_reps");
    expect(more.sets).toEqual([
      { reps: 11, load_kg: null, side: "both" },
      { reps: 10, load_kg: null, side: "both" },
    ]);
    const top = recommended(body(sessions([null, 12, 13])));
    expect(top.progression.decision).toBe("top_reached");
    expect(top.progression.change_kg).toBe(0);
    expect(top.sets.map((s) => s.reps)).toEqual([12, 12]);
  });

  it("never takes weight off a person", () => {
    const r = recommended(body(sessions([null, 4, 4], [null, 4, 4])));
    expect(r.progression.decision).toBe("more_reps");
    expect(r.sets.every((s) => s.load_kg === null)).toBe(true);
  });

  it("treats assistance like bodyweight", () => {
    const r = recommended(
      barbell(sessions([20, 10, 10]), { load_basis: "assistance" }),
    );
    expect(r.progression.decision).toBe("top_reached");
    expect(r.sets[0].load_kg).toBe(20);
  });

  it("adds weight to an added-load exercise like to a barbell", () => {
    const r = recommended(
      barbell(sessions([0, 10, 10]), { load_basis: "added" }),
    );
    expect(r.progression.decision).toBe("increase");
    expect(r.sets[0].load_kg).toBe(2.5);
    const light = recommended(
      barbell(sessions([0, 5, 5], [0, 5, 5]), { load_basis: "added" }),
    );
    expect(light.progression.decision).toBe("more_reps");
  });
});

describe("no recommendation without a sound basis", () => {
  it("needs history, a range and known weights", () => {
    expect(recommendProgression(barbell([]))).toEqual({
      status: "not_available",
      reason: "no_history",
    });
    expect(
      recommendProgression(
        barbell(sessions([80, 10]), { rep_min: null, rep_max: null }),
      ),
    ).toEqual({ status: "not_available", reason: "no_rep_range" });
    expect(
      recommendProgression(
        barbell(sessions([80, 10]), { rep_min: 12, rep_max: 8 }),
      ),
    ).toEqual({ status: "not_available", reason: "no_rep_range" });
    expect(recommendProgression(barbell(sessions([null, 10, 10])))).toEqual({
      status: "not_available",
      reason: "load_unknown",
    });
  });

  it("is deterministic and leaves its input untouched", () => {
    const input = barbell(sessions([80, 10, 10, 10], [77.5, 10, 10, 10]));
    const copy = structuredClone(input);
    expect(recommendProgression(input)).toEqual(recommendProgression(input));
    expect(input).toEqual(copy);
  });
});

describe("weight steps", () => {
  it("follow the equipment, else the load basis", () => {
    expect(weightStep("Langhantel", "total")).toBe(2.5);
    expect(weightStep("Kurzhantel", "per_implement")).toBe(2);
    expect(weightStep("Kurzhantel", "total")).toBe(2);
    expect(weightStep("Maschine", "machine_display")).toBe(5);
    expect(weightStep("Kabelzug", "machine_display")).toBe(2.5);
    expect(weightStep("Kettlebell", "total")).toBe(4);
    expect(weightStep("Spezialstange", "total")).toBe(2.5);
    expect(weightStep("Eigenes Gerät", "machine_display")).toBe(5);
    expect(weightStep("", "per_implement")).toBe(2);
  });
});

describe("effort: repetitions in reserve after the last set (1.1.0)", () => {
  /** The newest session with a reported effort; older ones as given. */
  const felt = (
    rir: number | null,
    ...list: [number | null, ...number[]][]
  ): ProgressionSession<Set>[] =>
    sessions(...list).map((s, i) => (i === 0 ? { ...s, effort_rir: rir } : s));

  it("classifies the reported effort against the target, never without a report", () => {
    expect(effortOf(null, 2)).toBeNull();
    expect(effortOf(undefined, null)).toBeNull();
    expect(effortOf(3, 2)).toBe("easy");
    expect(effortOf(3, null)).toBe("easy");
    expect(effortOf(2, 2)).toBe("on_target");
    expect(effortOf(1, 2)).toBe("on_target");
    expect(effortOf(0, 2)).toBe("limit");
    // To the limit on purpose is on target, and 3 in reserve is the plan at 3.
    expect(effortOf(0, 0)).toBe("on_target");
    expect(effortOf(3, 3)).toBe("on_target");
    expect(effortOf(4, 3)).toBe("easy");
  });

  it("changes nothing when no effort was reported", () => {
    const r = recommended(barbell(sessions([80, 10, 10, 10])));
    expect(r.progression).toMatchObject({
      version: "1.2.0",
      effort: null,
      target_rir: 2,
      change_kg: 2.5,
    });
  });

  it("takes two steps when the top of the range was clearly easy and the jump stays moderate", () => {
    const r = recommended(barbell(felt(3, [80, 10, 10, 10])));
    expect(r.progression).toMatchObject({
      decision: "increase",
      effort: "easy",
      change_kg: 5,
    });
    expect(r.sets.map((s) => [s.load_kg, s.reps])).toEqual([
      [85, 8],
      [85, 8],
      [85, 8],
    ]);
  });

  it("stays at one step when two would be more than about 10 %", () => {
    const r = recommended(barbell(felt(3, [40, 10, 10, 10])));
    expect(r.progression).toMatchObject({ effort: "easy", change_kg: 2.5 });
  });

  it("asks for two more repetitions per set when the range was clearly easy", () => {
    const r = recommended(barbell(felt(4, [80, 8, 8, 9])));
    expect(r.progression).toMatchObject({
      decision: "more_reps",
      effort: "easy",
    });
    expect(r.sets.map((s) => s.reps)).toEqual([10, 10, 10]);
  });

  it("adds one repetition on one set only when the last set was at the limit", () => {
    const r = recommended(barbell(felt(0, [80, 10, 9, 8])));
    expect(r.progression).toMatchObject({
      decision: "more_reps",
      effort: "limit",
    });
    expect(r.sets.map((s) => s.reps)).toEqual([10, 10, 8]);
  });

  it("still raises the weight at the top of the range when it was at the limit", () => {
    const r = recommended(barbell(felt(0, [80, 10, 10, 10])));
    expect(r.progression).toMatchObject({
      decision: "increase",
      effort: "limit",
      change_kg: 2.5,
    });
  });

  it("deloads one session earlier when the sessions without progress were at the limit", () => {
    const list = sessions([80, 9, 8, 8], [80, 9, 8, 8], [80, 9, 8, 8]).map(
      (s, i) => (i < 2 ? { ...s, effort_rir: 0 } : s),
    );
    const r = recommended(barbell(list));
    expect(r.progression).toMatchObject({
      decision: "reduce",
      reason: "stalled",
      stalled_sessions: 2,
    });
    // Without the report the same history is not yet a stall.
    expect(
      recommended(
        barbell(sessions([80, 9, 8, 8], [80, 9, 8, 8], [80, 9, 8, 8])),
      ).progression.decision,
    ).toBe("more_reps");
  });

  it("does not deload for no progress when the last session was clearly easy", () => {
    const list = felt(
      3,
      [80, 9, 9, 9],
      [80, 9, 9, 9],
      [80, 9, 9, 9],
      [80, 9, 9, 9],
    );
    const r = recommended(barbell(list));
    expect(r.progression).toMatchObject({
      decision: "more_reps",
      effort: "easy",
      stalled_sessions: 3,
    });
    expect(r.sets.map((s) => s.reps)).toEqual([10, 10, 10]);
  });

  it("uses the plan's own target", () => {
    // To the limit on purpose is as planned for a target of 0.
    const hard = recommended(
      barbell(felt(0, [80, 9, 9, 8]), { target_rir: 0 }),
    );
    expect(hard.progression).toMatchObject({
      effort: "on_target",
      target_rir: 0,
    });
    expect(hard.sets.map((s) => s.reps)).toEqual([10, 10, 9]);
  });

  it("applies to bodyweight exercises by repetitions", () => {
    const r = recommended({
      sessions: felt(3, [null, 8, 8, 7]),
      load_basis: "bodyweight_only",
      rep_min: 6,
      rep_max: 12,
      step_kg: 0,
    });
    expect(r.sets.map((s) => s.reps)).toEqual([10, 10, 9]);
  });
});

describe("lighter week: never built on (1.2.0)", () => {
  const lighter = (s: ProgressionSession<Set>): ProgressionSession<Set> => ({
    ...s,
    lighter: true,
  });

  it("looks only at the normal sessions since the last lighter week", () => {
    const [a, b, c, d] = sessions([80, 9], [80, 9], [80, 9], [80, 9]);
    expect(sessionsToBuildOn([a, b, c, d])).toEqual([a, b, c, d]);
    expect(sessionsToBuildOn([a, b, lighter(c), d])).toEqual([a, b]);
    // Right after a lighter week: only the last normal session.
    expect(sessionsToBuildOn([lighter(a), b, c, d])).toEqual([b]);
    expect(sessionsToBuildOn([lighter(a), lighter(b)])).toEqual([]);
  });

  it("starts from the last normal session, not from the lighter one", () => {
    const [light, ...before] = sessions(
      [80, 8, 8],
      [80, 9, 9, 9],
      [80, 9, 9, 8],
    );
    const r = recommended(barbell([lighter(light), ...before]));
    expect(r.progression.last_date).toBe(before[0].date);
    expect(r.progression.decision).toBe("more_reps");
    expect(r.sets.map((s) => s.reps)).toEqual([10, 10, 10]);
  });

  it("follows a lighter week with a fresh try instead of a lighter weight", () => {
    const stuck = sessions(
      [80, 9, 9, 9],
      [80, 9, 9, 9],
      [80, 9, 9, 9],
      [80, 9, 9, 9],
    );
    expect(recommended(barbell(stuck)).progression.decision).toBe("reduce");
    const [light, ...before] = sessions(
      [80, 8, 8],
      [80, 9, 9, 9],
      [80, 9, 9, 9],
      [80, 9, 9, 9],
      [80, 9, 9, 9],
    );
    const r = recommended(barbell([lighter(light), ...before]));
    expect(r.progression.decision).toBe("more_reps");
    expect(r.progression.stalled_sessions).toBe(0);
  });

  it("does not count misses from before the lighter week", () => {
    const [light, ...before] = sessions(
      [80, 6, 6],
      [80, 6, 6, 6],
      [80, 6, 6, 6],
    );
    expect(recommended(barbell(before)).progression.decision).toBe("reduce");
    expect(
      recommended(barbell([lighter(light), ...before])).progression.decision,
    ).toBe("more_reps");
  });

  it("has nothing to recommend from lighter sessions alone", () => {
    const [light] = sessions([80, 8, 8]);
    expect(recommendProgression(barbell([lighter(light)]))).toEqual({
      status: "not_available",
      reason: "no_history",
    });
  });
});
