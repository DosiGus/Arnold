import { describe, expect, test } from "vitest";
import {
  PlannerInputError,
  planTemplate,
  priorityOf,
} from "../src/analytics/planner/template";
import {
  isForbiddenForPlanner,
  legsEntry,
  pairRules,
  runEntry,
  type SpacingEntry,
} from "../src/analytics/planner/spacing";
import { COMBINE_TRANSITION_MIN as COMBINE_CHANGE } from "../src/analytics/planner/constants";
import { PLAN_RULE_CODES_HARD } from "../src/analytics/planner/types";
import type {
  IsoWeekday,
  PlannerExercise,
  PlannerMode,
  PlannerProfile,
  PrimaryGoal,
  Priority,
  WeekTemplate,
} from "../src/analytics/planner/types";
import { STARTER_EXERCISES } from "../src/shared/exercise-starter-catalog";
import { WeekTemplateSchema } from "../src/shared/planner-contract";
import { mulberry32 } from "./analytics-running-week-helpers";

const CATALOG: PlannerExercise[] = STARTER_EXERCISES.map((e) => ({
  exercise_id: e.exercise_id,
  name_de: e.name_de,
  status: "active",
  family_key: e.family_key,
  muscle_group: e.muscle_group,
  primary_muscles: [...e.primary_muscles],
  secondary_muscles: [...e.secondary_muscles],
  mechanic: e.mechanic,
  kind: e.kind,
  level: e.level,
  needs: [...e.needs],
  default_execution_mode: e.execution_mode,
}));

type Run = NonNullable<PlannerProfile["run"]>;
const RUN: Run = {
  goal: "fitness",
  race_date: null,
  race_distance_km: null,
  runs_per_week: null,
  long_run_weekday: null,
  base_minutes_per_week: 120,
  longest_run_4w_min: 45,
  long_run_minutes_max: null,
  long_run_minutes_firm: false,
  run_level: "intermediate",
  run_gap: "none",
};

function p0(over: Partial<PlannerProfile> = {}): PlannerProfile {
  return {
    path: "arnold_plan",
    modules: {
      strength: true,
      running: false,
      mobility: false,
      morning_routine: false,
      mobility_sessions: false,
    },
    primary_goal: "muscle_gain",
    secondary_goals: [],
    strength_level: "intermediate",
    strength_last_training: "current",
    inactive_3m: false,
    days_per_week: 4,
    training_days: null,
    days_change_weekly: null,
    session_minutes: 60,
    run_placement: null,
    priority_override: null,
    environment: "gym",
    place_by_weekday: null,
    equipment: [],
    split: "auto",
    focus_muscle_groups: [],
    preferred_exercise_ids: [],
    avoided_exercise_ids: [],
    protect_areas: [],
    protect_areas_temp: [],
    safety_state: "none",
    job: "moving",
    age_years: null,
    health_notice: { text_version: "v1", adult_confirmed: true },
    supersets_allowed: true,
    short_rests_by_choice: null,
    cardio_finisher_wanted: null,
    current_cardio_minutes_week: null,
    run: null,
    mobility: null,
    ...over,
  };
}
const withRun = (over: Partial<PlannerProfile> = {}, run: Partial<Run> = {}) =>
  p0({
    modules: {
      strength: true,
      running: true,
      mobility: false,
      morning_routine: false,
      mobility_sessions: false,
    },
    run_placement: "split",
    ...over,
    run: { ...RUN, ...run },
  });

function codeOf(t: WeekTemplate, day: number): string {
  const d = t.days[day - 1]!;
  const parts: string[] = [];
  const s = t.sessions.find((x) => x.weekday === day && !x.supplementary);
  if (s)
    parts.push(
      s.leg_load === "heavy" ? "Kh" : s.leg_load === "light" ? "Kl" : "K0",
    );
  for (const id of d.run_slot_ids) {
    const r = t.runs.find((x) => x.run_slot_id === id)!;
    parts.push(r.counts_as_hard ? "Lh" : r.long ? "Llang" : "Le");
  }
  if (t.sessions.some((x) => x.weekday === day && x.supplementary))
    parts.push("Kr");
  return parts.length ? parts.join("+") : "R";
}
const week = (t: WeekTemplate) =>
  [1, 2, 3, 4, 5, 6, 7].map((d) => codeOf(t, d));

const CELL_PROFILE: Record<Priority, (days: number) => PlannerProfile> = {
  strength: (days) => withRun({ days_per_week: days }),
  running: (days) =>
    withRun(
      { days_per_week: days, primary_goal: "endurance_running" },
      { goal: "10k", race_distance_km: 10 },
    ),
  balanced: (days) =>
    withRun({ days_per_week: days }, { goal: "10k", race_distance_km: 10 }),
};

const plan = (profile: PlannerProfile, mode: PlannerMode = "onboarding") =>
  planTemplate(profile, mode, CATALOG);

const TRAINING_KINDS = new Set(["strength", "run", "strength_run", "cardio"]);
const trainingDays = (t: WeekTemplate) =>
  t.days.filter((d) => TRAINING_KINDS.has(d.kind)).map((d) => d.weekday);
