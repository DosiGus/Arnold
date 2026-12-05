/**
 * Time, run, mobility and cardio rules of the plan check (ARN-WP W3-04,
 * `rules-time.ts`, `rules-run.ts`; Handbuch 5.3, E6 2.6, 2.7, 2.9, 2.13
 * "Zeit", U-a-30, U-a-42, U-b-5, U-b-12, U-b-20; E5 B22, B23, 1.5, 1.6;
 * OR-55 F3/F4, OR-56 Nr. 3, OR-58 Nr. 3, OR-60 c, OR-61 Nr. 4).
 *
 * Every code fires once and stays quiet once; boundaries follow E5 1.6.
 * Planned cases take budgets and skeleton values from the planner itself.
 */
import { describe, expect, test } from "vitest";
import { specOf } from "../src/analytics/plan-rules/codes";
import {
  deriveRuleInput,
  evaluatePlanWith,
} from "../src/analytics/plan-rules/evaluate";
import { drawbackOf } from "../src/analytics/plan-rules/overrides";
import { RUN_RULES } from "../src/analytics/plan-rules/rules-run";
import { TIME_RULES } from "../src/analytics/plan-rules/rules-time";
import { VOLUME_RULES } from "../src/analytics/plan-rules/rules-volume";
import {
  COMBINE_TRANSITION_MIN,
  EASY_SHARE_MIN,
  HARD_SHARE_HINT,
  MOBILITY_AREA_SECONDS_WEEK_HINT,
  PRE_TRAINING_STATIC_HINT_S,
  SHORT_SESSION_MAX_MIN,
  SHORT_SESSION_MAX_RATIO,
  STRENGTH_PRIORITY_RUN_MIN_WEEK_HINT,
  TIME_HINT_ABOVE,
  TIME_OVERRIDABLE_ABOVE,
} from "../src/analytics/planner/constants";
import { traitsOf } from "../src/analytics/planner/exercise-traits";
import { priorityOf } from "../src/analytics/planner/template";
import { singleRunCap } from "../src/analytics/planner/template-runs";
import type {
  CheckContext,
  IsoWeekday,
  Override,
  PlannerProfile,
  PlanRule,
  PlanRuleCode,
  PlanUnderCheck,
  RuleInput,
  SessionTimeEstimate,
  StoredScaffold,
  WeekScaffold,
} from "../src/analytics/planner/types";
import {
  PLANNER_VERSION,
  PLAN_RULES_VERSION,
  SESSION_TIME_VERSION,
} from "../src/analytics/planner/version";
import { planWeek, standardStateFor } from "../src/analytics/planner/week";
import {
  CATALOG,
  MODULES,
  MON,
  p0,
  plan,
  withRun,
} from "./analytics-week-planner-fixtures";
import {
  expectFindingTextsOk,
  expectRuleTextsOk,
} from "./helpers/plan-rules-text";

type Planned = Extract<StoredScaffold, { kind: "planned" }>;
type Item = PlanUnderCheck["sessions"][number]["items"][number];
type Run = PlanUnderCheck["runs"][number];
type Mobility = PlanUnderCheck["mobility"][number];
type Raw = ReturnType<PlanRule["check"]>[number];

/* ------------------------------------------------------------ builders */

const ctx = (over: Partial<CheckContext> = {}): CheckContext => ({
  week_state: null,
  version_state: "draft",
  hints_already_reported: [],
  ...over,
});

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
    bindings: Object.fromEntries([
      ...template.sessions.map((s) => [
        `s:${s.session_key}`,
        `sess-${s.session_key}`,
      ]),
      ...template.runs.map((r) => [
        `r:${r.run_slot_id}`,
        `run-${r.run_slot_id}`,
      ]),
    ]),
    created_at_utc: "2026-12-01T00:00:00.000Z",
  };
}

let counter = 0;
function itemOf(id: string, sets: number, over: Partial<Item> = {}): Item {
  const r = CATALOG.find((e) => e.exercise_id === id);
  if (r === undefined) throw new Error(`no catalog row ${id}`);
  return {
    plan_item_id: `${id}-${(counter += 1)}`,
    slot_id: null,
    exercise_id: r.exercise_id,
    traits: traitsOf(r),
    catalog: {
      known: true,
      kind: r.kind,
      level: r.level,
      needs: r.needs,
      execution_mode: r.default_execution_mode,
    },
    primary_muscles: r.primary_muscles,
    secondary_muscles: r.secondary_muscles,
    role: "accessory",
    sets,
    reps_min: 8,
    reps_max: 12,
    target_seconds: null,
    target_rir: 2,
    rest_seconds: 90,
    set_scheme: null,
    superset_group: null,
    exercise_order: 1,
    ...over,
  };
}

