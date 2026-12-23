/**
 * Strength for running in every week with both, and jumps only after the
 * user's own yes (Kevin 23.12.2026, template-runner.ts). Invented values.
 */
import { describe, expect, test } from "vitest";
import { traitsOf } from "../src/analytics/planner/exercise-traits";
import { planLimitsOf } from "../src/analytics/planner/plan-limits";
import {
  hasRunnerPlaces,
  planTemplate,
} from "../src/analytics/planner/template";
import {
  jumpBlockOf,
  runnerStrengthOf,
  type RunnerNeed,
} from "../src/analytics/planner/template-runner";
import type {
  PlannerProfile,
  WeekTemplate,
} from "../src/analytics/planner/types";
import { planWhyOf } from "../src/analytics/planner/why";
import { mergeProfile } from "../src/shared/onboarding-profile";
import { OnboardingRunSchema } from "../src/shared/onboarding-contract";
import { CATALOG, p0, plan, withRun } from "./analytics-week-planner-fixtures";
import { emptyProfile, stressPlan } from "./helpers/stresstest-plan";

const byId = new Map(CATALOG.map((e) => [e.exercise_id, e]));
const idsOf = (t: WeekTemplate) =>
  t.sessions
    .filter((s) => !s.supplementary)
    .flatMap((s) => s.slots.map((x) => x.representative_id!));
const servesIn = (t: WeekTemplate) => runnerStrengthOf(CATALOG, idsOf(t));
const has = (t: WeekTemplate, ...needs: RunnerNeed[]) =>
  needs.every((n) => servesIn(t).has(n));
const before = (p: PlannerProfile) =>
  planTemplate(p, "rebuild", CATALOG, { runner_places: false });
const patternsOf = (t: WeekTemplate, pattern: string) =>
  t.sessions.flatMap((s) => s.slots.filter((x) => x.pattern === pattern));

const PLACES: Array<Partial<PlannerProfile>> = [
  { environment: "gym", equipment: [] },
  { environment: "home", equipment: ["dumbbells", "bench"] },
  { environment: "home", equipment: [] },
];
const both = (
  strength: number,
  runs: number,
  over: Partial<PlannerProfile> = {},
  run: Parameters<typeof withRun>[1] = {},
) =>
  withRun(
    {
      strength_level: "advanced",
      days_per_week: strength + runs,
      strength_days_wish: strength,
      ...over,
    },
    { runs_per_week: runs, ...run },
  );

describe("strength for running", () => {
  test("running or balanced: calves, side of the hip and one leg, every week", () => {
    for (const place of PLACES)
      for (const [strength, runs] of [
        [3, 3],
        [3, 2],
        [4, 2],
      ] as const)
        for (const primary_goal of [
          "general_fitness",
          "endurance_running",
        ] as const)
          for (const session_minutes of [60, 75]) {
            const p = both(strength, runs, {
              ...place,
              primary_goal,
              session_minutes,
            });
            const t = plan(p);
            const name = JSON.stringify([
              place,
              strength,
              runs,
              primary_goal,
              session_minutes,
              idsOf(t),
            ]);
            expect(t.status, name).toBe("ok");
            expect(has(t, "calf", "hip", "single"), name).toBe(true);
            // Calves twice: one of them with a bent knee.
            if (patternsOf(t, "calves").length > 1)
              expect(has(t, "soleus"), name).toBe(true);
          }
  });

  test("priority on strength: calves and one of the other two", () => {
    for (const place of PLACES) {
      const t = plan(both(3, 2, { ...place, primary_goal: "muscle_gain" }));
      expect(t.priority).toBe("strength");
      expect(has(t, "calf"), idsOf(t).join()).toBe(true);
      expect(has(t, "single") || has(t, "hip"), idsOf(t).join()).toBe(true);
    }
  });

  test("it replaces: no longer session, trunk and wishes stay, no group gives more than a set", () => {
    let changed = 0;
    for (const place of PLACES)
      for (const strength of [1, 2, 3, 4])
        for (const session_minutes of [30, 45, 60, 75])
          for (const primary_goal of [
            "muscle_gain",
            "general_fitness",
            "endurance_running",
          ] as const) {
            const p = both(strength, 2, {
              ...place,
              primary_goal,
              session_minutes,
              preferred_exercise_ids: ["leg-extension"],
              focus_muscle_groups: strength > 2 ? ["chest"] : [],
            });
            const old = before(p);
            const t = plan(p);
            const name = JSON.stringify([
              place,
              strength,
              session_minutes,
              primary_goal,
            ]);
            expect(t.status, name).toBe(old.status);
            if (t.status !== "ok") continue;
            if (JSON.stringify(t) !== JSON.stringify(old)) changed += 1;
            t.sessions.forEach((s, i) => {
              const o = old.sessions[i]!;
              if (s.supplementary) return;
              expect(s.planned_min!, name).toBeLessThanOrEqual(
                Math.max(o.planned_min!, s.budget_min) + 0.5,
              );
              // The main lift keeps its place and its exercise.
              expect(s.slots[0]!.representative_id, name).toBe(
                o.slots[0]!.representative_id,
              );
            });
            for (const kept of ["core", "carry"])
              expect(patternsOf(t, kept).length, name).toBe(
                patternsOf(old, kept).length,
              );
            if (idsOf(old).includes("leg-extension"))
              expect(idsOf(t), name).toContain("leg-extension");
            for (const [g, e] of Object.entries(t.weekly_sets)) {
              const was =
                old.weekly_sets[g as keyof typeof old.weekly_sets]!.target;
              expect(e.target, `${name} ${g}`).toBeGreaterThanOrEqual(
                Math.min(was, e.range_min) - 1,
              );
              if (g === "chest" && strength > 2)
                expect(e.target, `${name} focus`).toBeGreaterThanOrEqual(was);
            }
          }
    expect(changed).toBeGreaterThan(50);
  });

  test("a week without running is the same with and without the step", () => {
    for (const days_per_week of [2, 3, 4]) {
      const p = p0({ days_per_week, strength_level: "advanced" });
      expect(plan(p)).toEqual(before(p));
      expect(hasRunnerPlaces(plan(p))).toBe(false);
    }
  });

  test("a stored week tells whether it was built with the places", () => {
    const p = both(3, 3, { primary_goal: "general_fitness" });
    expect(hasRunnerPlaces(before(p))).toBe(false);
    expect(hasRunnerPlaces(plan(p))).toBe(true);
  });

  test("a protected knee keeps high knee load out of the new places", () => {
    const t = plan(
      both(3, 2, { primary_goal: "general_fitness", protect_areas: ["knee"] }),
    );
    for (const id of idsOf(t))
      expect(traitsOf(byId.get(id)!).area_load.knee?.level, id).not.toBe(
        "high",
      );
  });
});

