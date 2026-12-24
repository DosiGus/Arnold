/**
 * Stress test finding 8: pull-ups 4 × 10–16 at a stated maximum of 11 cannot
 * be done. The proposal's repetitions are capped at the user's own figure.
 * Synthetic profiles only.
 */
import { describe, expect, it } from "vitest";
import { cappedPullUpReps, pullUpTooHard } from "../src/analytics/start-load";
import { withStartLoads } from "../src/server/onboarding/start-loads";
import type { OnboardingProfile } from "../src/shared/onboarding-contract";
import { shownPullUps } from "../src/server/plan/shown-pull-ups";
import { planAlternatives } from "../src/server/plan/swaps";
import { FREE_PULL_UPS } from "../src/analytics/start-load";
import type { StoredScaffold } from "../src/analytics/planner/types";
import { proposedPlan, rid, STRENGTH } from "./helpers/v2-proposal";

const profile = {
  person: {},
  training: {
    experience: "intermediate",
    known_pull_up: { added_kg: 0, reps: 11 },
  },
} as unknown as OnboardingProfile;

const planned = (exercise_id: string) => ({
  exercise_id,
  target_sets: 4,
  rep_min: 10,
  rep_max: 16,
  target_rir: 2,
});

describe("pull-up repetitions against the named maximum", () => {
  it("caps a proposal at the maximum less the reps in reserve", () => {
    const [session] = withStartLoads(
      [
        {
          session_name: "Ziehen",
          exercises: [planned("pull-up"), planned("lat-pulldown")],
        },
      ],
      profile,
      [],
    );
    expect(session!.exercises[0]).toMatchObject({ rep_min: 5, rep_max: 9 });
    // Only pull-ups follow the pull-up figure.
    expect(session!.exercises[1]).toMatchObject({ rep_min: 10, rep_max: 16 });
  });

  it("leaves a range that fits, and says nothing without a usable figure", () => {
    const fits = { exercise_id: "chin-up", rep_min: 5, rep_max: 8 };
    expect(cappedPullUpReps(fits, { added_kg: 0, reps: 11 })).toBeNull();
    expect(cappedPullUpReps(planned("pull-up"), null)).toBeNull();
    // With added weight the bodyweight maximum is not known.
    expect(
      cappedPullUpReps(planned("pull-up"), { added_kg: 10, reps: 5 }),
    ).toBeNull();
  });

  it("never goes below one repetition", () => {
    expect(
      cappedPullUpReps(planned("pull-up"), { added_kg: 0, reps: 2 }),
    ).toEqual({ rep_min: 1, rep_max: 1 });
  });
});

describe("a maximum too small for the pull-up (N6)", () => {
  const itemsOf = async (c: Awaited<ReturnType<typeof proposedPlan>>) =>
    (await c.state()).plan!.sessions.flatMap((s) =>
      s.exercises.filter((e) => e.status === "active"),
    );

  it("knows which pull-up the maximum cannot carry", () => {
    const known = (reps: number) => ({ added_kg: 0, reps });
    const weighted = {
      exercise_id: "weighted-pull-up",
      rep_min: 6,
      target_rir: 2,
    };
    expect(pullUpTooHard(weighted, known(5))).toBe(true);
    expect(pullUpTooHard(weighted, known(12))).toBe(false);
    expect(pullUpTooHard(planned("pull-up"), known(2))).toBe(true);
    expect(pullUpTooHard(planned("pull-up"), known(8))).toBe(false);
    expect(pullUpTooHard(planned("lat-pulldown"), known(1))).toBe(false);
    expect(pullUpTooHard(weighted, null)).toBe(false);
  });

  it("proposes and offers no pull-up that is too hard", async () => {
    const c = await proposedPlan({
      ...STRENGTH,
      known_pull_up: { added_kg: 0, reps: 2 },
    });
    const hard = ["pull-up", "chin-up", "weighted-pull-up"];
    for (const item of await itemsOf(c)) {
      expect(hard).not.toContain(item.exercise_id);
      const { alternatives } = await c.service.exerciseAlternatives({
        plan_item_id: item.plan_item_id,
      });
      for (const a of alternatives) expect(hard).not.toContain(a.exercise_id);
    }
  });

  it("caps the repetitions when the draft swaps a pull-up in", async () => {
    const c = await proposedPlan({
      ...STRENGTH,
      known_pull_up: { added_kg: 0, reps: 6 },
    });
    const item = (await itemsOf(c)).find(
      (e) => !/pull-up|chin-up/.test(e.exercise_id) && e.rep_max! >= 10,
    )!;
    const done = await c.edit([
      {
        type: "replace_plan_exercise",
        plan_item_id: item.plan_item_id,
        new_exercise_id: "chin-up",
      },
    ]);
    expect(done.ok).toBe(true);
    const swapped = (await itemsOf(c)).find(
      (e) => e.exercise_id === "chin-up",
    )!;
    expect(swapped.rep_max).toBeLessThanOrEqual(6 - (swapped.target_rir ?? 1));
  });
});

