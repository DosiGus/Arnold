/**
 * Distance rules of the plan check (ARN-WP W3-02; Handbuch 5.5, F50 Anhang
 * A, R-F75-37, I-06; E6 2.8; E5 1.5 matrix rows and 1.6 limits). Plans are
 * built by hand from a few leg loads and runs; the rule is called directly
 * on `deriveRuleInput`, so every derived value comes from evaluate.ts. No
 * test relies on fixed planner numbers: limits are read from the constants.
 */
import { describe, expect, test } from "vitest";
import { PLAN_RULES, specOf } from "../src/analytics/plan-rules/codes";
import {
  deriveRuleInput,
  evaluatePlanWith,
} from "../src/analytics/plan-rules/evaluate";
import { drawbackOf } from "../src/analytics/plan-rules/overrides";
import {
  SPACING_CODES,
  SPACING_RULES,
  spacingContextOf,
} from "../src/analytics/plan-rules/rules-spacing";
import {
  EASY_AFTER_HEAVY_MAX_MIN,
  EASY_AFTER_HEAVY_MAX_MIN_BEGINNER,
  HARD_AFTER_HEAVY_MIN_DAYS,
  HARD_SPACING_DAYS,
  HEAVY_AFTER_LONG_BLOCK_MIN,
  LEG_BLOCK_EARLY_WEEKS,
} from "../src/analytics/planner/constants";
import { traitsOf } from "../src/analytics/planner/exercise-traits";
import {
  runEntry,
  legsEntry,
  pairRules,
  SPACING_TABLE,
} from "../src/analytics/planner/spacing";
import type {
  CheckContext,
  IsoWeekday,
  Override,
  PlannerProfile,
  PlannerState,
  PlanRule,
  PlanRuleCode,
  PlanUnderCheck,
  Priority,
  StoredScaffold,
} from "../src/analytics/planner/types";
import {
  PLANNER_VERSION,
  PLAN_RULES_VERSION,
  SESSION_TIME_VERSION,
} from "../src/analytics/planner/version";
import { planWeek, standardStateFor } from "../src/analytics/planner/week";
import {
  CATALOG,
  MON,
  p0,
  plan,
  withRun,
} from "./analytics-week-planner-fixtures";
import {
  expectFindingTextsOk,
  expectRuleTextsOk,
} from "./helpers/plan-rules-text";

/* ------------------------------------------------------------ plan builder */

type Session = PlanUnderCheck["sessions"][number];
type Item = Session["items"][number];
type Run = PlanUnderCheck["runs"][number];
type Cardio = PlanUnderCheck["cardio"][number];
type Raw = ReturnType<PlanRule["check"]>[number];

const MO = 1,
  DI = 2,
  MI = 3,
  DO = 4,
  FR = 5,
  SA = 6,
  SO = 7;

function item(
  exercise_id: string,
  sets: number | null,
  rir: number | null,
  reps = 10,
): Item {
  const row = CATALOG.find((e) => e.exercise_id === exercise_id);
  return {
    plan_item_id: `i-${exercise_id}-${sets}-${rir}`,
    slot_id: null,
    exercise_id,
    traits: row ? traitsOf(row) : null,
    catalog: row
      ? {
          known: true,
          kind: row.kind,
          level: row.level,
          needs: row.needs,
          execution_mode: row.default_execution_mode,
        }
      : {
          known: false,
          kind: null,
          level: null,
          needs: [],
          execution_mode: null,
        },
    primary_muscles: row ? row.primary_muscles : [],
    secondary_muscles: row ? row.secondary_muscles : [],
    role: "main",
    sets,
    reps_min: reps,
    reps_max: reps,
    target_seconds: null,
    target_rir: rir,
    rest_seconds: 120,
    set_scheme: null,
    superset_group: null,
    exercise_order: 1,
  };
}

/** Items that give the day the wanted leg load (leg-load.ts decides). */
const LEGS = {
  heavy: [item("squat", 4, 2, 6)],
  light: [item("leg-press", 3, 3)],
  none: [item("bench-press", 3, 2)],
  jumps: [item("bench-press", 3, 2), item("pogo-hops", 2, null, 10)],
  unknown: [item("mystery-lift", 3, 2)],
} as const;
type Legs = keyof typeof LEGS;

const session = (id: string, weekday: IsoWeekday, legs: Legs): Session => ({
  session_id: id,
  session_name: `Einheit ${id}`,
  weekday,
  cardio_finisher_min: null,
  items: LEGS[legs].map((it, i) => ({
    ...it,
    plan_item_id: `${id}-${i + 1}`,
    exercise_order: i + 1,
  })),
});

const run = (
  id: string,
  weekday: IsoWeekday | null,
  run_type: string,
  minutes: number | null,
  over: Partial<Run> = {},
): Run => ({
  session_id: id,
  run_type,
  weekday,
  minutes,
  work_s: null,
  placement: "own_day",
  after_session_id: null,
  same_day_split: false,
  is_race: false,
  ...over,
});
const after = (
  id: string,
  host: string,
  weekday: IsoWeekday,
  run_type: string,
  minutes: number,
): Run =>
  run(id, weekday, run_type, minutes, {
    placement: "after_strength",
    after_session_id: host,
  });