/** The planner's plan: representatives (else nothing) with the template's sets. */
function planOf(scaffold: Planned): PlanUnderCheck {
  const t = scaffold.template;
  return {
    plan_version_id: "pv-1",
    days_per_week: scaffold.profile.days_per_week,
    sessions: t.sessions.map((session) => ({
      session_id: `sess-${session.session_key}`,
      session_name: session.name_de,
      weekday: session.weekday,
      cardio_finisher_min: session.cardio_finisher_min,
      items: session.slots.flatMap((slot, index) =>
        slot.representative_id == null
          ? []
          : [
              {
                ...itemOf(slot.representative_id, slot.sets_target),
                plan_item_id: `${session.session_key}-${index + 1}`,
                slot_id: slot.slot_id,
                role: slot.role,
                exercise_order: index + 1,
              },
            ],
      ),
    })),
    runs: t.runs.map((r) =>
      runOf(`run-${r.run_slot_id}`, r.run_type, r.minutes_max, {
        weekday: r.weekday,
      }),
    ),
    cardio: [],
    mobility: [],
  };
}

function runOf(
  session_id: string,
  run_type: string,
  minutes: number | null,
  over: Partial<Run> = {},
): Run {
  return {
    session_id,
    run_type,
    weekday: null,
    minutes,
    work_s: null,
    placement: "own_day",
    after_session_id: null,
    same_day_split: false,
    is_race: false,
    ...over,
  };
}

const STRENGTH = () => [
  itemOf("pec-deck", 3),
  itemOf("straight-arm-pulldown", 3),
  itemOf("lateral-raise", 3),
];
const LEGS = () => [itemOf("leg-extension", 3), itemOf("calf-raise", 3)];

function planWith(
  over: Partial<PlanUnderCheck> & { items?: Item[] },
): PlanUnderCheck {
  const { items, ...rest } = over;
  return {
    plan_version_id: "pv-free",
    days_per_week: 3,
    sessions: [
      {
        session_id: "a",
        session_name: "Einheit A",
        weekday: 1,
        cardio_finisher_min: null,
        items: items ?? STRENGTH(),
      },
    ],
    runs: [],
    cardio: [],
    mobility: [],
    ...rest,
  };
}

function mobOf(
  session_id: string,
  kind: string,
  exercises: Mobility["exercises"],
  over: Partial<Mobility> = {},
): Mobility {
  return {
    session_id,
    kind,
    weekdays: [3],
    minutes: 10,
    after_session_id: null,
    before_session_id: null,
    exercises,
    ...over,
  };
}
const ex = (
  areas: string[],
  mode: "hold" | "flow" | "reps",
  seconds: number | null,
): Mobility["exercises"][number] => ({
  exercise_id: `mob-${areas.join("-")}-${mode}`,
  areas,
  mode,
  seconds,
  timing_use: mode === "hold" ? "post" : "pre",
});

const settle = (v: number) => Math.round(v * 1e9) / 1e9;
function estimate(
  minutes: number,
  budget: number,
  combine = 0,
): SessionTimeEstimate {
  return {
    minutes: Math.ceil(settle(minutes)),
    // OR-108: `combine` is an optional extra; the budget covers the rest.
    strength_minutes: Math.ceil(settle(minutes - combine)),
    extra_minutes: Math.ceil(settle(combine)),
    parts: {
      warmup: 0,
      work: minutes - combine,
      rest: 0,
      changeover: 0,
      cardio: 0,
      mobility_after: 0,
      combine_run: combine,
    },
    unknown_items: [],
    budget_ratio: settle((minutes - combine) / budget),
    band: null,
    model_version: SESSION_TIME_VERSION,
  };
}

function inputOf(
  p: PlanUnderCheck,
  scaffold: Planned | null,
  profile: PlannerProfile | null,
  over: Partial<RuleInput> = {},
  c: CheckContext = ctx(),
): RuleInput {
  return { ...deriveRuleInput(p, scaffold, profile, c), ...over };
}
const check = (rules: readonly PlanRule[], input: RuleInput): Raw[] =>
  rules.flatMap((r) => r.check(input));
const codesOf = (raws: readonly Raw[], only?: PlanRuleCode[]) =>
  raws.map((f) => f.code).filter((c) => only === undefined || only.includes(c));

const seen: Array<{
  code: string;
  message_de: string;
  fix_hint_de: string | null;
  drawback_de: string | null;
}> = [];

const P0 = p0();
const S0 = scaffoldOf(P0);

/* ------------------------------------------------------------ tests */

