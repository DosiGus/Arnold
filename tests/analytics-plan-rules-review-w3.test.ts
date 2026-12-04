/**
 * Regression tests of the rule findings of the Fable review W3 (ARN-WP
 * W3-09b, OR-73; GUTACHTEN-W3-teil-A A-1 … A-15, teil-B B-07, B-14, B-15).
 * One test per finding the check side fixes, built like the reviewer's
 * probes: invented profiles, the planner's own plan, one change.
 */
import { describe, expect, test } from "vitest";
import {
  QUANTITY_CODES,
  overrideValueOf,
} from "../src/analytics/plan-rules/overrides";
import { raceDaysOf } from "../src/analytics/plan-rules/rules-spacing";
import { TIME_RULES } from "../src/analytics/plan-rules/rules-time";
import { FREQUENCY_NOTICES } from "../src/analytics/plan-rules/rules-volume";
import { deriveRuleInput } from "../src/analytics/plan-rules/evaluate";
import type {
  IsoWeekday,
  PlannerProfile,
  PlannerState,
  PlanRuleCode,
  SessionTimeEstimate,
} from "../src/analytics/planner/types";
import { volumeGroupOf } from "../src/analytics/planner/set-count";
import { standardStateFor } from "../src/analytics/planner/week";
import { newTrackerDataset } from "../src/server/account/catalog";
import { buildPlanFromPicks } from "../src/server/plan/build-from-picks";
import { catalogForPlanner } from "../src/server/plan/planner-profile";
import { buildStoredScaffold } from "../src/server/plan/scaffold";
import { harness } from "./fixtures/arnold-plan";
import {
  MUTATORS,
  LEG_ROW,
  blocking,
  caseOf,
  cardioUnit,
  copy,
  ctx,
  evaluate,
  findingOf,
  has,
  overrideFor,
  swapTo,
  weekOf,
  type PlanCase,
} from "./analytics-plan-rules-fixtures";
import {
  MON,
  RUN_BEGINNER,
  addDays,
  p0,
  withRun,
} from "./analytics-week-planner-fixtures";
import {
  randomProfileOf,
  tryCase,
  v2Cases,
} from "./fixtures/plan-rules-v2-profiles";

const LEG_MUSCLES = ["quads", "hamstrings", "glutes"];

/** State "week 1": the plan starts on the Monday of the checked week. */
const week1 = (
  c: PlanCase,
  over: Partial<PlannerState> = {},
): PlannerState => ({
  ...standardStateFor(c.scaffold.template, MON),
  plan_start_date: MON,
  today_local: MON,
  leg_block_week: 1,
  ...over,
});

const looseCardio = (
  id: string,
  intensity: "easy" | "moderate" | "hard",
  minutes = 60,
) => ({ ...cardioUnit(id, 1, intensity, minutes), weekday: null });

const codes = (r: ReturnType<typeof evaluate>): PlanRuleCode[] =>
  blocking(r).map((f) => f.code);

/* ------------------------------------------------------------ A-1 */

