/**
 * Strength for running in every week with both, and jumps only after the
 * user's own yes (Kevin 23.12.2026, template-runner.ts). Invented values.
 */
import { describe, expect, test } from "vitest";
import { alternativesFor } from "../src/analytics/planner/alternatives";
import { traitsOf } from "../src/analytics/planner/exercise-traits";
import { planLimitsOf } from "../src/analytics/planner/plan-limits";
import {
  hasRunnerPlaces,
  storedPlacesOf,
  planTemplate,
} from "../src/analytics/planner/template";
import {
  jumpBlockOf,
  runnerMovesFor,
  runnerStrengthOf,
  type RunnerNeed,
  type RunnerSlotView,
  type RunnerWeekView,
} from "../src/analytics/planner/template-runner";
import type {
  PlannerProfile,
  WeekTemplate,
} from "../src/analytics/planner/types";
import { planWeek, standardStateFor } from "../src/analytics/planner/week";
import { planWhyOf } from "../src/analytics/planner/why";
import { runRoutineContext } from "../src/analytics/running/run-routine";
import { mergeProfile } from "../src/shared/onboarding-profile";
import {
  OnboardingProfilePatchSchema,
  OnboardingRunSchema,
} from "../src/shared/onboarding-contract";
import {
  CATALOG,
  MON,
  p0,
  plan,
  withRun,
} from "./analytics-week-planner-fixtures";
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
  planTemplate(p, "rebuild", CATALOG, { runner_places: false, balance: false });
/** The step for running on its own: the small muscles come after it. */
const planOnly = (p: PlannerProfile) =>
  planTemplate(p, "rebuild", CATALOG, { balance: false });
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
            const t = planOnly(p);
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
              const least = Math.min(was, e.range_min) - 1;
              // Rows count nothing for the shoulders (27.12.2026): what this
              // step takes there, the finished week has to give back.
              const got =
                g === "shoulders" && e.target < least
                  ? planTemplate(p, "rebuild", CATALOG).weekly_sets.shoulders!
                      .target
                  : e.target;
              expect(got, `${name} ${g}`).toBeGreaterThanOrEqual(least);
              if (g === "chest" && strength > 2)
                expect(e.target, `${name} focus`).toBeGreaterThanOrEqual(was);
            }
          }
    expect(changed).toBeGreaterThan(50);
  });

  test("a week without running is the same with and without the step", () => {
    for (const days_per_week of [2, 3, 4]) {
      const p = p0({ days_per_week, strength_level: "advanced" });
      expect(planOnly(p)).toEqual(before(p));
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
        // Two short sets of rope skipping do next to nothing: always hops.
        expect(slot.representative_id).toBe("pogo-hops");
        // The strength for running stays.
        expect(has(t, "calf", "single")).toBe(true);
      }
  });

  test("no jumps for beginners, protected joints and after a long break; the card says why", () => {
    const cases: Array<
      [Partial<PlannerProfile>, string, string, Parameters<typeof withRun>[1]?]
    > = [
      [{ strength_level: "beginner" }, "beginner", "Erfahrung"],
      [{ protect_areas: ["knee"] }, "protected", "schonst"],
      [{ protect_areas: ["hip"] }, "protected", "schonst"],
      [{ protect_areas_temp: ["ankle"] }, "protected", "schonst"],
      [{ protect_areas: ["lower_back"] }, "protected", "schonst"],
      [{ inactive_3m: true }, "break", "Pause"],
      [{ strength_last_training: "3to12m" }, "break", "Pause"],
      [{ age_years: 65 }, "age", "65"],
      [{}, "new_runner", "regelmäßig laufen", { run_level: "beginner" }],
      [{}, "new_runner", "regelmäßig laufen", { runs_regularly: false }],
      [{}, "break", "Pause", { run_gap: "gt12m" }],
    ];
    for (const [over, block, words, run] of cases) {
      const p = wish(over, run);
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
      expect(lines(p), JSON.stringify([over, run])).toHaveLength(1);
      expect(lines(p)[0]).toContain(words);
      expect(lines({ ...p, run: { ...p.run!, jumps: false } })).toHaveLength(0);
    }
  });
});

/** Weeks over places, days and times, each with the week before the step. */
const buildWeeks = (jumps: boolean) =>
  PLACES.flatMap((place) =>
    [2, 3, 4].flatMap((strength) =>
      [2, 3].flatMap((runs) =>
        [30, 60, 75].flatMap((session_minutes) =>
          (
            ["muscle_gain", "general_fitness", "endurance_running"] as const
          ).map((primary_goal) => {
            const p = both(
              strength,
              runs,
              { ...place, session_minutes, primary_goal },
              { jumps },
            );
            return { p, t: plan(p), old: before(p), name: JSON.stringify(p) };
          }),
        ),
      ),
    ),
  );