describe("the 26 codes of W3-04 and their texts", () => {
  test("time owns 4, run 10, volume 12 codes: exactly the package's 26 (A2 7.2)", () => {
    const own = [...VOLUME_RULES, ...TIME_RULES, ...RUN_RULES].flatMap(
      (r) => r.codes,
    );
    expect(new Set(own).size).toBe(own.length);
    expect([...own].sort()).toEqual(
      [
        "leg_load_above_skeleton",
        "weekly_sets_out_of_tolerance",
        "focus_not_emphasised",
        "beginner_group_frequency_low",
        "time_budget_exceeded",
        "time_budget_long",
        "weekly_sets_below_minimum",
        "volume_below_range",
        "session_group_overload",
        "session_sets_max",
        "heavy_leg_sets_range",
        "split_low_frequency",
        "split_missing_group",
        "split_days_mismatch",
        "secondary_goal_dropped_time",
        "hard_share_high",
        "easy_share_min",
        "single_run_growth",
        "strength_priority_run_volume_high",
        "runner_no_leg_or_calf",
        "runner_slot_unfilled",
        "runner_foot_missing",
        "stretch_before_training_long",
        "stretch_time_low",
        "low_time_slow_progress",
        "cardio_gap",
      ].sort(),
    );
    expect(TIME_RULES.flatMap((r) => r.codes)).toHaveLength(4);
    expect(RUN_RULES.flatMap((r) => r.codes)).toHaveLength(10);
    expectRuleTextsOk(TIME_RULES);
    expectRuleTextsOk(RUN_RULES);
  });
});

