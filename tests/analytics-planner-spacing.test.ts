import { describe, expect, it } from "vitest";
import {
  EASY_AFTER_HEAVY_MAX_MIN,
  EASY_AFTER_HEAVY_MAX_MIN_BEGINNER,
  HARD_SPACING_DAYS,
  HEAVY_AFTER_LONG_BLOCK_MIN,
  PENALTY_HARD_BEFORE_HEAVY,
  PENALTY_HARD_BEFORE_HEAVY_RUNNING,
  PENALTY_HARD_X2_BEGINNER,
  PENALTY_HEAVY_AFTER_HEAVY,
  PENALTY_HEAVY_AFTER_LONG,
  PENALTY_PLYO_BEFORE_HARD,
} from "../src/analytics/planner/constants";
import {
  DEFAULT_SPACING_CONTEXT,
  SPACING_TABLE,
  isForbiddenForPlanner,
  legsEntry,
  pairPenalty,
  pairRule,
  pairRules,
  penaltyOf,
  runEntry,
  type SpacingContext,
  type SpacingEntry,
} from "../src/analytics/planner/spacing";
import { PLAN_RULE_CODES } from "../src/analytics/planner/types";

const HEAVY = legsEntry("heavy");
const LIGHT = legsEntry("light");
const NONE = legsEntry("none");
const HARD = runEntry({ run_type: "tempo" });
const LONG = (minutes: number | null = 60) =>
  runEntry({ run_type: "long", minutes });
const EASY = (minutes: number | null = 30) =>
  runEntry({ run_type: "base", minutes });
const RACE = runEntry({ run_type: "test", is_race: true });

const code = (
  first: SpacingEntry,
  second: SpacingEntry,
  gap: number,
  ctx: SpacingContext = DEFAULT_SPACING_CONTEXT,
  same_session = false,
) => pairRule({ first, second, gap, same_session }, ctx)?.code ?? null;

describe("the distance table (I-06)", () => {
  it("gives every row exactly one code (or none) and one penalty (or none)", () => {
    const ids = SPACING_TABLE.map((row) => row.id);
    expect(new Set(ids).size).toBe(ids.length);
    for (const row of SPACING_TABLE) {
      expect(row.code === null || PLAN_RULE_CODES.includes(row.code)).toBe(
        true,
      );
      expect(row.penalty === null || Number.isInteger(row.penalty)).toBe(true);
      // a code comes with a class, no code without one
      expect(row.code === null).toBe(row.rule_class === null);
      // forbidden pairs are filters: no points (U-a-15)
      if (row.planner === "never") expect(row.penalty).toBeNull();
      // a penalty row is a hint pair or the beginner preference
      if (row.planner === "penalty") expect(row.penalty).toBeGreaterThan(0);
    }
  });

  it("holds exactly the ten codes of E6 U-a-1 plus the Handbuch codes of 5.5", () => {
    const codes = new Set(SPACING_TABLE.map((row) => row.code).filter(Boolean));
    expect([...codes].sort()).toEqual(
      [
        "hard_run_after_heavy_legs",
        "hard_run_same_day_heavy_legs",
        "long_run_next_to_heavy_legs",
        "hard_runs_too_close",
        "hard_run_next_to_long_run",
        "hard_run_before_heavy_legs",
        "long_run_before_heavy_legs",
        "easy_run_after_heavy_too_long",
        "heavy_legs_back_to_back",
        "plyo_before_hard_run",
        "run_inside_heavy_leg_session",
        "easy_run_same_day_heavy_legs",
        "hard_run_in_combine",
        "race_after_heavy_legs",
        "strength_day_before_race",
      ].sort(),
    );
  });

  it("takes the penalties from the constants (20 / 50 / 30 not here / 15 / 10 / 20)", () => {
    const penalties = Object.fromEntries(
      SPACING_TABLE.filter((row) => row.penalty !== null).map((row) => [
        row.id,
        row.penalty,
      ]),
    );
    expect(penalties).toEqual({
      heavy_hard_beginner_x2: PENALTY_HARD_X2_BEGINNER,
      hard_heavy_next_day: PENALTY_HARD_BEFORE_HEAVY,
      hard_heavy_next_day_running: PENALTY_HARD_BEFORE_HEAVY_RUNNING,
      long_heavy_next_day_short: PENALTY_HEAVY_AFTER_LONG,
      heavy_heavy_next_day: PENALTY_HEAVY_AFTER_HEAVY,
      jumps_hard_next_day: PENALTY_PLYO_BEFORE_HARD,
      jumps_long_next_day: PENALTY_PLYO_BEFORE_HARD,
    });
    expect([
      PENALTY_HARD_X2_BEGINNER,
      PENALTY_HARD_BEFORE_HEAVY,
      PENALTY_HEAVY_AFTER_LONG,
      PENALTY_HEAVY_AFTER_HEAVY,
      PENALTY_PLYO_BEFORE_HARD,
    ]).toEqual([15, 20, 20, 50, 10]);
  });

  it("builds a forbidden pair never (a filter), and scores only hint pairs", () => {
    for (const row of SPACING_TABLE) {
      if (row.rule_class === "overridable")
        expect(isForbiddenForPlanner(row)).toBe(true);
      if (row.penalty !== null && row.penalty > 0)
        expect(row.planner).toBe("penalty");
    }
  });
});