const built = new Map<boolean, ReturnType<typeof buildWeeks>>();
const weeks = (jumps = false) => {
  if (!built.has(jumps)) built.set(jumps, buildWeeks(jumps));
  return built.get(jumps)!;
};
const beforeHard = (t: WeekTemplate, s: WeekTemplate["sessions"][number]) =>
  s.weekday !== null &&
  t.runs.some(
    (r) => r.weekday === (s.weekday! % 7) + 1 && (r.counts_as_hard || r.long),
  );
const main = (t: WeekTemplate) => t.sessions.filter((s) => !s.supplementary);

describe("one rule for jumps in the strength training and in the drills", () => {
  test("whoever gets no jumps there gets none here", () => {
    const cases: Array<
      [Partial<PlannerProfile>, Parameters<typeof withRun>[1]]
    > = [
      [{}, {}],
      [{ age_years: 64 }, {}],
      [{ age_years: 65 }, {}],
      [{ age_years: null }, {}],
      [{ inactive_3m: true }, {}],
      [{ protect_areas: ["ankle"] }, {}],
      [{ protect_areas: ["shoulder"] }, {}],
      [{}, { run_level: "beginner" }],
      [{}, { run_level: null }],
      [{}, { runs_regularly: false }],
      [{}, { runs_regularly: true }],
      [{}, { run_gap: "3to12m" }],
      [{}, { run_gap: "lt3m" }],
    ];
    for (const [over, run] of cases) {
      const p = both(3, 2, over, run);
      const drills = runRoutineContext({
        kind: "planned",
        planner_version: "pl-2",
        profile: p,
        template: { mobility: [] },
      } as unknown as Parameters<typeof runRoutineContext>[0])!.drills;
      expect(
        jumpBlockOf(p, "advanced") !== null,
        JSON.stringify([over, run]),
      ).toBe(drills === "gentle");
    }
  });
});

describe("what gives way, and where", () => {
  test("no new calf work the day before a hard or long run while another day is there", () => {
    const calfDays = (t: WeekTemplate) =>
      main(t).filter(
        (s) => beforeHard(t, s) && s.slots.some((x) => x.pattern === "calves"),
      ).length;
    let seen = 0;
    for (const { t, old, name } of weeks()) {
      if (main(t).every((s) => beforeHard(t, s))) continue;
      seen += 1;
      expect(calfDays(t), name).toBeLessThanOrEqual(calfDays(old));
    }
    expect(seen).toBeGreaterThan(100);
  });

  test("biceps and triceps each keep their last place", () => {
    const muscles = (t: WeekTemplate) =>
      new Set(
        main(t)
          .flatMap((s) => s.slots)
          .filter((x) => x.role === "accessory")
          .flatMap((x) => byId.get(x.representative_id!)!.primary_muscles)
          .filter((m) => m === "biceps" || m === "triceps"),
      );
    for (const jumps of [false, true])
      for (const { p, old, name } of weeks(jumps))
        expect([...muscles(planOnly(p))].sort(), name).toEqual(
          [...muscles(old)].sort(),
        );
  }, 60_000);

  test("the inner thigh never takes the place of a hinge or a hip thrust", () => {
    const slot = (
      slot_id: string,
      pattern: RunnerSlotView["pattern"],
      credits: RunnerSlotView["credits"],
    ): RunnerSlotView => ({
      slot_id,
      pattern,
      credits,
      role: "accessory",
      sets: 3,
      leg: credits.legs !== undefined,
      serves: new Set(),
      muscles: [pattern],
      arms: [],
      leg_choice: false,
      wish: false,
      fixed: false,
    });
    const view: RunnerWeekView = {
      // Far above every minimum: only the rule decides.
      planned: { legs: 20, chest: 20 },
      floor: { legs: 6, chest: 6 },
      sessions: [
        {
          session_key: "s1",
          leg_load: "heavy",
          leg_cap: 12,
          jump_order: null,
          before_hard: false,
          room_min: 0,
          free_id: "s1-r1",
          slots: [
            slot("s1-1", "hip_extension", { legs: 1 }),
            slot("s1-2", "hinge", { legs: 1 }),
            slot("s1-3", "isolation_upper", { chest: 1 }),
          ],
        },
      ],
    };
    const taken = (need: RunnerNeed) =>
      new Set(
        runnerMovesFor(need, view, "balanced").flatMap((m) =>
          Object.keys(m.places),
        ),
      );
    expect([...taken("adductor")]).toEqual(["s1-3"]);
    // The side of the hip still may, as before.
    expect(taken("hip")).toContain("s1-1");
  });

  test("time that is free takes the jumps before another place does", () => {
    const p = both(
      3,
      3,
      {
        ...PLACES[2],
        primary_goal: "general_fitness",
        session_minutes: 60,
      },
      { jumps: true },
    );
    // Compared without the shin, which fills what time the jumps leave.
    const built = (x: PlannerProfile) =>
      planTemplate(x, "rebuild", CATALOG, {
        shin_place: false,
        balance: false,
      });
    const t = built(p);
    const without = built({ ...p, run: { ...p.run!, jumps: false } });
    expect(patternsOf(t, "plyo")).toHaveLength(1);
    // Every other place of the week is still there, none shorter; only the
    // calves come in what time the jumps leave.
    const setsOf = (x: WeekTemplate) =>
      main(x).map((s) => [
        s.session_key,
        s.slots
          .filter((y) => y.pattern !== "plyo" && y.pattern !== "calves")
          .reduce((n, y) => n + y.sets_target, 0),
      ]);
    expect(setsOf(t)).toEqual(setsOf(without));
  });

  test("a jump sits only where legs are trained, and the day says so", () => {
    for (const { t, name } of weeks(true))
      for (const s of main(t).filter((x) =>
        x.slots.some((y) => y.pattern === "plyo"),
      )) {
        expect(s.leg_load, name).not.toBe("none");
        expect(
          s.slots.some(
            (x) =>
              (x.group_credits?.legs ?? 0) > 0 ||
              (x.group_credits?.legs_front ?? 0) > 0 ||
              (x.group_credits?.legs_back ?? 0) > 0,
          ),
          name,
        ).toBe(true);
      }
  });

  test("the jumps leave no calf work that is only there before a fast run", () => {
    const good = (t: WeekTemplate) =>
      main(t).some(
        (s) => !beforeHard(t, s) && s.slots.some((x) => x.pattern === "calves"),
      );
    const yes = weeks(true);
    const no = weeks();
    yes.forEach(({ t, name }, i) => {
      if (good(no[i]!.t)) expect(good(t), name).toBe(true);
    });
  });
});