describe("time_budget_long and time_budget_exceeded (R-F63-03/-04, R-F80-09, E5 B23)", () => {
  const TIME: PlanRuleCode[] = ["time_budget_long", "time_budget_exceeded"];
  const at = (minutes: number, budget: number, combine = 0) =>
    codesOf(
      check(
        TIME_RULES,
        inputOf(planWith({}), null, p0({ session_minutes: budget }), {
          session_minutes: { a: estimate(minutes, budget, combine) },
        }),
      ),
      TIME,
    );

  test("B23: 52 / 59 / 63 minutes at 45 give nothing / a hint / a block", () => {
    expect(at(52, 45)).toEqual([]);
    expect(at(59, 45)).toEqual(["time_budget_long"]);
    expect(at(63, 45)).toEqual(["time_budget_exceeded"]);
  });

  test("E5 1.6: exactly at the bounds: 54.0 nothing, 54.1 hint, 60.75 hint, 60.8 block", () => {
    expect([TIME_HINT_ABOVE, TIME_OVERRIDABLE_ABOVE]).toEqual([1.2, 1.35]);
    expect(at(54, 45)).toEqual([]);
    expect(at(54.1, 45)).toEqual(["time_budget_long"]);
    expect(at(60.75, 45)).toEqual(["time_budget_long"]);
    expect(at(60.8, 45)).toEqual(["time_budget_exceeded"]);
  });

  test("short sessions (OR-56 Nr. 3, OR-61 Nr. 4): a 20-minute session at r = 1.40 is no block, above it is", () => {
    expect([SHORT_SESSION_MAX_MIN, SHORT_SESSION_MAX_RATIO]).toEqual([30, 1.4]);
    expect(at(28, 20)).toEqual(["time_budget_long"]);
    expect(at(28.2, 20)).toEqual(["time_budget_exceeded"]);
    expect(at(42, 30)).toEqual(["time_budget_long"]);
    // From 31 minutes the ordinary limit 1.35 holds.
    expect(at(41.85, 31)).toEqual(["time_budget_long"]);
    expect(at(42, 31)).toEqual(["time_budget_exceeded"]);
  });

  test("a session the planner built tight does not report time_budget_long a second time (OR-55 F3)", () => {
    const key = S0.template.sessions[0]!.session_key;
    const budget = S0.template.sessions[0]!.budget_min;
    const tight = (on: boolean): Planned => ({
      ...S0,
      template: {
        ...S0.template,
        feasibility: {
          ...S0.template.feasibility,
          codes: on ? ["session_time_tight"] : [],
        },
        sessions: S0.template.sessions.map((s, i) =>
          i === 0 ? { ...s, planned_min: Math.ceil(budget * 1.3) } : s,
        ),
      },
    });
    const run = (scaffold: Planned) =>
      codesOf(
        check(
          TIME_RULES,
          inputOf(planOf(scaffold), scaffold, P0, {
            session_minutes: {
              [`sess-${key}`]: estimate(budget * 1.3, budget),
            },
          }),
        ),
        TIME,
      );
    expect(run(tight(true))).toEqual([]);
    expect(run(tight(false))).toEqual(["time_budget_long"]);
  });

  test("OR-64 Nr. 4: tight is only suppressed while the estimate is not above the planned time", () => {
    const key = S0.template.sessions[0]!.session_key;
    const budget = S0.template.sessions[0]!.budget_min;
    const planned = Math.ceil(budget * 1.3);
    const scaffold: Planned = {
      ...S0,
      template: {
        ...S0.template,
        feasibility: {
          ...S0.template.feasibility,
          codes: ["session_time_tight"],
        },
        sessions: S0.template.sessions.map((s, i) =>
          i === 0 ? { ...s, planned_min: planned } : s,
        ),
      },
    };
    const run = (minutes: number) =>
      codesOf(
        check(
          TIME_RULES,
          inputOf(planOf(scaffold), scaffold, P0, {
            session_minutes: { [`sess-${key}`]: estimate(minutes, budget) },
          }),
        ),
        TIME,
      );
    expect(run(planned)).toEqual([]);
    expect(run(planned + 1)).toEqual(["time_budget_long"]);
  });

  test("OR-108: the combined run (also the week's taper value) is optional and never counts against the budget", () => {
    const session = S0.template.sessions[0]!;
    const budget = session.budget_min;
    const p = planOf(S0);
    const weekWith = (combine: number | null | undefined): WeekScaffold => ({
      ...S0.standard_week,
      days: S0.standard_week.days.map((d) =>
        d.strength?.session_key === session.session_key
          ? {
              ...d,
              strength: {
                ...d.strength,
                ...(combine === undefined ? {} : { combine_run_min: combine }),
              },
            }
          : d,
      ),
    });
    const run = (combine: number | null | undefined, strength: number) =>
      codesOf(
        check(
          TIME_RULES,
          inputOf(p, S0, P0, {
            week: weekWith(combine),
            session_minutes: {
              [`sess-${session.session_key}`]: estimate(
                strength + 30 + COMBINE_TRANSITION_MIN,
                budget,
                30 + COMBINE_TRANSITION_MIN,
              ),
            },
          }),
        ),
        TIME,
      );
    // The strength block alone sits within the budget: the 35 extra minutes do not block.
    expect(run(undefined, budget)).toEqual([]);
    expect(run(null, budget)).toEqual([]);
    expect(run(20, budget)).toEqual([]);
    // A long strength block still reports, whatever the run does.
    expect(run(undefined, budget * 1.4)).toEqual(["time_budget_exceeded"]);
    expect(run(null, budget * 1.4)).toEqual(["time_budget_exceeded"]);
  });

  test("long run against long_run_budget (U-b-5, R-F101-04/-05): 102 at 75 blocks; firm 75 passes, 76 blocks; the race is exempt", () => {
    const soft = withRun(
      {},
      { long_run_minutes_max: 75, long_run_minutes_firm: false },
    );
    const firm = withRun(
      {},
      { long_run_minutes_max: 75, long_run_minutes_firm: true },
    );
    const long = (
      minutes: number,
      profile: PlannerProfile,
      over: Partial<Run> = {},
    ) =>
      codesOf(
        check(
          TIME_RULES,
          inputOf(
            planWith({ runs: [runOf("long-1", "long", minutes, over)] }),
            null,
            profile,
            { session_minutes: {} },
          ),
        ),
        TIME,
      );
    expect(long(102, soft)).toEqual(["time_budget_exceeded"]);
    expect(long(101, soft)).toEqual(["time_budget_long"]);
    expect(long(90, soft)).toEqual([]);
    expect(long(102, firm)).toEqual(["time_budget_exceeded"]);
    expect(long(75, firm)).toEqual([]);
    expect(long(76, firm)).toEqual(["time_budget_exceeded"]);
    expect(long(200, soft, { run_type: "test", is_race: true })).toEqual([]);
    // A normal run against session_minutes (60): 72 nothing, 73 hint.
    const base = (m: number) =>
      codesOf(
        check(
          TIME_RULES,
          inputOf(planWith({ runs: [runOf("r", "base", m)] }), null, soft, {
            session_minutes: {},
          }),
        ),
        TIME,
      );
    expect([base(72), base(73)]).toEqual([[], ["time_budget_long"]]);
  });

  test("an override with the full scope (session_id) covers the block in a draft", () => {
    const profile = withRun(
      {},
      { long_run_minutes_max: 75, long_run_minutes_firm: false },
    );
    const scaffold = scaffoldOf(profile);
    const base = planOf(scaffold);
    const p = {
      ...base,
      runs: [...base.runs, runOf("long-x", "long", 102, { weekday: 7 })],
    };
    const rules = [...TIME_RULES];
    const open = evaluatePlanWith(rules, p, scaffold, profile, [], ctx());
    const f = open.findings.find((x) => x.code === "time_budget_exceeded");
    expect(f?.scope).toEqual({ session_id: "long-x" });
    expect(Object.keys(f!.scope)).toEqual(
      specOf("time_budget_exceeded").overridable_scope,
    );
    expect(open.passes).toBe(false);
    const override: Override = {
      code: "time_budget_exceeded",
      scope: { session_id: "long-x" },
      // A-7, B-14: the minutes the user accepts.
      value: 102,
      user_wording: "Mein langer Lauf darf länger dauern.",
      drawback_de: drawbackOf("time_budget_exceeded", { session_id: "long-x" }),
      created_at: "2026-12-01T10:00:00.000Z",
      plan_version: "pv-1",
    };
    const covered = evaluatePlanWith(
      rules,
      p,
      scaffold,
      profile,
      [override],
      ctx(),
    );
    expect(
      covered.findings.find((x) => x.code === "time_budget_exceeded")?.status,
    ).toBe("overridden_pending");
    expect(covered.passes).toBe(true);
    seen.push(...open.findings, ...covered.findings);
  });
});

