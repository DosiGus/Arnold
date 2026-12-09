/**
 * Owner decision 09.12.2026 (K2): an area the user spares excludes the
 * exercises that load it highly, in the automatic build and in every offered
 * swap. Medium load stays possible and is marked for the user.
 * Synthetic profiles only.
 */
import { randomUUID } from "node:crypto";
import { describe, expect, it } from "vitest";
import { catalogRow } from "../src/server/account/catalog";
import { createFixtureOnboarding } from "../src/server/onboarding/fixture";
import { planFixtureDataset } from "../src/server/plan/fixture";
import {
  mediumLoadAreas,
  traitsOf,
} from "../src/analytics/planner/exercise-traits";
import { catalogForPlanner } from "../src/server/plan/planner-profile";
import { STARTER_EXERCISES } from "../src/shared/exercise-starter-catalog";
import { HEALTH_NOTICE_TEXT_VERSION } from "../src/shared/health-notice";
import type {
  BodyArea,
  PlanProposalDetails,
} from "../src/shared/onboarding-contract";

const AREAS: BodyArea[] = [
  "shoulder",
  "elbow",
  "wrist",
  "neck",
  "lower_back",
  "hip",
  "knee",
  "ankle",
];
const rid = () => randomUUID();
const NOTICE = {
  acknowledge: true,
  text_version: HEALTH_NOTICE_TEXT_VERSION,
  adult_confirmed: true,
} as const;

const dataset = () => ({
  ...planFixtureDataset("empty"),
  exercises: STARTER_EXERCISES.map((e) =>
    catalogRow(e, "2026-01-01T00:00:00Z"),
  ),
});

const TRAININGS = {
  gym: {
    primary_goal: "muscle_gain",
    experience: "intermediate",
    days_per_week: 4,
    session_minutes: 60,
    environment: "gym",
  },
  home: {
    primary_goal: "general_fitness",
    experience: "beginner",
    days_per_week: 3,
    session_minutes: 45,
    environment: "home",
    equipment: ["dumbbells", "resistance_bands"],
  },
  bodyweight: {
    primary_goal: "fat_loss",
    experience: "beginner",
    days_per_week: 2,
    session_minutes: 30,
    environment: "home",
  },
} as const;

async function buildWith(area: BodyArea, kind: keyof typeof TRAININGS) {
  const runtime = createFixtureOnboarding({
    planner: "v2",
    dataset: dataset(),
    clock: () => new Date("2026-12-03T10:00:00Z"),
  });
  const service = runtime.onboarding;
  await service.startOnboarding({ request_id: rid() });
  const saved = await service.updateProfile({
    request_id: rid(),
    profile: {
      path: "arnold_plan",
      person: { health_notice: NOTICE, protect_areas: [area] },
      training: TRAININGS[kind],
    },
  });
  expect(saved.ok, saved.error?.message).toBe(true);
  const brief = await service.getBrief({});
  const built = await service.buildPlanProposal({ request_id: rid() });
  expect(built.ok, JSON.stringify(built.error)).toBe(true);
  const data = await runtime.store.read();
  const items = data.planItems.filter(
    (i) => i.plan_version_id === built.state!.plan!.plan_version_id,
  );
  return {
    brief,
    items,
    data,
    service,
    plan: built.state!.plan!,
    proposal: (built.state as { proposal?: PlanProposalDetails | null })
      .proposal,
  };
}

const traitsById = new Map(
  catalogForPlanner(dataset()).map((e) => [e.exercise_id, traitsOf(e)]),
);
const level = (id: string, area: BodyArea) =>
  traitsById.get(id)?.area_load[area]?.level;

describe.each(AREAS)("protected area %s", (area) => {
  it.each(Object.keys(TRAININGS) as Array<keyof typeof TRAININGS>)(
    "automatic build (%s) and offered swaps carry no high load",
    async (kind) => {
      const { brief, items, service, plan, proposal } = await buildWith(
        area,
        kind,
      );
      // The card marks exactly the exercises that load the area a little.
      const marked = new Map(
        (proposal?.sessions ?? []).flatMap((s) =>
          s.exercises.map((e) => [e.plan_item_id, e.spared_areas ?? []]),
        ),
      );
      expect(proposal, "proposal details").toBeTruthy();
      // No session is named after an exercise the spared area takes out.
      for (const session of plan.sessions)
        expect(session.session_name).not.toMatch(/Kniebeuge|Hüftbeuge/);
      for (const item of items.filter((i) => i.status === "active"))
        expect(marked.get(item.plan_item_id) ?? [], item.exercise_id).toEqual(
          mediumLoadAreas(item.exercise_id, [area]),
        );
      expect(items.length).toBeGreaterThan(0);
      for (const item of items)
        expect(
          level(item.exercise_id, area),
          `${item.exercise_id} is in the plan`,
        ).not.toBe("high");
      for (const session of brief.week_plan!.sessions)
        for (const slot of session.slots)
          for (const candidate of slot.candidates)
            expect(
              level(candidate.exercise_id, area),
              `${candidate.exercise_id} is offered`,
            ).not.toBe("high");
      // Swap offers of the card: no high load either, for every position.
      for (const session of plan.sessions)
        for (const exercise of session.exercises) {
          const found = await service.exerciseAlternatives({
            plan_item_id: exercise.plan_item_id,
          });
          for (const alternative of found.alternatives)
            expect(
              level(alternative.exercise_id, area),
              `${alternative.exercise_id} is offered as a swap`,
            ).not.toBe("high");
        }
    },
  );
});

describe("mediumLoadAreas: what the card marks", () => {
  it("lists the spared areas an exercise loads moderately, nothing else", () => {
    expect(mediumLoadAreas("leg-press", ["knee", "shoulder"])).toEqual([
      "knee",
    ]);
    expect(mediumLoadAreas("step-up", ["knee", "hip"])).toEqual([
      "knee",
      "hip",
    ]);
    expect(mediumLoadAreas("leg-press", ["shoulder"])).toEqual([]);
    expect(mediumLoadAreas("leg-press", [])).toEqual([]);
    // High is never in a plan and so never marked; an own exercise has no table row.
    expect(mediumLoadAreas("squat", ["knee"])).toEqual([]);
    expect(mediumLoadAreas("my-own-exercise", ["knee"])).toEqual([]);
  });
});

describe("load tags of the knee (owner decision 09.12.2026)", () => {
  it("squats, lunges, Nordic curls and jumps are high, leg press and step-ups medium", () => {
    for (const id of [
      "squat",
      "goblet-squat",
      "bodyweight-squat",
      "hack-squat",
      "lunge",
      "reverse-lunge",
      "bodyweight-reverse-lunge",
      "split-squat",
      "bulgarian-split-squat",
      "bodyweight-bulgarian-split-squat",
      "dumbbell-curtsy-lunge",
      "nordic-curl",
      "band-assisted-nordic-curl",
      "jump-squat",
      "box-jump",
    ])
      expect(level(id, "knee"), id).toBe("high");
    for (const id of [
      "leg-press",
      "step-up",
      "bodyweight-step-up",
      "terminal-knee-extension",
    ])
      expect(level(id, "knee"), id).toBe("medium");
  });
});
