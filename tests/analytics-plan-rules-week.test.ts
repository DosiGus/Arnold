/**
 * Week rules of the plan check (ARN-WP W3-02; Handbuch 5.3; E6 2.1, 2.2,
 * 2.7; E5 1.5 matrix rows, 1.6 limits, B09, B10, B26, B27, B34, B35; OR-55
 * F3/F4/F5). Plans are built from the planner's own scaffolds (first
 * candidate per slot, runs and cardio as in the template) and then changed
 * like a user or the model would. No test relies on fixed planner numbers:
 * limits are read from the checked week or the constants.
 */
import { describe, expect, test } from "vitest";
import {
  deriveRuleInput,
  evaluatePlanWith,
} from "../src/analytics/plan-rules/evaluate";
import { drawbackOf } from "../src/analytics/plan-rules/overrides";
import {
  WEEK_RULES,
  effectiveCardio,
  effectiveRuns,
  planDays,
  longestChain,
  shortestPossibleChain,
} from "../src/analytics/plan-rules/rules-week";
import { candidatesFor } from "../src/analytics/planner/candidates";
import {
  BEGINNER_DAYS_OVERRIDABLE_ABOVE,
  BEGINNER_END_MIN_SESSIONS,
  BEGINNER_END_MIN_WEEK,
  BEGINNER_FIRST_WEEKS_DAYS,
  BEGINNER_MAX_STRENGTH_DAYS_WISH,
  CARDIO_HARD_UNITS_MAX,
  HARD_RUNS_ABSOLUTE_MAX,
  LEG_MUSCLES,
  MIN_AGE_YEARS,
  REENTRY_NO_HARD_ABOVE_DAYS,
} from "../src/analytics/planner/constants";
import { traitsOf } from "../src/analytics/planner/exercise-traits";
import type {
  CheckContext,
  IsoWeekday,
  Override,
  PlannerProfile,
  PlannerState,
  PlanRule,
  PlanRuleCode,
  PlanUnderCheck,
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
  B03,
  B_CASES,
  CATALOG,
  MON,
  RUN_BEGINNER,
  addDays,
  p0,
  plan,
  runOnly,
  withRun,
} from "./analytics-week-planner-fixtures";
import {
  expectFindingTextsOk,
  expectRuleTextsOk,
} from "./helpers/plan-rules-text";

/* ------------------------------------------------------------ builders */

type Planned = Extract<StoredScaffold, { kind: "planned" }>;
type Session = PlanUnderCheck["sessions"][number];
type Run = PlanUnderCheck["runs"][number];
type Cardio = PlanUnderCheck["cardio"][number];
type Raw = ReturnType<PlanRule["check"]>[number];

function scaffoldOf(profile: PlannerProfile): Planned {
  const template = plan(profile, "onboarding");
  expect(template.status, "template status").toBe("ok");
  const standard_week = planWeek(
    template,
    standardStateFor(template, MON),
    profile,
  );
  const bindings: Record<string, string> = {};
  for (const s of template.sessions)
    bindings[`s:${s.session_key}`] = `sess-${s.session_key}`;
  for (const r of template.runs)
    bindings[`r:${r.run_slot_id}`] = `run-${r.run_slot_id}`;
  for (const c of template.cardio)
    bindings[`c:${c.cardio_slot_id}`] = `cardio-${c.cardio_slot_id}`;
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
    bindings,
    created_at_utc: "2026-12-01T00:00:00.000Z",
  };
}

/** The plan the scaffold describes: first candidate per slot, runs, cardio. */
function planOf(scaffold: Planned): PlanUnderCheck {
  const t = scaffold.template;
  const weekSlots = new Map(
    scaffold.standard_week.days.flatMap((d) =>
      (d.strength?.slots ?? []).map((s) => [s.slot_id, s] as const),
    ),
  );
  return {
    plan_version_id: "pv-1",
    days_per_week: scaffold.profile.days_per_week,
    sessions: t.sessions.map((session) => ({
      session_id: `sess-${session.session_key}`,
      session_name: session.name_de,
      weekday: session.weekday,
      cardio_finisher_min: session.cardio_finisher_min,
      items: session.slots.flatMap((slot, index) => {
        const id = candidatesFor(slot, scaffold.profile, CATALOG, [])[0]
          ?.exercise_id;
        const row = CATALOG.find((e) => e.exercise_id === id);
        if (row === undefined) return [];
        const week = weekSlots.get(slot.slot_id);
        return [
          {
            plan_item_id: `${session.session_key}-${index + 1}`,
            slot_id: slot.slot_id,
            exercise_id: row.exercise_id,
            traits: traitsOf(row),
            catalog: {
              known: true,
              kind: row.kind,
              level: row.level,
              needs: row.needs,
              execution_mode: row.default_execution_mode,
            },
            primary_muscles: row.primary_muscles,
            secondary_muscles: row.secondary_muscles,
            role: slot.role,
            sets: week?.sets_target ?? slot.sets_target,
            reps_min: slot.reps_min,
            reps_max: slot.reps_max,
            target_seconds: slot.target_seconds,
            target_rir: week?.target_rir ?? slot.target_rir,
            rest_seconds: slot.rest_s,
            set_scheme:
              slot.set_scheme === "top_backoff" ? "top_backoff" : null,
            superset_group: null,
            exercise_order: index + 1,
          },
        ];
      }),
    })),
    runs: t.runs.map((r) => ({
      session_id: `run-${r.run_slot_id}`,
      run_type: r.run_type,
      weekday: r.weekday,
      minutes: r.minutes_max,
      work_s: null,
      placement: r.placement,
      after_session_id:
        r.after_session_key === null ? null : `sess-${r.after_session_key}`,
      same_day_split: false,
      is_race: r.is_race,
    })),
    cardio: t.cardio.map((c) => ({
      session_id: `cardio-${c.cardio_slot_id}`,
      weekday: c.weekday,
      minutes: c.minutes,
      intensity: c.intensity,
      modality: c.modality,
    })),
    mobility: [],
  };
}

const ctx = (week_state: PlannerState | null = null): CheckContext => ({
  week_state,
  version_state: "draft",
  hints_already_reported: [],
});