describe("low_time_slow_progress and secondary_goal_dropped_time (R-F74-02, R-F3-07)", () => {
  const low = (profile: PlannerProfile) =>
    codesOf(
      check(
        TIME_RULES,
        inputOf(planWith({}), null, profile, { session_minutes: {} }),
      ),
      ["low_time_slow_progress"],
    );
  test("30 minutes on 2 days is a hint; 31 minutes or 3 days are not", () => {
    expect(low(p0({ session_minutes: 30, days_per_week: 2 }))).toEqual([
      "low_time_slow_progress",
    ]);
    expect(low(p0({ session_minutes: 31, days_per_week: 2 }))).toEqual([]);
    expect(low(p0({ session_minutes: 30, days_per_week: 3 }))).toEqual([]);
  });
  test("the planner's notice is said once; without it nothing", () => {
    const withNotice: Planned = {
      ...S0,
      template: {
        ...S0.template,
        notices: [
          ...S0.template.notices,
          { code: "secondary_goal_dropped_time", data: {} },
        ],
      },
    };
    const r = evaluatePlanWith(
      TIME_RULES,
      planOf(withNotice),
      withNotice,
      P0,
      [],
      ctx(),
    );
    expect(
      r.findings
        .filter((f) => f.code === "secondary_goal_dropped_time")
        .map((f) => f.class),
    ).toEqual(["hint"]);
    seen.push(...r.findings);
    expect(
      evaluatePlanWith(TIME_RULES, planOf(S0), S0, P0, [], ctx()).findings.some(
        (f) => f.code === "secondary_goal_dropped_time",
      ),
    ).toBe(false);
  });
});

describe("hard_share_high and easy_share_min (R-F45-02/-03, R-F94-03, OR-55 F4)", () => {
  const SHARES: PlanRuleCode[] = ["hard_share_high", "easy_share_min"];
  const shares = (runs: Run[], cardio: PlanUnderCheck["cardio"] = []) =>
    codesOf(
      check(
        RUN_RULES,
        inputOf(planWith({ items: [], runs, cardio }), null, null),
      ),
      SHARES,
    );
  test("E5 1.6: 15 % hard work is quiet, 15.1 % a hint; 20 % keeps 80 % easy, 21 % does not", () => {
    expect([HARD_SHARE_HINT, EASY_SHARE_MIN]).toEqual([0.15, 0.8]);
    const tempo = (work_s: number, minutes = 20) => [
      runOf("b", "base", 100 - minutes),
      runOf("t", "tempo", minutes, { work_s }),
    ];
    expect(shares(tempo(900))).toEqual([]);
    expect(shares(tempo(906))).toEqual(["hard_share_high"]);
    expect(shares(tempo(1200))).toEqual(["hard_share_high"]);
    expect(shares(tempo(1260, 21))).toEqual([
      "hard_share_high",
      "easy_share_min",
    ]);
  });
  test("the race counts in neither numerator nor denominator (OR-64 Nr. 1); cardio counts; unknown minutes stay unknown", () => {
    expect(shares([runOf("b", "base", 70)])).toEqual([]);
    // Race week: the race (even with unknown minutes) is out, the training runs speak.
    expect(
      shares([
        runOf("b", "base", 70),
        runOf("race", "test", 30, { is_race: true }),
      ]),
    ).toEqual([]);
    expect(
      shares([
        runOf("b", "base", 70),
        runOf("race", "test", null, { is_race: true }),
      ]),
    ).toEqual([]);
    expect(
      shares([
        runOf("t", "tempo", 30, { work_s: 1800 }),
        runOf("b", "base", 70),
        runOf("race", "test", 400, { is_race: true }),
      ]),
    ).toEqual(["hard_share_high", "easy_share_min"]);
    expect(shares([runOf("race", "test", 60, { is_race: true })])).toEqual([]);
    const cardio = (intensity: "easy" | "hard") => [
      {
        session_id: "c",
        weekday: 6 as IsoWeekday,
        minutes: 30,
        intensity,
        modality: "bike",
      },
    ];
    expect(shares([runOf("b", "base", 80)], cardio("easy"))).toEqual([]);
    expect(shares([runOf("b", "base", 80)], cardio("hard"))).toEqual(SHARES);
    expect(shares([runOf("b", "base", 80), runOf("x", "mystery", 20)])).toEqual(
      ["hard_share_high"],
    );
    expect(
      shares([
        runOf("b", "base", null),
        runOf("t", "tempo", 20, { work_s: 1200 }),
      ]),
    ).toEqual([]);
  });
});

