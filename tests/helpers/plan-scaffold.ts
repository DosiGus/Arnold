/**
 * W3-07a: planned scaffolds and `createFromScaffold` inputs for the service
 * tests. Synthetic only: the planner's B cases over a new tracker's starter
 * catalog.
 */
import { newTrackerDataset } from "../../src/server/account/catalog";
import { buildPlanFromPicks } from "../../src/server/plan/build-from-picks";
import { catalogForPlanner } from "../../src/server/plan/planner-profile";
import {
  buildStoredScaffold,
  type PlannedScaffold,
} from "../../src/server/plan/scaffold";
import type { CreateFromScaffoldInput } from "../../src/server/plan/service";
import { B_CASES, MON } from "../analytics-week-planner-fixtures";

const NOW = new Date("2026-12-04T09:00:00Z");

/** A new tracker: the whole starter catalog, no plan. */
export const SCAFFOLD_DATASET = newTrackerDataset(
  "arnold-plan-fixture-tracker",
);
export const SCAFFOLD_CATALOG = catalogForPlanner(SCAFFOLD_DATASET);

/** A planned scaffold of a B case over the starter catalog. */
export function scaffoldOf(id: string): PlannedScaffold {
  const c = B_CASES.find((b) => b.id === id)!;
  const built = buildStoredScaffold({
    profile: c.profile,
    mode: c.mode,
    catalog: SCAFFOLD_CATALOG,
    plan_start_local: c.start ?? MON,
    now: NOW,
  });
  if (built.status !== "ok") throw new Error(`${id}: ${built.status}`);
  return built.scaffold;
}

/** The input of `createFromScaffold` for a scaffold without picks. */
export function inputOf(
  scaffold: PlannedScaffold,
  over: Partial<CreateFromScaffoldInput> = {},
): CreateFromScaffoldInput {
  return {
    request_id: "cfs-1",
    scaffold,
    built: buildPlanFromPicks(scaffold, [], SCAFFOLD_CATALOG),
    overrides: [],
    origin: "ai_proposal",
    name: "Plan aus dem Gerüst",
    ...over,
  };
}