/** Raw findings of the week rules (planned mode unless `scaffold` is null). */
function check(
  p: PlanUnderCheck,
  scaffold: Planned | null,
  profile: PlannerProfile | null = scaffold?.profile ?? null,
  state: PlannerState | null = null,
): Raw[] {
  const input = deriveRuleInput(p, scaffold, profile, ctx(state));
  return WEEK_RULES.flatMap((rule) => rule.check(input));
}
const codesOf = (findings: readonly Raw[]): PlanRuleCode[] => [
  ...new Set(findings.map((f) => f.code)),
];
const one = (findings: readonly Raw[], code: PlanRuleCode): Raw | undefined =>
  findings.find((f) => f.code === code);

/** A copy of the plan (tests change it freely). */
const copy = (p: PlanUnderCheck): PlanUnderCheck => structuredClone(p);
const extraSession = (
  id: string,
  weekday: IsoWeekday | null,
  from: Session,
): Session => ({
  ...structuredClone(from),
  session_id: id,
  weekday,
});
const easyRun = (
  id: string,
  weekday: IsoWeekday | null,
  over: Partial<Run> = {},
): Run => ({
  session_id: id,
  run_type: "base",
  weekday,
  minutes: 30,
  work_s: null,
  placement: "own_day",
  after_session_id: null,
  same_day_split: false,
  is_race: false,
  ...over,
});
const cardio = (
  id: string,
  weekday: IsoWeekday,
  intensity: Cardio["intensity"],
): Cardio => ({
  session_id: id,
  weekday,
  minutes: 40,
  intensity,
  modality: "bike",
});
const usedDays = (p: PlanUnderCheck): Set<number> =>
  new Set(
    [
      ...p.sessions.map((s) => s.weekday),
      ...p.runs.filter((r) => !r.is_race).map((r) => r.weekday),
      ...p.cardio.map((c) => c.weekday),
    ].filter((d): d is IsoWeekday => d !== null),
  );
const freeDays = (p: PlanUnderCheck): IsoWeekday[] =>
  ([1, 2, 3, 4, 5, 6, 7] as IsoWeekday[]).filter((d) => !usedDays(p).has(d));
const weekOf = (s: Planned, state: PlannerState | null = null): WeekScaffold =>
  planWeek(s.template, state ?? standardStateFor(s.template, MON), s.profile);

const caseOf = (id: string): PlannerProfile => {
  const found = B_CASES.find((c) => c.id === id);
  if (found === undefined) throw new Error(`no case ${id}`);
  return found.profile;
};

const WS = scaffoldOf(B03()); // W-S of E5 1.5 (B03)
const P0 = scaffoldOf(p0());

/* ------------------------------------------------------------ frame */

describe("rule file frame", () => {
  test("the rules own the eighteen week codes of W3-02, texts pass", () => {
    expect(WEEK_RULES.flatMap((r) => r.codes).sort()).toEqual(
      [
        "missing_required_input",
        "age_below_minimum",
        "warning_sign_active",
        "race_beyond_half_marathon",
        "days_total_exceeded",
        "fixed_day_violated",
        "no_rest_day",
        "fewer_days_than_skeleton",
        "beginner_days_exceeded",
        "max_days_in_row_exceeded",
        "strength_sessions_mismatch",
        "run_sessions_mismatch",
        "beginner_strength_sessions_exceeded",
        "hard_run_forbidden",
        "hard_runs_exceeded",
        "hard_units_exceeded",
        "beginner_days_capped",
        "feasibility",
      ].sort(),
    );
    expectRuleTextsOk(WEEK_RULES);
  });

  test("plans straight from the planner raise no block (B cases, standard week)", () => {
    for (const c of B_CASES) {
      if (c.profile.path === "own_plan") continue;
      const t = plan(c.profile, "onboarding");
      if (t.status !== "ok") continue;
      const s = scaffoldOf(c.profile);
      const result = evaluatePlanWith(
        WEEK_RULES,
        planOf(s),
        s,
        c.profile,
        [],
        ctx(),
      );
      expect(
        result.findings.filter((f) => f.class !== "hint").map((f) => f.code),
        c.id,
      ).toEqual([]);
      expectFindingTextsOk(result.findings);
    }
  });
});

/* ------------------------------------------------------------ inputs */

describe("inputs (profile rules, R-F1-02, R-F1-07, F100, F109)", () => {
  const P = planOf(P0);
  test("missing_required_input: health notice missing (B34), no sessions minutes (B35)", () => {
    const noNotice = check(P, P0, p0({ health_notice: null }));
    expect(one(noNotice, "missing_required_input")?.data.missing).toBe(
      "person.health_notice",
    );
    const noMinutes = check(P, P0, p0({ session_minutes: Number.NaN }));
    expect(one(noMinutes, "missing_required_input")?.data.missing).toBe(
      "training.session_minutes",
    );
    // Only voluntary fields missing (job, age): no finding.
    expect(codesOf(check(P, P0, p0({ job: null, age_years: null })))).toEqual(
      [],
    );
  });

  test(`age_below_minimum below ${MIN_AGE_YEARS} or without the adult confirmation`, () => {
    expect(codesOf(check(P, P0, p0({ age_years: MIN_AGE_YEARS - 1 })))).toEqual(
      ["age_below_minimum"],
    );
    const unconfirmed = p0({
      health_notice: {
        text_version: "v1",
        adult_confirmed: false as unknown as true,
      },
    });
    expect(codesOf(check(P, P0, unconfirmed))).toEqual(["age_below_minimum"]);
    expect(codesOf(check(P, P0, p0({ age_years: MIN_AGE_YEARS })))).toEqual([]);
  });

  test("warning_sign_active only for stop_and_check (L-06)", () => {
    expect(
      codesOf(check(P, P0, p0({ safety_state: "stop_and_check" }))),
    ).toEqual(["warning_sign_active"]);
    // "Bereich vorübergehend schonen" is no stop state.
    expect(codesOf(check(P, P0, p0({ protect_areas_temp: ["knee"] })))).toEqual(
      [],
    );
  });

  test("race_beyond_half_marathon above the half marathon, not at it (B27c)", () => {
    const marathon = withRun(
      {},
      { race_distance_km: 42.195, goal: "half_marathon" },
    );
    expect(codesOf(check(P, P0, marathon))).toContain(
      "race_beyond_half_marathon",
    );
    const half = withRun(
      {},
      { race_distance_km: 21.0975, goal: "half_marathon" },
    );
    expect(codesOf(check(P, P0, half))).not.toContain(
      "race_beyond_half_marathon",
    );
    // OR-62 F2: the border itself, 21.1 km, is allowed; just above it not.
    const at = withRun({}, { race_distance_km: 21.1, goal: "half_marathon" });
    expect(codesOf(check(P, P0, at))).not.toContain(
      "race_beyond_half_marathon",
    );
    const above = withRun(
      {},
      { race_distance_km: 21.2, goal: "half_marathon" },
    );
    expect(codesOf(check(P, P0, above))).toContain("race_beyond_half_marathon");
  });

  test("without profile the profile rules fall away", () => {
    expect(check(P, null, null)).toEqual([]);
  });

  test("the four data rules stay hard in analysis mode (U-b-30)", () => {
    const result = evaluatePlanWith(
      WEEK_RULES,
      P,
      null,
      p0({ age_years: 16 }),
      [],
      ctx(),
    );
    expect(result.mode).toBe("analysis");
    expect(result.findings.map((f) => [f.code, f.class])).toEqual([
      ["age_below_minimum", "hard"],
    ]);
    expect(result.passes).toBe(false);
  });
});

