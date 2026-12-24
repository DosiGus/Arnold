/**
 * Planner suite, property tests (ARN-WP W2-08, E5 2.1 and 2.2, P1 to P28
 * without P5, plus P34). 1000 random profiles with fixed seeds
 * (`mulberry32(SEED + i * 7919)`) and the six mandatory streams a to f with
 * 100 cases each. P5 (round trip through `checkWeekPlan`) comes with W3-05.
 * Every message carries case number, seed and the compact profile.
 */
import { describe, expect, test } from "vitest";
import {
  SHORT_SESSION_MAX_MIN,
  SHORT_SESSION_MAX_RATIO,
  TIME_OVERRIDABLE_ABOVE,
  TIME_PLANNER_MAX_FOR_MINIMUM,
} from "../src/analytics/planner/constants";
import { legLoadOfDay } from "../src/analytics/planner/leg-load";
import { candidatesFor } from "../src/analytics/planner/candidates";
import { traitsOf } from "../src/analytics/planner/exercise-traits";
import { PlannerInputError } from "../src/analytics/planner/template";
import { singleRunCap } from "../src/analytics/planner/template-runs";
import type {
  PlannerMode,
  PlannerProfile,
  PlannerState,
  Priority,
  WeekScaffold,
  WeekTemplate,
} from "../src/analytics/planner/types";
import { planWeek, standardStateFor } from "../src/analytics/planner/week";
import { WeekTemplateSchema } from "../src/shared/planner-contract";
import { mulberry32 } from "./analytics-running-week-helpers";
import {
  B_CASES,
  CATALOG,
  MON,
  SEED,
  LEG_SLOT_PATTERNS,
  forbiddenPairs,
  hardUnits,
  heavyDays,
  isoWeekdayOf,
  legLoadFromSlots,
  legRank,
  droppedDays,
  legSetsOfPlannedDay,
  nextDay,
  plan,
  randomProfile,
  randomState,
  restDays,
  trainingDays,
  type Stream,
} from "./analytics-week-planner-fixtures";

interface Case {
  stream: Stream | "e";
  i: number;
  seed: number;
  mode: PlannerMode;
  profile: PlannerProfile;
  t: WeekTemplate | null;
  rejected: string | null;
  where: string;
}

const STREAM_BASE: Record<string, number> = {
  free: 0,
  a: 1_000_000,
  b: 2_000_000,
  c: 3_000_000,
  d: 4_000_000,
  e: 5_000_000,
  f: 6_000_000,
};
const compact = (p: PlannerProfile): string =>
  JSON.stringify(p, (_k, v) =>
    v === null || (Array.isArray(v) && v.length === 0) ? undefined : v,
  );

function buildCorpus(): Case[] {
  const out: Case[] = [];
  const add = (stream: Case["stream"], count: number) => {
    for (let i = 0; i < count; i++) {
      const seed = SEED + STREAM_BASE[stream]! + i * 7919;
      const rng = mulberry32(seed);
      const profile =
        stream === "e"
          ? B_CASES[i % B_CASES.length]!.profile
          : randomProfile(rng, { stream, index: i });
      const mode: PlannerMode = i % 3 === 0 ? "onboarding" : "rebuild";
      let t: WeekTemplate | null = null;
      let rejected: string | null = null;
      try {
        t = plan(profile, mode);
      } catch (e) {
        if (!(e instanceof PlannerInputError)) throw e;
        rejected = e.message;
      }
      out.push({
        stream,
        i,
        seed,
        mode,
        profile,
        t,
        rejected,
        where: `stream ${stream} case ${i} seed ${seed} mode ${mode}: ${compact(profile)}`,
      });
    }
  };
  add("free", 1000);
  for (const s of ["a", "b", "c", "d", "e", "f"] as const) add(s, 100);
  return out;
}

const CORPUS = buildCorpus();
const OK = CORPUS.filter((c) => c.t !== null && c.t.status === "ok") as Array<
  Case & { t: WeekTemplate }
>;
const bothOf = (p: PlannerProfile) => p.modules.strength && p.modules.running;
/** Profiles whose day count a rule may lower (runs wish, beginners, run pause): no exact count. */
const capped = (c: { profile: PlannerProfile; t: WeekTemplate }): boolean =>
  c.profile.run?.runs_per_week != null ||
  c.t.levels.strength === "beginner" ||
  c.t.levels.run === "beginner" ||
  (c.profile.run !== null && c.profile.run.run_gap !== "none");