describe("A-1: a unit without weekday counts cautiously as a training day of its own", () => {
  const c = caseOf(
    "a1-beginner",
    withRun(
      { strength_level: "beginner", days_per_week: 4, inactive_3m: false },
      { ...RUN_BEGINNER, runs_per_week: 2 },
    ),
  );
  const cc = { ...c, state: week1(c) };

  test("the planner's own plan passes (guard)", () => {
    expect(blocking(evaluate(cc, c.plan))).toEqual([]);
  });

  test("beginner week 1 with three cardio units without weekday: days, rest day and beginner days block", () => {
    const p = copy(c.plan);
    for (let i = 0; i < 3; i++)
      p.cardio.push(looseCardio(`free${i}`, "moderate"));
    const r = evaluate(cc, p);
    expect(codes(r)).toEqual(
      expect.arrayContaining([
        "days_total_exceeded",
        "no_rest_day",
        "beginner_days_exceeded",
      ]),
    );
    expect(findingOf(r, "days_total_exceeded")?.data.unplaced).toBe(3);
  });

  test("fixed days: units without weekday fill the free fixed days first, the rest violates them", () => {
    const f = caseOf(
      "a1-fixed",
      p0({ days_per_week: 3, training_days: [1, 3, 5] }),
    );
    const p = copy(f.plan);
    p.cardio.push(looseCardio("x0", "easy", 30));
    const one = evaluate(f, p);
    expect(has(one, "fixed_day_violated")).toBe(true);
    expect(findingOf(one, "fixed_day_violated")?.data.weekday).toBeNull();
    // With a free fixed day the unit fits there: no violation.
    const g = caseOf(
      "a1-fixed-free",
      p0({ days_per_week: 3, training_days: [1, 3, 5, 6] }),
    );
    const q = copy(g.plan);
    q.cardio.push(looseCardio("x0", "easy", 30));
    expect(has(evaluate(g, q), "fixed_day_violated")).toBe(false);
  });

  test("a run after a session without weekday is part of that session, not a day of its own", () => {
    const k = caseOf(
      "a1-combine",
      withRun(
        { days_per_week: 3, run_placement: "combine" },
        { runs_per_week: 2 },
      ),
    );
    const p = copy(k.plan);
    const run = p.runs.find((r) => r.placement === "after_strength")!;
    p.sessions.find((s) => s.session_id === run.after_session_id)!.weekday =
      null;
    run.weekday = null;
    const r = evaluate(k, p);
    expect(has(r, "days_total_exceeded")).toBe(false);
  });

  test("distances: a tempo run without weekday breaks the distance to heavy legs; one inside a heavy session without weekday too", () => {
    const k = caseOf(
      "a1-dist",
      withRun({ days_per_week: 4 }, { runs_per_week: 2 }),
    );
    const p = copy(k.plan);
    const r = p.runs.find((x) => !x.is_race)!;
    r.run_type = "tempo";
    r.weekday = null;
    const result = evaluate(k, p);
    const after = result.findings.filter(
      (f) => f.code === "hard_run_after_heavy_legs",
    );
    expect(after.length).toBeGreaterThan(0);
    for (const f of after) expect(f.data.unplaced).toBe(true);

    // A run after a heavy session, both without weekday.
    const q = copy(k.plan);
    const host = q.sessions[0]!;
    const last = host.items.at(-1)!;
    swapTo(last, LEG_ROW);
    last.sets = 8;
    last.target_rir = 1;
    const inside = q.runs.find((x) => !x.is_race)!;
    inside.run_type = "base";
    inside.placement = "after_strength";
    inside.after_session_id = host.session_id;
    inside.weekday = null;
    host.weekday = null;
    expect(has(evaluate(k, q), "run_inside_heavy_leg_session")).toBe(true);
  });
});

/* ------------------------------------------------------------ A-2 */

describe("A-2: a run after strength follows the day of its session", () => {
  const c = caseOf(
    "a2",
    withRun(
      { days_per_week: 3, run_placement: "combine" },
      { runs_per_week: 2 },
    ),
  );
  const free = (p: PlanCase["plan"]): IsoWeekday =>
    ([1, 2, 3, 4, 5, 6, 7] as const).find(
      (d) =>
        !p.sessions.some((s) => s.weekday === d) &&
        !p.runs.some((r) => r.weekday === d),
    )!;

  test("moving a heavy combined session keeps the run inside it and adds no day", () => {
    const p = copy(c.plan);
    const run = p.runs.find((r) => r.placement === "after_strength")!;
    const s = p.sessions.find((x) => x.session_id === run.after_session_id)!;
    const last = s.items.at(-1)!;
    swapTo(last, LEG_ROW);
    last.sets = 8;
    last.target_rir = 1;
    const day = free(p);
    s.weekday = day;
    const r = evaluate(c, p);
    expect(has(r, "days_total_exceeded")).toBe(false);
    expect(findingOf(r, "run_inside_heavy_leg_session")?.scope).toEqual({
      run_session_id: run.session_id,
      weekday: day,
    });
  });

  test("moving a session with a tempo run after it keeps hard_run_in_combine", () => {
    const p = copy(c.plan);
    const run = p.runs.find((r) => r.placement === "after_strength")!;
    run.run_type = "tempo";
    p.sessions.find((x) => x.session_id === run.after_session_id)!.weekday =
      free(p);
    const r = evaluate(c, p);
    expect(has(r, "hard_run_in_combine")).toBe(true);
    expect(has(r, "days_total_exceeded")).toBe(false);
  });
});

