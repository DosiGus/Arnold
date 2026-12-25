/**
 * W2-09f (ARN-WP, OR-67): the rest of the planner round trip. The planner's
 * own plan goes through the real plan check, as the server builds it
 * (scaffold, picks without choice, check input), in the standard week and in
 * random weeks: (d) the leg T of a lowered week counts the credits of the
 * week's slots, (i) an own run that is no long run keeps the session time,
 * (j) the race week keeps 80/20 for the training runs, (l) no avoidable
 * chain of days, (c, rest) a light day's any-leg slot takes the chain a
 * beginner trains only once, and the plan check reads the warm-up sets of a
 * position. No test relies on fixed planner numbers.
 */
import { describe, expect, test } from "vitest";
import { evaluatePlan } from "../src/analytics/plan-rules/evaluate";
import {
  HARD_SHARE_HINT,
  MAX_DAYS_IN_ROW_HINT_BEGINNER,
  PENALTY_HARD_BEFORE_HEAVY,
  PENALTY_HEAVY_AFTER_HEAVY,
  PENALTY_HEAVY_AFTER_LONG,
  RUN_WORK_SHARE,
} from "../src/analytics/planner/constants";
import { traitsOf } from "../src/analytics/planner/exercise-traits";
import {
  PENALTY_AVOIDABLE_CHAIN,
  PlannerInputError,
  chainCostOf,
} from "../src/analytics/planner/template";
import type {
  CheckContext,
  Finding,
  IsoWeekday,
  PlanUnderCheck,
  PlannerExercise,
  PlannerMode,
  PlannerProfile,
  PlannerState,
  VolumeGroup,
  WeekScaffold,
  WeekTemplate,
} from "../src/analytics/planner/types";
import { planWeek, standardStateFor } from "../src/analytics/planner/week";
import { newTrackerDataset } from "../src/server/account/catalog";
import { buildPlanFromPicks } from "../src/server/plan/build-from-picks";
import { catalogForPlanner } from "../src/server/plan/planner-profile";
import {
  buildStoredScaffold,
  type PlannedScaffold,
} from "../src/server/plan/scaffold";
import { mulberry32 } from "./analytics-running-week-helpers";
import {
  B_CASES,
  MON,
  RUN_BEGINNER,
  SEED,
  p0,
  plan,
  randomProfile,
  randomState,
  withRun,
} from "./analytics-week-planner-fixtures";

const CAT = catalogForPlanner(newTrackerDataset("w209f-fixture-tracker"));
const BY_ID = new Map<string, PlannerExercise>(
  CAT.map((e) => [e.exercise_id, e]),
);
const NOW = new Date("2026-12-04T09:00:00Z");
const codes = (x: { notices?: readonly { code: string }[] }) =>
  (x.notices ?? []).map((n) => n.code);

/** The scaffold with bound sessions ("s:<key>" → "sess-<key>"). */
function bound(scaffold: PlannedScaffold): PlannedScaffold {
  const t = scaffold.template;
  return {
    ...scaffold,
    bindings: Object.fromEntries([
      ...t.sessions.map((x) => [`s:${x.session_key}`, `sess-${x.session_key}`]),
      ...t.runs.map((x) => [`r:${x.run_slot_id}`, `run-${x.run_slot_id}`]),
      ...t.cardio.map((x) => [
        `c:${x.cardio_slot_id}`,
        `cardio-${x.cardio_slot_id}`,
      ]),
    ]),
  };
}