describe("heavy legs and a hard run (limits 1.6)", () => {
  it("blocks a hard run at X+1, allows X+2 (beginner: 15 points at X+2, none at X+3)", () => {
    expect(code(HEAVY, HARD, 1)).toBe("hard_run_after_heavy_legs");
    expect(code(HEAVY, HARD, 2)).toBeNull();
    const beginner = {
      ...DEFAULT_SPACING_CONTEXT,
      beginner_or_early_block: true,
    };
    const x2 = pairRule({ first: HEAVY, second: HARD, gap: 2 }, beginner);
    expect(x2?.code).toBeNull();
    expect(penaltyOf(x2!)).toBe(15);
    expect(
      pairRule({ first: HEAVY, second: HARD, gap: 3 }, beginner),
    ).toBeNull();
  });

  it("treats the race as a hard run for the distances", () => {
    expect(code(HARD, RACE, 1)).toBe("hard_runs_too_close");
    expect(code(HARD, RACE, 2)).toBeNull();
    expect(code(HEAVY, RACE, 1)).toBe("race_after_heavy_legs");
    expect(code(LIGHT, RACE, 1)).toBe("strength_day_before_race");
    expect(code(LONG(), RACE, 1)).toBe("hard_run_next_to_long_run");
  });

  it("separates the same day by session: inside the session or an own session", () => {
    expect(code(HEAVY, HARD, 0, undefined, true)).toBe(
      "run_inside_heavy_leg_session",
    );
    expect(code(HEAVY, HARD, 0, undefined, false)).toBe(
      "hard_run_same_day_heavy_legs",
    );
    expect(code(HARD, HEAVY, 0)).toBe("hard_run_same_day_heavy_legs");
    expect(code(LIGHT, HARD, 0, undefined, true)).toBe("hard_run_in_combine");
    expect(code(NONE, HARD, 0, undefined, true)).toBe("hard_run_in_combine");
    expect(code(LIGHT, HARD, 0, undefined, false)).toBeNull();
  });

  it("hints before heavy legs, nothing with running first (R-F50-03, -04)", () => {
    expect(code(HARD, HEAVY, 1)).toBe("hard_run_before_heavy_legs");
    expect(pairPenalty({ first: HARD, second: HEAVY, gap: 1 })).toBe(20);
    const running = {
      ...DEFAULT_SPACING_CONTEXT,
      priority: "running",
    } as const;
    expect(code(HARD, HEAVY, 1, running)).toBeNull();
    expect(pairPenalty({ first: HARD, second: HEAVY, gap: 1 }, running)).toBe(
      0,
    );
  });
});

describe("two hard runs, hard and long run (limits 1.6)", () => {
  it("needs two calendar days between hard runs (X+1 blocked, X+2 free, same day blocked)", () => {
    expect(HARD_SPACING_DAYS).toBe(2);
    expect(code(HARD, HARD, 0)).toBe("hard_runs_too_close");
    expect(code(HARD, HARD, 1)).toBe("hard_runs_too_close");
    expect(code(HARD, HARD, 2)).toBeNull();
    expect(code(HARD, HARD, 3)).toBeNull();
  });

  it("treats fartlek and progression as hard runs for the distances", () => {
    const fartlek = runEntry({ run_type: "fartlek" });
    const progression = runEntry({ run_type: "progression" });
    expect(code(fartlek, progression, 1)).toBe("hard_runs_too_close");
    expect(code(HEAVY, fartlek, 1)).toBe("hard_run_after_heavy_legs");
  });

  it("keeps hard and long run apart in both directions", () => {
    expect(code(HARD, LONG(), 1)).toBe("hard_run_next_to_long_run");
    expect(code(LONG(), HARD, 1)).toBe("hard_run_next_to_long_run");
    expect(code(HARD, LONG(), 2)).toBeNull();
  });
});

