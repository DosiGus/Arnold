/**
 * A hip thrust trains the glutes and does not stand in for the hamstrings
 * (Kevin 27.12.2026). Invented values only.
 */
import { describe, expect, test } from "vitest";
import {
  hamstringMovesFor,
  hamstringSets,
  type BalanceSession,
  type BalanceSlot,
} from "../src/analytics/planner/template-balance";
import { planTemplate } from "../src/analytics/planner/template";
import type { PlannerProfile } from "../src/analytics/planner/types";
import { CATALOG, p0, RUN } from "./analytics-week-planner-fixtures";

const byId = new Map(CATALOG.map((e) => [e.exercise_id, e]));

const slot = (slot_id: string, over: Partial<BalanceSlot>): BalanceSlot => ({
  slot_id,
  sets: 3,
  role: "accessory",
  kind: null,
  credits: {},
  focus: false,
  keep: false,
  twin: false,
  hamstrings: false,
  glutesOnly: false,
  ...over,
});
const day = (...slots: BalanceSlot[]): BalanceSession[] => [
  { session_key: "s1", ratio: 0.9, slots },
];

describe("the moves for the hamstrings", () => {
  const curl = slot("curl", { hamstrings: true, sets: 2 });
  const thrust = slot("thrust", { glutesOnly: true });

  test("a hip thrust is no hamstring set; free time comes before a trade", () => {
    const week = day(curl, thrust, slot("press", {}));
    expect(hamstringSets(week)).toBe(2);
    expect(hamstringMovesFor(week).map((m) => m.sets)).toEqual([
      { curl: 3 },
      { curl: 3, thrust: 2 },
    ]);
  });

  test("a focus on the glutes gives nothing", () => {
    const week = day(curl, { ...thrust, focus: true });
    expect(hamstringMovesFor(week).map((m) => m.sets)).toEqual([{ curl: 3 }]);
  });

  test("a place that has to stay never drops below two sets", () => {
    const week = day(curl, { ...thrust, sets: 2, keep: true });
    expect(hamstringMovesFor(week).map((m) => m.sets)).toEqual([{ curl: 3 }]);
  });
});

/** Sets of the finished week by primary muscle. */
const setsOf = (over: Partial<PlannerProfile>, muscle: string): number => {
  const t = planTemplate(p0(over), "onboarding", CATALOG);
  expect(t.status).toBe("ok");
  return t.sessions
    .flatMap((s) => s.slots)
    .filter((x) =>
      byId.get(x.representative_id ?? "")?.primary_muscles.includes(muscle),
    )
    .reduce((n, x) => n + x.sets_target, 0);
};
const withRuns = (
  strengthDays: number,
  over: Partial<PlannerProfile>,
): Partial<PlannerProfile> =>
  ({
    primary_goal: "muscle_gain",
    days_per_week: strengthDays,
    days_total: strengthDays + 2,
    modules: {
      strength: true,
      running: true,
      mobility: false,
      morning_routine: false,
      mobility_sessions: false,
    },
    run_placement: "extra",
    runs_with_strength: 0,
    run: { ...RUN, runs_per_week: 2 },
    priority_override: "strength",
    ...over,
  }) as Partial<PlannerProfile>;

describe("the finished week", () => {
  test("strength only from an hour on: six sets", () => {
    for (const days_per_week of [2, 3, 4])
      for (const session_minutes of [60, 90])
        expect(
          setsOf(
            {
              days_per_week,
              session_minutes,
              strength_level: "advanced",
              primary_goal: "muscle_gain",
            },
            "hamstrings",
          ),
          `${days_per_week} days, ${session_minutes} min`,
        ).toBeGreaterThanOrEqual(6);
  });

  test("with runs from an hour on: four sets", () => {
    for (const days of [2, 3, 4])
      for (const strength_level of ["beginner", "advanced"] as const)
        for (const session_minutes of [60, 75, 90])
          for (const variation_seed of ["a", "b"])
            expect(
              setsOf(
                withRuns(days, {
                  strength_level,
                  session_minutes,
                  variation_seed,
                }),
                "hamstrings",
              ),
              [days, strength_level, session_minutes, variation_seed].join(),
            ).toBeGreaterThanOrEqual(4);
  });

  test("a focus on the glutes with runs never leaves the hamstrings empty", () => {
    for (const days of [2, 3])
      for (const strength_level of ["beginner", "advanced"] as const)
        for (const session_minutes of [45, 60, 75, 90])
          for (const variation_seed of ["a", "b"]) {
            const over = withRuns(days, {
              strength_level,
              session_minutes,
              variation_seed,
              focus_muscle_groups: ["glutes"],
            });
            const name = [
              days,
              strength_level,
              session_minutes,
              variation_seed,
            ].join();
            expect(setsOf(over, "hamstrings"), name).toBeGreaterThan(0);
            expect(setsOf(over, "glutes"), name).toBeGreaterThanOrEqual(7);
          }
  });
});