describe("the shin (Kevin 23.12.2026)", () => {
  const SHIN = ["tibialis-raise", "banded-dorsiflexion"];
  const shinIn = (t: WeekTemplate) =>
    main(t).flatMap((s) =>
      s.slots
        .filter((x) => SHIN.includes(x.representative_id!))
        .map((slot) => ({ s, slot })),
    );
  const without = (p: PlannerProfile) =>
    planTemplate(p, "rebuild", CATALOG, { shin_place: false, balance: false });

  test("one small place in most weeks, never before a fast run while another day is free", () => {
    let normal = 0;
    let there = 0;
    for (const jumps of [false, true])
      for (const { t, name } of weeks(jumps)) {
        const all = shinIn(t);
        expect(all.length, name).toBeLessThanOrEqual(1);
        if (t.status === "ok" && main(t)[0]!.budget_min >= 45) {
          normal += 1;
          there += all.length;
        }
        for (const { s, slot } of all) {
          expect(slot.sets_target, name).toBe(2);
          expect(slot.role, name).toBe("accessory");
          expect(slot.runner_slot_type, name).toBeNull();
          if (!main(t).every((x) => beforeHard(t, x)))
            expect(beforeHard(t, s), name).toBe(false);
        }
      }
    expect(there / normal).toBeGreaterThan(0.6);
  });

  test("it costs no other work for running, no trunk, arm, hinge or minimum", () => {
    let seen = 0;
    for (const place of PLACES)
      for (const strength of [2, 3, 4])
        for (const session_minutes of [45, 60, 75])
          for (const primary_goal of [
            "muscle_gain",
            "general_fitness",
          ] as const) {
            const p = both(strength, 2, {
              ...place,
              session_minutes,
              primary_goal,
              preferred_exercise_ids: ["leg-extension"],
            });
            const old = without(p);
            const t = planOnly(p);
            const name = JSON.stringify([place, strength, session_minutes]);
            expect(shinIn(old), name).toHaveLength(0);
            if (shinIn(t).length === 0) continue;
            seen += 1;
            for (const need of ["single", "calf", "hip", "soleus"] as const)
              expect(has(t, need), `${name} ${need}`).toBe(has(old, need));
            for (const pattern of ["core", "carry", "hinge", "hip_extension"])
              expect(patternsOf(t, pattern).length, name).toBe(
                patternsOf(old, pattern).length,
              );
            const muscles = (x: WeekTemplate) =>
              new Set(idsOf(x).flatMap((id) => byId.get(id)!.primary_muscles));
            for (const m of muscles(old))
              if (m !== "adductors")
                expect([...muscles(t)], `${name} ${m}`).toContain(m);
            if (idsOf(old).includes("leg-extension"))
              expect(idsOf(t), name).toContain("leg-extension");
            for (const [g, e] of Object.entries(t.weekly_sets)) {
              const was =
                old.weekly_sets[g as keyof typeof old.weekly_sets]!.target;
              // Pulls hold room for the shoulders while the week is built, but
              // are not in this number (27.12.2026): one set less is allowed.
              const spare = g === "shoulders" ? 1 : 0;
              expect(e.target, `${name} ${g}`).toBeGreaterThanOrEqual(
                Math.min(was, e.range_min) - spare,
              );
            }
          }
    expect(seen).toBeGreaterThan(10);
  });

  test("it takes no leg set from the week and keeps both of its sets", () => {
    for (const place of PLACES)
      for (const strength of [2, 3, 4]) {
        const p = both(strength, 2, {
          ...place,
          session_minutes: 90,
          primary_goal: "general_fitness",
        });
        const t = plan(p);
        const found = shinIn(t);
        if (found.length === 0) continue;
        const week = planWeek(t, standardStateFor(t, MON), p);
        const day = week.days.find((d) =>
          d.strength?.slots.some((x) => x.slot_id === found[0]!.slot.slot_id),
        );
        const slot = day!.strength!.slots.find(
          (x) => x.slot_id === found[0]!.slot.slot_id,
        );
        expect(slot!.sets_target, `${strength}`).toBe(2);
      }
  });

  test("a stored week is compared with one built like it", () => {
    const p = both(3, 3, { primary_goal: "general_fitness" });
    expect(storedPlacesOf(before(p))).toEqual({
      runner_places: false,
      shin_place: false,
    });
    // Stored before the shin place existed: the same week comes out again.
    const old = without(p);
    expect(storedPlacesOf(old)).toEqual({
      runner_places: true,
      shin_place: false,
    });
    expect(
      planTemplate(p, "rebuild", CATALOG, {
        ...storedPlacesOf(old),
        balance: false,
      }),
    ).toEqual(old);
    expect(shinIn(plan(p))).toHaveLength(1);
    expect(storedPlacesOf(plan(p)).shin_place).toBe(true);
  });

  test("a swap stays with the shin", () => {
    const p = both(3, 3, {
      primary_goal: "general_fitness",
      environment: "home",
      equipment: ["resistance_bands"],
    });
    const slot = shinIn(plan(p))[0]!.slot;
    const offered = (exerciseId: string) =>
      alternativesFor({ catalog: CATALOG, exerciseId, slot, profile: p }).map(
        (e) => e.exercise_id,
      );
    expect(offered("tibialis-raise")).toEqual(["banded-dorsiflexion"]);
    expect(offered("banded-dorsiflexion")).toEqual(["tibialis-raise"]);
  });
});

