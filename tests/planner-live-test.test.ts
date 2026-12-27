/**
 * Weaknesses of the live test in ChatGPT (27.12.2026): "nur Maschinen", the
 * only strength day of a runner, the race as a goal, blocks and rests of the
 * intervals, start weights that fit together, mobility on its own day, old
 * proposal cards. Invented values only.
 */
import { randomUUID } from "node:crypto";
import { afterEach, describe, expect, test, vi } from "vitest";
import { suggestSetupGoals } from "../src/analytics/goal-suggestions";
import { alternativesFor } from "../src/analytics/planner/alternatives";
import { traitsOf } from "../src/analytics/planner/exercise-traits";
import { planTemplate } from "../src/analytics/planner/template";
import type { WeekTemplate } from "../src/analytics/planner/types";
import { planRunSteps } from "../src/analytics/running/plan-run-steps";
import { estimateStartLoad } from "../src/analytics/start-load";
import { warmupSets } from "../src/analytics/warmup";
import { newTrackerDataset } from "../src/server/account/catalog";
import { createFixtureOnboarding } from "../src/server/onboarding/fixture";
import type { OnboardingProfilePatch } from "../src/shared/onboarding-contract";
import { suggestionsForSetup } from "../src/shared/setup-goals";
import { cardViewOf } from "../src/views/model/onboarding";
import { weekTimelineOf } from "../src/views/onboarding/steps";
import { LOOKED_AT_MS, onLookedAt } from "../src/views/onboarding/use-setup";
import { CATALOG, p0, withRun } from "./analytics-week-planner-fixtures";
import { NOTICE } from "./helpers/health-notice";

const byId = new Map(CATALOG.map((e) => [e.exercise_id, e]));
const exercisesOf = (t: WeekTemplate) =>
  t.sessions
    .flatMap((s) => s.slots)
    .map((slot) => ({ slot, e: byId.get(slot.representative_id ?? "")! }));
const free = (needs: readonly string[]) =>
  needs.some((n) => ["barbell", "dumbbells", "kettlebell"].includes(n));

describe("only machines", () => {
  test.each([
    [2, 45],
    [3, 60],
    [4, 75],
  ])("%i days of %i minutes hold no free weight", (days, minutes) => {
    const t = planTemplate(
      p0({
        days_per_week: days,
        session_minutes: minutes,
        environment: "gym",
        machines_only: true,
      }),
      "onboarding",
      CATALOG,
    );
    expect(t.status).toBe("ok");
    for (const { e } of exercisesOf(t)) {
      expect(free(e.needs), e.exercise_id).toBe(false);
      expect(e.exercise_id).not.toBe("trap-bar-deadlift");
      if (e.needs.length === 0) expect(traitsOf(e).pattern).toBe("core");
    }
    // The hip keeps its work although no machine is a deadlift.
    expect(
      exercisesOf(t).some(({ e }) => traitsOf(e).pattern === "hip_extension"),
    ).toBe(true);
  });

  test("a favourite with free weights stays possible, a swap stays on machines", () => {
    const profile = p0({
      days_per_week: 3,
      environment: "gym",
      machines_only: true,
      preferred_exercise_ids: ["dumbbell-bench-press"],
    });
    const t = planTemplate(profile, "onboarding", CATALOG);
    expect([
      ...new Set(
        exercisesOf(t)
          .filter(({ e }) => free(e.needs))
          .map(({ e }) => e.exercise_id),
      ),
    ]).toEqual(["dumbbell-bench-press"]);
    const swaps = alternativesFor({
      exerciseId: "leg-press",
      catalog: CATALOG,
      profile,
      place: "gym",
    } as Parameters<typeof alternativesFor>[0]);
    expect(swaps.length).toBeGreaterThan(0);
    for (const e of swaps) expect(free(e.needs), e.exercise_id).toBe(false);
  });
});