/** The check input of the plan the scaffold builds without picks. */
function planOf(scaffold: PlannedScaffold): PlanUnderCheck {
  const built = buildPlanFromPicks(scaffold, [], CAT);
  return {
    plan_version_id: "pv-w209f",
    days_per_week: scaffold.profile.days_per_week,
    sessions: built.strength.map((s) => ({
      session_id: `sess-${s.session_key}`,
      session_name: s.session_name,
      weekday: s.preferred_weekday,
      cardio_finisher_min: s.cardio_finisher_min,
      items: s.exercises.map((e, i) => {
        const row = BY_ID.get(e.exercise_id)!;
        return {
          plan_item_id: `${s.session_key}-${i + 1}`,
          slot_id: e.slot_id,
          exercise_id: e.exercise_id,
          traits: traitsOf(row),
          catalog: {
            known: true,
            kind: row.kind,
            level: row.level,
            needs: [...row.needs],
            execution_mode: row.default_execution_mode,
          },
          primary_muscles: [...row.primary_muscles],
          secondary_muscles: [...row.secondary_muscles],
          role: e.exercise_role ?? null,
          sets: e.target_sets ?? null,
          reps_min: e.rep_min ?? null,
          reps_max: e.rep_max ?? null,
          target_seconds: e.target_seconds ?? null,
          target_rir: e.target_rir ?? null,
          rest_seconds: e.rest_seconds ?? null,
          set_scheme: e.set_scheme === "top_backoff" ? "top_backoff" : null,
          superset_group: e.superset_group ?? null,
          exercise_order: e.exercise_order,
        };
      }),
    })),
    runs: built.runs.map((r) => ({
      session_id: `run-${r.run_slot_id}`,
      run_type: r.run_type,
      weekday: r.preferred_weekday,
      minutes: r.minutes_range[1],
      work_s: null,
      placement: r.placement,
      after_session_id:
        r.after_session_key === null ? null : `sess-${r.after_session_key}`,
      same_day_split:
        r.placement === "own_day" &&
        built.strength.some((s) => s.preferred_weekday === r.preferred_weekday),
      is_race: r.is_race,
    })),
    cardio: built.cardio.map((c) => ({
      session_id: `cardio-${c.cardio_slot_id}`,
      weekday: c.preferred_weekday,
      minutes: c.minutes,
      intensity: c.intensity,
      modality: c.modality,
    })),
    mobility: [],
  };
}

const contextOf = (state: PlannerState): CheckContext => ({
  week_state: state,
  version_state: "draft",
  hints_already_reported: [],
});

interface Case {
  id: string;
  scaffold: PlannedScaffold;
  plan: PlanUnderCheck;
  /** Findings per checked week: the standard week first, then random weeks. */
  weeks: Array<{ state: PlannerState; findings: Finding[] }>;
  notices: string[];
}

function scaffoldOf(
  profile: PlannerProfile,
  mode: PlannerMode,
  start = MON,
): PlannedScaffold | null {
  let built;
  try {
    built = buildStoredScaffold({
      profile,
      mode,
      catalog: CAT,
      plan_start_local: start,
      now: NOW,
    });
  } catch (e) {
    if (e instanceof PlannerInputError) return null;
    throw e;
  }
  return built.status === "ok" ? bound(built.scaffold) : null;
}

function caseOf(
  id: string,
  profile: PlannerProfile,
  mode: PlannerMode,
  states: number,
  start = MON,
): Case | null {
  const scaffold = scaffoldOf(profile, mode, start);
  if (scaffold === null) return null;
  const plan = planOf(scaffold);
  const rng = mulberry32(
    SEED + [...id].reduce((h, c) => h * 31 + c.charCodeAt(0), 7),
  );
  const list: PlannerState[] = [
    standardStateFor(
      scaffold.template,
      scaffold.standard_week.week_start_local,
    ),
    ...Array.from({ length: states }, () =>
      randomState(rng, scaffold.template, scaffold.profile),
    ),
  ];
  const weeks = list.map((state) => ({
    state,
    findings: evaluatePlan(
      plan,
      scaffold,
      scaffold.profile,
      [],
      contextOf(state),
    ).findings,
  }));
  const notices = [
    ...scaffold.template.notices,
    ...(scaffold.standard_week.notices ?? []),
  ].map((n) => n.code);
  return { id, scaffold, plan, weeks, notices };
}