describe("single_run_growth (R-F46-02, E5 1.6)", () => {
  const growth = (
    minutes: number,
    profile: PlannerProfile,
    over: Partial<Run> = {},
    c = ctx(),
  ) =>
    check(
      RUN_RULES,
      inputOf(
        planWith({ runs: [runOf("r1", "base", minutes, over)] }),
        null,
        profile,
        {},
        c,
      ),
    ).filter((f) => f.code === "single_run_growth");
  const runner = withRun({}, { longest_run_4w_min: 60 });
  test("longest 60 gives a cap of 66: 66 is quiet, 67 a hint; the race is exempt", () => {
    expect(singleRunCap(60)).toBe(66);
    expect(growth(66, runner)).toEqual([]);
    const f = growth(67, runner);
    expect(f.map((x) => x.scope)).toEqual([{ run_session_id: "r1" }]);
    expect(f[0]!.data).toMatchObject({ cap: 66, value: 67 });
    expect(growth(120, runner, { run_type: "test", is_race: true })).toEqual(
      [],
    );
  });
  test("the week's longest run wins over the profile; unknown longest means no formula", () => {
    const state = {
      ...standardStateFor(S0.template, MON),
      longest_30d_min: 20,
    };
    expect(growth(24, runner, {}, ctx({ week_state: state })).length).toBe(1);
    expect(growth(23, runner, {}, ctx({ week_state: state }))).toEqual([]);
    expect(growth(200, withRun({}, { longest_run_4w_min: null }))).toEqual([]);
  });
});

describe("strength_priority_run_volume_high (R-F54-02, R-F56-02, U-a-42)", () => {
  const high = (runs: Run[], profile: PlannerProfile) =>
    codesOf(check(RUN_RULES, inputOf(planWith({ runs }), null, profile)), [
      "strength_priority_run_volume_high",
    ]);
  const strength = withRun({ primary_goal: "strength" });
  const gain = withRun();
  test("strength priority: 150 run minutes are quiet, 151 a hint", () => {
    expect(priorityOf(strength).priority).toBe("strength");
    expect(STRENGTH_PRIORITY_RUN_MIN_WEEK_HINT).toBe(150);
    expect(
      high([runOf("a", "base", 75), runOf("b", "base", 75)], strength),
    ).toEqual([]);
    expect(
      high([runOf("a", "base", 75), runOf("b", "base", 76)], strength),
    ).toEqual(["strength_priority_run_volume_high"]);
  });
  test("muscle gain: four runs or two hard runs are a hint, three easy runs are not; races do not count", () => {
    expect(priorityOf(gain).priority).toBe("strength");
    const easy = (n: number) =>
      Array.from({ length: n }, (_, i) => runOf(`e${i}`, "base", 30));
    expect(high(easy(3), gain)).toEqual([]);
    expect(high(easy(4), gain)).toEqual(["strength_priority_run_volume_high"]);
    expect(
      high([runOf("t1", "tempo", 30), runOf("t2", "intervals", 30)], gain),
    ).toEqual(["strength_priority_run_volume_high"]);
    expect(
      high([...easy(3), runOf("race", "test", 60, { is_race: true })], gain),
    ).toEqual([]);
    // OR-58 Nr. 3: an unknown run type is not easy, it counts as hard.
    expect(
      high([runOf("m1", "mystery", 30), runOf("m2", "mystery", 30)], gain),
    ).toEqual(["strength_priority_run_volume_high"]);
    expect(high([runOf("m1", "mystery", 30), easy(1)[0]!], gain)).toEqual([]);
    // Running priority: no hint.
    const running = withRun({ primary_goal: "endurance_running" });
    expect(priorityOf(running).priority).not.toBe("strength");
    expect(high(easy(5), running)).toEqual([]);
  });
});

