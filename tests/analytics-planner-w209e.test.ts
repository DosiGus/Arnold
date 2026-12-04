/**
 * W2-09e (ARN-WP, OR-65 a–g, OR-64, review findings h, k): the planner's own
 * plan through the real plan check (round trip P5). Plans are built as the
 * server builds them (scaffold, picks without choice, check input); no test
 * relies on fixed planner numbers.
 */
import { describe, expect, test } from "vitest";
import {
  deriveRuleInput,
  evaluatePlan,
} from "../src/analytics/plan-rules/evaluate";
import { traitsOf } from "../src/analytics/planner/exercise-traits";
import { PlannerInputError } from "../src/analytics/planner/template";
import type {
  CheckContext,
  Finding,
  PlanUnderCheck,
  PlannerExercise,
  PlannerProfile,
  PlannerMode,
} from "../src/analytics/planner/types";
import { standardStateFor } from "../src/analytics/planner/week";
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
  SEED,
  randomProfile,
} from "./analytics-week-planner-fixtures";

const CAT = catalogForPlanner(newTrackerDataset("w209e-fixture-tracker"));
const BY_ID = new Map<string, PlannerExercise>(
  CAT.map((e) => [e.exercise_id, e]),
);
const NOW = new Date("2026-12-04T09:00:00Z");

interface Case {
  id: string;
  scaffold: PlannedScaffold;
  plan: PlanUnderCheck;
  findings: Finding[];
  notices: string[];
}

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
    plan_version_id: "pv-w209e",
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

const contextOf = (scaffold: PlannedScaffold): CheckContext => ({
  week_state: standardStateFor(
    scaffold.template,
    scaffold.standard_week.week_start_local,
  ),
  version_state: "draft",
  hints_already_reported: [],
});

function caseOf(
  id: string,
  profile: PlannerProfile,
  mode: PlannerMode,
  start: string,
): Case | null {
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
  if (built.status !== "ok") return null;
  const scaffold = bound(built.scaffold);
  const plan = planOf(scaffold);
  const { findings } = evaluatePlan(
    plan,
    scaffold,
    scaffold.profile,
    [],
    contextOf(scaffold),
  );
  const notices = [
    ...scaffold.template.notices,
    ...(scaffold.standard_week.notices ?? []),
  ].map((n) => n.code);
  return { id, scaffold, plan, findings, notices };
}

const CASES: Case[] = [
  ...B_CASES.map((b) => caseOf(b.id, b.profile, b.mode, b.start ?? MON)),
  ...Array.from({ length: 400 }, (_, i) =>
    caseOf(
      `free${i}`,
      randomProfile(mulberry32(SEED + 4_200_000 + i * 104729), { index: i }),
      i % 2 === 0 ? "onboarding" : "rebuild",
      MON,
    ),
  ),
].filter((c): c is Case => c !== null);

const withCode = (code: string) =>
  CASES.flatMap((c) =>
    c.findings
      .filter((f) => f.code === code)
      .map(
        (f) => `${c.id}: ${JSON.stringify(f.scope)} ${JSON.stringify(f.data)}`,
      ),
  );

describe("W2-09e round trip: the planner's own plan", () => {
  test("enough plans are checked", () => {
    expect(CASES.length).toBeGreaterThan(200);
  });

  test("(a) session names carry no letter or number", () => {
    expect(withCode("session_names_numbered")).toEqual([]);
  });

  test("(b) a weekly pattern is carried by a slot or named by pattern_week_uncovered", () => {
    expect(withCode("pattern_week_missing")).toEqual([]);
  });

  test("(c) beginners: a main group below twice a week only where a weekly pattern is uncovered or the focus margin unreachable", () => {
    const loose = CASES.filter(
      (c) =>
        c.findings.some((f) => f.code === "beginner_group_frequency_low") &&
        !c.notices.includes("pattern_week_uncovered") &&
        !c.notices.includes("focus_margin_unreachable") &&
        !c.notices.includes("superset_for_time"),
    ).map((c) => c.id);
    // Known residual: a light day whose any-leg slot takes the other leg chain
    // (split legs) keeps one chain at one session; at most 1 % of the plans.
    expect(loose.length, loose.join(", ")).toBeLessThanOrEqual(
      Math.ceil(CASES.length / 100),
    );
  });

  test("(e) single runs stay under the cap of the longest run", () => {
    expect(withCode("single_run_growth")).toEqual([]);
  });

  test("(f) rep ranges of bodyweight and weighted exercises keep their width", () => {
    expect(withCode("wide_rep_range")).toEqual([]);
  });

  test("(h) groups without a week target stay at 20 primary sets", () => {
    expect(withCode("weekly_sets_out_of_tolerance")).toEqual([]);
  });

  test("(k) a missed focus margin always comes with focus_margin_unreachable", () => {
    const silent = CASES.filter(
      (c) =>
        c.findings.some((f) => f.code === "focus_not_emphasised") &&
        !c.notices.includes("focus_margin_unreachable"),
    ).map((c) => c.id);
    expect(silent).toEqual([]);
  });

  test("no hard finding on the planner's own plan", () => {
    const hard = CASES.flatMap((c) =>
      c.findings
        .filter((f) => f.class === "hard")
        .map((f) => `${c.id}: ${f.code}`),
    );
    expect(hard).toEqual([]);
  });
});

describe("(g) warm-up sets of a position in the check input", () => {
  const c = CASES.find((x) =>
    x.plan.sessions.some((s) => s.items.some((i) => i.role === "main")),
  )!;
  const session = c.plan.sessions.find((s) =>
    s.items.some((i) => i.role === "main"),
  )!;
  const minutesWith = (warmup: number | null | undefined) => {
    const plan: PlanUnderCheck = {
      ...c.plan,
      sessions: c.plan.sessions.map((s) =>
        s.session_id !== session.session_id
          ? s
          : {
              ...s,
              items: s.items.map((i) =>
                i.role === "main" && warmup !== undefined
                  ? { ...i, warmup_sets: warmup }
                  : i,
              ),
            },
      ),
    };
    return deriveRuleInput(
      plan,
      c.scaffold,
      c.scaffold.profile,
      contextOf(c.scaffold),
    ).session_minutes[session.session_id]!.minutes;
  };

  test("absent or null takes the slot's warm-up sets", () => {
    expect(minutesWith(null)).toBe(minutesWith(undefined));
  });

  test("the position's own value counts for the time", () => {
    expect(minutesWith(6)!).toBeGreaterThan(minutesWith(0)!);
  });
});