/* ------------------------------------------------------------ A-3 */

describe("A-3: the race of the checked week enters the distances", () => {
  const raceDate = addDays(MON, 6); // Sunday of the checked week
  const c = caseOf(
    "a3",
    withRun(
      { days_per_week: 5, primary_goal: "endurance_running" },
      {
        goal: "10k",
        race_date: raceDate,
        race_distance_km: 10,
        runs_per_week: 3,
      },
    ),
  );
  const state: PlannerState = {
    ...week1(c),
    plan_start_date: addDays(MON, -70),
    days_to_race: 6,
    completed: { strength: 20, runs: 30, mobility: 0 },
    leg_block_week: 10,
  };
  const cc = { ...c, state };

  test("the week holds the race; the planner's own plan passes in the race week (no wrap to Monday)", () => {
    expect(
      weekOf(c.scaffold, state).days.find((d) => d.weekday === 7)?.runs[0]
        ?.is_race,
    ).toBe(true);
    expect(blocking(evaluate(cc, c.plan))).toEqual([]);
  });

  test("a tempo run on Saturday is too close to the Sunday race (G-13)", () => {
    const p = copy(c.plan);
    const easy = p.runs.find((x) => x.run_type === "base")!;
    easy.run_type = "tempo";
    easy.weekday = 6;
    easy.minutes = 40;
    p.runs.find((x) => x.run_type === "intervals")!.run_type = "base";
    const f = blocking(evaluate(cc, p)).find(
      (x) => x.code === "hard_runs_too_close",
    );
    expect(f?.scope).toEqual({ run_session_id: easy.session_id, weekday: 6 });
  });

  test("heavy legs the day before the race give the race hints", () => {
    const p = copy(c.plan);
    const s = p.sessions[1]!;
    const last = s.items.at(-1)!;
    swapTo(last, LEG_ROW);
    last.sets = 8;
    last.target_rir = 1;
    last.slot_id = null;
    last.plan_item_id = "new";
    s.weekday = 6;
    const r = evaluate(cc, p);
    expect(has(r, "race_after_heavy_legs")).toBe(true);
    expect(has(r, "strength_day_before_race")).toBe(true);
  });

  test("analysis mode: the race comes from the profile and the state", () => {
    expect(
      raceDaysOf({ week: null, profile: c.profile, context: ctx(state) }),
    ).toEqual([{ weekday: 7, minutes: null }]);
    expect(
      raceDaysOf({
        week: null,
        profile: c.profile,
        context: ctx({ ...state, days_to_race: 9 }),
      }),
    ).toEqual([]);
    expect(
      raceDaysOf({ week: null, profile: c.profile, context: ctx() }),
    ).toEqual([]);
  });

  test("known residual (OR-78): a race on Monday of the next week is not seen from Sunday's heavy legs", () => {
    // The check knows only the race of the checked week; a race the day
    // after the week ends is the next week's check.
    const monday = addDays(MON, 7);
    const k = caseOf(
      "a3-next",
      withRun(
        { days_per_week: 5, primary_goal: "endurance_running" },
        {
          goal: "10k",
          race_date: monday,
          race_distance_km: 10,
          runs_per_week: 3,
        },
      ),
    );
    const st: PlannerState = { ...state, days_to_race: 7 };
    expect(
      weekOf(k.scaffold, st).days.some((d) => d.runs.some((r) => r.is_race)),
    ).toBe(false);
    const p = copy(k.plan);
    const s = p.sessions[1]!;
    const last = s.items.at(-1)!;
    swapTo(last, LEG_ROW);
    last.sets = 8;
    last.target_rir = 1;
    last.slot_id = null;
    last.plan_item_id = "new";
    s.weekday = 7;
    const r = evaluate({ ...k, state: st }, p);
    expect(has(r, "race_after_heavy_legs")).toBe(false);
    expect(has(r, "strength_day_before_race")).toBe(false);
  });
});

/* ------------------------------------------------------------ A-4 */