const restDays = (t: WeekTemplate) => 7 - trainingDays(t).length;
const heavyDays = (t: WeekTemplate) =>
  t.days.filter((d) => d.leg_load === "heavy").map((d) => d.weekday);
const hardUnits = (t: WeekTemplate) =>
  t.runs.filter((r) => r.counts_as_hard && !r.is_race).length +
  heavyDays(t).length +
  t.cardio.filter((c) => c.counts_as_hard).length;

/** Every pair of the week the planner must never build (U-a-15), recomputed from the output. */
function forbiddenPairs(t: WeekTemplate): string[] {
  const ctx = {
    priority: t.priority,
    beginner_or_early_block: t.levels.strength === "beginner",
  };
  type Item = { e: SpacingEntry; session: string | null };
  const entries = (day: number): Item[] => {
    const out: Item[] = [];
    for (const s of t.sessions.filter((x) => x.weekday === day))
      out.push({ e: legsEntry(s.leg_load), session: s.session_key });
    for (const r of t.runs.filter((x) => x.weekday === day))
      out.push({
        e: runEntry({ run_type: r.run_type as "base", minutes: r.minutes_max }),
        session: r.after_session_key,
      });
    for (const c of t.cardio.filter((x) => x.weekday === day))
      out.push({
        e: {
          kind: "run",
          role: c.counts_as_hard ? "hard" : "easy",
          race: false,
          minutes: c.minutes,
        },
        session: null,
      });
    return out;
  };
  const found: string[] = [];
  for (let a = 1; a <= 7; a++)
    for (let b = 1; b <= 7; b++) {
      const gap = (b - a + 7) % 7;
      const xs = entries(a);
      const ys = entries(b);
      xs.forEach((x, i) =>
        ys.forEach((y, j) => {
          if (gap === 0 && i >= j) return;
          const same =
            gap === 0 &&
            ((x.e.kind === "legs" && y.session === x.session) ||
              (y.e.kind === "legs" && x.session === y.session));
          for (const row of pairRules(
            { first: x.e, second: y.e, gap, same_session: same },
            ctx,
          ))
            if (isForbiddenForPlanner(row)) found.push(`${row.id}@${a}->${b}`);
        }),
      );
    }
  // Run-walk never on consecutive days (R-F96-02).
  const walk = t.runs
    .filter((r) => r.run_type === "run_walk")
    .map((r) => r.weekday!);
  for (const d of walk)
    if (walk.includes(((d % 7) + 1) as IsoWeekday)) found.push(`run_walk@${d}`);
  return found;
}

/* ---------------------------------------------------------------- F9 (W2-1) */

const F9_ROWS: Array<{ days: number; priority: Priority; week: string[] }> = [
  {
    days: 2,
    priority: "strength",
    week: ["Kh", "R", "R", "Kl+Le", "R", "R", "R"],
  },
  { days: 2, priority: "running", week: ["Kh", "R", "R", "Le", "R", "R", "R"] },
  {
    days: 2,
    priority: "balanced",
    week: ["Kh", "R", "R", "Le", "R", "R", "R"],
  },
  {
    days: 3,
    priority: "strength",
    week: ["Kh", "R", "Le", "R", "Kl", "R", "R"],
  },
  {
    days: 3,
    priority: "balanced",
    week: ["Kh", "R", "Le", "R", "Kl", "R", "R"],
  },
  {
    days: 3,
    priority: "running",
    week: ["Lh", "R", "Kh", "R", "R", "Le", "R"],
  },
  {
    days: 4,
    priority: "strength",
    week: ["Kl", "R", "Kl", "R", "Kh", "R", "Le"],
  },
  {
    days: 4,
    priority: "running",
    week: ["Lh", "Le+Kr", "R", "Kh", "R", "Llang", "R"],
  },
  {
    days: 4,
    priority: "balanced",
    week: ["Kl", "Le", "R", "R", "Lh", "R", "Kh"],
  },
  {
    days: 5,
    priority: "strength",
    week: ["Kl", "Le", "Kl", "Lh", "R", "Kh", "R"],
  },
  {
    days: 5,
    priority: "balanced",
    week: ["Kl", "Le", "Kl", "Lh", "R", "Kh", "R"],
  },
  {
    days: 5,
    priority: "running",
    week: ["Lh", "Kl", "Kh", "R", "Le", "Llang", "R"],
  },
  {
    days: 6,
    priority: "strength",
    week: ["Kl", "K0", "Lh", "R", "Kh", "K0", "Le"],
  },
  {
    days: 6,
    priority: "running",
    week: ["Kl", "Lh", "Le", "R", "Lh", "Kl", "Llang"],
  },
  {
    days: 6,
    priority: "balanced",
    week: ["Kh", "K0", "Lh", "R", "Le", "Llang", "Kl"],
  },
];