const race = (id: string, weekday: IsoWeekday): Run =>
  run(id, weekday, "test", 25, { is_race: true });
const cardio = (
  id: string,
  weekday: IsoWeekday,
  intensity: Cardio["intensity"],
  minutes = 40,
): Cardio => ({
  session_id: id,
  weekday,
  minutes,
  intensity,
  modality: "bike",
});

function planWith(
  sessions: Session[],
  runs: Run[] = [],
  cardios: Cardio[] = [],
): PlanUnderCheck {
  // same_day_split as the projection derives it (O1): own_day + strength that day.
  const strengthDays = new Set(sessions.map((s) => s.weekday));
  return {
    plan_version_id: "pv-1",
    days_per_week: null,
    sessions,
    runs: runs.map((r) => ({
      ...r,
      same_day_split:
        r.placement !== "after_strength" &&
        r.weekday !== null &&
        strengthDays.has(r.weekday),
    })),
    cardio: cardios,
    mobility: [],
  };
}

const profileFor = (priority: Priority, beginner = false): PlannerProfile =>
  withRun({
    priority_override: priority,
    strength_level: beginner ? "beginner" : "intermediate",
  });

function stateWith(over: Partial<PlannerState>): PlannerState {
  const t = plan(p0(), "onboarding");
  return { ...standardStateFor(t, MON), ...over };
}

const ctx = (week_state: PlannerState | null = null): CheckContext => ({
  week_state,
  version_state: "draft",
  hints_already_reported: [],
});

interface Opts {
  priority?: Priority;
  beginner?: boolean;
  state?: PlannerState | null;
}
/** Raw findings of the distance rule (analysis input: no scaffold needed). */
function check(p: PlanUnderCheck, opts: Opts = {}): Raw[] {
  const input = deriveRuleInput(
    p,
    null,
    profileFor(opts.priority ?? "balanced", opts.beginner ?? false),
    ctx(opts.state ?? null),
  );
  return SPACING_RULES.flatMap((rule) => rule.check(input));
}
const codesOf = (findings: readonly Raw[]): PlanRuleCode[] => [
  ...new Set(findings.map((f) => f.code)),
];
const find = (findings: readonly Raw[], code: PlanRuleCode) =>
  findings.filter((f) => f.code === code);

/* ------------------------------------------------------------ the table */

describe("every distance rule comes from spacing.ts (I-06, R-F75-37)", () => {
  test("the rule owns exactly the codes of the table, each once", () => {
    const fromTable = [
      ...new Set(
        SPACING_TABLE.flatMap((r) => (r.code === null ? [] : [r.code])),
      ),
    ];
    expect([...SPACING_CODES].sort()).toEqual([...fromTable].sort());
    expect(SPACING_RULES.flatMap((r) => r.codes).sort()).toEqual(
      [...fromTable].sort(),
    );
    // The fifteen distance codes of the package (GEGENLESEN-W3).
    expect(SPACING_CODES).toHaveLength(15);
    expect(SPACING_CODES).toContain("run_inside_heavy_leg_session");
  });

  test("the table class of a row is the register class of its code", () => {
    for (const row of SPACING_TABLE)
      if (row.code !== null)
        expect(specOf(row.code).class, row.id).toBe(row.rule_class);
  });

  test("register texts of every code pass the text check", () => {
    expectRuleTextsOk(SPACING_RULES);
  });

  // Comparison test: one pair of units, every gap, against pairRules itself.
  const LEG_LEVELS: Legs[] = ["heavy", "light", "none", "jumps"];
  const RUNS: Array<{ name: string; run: (id: string, d: IsoWeekday) => Run }> =
    [
      { name: "hard", run: (id, d) => run(id, d, "tempo", 40) },
      {
        name: "long90",
        run: (id, d) => run(id, d, "long", HEAVY_AFTER_LONG_BLOCK_MIN),
      },
      {
        name: "long89",
        run: (id, d) => run(id, d, "long", HEAVY_AFTER_LONG_BLOCK_MIN - 1),
      },
      {
        name: "easy",
        run: (id, d) => run(id, d, "base", EASY_AFTER_HEAVY_MAX_MIN),
      },
      {
        name: "easy_long",
        run: (id, d) => run(id, d, "base", EASY_AFTER_HEAVY_MAX_MIN + 1),
      },
    ];
  const legsOf = (l: Legs) =>
    legsEntry(
      l === "jumps" ? "light" : l === "unknown" ? "heavy" : l,
      l === "jumps",
    );
  const roleOf = (r: Run) =>
    runEntry({
      run_type: r.run_type as "base",
      minutes: r.minutes,
      is_race: r.is_race,
    });

  test("legs and a run on every gap give the codes of pairRules (cyclic week)", () => {
    const ctxS = {
      priority: "balanced" as const,
      beginner_or_early_block: false,
    };
    const codes = (rows: ReturnType<typeof pairRules>) =>
      rows.flatMap((row) => (row.code === null ? [] : [row.code]));
    for (const legs of LEG_LEVELS)
      for (const r of RUNS)
        for (let gap = 1; gap <= 6; gap++) {
          const day = (((MO - 1 + gap) % 7) + 1) as IsoWeekday;
          const L = legsOf(legs);
          const R = roleOf(r.run("r1", day));
          // Legs on Monday, the run `gap` days later: both directions of the cyclic week.
          const expected = [
            ...new Set([
              ...codes(pairRules({ first: L, second: R, gap }, ctxS)),
              ...codes(pairRules({ first: R, second: L, gap: 7 - gap }, ctxS)),
            ]),
          ].sort();
          const found = check(
            planWith([session("s1", MO, legs)], [r.run("r1", day)]),
          );
          expect(
            codesOf(found).sort(),
            `${legs} Mo, ${r.name} +${gap}`,
          ).toEqual(expected);
        }
  });

  test("every finding names its table row and the row carries the code", () => {
    const findings = check(
      planWith(
        [
          session("s1", MO, "heavy"),
          session("s2", DI, "heavy"),
          session("s3", FR, "jumps"),
        ],
        [
          run("r1", MI, "tempo", 40),
          run("r2", DO, "long", 100),
          run("r3", SA, "intervals", 40),
        ],
      ),
    );
    expect(findings.length).toBeGreaterThan(0);
    for (const f of findings) {
      const row = SPACING_TABLE.find((r) => r.id === f.data.row);
      expect(row?.code, String(f.data.row)).toBe(f.code);
    }
  });
});