describe("A-4: the main lift is the position on the main slot", () => {
  test("a main lift removed and added again (role null, no slot_id) is still checked", () => {
    const c = caseOf("a4", p0({ primary_goal: "strength", days_per_week: 3 }));
    const p = copy(c.plan);
    const s = p.sessions[0]!;
    const main = s.items.find((i) => i.role === "main")!;
    main.exercise_order = 99;
    main.target_rir = 0;
    main.superset_group = 7;
    s.items.at(-1)!.superset_group = 7;
    main.role = null;
    main.slot_id = null;
    main.plan_item_id = "re-added";
    const r = evaluate(c, p);
    expect(codes(r)).toEqual(
      expect.arrayContaining([
        "main_not_first",
        "main_in_superset",
        "rir_zero_main_lift",
      ]),
    );
  });
});

/* ------------------------------------------------------------ A-6 */

describe("A-6: leg load against the day of the checked week (F6-03)", () => {
  test("a strength beginner in week 1 who makes one day heavy is caught", () => {
    const c = caseOf(
      "a6",
      withRun(
        { strength_level: "beginner", days_per_week: 4 },
        { runs_per_week: 2 },
      ),
    );
    const cc = { ...c, state: week1(c) };
    expect(blocking(evaluate(cc, c.plan))).toEqual([]);
    const p = copy(c.plan);
    for (const i of p.sessions[0]!.items)
      if (i.primary_muscles.some((m) => LEG_MUSCLES.includes(m)))
        i.target_rir = 1;
    const f = blocking(evaluate(cc, p)).find(
      (x) => x.code === "leg_load_above_skeleton",
    );
    expect(f?.scope.weekday).toBe(p.sessions[0]!.weekday);
    expect(f?.data.allowed).toBe("light");
  });
});

/* ------------------------------------------------------------ A-9 */

describe("A-9: a moved hard run is an own change in a lock week", () => {
  test("re-entry week: the fartlek only moved to another day stays locked", () => {
    const c = caseOf("a9", withRun({ days_per_week: 5 }, { runs_per_week: 3 }));
    const cc = {
      ...c,
      state: week1(c, {
        run_gap_days: 20,
        plan_start_date: "2026-09-07",
        completed: { strength: 30, runs: 20, mobility: 0 },
        leg_block_week: null,
      }),
    };
    expect(blocking(evaluate(cc, c.plan))).toEqual([]);
    const hard = c.plan.runs.find((r) =>
      ["fartlek", "tempo", "intervals"].includes(r.run_type),
    )!;
    const p = copy(c.plan);
    const moved = p.runs.find((r) => r.session_id === hard.session_id)!;
    moved.weekday = (((hard.weekday ?? 1) % 7) + 1) as IsoWeekday;
    const f = findingOf(evaluate(cc, p), "hard_run_forbidden");
    expect(f?.data.reason).toBe("reentry");
  });
});

/* ------------------------------------------------------------ A-7, A-11, B-14, B-15 */

describe("A-7, A-11, B-14, B-15: overrides with a quantity hold only up to their value", () => {
  test("weekly sets: an override for the sets of the finding does not cover more", () => {
    const c = caseOf("a7", p0({ days_per_week: 4 }));
    const p = copy(c.plan);
    for (const s of p.sessions)
      for (const i of s.items)
        if (i.primary_muscles.includes("chest")) i.sets = 12;
    const open = evaluate(c, p);
    const chest = blocking(open).find(
      (f) =>
        f.code === "weekly_sets_out_of_tolerance" &&
        f.scope.muscle_group === "chest",
    )!;
    const overrides = blocking(open)
      .filter((f) => f.class === "overridable")
      .map(overrideFor);
    expect(evaluate(c, p, { overrides }).passes).toBe(true);
    // Without value the same override covers nothing (fail closed).
    const bare = overrides.map(({ value: _value, ...o }) => o);
    expect(
      findingOf(
        evaluate(c, p, { overrides: bare }),
        "weekly_sets_out_of_tolerance",
      )?.status,
    ).toBe("open");
    // More sets than accepted: open again.
    const more = copy(p);
    for (const s of more.sessions)
      for (const i of s.items)
        if (i.primary_muscles.includes("chest")) i.sets = 14;
    const again = evaluate(c, more, { overrides });
    expect(
      again.findings.find(
        (f) =>
          f.code === "weekly_sets_out_of_tolerance" &&
          f.scope.muscle_group === "chest",
      )?.status,
    ).toBe("open");
    expect(chest.data.sets).toBe(overrideValueOf(chest));
  });

  test("every finding of a code with a quantity carries its number (the server's value)", () => {
    const seen = new Set<PlanRuleCode>();
    for (const c of v2Cases())
      for (const code of Object.keys(QUANTITY_CODES) as PlanRuleCode[]) {
        const mutate = MUTATORS[code as keyof typeof MUTATORS];
        const edit = mutate?.(c);
        if (edit == null) continue;
        const r = evaluate(
          {
            ...c,
            profile: edit.profile ?? c.profile,
            scaffold: edit.scaffold ?? c.scaffold,
          },
          edit.plan,
        );
        for (const f of r.findings.filter((x) => x.code === code)) {
          expect(overrideValueOf(f), `${c.id} ${code}`).not.toBeNull();
          seen.add(code);
        }
      }
    expect([...seen].sort()).toEqual(Object.keys(QUANTITY_CODES).sort());
  });
});

