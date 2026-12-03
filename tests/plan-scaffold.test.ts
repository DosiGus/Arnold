/**
 * W3-06 (ARN-WP): the stored week scaffold. Properties only, no planner
 * numbers (OR-55 F15): the planner suite owns the figures.
 */
import { describe, expect, it } from "vitest";
import { PLANNER_VERSION } from "../src/analytics/planner/version";
import {
  ScaffoldBindingError,
  bindSessions,
  buildStoredScaffold,
  inputsHash,
  scaffoldSummary,
  standardState,
  type PlannedScaffold,
} from "../src/server/plan/scaffold";
import { ScaffoldSummarySchema } from "../src/shared/plan-contract";
import type { PlannerProfile } from "../src/analytics/planner/types";
import {
  B_CASES,
  CATALOG,
  MON,
  p0,
  withRun,
} from "./analytics-week-planner-fixtures";

const NOW = new Date("2026-12-04T09:00:00Z");

function planned(profile: PlannerProfile, start = MON): PlannedScaffold {
  const built = buildStoredScaffold({
    profile,
    mode: "rebuild",
    catalog: CATALOG,
    plan_start_local: start,
    now: NOW,
  });
  if (built.status !== "ok") throw new Error(built.status);
  return built.scaffold;
}

describe("inputs_hash (R-F77-01)", () => {
  it("is stable against the order of the set fields", () => {
    const a = p0({
      training_days: [1, 3, 5],
      equipment: ["dumbbells", "bench", "barbell"],
      focus_muscle_groups: ["chest", "back"],
      preferred_exercise_ids: ["b", "a"],
      avoided_exercise_ids: ["y", "x"],
      protect_areas: ["knee", "elbow"],
      mobility: {
        stiff_areas: ["hips", "neck"],
        morning_minutes: 10,
        morning_weekdays: [7, 1, 3],
        sessions_per_week: null,
        sessions_minutes: null,
        placement: null,
      },
    });
    const b: PlannerProfile = {
      ...a,
      training_days: [5, 1, 3],
      equipment: ["barbell", "dumbbells", "bench"],
      focus_muscle_groups: ["back", "chest"],
      preferred_exercise_ids: ["a", "b"],
      avoided_exercise_ids: ["x", "y"],
      protect_areas: ["elbow", "knee"],
      mobility: { ...a.mobility!, morning_weekdays: [3, 7, 1] },
    };
    expect(inputsHash(a)).toMatch(/^[0-9a-f]{64}$/);
    expect(inputsHash(b)).toBe(inputsHash(a));
    // The order of the stiff areas is a priority and counts (4.3 Nr. 4).
    const reordered = {
      ...a,
      mobility: { ...a.mobility!, stiff_areas: ["neck", "hips"] },
    };
    expect(inputsHash(reordered)).not.toBe(inputsHash(a));
    expect(inputsHash({ ...a, session_minutes: 45 })).not.toBe(inputsHash(a));
  });

  it("is the hash of the stored profile", () => {
    const scaffold = planned(p0());
    expect(scaffold.inputs_hash).toBe(inputsHash(scaffold.profile));
  });
});