/* ------------------------------------------------------------ the codes */

describe("heavy legs → hard run", () => {
  test("hard_run_after_heavy_legs at X+1, not at X+2 (E5 1.6)", () => {
    const yes = check(
      planWith([session("s1", MO, "heavy")], [run("r1", DI, "tempo", 40)]),
    );
    expect(find(yes, "hard_run_after_heavy_legs")).toEqual([
      expect.objectContaining({
        scope: { run_session_id: "r1", weekday: DI },
        data: expect.objectContaining({ gap: 1, unknown_leg_load: false }),
      }),
    ]);
    const no = check(
      planWith(
        [session("s1", MO, "heavy")],
        [
          run(
            "r1",
            (MO + HARD_AFTER_HEAVY_MIN_DAYS) as IsoWeekday,
            "tempo",
            40,
          ),
        ],
      ),
    );
    expect(codesOf(no)).not.toContain("hard_run_after_heavy_legs");
  });

  test("an unknown leg load the day before blocks like heavy (G-15)", () => {
    const yes = check(
      planWith([session("s1", MO, "unknown")], [run("r1", DI, "tempo", 40)]),
    );
    expect(
      find(yes, "hard_run_after_heavy_legs")[0]?.data.unknown_leg_load,
    ).toBe(true);
    const known = check(
      planWith([session("s1", MO, "light")], [run("r1", DI, "tempo", 40)]),
    );
    expect(codesOf(known)).not.toContain("hard_run_after_heavy_legs");
  });

  test("the week is cyclic: Sunday heavy, Monday hard run", () => {
    const yes = check(
      planWith([session("s1", SO, "heavy")], [run("r1", MO, "intervals", 40)]),
    );
    expect(find(yes, "hard_run_after_heavy_legs")[0]?.scope).toEqual({
      run_session_id: "r1",
      weekday: MO,
    });
  });

  test("a beginner's X+2 is only a planner penalty, no finding (U-a-37)", () => {
    const p = planWith(
      [session("s1", MO, "heavy")],
      [run("r1", MI, "tempo", 40)],
    );
    expect(check(p, { beginner: true })).toEqual([]);
  });

  test("hard_run_same_day_heavy_legs as own session; light the same day is free", () => {
    const yes = check(
      planWith([session("s1", MO, "heavy")], [run("r1", MO, "tempo", 40)]),
    );
    expect(codesOf(yes)).toEqual(["hard_run_same_day_heavy_legs"]);
    const no = check(
      planWith([session("s1", MO, "light")], [run("r1", MO, "tempo", 40)]),
    );
    expect(no).toEqual([]);
  });

  test("hard_run_before_heavy_legs: hint at strength/balanced, none at running", () => {
    const p = planWith(
      [session("s1", DI, "heavy")],
      [run("r1", MO, "tempo", 40)],
    );
    expect(codesOf(check(p, { priority: "strength" }))).toEqual([
      "hard_run_before_heavy_legs",
    ]);
    expect(check(p, { priority: "running" })).toEqual([]);
  });
});