describe("the swap of the jumps", () => {
  const wish = () =>
    both(3, 2, { primary_goal: "general_fitness" }, { jumps: true });

  test("the place offers small hops only, never a box jump at their dose", () => {
    const p = wish();
    const slot = patternsOf(plan(p), "plyo")[0]!;
    for (const exerciseId of ["pogo-hops", "box-jump", "jump-squat"]) {
      const found = alternativesFor({
        catalog: CATALOG,
        exerciseId,
        slot,
        profile: p,
      });
      for (const e of found)
        expect(traitsOf(e).plyo?.contact_class, e.exercise_id).toBe("low");
    }
    // Without a place (own plan) the ranking stays as it is.
    expect(
      alternativesFor({ catalog: CATALOG, exerciseId: "box-jump" }).length,
    ).toBeGreaterThan(0);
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
    // `null` takes the answer out: the row has no key any more.
    expect(
      OnboardingProfilePatchSchema.safeParse({
        training: { run: { jumps: null } },
      }).success,
    ).toBe(true);
    const gone: any = with_(later, { jumps: null });
    expect(gone.training.run).not.toHaveProperty("jumps");
    expect(gone.training.run.runs_per_week).toBe(3);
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
    expect(say(["calf", "shin"])).toContain(
      "Fürs Laufen sind Wadenübungen und Schienbeinübungen dabei.",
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