/* ------------------------------------------------------------ days */

describe("days (G-3, F10, F11, D-020)", () => {
  const base = planOf(WS);

  test("days_total_exceeded: W-S plus a strength day (E5 1.5)", () => {
    const p = copy(base);
    const day = freeDays(p)[0] as IsoWeekday;
    p.sessions.push(extraSession("sx", day, p.sessions[0] as Session));
    const f = one(check(p, WS), "days_total_exceeded");
    expect(f?.data.value).toBe(usedDays(p).size);
    expect(codesOf(check(base, WS))).not.toContain("days_total_exceeded");
  });

  test("with extra the runs come on top of the strength days (G-3)", () => {
    const profile = withRun(
      { run_placement: "extra", days_per_week: 4 },
      { runs_per_week: 2 },
    );
    const s = scaffoldOf(profile);
    const p = planOf(s);
    expect(usedDays(p).size).toBeGreaterThan(profile.days_per_week);
    expect(codesOf(check(p, s))).not.toContain("days_total_exceeded");
  });

  test("mobility days never count as training days", () => {
    const p = copy(base);
    p.mobility.push({
      session_id: "m1",
      kind: "session",
      weekdays: freeDays(p),
      minutes: 20,
      after_session_id: null,
      before_session_id: null,
      exercises: [],
    });
    expect(check(p, WS)).toEqual(check(base, WS));
  });

  test("a day with only a race is no training day (E5 B27a, OR-55 F3)", () => {
    const p = copy(base);
    p.runs.push(
      easyRun("race", freeDays(p)[0] as IsoWeekday, {
        run_type: "test",
        is_race: true,
      }),
    );
    expect(codesOf(check(p, WS))).toEqual(codesOf(check(base, WS)));
  });

  test("fixed_day_violated: B10 with Thursday instead of Wednesday", () => {
    const s = scaffoldOf(caseOf("B10"));
    const p = planOf(s);
    expect(codesOf(check(p, s))).not.toContain("fixed_day_violated");
    const moved = copy(p);
    const wed = moved.sessions.find((x) => x.weekday === 3) as Session;
    wed.weekday = 4;
    expect(one(check(moved, s), "fixed_day_violated")?.data.weekday).toBe(4);
  });

  test("no_rest_day at seven days, plus days_total_exceeded below seven (E5 1.5)", () => {
    const p = copy(base);
    for (const d of freeDays(p))
      p.sessions.push(extraSession(`s${d}`, d, p.sessions[0] as Session));
    const codes = codesOf(check(p, WS));
    expect(codes).toContain("no_rest_day");
    expect(codes).toContain("days_total_exceeded");
  });

  test("six training days and one mobility day: no no_rest_day", () => {
    const p = copy(base);
    const free = freeDays(p);
    for (const d of free.slice(0, -1))
      p.sessions.push(extraSession(`s${d}`, d, p.sessions[0] as Session));
    p.mobility.push({
      session_id: "m1",
      kind: "session",
      weekdays: free.slice(-1),
      minutes: 20,
      after_session_id: null,
      before_session_id: null,
      exercises: [],
    });
    expect(codesOf(check(p, WS))).not.toContain("no_rest_day");
  });

  test("fewer_days_than_skeleton: W-S Sunday run moved onto a strength day", () => {
    const p = copy(base);
    const r = p.runs[0] as Run;
    const host = p.sessions.find((x) => x.weekday !== r.weekday) as Session;
    r.weekday = host.weekday;
    const f = one(check(p, WS), "fewer_days_than_skeleton");
    expect(f?.data).toEqual({
      value: usedDays(p).size,
      expected: usedDays(base).size,
    });
    expect(codesOf(check(base, WS))).not.toContain("fewer_days_than_skeleton");
  });

  test("fewer days stays silent while a unit has no weekday (unknown)", () => {
    const p = copy(base);
    (p.runs[0] as Run).weekday = null;
    expect(codesOf(check(p, WS))).not.toContain("fewer_days_than_skeleton");
  });

  test("planner caps compare against the standard week (OR-55 F3)", () => {
    // B09a: wish 6, planner plans fewer (beginner_days_capped).
    const s = scaffoldOf(caseOf("B09a"));
    const codes = codesOf(check(planOf(s), s));
    expect(codes).toContain("beginner_days_capped");
    expect(codes).not.toContain("fewer_days_than_skeleton");
    expect(codes).not.toContain("days_total_exceeded");
  });
});

describe("days_total_exceeded lifts to the standard week only with a notice (OR-62 F4)", () => {
  const sc = scaffoldOf(P0.profile);
  const p = planOf(sc);
  const standard = planDays(p).days.size;
  const fewer: PlannerProfile = { ...sc.profile, days_per_week: standard - 1 };
  const withNotices = (codes: string[]): Planned => ({
    ...sc,
    template: {
      ...sc.template,
      notices: codes.map((code) => ({
        code: code as Planned["template"]["notices"][number]["code"],
        data: {},
      })),
    },
  });

  test("without a notice the wish is the limit", () => {
    expect(codesOf(check(p, withNotices([]), fewer))).toContain(
      "days_total_exceeded",
    );
  });

  test("each notice of the planner lifts the days to the standard week", () => {
    for (const code of [
      "days_capped_fixed_weekdays",
      "beginner_days_capped",
      "modules_exceed_days",
      "strength_days_wish_raised",
    ])
      expect(codesOf(check(p, withNotices([code]), fewer)), code).not.toContain(
        "days_total_exceeded",
      );
  });
});

