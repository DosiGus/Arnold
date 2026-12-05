import { describe, expect, test } from "vitest";
import {
  detectPlateaus,
  type PlateauExerciseInput,
  type PlateauInput,
} from "../src/analytics/planner/plateau";

const TODAY = "2026-12-01";
const row = (
  date_local: string,
  best: number | null,
  effort: "easy" | "on_target" | "limit" | null = "on_target",
) => ({ date_local, best, effort, lighter: false });
/** An exercise that stood still: best 600 ten weeks ago, 600 at most since. */
const stuck = (
  over: Partial<PlateauExerciseInput> = {},
): PlateauExerciseInput => ({
  exercise_id: "bench-press",
  weeks_in_plan: 10,
  sessions: [
    row("2026-11-24", 600),
    row("2026-11-10", 580),
    row("2026-10-20", 590),
    row("2026-09-15", 600),
  ],
  last_reduction_local: null,
  verdict: null,
  rest_finding: null,
  favourite: false,
  swap_candidate: "incline-bench-press",
  rep_range: "6-8",
  ...over,
});
const input = (over: Partial<PlateauInput> = {}): PlateauInput => ({
  today_local: TODAY,
  planned_last_4_weeks: 12,
  done_last_4_weeks: 10,
  reentry_active: false,
  beginner: false,
  weeks_since_start: 30,
  fatigue: { judged: 0, strained: 0 },
  volume_room: {},
  exercises: [stuck()],
  ...over,
});

describe("detectPlateaus", () => {
  test("a plateau needs the full window of 6 weeks without a new best", () => {
    const r = detectPlateaus(input());
    expect(r.eligible).toBe(true);
    expect(r.plateaus).toEqual(["bench-press"]);
    expect(r.findings[0]).toMatchObject({ stage: 4, kind: "swap_variant" });
    const young = detectPlateaus(
      input({ exercises: [stuck({ weeks_in_plan: 5 })] }),
    );
    expect(young.plateaus).toEqual([]);
    const better = stuck();
    better.sessions[1] = row("2026-11-10", 640);
    expect(detectPlateaus(input({ exercises: [better] })).plateaus).toEqual([]);
  });
  test("blocked below 75 % adherence, during re-entry, when it felt easy or is too new", () => {
    expect(detectPlateaus(input({ done_last_4_weeks: 8 })).blocked_by).toBe(
      "adherence_low",
    );
    expect(detectPlateaus(input({ done_last_4_weeks: 9 })).eligible).toBe(true);
    expect(detectPlateaus(input({ reentry_active: true }))).toMatchObject({
      eligible: false,
      blocked_by: "reentry",
    });
    const easy = stuck();
    easy.sessions[0] = row("2026-11-24", 600, "easy");
    expect(detectPlateaus(input({ exercises: [easy] })).blocked_by).toBe(
      "felt_easy",
    );
    expect(
      detectPlateaus(input({ exercises: [stuck({ weeks_in_plan: 2 })] }))
        .blocked_by,
    ).toBe("too_new");
  });
  test("the short-rests sentence only comes with short_rests, and comes first", () => {
    const without = detectPlateaus(
      input({ exercises: [stuck({ rest_finding: "long_rests" })] }),
    );
    expect(JSON.stringify(without)).not.toMatch(/Pausen/);
    const withShort = detectPlateaus(
      input({ exercises: [stuck({ rest_finding: "short_rests" })] }),
    );
    expect(withShort.findings).toEqual([
      expect.objectContaining({
        stage: "pauses_first",
        kind: "short_rests_note",
        message_de: expect.stringContaining(
          "Pausen sind meist deutlich kürzer",
        ),
      }),
    ]);
    expect(withShort.plateaus).toEqual([]);
  });
  test("a favourite changes the rep range, a beginner gets a technique hint", () => {
    expect(
      detectPlateaus(input({ exercises: [stuck({ favourite: true })] }))
        .findings[0].kind,
    ).toBe("change_rep_range");
    const beginner = detectPlateaus(
      input({ beginner: true, weeks_since_start: 8 }),
    );
    expect(beginner.findings[0]).toMatchObject({ kind: "technique_hint" });
    expect(beginner.plateaus).toEqual([]);
  });
  test("after a reduction the old best must come back within 6 weeks", () => {
    const e = stuck({
      last_reduction_local: "2026-10-10",
      sessions: [
        row("2026-11-24", 520),
        row("2026-11-03", 500),
        row("2026-10-01", 600),
      ],
    });
    expect(detectPlateaus(input({ exercises: [e] })).plateaus).toEqual([
      "bench-press",
    ]);
    const early = { ...e, last_reduction_local: "2026-11-01" };
    expect(detectPlateaus(input({ exercises: [early] })).plateaus).toEqual([]);
  });
  test("an unknown load is no best: no plateau from it", () => {
    const unknown = stuck();
    unknown.sessions = unknown.sessions.map((s) => ({ ...s, best: null }));
    expect(detectPlateaus(input({ exercises: [unknown] })).plateaus).toEqual(
      [],
    );
  });
  test("three plateaus suggest a rebuild", () => {
    const three = ["a", "b", "c"].map((id) => stuck({ exercise_id: id }));
    expect(detectPlateaus(input({ exercises: three })).suggest_rebuild).toBe(
      true,
    );
    expect(
      detectPlateaus(input({ exercises: three.slice(0, 2) })).suggest_rebuild,
    ).toBe(false);
  });
  test("stages 1 to 3 read the verdict, volume room and fatigue", () => {
    const e = stuck({
      sessions: [row("2026-11-24", 500)],
      weeks_in_plan: 4,
      verdict: { decision: "reduce", reason: "stalled", stalled_sessions: 3 },
    });
    const r = detectPlateaus(
      input({
        exercises: [e],
        volume_room: { "bench-press": true },
        fatigue: { judged: 4, strained: 2 },
      }),
    );
    expect(r.findings.map((f) => f.stage)).toEqual([1, 2, 3]);
    expect(r.plateaus).toEqual([]);
  });
});