/* ------------------------------------------------------------ B-07 */

describe("B-07: focus_not_emphasised with the planner's focus_bonus_halved", () => {
  // x-3780 of the review (invented): beginner, 29 minutes, focus glutes,
  // back, arms; built and checked through the server path like the probe.
  const profile: PlannerProfile = withRun(
    {
      primary_goal: "general_fitness",
      strength_level: "beginner",
      strength_last_training: "current",
      days_per_week: 4,
      session_minutes: 29,
      run_placement: "combine",
      environment: "gym",
      focus_muscle_groups: ["glutes", "back", "arms"],
      preferred_exercise_ids: [
        "back-extension-machine",
        "side-plank",
        "kettlebell-overhead-carry",
      ],
      protect_areas: ["neck"],
      job: "physical",
      age_years: 66,
      supersets_allowed: false,
    },
    {
      goal: "10k",
      runs_per_week: 2,
      base_minutes_per_week: 200,
      run_level: "advanced",
    },
  );
  const NOW = "2026-12-07T09:00:00Z";
  const dataset = newTrackerDataset("arnold-plan-fixture-tracker");
  const catalog = catalogForPlanner(dataset);

  async function findingsOf(notices: "keep" | "drop") {
    const built = buildStoredScaffold({
      profile,
      mode: "onboarding",
      catalog,
      plan_start_local: NOW.slice(0, 10),
      now: new Date(NOW),
    });
    if (built.status !== "ok") throw new Error(built.status);
    const scaffold = copy(built.scaffold);
    if (notices === "drop")
      scaffold.template.notices = scaffold.template.notices.filter(
        (n) => n.code !== "focus_bonus_halved",
      );
    expect(
      built.scaffold.template.notices.some(
        (n) => n.code === "focus_bonus_halved",
      ),
    ).toBe(true);
    const h = harness("empty", { dataset, planner: "v2", now: NOW });
    const response = await h.plans.createFromScaffold({
      request_id: `rq-b07-${notices}`,
      scaffold,
      built: buildPlanFromPicks(scaffold, [], catalog),
      overrides: [],
      origin: "ai_proposal",
      name: "Plan",
      dry_run: true,
    });
    expect(response.ok).toBe(true);
    return (response.result?.validation?.findings ?? []).filter(
      (f) => f.code === "focus_not_emphasised" && f.status === "open",
    );
  }

  test("with focus_bonus_halved a focus group cut below the planner's sets keeps the finding", () => {
    const c = caseOf("b07-cut", profile);
    expect(
      c.scaffold.template.notices.some((n) => n.code === "focus_bonus_halved"),
    ).toBe(true);
    expect(has(evaluate(c, c.plan), "focus_not_emphasised")).toBe(false);
    const cut = copy(c.plan);
    for (const s of cut.sessions)
      for (const i of s.items)
        if (i.primary_muscles.some((m) => LEG_MUSCLES.includes(m))) i.sets = 1;
    const f = blocking(evaluate(c, cut)).find(
      (x) => x.code === "focus_not_emphasised",
    );
    expect(f?.status).toBe("open");
  });

  test("Arnold's own plan passes; the notice is what lifts the planner's shortfall", async () => {
    expect(await findingsOf("keep")).toEqual([]);
    expect((await findingsOf("drop")).map((f) => f.scope)).toEqual([
      { muscle_group: "legs" },
    ]);
  });
});