describe("the only strength day of a runner", () => {
  const profile = (over = {}) =>
    withRun(
      {
        days_per_week: 1,
        days_total: 5,
        training_days: [5],
        run_placement: "extra",
        strength_level: "advanced",
        session_minutes: 60,
        environment: "gym",
        priority_override: "running",
        ...over,
      },
      {
        runs_per_week: 4,
        run_weekdays: [2, 3, 4, 7],
        run_level: "advanced",
      },
    );
  test("starts with one leg, hip and calves and stays a light day", () => {
    const t = planTemplate(profile(), "onboarding", CATALOG);
    const strength = t.sessions.filter((s) => !s.supplementary);
    expect(strength).toHaveLength(1);
    expect(strength[0]!.leg_load).toBe("light");
    const day = exercisesOf(t);
    const patterns = day.map(({ e }) => traitsOf(e).pattern);
    expect(traitsOf(day[0]!.e).runner_slot_types).toContain(3);
    const upper = patterns.filter((p) => /^(push|pull)_/.test(p));
    expect(upper.length).toBeLessThanOrEqual(3);
    expect(patterns).toContain("calves");
    expect(patterns).toContain("core");
  });
});

describe("the race as a goal", () => {
  const input = {
    known_loads: { "bench-press": { kg: 80, reps: 8 } },
    known_pull_up: { added_kg: 0, reps: 9 },
    running: true,
    plan_exercise_ids: ["bench-press", "pull-up"],
    today: "2026-12-27",
  };
  const race = { distance_m: 21097, target_time_s: null };
  test("comes first, and alone where running comes first", () => {
    expect(suggestSetupGoals({ ...input, race }).map((g) => g.key)).toEqual([
      "run_distance:self",
      "exercise_load:bench-press",
      "exercise_reps:pull-up",
    ]);
    expect(suggestSetupGoals({ ...input, race, running_first: true })).toEqual([
      {
        key: "run_distance:self",
        kind: "run_distance",
        exercise_id: null,
        run_distance_m: null,
        from: null,
        target_value: 21.1,
      },
    ]);
  });
  test("a target time makes it a time goal; without a race the lifts stay", () => {
    expect(
      suggestSetupGoals({
        ...input,
        running_first: true,
        race: { distance_m: 21097, target_time_s: 6900 },
      }),
    ).toMatchObject([
      { key: "run_time_for_distance:21097", target_value: 6900 },
    ]);
    expect(
      suggestSetupGoals({ ...input, running_first: true }).map((g) => g.kind),
    ).toEqual(["exercise_load", "exercise_reps"]);
  });
  test("a race that is over is no goal", () => {
    const training = {
      modules: {
        strength: true,
        running: true,
        mobility: false,
        morning_routine: false,
      },
      run: { goal: "half_marathon", race_date: "2026-10-01" },
    } as unknown as Parameters<typeof suggestionsForSetup>[0];
    expect(suggestionsForSetup(training, [], "2026-12-27")).toEqual([]);
    expect(suggestionsForSetup(training, [], "2026-09-01")).toHaveLength(1);
  });
});

test("intervals name their blocks and rests, a steady run has none", () => {
  const steps = planRunSteps(
    {
      run_type: "threshold_intervals",
      template: { level: 0, minutes: [60, 60] },
    },
    "intermediate",
  )!;
  expect(steps).toHaveLength(3);
  expect(steps[1]).toMatch(
    /^\d × \d+ Min\. laufen .*dazwischen 90 Sek\. traben$/,
  );
  expect(
    planRunSteps(
      { run_type: "base", template: { level: 0, minutes: [40, 60] } },
      "intermediate",
    ),
  ).toBeNull();
});

describe("start weights that fit together", () => {
  const person = {
    sex: "male",
    body_weight_kg: 80,
    experience: "beginner",
    reps: 10,
  } as const;
  const kg = (exercise_id: string, known = {}) =>
    estimateStartLoad({ ...person, exercise_id, known })!;
  test("a named bench press lifts the leg weights in part", () => {
    const known = { "dumbbell-bench-press": { kg: 28, reps: 10 } };
    expect(kg("squat", known)).toBeGreaterThan(kg("squat"));
    expect(kg("squat", known)).toBeLessThanOrEqual(kg("squat") * 1.3 + 2.5);
    expect(kg("squat", { "bench-press": { kg: 25, reps: 10 } })).toBeLessThan(
      kg("squat"),
    );
  });
  test("a named squat still decides the legs alone", () => {
    const squat = { squat: { kg: 80, reps: 10 } };
    expect(
      kg("leg-press", { ...squat, "bench-press": { kg: 100, reps: 10 } }),
    ).toBe(kg("leg-press", squat));
  });
  test("light free weights get no ramp, heavier ones do", () => {
    const ramp = (load_kg: number, load_basis: "total" | "per_implement") =>
      warmupSets({ load_kg, load_basis, reps: 10, step_kg: 2 });
    expect(ramp(10, "total")).toEqual([]);
    expect(ramp(24, "per_implement")).toHaveLength(2);
  });
});

