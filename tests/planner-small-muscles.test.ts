/**
 * Stress test with 2,000 invented users (27.12.2026): no small muscle stays
 * without an exercise of its own while the day takes one, a chosen one gets a
 * few more, and no other muscle pays for it. Invented values only.
 */
import { describe, expect, test } from "vitest";
import {
  EXERCISES_PER_SESSION_MAX,
  TIME_PLANNER_MAX_FOR_MINIMUM,
} from "../src/analytics/planner/constants";
import { traitsOf } from "../src/analytics/planner/exercise-traits";
import { focusGainOf } from "../src/analytics/planner/focus-gain";
import { planLimitsOf } from "../src/analytics/planner/plan-limits";
import { planTemplate } from "../src/analytics/planner/template";
import {
  balanceMovesFor,
  openSmallNeeds,
  smallMovesFor,
  type BalanceSession,
  type BalanceSlot,
} from "../src/analytics/planner/template-balance";
import type {
  PlannerExercise,
  PlannerProfile,
  WeekTemplate,
} from "../src/analytics/planner/types";
import { returnWeekMinutes } from "../src/server/run/week";
import { CATALOG, p0, RUN, withRun } from "./analytics-week-planner-fixtures";

const byId = new Map(CATALOG.map((e) => [e.exercise_id, e]));

type Small = "side" | "rear" | "biceps" | "triceps" | "calves" | "core";
const trains = (e: PlannerExercise, what: Small | "hamstrings"): boolean => {
  const t = traitsOf(e);
  if (what === "side" || what === "rear") return t.delt_head === what;
  if (what === "core") return t.core_type !== null;
  return e.primary_muscles.includes(what);
};
const planned = (over: Partial<PlannerProfile>) => {
  const t = planTemplate(p0(over), "onboarding", CATALOG);
  expect(t.status).toBe("ok");
  return t;
};
const setsOf = (t: WeekTemplate, what: Small | "hamstrings"): number =>
  t.sessions
    .flatMap((s) => s.slots)
    .reduce((n, x) => {
      const e = byId.get(x.representative_id ?? "");
      return e && trains(e, what) ? n + x.sets_target : n;
    }, 0);

const slot = (slot_id: string, over: Partial<BalanceSlot>): BalanceSlot => ({
  slot_id,
  sets: 2,
  role: "accessory",
  kind: null,
  hamstrings: false,
  glutesOnly: false,
  ...over,
});

describe("what a small muscle still needs", () => {
  const week: BalanceSession[] = [
    { session_key: "s1", ratio: 0.9, slots: [slot("a", { kind: "biceps" })] },
    {
      session_key: "s2",
      ratio: 0.8,
      slots: [
        slot("b", { kind: "biceps", sets: 0 }),
        slot("c", { kind: "calves", sets: 0 }),
      ],
    },
  ];
  const profile = (over: Partial<PlannerProfile> = {}) =>
    p0({ session_minutes: 60, ...over });

  test("the chosen one comes first and asks for more", () => {
    const needs = openSmallNeeds(
      week,
      profile({ focus_muscle_groups: ["calves"] }),
      3,
    );
    expect(needs[0]).toEqual({ kind: "calves", sets: 4 });
    expect(needs.map((n) => n.kind)).not.toContain("biceps");
  });

  test("two short days ask only for what was chosen", () => {
    expect(openSmallNeeds(week, profile({ session_minutes: 45 }), 2)).toEqual(
      [],
    );
  });

  test("the day without it comes first; no other place gives a set", () => {
    expect(smallMovesFor({ kind: "biceps", sets: 4 }, week)).toEqual([
      { slot_id: "b", sets: { b: 2 } },
      { slot_id: "a", sets: { a: 3 } },
    ]);
  });
});

describe("the moves of the balance step (Kevin 27.12.2026: nobody gives)", () => {
  const week: BalanceSession[] = [
    {
      session_key: "s1",
      ratio: 1,
      slots: [
        slot("press", { sets: 4, role: "main", kind: "chest" }),
        slot("side", { kind: "delt:side", sets: 0 }),
        slot("curl", { kind: "biceps", sets: 0 }),
      ],
    },
  ];
  const needs = [
    { kind: "delt:side", sets: 4 },
    { kind: "biceps", sets: 2 },
  ] as const;

  test("free time, then in turn, then two missing muscles in turn", () => {
    expect(balanceMovesFor(needs[0], needs, week)).toEqual([
      { slot_id: "side", sets: { side: 2 }, in_turn: [] },
      { slot_id: "side", sets: { side: 2 }, in_turn: ["side"] },
      {
        slot_id: "side",
        sets: { side: 2, curl: 2 },
        in_turn: ["side", "curl"],
      },
    ]);
  });
});

