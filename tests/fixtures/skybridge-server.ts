/**
 * Servers for the browser tests of the card views, four per browser project
 * (`SKYBRIDGE_PORT` and the next three). Synthetic in-memory data only.
 * `SKYBRIDGE_PLANNER=v2` runs the same four servers in the new planning way.
 */
import type { PlannerRoute } from "../../src/server/planner-config";
import { createHttpApp } from "../../src/server/http";
import { newTrackerDataset } from "../../src/server/account/catalog";
import { createFixtureOnboarding } from "../../src/server/onboarding/fixture";
import {
  createFixturePlanning,
  planFixtureDataset,
} from "../../src/server/plan/fixture";

const port = Number(process.env.SKYBRIDGE_PORT ?? 8850);
const planner = (process.env.SKYBRIDGE_PLANNER ?? "v1") as PlannerRoute;
if (planner !== "v1" && planner !== "v2")
  throw new Error('SKYBRIDGE_PLANNER muss "v1" oder "v2" sein.');
const common = {
  planner,
  allowedHosts: ["127.0.0.1", "localhost"],
  allowedOrigins: [] as string[],
};

/** The demo runtime: invented history with runs, goals and watch values. */
createHttpApp({ ...common, env: {} }).listen(port, "127.0.0.1");

/** A new account with the starter catalog, for the setup. */
createHttpApp({
  ...common,
  workoutRuntime: createFixtureOnboarding({
    dataset: newTrackerDataset(planFixtureDataset("empty").config.tracker_id),
    planner,
  }),
}).listen(port + 1, "127.0.0.1");

/** A plan without history, for the adjustment hint (writes of its own). */
createHttpApp({
  ...common,
  workoutRuntime: createFixturePlanning(undefined, { planner }),
}).listen(port + 2, "127.0.0.1");

/** A second new account, for a setup without strength. */
createHttpApp({
  ...common,
  workoutRuntime: createFixtureOnboarding({
    dataset: newTrackerDataset(planFixtureDataset("empty").config.tracker_id),
    planner,
  }),
}).listen(port + 3, "127.0.0.1");