describe("beginners (F14, G-7, U-a-18, B09)", () => {
  const beginner = p0({
    strength_level: "beginner",
    days_per_week: 6,
    split: "upper_lower",
  });
  const s = scaffoldOf(beginner);
  const base = planOf(s);
  const withDays = (n: number): PlanUnderCheck => {
    const p = copy(base);
    for (const d of freeDays(p)) {
      if (usedDays(p).size >= n) break;
      p.sessions.push(extraSession(`s${d}`, d, p.sessions[0] as Session));
    }
    expect(usedDays(p).size).toBe(n);
    return p;
  };

  test(`beginner_strength_sessions_exceeded above ${BEGINNER_MAX_STRENGTH_DAYS_WISH} strength days (B09c)`, () => {
    expect(
      codesOf(check(withDays(BEGINNER_MAX_STRENGTH_DAYS_WISH + 1), s)),
    ).toContain("beginner_strength_sessions_exceeded");
    expect(
      codesOf(check(withDays(BEGINNER_MAX_STRENGTH_DAYS_WISH), s)),
    ).not.toContain("beginner_strength_sessions_exceeded");
  });

  test(`beginner_days_exceeded above ${BEGINNER_DAYS_OVERRIDABLE_ABOVE} days in weeks 1–4 (B09d)`, () => {
    const six = withDays(BEGINNER_DAYS_OVERRIDABLE_ABOVE + 1);
    const five = withDays(BEGINNER_DAYS_OVERRIDABLE_ABOVE);
    expect(codesOf(check(six, s))).toContain("beginner_days_exceeded");
    expect(codesOf(check(five, s))).not.toContain("beginner_days_exceeded");
    // Week 5 after enough sessions: the beginner phase is over.
    const start = addDays(MON, -7 * (BEGINNER_END_MIN_WEEK - 1));
    const later: PlannerState = {
      ...standardStateFor(s.template, MON),
      plan_start_date: start,
      completed: { strength: BEGINNER_END_MIN_SESSIONS, runs: 0, mobility: 0 },
    };
    expect(codesOf(check(six, s, beginner, later))).not.toContain(
      "beginner_days_exceeded",
    );
    const early = {
      ...later,
      completed: {
        strength: BEGINNER_END_MIN_SESSIONS - 1,
        runs: 0,
        mobility: 0,
      },
    };
    expect(codesOf(check(six, s, beginner, early))).toContain(
      "beginner_days_exceeded",
    );
  });

  test("beginner_days_capped is the planner's note (G-7), else nothing", () => {
    expect(one(check(base, s), "beginner_days_capped")?.data).toEqual(
      s.template.notices.find((n) => n.code === "beginner_days_capped")?.data,
    );
    expect(codesOf(check(planOf(P0), P0))).not.toContain(
      "beginner_days_capped",
    );
  });
});

describe("max_days_in_row_exceeded (U-a-17)", () => {
  const make = (days: IsoWeekday[]): PlanUnderCheck => {
    const p = planOf(P0);
    const template = p.sessions[0] as Session;
    p.sessions = days.map((d) => extraSession(`s${d}`, d, template));
    return p;
  };

  test("chain helpers: cyclic chain and the shortest possible chain", () => {
    expect(longestChain(new Set<IsoWeekday>([6, 7, 1, 2]))).toBe(4);
    expect(longestChain(new Set<IsoWeekday>([1, 3, 5]))).toBe(1);
    expect(shortestPossibleChain(5, [1, 2, 3, 4, 5, 6, 7])).toBeLessThan(5);
    expect(shortestPossibleChain(5, [1, 2, 3, 4, 5])).toBe(5);
  });

  test("five days in a row is a hint when avoidable, not with six days", () => {
    expect(
      codesOf(check(make([1, 2, 3, 4, 5]), null, p0({ days_per_week: 5 }))),
    ).toContain("max_days_in_row_exceeded");
    expect(
      codesOf(check(make([1, 2, 3, 5, 6]), null, p0({ days_per_week: 5 }))),
    ).not.toContain("max_days_in_row_exceeded");
    expect(
      codesOf(check(make([1, 2, 3, 4, 5, 6]), null, p0({ days_per_week: 6 }))),
    ).not.toContain("max_days_in_row_exceeded");
  });

  test("an unavoidable chain (fixed weekdays) gives no hint", () => {
    const fixed = p0({ days_per_week: 5, training_days: [1, 2, 3, 4, 5] });
    expect(codesOf(check(make([1, 2, 3, 4, 5]), null, fixed))).not.toContain(
      "max_days_in_row_exceeded",
    );
  });

  test("beginners: four in a row with four days is a hint", () => {
    const beginner = p0({ days_per_week: 4, strength_level: "beginner" });
    expect(codesOf(check(make([1, 2, 3, 4]), null, beginner))).toContain(
      "max_days_in_row_exceeded",
    );
    expect(
      codesOf(check(make([1, 2, 3, 4]), null, p0({ days_per_week: 4 }))),
    ).not.toContain("max_days_in_row_exceeded");
  });
});

/* ------------------------------------------------------------ units */

