/**
 * W4-04: editor context with places and the rebuild of `create_training_plan`
 * from the week scaffold (route v2), route v1 unchanged, and the focus of the
 * run week from the scaffold's priority (E5 W4-5, Fehler 3).
 *
 * Synthetic only: planner profiles of E5 1.2 over a new tracker's starter
 * catalog; no real training data.
 */
import { describe, expect, it } from "vitest";
import { CANDIDATES_MAX } from "../src/analytics/planner/candidates";
import type { PlannerProfile } from "../src/analytics/planner/types";
import type { PlannerProfileSource } from "../src/server/plan/planner-profile";
import {
  buildWeekSetup,
  defaultFocus,
  scaffoldFocus,
} from "../src/server/run/week";
import type {
  ArnoldDataset,
  ArnoldRunProfile,
} from "../src/shared/arnold-schema-v1";
import { PlanContextSchema } from "../src/shared/plan-contract";
import { B_CASES, p0, withRun } from "./analytics-week-planner-fixtures";
import { harness, NO_SETUP, session } from "./fixtures/arnold-plan";
import { SCAFFOLD_DATASET } from "./helpers/plan-scaffold";

const sourceOf = (profile: PlannerProfile): PlannerProfileSource => ({
  profileFor: async () => ({ ok: true, profile }),
});

/** A new tracker in route v2 whose setup gives `profile`. */
const v2 = (profile: PlannerProfile = p0(), dataset = SCAFFOLD_DATASET) =>
  harness("empty", {
    dataset: structuredClone(dataset),
    profileSource: sourceOf(profile),
  });

let requests = 0;
const rid = () => `w404-${++requests}`;

const planRow = (dataset: ArnoldDataset, id: string) =>
  dataset.plans.find((p) => p.plan_version_id === id)!;

/** Muscle gain with the run goal "fit bleiben" (E5 W4-5). */
const MUSCLE_GAIN_FIT_RUN = withRun({}, { goal: "fitness" });

describe("get_plan_editor_context in route v2", () => {
  it("lists the places of the current profile with at most 8 candidates each", async () => {
    const h = v2();
    const context = PlanContextSchema.parse(await h.plans.context({}));
    expect(context.planner_route).toBe("v2");
    const slots = context.slots!;
    expect(slots.length).toBeGreaterThan(0);
    expect(new Set(slots.map((s) => s.slot_id)).size).toBe(slots.length);
    for (const slot of slots) {
      expect(slot.candidates.length, slot.slot_id).toBeLessThanOrEqual(
        CANDIDATES_MAX,
      );
      expect(slot.sets, slot.slot_id).toBeGreaterThan(0);
      expect(slot.reps === null || slot.target_seconds === null).toBe(true);
    }
    // The gym catalog offers more than eight on some place: the cut holds.
    expect(Math.max(...slots.map((s) => s.candidates.length))).toBe(
      CANDIDATES_MAX,
    );
  });

  it("follows the current profile, not a stored plan", async () => {
    const three = await v2(p0({ days_per_week: 3 })).plans.context({});
    const four = await v2(p0({ days_per_week: 4 })).plans.context({});
    const sessions = (c: typeof three) =>
      new Set(c.slots!.map((s) => s.session_key)).size;
    expect(sessions(three)).toBe(3);
    expect(sessions(four)).toBe(4);
  });

  it("gives no places without a setup or for the user's own plan", async () => {
    const none = harness("empty", {
      dataset: structuredClone(SCAFFOLD_DATASET),
      profileSource: NO_SETUP,
    });
    expect((await none.plans.context({})).slots).toEqual([]);
    const own = await v2(p0({ path: "own_plan" })).plans.context({});
    expect(own.slots).toEqual([]);
    expect(own.planner_route).toBe("v2");
  });
});

describe("unchanged parts", () => {
  const h = () =>
    harness("active_ppl", {
      profileSource: NO_SETUP,
    });

  it("names the route and the places only in route v2", async () => {
    const context = await h().plans.context({});
    expect(context.planner_route).toBe("v2");
    expect(context.slots).toEqual([]);
    expect(context.exercises.length).toBeGreaterThan(0);
  });

  it("builds a plan from sessions as before, without a scaffold", async () => {
    const harnessed = h();
    const result = await harnessed.ok("create_training_plan", {
      request_id: rid(),
      name: "Eigener Aufbau",
      sessions: [session("Training A")],
    });
    const row = planRow(
      await harnessed.dataset(),
      result.plan!.version.plan_version_id,
    );
    expect(row.week_scaffold ?? null).toBeNull();
  });
});

