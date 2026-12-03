/**
 * The two planning ways (ARNOLD_PLANNER_V2) for tests. Tests that create a
 * service directly pass `planner: DEFAULT_PLANNER`; tests that must hold for
 * both ways loop over `PLANNER_MODES`.
 */
import { createFixtureOnboarding } from "../../src/server/onboarding/fixture";
import { createFixturePlanning } from "../../src/server/plan/fixture";
import type { PlannerRoute } from "../../src/server/planner-config";
import { createFixtureLogging } from "../../src/server/workout/fixture";

export const PLANNER_MODES = [
  "v1",
  "v2",
] as const satisfies readonly PlannerRoute[];

export const DEFAULT_PLANNER: PlannerRoute = "v1";

/** Fixture builders that carry the way, for tests over both ways. */
export const planningFixture = (
  { planner }: { planner: PlannerRoute },
  dataset?: Parameters<typeof createFixturePlanning>[0],
  options: NonNullable<Parameters<typeof createFixturePlanning>[1]> = {},
) => createFixturePlanning(dataset, { ...options, planner });

export const loggingFixture = (
  { planner }: { planner: PlannerRoute },
  dataset?: Parameters<typeof createFixtureLogging>[0],
  options: NonNullable<Parameters<typeof createFixtureLogging>[1]> = {},
) => createFixtureLogging(dataset, { ...options, planner });

export const onboardingFixture = (
  { planner }: { planner: PlannerRoute },
  options: NonNullable<Parameters<typeof createFixtureOnboarding>[0]> = {},
) => createFixtureOnboarding({ ...options, planner });