describe("the proposal card", () => {
  const rid = () => randomUUID();
  test("half marathon with one strength day and mobility after it", async () => {
    const service = createFixtureOnboarding({
      dataset: newTrackerDataset(`trk_${rid().slice(0, 8)}`),
      clock: () => new Date("2026-12-27T12:00:00Z"),
    }).onboarding;
    await service.startOnboarding({ request_id: rid() });
    const saved = await service.updateProfile({
      request_id: rid(),
      profile: {
        path: "arnold_plan",
        person: { health_notice: NOTICE },
        training: {
          primary_goal: "general_fitness",
          strength_background: { recent: "regular", years: "1to3" },
          places: ["gym"],
          session_minutes: 60,
          days_per_week: 5,
          training_days: ["fri"],
          priority_override: "running",
          modules: {
            strength: true,
            running: true,
            mobility: true,
            morning_routine: false,
            mobility_sessions: true,
          },
          mobility_placement: "after_strength",
          mobility_focus: ["general"],
          job: "sitting",
          run: {
            goal: "half_marathon",
            race_date: "2027-03-21",
            weekdays: ["tue", "wed", "thu", "sun"],
            background: { recent: "gt10", years: "1to3" },
          },
        },
      } as OnboardingProfilePatch,
    });
    expect(saved.ok, JSON.stringify(saved.error)).toBe(true);
    expect(saved.state!.progress.missing_fields).toEqual([]);
    const built = await (
      service as unknown as {
        buildPlanProposal(i: unknown): Promise<typeof saved>;
      }
    ).buildPlanProposal({ request_id: rid() });
    expect(built.ok, JSON.stringify(built.error)).toBe(true);
    const view = cardViewOf(built.state!, "open", "2026-12-27");
    expect(view.profile.race).toBe("Halbmarathon am 21.03.2027");
    expect(view.goals).toEqual([
      {
        key: "run_distance:self",
        label: "Halbmarathon",
        from: "",
        to: "21,1 km",
      },
    ]);
    const hard = view.plan!.days.filter((d) =>
      d.exercises.some((e) => e.name === "Ablauf"),
    );
    expect(hard.length).toBeGreaterThan(0);
    for (const run of hard)
      expect(run.exercises.flatMap((e) => e.steps ?? []).join("\n")).toMatch(
        /\d × \d+ Min\. .*dazwischen .* traben/,
      );
    const rows = weekTimelineOf(view.plan!)!;
    // The session after strength lies on Friday, not on the first of the days
    // it could follow one; the other one has a day of its own.
    const after = view.plan!.days.find((d) =>
      d.name.startsWith("Mobility nach dem Krafttraining"),
    )!;
    expect(rows[4]!.map((d) => d.id)).toContain(after.id);
    expect(rows.flat().filter((d) => d.id === after.id)).toHaveLength(1);
  });

  afterEach(() => vi.unstubAllGlobals());
  test("reads the stored plan again when it is looked at", () => {
    let hidden = false;
    let time = 0;
    const listeners = new Map<string, () => void>();
    const target = {
      addEventListener: (name: string, f: () => void) => listeners.set(name, f),
      removeEventListener: (name: string) => listeners.delete(name),
    };
    vi.stubGlobal("window", target);
    vi.stubGlobal("document", {
      ...target,
      documentElement: {},
      get visibilityState() {
        return hidden ? "hidden" : "visible";
      },
    });
    const read = vi.fn();
    const stop = onLookedAt(read, () => time);
    listeners.get("focus")!();
    expect(read).toHaveBeenCalledTimes(0);
    time = LOOKED_AT_MS;
    hidden = true;
    listeners.get("visibilitychange")!();
    expect(read).toHaveBeenCalledTimes(0);
    hidden = false;
    listeners.get("visibilitychange")!();
    listeners.get("focus")!();
    expect(read).toHaveBeenCalledTimes(1);
    stop();
    expect(listeners.size).toBe(0);
  });
});