describe("a beginner whose pull-up number nobody knows", () => {
  const PULL_UPS = [
    "pull-up",
    "chin-up",
    "neutral-grip-pull-up",
    "weighted-pull-up",
  ];
  const planOf = async (over: Record<string, unknown>) => {
    const c = await proposedPlan({ ...STRENGTH, ...over }, true);
    return (await c.state())
      .plan!.sessions.flatMap((s) =>
        s.exercises.filter((e) => e.status === "active"),
      )
      .map((e) => e.exercise_id);
  };
  const pullUps = (ids: string[]) => ids.filter((id) => PULL_UPS.includes(id));

  it("is too hard without a number, for a beginner only", () => {
    expect(pullUpTooHard(planned("pull-up"), null, true)).toBe(true);
    expect(pullUpTooHard(planned("pull-up"), null, false)).toBe(false);
    expect(pullUpTooHard(planned("lat-pulldown"), null, true)).toBe(false);
    // A stated number counts, whatever the experience says.
    expect(
      pullUpTooHard(planned("pull-up"), { added_kg: 0, reps: 15 }, true),
    ).toBe(false);
  });

  it("gets the pulldown in the gym", async () => {
    const ids = await planOf({ experience: "beginner" });
    expect(pullUps(ids)).toEqual([]);
    expect(ids.some((id) => id.includes("pulldown"))).toBe(true);
  });

  it("gets a bar exercise that can be made easier at home", async () => {
    const ids = await planOf({
      experience: "beginner",
      environment: "home",
      equipment: ["pull_up_bar", "resistance_bands"],
    });
    expect(pullUps(ids)).toEqual([]);
  });

  it("keeps pull-ups that were asked for", async () => {
    const ids = await planOf({
      experience: "beginner",
      preferred_exercise_ids: ["pull-up"],
    });
    expect(ids).toContain("pull-up");
  });

  it("leaves the plan of an advanced user alone", async () => {
    const ids = await planOf({
      experience: "advanced",
      environment: "home",
      equipment: ["pull_up_bar", "dumbbells", "bench"],
    });
    expect(pullUps(ids).length).toBeGreaterThan(0);
  });
});

