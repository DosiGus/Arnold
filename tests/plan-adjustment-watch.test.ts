/**
 * W6-02b (ARN-WP, OR-88): `shorten` reads goal, priority, focus groups and
 * leg split from the stored scaffold of the version, and the month's sessions
 * come from `planTemplate`. Route v2 only (route v1 is unchanged and covered
 * by `plan-adjustments.test.ts`). The short session is read back the way the
 * watch gets it (`buildDirectory`, `buildSession`). All data is synthetic.
 */
import { describe, expect, it, vi } from "vitest";
import { harness, type Harness } from "./fixtures/arnold-plan";
import { V2_PROFILES } from "./fixtures/plan-rules-v2-profiles";
import { planFixtureDataset } from "../src/server/plan/fixture";
import { newTrackerDataset } from "../src/server/account/catalog";
import { planTemplate } from "../src/analytics/planner/template";
import { buildStoredScaffold } from "../src/server/plan/scaffold";
import { catalogForPlanner } from "../src/server/plan/planner-profile";
import {
  adjustedSessionsV2,
  sessionsOfVersion,
  trainingView,
} from "../src/server/plan/adjustment-rules";
import { buildDirectory, buildSession } from "../src/server/watch/plan";
import {
  WARMUP_BASE_MIN,
  WARMUP_SHORT_MIN,
} from "../src/analytics/planner/constants";
import * as shortenModule from "../src/analytics/planner/shorten";
import {
  PlanAdjustmentWriteResponseSchema,
  type PlanAdjustmentWriteOperation,
} from "../src/shared/plan-adjustment-contract";
import type { ArnoldDataset } from "../src/shared/arnold-schema-v1";

const NOW = "2026-11-17T09:00:00Z";
const TZ = "Europe/Berlin";
let requests = 0;
const rid = () => `adjw-${++requests}`;

/** The plan fixture with a planned scaffold stored on its active version. */
function withScaffold(profileIndex = 0) {
  const dataset: ArnoldDataset = planFixtureDataset("active_ppl");
  const catalog = catalogForPlanner(dataset);
  const built = buildStoredScaffold({
    profile: V2_PROFILES[profileIndex]!.profile,
    mode: "onboarding",
    catalog,
    plan_start_local: NOW.slice(0, 10),
    now: new Date(NOW),
  });
  if (built.status !== "ok") throw new Error(built.status);
  const plans = dataset.plans.map((p) =>
    p.plan_version_id === "pfx-v2"
      ? { ...p, week_scaffold: built.scaffold }
      : p,
  );
  return { dataset: { ...dataset, plans }, scaffold: built.scaffold, catalog };
}

async function write(
  h: Harness,
  operation: PlanAdjustmentWriteOperation,
  input: Record<string, unknown>,
) {
  return PlanAdjustmentWriteResponseSchema.parse(
    await h.plans.adjustments.execute(operation, input),
  );
}

async function create(h: Harness, input: Record<string, unknown>) {
  const response = await write(h, "create_plan_adjustment", {
    request_id: rid(),
    timezone: TZ,
    ...input,
  });
  expect(
    response.error,
    `${response.error?.code} ${response.error?.message}`,
  ).toBeNull();
  return response.result!.plan_adjustment;
}