describe("buildStoredScaffold", () => {
  it("stores template, standard week, reference load and versions; bindings stay empty", () => {
    for (const c of B_CASES.filter((b) =>
      ["B01", "B02", "B22"].includes(b.id),
    )) {
      const scaffold = planned(c.profile, c.start ?? MON);
      expect(scaffold).toMatchObject({
        format: 1,
        kind: "planned",
        planner_version: PLANNER_VERSION,
        bindings: {},
        created_at_utc: NOW.toISOString(),
      });
      expect(scaffold.template.status).toBe("ok");
      expect(scaffold.standard_week.days).toHaveLength(7);
      expect(scaffold.reference_load_au).toBe(
        scaffold.standard_week.planned_load_au,
      );
    }
  });

  it("the standard week does not depend on the day of the week the plan starts", () => {
    const monday = planned(p0(), MON);
    const friday = planned(p0(), "2026-12-11");
    expect(friday.standard_week).toEqual(monday.standard_week);
    expect(standardState(monday.template, "2026-12-11")).toEqual(
      standardState(monday.template, MON),
    );
  });

  it("keeps the reference load free of mobility (0 AU)", () => {
    const base = p0();
    const mobility = p0({
      modules: { ...base.modules, mobility: true, morning_routine: true },
      mobility: {
        stiff_areas: ["hips"],
        morning_minutes: 10,
        morning_weekdays: [1, 2, 3, 4, 5, 6, 7],
        sessions_per_week: null,
        sessions_minutes: null,
        placement: null,
      },
    });
    const without = planned(base);
    const withMobility = planned(mobility);
    expect(withMobility.template.mobility.length).toBeGreaterThan(0);
    expect(withMobility.reference_load_au).toBe(without.reference_load_au);
  });

  it("plans an old account without run_placement as a rebuild with an assumption", () => {
    const old = withRun({ run_placement: null });
    const rebuild = buildStoredScaffold({
      profile: old,
      mode: "rebuild",
      catalog: CATALOG,
      plan_start_local: MON,
      now: NOW,
    });
    expect(rebuild.status).toBe("ok");
    if (rebuild.status !== "ok") return;
    expect(rebuild.template.assumptions.map((a) => a.field)).toContain(
      "run_placement",
    );
    // In the setup the same gap is a question, not an assumption.
    const onboarding = buildStoredScaffold({
      profile: old,
      mode: "onboarding",
      catalog: CATALOG,
      plan_start_local: MON,
      now: NOW,
    });
    expect(onboarding.status).toBe("needs_input");
  });

  it("returns a template with needs_input instead of throwing on content", () => {
    const built = buildStoredScaffold({
      profile: p0({ health_notice: null }),
      mode: "onboarding",
      catalog: CATALOG,
      plan_start_local: MON,
      now: NOW,
    });
    expect(built.status).toBe("needs_input");
    if (built.status === "needs_input")
      expect(built.template.missing.length).toBeGreaterThan(0);
  });

  it("gives an own plan the analysis scaffold (F78)", () => {
    const built = buildStoredScaffold({
      profile: p0({ path: "own_plan" }),
      mode: "rebuild",
      catalog: CATALOG,
      plan_start_local: MON,
      now: NOW,
    });
    expect(built).toEqual({
      status: "analysis",
      scaffold: {
        format: 1,
        kind: "analysis",
        reason: "own_plan",
        planner_version: PLANNER_VERSION,
        created_at_utc: NOW.toISOString(),
      },
    });
  });
});

describe("bindSessions", () => {
  const scaffold = planned(B_CASES.find((b) => b.id === "B22")!.profile);
  const t = scaffold.template;

  it("binds every kind with its prefix", () => {
    const ids = (keys: string[], p: string) =>
      Object.fromEntries(keys.map((k, i) => [k, `${p}-${i}`]));
    const bound = bindSessions(scaffold, {
      strength: ids(
        t.sessions.map((s) => s.session_key),
        "sess",
      ),
      runs: ids(
        t.runs.map((r) => r.run_slot_id),
        "run",
      ),
      cardio: ids(
        t.cardio.map((c) => c.cardio_slot_id),
        "cardio",
      ),
      mobility: ids(
        t.mobility.map((m) => m.mobility_slot_id),
        "mob",
      ),
    });
    const keys = Object.keys(bound.bindings);
    expect(keys.length).toBe(
      t.sessions.length + t.runs.length + t.cardio.length + t.mobility.length,
    );
    for (const key of keys) expect(key).toMatch(/^[srcm]:/);
    for (const s of t.sessions)
      expect(bound.bindings[`s:${s.session_key}`]).toBeDefined();
    for (const r of t.runs)
      expect(bound.bindings[`r:${r.run_slot_id}`]).toBeDefined();
    // The input scaffold is not changed.
    expect(scaffold.bindings).toEqual({});
  });

  it("fails closed on an unknown key or a session bound twice", () => {
    expect(() => bindSessions(scaffold, { strength: { nope: "x" } })).toThrow(
      ScaffoldBindingError,
    );
    const [a, b] = t.sessions;
    if (a && b)
      expect(() =>
        bindSessions(scaffold, {
          strength: { [a.session_key]: "same", [b.session_key]: "same" },
        }),
      ).toThrow(ScaffoldBindingError);
  });
});

describe("scaffoldSummary", () => {
  it("shows days and leg load, never the profile", () => {
    const scaffold = planned(p0());
    const summary = scaffoldSummary(scaffold, CATALOG);
    expect(ScaffoldSummarySchema.parse(summary)).toEqual(summary);
    expect(summary.days).toHaveLength(7);
    expect(summary.slots_without_candidates).toEqual([]);
    expect(JSON.stringify(summary)).not.toContain("health_notice");
    expect(
      scaffoldSummary({
        format: 1,
        kind: "analysis",
        reason: "imported",
        planner_version: PLANNER_VERSION,
        created_at_utc: NOW.toISOString(),
      }),
    ).toEqual({ kind: "analysis", planner_version: PLANNER_VERSION });
  });
});