describe("a beginner who does pull-ups in training", () => {
  const beginner = async (reps: number | null) => {
    const c = await proposedPlan({ ...STRENGTH, experience: "beginner" }, true);
    if (reps !== null) {
      const logged = await c.runtime.service.execute("log_workout", {
        request_id: rid(),
        workout_date_local: "2026-12-01",
        timezone: "Europe/Berlin",
        session_name: "Freies Training",
        exercises: [
          {
            exercise_id: "pull-up",
            sets: [{ reps }, { reps }, { reps }],
          },
        ],
      });
      expect(logged.ok, JSON.stringify(logged.error)).toBe(true);
    }
    const data = await c.runtime.store.read();
    const scaffold = data.plans.at(-1)!.week_scaffold as Extract<
      StoredScaffold,
      { kind: "planned" }
    >;
    const slot = scaffold.template.sessions
      .flatMap((s) => s.slots)
      .find((s) => s.pattern === "pull_vertical")!;
    const built = await c.runtime.plans.createTrainingPlan({
      request_id: rid(),
      name: "Neuer Plan",
      origin: "ai_proposal",
      sessions: [],
      picks: [{ slot_id: slot.slot_id, exercise_id: "pull-up" }],
    });
    expect(built.ok, JSON.stringify(built.error)).toBe(true);
    const id = built.result!.plan!.version.plan_version_id;
    const after = await c.runtime.store.read();
    const item = after.planItems.find(
      (i) => i.plan_version_id === id && i.slot_id === slot.slot_id,
    )!;
    return { c, data, item, warnings: built.result!.warnings.join(" ") };
  };

  it("keeps the picked pull-up, and is offered it as a swap", async () => {
    const { data, item, warnings } = await beginner(8);
    expect(item.exercise_id).toBe("pull-up");
    expect(warnings).not.toContain("ersetzt");
    expect(shownPullUps(data)).toEqual({ reps: 8 });
    const pulldown = data.planItems.find((i) =>
      i.exercise_id.includes("pulldown"),
    )!;
    const offered = planAlternatives(data, pulldown, { limit: 6 });
    expect(offered.some((e) => FREE_PULL_UPS.has(e.exercise_id))).toBe(true);
  });

  it("keeps them in the setup's own build too", async () => {
    const c = await proposedPlan(
      {
        ...STRENGTH,
        experience: "beginner",
        environment: "home",
        equipment: ["pull_up_bar", "dumbbells", "bench"],
      },
      true,
    );
    const pullUps = async () =>
      (await c.state())
        .plan!.sessions.flatMap((s) => s.exercises)
        .filter((e) => FREE_PULL_UPS.has(e.exercise_id)).length;
    expect(await pullUps()).toBe(0);
    const logged = await c.runtime.service.execute("log_workout", {
      request_id: rid(),
      workout_date_local: "2026-12-01",
      timezone: "Europe/Berlin",
      session_name: "Freies Training",
      exercises: [{ exercise_id: "pull-up", sets: [{ reps: 8 }] }],
    });
    expect(logged.ok, JSON.stringify(logged.error)).toBe(true);
    const again = await c.service.buildPlanProposal({
      request_id: rid(),
      rebuild: true,
    });
    expect(again.ok, JSON.stringify(again.error)).toBe(true);
    expect(await pullUps()).toBeGreaterThan(0);
  });

  it.each([null, 2])("is told when it is replaced (logged: %s)", async (n) => {
    const { data, item, warnings } = await beginner(n);
    expect(FREE_PULL_UPS.has(item.exercise_id)).toBe(false);
    expect(warnings).toContain("wurde durch");
    expect(warnings).toContain("Klimmzüge schafft");
    expect(shownPullUps(data)).toBeNull();
  });

  it("counts pull-ups of the routine trained by, and outweighs an old figure", () => {
    const plan = (status: string) => ({
      plan_version_id: "p1",
      plan_family_id: "f",
      status,
    });
    const data = (workouts: unknown[], status = "active") =>
      ({
        plans: [plan(status)],
        planItems: [
          { plan_version_id: "p1", status: "active", exercise_id: "chin-up" },
        ],
        sets: [],
        workouts,
      }) as never;
    const done = {
      workout_id: "w",
      status: "completed",
      plan_version_id: "p1",
    };
    expect(shownPullUps(data([done]))).not.toBeNull();
    expect(shownPullUps(data([]))).toBeNull();
    expect(shownPullUps(data([done], "draft"))).toBeNull();
    expect(
      pullUpTooHard(planned("pull-up"), { added_kg: 0, reps: 2 }, true, {
        reps: 8,
      }),
    ).toBe(false);
  });
});