describe("jumps only after a yes", () => {
  const base = { primary_goal: "general_fitness" } as const;
  const wish = (
    over: Partial<PlannerProfile> = {},
    run: Parameters<typeof withRun>[1] = {},
  ) => both(3, 2, { ...base, ...over }, { jumps: true, ...run });
  const jumpsOf = (t: WeekTemplate) => patternsOf(t, "plyo");

  test("absent and false: none, and the same week", () => {
    const absent = plan(both(3, 2, base));
    expect(jumpsOf(absent)).toHaveLength(0);
    expect(plan(wish({}, { jumps: false }))).toEqual(absent);
  });

  test("yes: one small exercise a week, first in a session with legs, not before a hard or long run", () => {
    for (const place of PLACES)
      for (const [strength, runs] of [
        [2, 3],
        [3, 2],
        [3, 3],
        [4, 2],
      ] as const) {
        const t = plan(
          both(
            strength,
            runs,
            { ...base, ...place, session_minutes: 75 },
            { jumps: true },
          ),
        );
        const all = jumpsOf(t);
        expect(all, `${strength}+${runs}`).toHaveLength(1);
        const slot = all[0]!;
        const s = t.sessions.find((x) => x.slots.includes(slot))!;
        expect(s.slots[0]).toBe(slot);
        expect(s.slots[1]!.role).toBe("main");
        expect(slot.sets_target * slot.reps_max!).toBeLessThanOrEqual(40);
        expect(s.leg_load).not.toBe("none");
        if (s.leg_load === "light")
          expect(
            t.runs.filter(
              (r) =>
                r.weekday === (s.weekday! % 7) + 1 &&
                (r.counts_as_hard || r.long),
            ),
          ).toHaveLength(0);
        // Without a gym no rope is assumed.
        if (place.environment !== "gym")
          expect(slot.representative_id).not.toBe("jump-rope");
        // The strength for running stays.
        expect(has(t, "calf", "single")).toBe(true);
      }
  });

  test("no jumps for beginners, protected joints and after a long break; the card says why", () => {
    const cases: Array<[Partial<PlannerProfile>, string, string]> = [
      [{ strength_level: "beginner" }, "beginner", "Erfahrung"],
      [{ protect_areas: ["knee"] }, "protected", "schonst"],
      [{ protect_areas: ["hip"] }, "protected", "schonst"],
      [{ protect_areas_temp: ["ankle"] }, "protected", "schonst"],
      [{ protect_areas: ["lower_back"] }, "protected", "schonst"],
      [{ inactive_3m: true }, "break", "Pause"],
      [{ strength_last_training: "3to12m" }, "break", "Pause"],
    ];
    for (const [over, block, words] of cases) {
      const p = wish(over);
      const t = plan(p);
      expect(jumpBlockOf(p, t.levels.strength), words).toBe(block);
      expect(jumpsOf(t), words).toHaveLength(0);
      const lines = (profile: PlannerProfile) =>
        planLimitsOf(
          t,
          profile,
          {
            runs: 2,
            run_weekdays: new Set(),
            strength_sessions: 3,
            patterns: new Set(),
            exercise_ids: new Set(),
          },
          () => null,
        ).filter((l) => l.includes("Sprünge"));
      expect(lines(p)).toHaveLength(1);
      expect(lines(p)[0]).toContain(words);
      expect(lines({ ...p, run: { ...p.run!, jumps: false } })).toHaveLength(0);
    }
  });
});