describe("units against the scaffold (R-F80-01, R-F77-04)", () => {
  const base = planOf(WS);

  test("strength_sessions_mismatch: W-S plus a strength session", () => {
    const p = copy(base);
    p.sessions.push(
      extraSession(
        "sx",
        freeDays(p)[0] as IsoWeekday,
        p.sessions[0] as Session,
      ),
    );
    expect(one(check(p, WS), "strength_sessions_mismatch")?.data).toEqual({
      value: WS.template.sessions.length + 1,
      expected: WS.template.sessions.length,
    });
    // Two sessions swap their days: the number stays.
    const swapped = copy(base);
    const [a, b] = swapped.sessions as [Session, Session];
    [a.weekday, b.weekday] = [b.weekday, a.weekday];
    expect(codesOf(check(swapped, WS))).not.toContain(
      "strength_sessions_mismatch",
    );
  });

  test("run_sessions_mismatch: W-S plus an easy run; a moved run is fine", () => {
    const p = copy(base);
    p.runs.push(easyRun("rx", freeDays(p)[0] as IsoWeekday));
    expect(codesOf(check(p, WS))).toContain("run_sessions_mismatch");
    const moved = copy(base);
    (moved.runs[0] as Run).weekday = freeDays(moved)[0] as IsoWeekday;
    expect(codesOf(check(moved, WS))).not.toContain("run_sessions_mismatch");
  });

  test("a race is no extra run (G-13)", () => {
    const p = copy(base);
    p.runs.push(
      easyRun("race", freeDays(p)[0] as IsoWeekday, {
        run_type: "test",
        is_race: true,
      }),
    );
    expect(codesOf(check(p, WS))).not.toContain("run_sessions_mismatch");
  });

  test("analysis mode: no scaffold comparisons (OR-55 F5)", () => {
    const p = copy(base);
    p.sessions.push(
      extraSession(
        "sx",
        freeDays(p)[0] as IsoWeekday,
        p.sessions[0] as Session,
      ),
    );
    p.runs.push(easyRun("rx", freeDays(p)[0] as IsoWeekday));
    const codes = codesOf(check(p, null, WS.profile));
    expect(codes).not.toContain("strength_sessions_mismatch");
    expect(codes).not.toContain("run_sessions_mismatch");
    expect(codes).not.toContain("fewer_days_than_skeleton");
  });
});

/* ------------------------------------------------------------ hard runs */