describe("shorten from the stored scaffold (W6-02b, route v2)", () => {
  it("hands goal, priority, focus groups and leg split of the scaffold to shorten", async () => {
    const { dataset, scaffold } = withScaffold();
    const spy = vi.spyOn(shortenModule, "shorten");
    try {
      const h = harness("active_ppl", { now: NOW, planner: "v2", dataset });
      await create(h, { kind: "today", minutes_per_session: 30 });
      expect(spy).toHaveBeenCalled();
      const request = spy.mock.calls[0]![0];
      expect(request.goal).toBe(scaffold.profile.primary_goal);
      expect(request.priority).toBe(scaffold.template.priority);
      expect(request.focus_muscle_groups).toEqual(
        scaffold.profile.focus_muscle_groups,
      );
      expect(request.leg_split).toBe(scaffold.template.leg_split);
    } finally {
      spy.mockRestore();
    }
  });

  it("without a planned scaffold: as before, careful defaults", async () => {
    const spy = vi.spyOn(shortenModule, "shorten");
    try {
      const h = harness("active_ppl", { now: NOW, planner: "v2" });
      await create(h, { kind: "today", minutes_per_session: 30 });
      const request = spy.mock.calls[0]![0];
      expect(request.priority).toBe("strength");
      expect(request.focus_muscle_groups).toEqual([]);
      expect(request.leg_split).toBe(false);
    } finally {
      spy.mockRestore();
    }
  });

  it("the short session reaches the watch as cut: same exercises, within the minutes", async () => {
    const { dataset } = withScaffold();
    const h = harness("active_ppl", { now: NOW, planner: "v2", dataset });
    const view = await create(h, { kind: "today", minutes_per_session: 30 });
    const confirmed = await write(h, "confirm_plan_adjustment", {
      request_id: rid(),
      plan_adjustment_id: view.adjustment.plan_adjustment_id,
      expected_row_revision: view.adjustment.row_revision,
    });
    expect(confirmed.error).toBeNull();
    const during = trainingView(await h.dataset(), new Date(NOW));
    const directory = buildDirectory(during, "de", "v2");
    expect(directory.p).toBe(view.adjustment.plan_version_id);
    const day = directory.days.find(
      (d) => d.id === view.sessions[0]!.session_id,
    )!;
    expect(day).toBeDefined();
    // The view reads the cut with the short warm-up of F64 step 2 (a
    // recommendation, not stored); the watch's directory counts the stored
    // items with the normal warm-up. So the watch shows at most the difference
    // more than the budget, never less than the view.
    expect(view.sessions[0]!.minutes!).toBeLessThanOrEqual(30);
    expect(day.m).toBeGreaterThanOrEqual(view.sessions[0]!.minutes!);
    expect(day.m).toBeLessThanOrEqual(30 + WARMUP_BASE_MIN - WARMUP_SHORT_MIN);
    const payload = buildSession(during, day.id, "de");
    expect(payload.items.length).toBe(view.sessions[0]!.exercises.length);
    expect(payload.items.length).toBeGreaterThan(0);
    expect(view.shortened![0]!.fits).toBe(true);
  });

  it("the month's sessions are built from planTemplate when the scaffold allows it", () => {
    // The full starter catalog, so the template has slots; the plan's
    // positions take the template's representatives, so slots find them.
    const full = newTrackerDataset("arnold-adjw-tracker");
    const catalog = catalogForPlanner(full);
    const profile = V2_PROFILES[0]!.profile;
    const built = buildStoredScaffold({
      profile,
      mode: "onboarding",
      catalog,
      plan_start_local: NOW.slice(0, 10),
      now: new Date(NOW),
    });
    if (built.status !== "ok") throw new Error(built.status);
    const scaffold = built.scaffold;
    const representatives = [
      ...new Set(
        planTemplate(
          { ...profile, session_minutes: 30, days_per_week: 2 },
          "rebuild",
          catalog,
        ).sessions.flatMap((t) =>
          t.slots.map((slot) => slot.representative_id!).filter(Boolean),
        ),
      ),
    ];
    expect(representatives.length).toBeGreaterThan(3);
    const fixture = planFixtureDataset("active_ppl");
    const items = fixture.planItems
      .filter((i) => i.plan_version_id === "pfx-v2")
      .map((item, i) => ({
        ...item,
        exercise_id: representatives[i % representatives.length]!,
      }));
    const base = sessionsOfVersion(items, "pfx-v2");
    const exercises = new Map(full.exercises.map((e) => [e.exercise_id, e]));
    const request = {
      kind: "month" as const,
      minutes_per_session: null,
      sessions_per_week: 2,
      replacements: [],
      remove_exercise_ids: [],
      lighter: false,
    };
    const context = {
      goal: null,
      catalog: new Map(catalog.map((e) => [e.exercise_id, e])),
      scaffold,
    };
    const outcome = adjustedSessionsV2(base, exercises, request, null, context);
    if (typeof outcome === "string") throw new Error(outcome);
    expect(outcome.maintenance_source).toBe("template");
    expect(outcome.sessions.length).toBeGreaterThan(0);
    expect(outcome.shortened).toHaveLength(outcome.sessions.length);
    for (const s of outcome.shortened) expect(s.result.fits).toBe(true);
    // Nothing outside the plan is introduced.
    const own = new Set(items.map((i) => i.exercise_id));
    for (const s of outcome.sessions)
      for (const i of s.items) expect(own.has(i.exercise_id)).toBe(true);
    // Without the scaffold the pool of the plan is used, as in W6-02.
    const plain = adjustedSessionsV2(base, exercises, request, null, {
      ...context,
      scaffold: null,
    });
    if (typeof plain === "string") throw new Error(plain);
    expect(plain.maintenance_source).toBe("pool");
  });

  it("the month through the service: short full-body sessions within 30 minutes", async () => {
    const { dataset } = withScaffold();
    const h = harness("active_ppl", { now: NOW, planner: "v2", dataset });
    const view = await create(h, { kind: "month" });
    expect(view.sessions.length).toBeGreaterThan(0);
    for (const s of view.sessions) expect(s.minutes!).toBeLessThanOrEqual(30);
    expect(view.shortened).toHaveLength(view.sessions.length);
  });
});