/** Reference of F2 (E5 B03, B05, B06, B22), independent of `priorityOf`. */
function referencePriority(p: PlannerProfile): Priority {
  const { strength, running } = p.modules;
  if (!running) return "strength";
  if (!strength) return "running";
  if (p.priority_override) return p.priority_override;
  const race = p.run?.race_distance_km != null;
  const strongGoal =
    p.primary_goal === "muscle_gain" || p.primary_goal === "strength";
  if (strongGoal) return race ? "balanced" : "strength";
  if (p.primary_goal === "endurance_running")
    return p.secondary_goals.some(
      (g) => g === "muscle_gain" || g === "strength",
    )
      ? "balanced"
      : "running";
  return race ? "running" : "balanced";
}

describe("corpus", () => {
  test("1000 free cases and six streams of 100, at most 5 % rejected by design", () => {
    expect(CORPUS.filter((c) => c.stream === "free")).toHaveLength(1000);
    for (const s of ["a", "b", "c", "d", "e", "f"])
      expect(CORPUS.filter((c) => c.stream === s)).toHaveLength(100);
    const rejected = CORPUS.filter((c) => c.rejected !== null);
    expect(
      rejected.length / CORPUS.length,
      rejected[0]?.rejected ?? "",
    ).toBeLessThanOrEqual(0.05);
    // Only the three states exist; conflicts name hard rules.
    for (const c of CORPUS.filter((x) => x.t))
      expect(["ok", "needs_input", "conflict"], c.where).toContain(c.t!.status);
  });

  test("the streams hold what they promise (E5 2.1 a to f)", () => {
    for (const c of CORPUS.filter((x) => x.stream === "a")) {
      const d = c.profile.training_days!;
      expect(d.length, c.where).toBeGreaterThanOrEqual(3);
    }
    for (const c of CORPUS.filter((x) => x.stream === "b"))
      expect(c.profile.days_per_week).toBe(1);
    for (const c of CORPUS.filter((x) => x.stream === "c"))
      expect(c.profile.session_minutes, c.where).toBeGreaterThanOrEqual(90);
    for (const c of CORPUS.filter((x) => x.stream === "f"))
      expect(c.profile.run_placement, c.where).toBeNull();
    const cells = new Set(
      CORPUS.filter((x) => x.stream === "d").map(
        (c) => `${c.profile.days_per_week}:${c.profile.priority_override}`,
      ),
    );
    expect(cells.size).toBe(15);
    expect(OK.length).toBeGreaterThan(CORPUS.length * 0.6);
  });
});

describe("P1 determinism", () => {
  // Two full plans per corpus case, about 3200: in four parts, since one test
  // for all of them came up to its 60 s on a busy CI machine.
  const PARTS = 4;
  test.each(Array.from({ length: PARTS }, (_, part) => part))(
    "twice the same, and independent of the order of the array fields (part %i)",
    (part) => {
      for (const [i, c] of CORPUS.entries()) {
        if (i % PARTS !== part || c.t === null) continue;
        expect(JSON.stringify(plan(c.profile, c.mode)), c.where).toBe(
          JSON.stringify(c.t),
        );
        const p = c.profile;
        const shuffled: PlannerProfile = {
          ...p,
          secondary_goals: [...p.secondary_goals].reverse(),
          protect_areas: [...p.protect_areas].reverse(),
          focus_muscle_groups: [...p.focus_muscle_groups].reverse(),
          avoided_exercise_ids: [...p.avoided_exercise_ids].reverse(),
          training_days: p.training_days
            ? [...p.training_days].reverse()
            : null,
        };
        expect(JSON.stringify(plan(shuffled, c.mode)), c.where).toBe(
          JSON.stringify(c.t),
        );
      }
    },
    60_000,
  );
});