describe("runs in the session of heavy legs (O1, U-a-2, Kevin's decision 38)", () => {
  test("run_inside_heavy_leg_session for an easy and a hard run after heavy legs", () => {
    const easy = check(
      planWith(
        [session("s1", MO, "heavy")],
        [after("r1", "s1", MO, "base", 25)],
      ),
    );
    expect(find(easy, "run_inside_heavy_leg_session")).toEqual([
      expect.objectContaining({ scope: { run_session_id: "r1", weekday: MO } }),
    ]);
    const hard = check(
      planWith(
        [session("s1", MO, "heavy")],
        [after("r1", "s1", MO, "tempo", 25)],
      ),
    );
    expect(codesOf(hard)).toContain("run_inside_heavy_leg_session");
    // A run in the same session is no own session: no same-day-split code.
    expect(codesOf(easy)).not.toContain("easy_run_same_day_heavy_legs");
    expect(codesOf(hard)).not.toContain("hard_run_same_day_heavy_legs");
  });

  test("an easy run after a light session is combine: no finding", () => {
    expect(
      check(
        planWith(
          [session("s1", MO, "light")],
          [after("r1", "s1", MO, "base", 25)],
        ),
      ),
    ).toEqual([]);
  });

  test("an after_strength run without weekday takes the weekday of its session", () => {
    const p = planWith(
      [session("s1", MO, "heavy")],
      [
        run("r1", null, "base", 25, {
          placement: "after_strength",
          after_session_id: "s1",
        }),
      ],
    );
    expect(codesOf(check(p))).toEqual(["run_inside_heavy_leg_session"]);
  });

  test("easy_run_same_day_heavy_legs as own session (hint, same_day_split)", () => {
    const yes = check(
      planWith([session("s1", MO, "heavy")], [run("r1", MO, "base", 30)]),
    );
    expect(codesOf(yes)).toEqual(["easy_run_same_day_heavy_legs"]);
    expect(
      check(planWith([session("s1", MO, "none")], [run("r1", MO, "base", 30)])),
    ).toEqual([]);
  });

  test("hard_run_in_combine: hard run after a light or upper session", () => {
    const yes = check(
      planWith(
        [session("s1", FR, "light")],
        [after("r1", "s1", FR, "intervals", 25)],
      ),
    );
    expect(find(yes, "hard_run_in_combine")).toEqual([
      expect.objectContaining({
        scope: { run_session_id: "r1", session_id: "s1" },
      }),
    ]);
    // OR-62 F6: without `after_session_id` the scope takes the day's session
    // and never carries an explicit undefined.
    const loose = find(
      check(
        planWith(
          [session("s1", FR, "light")],
          [
            run("r1", FR, "intervals", 25, {
              placement: "after_strength",
              after_session_id: null,
            }),
          ],
        ),
      ),
      "hard_run_in_combine",
    );
    expect(loose).toHaveLength(1);
    expect(loose[0]?.scope).toStrictEqual({
      run_session_id: "r1",
      session_id: "s1",
    });
    const upper = check(
      planWith(
        [session("s1", FR, "none")],
        [after("r1", "s1", FR, "intervals", 25)],
      ),
    );
    expect(codesOf(upper)).toEqual(["hard_run_in_combine"]);
    const easy = check(
      planWith(
        [session("s1", FR, "light")],
        [after("r1", "s1", FR, "base", 25)],
      ),
    );
    expect(easy).toEqual([]);
  });
});

describe("long runs and heavy legs (E5 1.6: 89 / 90 min)", () => {
  test("long_run_next_to_heavy_legs: heavy → long at X+1 and the same day", () => {
    const next = check(
      planWith([session("s1", MO, "heavy")], [run("r1", DI, "long", 60)]),
    );
    expect(find(next, "long_run_next_to_heavy_legs")[0]?.scope).toEqual({
      run_session_id: "r1",
      weekday: DI,
    });
    const same = check(
      planWith([session("s1", MO, "heavy")], [run("r1", MO, "long", 60)]),
    );
    expect(codesOf(same)).toContain("long_run_next_to_heavy_legs");
    const x2 = check(
      planWith([session("s1", MO, "heavy")], [run("r1", MI, "long", 60)]),
    );
    expect(codesOf(x2)).not.toContain("long_run_next_to_heavy_legs");
  });

  test("long → heavy: from 90 min a block, at 89 min only long_run_before_heavy_legs", () => {
    const block = check(
      planWith(
        [session("s1", SO, "heavy")],
        [run("r1", SA, "long", HEAVY_AFTER_LONG_BLOCK_MIN)],
      ),
    );
    expect(codesOf(block)).toEqual(["long_run_next_to_heavy_legs"]);
    const hint = check(
      planWith(
        [session("s1", SO, "heavy")],
        [run("r1", SA, "long", HEAVY_AFTER_LONG_BLOCK_MIN - 1)],
      ),
    );
    expect(codesOf(hint)).toEqual(["long_run_before_heavy_legs"]);
    const unknown = check(
      planWith([session("s1", SO, "heavy")], [run("r1", SA, "long", null)]),
    );
    expect(codesOf(unknown)).toEqual(["long_run_next_to_heavy_legs"]);
    const x2 = check(
      planWith(
        [session("s1", MO, "heavy")],
        [run("r1", SA, "long", HEAVY_AFTER_LONG_BLOCK_MIN - 1)],
      ),
    );
    expect(x2).toEqual([]);
  });

  test("an easy run of 75 min or more counts as long (R-F51-04)", () => {
    const p = planWith(
      [session("s1", MO, "heavy")],
      [run("r1", DI, "base", 75)],
    );
    expect(codesOf(check(p))).toEqual(["long_run_next_to_heavy_legs"]);
  });
});