const COUNTS: Record<number, Record<Priority, [number, number]>> = {
  2: { strength: [2, 1], running: [1, 1], balanced: [1, 1] },
  3: { strength: [2, 1], running: [1, 2], balanced: [2, 1] },
  4: { strength: [3, 1], running: [1, 3], balanced: [2, 2] },
  5: { strength: [3, 2], running: [2, 3], balanced: [3, 2] },
  6: { strength: [4, 2], running: [2, 4], balanced: [3, 3] },
};

describe("F9 table and standard patterns (W2-1, P6)", () => {
  test.each(F9_ROWS)(
    "$days days, $priority: the training cells of the pattern",
    ({ days, priority, week: expected }) => {
      const t = plan(CELL_PROFILE[priority](days));
      expect(t.status).toBe("ok");
      expect(t.priority).toBe(priority);
      expect(week(t)).toEqual(expected);
      const full = t.sessions.filter((s) => !s.supplementary).length;
      expect([full, t.runs.length]).toEqual(COUNTS[days]![priority]);
      expect(trainingDays(t)).toHaveLength(days);
      expect(forbiddenPairs(t)).toEqual([]);
    },
  );

  test("fewer runs than the table keep the wished days with running priority (06.12.2026)", () => {
    for (const days of [4, 5, 6]) {
      const t = plan(
        withRun(
          { days_per_week: days, primary_goal: "endurance_running" },
          { goal: "10k", race_distance_km: 10, runs_per_week: 2 },
        ),
      );
      expect(t.status).toBe("ok");
      expect(t.priority).toBe("running");
      expect(t.runs, `${days} days`).toHaveLength(2);
      expect(trainingDays(t), `${days} days`).toHaveLength(days);
    }
  });

  test("running priority keeps one heavy leg day away from every run (06.12.2026)", () => {
    for (const days of [4, 5]) {
      const t = plan(CELL_PROFILE.running(days));
      expect(heavyDays(t), `${days} days`).toHaveLength(1);
    }
  });

  test("the 50 training cells of the table (shared rows checked for both priorities)", () => {
    let same = 0;
    let cells = 0;
    for (const row of F9_ROWS) {
      const got = week(plan(CELL_PROFILE[row.priority](row.days)));
      row.week.forEach((want, i) => {
        if (want === "R") return;
        cells += 1;
        if (got[i] === want) same += 1;
      });
    }
    // 50 cells in 12 rows; 2 running/balanced, 3 and 5 strength/balanced count twice here.
    expect(cells).toBe(60);
    expect(same).toBe(cells);
  });

  test("with the pattern days fixed and Saturday as long-run day the counts hold", () => {
    for (const row of F9_ROWS) {
      const fixed = row.week
        .map((c, i) => (c === "R" ? null : ((i + 1) as IsoWeekday)))
        .filter((d): d is IsoWeekday => d !== null);
      const base = CELL_PROFILE[row.priority](row.days);
      const t = plan({
        ...base,
        training_days: fixed,
        run: { ...base.run!, long_run_weekday: 6 },
      });
      expect(t.status).toBe("ok");
      expect(trainingDays(t)).toEqual(fixed);
      expect(forbiddenPairs(t)).toEqual([]);
    }
  });
});

/* ---------------------------------------------------------------- priority */

describe("priority (F2, U-a-45)", () => {
  const both = (
    goal: PrimaryGoal,
    secondary: PrimaryGoal[] = [],
    race = false,
  ) =>
    priorityOf(
      withRun(
        { primary_goal: goal, secondary_goals: secondary },
        race ? { goal: "10k", race_distance_km: 10 } : {},
      ),
    );
  test("table rows and the user's wish", () => {
    expect(priorityOf(p0()).priority).toBe("strength");
    expect(both("muscle_gain")).toEqual({
      priority: "strength",
      reason: "goal_strength_no_race",
    });
    expect(both("strength", ["fat_loss"], true)).toEqual({
      priority: "balanced",
      reason: "goal_strength_with_race",
    });
    expect(both("endurance_running")).toEqual({
      priority: "running",
      reason: "goal_running_alone",
    });
    expect(both("endurance_running", ["strength"])).toEqual({
      priority: "balanced",
      reason: "goal_running_with_strength",
    });
    expect(both("fat_loss")).toEqual({
      priority: "balanced",
      reason: "goal_general_both_no_race",
    });
    expect(both("general_fitness", [], true)).toEqual({
      priority: "running",
      reason: "goal_general_both_race",
    });
    expect(priorityOf(withRun({ priority_override: "running" })).reason).toBe(
      "user_override",
    );
  });
});

/* ---------------------------------------------------------------- B cases */

const B03 = () =>
  withRun({ secondary_goals: ["endurance_running"], days_per_week: 4 });
const B07 = () =>
  withRun(
    {
      primary_goal: "strength",
      strength_level: "advanced",
      days_per_week: 5,
      run_placement: "extra",
    },
    {
      runs_per_week: 2,
      run_level: "beginner",
      run_gap: "3to12m",
      longest_run_4w_min: null,
      base_minutes_per_week: null,
    },
  );
const B19 = () =>
  withRun(
    {
      primary_goal: "strength",
      days_per_week: 4,
      run_placement: "combine",
      session_minutes: 90,
    },
    { runs_per_week: 2 },
  );