const CASES: Case[] = [
  ...B_CASES.map((b) => caseOf(b.id, b.profile, b.mode, 2, b.start ?? MON)),
  ...Array.from({ length: 360 }, (_, i) =>
    caseOf(
      `free${i}`,
      randomProfile(mulberry32(SEED + 6_100_000 + i * 104729), { index: i }),
      i % 2 === 0 ? "onboarding" : "rebuild",
      2,
    ),
  ),
  ...(["a", "b", "c", "f"] as const).flatMap((stream) =>
    Array.from({ length: 40 }, (_, i) =>
      caseOf(
        `${stream}${i}`,
        randomProfile(mulberry32(SEED + 6_300_000 + i * 7919), {
          stream,
          index: i,
        }),
        "rebuild",
        2,
      ),
    ),
  ),
].filter((c): c is Case => c !== null);

const withCode = (code: string, prefix = "") =>
  CASES.flatMap((c) =>
    c.weeks.flatMap((w, k) =>
      w.findings
        .filter(
          (f) =>
            f.code === code &&
            String(f.scope.session_id ?? "").startsWith(prefix),
        )
        .map((f) => `${c.id} w${k}: ${JSON.stringify(f.data)}`),
    ),
  );

describe("W2-09f round trip: the planner's own plan in its weeks", () => {
  test("enough plans are checked", () => {
    expect(CASES.length).toBeGreaterThan(300);
  });

  test("(d) the stored plan stays within the tolerance of every week's T", () => {
    expect(withCode("weekly_sets_out_of_tolerance")).toEqual([]);
  });

  test("(i) own runs fit the time budget of the session", () => {
    expect(withCode("time_budget_exceeded", "run-")).toEqual([]);
    expect(withCode("time_budget_long", "run-")).toEqual([]);
  });

  test("(l) no avoidable chain of training days in the standard week", () => {
    const chains = CASES.flatMap((c) =>
      c.weeks[0]!.findings.filter(
        (f) => f.code === "max_days_in_row_exceeded",
      ).map((f) => `${c.id}: ${JSON.stringify(f.data)}`),
    );
    expect(chains).toEqual([]);
  });

  test("no hard finding on the planner's own plan", () => {
    const hard = CASES.flatMap((c) =>
      c.weeks[0]!.findings.filter((f) => f.class === "hard").map(
        (f) => `${c.id}: ${f.code}`,
      ),
    );
    expect(hard).toEqual([]);
  });
});

/* ------------------------------------------------------------ (d) */

const LEG_GROUPS: readonly VolumeGroup[] = ["legs", "legs_front", "legs_back"];

/** Fractional sets of a group in a week: the credits of its slots × their sets. */
function weekSum(t: WeekTemplate, w: WeekScaffold, g: VolumeGroup): number {
  let sum = 0;
  for (const d of w.days) {
    if (d.skipped || d.strength === null) continue;
    const session = t.sessions.find(
      (s) => s.session_key === d.strength!.session_key,
    )!;
    for (const slot of d.strength.slots) {
      const credits = session.slots.find(
        (x) => x.slot_id === slot.slot_id,
      )!.group_credits;
      sum += (credits?.[g] ?? 0) * slot.sets_target;
    }
  }
  return sum;
}