describe("easy runs after heavy legs (F51, E5 1.6)", () => {
  test("easy_run_after_heavy_too_long above the cap, not at it", () => {
    const at = check(
      planWith(
        [session("s1", MO, "heavy")],
        [run("r1", DI, "base", EASY_AFTER_HEAVY_MAX_MIN)],
      ),
    );
    expect(at).toEqual([]);
    const over = check(
      planWith(
        [session("s1", MO, "heavy")],
        [run("r1", DI, "base", EASY_AFTER_HEAVY_MAX_MIN + 1)],
      ),
    );
    expect(find(over, "easy_run_after_heavy_too_long")[0]?.data.value).toBe(
      EASY_AFTER_HEAVY_MAX_MIN + 1,
    );
  });

  test("the beginner cap and the early leg block cap", () => {
    const at = planWith(
      [session("s1", MO, "heavy")],
      [run("r1", DI, "base", EASY_AFTER_HEAVY_MAX_MIN_BEGINNER)],
    );
    const over = planWith(
      [session("s1", MO, "heavy")],
      [run("r1", DI, "base", EASY_AFTER_HEAVY_MAX_MIN_BEGINNER + 1)],
    );
    expect(check(at, { beginner: true })).toEqual([]);
    expect(codesOf(check(over, { beginner: true }))).toEqual([
      "easy_run_after_heavy_too_long",
    ]);
    const early = stateWith({ leg_block_week: LEG_BLOCK_EARLY_WEEKS });
    const later = stateWith({ leg_block_week: LEG_BLOCK_EARLY_WEEKS + 1 });
    expect(codesOf(check(over, { state: early }))).toEqual([
      "easy_run_after_heavy_too_long",
    ]);
    expect(check(over, { state: later })).toEqual([]);
  });

  test("unknown minutes count as too long (hint)", () => {
    const p = planWith(
      [session("s1", MO, "heavy")],
      [run("r1", DI, "base", null)],
    );
    expect(codesOf(check(p))).toEqual(["easy_run_after_heavy_too_long"]);
  });
});

describe("hard and long runs among each other", () => {
  test(`hard_runs_too_close below ${HARD_SPACING_DAYS} calendar days, not at X+2`, () => {
    const close = check(
      planWith(
        [],
        [run("r1", DI, "tempo", 40), run("r2", MI, "intervals", 40)],
      ),
    );
    expect(find(close, "hard_runs_too_close")).toEqual([
      expect.objectContaining({ scope: { run_session_id: "r2", weekday: MI } }),
    ]);
    const sameDay = check(
      planWith([], [run("r1", DI, "tempo", 40), run("r2", DI, "hills", 30)]),
    );
    expect(codesOf(sameDay)).toEqual(["hard_runs_too_close"]);
    const apart = check(
      planWith(
        [],
        [run("r1", DI, "tempo", 40), run("r2", DO, "intervals", 40)],
      ),
    );
    expect(apart).toEqual([]);
  });

  test("hard_run_next_to_long_run in both directions, scope on the hard run", () => {
    const before = check(
      planWith([], [run("r1", FR, "tempo", 40), run("r2", SA, "long", 100)]),
    );
    expect(find(before, "hard_run_next_to_long_run")[0]?.scope).toEqual({
      run_session_id: "r1",
      weekday: FR,
    });
    const afterLong = check(
      planWith([], [run("r2", SA, "long", 100), run("r1", SO, "tempo", 40)]),
    );
    expect(find(afterLong, "hard_run_next_to_long_run")[0]?.scope).toEqual({
      run_session_id: "r1",
      weekday: SO,
    });
    const apart = check(
      planWith([], [run("r1", DO, "tempo", 40), run("r2", SA, "long", 100)]),
    );
    expect(apart).toEqual([]);
  });

  test("an unknown run type counts as hard (OR-58 Nr. 3)", () => {
    const p = planWith(
      [session("s1", MO, "heavy")],
      [run("r1", DI, "aqua_jogging", 30)],
    );
    expect(codesOf(check(p))).toEqual(["hard_run_after_heavy_legs"]);
  });
});