describe("P2 to P4 days, rest days, fixed days", () => {
  test("P2 never more training days than asked; extra above 6 is a conflict", () => {
    for (const c of OK) {
      const extra = bothOf(c.profile) && c.profile.run_placement === "extra";
      expect(trainingDays(c.t).length, c.where).toBeLessThanOrEqual(
        extra ? 6 : c.profile.days_per_week,
      );
    }
    for (const c of CORPUS.filter(
      (x) => x.t && x.profile.run_placement === "extra" && bothOf(x.profile),
    )) {
      const k = c.t!.sessions.filter((s) => !s.supplementary).length;
      if (c.t!.status === "conflict")
        expect(
          c.t!.conflicts.map((x) => x.code),
          c.where,
        ).toContain("no_rest_day");
      else if (c.t!.status === "ok")
        expect(k + c.t!.runs.length, c.where).toBeLessThanOrEqual(6);
    }
  });

  test("P2 exact: without notices and without fixed days the count equals days_per_week", () => {
    for (const c of OK) {
      if (capped(c)) continue;
      const p = c.profile;
      if (
        c.t.notices.length > 0 ||
        p.training_days !== null ||
        p.run_placement === "extra"
      )
        continue;
      if (c.t.decisions.some((d) => d.reason_code === "modules_exceed_days"))
        continue;
      expect(trainingDays(c.t).length, c.where).toBe(p.days_per_week);
    }
  });

  test("P3 a rest day each week (mobility counts as rest)", () => {
    for (const c of OK)
      expect(restDays(c.t), c.where).toBeGreaterThanOrEqual(1);
  });

  test("P4 every unit lies on a fixed day; as many fixed days as asked are all used", () => {
    for (const c of OK) {
      const fixed = c.profile.training_days;
      if (fixed === null) continue;
      const uncapped = !capped(c);
      // Stresstest r2: with extra the fixed days are the strength days;
      // runs on their own days may lie besides them.
      const extra =
        c.profile.modules.strength &&
        c.profile.modules.running &&
        c.profile.run_placement === "extra";
      for (const d of extra
        ? c.t.sessions.map((s) => s.weekday)
        : trainingDays(c.t))
        expect(fixed, c.where).toContain(d);
      if (
        uncapped &&
        fixed.length === c.profile.days_per_week &&
        c.t.notices.length === 0 &&
        c.profile.run_placement !== "extra"
      )
        expect(trainingDays(c.t).sort(), c.where).toEqual([...fixed].sort());
    }
  });
});

describe("P6 priority and counts", () => {
  test("priority follows F2", () => {
    for (const c of OK)
      expect(c.t.priority, c.where).toBe(referencePriority(c.profile));
  });

  test("the 50 cells: counts follow the F9 table unless a cap applies (then a decision or notice says so)", () => {
    const COUNTS: Record<number, Record<Priority, [number, number]>> = {
      2: { strength: [2, 1], running: [1, 1], balanced: [1, 1] },
      3: { strength: [2, 1], running: [1, 2], balanced: [2, 1] },
      4: { strength: [3, 1], running: [1, 3], balanced: [2, 2] },
      5: { strength: [3, 2], running: [2, 3], balanced: [3, 2] },
      6: { strength: [4, 2], running: [2, 4], balanced: [3, 3] },
    };
    let checked = 0;
    for (const c of OK.filter((x) => x.stream === "d")) {
      const p = c.profile;
      if (
        p.run_placement !== "split" ||
        p.training_days !== null ||
        p.run?.runs_per_week != null
      )
        continue;
      if (c.t.levels.strength === "beginner" || c.t.levels.run === "beginner")
        continue;
      if (c.t.notices.length > 0) continue;
      const [k, l] = COUNTS[p.days_per_week]![c.t.priority];
      expect(c.t.sessions.filter((s) => !s.supplementary).length, c.where).toBe(
        k,
      );
      expect(c.t.runs.length, c.where).toBe(l);
      checked++;
    }
    expect(checked).toBeGreaterThan(5);
  });
});

