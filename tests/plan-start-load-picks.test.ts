/**
 * Tester finding M5: "Wadenheben mit Langhantel" came with an open weight
 * because the empty bar (20 kg) is more than the answers give. The automatic
 * build now prefers an exercise whose start weight the equipment can reach
 * (machine, dumbbells, bodyweight). Synthetic profiles only.
 */
import { randomUUID } from "node:crypto";
import { describe, expect, it } from "vitest";
import { catalogRow } from "../src/server/account/catalog";
import { createFixtureOnboarding } from "../src/server/onboarding/fixture";
import { planFixtureDataset } from "../src/server/plan/fixture";
import {
  startLoadFloor,
  startLoadReach,
  type StartLoadInput,
} from "../src/analytics/start-load";
import { startsBelowEquipment } from "../src/analytics/planner/candidates";
import type { PlannerProfile } from "../src/analytics/planner/types";
import { STARTER_EXERCISES } from "../src/shared/exercise-starter-catalog";
import { HEALTH_NOTICE_TEXT_VERSION } from "../src/shared/health-notice";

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

const PEOPLE = [
  { sex: "female", body_weight_kg: 55, age_years: 55 },
  { sex: "female", body_weight_kg: 62, age_years: 30 },
  { sex: "male", body_weight_kg: 70, age_years: 62 },
  { sex: "male", body_weight_kg: 82, age_years: 30 },
] as const;

async function build(
  person: (typeof PEOPLE)[number],
  experience: "beginner" | "intermediate",
  goal: "muscle_gain" | "general_fitness",
  days: number,
) {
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
      person: { health_notice: NOTICE, ...person },
      training: {
        primary_goal: goal,
        experience,
        days_per_week: days,
        session_minutes: 60,
        environment: "gym",
      },
    },
  });
  expect(saved.ok, saved.error?.message).toBe(true);
  const built = await service.buildPlanProposal({ request_id: rid() });
  expect(built.ok, JSON.stringify(built.error)).toBe(true);
  return { built, runtime };
}

describe("startsBelowEquipment (M5)", () => {
  /** The reach as the planner profile carries it, for one person. */
  const reachOf = (
    person: Omit<StartLoadInput, "exercise_id" | "reps">,
  ): PlannerProfile => {
    const reach: Record<string, number> = {};
    for (const e of STARTER_EXERCISES) {
      if (e.load_basis === "bodyweight_only" || e.load_basis === "added")
        continue;
      const r = startLoadReach({ ...person, exercise_id: e.exercise_id });
      if (r < 30) reach[e.exercise_id] = r;
    }
    return { start_load_reach: reach } as PlannerProfile;
  };
  const light = reachOf({
    sex: "female",
    body_weight_kg: 58,
    age_years: 55,
    experience: "beginner",
  });

  it("the empty bar is too heavy for a light beginner, a machine is not", () => {
    expect(startsBelowEquipment("barbell-calf-raise", 15, light)).toBe(true);
    expect(startsBelowEquipment("bench-press", 10, light)).toBe(true);
    expect(startsBelowEquipment("standing-calf-raise-machine", 15, light)).toBe(
      false,
    );
    expect(startsBelowEquipment("push-up", 10, light)).toBe(false);
  });

  it("depends on the repetitions: fewer repetitions carry a heavier weight", () => {
    const reach = light.start_load_reach!["barbell-calf-raise"]!;
    expect(startsBelowEquipment("barbell-calf-raise", reach, light)).toBe(
      false,
    );
    expect(startsBelowEquipment("barbell-calf-raise", reach + 1, light)).toBe(
      true,
    );
  });

  it("checks nothing without the reach, and nothing unknown", () => {
    expect(startsBelowEquipment("bench-press", 10, {} as PlannerProfile)).toBe(
      false,
    );
    expect(startsBelowEquipment("own-exercise", 10, light)).toBe(false);
  });

  it("a strong man of 90 kg is not held back by the bar", () => {
    const strong = reachOf({
      sex: "male",
      body_weight_kg: 90,
      age_years: 30,
      experience: "advanced",
    });
    expect(startsBelowEquipment("barbell-calf-raise", 15, strong)).toBe(false);
    expect(startsBelowEquipment("bench-press", 10, strong)).toBe(false);
  });
});

describe("start weight below the equipment's lightest (M5)", () => {
  for (const person of PEOPLE)
    for (const experience of ["beginner", "intermediate"] as const)
      it(`${person.sex} ${person.body_weight_kg} kg ${person.age_years} y, ${experience}: no position the bar cannot carry`, async () => {
        const { built } = await build(person, experience, "muscle_gain", 4);
        const profile = {
          sex: person.sex,
          body_weight_kg: person.body_weight_kg,
          age_years: person.age_years,
          experience,
        };
        const tooHeavy = built
          .state!.plan!.sessions.flatMap((s) => s.exercises)
          .filter(
            (e) =>
              startLoadFloor({
                ...profile,
                exercise_id: e.exercise_id,
                reps: e.rep_max ?? e.rep_min ?? null,
              }) !== null,
          )
          .map((e) => e.exercise_id);
        expect(tooHeavy).toEqual([]);
      });
});