/* ------------------------------------------------------------ beginner_group_frequency_low */

describe("OR-73: beginner_group_frequency_low with the planner's notice (OR-69 pattern)", () => {
  // A residual of the round trip: the planner cannot train a group twice.
  // Since W3-09c the planner notes it itself; the case is taken without
  // that notice, so the test adds it back on its own.
  const residual = (() => {
    for (let i = 0; i < 1000; i++) {
      const planned = tryCase(`free-${i}`, randomProfileOf("free", i));
      if (planned === null) continue;
      const scaffold = copy(planned.scaffold);
      scaffold.template.notices = scaffold.template.notices.filter(
        (n) => !FREQUENCY_NOTICES.includes(n.code),
      );
      const c = { ...planned, scaffold };
      // A group the planner trains once (so a user can fall below it).
      const f = blocking(evaluate(c, c.plan)).find(
        (x) => x.code === "beginner_group_frequency_low" && x.data.value === 1,
      );
      if (f !== undefined) return { c, group: f.scope.muscle_group! };
    }
    throw new Error("no residual case");
  })();

  const lowFor = (r: ReturnType<typeof evaluate>, group: string) =>
    r.findings.some(
      (f) =>
        f.code === "beginner_group_frequency_low" &&
        f.scope.muscle_group === group,
    );

  test("with the notice for the group and the planner's frequency: no finding; below it the finding stays", () => {
    const { c, group } = residual;
    // Without the notice: the known residual (guard).
    expect(lowFor(evaluate(c, c.plan), group)).toBe(true);
    const scaffold = copy(c.scaffold);
    (scaffold.template.notices as Array<{ code: string; data: object }>).push({
      code: FREQUENCY_NOTICES[0]!,
      data: { group },
    });
    expect(lowFor(evaluate({ ...c, scaffold }, c.plan), group)).toBe(false);
    // The user drops every position of the group: below the planner's level.
    const legSplit = c.scaffold.template.leg_split;
    const cut = copy(c.plan);
    for (const s of cut.sessions)
      s.items = s.items.filter(
        (i) =>
          !i.primary_muscles.some((m) => volumeGroupOf(m, legSplit) === group),
      );
    expect(JSON.stringify(cut)).not.toBe(JSON.stringify(c.plan));
    expect(lowFor(evaluate({ ...c, scaffold }, cut), group)).toBe(true);
  });
});

/* ------------------------------------------------------------ OR-71 rounding */

describe("OR-71: rules-time rounds minutes after settling the ratio noise", () => {
  test("38 minutes at a 21-minute budget are 38, not 39", () => {
    const c = caseOf("time", p0({ session_minutes: 21, days_per_week: 3 }));
    const input = deriveRuleInput(c.plan, c.scaffold, c.profile, ctx());
    const id = c.plan.sessions[0]!.session_id;
    const ratio = Math.round((38 / 21) * 1e9) / 1e9;
    const estimate: SessionTimeEstimate = {
      ...input.session_minutes[id]!,
      budget_ratio: ratio,
      parts: { ...input.session_minutes[id]!.parts, combine_run: 0 },
    };
    const template = c.scaffold.template.sessions.find(
      (s) => `sess-${s.session_key}` === id,
    )!;
    const found = TIME_RULES.flatMap((rule) =>
      rule.check({
        ...input,
        scaffold: {
          ...c.scaffold,
          template: {
            ...c.scaffold.template,
            sessions: c.scaffold.template.sessions.map((s) =>
              s === template ? { ...s, budget_min: 21 } : s,
            ),
          },
        },
        session_minutes: { ...input.session_minutes, [id]: estimate },
      }),
    ).find((f) => f.scope.session_id === id);
    expect(found?.data.minutes).toBe(38);
  });
});