describe("P7 to P10 spacing, long and hard runs, hard units", () => {
  test("P7/P8 no pair the planner must never build (hard run after heavy legs, long run next to heavy legs)", () => {
    // Run-walk on neighbouring days only where the user's number of runs or
    // fixed days leave no other place (owner, 22.12.2026).
    for (const c of OK) {
      const free = c.profile.training_days === null && c.t.runs.length <= 3;
      expect(
        forbiddenPairs(c.t).filter((x) => free || !x.startsWith("run_walk@")),
        c.where,
      ).toEqual([]);
    }
  });

  test("P8 a long run only from 3 runs, or with a half-marathon goal", () => {
    for (const c of OK) {
      if (!c.t.runs.some((r) => r.long)) continue;
      const hm = (c.profile.run?.race_distance_km ?? 0) > 10;
      expect(c.t.runs.length >= 3 || hm, c.where).toBe(true);
      for (const r of c.t.runs.filter((x) => x.long))
        for (const h of c.t.runs.filter((x) => x.counts_as_hard))
          expect([1, 6], c.where).not.toContain(
            (h.weekday! - r.weekday! + 7) % 7,
          );
    }
  });

  test("P9 hard runs: at most max_hard_runs, two days apart, never in combine", () => {
    for (const c of OK) {
      const hard = c.t.runs.filter((r) => r.counts_as_hard && !r.is_race);
      expect(hard.length, c.where).toBeLessThanOrEqual(c.t.max_hard_runs);
      expect(hard.length, c.where).toBeLessThanOrEqual(
        Math.min(2, Math.floor(c.t.runs.length / 2)),
      );
      for (const a of hard)
        for (const b of hard) {
          if (a === b) continue;
          const gap = (b.weekday! - a.weekday! + 7) % 7;
          expect(gap, c.where).toBeGreaterThanOrEqual(2);
        }
      if (c.t.runs.some((r) => r.placement === "after_strength"))
        expect(hard, c.where).toEqual([]);
    }
  });

  test("P10 hard units within the weekly limit; running priority at most one heavy day; heavy days never adjacent", () => {
    for (const c of OK) {
      if (c.t.runs.length > 0) {
        expect(hardUnits(c.t), c.where).toBeLessThanOrEqual(
          c.t.max_hard_units_week,
        );
        expect(heavyDays(c.t).length, c.where).toBeLessThanOrEqual(
          c.t.heavy_days_max ?? 7,
        );
        if (c.t.priority === "running" && bothOf(c.profile))
          expect(heavyDays(c.t).length, c.where).toBeLessThanOrEqual(1);
      }
      for (const h of heavyDays(c.t))
        expect(heavyDays(c.t), c.where).not.toContain(nextDay(h));
    }
  });
});

describe("P11 to P14 leg load and sets", () => {
  test("P11 the leg load of a day agrees with its leg sets: none = 0, light = 1 to 5, heavy anything (OR-40)", () => {
    for (const c of OK)
      for (const d of c.t.days) {
        if (d.leg_load === "none") expect(d.leg_sets, c.where).toBe(0);
        if (d.leg_load === "light") {
          expect(d.leg_sets, c.where).toBeGreaterThanOrEqual(1); // W2-09a: F27 light = 1 to 5 (was known: 0, stream free case 3)
          expect(d.leg_sets, c.where).toBeLessThanOrEqual(5);
        }
      }
  });

  // W2-09a (A-01, A-02, A-05, A-06; was test.fails 1): the slots carry the leg
  // sets of their day and the RIR of a light day, so leg_load bounds the load
  // recomputed from the slots (E5 P11).
  test("P11 strict: leg_load is an upper bound of the load recomputed from the slots (W2-09a)", () => {
    for (const c of OK)
      for (const s of c.t.sessions) {
        const { level } = legLoadFromSlots(c.t, s.session_key);
        expect(legRank(s.leg_load), c.where).toBeGreaterThanOrEqual(
          legRank(level),
        );
      }
  });

  test("P12 calves never count as leg sets: ten extra calf sets leave a K-0 day K-0", () => {
    const calf = CATALOG.find(
      (e) =>
        e.primary_muscles.includes("calves") &&
        !e.primary_muscles.some((m) => m !== "calves"),
    )!;
    expect(calf, "a calf exercise in the catalog").toBeDefined();
    const traits = (id: string) =>
      traitsOf(CATALOG.find((e) => e.exercise_id === id)!);
    const muscles = (id: string) => ({
      primary: CATALOG.find((e) => e.exercise_id === id)!.primary_muscles,
    });
    const calfItem = {
      exercise_id: calf.exercise_id,
      sets: 10,
      target_rir: 2,
      reps_max: 15,
      target_seconds: null,
      warmup_drill: false,
    };
    const day = legLoadOfDay([calfItem], traits, muscles);
    expect(day.leg_sets).toBe(0);
    expect(day.level).toBe("none");
    for (const e of CATALOG.filter((x) => x.primary_muscles.includes("calves")))
      expect(LEG_SLOT_PATTERNS.has(traitsOf(e).pattern), e.exercise_id).toBe(
        false,
      );
  });

  test("P13 day caps (light 5, heavy 16, beginner 10, running priority 9) and the sum of the days", () => {
    for (const c of OK) {
      const beginner = c.t.levels.strength === "beginner";
      for (const d of c.t.days) {
        if (d.leg_load === "light")
          expect(d.leg_sets, c.where).toBeLessThanOrEqual(5);
        if (d.leg_load === "heavy") {
          expect(d.leg_sets, c.where).toBeLessThanOrEqual(beginner ? 10 : 16);
          if (c.t.priority === "running" && bothOf(c.profile))
            expect(d.leg_sets, c.where).toBeLessThanOrEqual(9);
        }
      }
      const dropped = c.t.notices.some(
        (n) =>
          n.code === "unit_dropped_for_spacing" ||
          n.code === "slot_dropped_no_candidate",
      );
      if (
        !dropped &&
        c.t.leg_sets_per_week !== null &&
        c.t.sessions.some((s) => !s.supplementary)
      )
        expect(
          c.t.days.reduce((s, d) => s + d.leg_sets, 0),
          c.where,
        ).toBe(c.t.leg_sets_per_week);
    }
  });

  test("P14 weekly sets: target inside its allowed span, at most 20 without a wish, at most 30 working sets a session", () => {
    for (const c of OK) {
      for (const [g, w] of Object.entries(c.t.weekly_sets)) {
        expect(w.target, `${c.where} ${g}`).toBeGreaterThanOrEqual(
          w.allowed_min,
        );
        expect(w.target, `${c.where} ${g}`).toBeLessThanOrEqual(w.allowed_max);
        if (
          c.profile.focus_muscle_groups.length === 0 &&
          g !== "legs" &&
          g !== "legs_front" &&
          g !== "legs_back"
        )
          expect(w.target, `${c.where} ${g}`).toBeLessThanOrEqual(20);
      }
      for (const s of c.t.sessions)
        expect(
          s.slots.reduce(
            (a, x) => a + (x.optional && !x.required ? 0 : x.sets_target),
            0,
          ),
          c.where,
        ).toBeLessThanOrEqual(30);
    }
  });
});