describe("create_training_plan in route v2", () => {
  it("builds the plan from picks: slot_id, chosen exercise, runs and cardio from the scaffold", async () => {
    // Strength with runs (B22); runs and own cardio come from the scaffold.
    const profile = B_CASES.find((c) => c.id === "B22")!.profile;
    const h = v2(profile);
    const slots = (await h.plans.context({})).slots!;
    const slot = slots.find((s) => s.candidates.length > 1)!;
    const chosen = slot.candidates[1]!.exercise_id;
    const result = await h.ok("create_training_plan", {
      request_id: rid(),
      name: "Neubau",
      sessions: [],
      picks: [{ slot_id: slot.slot_id, exercise_id: chosen }],
    });
    const version = result.plan!.version;
    expect(version.status).toBe("draft");
    const dataset = await h.dataset();
    const row = planRow(dataset, version.plan_version_id);
    expect(row.week_scaffold?.kind).toBe("planned");
    const items = dataset.planItems.filter(
      (i) => i.plan_version_id === version.plan_version_id,
    );
    expect(items.length).toBeGreaterThan(0);
    for (const item of items)
      expect(item.slot_id, item.plan_item_id).toBeTruthy();
    const picked = items.find((i) => i.slot_id === slot.slot_id)!;
    expect(picked.exercise_id).toBe(chosen);
    if (row.week_scaffold?.kind === "planned") {
      expect(row.week_scaffold.template.runs.length).toBeGreaterThan(0);
      expect(
        dataset.planRunSessions.filter(
          (r) => r.plan_version_id === version.plan_version_id,
        ).length,
      ).toBe(row.week_scaffold.template.runs.length);
      expect(
        (dataset.planCardioSessions ?? []).filter(
          (c) => c.plan_version_id === version.plan_version_id,
        ).length,
      ).toBe(row.week_scaffold.template.cardio.length);
    }
    // Stored with findings; only activation blocks.
    expect(result.validation).toBeDefined();
  });

  it("rebuilds in the same family; the plan rules offer leads to a draft and a comparison", async () => {
    // An old plan without a scaffold (built from sessions, as before).
    const h = v2();
    const created = await h.ok("create_training_plan", {
      request_id: rid(),
      name: "Altplan",
      sessions: [
        session(
          "Ganzkörper",
          SCAFFOLD_DATASET.exercises.slice(0, 2).map((e) => e.exercise_id),
        ),
      ],
    });
    const altplan = created.plan!.version;
    await h.ok("activate_training_plan", {
      request_id: rid(),
      plan_version_id: altplan.plan_version_id,
      expected_row_revision: altplan.row_revision,
      confirmation: {
        plan_version_id: altplan.plan_version_id,
        row_revision: altplan.row_revision,
        confirmed: true,
      },
    });
    h.advance();
    const context = await h.plans.context({});
    expect(context.plan?.plan_version_id).toBe(altplan.plan_version_id);
    expect(context.slots!.length).toBeGreaterThan(0);
    const result = await h.ok("create_training_plan", {
      request_id: rid(),
      name: "Altplan mit Regeln",
      sessions: [],
      picks: [],
      plan_family_id: altplan.plan_family_id,
    });
    const draft = result.plan!.version;
    expect(draft.status).toBe("draft");
    expect(draft.plan_family_id).toBe(altplan.plan_family_id);
    expect(draft.version_no).toBe(altplan.version_no + 1);
    // The old plan stays active until the user confirms.
    expect((await h.plans.context({})).active_plan_version_id).toBe(
      altplan.plan_version_id,
    );
    const comparison = await h.plans.compare({
      from_plan_version_id: altplan.plan_version_id,
      to_plan_version_id: draft.plan_version_id,
    });
    expect(comparison.changes.length).toBeGreaterThan(0);
  });

  it("refuses an unknown family", async () => {
    const error = await v2().fails("create_training_plan", {
      request_id: rid(),
      name: "Neubau",
      sessions: [],
      picks: [],
      plan_family_id: "no-such-family",
    });
    expect(error.code).toBe("PLAN_NOT_FOUND");
  });

  it("profile_changes changes only the allowed fields", async () => {
    const profile = p0({ days_per_week: 4 });
    const h = v2(profile);
    const result = await h.ok("create_training_plan", {
      request_id: rid(),
      name: "Drei Tage",
      sessions: [],
      profile_changes: { days_per_week: 3, session_minutes: 45 },
    });
    const row = planRow(
      await h.dataset(),
      result.plan!.version.plan_version_id,
    );
    if (row.week_scaffold?.kind !== "planned") throw new Error("no scaffold");
    const stored = row.week_scaffold.profile;
    expect(stored.days_per_week).toBe(3);
    expect(stored.session_minutes).toBe(45);
    expect(stored.primary_goal).toBe(profile.primary_goal);
    expect(stored.environment).toBe(profile.environment);
    expect(stored.health_notice).toEqual(profile.health_notice);
    expect(row.week_scaffold.template.sessions.length).toBe(3);

    for (const [changes, refused] of [
      [{ primary_goal: "strength" }, "primary_goal"],
      [{ age_years: 30, days_per_week: 3 }, "age_years"],
      [{ health_notice: null }, "health_notice"],
      [{ run: { goal: "10k" } }, "run.goal"],
    ] as const) {
      const before = (await h.dataset()).plans.length;
      const error = await h.fails("create_training_plan", {
        request_id: rid(),
        name: "Nicht erlaubt",
        sessions: [],
        profile_changes: changes,
      });
      expect(error.code).toBe("VALIDATION_ERROR");
      expect(error.details).toContain(refused);
      expect((await h.dataset()).plans.length).toBe(before);
    }
    const days = await h.fails("create_training_plan", {
      request_id: rid(),
      name: "Acht Tage",
      sessions: [],
      profile_changes: { days_per_week: 8 },
    });
    expect(days.details).toEqual(["days_per_week"]);
    const run = await h.fails("create_training_plan", {
      request_id: rid(),
      name: "Ohne Laufen",
      sessions: [],
      profile_changes: { run: { runs_per_week: 2 } },
    });
    expect(run.details).toEqual(["run"]);
  });

  it("without a scaffold reference makes an analysis plan only for origin imported", async () => {
    const h = v2();
    const imported = await h.ok("create_training_plan", {
      request_id: rid(),
      name: "Mitgebrachter Plan",
      origin: "imported",
      sessions: [
        session("Import A", [SCAFFOLD_DATASET.exercises[0]!.exercise_id]),
      ],
    });
    const manual = await h.ok("create_training_plan", {
      request_id: rid(),
      name: "Ohne Gerüst",
      origin: "manual",
      sessions: [
        session("Manuell A", [SCAFFOLD_DATASET.exercises[0]!.exercise_id]),
      ],
    });
    const dataset = await h.dataset();
    const importedRow = planRow(
      dataset,
      imported.plan!.version.plan_version_id,
    );
    expect(importedRow.week_scaffold).toMatchObject({
      kind: "analysis",
      reason: "imported",
    });
    expect(imported.validation?.rule_mode).toBe("analysis");
    const manualRow = planRow(dataset, manual.plan!.version.plan_version_id);
    expect(manualRow.week_scaffold ?? null).toBeNull();
  });

  it("refuses picks with sessions, with origin imported and without a setup", async () => {
    const h = v2();
    const sessions = await h.fails("create_training_plan", {
      request_id: rid(),
      name: "Beides",
      sessions: [session("A", [SCAFFOLD_DATASET.exercises[0]!.exercise_id])],
      picks: [],
    });
    expect(sessions.code).toBe("VALIDATION_ERROR");
    const imported = await h.fails("create_training_plan", {
      request_id: rid(),
      name: "Import",
      sessions: [],
      picks: [],
      origin: "imported",
    });
    expect(imported.code).toBe("VALIDATION_ERROR");
    const none = harness("empty", {
      dataset: structuredClone(SCAFFOLD_DATASET),
      profileSource: NO_SETUP,
    });
    const noSetup = await none.fails("create_training_plan", {
      request_id: rid(),
      name: "Ohne Einrichtung",
      sessions: [],
      picks: [],
    });
    expect(noSetup.code).toBe("VALIDATION_ERROR");
    expect((await none.dataset()).plans).toEqual([]);
  });

  it("replays a repeated request without a second draft", async () => {
    const h = v2();
    const input = {
      request_id: rid(),
      name: "Einmal",
      sessions: [],
      picks: [],
    };
    const first = await h.write("create_training_plan", input);
    const second = await h.write("create_training_plan", input);
    expect(first.ok).toBe(true);
    expect(second.replayed).toBe(true);
    expect((await h.dataset()).plans.length).toBe(1);
  });
});