describe("E5 B cases", () => {
  test("B01 beginner, muscle gain, 3 days, 45 min", () => {
    const t = plan(
      p0({ strength_level: "beginner", days_per_week: 3, session_minutes: 45 }),
    );
    expect(t.status).toBe("ok");
    expect(trainingDays(t)).toEqual([1, 3, 5]);
    expect(restDays(t)).toBe(4);
    // OR-32: B01 follows F106 (sum of both chains instead of 8 ± 2).
    expect(t.leg_split).toBe(true);
    expect(t.days.reduce((s, d) => s + d.leg_sets, 0)).toBe(
      t.leg_sets_per_week,
    );
    const heavy = heavyDays(t);
    for (const d of heavy)
      expect(heavy).not.toContain(((d % 7) + 1) as IsoWeekday);
  });

  test("B02 intermediate, 4 days, 60 min: upper/lower Mo Di Do Fr, 23 leg sets in the filled hour", () => {
    const t = plan(p0());
    expect(week(t)).toEqual(["K0", "Kh", "R", "K0", "Kh", "R", "R"]);
    expect(t.sessions.map((s) => s.template)).toEqual([
      "upper",
      "lower_heavy",
      "upper",
      "lower_heavy",
    ]);
    expect(t.leg_split).toBe(true);
    expect(t.leg_sets_per_week).toBe(23);
    expect(t.days[1]!.leg_sets + t.days[4]!.leg_sets).toBe(23);
    expect(t.heavy_days_max).toBeNull();
  });

  test("B03 four days stay four (Fehler 1, W2-5)", () => {
    const t = plan(B03());
    expect(t.priority).toBe("strength");
    expect(week(t)).toEqual(["Kl", "R", "Kl", "R", "Kh", "R", "Le"]);
    expect(trainingDays(t)).toEqual([1, 3, 5, 7]);
    expect(t.max_hard_runs).toBe(0);
    expect(hardUnits(t)).toBeLessThanOrEqual(t.max_hard_units_week);
  });

  test("B04 without run_placement: onboarding needs input, rebuild assumes split (I-04, P17)", () => {
    const missing = { ...B03(), run_placement: null };
    const onboarding = plan(missing, "onboarding");
    expect(onboarding.status).toBe("needs_input");
    expect(onboarding.missing).toEqual(["training.run_placement"]);
    expect(onboarding.days).toEqual([]);
    const rebuild = plan(missing, "rebuild");
    expect(rebuild.status).toBe("ok");
    expect(rebuild.assumptions).toContainEqual({
      field: "run_placement",
      assumed: "split",
      reason_code: "run_placement_missing",
    });
    expect(rebuild.notices).toContainEqual({
      code: "assumed_run_placement_split",
      data: {},
    });
    expect(week(rebuild)).toEqual(week(plan(B03())));
    expect(trainingDays(rebuild)).toHaveLength(4);
  });

  test("B05 balanced, extra 4 + 2: six days, one hard run, never next to heavy legs (Fehler 2)", () => {
    const t = plan(
      withRun(
        { days_per_week: 4, run_placement: "extra" },
        { goal: "10k", race_distance_km: 10, runs_per_week: 2 },
      ),
    );
    expect(t.priority).toBe("balanced");
    expect(trainingDays(t)).toHaveLength(6);
    expect(t.sessions).toHaveLength(4);
    expect(t.runs).toHaveLength(2);
    expect(t.runs.filter((r) => r.counts_as_hard)).toHaveLength(1);
    expect(hardUnits(t)).toBeLessThanOrEqual(3);
    expect(forbiddenPairs(t)).toEqual([]);
    expect(t.feasibility.level).toBe("tight");
    expect(t.feasibility.codes).toContain("race_10k_few_runs");
  });

  test("B07 extra 5 + 2 is the conflict no_rest_day with options", () => {
    const t = plan(B07());
    expect(t.status).toBe("conflict");
    expect(t.days).toEqual([]);
    expect(t.conflicts).toHaveLength(1);
    const c = t.conflicts[0]!;
    expect(c.code).toBe("no_rest_day");
    expect(c.options).toContainEqual({ run_placement: "combine" });
    expect(c.options).toContainEqual({
      days_per_week: 4,
      run: { runs_per_week: 2 },
    });
    expect(c.options_de).toHaveLength(c.options.length);
  });

  test("B07 after the options: 4 + 2 run-walk never adjacent; combine only easy runs behind light days", () => {
    const split = plan({ ...B07(), days_per_week: 4 });
    expect(split.status).toBe("ok");
    expect(split.runs.every((r) => r.run_type === "run_walk")).toBe(true);
    expect(split.runs.some((r) => r.counts_as_hard)).toBe(false);
    expect(forbiddenPairs(split)).toEqual([]);
    const combine = plan({ ...B07(), run_placement: "combine" });
    expect(combine.status).toBe("ok");
    expect(combine.runs).toHaveLength(2);
    for (const r of combine.runs) {
      expect(r.placement).toBe("after_strength");
      expect(r.counts_as_hard).toBe(false);
      const host = combine.sessions.find(
        (s) => s.session_key === r.after_session_key,
      )!;
      expect(host.leg_load).not.toBe("heavy");
    }
  });

  // Owner, 22.12.2026 (replaces G-7): a beginner gets the days asked for; the
  // sets of the week stay at those of a beginner.
  test("B09a beginner wants 6 days: 6 days, never above the beginner's sets", () => {
    const beginner = (over: Partial<PlannerProfile>) =>
      plan(p0({ strength_level: "beginner", ...over }));
    for (const days of [4, 5, 6]) {
      const t = beginner({ days_per_week: days });
      expect(trainingDays(t)).toHaveLength(days);
      expect(restDays(t)).toBe(7 - days);
      for (const [group, e] of Object.entries(t.weekly_sets))
        // The shoulders hold a press and an exercise each for side and rear
        // delts, next to what presses and rows add (Kevin 25.12.2026).
        expect(e!.target, `${days} ${group}`).toBeLessThanOrEqual(
          e!.range_max + (group === "shoulders" ? 3 : 0),
        );
    }
  });

  test("B09b beginner wish for upper/lower on four days: Mo Ober, Di Unter, Do Ober, Fr Unter", () => {
    const t = plan(
      p0({
        strength_level: "beginner",
        days_per_week: 4,
        split: "upper_lower",
      }),
    );
    expect(week(t)).toEqual(["K0", "Kh", "R", "K0", "Kh", "R", "R"]);
  });

  test("B09c/d beginner with both modules: the days asked for", () => {
    for (const days of [2, 3, 4, 5, 6])
      expect(
        trainingDays(
          plan(
            withRun({
              strength_level: "beginner",
              days_per_week: days,
              primary_goal: "general_fitness",
            }),
          ),
        ),
      ).toHaveLength(days);
  });

  test("B10 fixed days Mo Di Mi: lower heavy, upper, full body light (R-F12-02)", () => {
    const t = plan(p0({ training_days: [3, 1, 2], days_per_week: 3 }));
    expect(week(t)).toEqual(["Kh", "K0", "Kl", "R", "R", "R", "R"]);
    expect(t.sessions.map((s) => s.template)).toEqual([
      "lower_heavy",
      "upper",
      "fb_light",
    ]);
    expect(t.days[0]!.leg_sets).toBeGreaterThanOrEqual(6);
  });

  test("B11 combine, 3 days: K-h, then K-0 and K-l each with an easy run after strength", () => {
    const t = plan(
      withRun(
        {
          primary_goal: "strength",
          days_per_week: 3,
          run_placement: "combine",
        },
        { runs_per_week: 2 },
      ),
    );
    expect(week(t)).toEqual(["Kh", "R", "K0+Le", "R", "Kl+Le", "R", "R"]);
    for (const r of t.runs) {
      expect(r.placement).toBe("after_strength");
      expect(r.minutes_max).toBeGreaterThanOrEqual(20);
      expect(r.minutes_max).toBeLessThanOrEqual(30);
    }
    expect(t.days[2]!.order).toBe("strength_first");
    expect(t.sessions[1]!.combine_run_min).toBe(20);
  });

  test("B15 physical job: decision physical_job", () => {
    const t = plan(
      p0({ primary_goal: "strength", days_per_week: 3, job: "physical" }),
    );
    expect(trainingDays(t)).toHaveLength(3);
    expect(t.decisions.map((d) => d.reason_code)).toContain("physical_job");
  });

  test("B16 own plan and analysis mode throw PlannerInputError (Festlegung Nr. 1)", () => {
    expect(() => plan(p0({ path: "own_plan", days_per_week: 6 }))).toThrow(
      PlannerInputError,
    );
    expect(() => plan(p0(), "analysis")).toThrow(PlannerInputError);
  });

  test("B19a 90 min combine: runs after the upper days, run 25 + strength 60", () => {
    const t = plan(B19());
    expect(week(t)).toEqual(["Kh", "K0+Le", "R", "Kh", "K0+Le", "R", "R"]);
    for (const r of t.runs) expect(r.minutes_max).toBe(25);
    // A-03 (W2-09a): budget_min is the whole session (R-F63-04); the run and
    // the 5 min change count once, in the estimate: strength 90 - 25 - 5 = 60.
    const hosts = t.sessions.filter((s) => s.combine_run_min !== null);
    expect(hosts.map((s) => s.budget_min)).toEqual([90, 90]);
    expect(
      hosts.map((s) => s.budget_min - s.combine_run_min! - COMBINE_CHANGE),
    ).toEqual([60, 60]);
    // The run is on top of the strength minutes (OR-108): 90 plus run and change.
    for (const s of hosts)
      expect(s.planned_min!).toBeLessThanOrEqual(
        s.budget_min + s.combine_run_min! + COMBINE_CHANGE,
      );
  });

  test("B19b 120 min combine: run 30, strength 85 (PB-05)", () => {
    const t = plan({ ...B19(), session_minutes: 120 });
    for (const r of t.runs) expect(r.minutes_max).toBe(30);
    const hosts = t.sessions.filter((s) => s.combine_run_min !== null);
    expect(hosts.map((s) => s.budget_min)).toEqual([120, 120]);
    expect(
      hosts.map((s) => s.budget_min - s.combine_run_min! - COMBINE_CHANGE),
    ).toEqual([85, 85]);
  });

  test("B19c 120 min strength only: no run and no cardio", () => {
    const t = plan(p0({ primary_goal: "strength", session_minutes: 120 }));
    expect(t.runs).toEqual([]);
    expect(t.cardio).toEqual([]);
    expect(t.sessions.every((s) => s.cardio_finisher_min === null)).toBe(true);
  });

  test("B19d fat loss with 90 min: finishers, the cardio gap as a decision", () => {
    const t = plan(p0({ primary_goal: "fat_loss", session_minutes: 90 }));
    expect(t.sessions.some((s) => s.cardio_finisher_min !== null)).toBe(true);
    expect(t.cardio_minutes_week).not.toBeNull();
    expect(t.cardio_minutes_week!.gap).toBeGreaterThan(0);
    expect(t.decisions.map((d) => d.reason_code)).toContain("cardio_gap");
  });

  test("B30 running priority, beginner strength, 3 days: one strength day, no crash", () => {
    const t = plan(
      withRun(
        {
          primary_goal: "endurance_running",
          strength_level: "beginner",
          days_per_week: 3,
        },
        { goal: "10k", runs_per_week: 2 },
      ),
    );
    expect(t.status).toBe("ok");
    expect(t.sessions.filter((s) => !s.supplementary)).toHaveLength(1);
    expect(t.runs).toHaveLength(2);
    expect(t.leg_sets_per_week).toBeLessThanOrEqual(9);
  });

  test("B31 beginner: a hard run after heavy legs never at X+1 and preferably not at X+2", () => {
    const t = plan(
      withRun(
        {
          strength_level: "beginner",
          primary_goal: "general_fitness",
          days_per_week: 4,
        },
        { runs_per_week: 2 },
      ),
    );
    const hard = t.runs.filter((r) => r.counts_as_hard).map((r) => r.weekday!);
    for (const h of heavyDays(t))
      for (const r of hard) expect([1, 2]).not.toContain((r - h + 7) % 7);
    expect(forbiddenPairs(t)).toEqual([]);
  });

  test("B33 fat loss, inactive, sitting, beginner runner: run-walk, no hard cardio, cardio start 90", () => {
    const t = plan(
      withRun(
        {
          primary_goal: "fat_loss",
          job: "sitting",
          strength_last_training: "gt12m",
          inactive_3m: true,
          days_per_week: 4,
        },
        {
          run_level: "beginner",
          run_gap: "gt12m",
          longest_run_4w_min: null,
          base_minutes_per_week: null,
        },
      ),
    );
    expect(t.runs.every((r) => r.run_type === "run_walk")).toBe(true);
    expect(t.cardio.some((c) => c.counts_as_hard)).toBe(false);
    expect(
      t.sessions.filter((s) => !s.supplementary).length,
    ).toBeGreaterThanOrEqual(2);
    expect(t.cardio_minutes_week?.target).toBe(90);
    expect(t.decisions.map((d) => d.reason_code)).toContain("daily_sitting");
  });

  test("B34 health notice and age (P28)", () => {
    expect(plan(p0({ health_notice: null }))).toMatchObject({
      status: "needs_input",
      missing: ["person.health_notice"],
      days: [],
    });
    const minor = plan(p0({ age_years: 17 }));
    expect(minor.status).toBe("conflict");
    expect(minor.conflicts[0]!.code).toBe("age_below_minimum");
    expect(minor.days).toEqual([]);
    expect(plan(p0({ age_years: 18 })).status).toBe("ok");
  });

  test("B35 a missing required answer gives needs_input, a missing optional one an assumption", () => {
    expect(plan(p0({ session_minutes: 0 }))).toMatchObject({
      status: "needs_input",
      missing: ["training.session_minutes"],
    });
    // Two stages: an unknown strength level is asked, never assumed.
    const t = plan(p0({ strength_level: null }));
    expect(t.status).toBe("needs_input");
    expect(t.missing).toEqual(["training.strength_background"]);
    expect(t.assumptions).toEqual([]);
  });

  test("seven days and a race beyond the half marathon are conflicts", () => {
    const seven = plan(p0({ days_per_week: 7 }));
    expect(seven.conflicts[0]).toMatchObject({
      code: "no_rest_day",
      options: [{ days_per_week: 6 }],
    });
    const marathon = plan(withRun({}, { race_distance_km: 42.2 }));
    expect(marathon.conflicts[0]!.code).toBe("race_beyond_half_marathon");
  });
});