describe("legs among each other and jumps", () => {
  test("heavy_legs_back_to_back at X+1 only (G-26)", () => {
    const yes = check(
      planWith([session("s1", MO, "heavy"), session("s2", DI, "heavy")]),
    );
    expect(find(yes, "heavy_legs_back_to_back")[0]?.scope).toEqual({
      weekday: DI,
    });
    const x2 = check(
      planWith([session("s1", MO, "heavy"), session("s2", MI, "heavy")]),
    );
    expect(x2).toEqual([]);
  });

  test("plyo_before_hard_run: jumps on a light day before a hard or long run", () => {
    const hard = check(
      planWith([session("s1", MO, "jumps")], [run("r1", DI, "tempo", 40)]),
    );
    expect(codesOf(hard)).toEqual(["plyo_before_hard_run"]);
    const long = check(
      planWith([session("s1", MO, "jumps")], [run("r1", DI, "long", 100)]),
    );
    expect(codesOf(long)).toEqual(["plyo_before_hard_run"]);
    const noJumps = check(
      planWith([session("s1", MO, "light")], [run("r1", DI, "tempo", 40)]),
    );
    expect(noJumps).toEqual([]);
  });
});

describe("races (G-13, E5 B27d, OR-55 F3)", () => {
  test("race_after_heavy_legs is a hint and no block (B27d)", () => {
    const yes = check(planWith([session("s1", SA, "heavy")], [race("r1", SO)]));
    expect(codesOf(yes).sort()).toEqual(
      ["race_after_heavy_legs", "strength_day_before_race"].sort(),
    );
    for (const f of yes) expect(specOf(f.code).class).toBe("hint");
    const x2 = check(planWith([session("s1", FR, "heavy")], [race("r1", SO)]));
    expect(x2).toEqual([]);
  });

  test("strength_day_before_race for any strength day at X+1", () => {
    const yes = check(planWith([session("s1", SA, "none")], [race("r1", SO)]));
    expect(find(yes, "strength_day_before_race")[0]?.scope).toEqual({
      run_session_id: "r1",
      weekday: SO,
    });
    const no = check(planWith([session("s1", FR, "none")], [race("r1", SO)]));
    expect(no).toEqual([]);
  });

  test("for other runs the race is a hard run", () => {
    const p = planWith([], [run("r1", SA, "tempo", 40), race("r2", SO)]);
    expect(codesOf(check(p))).toEqual(["hard_runs_too_close"]);
  });
});

describe("own cardio units count like runs of the same intensity (AB-60)", () => {
  test("hard cardio the day after heavy legs blocks like a hard run", () => {
    const p = planWith(
      [session("s1", MO, "heavy")],
      [],
      [cardio("c1", DI, "hard")],
    );
    expect(find(check(p), "hard_run_after_heavy_legs")[0]?.scope).toEqual({
      run_session_id: "c1",
      weekday: DI,
    });
  });

  test("easy cardio within the cap after heavy legs is free", () => {
    const p = planWith(
      [session("s1", MO, "heavy")],
      [],
      [cardio("c1", DI, "easy", EASY_AFTER_HEAVY_MAX_MIN)],
    );
    expect(check(p)).toEqual([]);
  });

  test("moderate and unknown intensity count as hard (cautious)", () => {
    for (const intensity of ["moderate", null] as const) {
      const p = planWith(
        [session("s1", MO, "heavy")],
        [],
        [cardio("c1", DI, intensity)],
      );
      expect(codesOf(check(p)), String(intensity)).toEqual([
        "hard_run_after_heavy_legs",
      ]);
    }
  });
});

describe("context of the table", () => {
  test("priority and early block come from scaffold, profile and week state", () => {
    const p = planWith([]);
    const t = plan(withRun(), "onboarding");
    const input = deriveRuleInput(p, null, profileFor("running"), ctx());
    expect(spacingContextOf(input)).toEqual({
      priority: "running",
      beginner_or_early_block: false,
    });
    const none = deriveRuleInput(
      p,
      null,
      null,
      ctx(stateWith({ leg_block_week: 1 })),
    );
    expect(spacingContextOf(none)).toEqual({
      priority: "balanced",
      beginner_or_early_block: true,
    });
    expect(t.status).toBe("ok");
  });

  test("A-1 (W3-09b): a unit without weekday could lie on any day, so every distance it could break counts", () => {
    const p = planWith(
      [session("s1", MO, "heavy")],
      [run("r1", null, "tempo", 40)],
    );
    const found = check(p);
    expect(codesOf(found)).toEqual(
      expect.arrayContaining([
        "hard_run_same_day_heavy_legs",
        "hard_run_after_heavy_legs",
      ]),
    );
    // The scope names the placed counterpart's day; the finding says why.
    for (const f of find(found, "hard_run_after_heavy_legs")) {
      expect(f.scope).toEqual({ run_session_id: "r1", weekday: MO });
      expect(f.data.unplaced).toBe(true);
    }
    // An easy short run without weekday breaks no distance.
    expect(
      check(
        planWith(
          [session("s1", MO, "heavy")],
          [run("r1", null, "base", EASY_AFTER_HEAVY_MAX_MIN)],
        ),
      ).filter((f) => specOf(f.code).class !== "hint"),
    ).toEqual([]);
  });
});

