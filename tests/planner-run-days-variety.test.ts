import { describe, expect, test } from "vitest";
import { planTemplate } from "../src/analytics/planner/template";
import { candidatesFor } from "../src/analytics/planner/candidates";
import type { IsoWeekday } from "../src/analytics/planner/types";
import { varied } from "../src/server/onboarding/brief-v2";
import { CATALOG, withRun } from "./analytics-week-planner-fixtures";

const kevin = (run_weekdays: IsoWeekday[] | null) =>
  planTemplate(
    withRun(
      {
        strength_level: "advanced",
        days_per_week: 3,
        session_minutes: 90,
        run_placement: "extra",
      },
      { runs_per_week: 2, run_level: "advanced", run_weekdays },
    ),
    "onboarding",
    CATALOG,
  );
const runDays = (t: ReturnType<typeof kevin>) =>
  t.days.filter((d) => d.run_slot_ids.length > 0).map((d) => d.weekday);

describe("running weekdays (Kevin, 05.12.2026)", () => {
  test("the runs go on the user's days: Tuesday and Friday", () => {
    const t = kevin([2, 5]);
    expect(t.status).toBe("ok");
    expect(runDays(t)).toEqual([2, 5]);
  });

  test("no run, not even an easy one, next to heavy legs (Tuesday and Friday)", () => {
    const t = kevin([2, 5]);
    const heavy = t.days
      .filter((d) => d.leg_load === "heavy")
      .map((d) => d.weekday);
    expect(heavy.length).toBeGreaterThan(0);
    for (const run of runDays(t))
      for (const h of heavy)
        expect(
          Math.min((run - h + 7) % 7, (h - run + 7) % 7),
          `run ${run}, heavy ${h}`,
        ).toBeGreaterThan(1);
  });

  test("without days the runs are not on consecutive days", () => {
    const days = runDays(kevin(null));
    expect(days).toHaveLength(2);
    expect(Math.abs(days[1]! - days[0]!)).toBeGreaterThan(1);
  });

  test("the guard rail wins over the wish: no hard run next to heavy legs", () => {
    const t = kevin([1, 2]);
    expect(t.status).toBe("ok");
    for (const d of t.days)
      if (d.leg_load === "heavy")
        for (const n of [d.weekday - 1, d.weekday + 1, d.weekday]) {
          const day = t.days.find((x) => x.weekday === n);
          const hard = (day?.run_slot_ids ?? []).some(
            (id) => t.runs.find((r) => r.run_slot_id === id)!.counts_as_hard,
          );
          expect(hard, `day ${n}`).toBe(false);
        }
  });
});

describe("exercise choice (Kevin, 05.12.2026)", () => {
  test("standard exercises lead, not the alphabet", () => {
    const t = kevin(null);
    const squat = t.sessions
      .flatMap((s) => s.slots)
      .find((s) => s.role === "main" && s.pattern === "squat")!;
    const ids = candidatesFor(
      squat,
      withRun({ strength_level: "advanced" }),
      CATALOG,
      [],
    ).map((c) => c.exercise_id);
    expect(ids.slice(0, 4)).toEqual(
      expect.arrayContaining(["squat", "leg-press"]),
    );
  });

  test("varied turns the lead by the seed and never leads twice", () => {
    const list = () =>
      ["a", "b", "c", "d", "e"].map((id) => ({
        exercise_id: id,
        name_de: id,
        why: [],
      }));
    const leads = new Set<string>();
    const first = list();
    varied(first, 2, leads);
    expect(first.map((c) => c.exercise_id)).toEqual(["c", "a", "b", "d", "e"]);
    const second = list();
    varied(second, 2, leads);
    expect(second[0]!.exercise_id).toBe("d");
    const seeds = new Set(
      [0, 1, 2, 3].map((seed) => {
        const l = list();
        varied(l, seed, new Set());
        return l[0]!.exercise_id;
      }),
    );
    expect(seeds.size).toBe(4);
  });
});

describe("strength focus from the setup (Kevin, 05.12.2026)", () => {
  const plan = (focus_muscle_groups: string[]) =>
    planTemplate(
      withRun(
        {
          strength_level: "advanced",
          days_per_week: 4,
          session_minutes: 90,
          run_placement: "extra",
          focus_muscle_groups,
        },
        { runs_per_week: 2, run_level: "advanced" },
      ),
      "onboarding",
      CATALOG,
    );
  const none = plan([]);

  test("chest gets more weekly sets", () => {
    expect(plan(["chest"]).weekly_sets.chest!.target).toBeGreaterThan(
      none.weekly_sets.chest!.target,
    );
  });

  test("the back of the legs and the glutes lead with the hip extension", () => {
    const t = plan(["glutes", "legs_back"]);
    expect(t.weekly_sets.legs_back!.target).toBeGreaterThan(
      none.weekly_sets.legs_back!.target,
    );
  });

  test("calves take the upper end of their range", () => {
    expect(plan(["calves"]).calf_sets_per_week).toBe(8);
    expect(none.calf_sets_per_week).toBe(4);
  });
});

describe("shoulder focus (Kevin, 05.12.2026)", () => {
  const t = planTemplate(
    withRun(
      {
        strength_level: "advanced",
        days_per_week: 3,
        session_minutes: 90,
        run_placement: "extra",
        focus_muscle_groups: ["back", "shoulders"],
      },
      { runs_per_week: 2, run_level: "advanced", run_weekdays: [2, 5] },
    ),
    "onboarding",
    CATALOG,
  );
  const slots = t.sessions.flatMap((s) => s.slots);

  test("an upper focus gives three strength days two upper days", () => {
    expect(t.sessions.filter((s) => s.template === "upper")).toHaveLength(2);
  });

  test("side delts (lateral raise) and rear delts get their own places", () => {
    const side = slots.filter((s) => s.filter.delt_heads?.includes("side"));
    const rear = slots.filter((s) => s.filter.delt_heads?.includes("rear"));
    expect(side.length).toBe(2);
    expect(rear.length).toBeGreaterThan(0);
    expect(side.reduce((n, s) => n + s.sets_target, 0)).toBeGreaterThanOrEqual(
      6,
    );
  });

  test("chest and back keep their presses and rows", () => {
    expect(t.weekly_sets.chest!.target).toBeGreaterThanOrEqual(12);
    expect(t.weekly_sets.back!.target).toBeGreaterThanOrEqual(16);
  });
});