/* ---------------------------------------------------------------- determinism */

describe("determinism (P1, I-03, Festlegung Nr. 4)", () => {
  test("set fields in another order give the same JSON", () => {
    const a = withRun({
      training_days: [1, 3, 5, 6],
      equipment: ["dumbbells", "bench", "band"],
      protect_areas: ["knee", "shoulder"],
      focus_muscle_groups: ["back", "chest"],
      avoided_exercise_ids: ["deadlift", "back-squat"],
      environment: "home",
      modules: {
        strength: true,
        running: true,
        mobility: true,
        morning_routine: true,
        mobility_sessions: false,
      },
      mobility: {
        stiff_areas: ["hips", "neck"],
        morning_minutes: 10,
        morning_weekdays: [5, 1],
        sessions_per_week: null,
        sessions_minutes: null,
        placement: null,
      },
    });
    const b: PlannerProfile = {
      ...a,
      training_days: [6, 5, 3, 1],
      equipment: ["band", "bench", "dumbbells"],
      protect_areas: ["shoulder", "knee"],
      focus_muscle_groups: ["chest", "back"],
      avoided_exercise_ids: ["back-squat", "deadlift"],
      mobility: { ...a.mobility!, morning_weekdays: [1, 5] },
    };
    expect(JSON.stringify(plan(b))).toBe(JSON.stringify(plan(a)));
    expect(JSON.stringify(plan(a))).toBe(JSON.stringify(plan(a)));
  });

  test("the order of stiff_areas counts (priority of the mobility areas)", () => {
    const areas = (stiff: string[]) =>
      plan(
        p0({
          modules: {
            strength: true,
            running: false,
            mobility: true,
            morning_routine: true,
            mobility_sessions: false,
          },
          mobility: {
            stiff_areas: stiff,
            morning_minutes: 10,
            morning_weekdays: null,
            sessions_per_week: null,
            sessions_minutes: null,
            placement: null,
          },
        }),
      ).mobility.find((m) => m.kind === "morning")!.areas;
    expect(areas(["neck", "hips"]).slice(0, 2)).toEqual(["neck", "hips"]);
    expect(areas(["hips", "neck"]).slice(0, 2)).toEqual(["hips", "neck"]);
  });

  test("the template passes the contract schema", () => {
    expect(WeekTemplateSchema.safeParse(plan(B03())).success).toBe(true);
  });

  test("mobility sessions lie on rest days and never count as training days (R-F58-05, S6)", () => {
    const t = plan(
      p0({
        days_per_week: 3,
        modules: {
          strength: true,
          running: false,
          mobility: true,
          morning_routine: false,
          mobility_sessions: true,
        },
        mobility: {
          stiff_areas: ["hips"],
          morning_minutes: null,
          morning_weekdays: null,
          sessions_per_week: 2,
          sessions_minutes: 20,
          placement: "own_days",
        },
      }),
    );
    const sessions = t.mobility.filter((m) => m.kind === "session");
    expect(sessions).toHaveLength(2);
    for (const m of sessions) {
      expect(m.weekdays).toHaveLength(1);
      expect(t.days[m.weekdays[0]! - 1]!.kind).toBe("mobility_only");
    }
    expect(trainingDays(t)).toHaveLength(3);
  });
});