describe("hard runs and hard units (U-a-13, G-5, G-13, F83, AB-60)", () => {
  // Many easy runs to turn into hard ones.
  const profile = runOnly(
    { days_per_week: 5 },
    {
      run_level: "advanced",
      runs_per_week: 5,
      longest_run_4w_min: 90,
      base_minutes_per_week: 250,
    },
  );
  const s = scaffoldOf(profile);
  const base = planOf(s);
  const week = weekOf(s);
  const withHard = (n: number): PlanUnderCheck => {
    const p = copy(base);
    let hard = p.runs.filter(
      (r) =>
        r.run_type !== "base" &&
        r.run_type !== "long" &&
        r.run_type !== "recovery",
    ).length;
    for (const r of p.runs) {
      if (hard >= n) break;
      if (r.run_type === "base" || r.run_type === "long") {
        r.run_type = "tempo";
        hard += 1;
      }
    }
    while (hard < n) {
      p.runs.push(easyRun(`h${hard}`, null, { run_type: "intervals" }));
      hard += 1;
    }
    return p;
  };

  test("the base plan is within the week's limits", () => {
    const codes = codesOf(check(base, s));
    expect(codes).not.toContain("hard_runs_exceeded");
    expect(codes).not.toContain("hard_run_forbidden");
  });

  test("hard_runs_exceeded at max + 1, hard_run_forbidden from max + 2 (U-a-13)", () => {
    const plus1 = check(withHard(week.max_hard_runs + 1), s);
    expect(one(plus1, "hard_runs_exceeded")?.data).toEqual({
      value: week.max_hard_runs + 1,
      max: week.max_hard_runs,
    });
    expect(codesOf(plus1)).not.toContain("hard_run_forbidden");
    const plus2 = check(withHard(week.max_hard_runs + 2), s);
    expect(one(plus2, "hard_run_forbidden")?.data.reason).toBe(
      "above_max_plus_one",
    );
    expect(codesOf(plus2)).not.toContain("hard_runs_exceeded");
  });

  test(`more than ${HARD_RUNS_ABSOLUTE_MAX} hard runs are forbidden, also without scaffold`, () => {
    const p = withHard(HARD_RUNS_ABSOLUTE_MAX + 1);
    expect(
      one(check(p, null, profile), "hard_run_forbidden")?.data.reason,
    ).toBe("absolute_max");
    expect(
      codesOf(check(withHard(HARD_RUNS_ABSOLUTE_MAX), null, profile)),
    ).not.toContain("hard_run_forbidden");
  });

  test("a race is no hard run (G-13, OR-55 F4): hard_runs_exceeded without race", () => {
    const atMax = withHard(week.max_hard_runs);
    const withRace = copy(atMax);
    withRace.runs.push(
      easyRun("race", null, { run_type: "test", is_race: true }),
    );
    expect(codesOf(check(withRace, s))).not.toContain("hard_runs_exceeded");
    const asRun = copy(atMax);
    asRun.runs.push(
      easyRun("test", null, { run_type: "test", is_race: false }),
    );
    expect(codesOf(check(asRun, s))).toContain("hard_runs_exceeded");
  });

  test("an unknown run type counts as hard (OR-58 Nr. 3)", () => {
    const p = withHard(week.max_hard_runs);
    p.runs.push(easyRun("x", null, { run_type: "aqua_jogging" }));
    expect(codesOf(check(p, s))).toContain("hard_runs_exceeded");
  });

  test("run beginner: a hard run on day 27 of the block is forbidden, on day 28 not (G-8, B26)", () => {
    const beginner = runOnly(
      { days_per_week: 4 },
      {
        run_level: "beginner",
        longest_run_4w_min: 40,
        base_minutes_per_week: 90,
        run_gap: "none",
        runs_per_week: 4,
      },
    );
    const bs = scaffoldOf(beginner);
    const p = planOf(bs);
    const hardRun = p.runs.find(
      (r) => r.run_type === "fartlek" || r.run_type === "tempo",
    );
    const hardDay = hardRun?.weekday;
    expect(hardDay).not.toBeNull();
    // The user's own hard run: a run the template has hard is downgraded by
    // the week itself (OR-62 F1), so the lock is tested on a changed run.
    (hardRun as Run).run_type = "intervals";
    const dayIndex = (hardDay as number) - 1;
    const stateAt = (blockDay: number): PlannerState => ({
      ...standardStateFor(bs.template, MON),
      run_block_start_date: addDays(MON, dayIndex - blockDay),
    });
    const locked = check(
      p,
      bs,
      beginner,
      stateAt(BEGINNER_FIRST_WEEKS_DAYS - 1),
    );
    expect(one(locked, "hard_run_forbidden")?.data.reason).toBe(
      "first_28_days",
    );
    const open = check(p, bs, beginner, stateAt(BEGINNER_FIRST_WEEKS_DAYS));
    expect(codesOf(open)).not.toContain("hard_run_forbidden");
  });

  test(`re-entry above ${REENTRY_NO_HARD_ABOVE_DAYS} days without running locks hard runs (F44-07)`, () => {
    const at = {
      ...standardStateFor(s.template, MON),
      run_gap_days: REENTRY_NO_HARD_ABOVE_DAYS,
    };
    const over = { ...at, run_gap_days: REENTRY_NO_HARD_ABOVE_DAYS + 1 };
    expect(codesOf(check(base, s, profile, at))).not.toContain(
      "hard_run_forbidden",
    );
    // The template's own hard run is downgraded by the re-entry week
    // (OR-62 F1); a run the user changed to a hard one is locked.
    expect(codesOf(check(base, s, profile, over))).not.toContain(
      "hard_run_forbidden",
    );
    const changed = copy(base);
    const hard = changed.runs.find((r) => r.run_type === "base") as Run;
    hard.run_type = "intervals";
    expect(
      one(check(changed, s, profile, over), "hard_run_forbidden")?.data.reason,
    ).toBe("reentry");
  });

  test("run-walk weeks have no hard run (F96)", () => {
    const rw = scaffoldOf(caseOf("B13"));
    const p = planOf(rw);
    expect(codesOf(check(p, rw))).not.toContain("hard_run_forbidden");
    p.runs.push(easyRun("x", null, { run_type: "tempo" }));
    expect(one(check(p, rw), "hard_run_forbidden")?.data.reason).toBe(
      "run_walk",
    );
  });

  test("previously inactive: no hard run or hard cardio in the first weeks (F109-03, U-b-29)", () => {
    const inactive = withRun(
      { inactive_3m: true, primary_goal: "fat_loss" },
      { runs_per_week: 2 },
    );
    const si = scaffoldOf(inactive);
    const first = {
      ...standardStateFor(si.template, MON),
      plan_start_date: MON,
    };
    expect(weekOf(si, first).modifiers).toContain("inactive_start");
    // The stored plan as the first week has it: no hard run.
    const p = planOf(si);
    for (const r of p.runs) if (r.run_type !== "long") r.run_type = "base";
    expect(codesOf(check(p, si, inactive, first))).not.toContain(
      "hard_run_forbidden",
    );
    const hardRun = copy(p);
    hardRun.runs.push(easyRun("x", null, { run_type: "fartlek" }));
    expect(
      one(check(hardRun, si, inactive, first), "hard_run_forbidden")?.data
        .reason,
    ).toBe("inactive_start");
    const withCardio = copy(p);
    withCardio.cardio.push(cardio("c1", freeDays(p)[0] as IsoWeekday, "hard"));
    expect(
      one(check(withCardio, si, inactive, first), "hard_run_forbidden")?.data
        .reason,
    ).toBe("inactive_start");
    // In the standard week the start is over.
    expect(codesOf(check(withCardio, si))).not.toContain("hard_run_forbidden");
  });

  test("hard cardio for beginners in the first four weeks (AB-60)", () => {
    const beginner = p0({ strength_level: "beginner", days_per_week: 3 });
    const sb = scaffoldOf(beginner);
    const p = copy(planOf(sb));
    p.cardio.push(cardio("c1", freeDays(p)[0] as IsoWeekday, "hard"));
    const first = {
      ...standardStateFor(sb.template, MON),
      plan_start_date: MON,
    };
    expect(
      one(check(p, sb, beginner, first), "hard_run_forbidden")?.data.reason,
    ).toBe("beginner_hard_cardio");
    expect(codesOf(check(p, sb))).not.toContain("hard_run_forbidden");
  });

  test("the planner's own plan in week 1 of a beginner or inactive start passes; the user's hard run does not (OR-62 F1)", () => {
    const profiles = [
      runOnly(
        { days_per_week: 4 },
        {
          run_level: "beginner",
          longest_run_4w_min: 40,
          base_minutes_per_week: 90,
          run_gap: "none",
          runs_per_week: 4,
        },
      ),
      withRun(
        { inactive_3m: true, primary_goal: "fat_loss" },
        { runs_per_week: 3 },
      ),
    ];
    let tested = 0;
    for (const profile of profiles) {
      const sc = scaffoldOf(profile);
      const first: PlannerState = {
        ...standardStateFor(sc.template, MON),
        plan_start_date: MON,
        today_local: MON,
        run_block_start_date: null,
      };
      const w = weekOf(sc, first);
      const down = w.days.flatMap((d) => d.runs).find((r) => r.downgraded);
      if (down === undefined) continue;
      tested += 1;
      const own = planOf(sc);
      const blocks = (p: PlanUnderCheck) =>
        codesOf(check(p, sc, profile, first));
      expect(blocks(own)).not.toContain("hard_run_forbidden");
      expect(blocks(own)).not.toContain("hard_runs_exceeded");
      expect(blocks(own)).not.toContain("hard_units_exceeded");
      // The same plan, but the user turned the downgraded run into intervals.
      const changed = copy(own);
      const run = changed.runs.find(
        (r) => r.session_id === `run-${down.run_slot_id}`,
      ) as Run;
      run.run_type = "intervals";
      const reason = one(
        check(changed, sc, profile, first),
        "hard_run_forbidden",
      )?.data.reason;
      expect(["first_28_days", "inactive_start"]).toContain(reason);
      // A run without binding is measured with its stored type.
      const unbound = copy(own);
      const sc2 = { ...sc, bindings: {} };
      expect(codesOf(check(unbound, sc2, profile, first))).toContain(
        "hard_run_forbidden",
      );
    }
    expect(tested).toBeGreaterThan(0);
  });

  test("a fresh strength profile with reentry_strength passes its own plan; raised leg sets on the lowered day count as stored (W3-01c)", () => {
    const profile = p0({ strength_last_training: "gt12m", days_per_week: 6 });
    const sc = scaffoldOf(profile);
    const first: PlannerState = {
      ...standardStateFor(sc.template, MON),
      plan_start_date: MON,
      today_local: MON,
      run_block_start_date: null,
    };
    const w = weekOf(sc, first);
    expect(w.modifiers).toContain("reentry_strength");
    // Days the week lowers from heavy (the template's) to light.
    const lowered = w.days.filter(
      (d) =>
        d.strength !== null &&
        d.leg_load !== "heavy" &&
        sc.template.days[d.weekday - 1]?.leg_load === "heavy",
    );
    expect(lowered.length).toBeGreaterThan(0);
    const own = planOf(sc);
    const input = deriveRuleInput(own, sc, profile, ctx(first));
    for (const d of lowered)
      expect(input.leg_load_by_weekday[d.weekday]?.level).not.toBe("heavy");
    expect(input.hard_units).toBeLessThanOrEqual(w.max_hard_units_week);
    expect(codesOf(check(own, sc, profile, first))).not.toContain(
      "hard_units_exceeded",
    );
    // The user raised the leg sets of the lowered days: measured as stored.
    const raised = copy(own);
    for (const d of lowered)
      for (const s of raised.sessions.filter((x) => x.weekday === d.weekday))
        for (const item of s.items)
          if (
            item.sets !== null &&
            item.sets > 0 &&
            item.primary_muscles.some((m) =>
              (LEG_MUSCLES as readonly string[]).includes(m),
            )
          )
            item.sets += 1;
    const found = one(check(raised, sc, profile, first), "hard_units_exceeded");
    expect(found?.data.value).toBeGreaterThan(w.max_hard_units_week);
  });

  test("runs the week drops count not at all; a changed or moved run counts as stored (W3-01c)", () => {
    const run = s.template.runs.find(
      (r) =>
        !r.is_race &&
        r.placement === "own_day" &&
        r.weekday !== null &&
        r.weekday <= 6,
    );
    expect(run).toBeDefined();
    const day = run?.weekday as IsoWeekday;
    // Partial week: the run's day lies before today and is skipped.
    const state: PlannerState = {
      ...standardStateFor(s.template, MON),
      today_local: addDays(MON, day),
    };
    expect(weekOf(s, state).days[day - 1]?.skipped).toBe(true);
    const id = `run-${run?.run_slot_id}`;
    const ids = (p: PlanUnderCheck) =>
      effectiveRuns(deriveRuleInput(p, s, profile, ctx(state))).map(
        (r) => r.session_id,
      );
    const own = planOf(s);
    expect(ids(own)).not.toContain(id);
    expect(ids(own)).toHaveLength(own.runs.length - 1);
    const changed = copy(own);
    const changedRun = changed.runs.find((r) => r.session_id === id) as Run;
    changedRun.minutes = (changedRun.minutes as number) + 5;
    expect(ids(changed)).toContain(id);
    const moved = copy(own);
    (moved.runs.find((r) => r.session_id === id) as Run).weekday = 7;
    expect(ids(moved)).toContain(id);
  });

  test("own cardio: the week's downgrade and drop count, a changed unit as stored (W3-01c)", () => {
    const sc = structuredClone(WS);
    const p = copy(planOf(WS));
    const day = freeDays(p)[0] as IsoWeekday;
    sc.template.cardio = [
      {
        cardio_slot_id: "C9",
        weekday: day,
        minutes: 40,
        intensity: "hard",
        counts_as_hard: true,
        modality: "bike",
      },
    ];
    sc.bindings["c:C9"] = "cardio-C9";
    p.cardio = [cardio("cardio-C9", day, "hard")];
    const week = structuredClone(weekOf(WS));
    const weekDay = week.days[day - 1] as WeekScaffold["days"][number];
    weekDay.cardio = [
      {
        cardio_slot_id: "C9",
        minutes: 40,
        intensity: "easy",
        modality: "bike",
        downgraded: true,
      },
    ];
    const of = (plan: PlanUnderCheck) =>
      effectiveCardio({ plan, scaffold: sc, week }).map((c) => c.intensity);
    expect(of(p)).toEqual(["easy"]);
    weekDay.cardio = [];
    expect(of(p)).toEqual([]);
    const changed = copy(p);
    (changed.cardio[0] as Cardio).minutes = 45;
    expect(of(changed)).toEqual(["hard"]);
  });

  test("hard cardio for beginners: week 4 is locked, week 5 is not (AB-60, OR-62 F2)", () => {
    const beginner = p0({ strength_level: "beginner", days_per_week: 3 });
    const sb = scaffoldOf(beginner);
    const p = copy(planOf(sb));
    p.cardio.push(cardio("c1", freeDays(p)[0] as IsoWeekday, "hard"));
    const inWeek = (n: number): PlannerState => ({
      ...standardStateFor(sb.template, MON),
      plan_start_date: MON,
      week_start_local: addDays(MON, 7 * (n - 1)),
      today_local: addDays(MON, 7 * (n - 1)),
    });
    expect(
      one(check(p, sb, beginner, inWeek(4)), "hard_run_forbidden")?.data.reason,
    ).toBe("beginner_hard_cardio");
    expect(codesOf(check(p, sb, beginner, inWeek(5)))).not.toContain(
      "hard_run_forbidden",
    );
  });

  test("the partial first week counts like the planner (G-19, OR-62 F3)", () => {
    const beginner = p0({ strength_level: "beginner", days_per_week: 3 });
    const sb = scaffoldOf(beginner);
    const p = copy(planOf(sb));
    p.cardio.push(cardio("c1", freeDays(p)[0] as IsoWeekday, "hard"));
    const reason = (planStart: string, weekIndex: number) => {
      const week_start = addDays(MON, 7 * weekIndex);
      const state: PlannerState = {
        ...standardStateFor(sb.template, MON),
        plan_start_date: planStart,
        week_start_local: week_start,
        today_local: week_start,
      };
      return one(check(p, sb, beginner, state), "hard_run_forbidden")?.data
        .reason;
    };
    // Plan start on Sunday: less than half of the units are possible in the
    // first week, so it does not count and week 4 is the fifth calendar week.
    expect(reason(addDays(MON, 6), 3)).toBe("beginner_hard_cardio");
    expect(reason(addDays(MON, 6), 4)).toBe("beginner_hard_cardio");
    expect(reason(addDays(MON, 6), 5)).toBeUndefined();
    // Plan start on Monday: the first week counts, week 5 is open.
    expect(reason(MON, 3)).toBe("beginner_hard_cardio");
    expect(reason(MON, 4)).toBeUndefined();
  });

  test("hard_units_exceeded: W-S with hard cardio above the week's maximum (E5 1.5)", () => {
    const p = copy(planOf(WS));
    const w = weekOf(WS);
    const input = deriveRuleInput(p, WS, WS.profile, ctx());
    const room = w.max_hard_units_week - input.hard_units;
    // Up to the maximum with at most one hard cardio unit: no block.
    const free = freeDays(p);
    if (room >= 1) {
      const ok = copy(p);
      ok.cardio.push(cardio("c1", free[0] as IsoWeekday, "hard"));
      expect(codesOf(check(ok, WS))).not.toContain("hard_units_exceeded");
    }
    // One more hard unit than allowed (hard runs, no race).
    const over = copy(p);
    for (let i = 0; i <= Math.max(room, 0); i++)
      over.runs.push(easyRun(`h${i}`, null, { run_type: "intervals" }));
    expect(one(check(over, WS), "hard_units_exceeded")?.data.max).toBe(
      w.max_hard_units_week,
    );
  });

  test(`more than ${CARDIO_HARD_UNITS_MAX} hard cardio unit per week is hard_units_exceeded (R-F94-06)`, () => {
    const p = copy(planOf(P0));
    const free = freeDays(p);
    for (let i = 0; i <= CARDIO_HARD_UNITS_MAX; i++)
      p.cardio.push(cardio(`c${i}`, free[i] as IsoWeekday, "hard"));
    expect(codesOf(check(p, P0))).toContain("hard_units_exceeded");
  });

  test("a race does not count as a hard unit (G-13)", () => {
    const p = copy(planOf(WS));
    const w = weekOf(WS);
    const input = deriveRuleInput(p, WS, WS.profile, ctx());
    for (let i = 0; i < w.max_hard_units_week - input.hard_units; i++)
      p.runs.push(easyRun(`h${i}`, null, { run_type: "intervals" }));
    const race = copy(p);
    race.runs.push(easyRun("race", null, { run_type: "test", is_race: true }));
    expect(codesOf(check(race, WS))).not.toContain("hard_units_exceeded");
  });
});