describe("the answer and the text", () => {
  test("the answer is optional, kept by later answers and can be taken back", () => {
    expect(OnboardingRunSchema.parse({ runs_per_week: 2 })).not.toHaveProperty(
      "jumps",
    );
    expect(OnboardingRunSchema.safeParse({ jumps: "ja" }).success).toBe(false);
    const with_ = (profile: any, run: Record<string, unknown>) =>
      mergeProfile(profile, { training: { run } } as any);
    const yes: any = with_(emptyProfile(), { jumps: true });
    expect(yes.training.run.jumps).toBe(true);
    const later: any = with_(yes, { runs_per_week: 3 });
    expect(later.training.run).toMatchObject({ jumps: true, runs_per_week: 3 });
    const no: any = with_(later, { jumps: false });
    expect(no.training.run.jumps).toBe(false);
  });

  test("the plan says in one sentence what is there for running", () => {
    const t = plan(both(3, 3, { primary_goal: "general_fitness" }));
    const facts = {
      strength_sessions: 3,
      strength_days: 3,
      runs: 3,
      rest_days: 1,
      heavy_leg_days: [],
      minutes: null,
      leg_spacing_kept: true,
      sets_in_range: true,
    };
    const say = (needs?: RunnerNeed[]) =>
      planWhyOf(t, 60, null, [], {
        ...facts,
        ...(needs ? { runner_strength: new Set(needs) } : {}),
      })![0];
    expect(say(["calf", "hip", "single"])).toContain(
      "Fürs Laufen sind Wadenübungen, Übungen für die seitliche Hüfte und Beinübungen auf einem Bein dabei.",
    );
    expect(say(["calf"])).toContain("Fürs Laufen sind Wadenübungen dabei.");
    expect(say()).not.toContain("Fürs Laufen");
  });

  test("through the service: a yes in chat plans one jump exercise the check accepts", async () => {
    const training = (run: Record<string, unknown>) => ({
      modules: {
        strength: true,
        running: true,
        mobility: false,
        morning_routine: false,
      },
      primary_goal: "general_fitness",
      strength_background: { recent: "regular", years: "gt3" },
      days_per_week: 5,
      strength_days_per_week: 3,
      run_placement: "split",
      session_minutes: 75,
      environment: "gym",
      priority_override: "balanced",
      run: {
        aims: ["fitness"],
        background: { recent: "gt10", years: "gt3" },
        runs_per_week: 2,
        ...run,
      },
    });
    const planOf = async (run: Record<string, unknown>) => {
      const out = await stressPlan({ training: training(run) });
      expect(out.done?.ok, JSON.stringify(out.done?.error)).toBe(true);
      const state = out.done.state;
      return {
        state,
        jumps: state.plan.sessions
          .flatMap((s: any) => s.exercises)
          .filter(
            (e: any) => traitsOf(byId.get(e.exercise_id)!).pattern === "plyo",
          ),
      };
    };
    expect((await planOf({})).jumps).toHaveLength(0);
    const { state, jumps } = await planOf({ jumps: true });
    expect(jumps).toHaveLength(1);
    expect(jumps[0]).toMatchObject({ exercise_order: 1, target_rir: 3 });
    expect(state.plan_insights.why_de[0]).toContain("kleine Sprünge");
    const codes = (state.plan_validation?.findings ?? []).map(
      (f: any) => f.code,
    );
    for (const code of [
      "plyometric_beginner",
      "plyo_before_hard_run",
      "main_lift_not_first",
      "exercise_order",
    ])
      expect(codes).not.toContain(code);
    // Nothing the check says is about the jumps.
    expect(JSON.stringify(state.plan_validation?.findings ?? [])).not.toContain(
      jumps[0].exercise_id,
    );
    expect(
      (state.plan_validation?.findings ?? []).filter(
        (f: any) => f.severity === "hard",
      ),
    ).toEqual([]);
  });
});