describe("(d) the leg T of a week follows the credits of its slots", () => {
  test("a lowered week gives the legs the T its slots count, the standard week the template's", () => {
    let lowered = 0;
    for (let i = 0; i < 160; i++) {
      const rng = mulberry32(SEED + 6_500_000 + i * 104729);
      const profile = randomProfile(rng, { index: i });
      let t: WeekTemplate;
      try {
        t = plan(profile);
      } catch (e) {
        if (e instanceof PlannerInputError) continue;
        throw e;
      }
      if (t.status !== "ok" || t.sessions.length === 0) continue;
      const standard = planWeek(t, standardStateFor(t, MON), profile);
      for (const g of LEG_GROUPS) {
        const entry = t.weekly_sets[g];
        if (entry === undefined) continue;
        expect(standard.weekly_sets_target[g], `${i} ${g}`).toBe(entry.target);
      }
      for (let k = 0; k < 3; k++) {
        const week = planWeek(t, randomState(rng, t, profile), profile);
        for (const g of LEG_GROUPS) {
          if (t.weekly_sets[g] === undefined) continue;
          const T = week.weekly_sets_target[g]!;
          const sum = weekSum(t, week, g);
          if (T === t.weekly_sets[g]!.target) continue;
          lowered += 1;
          // Rounded half up, as the check counts (G-16).
          expect(Math.abs(T - sum), `${i}/${k} ${g}`).toBeLessThanOrEqual(0.5);
        }
      }
    }
    expect(lowered).toBeGreaterThan(20);
  });

  test("a beginner ramp week: the core slot's leg credit counts in the leg T (was the raw leg sets, T 4 at 7 counted)", () => {
    const profile = p0({
      strength_level: "beginner",
      days_per_week: 3,
      session_minutes: 60,
    });
    const t = plan(profile, "onboarding");
    expect(t.status).toBe("ok");
    const ramp = planWeek(
      t,
      { ...standardStateFor(t, MON), plan_start_date: MON },
      profile,
    );
    expect(ramp.modifiers).toContain("ramp");
    const g: VolumeGroup = t.leg_split ? "legs_front" : "legs";
    const sum = weekSum(t, ramp, g);
    expect(Math.abs(ramp.weekly_sets_target[g]! - sum)).toBeLessThanOrEqual(
      0.5,
    );
  });
});

/* ------------------------------------------------------------ (i) */

describe("(i) a long run downgraded for spacing keeps the session time", () => {
  // Half marathon on three fixed days with short sessions: the long run
  // becomes an easy run (downgraded_for_spacing, step Llang).
  const profile = withRun(
    {
      primary_goal: "fat_loss",
      strength_level: "advanced",
      days_per_week: 6,
      training_days: [1, 2, 3],
      session_minutes: 20,
      run_placement: "split",
    },
    {
      ...RUN_BEGINNER,
      goal: "half_marathon",
      race_distance_km: 21.0975,
      race_date: "2027-03-01",
      runs_per_week: null,
      long_run_minutes_max: 90,
      run_gap: "lt3m",
    },
  );
  const t = plan(profile, "onboarding");

  test("the downgrade happened and no own run is longer than the session", () => {
    expect(t.status).toBe("ok");
    const steps = t.notices
      .filter((n) => n.code === "downgraded_for_spacing")
      .map((n) => n.data.step);
    expect(steps).toContain("Llang");
    const own = t.runs.filter((r) => r.placement === "own_day" && !r.long);
    expect(own.length).toBeGreaterThan(0);
    for (const r of own) {
      expect(r.minutes_max, r.run_slot_id).toBeLessThanOrEqual(
        profile.session_minutes,
      );
      expect(r.minutes_min).toBeLessThanOrEqual(r.minutes_max);
      expect(r.budget_min).toBe(profile.session_minutes);
    }
  });

  test("over many profiles: an own easy run is never above the session time", () => {
    for (let i = 0; i < 300; i++) {
      const p = randomProfile(mulberry32(SEED + 6_700_000 + i * 104729), {
        index: i,
      });
      let x: WeekTemplate;
      try {
        x = plan(p);
      } catch (e) {
        if (e instanceof PlannerInputError) continue;
        throw e;
      }
      if (x.status !== "ok") continue;
      for (const r of x.runs)
        if (r.placement === "own_day" && !r.long && !r.counts_as_hard)
          expect(r.minutes_max, `${i} ${r.run_slot_id}`).toBeLessThanOrEqual(
            Math.max(p.session_minutes, r.minutes_min),
          );
    }
  }, 60_000);
});

/* ------------------------------------------------------------ (j) */