/* ------------------------------------------------------------ planner hints */

describe("feasibility (R-F5-08, G-11)", () => {
  test("a tight or unrealistic goal is a hint (B13)", () => {
    const s = scaffoldOf(caseOf("B13"));
    expect(s.template.feasibility.level).not.toBe("ok");
    expect(one(check(planOf(s), s), "feasibility")?.data.level).toBe(
      s.template.feasibility.level,
    );
    expect(codesOf(check(planOf(P0), P0))).not.toContain("feasibility");
  });

  test("session_time_tight alone is left to time_budget_long (no double report)", () => {
    const s: Planned = structuredClone(P0);
    s.template.feasibility = {
      level: "tight",
      codes: ["session_time_tight"],
      options_de: [],
    };
    expect(codesOf(check(planOf(P0), s))).not.toContain("feasibility");
    s.template.feasibility.codes.push("strength_sets_below_minimum");
    expect(one(check(planOf(P0), s), "feasibility")?.data.codes).toBe(
      "strength_sets_below_minimum",
    );
  });
});

/* ------------------------------------------------------------ evaluate */

const overrideOf = (
  code: PlanRuleCode,
  scope: Override["scope"] = {},
): Override => ({
  code,
  scope,
  user_wording: "Ich will es genau so haben.",
  drawback_de: drawbackOf(code, scope),
  created_at: "2026-12-01T10:00:00.000Z",
  plan_version: "pv-1",
});