/* ------------------------------------------------------------ E5 matrix */

type Code = "Kh" | "Kl" | "K0" | "Lh" | "Le" | "Llang" | "Llang89";
/** A week of E5 1.5 ("Mo Kh · Di Lh …"); "+": run after the strength work. */
function weekOf(spec: Partial<Record<IsoWeekday, string>>): PlanUnderCheck {
  const sessions: Session[] = [];
  const runs: Run[] = [];
  for (const [d, cell] of Object.entries(spec)) {
    if (cell === undefined) continue;
    const day = Number(d) as IsoWeekday;
    const parts = (cell as string).split("+") as Code[];
    let host: string | null = null;
    for (const part of parts) {
      if (part.startsWith("K")) {
        host = `s${day}`;
        sessions.push(
          session(
            host,
            day,
            part === "Kh" ? "heavy" : part === "Kl" ? "light" : "none",
          ),
        );
        continue;
      }
      const id = `r${day}-${runs.length}`;
      const [type, min] =
        part === "Lh"
          ? ["tempo", 40]
          : part === "Le"
            ? ["base", 40]
            : part === "Llang"
              ? ["long", 100]
              : ["long", 89];
      runs.push(
        host !== null && parts.indexOf(part) > 0
          ? after(id, host, day, type as string, min as number)
          : run(id, day, type as string, min as number),
      );
    }
  }
  return planWith(sessions, runs);
}
const blocks = (findings: Raw[]) =>
  codesOf(findings)
    .filter((c) => specOf(c).class !== "hint")
    .sort();

describe("E5 1.5 matrix, distance rows (triggered / just not)", () => {
  // W-A (B05), W-R (B06), W-6R, W-L, W-C (B11) of E5 1.5.
  const WA = { 1: "K0", 2: "Kh", 4: "Lh", 5: "K0", 6: "Kl", 7: "Le" } as const;
  const WR = { 1: "Lh", 2: "Kh", 3: "Le", 5: "Kl", 6: "Llang" } as const;
  const W6R = {
    1: "Le",
    2: "Lh",
    3: "Kh",
    5: "Lh",
    6: "Kl",
    7: "Llang",
  } as const;
  const WL = { 2: "Le", 3: "Llang", 5: "Kh", 7: "Lh" } as const;
  const WC = { 1: "Kh", 3: "K0+Le", 5: "Kl+Le" } as const;

  test("the base weeks have no block", () => {
    expect(blocks(check(weekOf(WA)))).toEqual([]);
    // A hard run the day before heavy legs blocks, except with running
    // first (R-F50-04): there hard days are bundled.
    expect(blocks(check(weekOf(WR)))).toEqual(["hard_run_before_heavy_legs"]);
    expect(blocks(check(weekOf(WR), { priority: "running" }))).toEqual([]);
    expect(blocks(check(weekOf(W6R), { priority: "running" }))).toEqual([]);
    expect(blocks(check(weekOf(WL), { priority: "running" }))).toEqual([]);
    expect(blocks(check(weekOf(WC)))).toEqual([]);
  });

  test("hard_run_after_heavy_legs: W-A with Wednesday L-h", () => {
    expect(blocks(check(weekOf({ ...WA, 3: "Lh", 4: undefined })))).toEqual([
      "hard_run_after_heavy_legs",
    ]);
  });

  test("hard_run_same_day_heavy_legs: W-A Tuesday K-h + L-h, Thursday L-e", () => {
    const p = weekOf({ ...WA, 2: "Kh", 4: "Le" });
    p.runs.push(run("rx", DI, "tempo", 40));
    expect(blocks(check(p))).toEqual(["hard_run_same_day_heavy_legs"]);
    const light = weekOf({ ...WA, 2: "Kl", 4: "Le" });
    light.runs.push(run("rx", DI, "tempo", 40));
    expect(blocks(check(light))).toEqual([]);
  });

  test("long_run_next_to_heavy_legs: W-L Thursday K-h; W-R long run Wednesday", () => {
    expect(
      blocks(
        check(weekOf({ ...WL, 4: "Kh", 5: undefined }), {
          priority: "running",
        }),
      ),
    ).toEqual(["long_run_next_to_heavy_legs"]);
    const short = check(
      weekOf({ ...WL, 3: "Llang89", 4: "Kh", 5: undefined }),
      { priority: "running" },
    );
    // Under 90 minutes: its own, milder code (a block since 05.12.2026).
    expect(blocks(short)).toEqual(["long_run_before_heavy_legs"]);
    expect(
      blocks(
        check(weekOf({ ...WR, 3: "Llang", 6: "Le" }), { priority: "running" }),
      ),
    ).toEqual(["long_run_next_to_heavy_legs"]);
    expect(
      blocks(
        check(weekOf({ ...WR, 4: "Llang", 6: undefined }), {
          priority: "running",
        }),
      ),
    ).toEqual([]);
  });

  test("hard_runs_too_close: W-6R Wednesday L-h, Friday K-h", () => {
    const found = check(weekOf({ ...W6R, 3: "Lh", 5: "Kh" }), {
      priority: "running",
    });
    // A hint since 05.12.2026: it never blocks.
    expect(blocks(found)).toEqual([]);
    expect(codesOf(found)).toContain("hard_runs_too_close");
  });

  test("hard_run_next_to_long_run: W-6R Friday K-l, Saturday L-h", () => {
    const found = check(weekOf({ ...W6R, 5: "Kl", 6: "Lh" }), {
      priority: "running",
    });
    expect(blocks(found)).toEqual([]);
    expect(codesOf(found)).toContain("hard_run_next_to_long_run");
  });

  test("hard_run_in_combine: W-C Friday L-e becomes L-h", () => {
    const found = check(weekOf({ ...WC, 5: "Kl+Lh" }));
    expect(blocks(found)).toEqual([]);
    expect(codesOf(found)).toContain("hard_run_in_combine");
  });
});