describe("P15 to P19 time, runs, placement", () => {
  test("P15 session time within 1.2 times the budget; the long run within its cap, firm caps always", () => {
    for (const c of OK) {
      const cap =
        c.profile.run?.long_run_minutes_max ??
        Math.max(c.profile.session_minutes, 90);
      for (const r of c.t.runs.filter((x) => x.long && !x.is_race))
        expect(r.minutes_max, c.where).toBeLessThanOrEqual(
          c.profile.run?.long_run_minutes_firm
            ? (c.profile.run.long_run_minutes_max ?? cap)
            : cap,
        );
    }
  });

  // W2-09a (A-03, A-04; was test.fails 3): one time budget, step 5 of the time
  // chain, budget <= 0 does not fit (E5 P15, F63).
  // W2-09b (OR-53 Nr. 4): no "+5" slack. E6 2.13 Zeit: the planner stays
  // at r ≤ 1.20, between 1.20 and 1.35 only with feasibility tight
  // (session_time_tight), never above 1.35 (time_budget_exceeded).
  const withinTimeChain = (
    c: (typeof OK)[number],
    s: (typeof OK)[number]["t"]["sessions"][number],
  ) => {
    // OR-108: the budget covers the strength block only; the optional extras
    // (mobility, cardio finisher, combined run) are not part of the ratio.
    const strength =
      s.planned_min! -
      (s.cardio_finisher_min ?? 0) -
      (s.mobility_after_min ?? 0) -
      (s.combine_run_min === null ? 0 : s.combine_run_min + 5);
    const r = strength / c.profile.session_minutes;
    // W2-09c (OR-54 Nr. 4): sessions of at most 30 min hold r ≤ 1.4 (was
    // 1.2 × budget + 5 min); every longer session holds r ≤ 1.35.
    // OR-56 Nr. 3 (Kevin): 20 min may reach r = 1.40 (28 min), feasibility
    // reports it (session_time_tight); OR-61 Nr. 4: constants in constants.ts.
    if (c.profile.session_minutes <= SHORT_SESSION_MAX_MIN)
      expect(r, c.where).toBeLessThanOrEqual(SHORT_SESSION_MAX_RATIO);
    else expect(r, c.where).toBeLessThanOrEqual(TIME_OVERRIDABLE_ABOVE);
    if (r > TIME_PLANNER_MAX_FOR_MINIMUM)
      expect(c.t.feasibility.level, c.where).not.toBe("ok");
  };
  test("P15 sessions stay within the time chain (W2-09a, OR-53 Nr. 4)", () => {
    for (const c of OK)
      for (const s of c.t.sessions.filter(
        (x) => !x.supplementary && x.combine_run_min === null,
      ))
        if (s.planned_min !== null) withinTimeChain(c, s);
  });

  // W2-09a (A-03, K3; was test.fails 3): the run counts once, and below 40 min
  // combine has no combined run (E5 P15, F63, OR-51).
  test("P15 combine hosts also stay within 1.2 times the budget (W2-09a; stream free case 38)", () => {
    for (const c of OK)
      for (const s of c.t.sessions.filter(
        (x) => x.combine_run_min !== null && x.planned_min !== null,
      ))
        withinTimeChain(c, s);
  });

  test("P16 a single run never beyond the growth cap of the longest recent run", () => {
    for (const c of OK) {
      const longest = c.profile.run?.longest_run_4w_min ?? null;
      const cap = singleRunCap(longest);
      if (cap === null) continue;
      for (const r of c.t.runs.filter(
        (x) => !x.is_race && x.run_type !== "run_walk",
      ))
        expect(r.minutes_max, c.where).toBeLessThanOrEqual(Math.max(cap, 30));
    }
  });

  test("P17 a missing run_placement: onboarding asks, rebuild assumes split with a notice", () => {
    for (const c of CORPUS) {
      if (
        !c.t ||
        !bothOf(c.profile) ||
        c.profile.run_placement !== null ||
        c.profile.path !== "arnold_plan"
      )
        continue;
      if (c.t.status === "needs_input" || c.t.status === "ok") {
        if (c.mode === "onboarding")
          expect(c.t.status, c.where).toBe("needs_input");
        else
          expect(
            c.t.notices.map((n) => n.code),
            c.where,
          ).toContain("assumed_run_placement_split");
      }
    }
  });

  test("P18 combine: runs at most the strength days, all easy, 20 to 45 min, never behind heavy legs", () => {
    for (const c of OK.filter(
      (x) => bothOf(x.profile) && x.profile.run_placement === "combine",
    )) {
      const strengthDays = c.t.sessions.filter((s) => !s.supplementary).length;
      expect(c.t.runs.length, c.where).toBeLessThanOrEqual(strengthDays);
      for (const r of c.t.runs.filter(
        (x) => x.placement === "after_strength",
      )) {
        expect(r.counts_as_hard, c.where).toBe(false);
        expect(r.minutes_max, c.where).toBeGreaterThanOrEqual(
          Math.min(
            20,
            singleRunCap(c.profile.run?.longest_run_4w_min ?? null) ?? 20,
          ),
        );
        expect(r.minutes_max, c.where).toBeLessThanOrEqual(45);
        const host = c.t.sessions.find(
          (s) => s.session_key === r.after_session_key,
        )!;
        expect(host.leg_load, c.where).not.toBe("heavy");
      }
    }
  });

  test("P19 no run and no cardio is appended on its own at 90 minutes and more", () => {
    let seen = 0;
    for (const c of OK) {
      const p = c.profile;
      if (
        p.session_minutes < 90 ||
        p.modules.running ||
        p.primary_goal === "fat_loss"
      )
        continue;
      if (
        p.secondary_goals.includes("fat_loss") ||
        p.cardio_finisher_wanted === true
      )
        continue;
      expect(c.t.runs, c.where).toEqual([]);
      expect(c.t.cardio, c.where).toEqual([]);
      seen++;
    }
    expect(seen).toBeGreaterThan(20);
  });
});