/* ---------------------------------------------------------------- property test */

const SEED = 20261203;
const pick = <T>(rng: () => number, values: readonly T[]): T =>
  values[Math.floor(rng() * values.length)]!;

function randomProfile(rng: () => number): PlannerProfile {
  const r = rng();
  const strength = r < 0.85;
  const running = r >= 0.4;
  const goals: PrimaryGoal[] = running
    ? [
        "muscle_gain",
        "strength",
        "fat_loss",
        "general_fitness",
        "endurance_running",
      ]
    : ["muscle_gain", "strength", "fat_loss", "general_fitness"];
  const primary = strength
    ? pick(rng, goals)
    : pick(rng, ["endurance_running", "general_fitness"] as PrimaryGoal[]);
  const days = pick(rng, [1, 2, 3, 3, 4, 4, 5, 5, 6, 6, 7]);
  const fixedRoll = rng();
  const fixed: IsoWeekday[] =
    fixedRoll < 0.5
      ? []
      : fixedRoll < 0.85
        ? ([1, 2, 3, 4, 5, 6, 7] as IsoWeekday[]).filter(() => rng() < 0.6)
        : ([1, 2, 3] as IsoWeekday[]);
  const raceRoll = rng();
  return p0({
    modules: {
      strength,
      running,
      mobility: false,
      morning_routine: false,
      mobility_sessions: false,
    },
    primary_goal: primary,
    secondary_goals:
      rng() < 0.3
        ? [
            pick(
              rng,
              goals.filter((g) => g !== primary),
            ),
          ]
        : [],
    strength_level: pick(rng, [
      "beginner",
      "intermediate",
      "advanced",
      null,
    ] as const),
    days_per_week: days,
    training_days: fixed.length > 0 ? fixed : null,
    session_minutes: pick(rng, [20, 30, 45, 60, 75, 90, 120]),
    environment: pick(rng, ["gym", "gym", "home", "outdoor", "mixed"] as const),
    equipment: rng() < 0.5 ? ["dumbbells", "bench"] : [],
    run_placement:
      running && strength
        ? pick(rng, [null, "split", "split", "combine", "extra"] as const)
        : null,
    protect_areas:
      rng() < 0.2
        ? [pick(rng, ["knee", "shoulder", "lower_back"] as const)]
        : [],
    job: pick(rng, ["sitting", "moving", "physical", "mixed", null] as const),
    run: running
      ? {
          ...RUN,
          goal:
            raceRoll < 0.55
              ? "fitness"
              : pick(rng, ["5k", "10k", "half_marathon"] as const),
          race_distance_km: raceRoll < 0.55 ? null : pick(rng, [5, 10, 21.1]),
          runs_per_week: rng() < 0.3 ? null : 1 + Math.floor(rng() * 6),
          long_run_weekday:
            rng() < 0.6
              ? null
              : (pick(rng, [1, 2, 3, 4, 5, 6, 7]) as IsoWeekday),
          long_run_minutes_max:
            rng() < 0.6 ? null : pick(rng, [45, 60, 75, 90, 120]),
          longest_run_4w_min: pick(rng, [null, 0, 15, 30, 45, 60, 90, 120]),
          base_minutes_per_week: pick(rng, [null, 60, 120, 200]),
          run_level: pick(rng, [
            "beginner",
            "intermediate",
            "advanced",
            null,
          ] as const),
          run_gap: pick(rng, [
            "none",
            "lt3m",
            "3to12m",
            "gt12m",
            null,
          ] as const),
        }
      : null,
  });
}