describe("the finished week in the gym", () => {
  const weeks = [3, 4].flatMap((days_per_week) =>
    [60, 75].flatMap((session_minutes) =>
      (["muscle_gain", "strength"] as const).map(
        (primary_goal) =>
          ({
            days_per_week,
            session_minutes,
            primary_goal,
            strength_level: "advanced",
          }) as Partial<PlannerProfile>,
      ),
    ),
  );

  test("from three days and an hour on every small muscle has its own work", () => {
    for (const over of weeks) {
      const t = planned(over);
      for (const what of [
        "side",
        "rear",
        "biceps",
        "triceps",
        "calves",
        "hamstrings",
      ] as const)
        expect(
          setsOf(t, what),
          `${what} ${JSON.stringify(over)}`,
        ).toBeGreaterThan(0);
    }
  });

  test("the day stays doable: time, number of exercises, pairs without a shared muscle", () => {
    for (const over of weeks)
      for (const s of planned(over).sessions) {
        expect(s.planned_min!).toBeLessThanOrEqual(
          s.budget_min * TIME_PLANNER_MAX_FOR_MINIMUM,
        );
        expect(s.slots.length).toBeLessThanOrEqual(EXERCISES_PER_SESSION_MAX);
        for (const pair of s.superset_pairs) {
          const [a, b] = pair.map((id) =>
            byId.get(
              s.slots.find((x) => x.slot_id === id)?.representative_id ?? "",
            )!,
          );
          expect(
            a!.primary_muscles.filter((m) => b!.primary_muscles.includes(m)),
          ).toEqual([]);
        }
      }
  });

  test("no group has fewer sets than without the balance step", () => {
    const groupSets = (t: WeekTemplate) => {
      const out = new Map<string, number>();
      for (const x of t.sessions.flatMap((s) => s.slots)) {
        const e = byId.get(x.representative_id ?? "");
        for (const m of e?.primary_muscles ?? [])
          out.set(m, (out.get(m) ?? 0) + x.sets_target);
      }
      return out;
    };
    for (const days_per_week of [2, 3, 4])
      for (const session_minutes of [45, 60, 75]) {
        const over = {
          days_per_week,
          session_minutes,
          strength_level: "advanced",
          primary_goal: "muscle_gain",
        } as const;
        const without = groupSets(
          planTemplate(p0(over), "onboarding", CATALOG, { balance: false }),
        );
        const having = groupSets(planned(over));
        for (const [muscle, sets] of without)
          expect(
            having.get(muscle) ?? 0,
            `${muscle}, ${days_per_week} days, ${session_minutes} min`,
          ).toBeGreaterThanOrEqual(sets);
      }
  });

  test("chosen calves and core get at least four sets of their own", () => {
    const t = planned({
      days_per_week: 3,
      session_minutes: 60,
      strength_level: "advanced",
      primary_goal: "muscle_gain",
      focus_muscle_groups: ["calves", "core"],
    });
    expect(setsOf(t, "calves")).toBeGreaterThanOrEqual(4);
    expect(setsOf(t, "core")).toBeGreaterThanOrEqual(4);
  });

  test("a focus on the back of the legs gives them more than without", () => {
    const over = {
      days_per_week: 3,
      session_minutes: 60,
      strength_level: "advanced",
      primary_goal: "muscle_gain",
    } as const;
    expect(
      setsOf(
        planned({ ...over, focus_muscle_groups: ["legs_back"] }),
        "hamstrings",
      ),
    ).toBeGreaterThan(setsOf(planned(over), "hamstrings"));
  });
});

describe("what the card says", () => {
  test("a chosen part without any exercise is never said to get more sets", () => {
    const profile = p0({
      focus_muscle_groups: ["back"],
      focus_detail: ["back_width"],
    });
    const row = CATALOG.find(
      (e) =>
        traitsOf(e).pattern === "pull_horizontal" &&
        !e.primary_muscles.includes("lats"),
    )!;
    const pull = CATALOG.find((e) => traitsOf(e).pattern === "pull_vertical")!;
    const gain = (id: string) =>
      focusGainOf(profile, "onboarding", CATALOG, [
        { exercise_id: id, sets: 99 },
      ]);
    expect(gain(row.exercise_id)).toEqual([]);
    expect(gain(pull.exercise_id)).toEqual(["back"]);
  });

  const run = (minutes: number, order: number) => ({
    session_id: `r${order}`,
    session_order: order,
    session_name: "Lauf",
    run_type: "base" as const,
    template: { level: 0, minutes: [minutes, minutes] as [number, number] },
    preferred_weekday: (order * 2) as 2 | 4 | 6,
  });
  const runs = [run(25, 1), run(25, 2), run(33, 3)];

  test("the first week after a break is shorter, and the card says so", () => {
    const back = {
      ...RUN,
      run_gap: "3to12m" as const,
      base_minutes_per_week: null,
    };
    const first = returnWeekMinutes(back, runs, "2026-12-28", "running");
    expect(first).toBe(60);
    // Someone who kept running starts with the plan's own week.
    expect(
      returnWeekMinutes(
        { ...back, run_gap: "none" },
        runs,
        "2026-12-28",
        "running",
      ),
    ).toBeNull();
    // A plan that is short already needs no word on it.
    expect(
      returnWeekMinutes(
        back,
        [run(25, 1), run(25, 2)],
        "2026-12-28",
        "running",
      ),
    ).toBeNull();

    const profile = withRun({}, { runs_per_week: 3 });
    const template = planTemplate(profile, "onboarding", CATALOG);
    const facts = {
      runs: 3,
      run_weekdays: new Set([2, 4, 6] as const),
      strength_sessions: 3,
      patterns: new Set<never>(),
      exercise_ids: new Set<string>(),
    };
    const said = (extra: object) =>
      planLimitsOf(
        template,
        profile,
        { ...facts, ...extra },
        () => null,
      ).join();
    expect(said({ return_week_min: first! })).toContain(
      "In der ersten Woche läufst du zusammen etwa 60 Minuten",
    );
    expect(said({})).not.toContain("Laufpause");
  });
});