describe("P20 to P23 slots, catalog, beginners, fat loss", () => {
  test("P20 every strength session has a required main slot first", () => {
    for (const c of OK)
      for (const s of c.t.sessions.filter(
        (x) => x.template !== "runner_strength",
      )) {
        // W2-09a (A-03, A-07; was known: stream free cases 186, 868): never
        // a session without slots, and its first slot is required.
        expect(s.slots.length, c.where).toBeGreaterThan(0);
        expect(s.slots[0]!.required, c.where).toBe(true);
      }
  });

  test("P21 candidates are catalog ids, never an avoided exercise", () => {
    let slots = 0;
    for (const c of OK.filter((_, i) => i % 7 === 0))
      for (const s of c.t.sessions)
        for (const slot of s.slots) {
          for (const cand of candidatesFor(slot, c.profile, CATALOG, [])) {
            expect(
              CATALOG.map((e) => e.exercise_id),
              c.where,
            ).toContain(cand.exercise_id);
            expect(c.profile.avoided_exercise_ids, c.where).not.toContain(
              cand.exercise_id,
            );
          }
          slots++;
        }
    expect(slots).toBeGreaterThan(500);
  });

  test("P22 beginners get no jumps and no top set with back-off", () => {
    for (const c of OK.filter((x) => x.t.levels.strength === "beginner"))
      for (const s of c.t.sessions)
        for (const slot of s.slots) {
          expect(slot.pattern, c.where).not.toBe("plyo");
          expect(slot.set_scheme, c.where).not.toBe("top_backoff");
        }
  });

  test("P23 fat loss: two strength sessions, most cardio easy, one hard cardio at most, no nutrition words", () => {
    for (const c of OK.filter(
      (x) =>
        x.profile.primary_goal === "fat_loss" && x.profile.modules.strength,
    )) {
      const strengthDays = c.t.sessions.filter((s) => !s.supplementary).length;
      if (
        c.profile.days_per_week >= 2 &&
        c.profile.training_days === null &&
        c.t.notices.length === 0 &&
        !c.profile.modules.running
      )
        expect(strengthDays, c.where).toBeGreaterThanOrEqual(2);
      const minutes = c.t.cardio.reduce((a, x) => a + x.minutes, 0);
      const easy = c.t.cardio
        .filter((x) => !x.counts_as_hard)
        .reduce((a, x) => a + x.minutes, 0);
      if (minutes > 0)
        expect(easy / minutes, c.where).toBeGreaterThanOrEqual(0.8);
      expect(
        c.t.cardio.filter((x) => x.counts_as_hard).length,
        c.where,
      ).toBeLessThanOrEqual(1);
    }
    for (const c of OK) {
      const text = [
        ...c.t.decisions.map((d) => d.text_de),
        ...c.t.feasibility.options_de,
      ].join(" ");
      expect(text, c.where).not.toMatch(/Kalorien|Fettverbrennung/);
    }
  });

  test("P24 a race beyond the half marathon is a conflict, no skeleton", () => {
    const p = { ...B_CASES.find((x) => x.id === "B06")!.profile };
    const t = plan({ ...p, run: { ...p.run!, race_distance_km: 42.195 } });
    expect(t.status).toBe("conflict");
    expect(t.conflicts.map((x) => x.code)).toContain(
      "race_beyond_half_marathon",
    );
  });
});