/** Hard share of the training runs of a week (race in neither part, OR-64 Nr. 1). */
function trainingHardShare(t: WeekTemplate, w: WeekScaffold): number {
  let total = 0;
  let hard = 0;
  for (const d of w.days) {
    if (d.skipped) continue;
    for (const r of d.runs) {
      if (r.is_race) continue;
      total += r.minutes;
      if (r.counts_as_hard)
        hard +=
          r.minutes *
          ((RUN_WORK_SHARE as Partial<Record<string, number>>)[r.run_type] ??
            1);
    }
    for (const c of d.cardio) {
      total += c.minutes;
      if (c.intensity === "hard") hard += c.minutes;
    }
    if (d.strength !== null)
      total +=
        t.sessions.find((s) => s.session_key === d.strength!.session_key)
          ?.cardio_finisher_min ?? 0;
  }
  return total > 0 ? hard / total : 0;
}

describe("(j) the race week keeps 80/20 for the training runs", () => {
  test("no race week leaves the training runs above the hint, a downgrade is said", () => {
    let raceWeeks = 0;
    let downgraded = 0;
    for (let i = 0; i < 600; i++) {
      const p = randomProfile(mulberry32(SEED + 6_900_000 + i * 7919));
      if (p.run?.race_distance_km == null) continue;
      let t: WeekTemplate;
      try {
        t = plan(p);
      } catch (e) {
        if (e instanceof PlannerInputError) continue;
        throw e;
      }
      if (t.status !== "ok") continue;
      for (let d = 0; d <= 6; d++) {
        const w = planWeek(
          t,
          { ...standardStateFor(t, MON), days_to_race: d },
          p,
        );
        if (!w.days.some((x) => x.runs.some((r) => r.is_race))) continue;
        raceWeeks += 1;
        expect(
          trainingHardShare(t, w),
          `${i} race in ${d} days`,
        ).toBeLessThanOrEqual(HARD_SHARE_HINT);
        const said = (w.notices ?? []).filter(
          (n) =>
            n.code === "downgraded_for_spacing" && n.data.step === "race_week",
        );
        const days = w.days.filter((x) =>
          x.runs.some((r) => r.downgraded && r.run_type === "base"),
        );
        for (const n of said) {
          downgraded += 1;
          expect(
            days.map((x) => x.date_local),
            `${i} race in ${d} days`,
          ).toContain(n.data.date_local);
        }
      }
    }
    expect(raceWeeks).toBeGreaterThan(200);
    expect(downgraded).toBeGreaterThan(10);
  });

  test("a week without a race keeps its hard runs", () => {
    const p = withRun(
      { primary_goal: "endurance_running", days_per_week: 4 },
      {
        goal: "10k",
        race_distance_km: 10,
        race_date: "2027-03-01",
        runs_per_week: 3,
        longest_run_4w_min: 60,
      },
    );
    const t = plan(p);
    const w = planWeek(t, standardStateFor(t, MON), p);
    expect(codes(w)).not.toContain("downgraded_for_spacing");
    const hard = (x: WeekTemplate) => x.runs.filter((r) => r.counts_as_hard);
    const inWeek = w.days
      .flatMap((d) => d.runs)
      .filter((r) => r.counts_as_hard);
    expect(inWeek.length).toBe(hard(t).length);
  });
});

/* ------------------------------------------------------------ (l) */

/** Longest run of consecutive days, the week as a circle (as the check reads it). */
function longestChain(days: readonly number[]): number {
  const set = new Set(days);
  if (set.size === 7) return 7;
  let best = 0;
  for (let start = 1; start <= 7; start++) {
    let n = 0;
    while (n < 7 && set.has(((start - 1 + n) % 7) + 1)) n++;
    best = Math.max(best, n);
  }
  return best;
}
const usedDays = (t: WeekTemplate) =>
  t.days
    .filter((d) => d.kind !== "rest" && d.kind !== "mobility_only")
    .map((d) => d.weekday);