describe("findings through evaluatePlan", () => {
  test("an override (scope {}) covers an overridable week finding", () => {
    const p = copy(planOf(WS));
    // An extra easy run on a day that already trains: only the run count changes.
    p.runs.push(easyRun("rx", (p.sessions[0] as Session).weekday));
    const open = evaluatePlanWith(WEEK_RULES, p, WS, WS.profile, [], ctx());
    expect(
      open.findings.find((f) => f.code === "run_sessions_mismatch")?.status,
    ).toBe("open");
    expect(open.passes).toBe(false);
    const covered = evaluatePlanWith(
      WEEK_RULES,
      p,
      WS,
      WS.profile,
      [
        {
          ...overrideOf("run_sessions_mismatch"),
          // A-11, B-14: the number of runs the user accepts.
          value: p.runs.length,
        },
      ],
      ctx(),
    );
    expect(
      covered.findings.find((f) => f.code === "run_sessions_mismatch")?.status,
    ).toBe("overridden_pending");
    expect(
      covered.findings.filter((f) => f.class !== "hint" && f.status === "open"),
    ).toEqual([]);
    expect(covered.passes).toBe(true);
    expectFindingTextsOk(covered.findings);
  });

  test("hard findings carry the register texts and a fix hint", () => {
    const p = copy(planOf(WS));
    for (const d of freeDays(p))
      p.sessions.push(extraSession(`s${d}`, d, p.sessions[0] as Session));
    const result = evaluatePlanWith(
      WEEK_RULES,
      p,
      WS,
      p0({ age_years: 17 }),
      [],
      ctx(),
    );
    const hard = result.findings.filter((f) => f.class === "hard");
    expect(hard.map((f) => f.code)).toEqual(
      expect.arrayContaining([
        "age_below_minimum",
        "days_total_exceeded",
        "no_rest_day",
      ]),
    );
    for (const f of hard) expect(f.fix_hint_de).not.toBeNull();
    expectFindingTextsOk(result.findings);
  });

  test("run beginner days in the extra path (G-7 with RUN_BEGINNER)", () => {
    // Planner caps a beginner with both modules; the check sees no block.
    const profile = withRun(
      { run_placement: "extra", days_per_week: 4, strength_level: "beginner" },
      { ...RUN_BEGINNER, runs_per_week: 2 },
    );
    const s = scaffoldOf(profile);
    const blocks = evaluatePlanWith(
      WEEK_RULES,
      planOf(s),
      s,
      profile,
      [],
      ctx(),
    ).findings.filter((f) => f.class !== "hint");
    expect(blocks).toEqual([]);
  });
});