describe("runner_no_leg_or_calf and runner_slot_unfilled (R-F55-08, R-F111-06, OR-55 F3)", () => {
  const runner = withRun();
  test("a running goal without any leg or calf exercise is a hint; a calf raise is enough", () => {
    const codes = (items: Item[], profile: PlannerProfile) =>
      codesOf(
        check(
          RUN_RULES,
          inputOf(
            planWith({ items, runs: [runOf("r", "base", 30)] }),
            null,
            profile,
          ),
        ),
        ["runner_no_leg_or_calf"],
      );
    expect(codes(STRENGTH(), runner)).toEqual(["runner_no_leg_or_calf"]);
    expect(codes([...STRENGTH(), itemOf("calf-raise", 3)], runner)).toEqual([]);
    expect(codes(STRENGTH(), P0)).toEqual([]);
  });

  test("an empty runner slot of the skeleton is a hint, unless runner_strength was dropped for time", () => {
    const candidates = [
      withRun(),
      withRun({ primary_goal: "endurance_running" }),
      withRun({ priority_override: "balanced" }),
    ];
    const found = candidates
      .map((profile) => ({ profile, scaffold: scaffoldOf(profile) }))
      .find(({ scaffold }) =>
        scaffold.template.sessions.some((s) =>
          s.slots.some((x) => x.runner_slot_type !== null),
        ),
      );
    expect(found).toBeDefined();
    const { profile, scaffold } = found!;
    const full = planOf(scaffold);
    const runnerSlot = scaffold.template.sessions
      .flatMap((s) => s.slots.map((slot) => ({ s, slot })))
      .find(({ slot }) => slot.runner_slot_type !== null)!;
    const unfilled = (p: PlanUnderCheck, sc: Planned) =>
      check(RUN_RULES, inputOf(p, sc, profile)).filter(
        (f) => f.code === "runner_slot_unfilled",
      );
    const filledSlots = new Set(
      full.sessions.flatMap((s) => s.items.map((i) => i.slot_id)),
    );
    const before = unfilled(full, scaffold).map((f) => f.data.slot_id);
    // Every slot without a representative is reported; the filled ones are not.
    for (const id of before) expect(filledSlots.has(String(id))).toBe(false);
    const without = {
      ...full,
      sessions: full.sessions.map((s) => ({
        ...s,
        items: s.items.filter((i) => i.slot_id !== runnerSlot.slot.slot_id),
      })),
    };
    const after = unfilled(without, scaffold);
    expect(after.map((f) => f.data.slot_id)).toContain(runnerSlot.slot.slot_id);
    expect(
      after.find((f) => f.data.slot_id === runnerSlot.slot.slot_id)?.scope,
    ).toEqual({
      session_id: `sess-${runnerSlot.s.session_key}`,
    });
    const dropped: Planned = {
      ...scaffold,
      template: {
        ...scaffold.template,
        notices: [
          ...scaffold.template.notices,
          { code: "runner_strength_dropped_time", data: {} },
        ],
      },
    };
    expect(unfilled(without, dropped)).toEqual([]);
  });
});