describe("(l) fixed weekdays without an avoidable chain", () => {
  test("OR-72 Nr. 1: the chain is a soft cost below every leg-recovery penalty", () => {
    expect(PENALTY_AVOIDABLE_CHAIN).toBeGreaterThan(0);
    for (const recovery of [
      PENALTY_HEAVY_AFTER_HEAVY,
      PENALTY_HARD_BEFORE_HEAVY,
      PENALTY_HEAVY_AFTER_LONG,
    ])
      expect(PENALTY_AVOIDABLE_CHAIN).toBeLessThan(recovery);
    const d = (...x: number[]) => x as IsoWeekday[];
    // Beginners from four days in a row on up to four days, else five on up to five.
    expect(chainCostOf(d(1, 2, 3, 4), true)).toBe(PENALTY_AVOIDABLE_CHAIN);
    expect(chainCostOf(d(1, 2, 3, 4), false)).toBe(0);
    expect(chainCostOf(d(7, 1, 2, 3), true)).toBe(PENALTY_AVOIDABLE_CHAIN);
    expect(chainCostOf(d(1, 2, 4, 5), true)).toBe(0);
    expect(chainCostOf(d(1, 2, 3, 4, 5), false)).toBe(PENALTY_AVOIDABLE_CHAIN);
    expect(chainCostOf(d(1, 2, 3, 4, 6), true)).toBe(0);
    // Six days or more: no chain the check names.
    expect(chainCostOf(d(1, 2, 3, 4, 5, 6), false)).toBe(0);
  });

  test("OR-72 Nr. 1: with fixed days the planner keeps leg recovery (never heavy legs on two days in a row)", () => {
    const sets: IsoWeekday[][] = [];
    for (let skip = 1; skip <= 7; skip++)
      for (let skip2 = skip + 1; skip2 <= 7; skip2++)
        sets.push(
          ([1, 2, 3, 4, 5, 6, 7] as IsoWeekday[]).filter(
            (x) => x !== skip && x !== skip2,
          ),
        );
    let checked = 0;
    for (const days of sets)
      for (const runs of [1, 2] as const)
        for (const prio of ["strength", "running", "balanced"] as const) {
          const profile = withRun(
            {
              strength_level: "beginner",
              days_per_week: 4,
              training_days: days,
              run_placement: "extra",
              priority_override: prio,
            },
            { runs_per_week: runs, run_level: "intermediate" },
          );
          const t = plan(profile);
          if (t.status !== "ok") continue;
          checked += 1;
          const heavy = new Set(
            t.days.filter((x) => x.leg_load === "heavy").map((x) => x.weekday),
          );
          for (const h of heavy)
            expect(
              heavy.has(((h % 7) + 1) as IsoWeekday),
              `${days} ${prio}`,
            ).toBe(false);
        }
    expect(checked).toBeGreaterThan(50);
  });

  test("a beginner on four of Mon, Tue, Wed, Thu, Sun does not train Mon to Thu", () => {
    const profile = p0({
      strength_level: "beginner",
      days_per_week: 4,
      training_days: [1, 2, 3, 4, 7] as IsoWeekday[],
    });
    const t = plan(profile, "onboarding");
    expect(t.status).toBe("ok");
    const days = usedDays(t);
    expect(days.length).toBeGreaterThan(0);
    expect(days.every((d) => [1, 2, 3, 4, 7].includes(d))).toBe(true);
    expect(longestChain(days)).toBeLessThan(MAX_DAYS_IN_ROW_HINT_BEGINNER);
  });

  test("a beginner on four of Tue to Sun with two runs does not train four days in a row", () => {
    const profile = withRun(
      {
        primary_goal: "endurance_running",
        secondary_goals: ["strength"],
        strength_level: "beginner",
        strength_last_training: "3to12m",
        days_per_week: 6,
        training_days: [2, 3, 4, 5, 6, 7] as IsoWeekday[],
        run_placement: null,
      },
      { ...RUN_BEGINNER, runs_per_week: 2 },
    );
    const t = plan(profile);
    expect(t.status).toBe("ok");
    const days = usedDays(t);
    if (days.length <= MAX_DAYS_IN_ROW_HINT_BEGINNER)
      expect(longestChain(days)).toBeLessThan(MAX_DAYS_IN_ROW_HINT_BEGINNER);
  });
});