describe("property test (P2, P3, P4, P7, P10, P17, I-03)", () => {
  const CASES = 500;
  test(`${CASES} random valid profiles with fixed seeds`, () => {
    for (let i = 0; i < CASES; i++) {
      const seed = SEED + i * 7919;
      const profile = randomProfile(mulberry32(seed));
      const where = `case ${i}, seed ${seed}: ${JSON.stringify(profile)}`;
      const mode: PlannerMode = i % 3 === 0 ? "onboarding" : "rebuild";
      const t = plan(profile, mode);
      expect(JSON.stringify(plan(profile, mode)), where).toBe(
        JSON.stringify(t),
      );
      if (t.status === "needs_input") {
        // Unknown levels are asked (two stages); the placement only at onboarding.
        const asked = [
          "training.strength_background",
          "training.run.background",
          "training.run_placement",
        ];
        expect(t.missing.length, where).toBeGreaterThan(0);
        for (const m of t.missing) expect(asked, where).toContain(m);
        if (t.missing.includes("training.run_placement"))
          expect(mode, where).toBe("onboarding");
        continue;
      }
      if (t.status === "conflict") {
        for (const c of t.conflicts) {
          expect(PLAN_RULE_CODES_HARD as readonly string[], where).toContain(
            c.code,
          );
          expect(c.options_de.length, where).toBe(c.options.length);
        }
        continue;
      }
      const both = profile.modules.strength && profile.modules.running;
      // P17, I-04: rebuild without placement assumes split, never extra.
      if (both && profile.run_placement === null)
        expect(
          t.assumptions.map((a) => a.field),
          where,
        ).toContain("run_placement");
      const days = trainingDays(t);
      const extra = both && profile.run_placement === "extra";
      // P2: never more calendar days than asked (extra: at most 6).
      expect(days.length, where).toBeLessThanOrEqual(
        extra ? 6 : profile.days_per_week,
      );
      // P3: a rest day (the number of days is the user's, 22.12.2026).
      expect(restDays(t), where).toBeGreaterThanOrEqual(1);
      // P4: fixed days. Stresstest r2: with extra the fixed days are the
      // strength days; runs on their own days may lie besides them.
      if (profile.training_days)
        for (const d of extra
          ? t.sessions.map((s) => s.weekday).filter((d) => d !== null)
          : days)
          expect(profile.training_days, where).toContain(d);
      // P7 and every other pair the planner never builds.
      // Run-walk on neighbouring days only where nothing else is left.
      const free = profile.training_days === null && t.runs.length <= 3;
      expect(
        forbiddenPairs(t).filter((x) => free || !x.startsWith("run_walk@")),
        where,
      ).toEqual([]);
      // P10: hard units and heavy days with runs.
      if (t.runs.length > 0) {
        expect(hardUnits(t), where).toBeLessThanOrEqual(t.max_hard_units_week);
        expect(heavyDays(t).length, where).toBeLessThanOrEqual(
          t.heavy_days_max!,
        );
      }
      expect(
        t.runs.filter((r) => r.counts_as_hard).length,
        where,
      ).toBeLessThanOrEqual(t.max_hard_runs);
      // F99: at most five decisions of priority 1, texts within 140 characters.
      expect(
        t.decisions.filter((d) => d.priority === 1).length,
        where,
      ).toBeLessThanOrEqual(5);
      for (const d of t.decisions)
        expect(d.text_de.length, where).toBeLessThanOrEqual(140);
      expect(t.days, where).toHaveLength(7);
      expect(WeekTemplateSchema.safeParse(t).success, where).toBe(true);
    }
    // About 15 seconds on a small machine: 1,000 whole weeks.
  }, 60_000);
});