describe("focus of the run week (E5 W4-5, Fehler 3)", () => {
  /** A v2 plan from the scaffold, made active, with the run goal "fitness". */
  async function activeFitRunPlan() {
    const h = v2(MUSCLE_GAIN_FIT_RUN);
    const result = await h.ok("create_training_plan", {
      request_id: rid(),
      name: "Kraft und Laufen",
      sessions: [],
      picks: [],
    });
    const id = result.plan!.version.plan_version_id;
    const stored = await h.dataset();
    const plan = {
      ...planRow(stored, id),
      status: "active" as const,
      activated_at_utc: "2026-06-01T08:00:00.000Z",
    };
    const runProfile: ArnoldRunProfile = {
      run_profile_id: "rp-w404",
      goal: "fitness",
      race_date: null,
      target_time_s: null,
      reference_distance_m: null,
      reference_time_s: null,
      reference_date: null,
      reference_source: null,
      running_experience_months: 12,
      runs_per_week: 2,
      long_run_weekday: null,
      preferred_environment: "outdoor",
      base_minutes_per_week: 120,
      longest_run_4w_min: 45,
      alarm_settings: null,
      created_at_utc: "2026-06-01T08:00:00.000Z",
      updated_at_utc: "2026-06-01T08:00:00.000Z",
      row_revision: 1,
    } as ArnoldRunProfile;
    const data: ArnoldDataset = {
      ...stored,
      plans: stored.plans.map((p) => (p.plan_version_id === id ? plan : p)),
      runProfiles: [runProfile],
    };
    return { data, plan };
  }

  it("muscle gain with the run goal 'fit bleiben' gives strength", async () => {
    const { data, plan } = await activeFitRunPlan();
    // The old rule without strength workouts yet: running (Fehler 3).
    expect(defaultFocus({ goal: "fitness" }, 0)).toBe("running");
    expect(scaffoldFocus(plan)).toBe("strength");
    expect(buildWeekSetup(data, "2026-06-03").input.focus).toBe("strength");
  });

  it("the run week knows since when the plan runs and how long its runs are", async () => {
    const { data, plan } = await activeFitRunPlan();
    const input = (over: typeof data) =>
      buildWeekSetup(over, "2026-06-24", undefined, "Europe/Berlin").input;
    expect(input(data).block_start).toBe("2026-06-01");
    // A newer version of the same plan does not start the block again.
    const newer = {
      ...data,
      plans: [
        ...data.plans.map((p) =>
          p.plan_version_id === plan.plan_version_id
            ? { ...p, activated_at_utc: "2026-06-20T08:00:00.000Z" }
            : p,
        ),
        {
          ...plan,
          plan_version_id: "older",
          status: "superseded" as const,
        },
      ],
    } as typeof data;
    expect(input(newer).block_start).toBe("2026-06-01");
    expect(input(data).plan_minutes).toBeGreaterThan(0);
  });

  it("keeps defaultFocus for plans without a scaffold", async () => {
    const { data } = await activeFitRunPlan();
    const old = {
      ...data,
      plans: data.plans.map(({ week_scaffold: _, ...p }) => p),
    } as typeof data;
    expect(buildWeekSetup(old, "2026-06-03").input.focus).toBe("running");
    expect(scaffoldFocus({ week_scaffold: undefined })).toBeNull();
    // The user's own focus wins.
    expect(buildWeekSetup(data, "2026-06-03", "running").input.focus).toBe(
      "running",
    );
  });
});