/* ------------------------------------------------------------ (c) rest */

describe("(c) rest: split legs on light days, R-F70-04", () => {
  // Beginner (never trained) with three full sessions, two of them light,
  // split legs (age): both light days' any-leg slots took the back chain.
  const profile = withRun(
    {
      strength_level: "advanced",
      strength_last_training: "never",
      days_per_week: 5,
      training_days: [1, 3, 4, 5, 6] as IsoWeekday[],
      session_minutes: 90,
      equipment: ["dumbbells", "bench"],
      focus_muscle_groups: ["shoulders"],
      protect_areas: ["wrist"],
      job: "mixed",
      age_years: 63,
      cardio_finisher_wanted: true,
      run_placement: null,
    },
    {
      ...RUN_BEGINNER,
      goal: "fitness",
      runs_per_week: 3,
      long_run_minutes_max: 45,
      long_run_minutes_firm: true,
      run_gap: "none",
    },
  );
  const c = caseOf("c-rest", profile, "rebuild", 0);

  test("both leg chains are trained in two sessions", () => {
    expect(c).not.toBeNull();
    expect(c!.scaffold.template.leg_split).toBe(true);
    const low = c!.weeks[0]!.findings.filter(
      (f) => f.code === "beginner_group_frequency_low",
    );
    expect(low.map((f) => f.scope)).toEqual([]);
  });

  test("the swap keeps every weekly pattern and adds no tight session", () => {
    expect(c!.notices).not.toContain("pattern_week_uncovered");
    expect(c!.scaffold.template.feasibility.codes).not.toContain(
      "session_time_tight",
    );
  });
});

/* ------------------------------------------------------------ warm-up sets */

describe("warmup_sets_skipped_heavy_main reads the position's warm-up sets", () => {
  const c = CASES.find((x) =>
    x.plan.sessions.some((s) =>
      s.items.some(
        (i) =>
          i.role === "main" &&
          i.slot_id !== null &&
          x.scaffold.template.sessions
            .flatMap((y) => y.slots)
            .some((y) => y.slot_id === i.slot_id && y.warmup_sets > 0),
      ),
    ),
  )!;
  const session = c.plan.sessions.find((s) =>
    s.items.some((i) => i.role === "main"),
  )!;
  const main = session.items.find((i) => i.role === "main")!;
  const heavyWith = (warmup: number | null): PlanUnderCheck => ({
    ...c.plan,
    sessions: c.plan.sessions.map((s) =>
      s.session_id !== session.session_id
        ? s
        : {
            ...s,
            items: s.items.map((i) =>
              i.plan_item_id === main.plan_item_id
                ? { ...i, reps_min: 4, reps_max: 6, warmup_sets: warmup }
                : i,
            ),
          },
    ),
  });
  const hint = (plan: PlanUnderCheck, scaffold = c.scaffold) =>
    evaluatePlan(
      plan,
      scaffold,
      scaffold.profile,
      [],
      contextOf(c.weeks[0]!.state),
    ).findings.some(
      (f) =>
        f.code === "warmup_sets_skipped_heavy_main" &&
        f.scope.session_id === session.session_id,
    );

  test("own 0 warm-up sets on a slot with warm-up sets: the hint", () => {
    expect(hint(heavyWith(null))).toBe(false);
    expect(hint(heavyWith(0))).toBe(true);
  });

  test("own warm-up sets on a slot without: no hint", () => {
    const scaffold = structuredClone(c.scaffold);
    const slot = scaffold.template.sessions
      .flatMap((s) => s.slots)
      .find((s) => s.slot_id === main.slot_id)!;
    slot.warmup_sets = 0;
    expect(hint(heavyWith(null), scaffold)).toBe(true);
    expect(hint(heavyWith(2), scaffold)).toBe(false);
  });
});