describe("easy run after heavy legs (limits 1.6: 45/46 and 30/31)", () => {
  it("allows up to 45 minutes at X+1, hints from 46", () => {
    expect(EASY_AFTER_HEAVY_MAX_MIN).toBe(45);
    expect(code(HEAVY, EASY(45), 1)).toBeNull();
    expect(code(HEAVY, EASY(46), 1)).toBe("easy_run_after_heavy_too_long");
  });

  it("allows up to 30 minutes for a beginner or in the first two leg-block weeks", () => {
    expect(EASY_AFTER_HEAVY_MAX_MIN_BEGINNER).toBe(30);
    const beginner = {
      ...DEFAULT_SPACING_CONTEXT,
      beginner_or_early_block: true,
    };
    expect(code(HEAVY, EASY(30), 1, beginner)).toBeNull();
    expect(code(HEAVY, EASY(31), 1, beginner)).toBe(
      "easy_run_after_heavy_too_long",
    );
  });

  it("gives a hint that the planner answers by shortening, not by moving", () => {
    const row = pairRule({ first: HEAVY, second: EASY(60), gap: 1 });
    expect(row?.rule_class).toBe("hint");
    expect(row?.planner).toBe("shorten");
  });

  it("separates the same day: inside the session is an exception, an own session a hint", () => {
    expect(code(HEAVY, EASY(), 0, undefined, true)).toBe(
      "run_inside_heavy_leg_session",
    );
    expect(code(HEAVY, EASY(), 0, undefined, false)).toBe(
      "easy_run_same_day_heavy_legs",
    );
    expect(code(LIGHT, EASY(), 0, undefined, true)).toBeNull();
    expect(
      pairRule({ first: LIGHT, second: EASY(), gap: 0, same_session: true })
        ?.id,
    ).toBe("light_easy_same_session");
  });

  it("calls an easy run of 75 minutes or more a long run", () => {
    expect(code(HEAVY, EASY(74), 1)).toBe("easy_run_after_heavy_too_long");
    expect(code(HEAVY, EASY(75), 1)).toBe("long_run_next_to_heavy_legs");
  });
});

describe("long run and heavy legs (limits 1.6: 89/90)", () => {
  it("never puts a long run on the same day or X+1 after heavy legs", () => {
    expect(code(HEAVY, LONG(), 0)).toBe("long_run_next_to_heavy_legs");
    expect(code(HEAVY, LONG(), 1)).toBe("long_run_next_to_heavy_legs");
    expect(code(HEAVY, LONG(), 2)).toBeNull();
    expect(code(LIGHT, LONG(), 1)).toBeNull();
  });

  it("hints for heavy legs after a long run of 89 minutes, blocks from 90", () => {
    expect(HEAVY_AFTER_LONG_BLOCK_MIN).toBe(90);
    const hint = pairRule({ first: LONG(89), second: HEAVY, gap: 1 });
    expect(hint?.code).toBe("long_run_before_heavy_legs");
    expect(hint?.rule_class).toBe("hint");
    expect(penaltyOf(hint!)).toBe(20);
    const block = pairRule({ first: LONG(90), second: HEAVY, gap: 1 });
    expect(block?.code).toBe("long_run_next_to_heavy_legs");
    expect(block?.rule_class).toBe("overridable");
    expect(penaltyOf(block!)).toBe(0);
  });

  it("takes the stricter row for a long run of unknown length", () => {
    expect(code(LONG(null), HEAVY, 1)).toBe("long_run_next_to_heavy_legs");
  });
});

describe("heavy after heavy, jumps (G-26, F50)", () => {
  it("gives 50 points only at X+1, nothing at X+2", () => {
    expect(code(HEAVY, HEAVY, 1)).toBe("heavy_legs_back_to_back");
    expect(pairPenalty({ first: HEAVY, second: HEAVY, gap: 1 })).toBe(50);
    expect(code(HEAVY, HEAVY, 2)).toBeNull();
    expect(pairPenalty({ first: HEAVY, second: HEAVY, gap: 2 })).toBe(0);
  });

  it("gives 10 points for a light day with jumps before a hard or long run", () => {
    const jumps = legsEntry("light", true);
    expect(code(jumps, HARD, 1)).toBe("plyo_before_hard_run");
    expect(code(jumps, LONG(), 1)).toBe("plyo_before_hard_run");
    expect(pairPenalty({ first: jumps, second: HARD, gap: 1 })).toBe(10);
    expect(code(LIGHT, HARD, 1)).toBeNull();
    expect(code(jumps, EASY(), 1)).toBeNull();
  });
});

describe("unknown leg load (G-15) and cyclic weeks", () => {
  it("is the callers job to pass unknown as heavy: the table then blocks X+1", () => {
    // `heavy_legs: null` becomes a heavy entry; see running/schedule.ts.
    expect(code(legsEntry("heavy"), HARD, 1)).toBe("hard_run_after_heavy_legs");
  });

  it("leaves the gap to the caller, so Sunday borders on Monday", () => {
    // Sunday to Monday is gap 1, not 6.
    expect(code(HEAVY, HARD, 1)).toBe("hard_run_after_heavy_legs");
    expect(code(HEAVY, HARD, 6)).toBeNull();
  });
});

describe("pairRules returns every row a pair triggers, in table order", () => {
  it("a heavy day before a race triggers the race rows first", () => {
    const rows = pairRules({ first: HEAVY, second: RACE, gap: 1 });
    expect(rows.map((row) => row.code)).toEqual([
      "race_after_heavy_legs",
      "strength_day_before_race",
      "hard_run_after_heavy_legs",
    ]);
  });
});