/* ------------------------------------------------------------ through evaluate */

type Planned = Extract<StoredScaffold, { kind: "planned" }>;
function scaffoldOf(profile: PlannerProfile): Planned {
  const template = plan(profile, "onboarding");
  const standard_week = planWeek(
    template,
    standardStateFor(template, MON),
    profile,
  );
  return {
    format: 1,
    kind: "planned",
    planner_version: PLANNER_VERSION,
    rules_version: PLAN_RULES_VERSION,
    session_time_version: SESSION_TIME_VERSION,
    inputs_hash: "test",
    profile,
    template,
    standard_week,
    reference_load_au: standard_week.planned_load_au,
    bindings: {},
    created_at_utc: "2026-12-01T00:00:00.000Z",
  };
}
describe("findings through evaluatePlan", () => {
  const profile = withRun();
  const scaffold = scaffoldOf(profile);
  const p = planWith(
    [session("s1", MO, "heavy")],
    [run("r1", DI, "tempo", 40)],
  );

  test("a hard spacing finding blocks and takes no override", () => {
    const open = evaluatePlanWith(
      SPACING_RULES,
      p,
      scaffold,
      profile,
      [],
      ctx(),
    );
    const finding = open.findings.find(
      (f) => f.code === "hard_run_after_heavy_legs",
    );
    expect(finding?.class).toBe("hard");
    expect(finding?.status).toBe("open");
    expect(open.passes).toBe(false);
    // A forged stored override lifts nothing and is reported as unused.
    const forged = evaluatePlanWith(
      SPACING_RULES,
      p,
      scaffold,
      profile,
      [
        {
          code: "hard_run_after_heavy_legs",
          scope: { run_session_id: "r1", weekday: DI },
          user_wording: "Ich will es genau so haben.",
          drawback_de: "x",
          created_at: "2026-12-01T10:00:00.000Z",
          plan_version: "pv-1",
        },
      ],
      ctx(),
    );
    expect(
      forged.findings.find((f) => f.code === "hard_run_after_heavy_legs")
        ?.status,
    ).toBe("open");
    expect(forged.passes).toBe(false);
    expect(forged.unused_overrides).toEqual([0]);
  });

  test("every hard finding names only its place (run and weekday); texts pass", () => {
    const busy = planWith(
      [
        session("s1", MO, "heavy"),
        session("s2", DI, "heavy"),
        session("s3", FR, "light"),
      ],
      [
        run("r1", MO, "tempo", 40),
        after("r2", "s3", FR, "intervals", 25),
        run("r3", SA, "long", 100),
        run("r4", SO, "tempo", 40),
        after("r5", "s2", DI, "base", 20),
      ],
      [cardio("c1", MI, "hard")],
    );
    const result = evaluatePlanWith(
      SPACING_RULES,
      busy,
      scaffold,
      profile,
      [],
      ctx(),
    );
    const hard = result.findings.filter((f) => f.class === "hard");
    expect(hard.length).toBeGreaterThan(3);
    for (const f of hard) {
      expect(f.drawback_de, f.code).toBeNull();
      for (const key of Object.keys(f.scope))
        expect(["run_session_id", "weekday", "session_id"], f.code).toContain(
          key,
        );
    }
    expectFindingTextsOk(result.findings);
  });

  test("analysis mode keeps only weighted distance hints (U-b-31)", () => {
    const result = evaluatePlanWith(SPACING_RULES, p, null, profile, [], ctx());
    expect(result.mode).toBe("analysis");
    expect(result.findings.map((f) => [f.code, f.status])).toEqual([
      ["hard_run_after_heavy_legs", "analysis"],
    ]);
    expect(result.passes).toBe(true);
  });
});