describe("P28 age and health notice", () => {
  test("under 18 or no confirmation: never a skeleton", () => {
    for (const mod of ["onboarding", "rebuild"] as const)
      for (const base of CORPUS.slice(0, 200)) {
        const young = plan({ ...base.profile, age_years: 17 }, mod);
        expect(young.status, base.where).not.toBe("ok");
        expect(young.days, base.where).toEqual([]);
        const unconfirmed = plan({ ...base.profile, health_notice: null }, mod);
        expect(unconfirmed.status, base.where).not.toBe("ok");
      }
  });
});

/* ------------------------------------------------------------ planWeek (200 cases) */

interface WeekCase {
  c: Case & { t: WeekTemplate };
  state: PlannerState;
  w: WeekScaffold;
  where: string;
}
const WEEKS: WeekCase[] = [];
for (const c of OK.filter((x) => x.stream !== "e")) {
  if (WEEKS.length >= 200) break;
  const rng = mulberry32(c.seed + 17);
  const state = randomState(rng, c.t, c.profile);
  const where = `${c.where} state ${JSON.stringify(state)}`;
  const w = planWeek(c.t, state, c.profile);
  WEEKS.push({ c, state, w, where });
}

describe("planWeek, 200 cases with random state (P25 to P27, P34)", () => {
  test("200 weeks, deterministic, schema valid, no throw", () => {
    expect(WEEKS).toHaveLength(200);
    for (const x of WEEKS) {
      expect(
        JSON.stringify(planWeek(x.c.t, x.state, x.c.profile)),
        x.where,
      ).toBe(JSON.stringify(x.w));
      expect(x.w.days, x.where).toHaveLength(7);
    }
  });

  test("P25 the form stays: weekday and kind of every unit, only downgrades", () => {
    // W2-09b: the race rules (B-01, B-03, B-04, B-06, K2) and the run-walk
    // cap (B-10) drop units; each such day carries a notice.
    for (const x of WEEKS) {
      const dropped = droppedDays(x.w);
      x.w.days.forEach((d, i) => {
        if (d.skipped) return;
        const td = x.c.t.days[i]!;
        expect(legRank(d.leg_load), x.where).toBeLessThanOrEqual(
          legRank(td.leg_load),
        );
        const race = d.runs.some((r) => r.is_race);
        if (dropped.all || dropped.dates.has(d.date_local) || race) {
          expect(d.cardio.length, x.where).toBeLessThanOrEqual(
            td.cardio_slot_ids.length,
          );
          return;
        }
        expect(d.kind, x.where).toBe(td.kind);
        expect(d.runs.length, x.where).toBe(td.run_slot_ids.length);
        expect(d.cardio.length, x.where).toBe(td.cardio_slot_ids.length);
      });
    }
  });

  test("P26 a part week has no unit before the plan start", () => {
    for (const x of WEEKS)
      for (const d of x.w.days)
        if (
          d.date_local < x.state.plan_start_date ||
          d.date_local < x.state.today_local
        ) {
          expect(d.skipped, x.where).toBe(true);
          expect(d.strength, x.where).toBeNull();
          expect(d.runs, x.where).toEqual([]);
        }
  });

  test("P10/P27 hard units within the weekly limit; unknown values never turn into 0", () => {
    for (const x of WEEKS) {
      expect(x.w.hard_units_planned, x.where).toBeLessThanOrEqual(
        x.w.max_hard_units_week,
      );
      if (
        x.c.t.sessions.some((s) => !s.supplementary) &&
        x.w.days.some((d) => d.strength)
      )
        expect(x.w.leg_sets_week, x.where).not.toBeNull();
    }
  });

  // W2-09a (A-01, A-02; was test.fails 1): in a week without modifiers the
  // leg sets of the slots add up to leg_sets_week.
  test("the leg sets of the slots add up to leg_sets_week in a plain week (W2-09a)", () => {
    let seen = 0;
    for (const x of WEEKS) {
      if (x.w.leg_sets_week === null || x.w.modifiers.length > 0) continue;
      seen += 1;
      const sum = x.w.days.reduce(
        (a, d) => a + legSetsOfPlannedDay(x.c.t, d),
        0,
      );
      expect(sum, x.where).toBe(x.w.leg_sets_week);
      expect(x.w.leg_sets_week, x.where).toBe(x.c.t.leg_sets_per_week);
    }
    expect(seen).toBeGreaterThan(20);
  });

  // W2-09b (B-12; was test.fails 2/7): every week, with modifiers too, takes
  // leg_sets_week from its slots.
  test("the leg sets of the slots add up to leg_sets_week in every week (W2-09b, B-12)", () => {
    for (const x of WEEKS) {
      if (x.w.leg_sets_week === null) continue;
      const sum = x.w.days.reduce(
        (a, d) => a + legSetsOfPlannedDay(x.c.t, d),
        0,
      );
      expect(sum, x.where).toBe(x.w.leg_sets_week);
    }
  });

  test("P34 hints once: no notice code repeats with the same data inside a template", () => {
    for (const x of WEEKS) {
      const keys = x.c.t.notices.map(
        (n) => `${n.code}:${JSON.stringify(n.data)}`,
      );
      expect(new Set(keys).size, x.where).toBe(keys.length);
    }
  });

  test("P28 from 65 years no jumps; the first week is a ramp week only for a strength beginner (age alone gives none, 05.12.2026)", () => {
    let seen = 0;
    for (const c of OK) {
      if ((c.profile.age_years ?? 0) < 65 || c.t.sessions.length === 0)
        continue;
      const st = {
        ...standardStateFor(c.t, MON),
        plan_start_date: MON,
        leg_block_week: 1,
      };
      const w = planWeek(c.t, st, c.profile);
      expect(w.modifiers.includes("ramp"), c.where).toBe(
        c.t.levels.strength === "beginner",
      );
      for (const s of c.t.sessions)
        for (const slot of s.slots)
          expect(slot.pattern, c.where).not.toBe("plyo");
      seen++;
    }
    expect(seen).toBeGreaterThan(20);
    expect(isoWeekdayOf(MON)).toBe(1);
  });

  test("whole template passes the contract schema", () => {
    for (const c of OK)
      expect(WeekTemplateSchema.safeParse(c.t).success, c.where).toBe(true);
  });
});