describe("runner_foot_missing, stretch_before_training_long, stretch_time_low (O3, U-b-20, U-b-12, R-F61-04)", () => {
  const runner = withRun();
  const foot = (mobility: Mobility[]) =>
    check(
      RUN_RULES,
      inputOf(
        planWith({
          items: [...STRENGTH(), ...LEGS()],
          runs: [runOf("r", "base", 30)],
          mobility,
        }),
        null,
        runner,
      ),
    ).filter((f) => f.code === "runner_foot_missing");
  test("strength plus running: each routine needs a foot exercise; without routines a warm-up does", () => {
    expect(foot([]).map((f) => f.scope)).toEqual([{}]);
    expect(
      foot([mobOf("m1", "morning", [ex(["hips"], "flow", 60)])]).map(
        (f) => f.scope,
      ),
    ).toEqual([{ session_id: "m1" }]);
    expect(
      foot([
        mobOf("m1", "morning", [
          ex(["hips"], "flow", 60),
          ex(["feet"], "hold", 30),
        ]),
      ]),
    ).toEqual([]);
    expect(foot([mobOf("w1", "warmup", [ex(["feet"], "reps", null)])])).toEqual(
      [],
    );
    // Without runs nothing.
    expect(
      check(
        RUN_RULES,
        inputOf(planWith({ items: [...STRENGTH(), ...LEGS()] }), null, runner),
      ).filter((f) => f.code === "runner_foot_missing"),
    ).toEqual([]);
  });

  test("holds above 60 s per area right before a session are a hint; 60 s or the day before are not", () => {
    const pre = (holds: number[], before: string | null) =>
      check(
        RUN_RULES,
        inputOf(
          planWith({
            mobility: [
              mobOf(
                "m1",
                "session",
                holds.map((s) => ex(["hips"], "hold", s)),
                { before_session_id: before },
              ),
            ],
          }),
          null,
          P0,
        ),
      ).filter((f) => f.code === "stretch_before_training_long");
    expect(PRE_TRAINING_STATIC_HINT_S).toBe(60);
    expect(pre([60], "a")).toEqual([]);
    const f = pre([61], "a");
    expect(f.map((x) => x.scope)).toEqual([{ session_id: "m1" }]);
    expect(f[0]!.data).toMatchObject({ area: "hips", value: 61 });
    expect(pre([40, 30], "a").length).toBe(1);
    expect(pre([120], null)).toEqual([]);
  });

  test("a priority area below 300 s a week is said once; 300 s or unknown seconds are not", () => {
    const profile = p0({
      modules: { ...MODULES, mobility: true, mobility_sessions: true },
      mobility: {
        stiff_areas: ["hips"],
        morning_minutes: null,
        morning_weekdays: null,
        sessions_per_week: 2,
        sessions_minutes: 15,
        placement: "own_days",
      },
    });
    const low = (exercise: Mobility["exercises"][number]) =>
      check(
        RUN_RULES,
        inputOf(
          planWith({
            mobility: [
              mobOf("m1", "session", [exercise], { weekdays: [2, 5] }),
            ],
          }),
          null,
          profile,
        ),
      ).filter((f) => f.code === "stretch_time_low");
    expect(MOBILITY_AREA_SECONDS_WEEK_HINT).toBe(300);
    const f = low(ex(["hips"], "hold", 120));
    expect(f.map((x) => x.scope)).toEqual([{}]);
    expect(f[0]!.data).toMatchObject({ area: "hips", value: 240 });
    expect(low(ex(["hips"], "hold", 150))).toEqual([]);
    expect(low(ex(["hips"], "reps", null))).toEqual([]);
  });
});

describe("cardio_gap (R-F94-05, E5 B22)", () => {
  const withTarget = (target: number): Planned => ({
    ...S0,
    template: {
      ...S0.template,
      cardio_minutes_week: { target, planned: 0, gap: target },
    },
  });
  const gap = (p: PlanUnderCheck, scaffold: Planned = withTarget(150)) =>
    check(RUN_RULES, inputOf(p, scaffold, P0)).filter(
      (f) => f.code === "cardio_gap",
    );
  const cardio = (minutes: number, intensity: "easy" | "hard" = "easy") => ({
    session_id: `c-${minutes}`,
    weekday: 6 as IsoWeekday,
    minutes,
    intensity,
    modality: "bike",
  });
  const runs = [runOf("r1", "base", 35), runOf("r2", "base", 35)];
  test("target 150 met: no gap; 149: a hint with the gap", () => {
    expect(gap(planWith({ runs, cardio: [cardio(80)] }))).toEqual([]);
    const f = gap(planWith({ runs, cardio: [cardio(79)] }));
    expect(f.map((x) => x.scope)).toEqual([{}]);
    expect(f[0]!.data).toMatchObject({ target: 150, planned: 149, value: 1 });
  });
  test("hard minutes count twice, finishers count, no target no hint", () => {
    expect(gap(planWith({ runs, cardio: [cardio(40, "hard")] }))).toEqual([]);
    const finisher = planWith({ runs, cardio: [cardio(65)] });
    finisher.sessions[0]!.cardio_finisher_min = 15;
    expect(gap(finisher)).toEqual([]);
    // A moderate run counts its work parts again (B22 boundary).
    expect(
      gap(
        planWith({
          runs: [
            runOf("r1", "base", 35),
            runOf("r2", "fartlek", 35, { work_s: 600 }),
          ],
          cardio: [cardio(70)],
        }),
      ),
    ).toEqual([]);
    expect(gap(planWith({ runs }), S0)).toEqual([]);
  });
});

describe("planner plans and texts", () => {
  test("a runner's and a fat-loss runner's planner plan raise no block of time and run rules", () => {
    for (const profile of [
      withRun(),
      withRun(
        { primary_goal: "fat_loss", session_minutes: 45 },
        { runs_per_week: 2 },
      ),
    ]) {
      const scaffold = scaffoldOf(profile);
      const r = evaluatePlanWith(
        [...TIME_RULES, ...RUN_RULES],
        planOf(scaffold),
        scaffold,
        profile,
        [],
        ctx(),
      );
      expect(r.findings.filter((f) => f.class !== "hint")).toEqual([]);
      seen.push(...r.findings);
    }
  });
  test("every finding text these tests produced is one short sentence without digits or promises", () => {
    expect(seen.length).toBeGreaterThan(0);
    expectFindingTextsOk(seen);
  });
});
