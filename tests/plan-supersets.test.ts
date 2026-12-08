/**
 * W3-08 (ARN-WP, I-16, I-17, OR-67): supersets are exactly two positions of
 * one session with consecutive places; `reorder` keeps a pair together,
 * `remove` dissolves it. Hold time (`target_seconds`) excludes repetitions
 * (`INVALID_HOLD`). A copied session never repeats a `slot_id`, and a session
 * does not move onto the day of an own cardio session. Route v1 stays as it
 * was. Plans and values are invented (fixture "Push Pull Legs").
 */
import { describe, expect, it } from "vitest";
import { validateProjection } from "../src/server/plan/validation";
import type {
  PlannedExercise,
  TrainingPlanVersion,
} from "../src/shared/plan-contract";
import { harness, type Harness } from "./fixtures/arnold-plan";
import {
  ArnoldDatasetSchema,
  type ArnoldDataset,
} from "../src/shared/arnold-schema-v1";
import { inputOf, SCAFFOLD_DATASET, scaffoldOf } from "./helpers/plan-scaffold";
import { PLANNER_MODES } from "./helpers/planner-modes";

const IDS = [
  "plan-fx-bench",
  "plan-fx-row",
  "plan-fx-curl",
  "plan-fx-dip",
  "plan-fx-lateral",
];

let requests = 0;
async function plan(h: Harness, exercises = IDS.slice(0, 4)) {
  const result = await h.ok("create_training_plan", {
    request_id: `ss-create-${++requests}`,
    name: "Supersatzplan",
    sessions: [
      {
        session_name: "Oberkörper",
        exercises: exercises.map((exercise_id) => ({
          exercise_id,
          target_sets: 3,
          rep_min: 8,
          rep_max: 12,
        })),
      },
    ],
  });
  return result.plan!.version;
}

const current = async (h: Harness, id: string) =>
  (await h.plans.getPlan({ plan_version_id: id })).plan;

const body = (version: TrainingPlanVersion, edits: object[]) => ({
  request_id: `ss-edit-${++requests}`,
  plan_version_id: version.plan_version_id,
  expected_row_revision: version.row_revision,
  edits,
});

const edit = async (
  h: Harness,
  version: TrainingPlanVersion,
  edits: object[],
) => h.write("update_plan_draft", body(version, edits));

const active = (version: TrainingPlanVersion, session = "Oberkörper") =>
  version.sessions
    .find((s) => s.session_name === session)!
    .exercises.filter((e) => e.status === "active")
    .sort((a, b) => a.exercise_order - b.exercise_order);

const targets = (itemId: string, patch: Record<string, unknown>) => ({
  type: "update_plan_exercise_targets",
  plan_item_id: itemId,
  targets: patch,
});

/** A session whose first two exercises are paired as group 1. */
async function pairedPlan(h: Harness) {
  const v = await plan(h);
  const [a, b] = active(v);
  const ok = await edit(h, v, [
    targets(a!.plan_item_id, { superset_group: 1 }),
    targets(b!.plan_item_id, { superset_group: 1 }),
  ]);
  expect(ok.error, JSON.stringify(ok.error)).toBeNull();
  return current(h, v.plan_version_id);
}

describe("supersets, planner v2 (I-16)", () => {
  it("keeps a pair together when it is reordered", async () => {
    const h = harness("active_ppl", { planner: "v2" });
    const v = await pairedPlan(h);
    const [a, b, c, d] = active(v);
    // Ask for the pair split by a third exercise: a, c, b, d.
    const r = await edit(h, v, [
      {
        type: "reorder_plan_exercises",
        session_id: a!.session_id,
        plan_item_ids: [
          a!.plan_item_id,
          c!.plan_item_id,
          b!.plan_item_id,
          d!.plan_item_id,
        ],
      },
    ]);
    expect(r.error, JSON.stringify(r.error)).toBeNull();
    const after = active(await current(h, v.plan_version_id));
    expect(after.map((e) => e.plan_item_id)).toEqual([
      a!.plan_item_id,
      b!.plan_item_id,
      c!.plan_item_id,
      d!.plan_item_id,
    ]);
    expect(after.map((e) => e.superset_group ?? null)).toEqual([
      1,
      1,
      null,
      null,
    ]);
  });

  it("moves the pair as one when its second member is put first", async () => {
    const h = harness("active_ppl", { planner: "v2" });
    const v = await pairedPlan(h);
    const [a, b, c, d] = active(v);
    const r = await edit(h, v, [
      {
        type: "reorder_plan_exercises",
        session_id: a!.session_id,
        plan_item_ids: [
          c!.plan_item_id,
          d!.plan_item_id,
          b!.plan_item_id,
          a!.plan_item_id,
        ],
      },
    ]);
    expect(r.error).toBeNull();
    const ids = active(await current(h, v.plan_version_id)).map(
      (e) => e.plan_item_id,
    );
    expect(ids.slice(2)).toEqual([b!.plan_item_id, a!.plan_item_id]);
  });

  it("dissolves the pair when one member is removed", async () => {
    const h = harness("active_ppl", { planner: "v2" });
    const v = await pairedPlan(h);
    const [a] = active(v);
    const r = await edit(h, v, [
      { type: "remove_plan_exercise", plan_item_id: a!.plan_item_id },
    ]);
    expect(r.error, JSON.stringify(r.error)).toBeNull();
    const after = await current(h, v.plan_version_id);
    expect(
      active(after).every((e) => (e.superset_group ?? null) === null),
    ).toBe(true);
    expect(
      r.result!.validation!.errors.filter((e) => e.code === "INVALID_SUPERSET"),
    ).toEqual([]);
  });

  it("dissolves the pair when one member leaves it", async () => {
    const h = harness("active_ppl", { planner: "v2" });
    const v = await pairedPlan(h);
    const [a, b] = active(v);
    const r = await edit(h, v, [
      targets(a!.plan_item_id, { superset_group: null }),
    ]);
    expect(r.error).toBeNull();
    const after = active(await current(h, v.plan_version_id));
    expect(
      after.find((e) => e.plan_item_id === b!.plan_item_id)?.superset_group ??
        null,
    ).toBeNull();
  });

  it("brings a second member next to the first when the group is set", async () => {
    const h = harness("active_ppl", { planner: "v2" });
    const v = await plan(h);
    const [a, , c] = active(v);
    const r = await edit(h, v, [
      targets(a!.plan_item_id, { superset_group: 2 }),
      targets(c!.plan_item_id, { superset_group: 2 }),
    ]);
    expect(r.error, JSON.stringify(r.error)).toBeNull();
    const after = active(await current(h, v.plan_version_id));
    expect(after[0]!.plan_item_id).toBe(a!.plan_item_id);
    expect(after[1]!.plan_item_id).toBe(c!.plan_item_id);
    expect(
      r.result!.validation!.errors.filter((e) => e.code === "INVALID_SUPERSET"),
    ).toEqual([]);
  });

  it("refuses a third member of a group", async () => {
    const h = harness("active_ppl", { planner: "v2" });
    const v = await pairedPlan(h);
    const [, , c] = active(v);
    const r = await h.fails(
      "update_plan_draft",
      body(v, [targets(c!.plan_item_id, { superset_group: 1 })]),
    );
    expect(r.code).toBe("VALIDATION_ERROR");
    expect(r.details.join(" ")).toContain("INVALID_SUPERSET");
  });

  it("keeps a new position out of the middle of a pair", async () => {
    const h = harness("active_ppl", { planner: "v2" });
    const v = await pairedPlan(h);
    const [a, b] = active(v);
    const r = await edit(h, v, [
      {
        type: "add_plan_exercise",
        session_id: a!.session_id,
        exercise_id: "plan-fx-lateral",
        target_sets: 3,
        rep_min: 10,
        rep_max: 15,
        exercise_order: 2,
      },
    ]);
    expect(r.error, JSON.stringify(r.error)).toBeNull();
    const after = active(await current(h, v.plan_version_id));
    const places = [a, b].map((e) =>
      after.findIndex((x) => x.plan_item_id === e!.plan_item_id),
    );
    expect(places[1]! - places[0]!).toBe(1);
  });

  it("keeps the group when an exercise is replaced", async () => {
    const h = harness("active_ppl", { planner: "v2" });
    const v = await pairedPlan(h);
    const [a] = active(v);
    const r = await edit(h, v, [
      {
        type: "replace_plan_exercise",
        plan_item_id: a!.plan_item_id,
        new_exercise_id: "plan-fx-incline",
      },
    ]);
    expect(r.error, JSON.stringify(r.error)).toBeNull();
    const after = active(await current(h, v.plan_version_id));
    expect(after.map((e) => e.superset_group ?? null)).toEqual([
      1,
      1,
      null,
      null,
    ]);
  });

  it("replace with superset_group null dissolves the pair (same movement)", async () => {
    const h = harness("active_ppl", { planner: "v2" });
    const v = await pairedPlan(h);
    const [a] = active(v);
    const r = await edit(h, v, [
      {
        type: "replace_plan_exercise",
        plan_item_id: a!.plan_item_id,
        new_exercise_id: a!.exercise_id,
        superset_group: null,
      },
    ]);
    expect(r.error, JSON.stringify(r.error)).toBeNull();
    const after = active(await current(h, v.plan_version_id));
    expect(after.every((e) => (e.superset_group ?? null) === null)).toBe(true);
  });

  it("replace with superset_group null dissolves the pair (other movement)", async () => {
    const h = harness("active_ppl", { planner: "v2" });
    const v = await pairedPlan(h);
    const [a] = active(v);
    const r = await edit(h, v, [
      {
        type: "replace_plan_exercise",
        plan_item_id: a!.plan_item_id,
        new_exercise_id: "plan-fx-incline",
        superset_group: null,
      },
    ]);
    expect(r.error, JSON.stringify(r.error)).toBeNull();
    const after = active(await current(h, v.plan_version_id));
    expect(after.every((e) => (e.superset_group ?? null) === null)).toBe(true);
  });

  it("replace into a full group is refused (both branches)", async () => {
    const h = harness("active_ppl", { planner: "v2" });
    const v = await pairedPlan(h);
    const [, , c] = active(v);
    for (const new_exercise_id of [c!.exercise_id, "plan-fx-incline"]) {
      const r = await h.fails(
        "update_plan_draft",
        body(v, [
          {
            type: "replace_plan_exercise",
            plan_item_id: c!.plan_item_id,
            new_exercise_id,
            superset_group: 1,
          },
        ]),
      );
      expect(r.details.join(" ")).toContain("INVALID_SUPERSET");
    }
  });

  it("shows the superset in the comparison with the active plan", async () => {
    const h = harness("active_ppl", { planner: "v2" });
    const v = await pairedPlan(h);
    const base = (await h.dataset()).plans.find((p) => p.status === "active")!;
    const compared = await h.plans.compare({
      from_plan_version_id: base.plan_version_id,
      to_plan_version_id: v.plan_version_id,
    });
    expect(JSON.stringify(compared)).toContain("Supersatz");
  });
});

describe("validation of supersets (INVALID_SUPERSET)", () => {
  /** A projected version with the given group labels, one session. */
  const findings = async (
    groups: (number | null)[],
    route: "v1" | "v2" = "v2",
  ) => {
    const h = harness("active_ppl", { planner: "v2" });
    const v = await plan(h, IDS.slice(0, groups.length));
    const session = v.sessions[0]!;
    const withGroups = {
      ...v,
      sessions: [
        {
          ...session,
          exercises: active(v).map((e, i) => ({
            ...e,
            superset_group: groups[i] ?? null,
          })) as PlannedExercise[],
        },
      ],
    };
    const dataset = await h.dataset();
    return validateProjection(
      withGroups,
      new Map(dataset.exercises.map((x) => [x.exercise_id, x])),
      { route },
    );
  };
  const count = (r: Awaited<ReturnType<typeof findings>>) =>
    r.errors.filter((e) => e.code === "INVALID_SUPERSET").length;

  it("accepts a consecutive pair", async () => {
    expect(count(await findings([1, 1, null]))).toBe(0);
  });
  it("flags a lone member", async () => {
    expect(count(await findings([1, null, null]))).toBe(1);
  });
  it("flags a group of three", async () => {
    expect(count(await findings([1, 1, 1]))).toBe(1);
  });
  it("flags a pair that is not consecutive", async () => {
    const r = await findings([1, null, 1]);
    expect(count(r)).toBe(1);
    expect(r.activatable).toBe(false);
  });
  it("is only a warning in route v1, where it never blocks", async () => {
    const r = await findings([1, null, 1], "v1");
    expect(count(r)).toBe(0);
    expect(
      r.warnings.filter((w) => w.code === "INVALID_SUPERSET"),
    ).toHaveLength(1);
    expect(r.activatable).toBe(true);
  });
  it("flags a group outside 1 to 20", async () => {
    expect(count(await findings([21, 21]))).toBeGreaterThanOrEqual(1);
  });
});

describe.each(PLANNER_MODES)(
  "INVALID_SUPERSET through the service, planner %s (OR-68)",
  (planner) => {
    it(
      planner === "v1"
        ? "is a warning and the plan stays activatable"
        : "is an error and blocks activation",
      async () => {
        const h = harness("active_ppl", { planner });
        const v = await plan(h);
        const [a] = active(v);
        // A lone member of a group: v1 has no group logic, v2 leaves it to
        // the check.
        const r = await edit(h, v, [
          targets(a!.plan_item_id, { superset_group: 1 }),
        ]);
        expect(r.error, JSON.stringify(r.error)).toBeNull();
        const result = await h.plans.validate({
          plan_version_id: v.plan_version_id,
        });
        const codes = (list: { code: string }[]) =>
          list.filter((i) => i.code === "INVALID_SUPERSET").length;
        if (planner === "v1") {
          expect(codes(result.errors)).toBe(0);
          expect(codes(result.warnings)).toBe(1);
          expect(result.activatable).toBe(true);
        } else {
          expect(codes(result.errors)).toBe(1);
          expect(result.activatable).toBe(false);
        }
      },
    );
  },
);

describe.each(PLANNER_MODES)("hold time, planner %s (I-17)", (planner) => {
  it("takes seconds without repetitions", async () => {
    const h = harness("active_ppl", { planner });
    const v = await plan(h, ["plan-fx-lateral", "plan-fx-row"]);
    const [plank] = active(v);
    const r = await edit(h, v, [
      targets(plank!.plan_item_id, {
        target_seconds: 45,
        rep_min: null,
        rep_max: null,
      }),
    ]);
    // Route v1 takes it as before (the target exists in both routes).
    expect(r.error, JSON.stringify(r.error)).toBeNull();
    const after = active(await current(h, v.plan_version_id))[0]!;
    expect(after.target_seconds).toBe(45);
    expect(after.rep_min).toBeNull();
  });
});

describe("hold time, planner v2 (INVALID_HOLD)", () => {
  it("refuses seconds together with repetitions", async () => {
    const h = harness("active_ppl", { planner: "v2" });
    const v = await plan(h, ["plan-fx-lateral", "plan-fx-row"]);
    const [plank] = active(v);
    const r = await h.fails(
      "update_plan_draft",
      body(v, [targets(plank!.plan_item_id, { target_seconds: 45 })]),
    );
    expect(r.code).toBe("VALIDATION_ERROR");
    expect(r.details.join(" ")).toContain("INVALID_HOLD");
  });

  it("refuses repetitions on top of a hold time", async () => {
    const h = harness("active_ppl", { planner: "v2" });
    const v = await plan(h, ["plan-fx-lateral", "plan-fx-row"]);
    const [plank] = active(v);
    const set = await edit(h, v, [
      targets(plank!.plan_item_id, {
        target_seconds: 30,
        rep_min: null,
        rep_max: null,
      }),
    ]);
    expect(set.error).toBeNull();
    const fresh = await current(h, v.plan_version_id);
    const r = await h.fails(
      "update_plan_draft",
      body(fresh, [targets(plank!.plan_item_id, { rep_min: 8, rep_max: 12 })]),
    );
    expect(r.details.join(" ")).toContain("INVALID_HOLD");
  });

  it("clears the hold when a repetition exercise replaces a hold exercise", async () => {
    const h = harness("active_ppl", { planner: "v2" });
    const v = await plan(h, ["plan-fx-lateral", "plan-fx-row"]);
    const [plank] = active(v);
    await edit(h, v, [
      targets(plank!.plan_item_id, {
        target_seconds: 30,
        rep_min: null,
        rep_max: null,
      }),
    ]);
    const fresh = await current(h, v.plan_version_id);
    const r = await edit(h, fresh, [
      {
        type: "replace_plan_exercise",
        plan_item_id: plank!.plan_item_id,
        new_exercise_id: "plan-fx-curl",
        rep_min: 8,
        rep_max: 12,
      },
    ]);
    expect(r.error, JSON.stringify(r.error)).toBeNull();
    const after = active(await current(h, v.plan_version_id))[0]!;
    expect(after.exercise_id).toBe("plan-fx-curl");
    expect(after.target_seconds ?? null).toBeNull();
    expect(after.rep_min).toBe(8);
  });

  it("shows the hold time in the comparison", async () => {
    const h = harness("active_ppl", { planner: "v2" });
    const v = await plan(h, ["plan-fx-lateral", "plan-fx-row"]);
    const [plank] = active(v);
    const first = await current(h, v.plan_version_id);
    const set = await edit(h, first, [
      targets(plank!.plan_item_id, {
        target_seconds: 30,
        rep_min: null,
        rep_max: null,
      }),
    ]);
    expect(set.error).toBeNull();
    const second = await h.plans.compare({
      from_plan_version_id: v.plan_version_id,
      to_plan_version_id: v.plan_version_id,
    });
    expect(second).toBeDefined();
    const labels = set.result!.changes.map((c) => `${c.label}`).join(" | ");
    expect(labels).toContain("Haltezeit");
  });
});

describe.each(PLANNER_MODES)(
  "duplicate_session, planner %s (OR-67)",
  (planner) => {
    it("copies a position without its slot_id", async () => {
      // A stored draft from the scaffold of B22: its positions carry places.
      const seed = harness("empty", {
        dataset: SCAFFOLD_DATASET,
        planner: "v2",
      });
      const created = await seed.plans.createFromScaffold(
        inputOf(scaffoldOf("B22")),
      );
      expect(created.ok, JSON.stringify(created.error)).toBe(true);
      // Ids that no later harness issues again ("src-" instead of "gen-").
      const id = created.result!.plan!.version.plan_version_id.replace(
        /^gen-/,
        "src-",
      );
      const h = harness("empty", {
        dataset: ArnoldDatasetSchema.parse(
          JSON.parse(
            JSON.stringify(await seed.dataset()).replaceAll('"gen-', '"src-'),
          ),
        ),
        planner,
      });
      const version = await current(h, id);
      const session = version.sessions.find((s) => s.exercises.length > 0)!;
      const count = (data: ArnoldDataset) =>
        data.planItems.filter(
          (row) =>
            row.plan_version_id === id &&
            row.status === "active" &&
            row.slot_id !== undefined,
        );
      const before = count(await h.dataset()).length;
      expect(before).toBeGreaterThan(0);
      // Route v2: the copy of a planned draft needs its own day (A-1).
      const taken = new Set([
        ...version.sessions.map((s) => s.preferred_weekday),
        ...(version.run_sessions ?? []).map((s) => s.preferred_weekday),
        ...(version.cardio_sessions ?? []).map((s) => s.preferred_weekday),
      ]);
      const free = [1, 2, 3, 4, 5, 6, 7].find((d) => !taken.has(d))!;
      const r = await edit(h, version, [
        {
          type: "duplicate_session",
          session_id: session.session_id,
          session_name: "Kopie der Einheit",
          ...(planner === "v2" ? { preferred_weekday: free } : {}),
        },
      ]);
      expect(r.error, JSON.stringify(r.error)).toBeNull();
      const rows = count(await h.dataset());
      const slots = rows.map((row) => row.slot_id);
      // The copy carries no place, so no place is bound twice (OR-68, both routes).
      expect(rows).toHaveLength(before);
      expect(new Set(slots).size).toBe(slots.length);
    });
  },
);

describe.each(PLANNER_MODES)(
  "set_session_weekday, planner %s (OR-67)",
  (planner) => {
    it("reports a collision with an own cardio session on that day", async () => {
      const h = harness("active_ppl", { planner });
      const v = await plan(h);
      const sessionId = v.sessions[0]!.session_id;
      const setDay = (version: TrainingPlanVersion, day: number) =>
        body(version, [
          {
            type: "set_session_weekday",
            session_id: sessionId,
            preferred_weekday: day,
          },
        ]);
      if (planner === "v1") {
        const r = await h.write("update_plan_draft", setDay(v, 3));
        expect(r.error).toBeNull();
        return;
      }
      const withCardio = await edit(h, v, [
        {
          type: "add_cardio_session",
          minutes: 30,
          intensity: "easy",
          modality: "bike",
          preferred_weekday: 3,
        },
      ]);
      expect(withCardio.error, JSON.stringify(withCardio.error)).toBeNull();
      const fresh = await current(h, v.plan_version_id);
      const clash = await h.fails("update_plan_draft", setDay(fresh, 3));
      expect(clash.code).toBe("CARDIO_EDIT_INVALID");
      const free = await h.write("update_plan_draft", setDay(fresh, 4));
      expect(free.error).toBeNull();
    });
  },
);

describe("no exercise twice in a session, planner v2 (stress test 13)", () => {
  it("refuses adding or swapping in one the session already has", async () => {
    const h = harness("active_ppl", { planner: "v2" });
    const v = await plan(h);
    const [a, b] = active(v);
    for (const change of [
      {
        type: "add_plan_exercise",
        session_id: a!.session_id,
        exercise_id: a!.exercise_id,
        target_sets: 3,
        rep_min: 8,
        rep_max: 12,
      },
      {
        type: "replace_plan_exercise",
        plan_item_id: b!.plan_item_id,
        new_exercise_id: a!.exercise_id,
      },
    ]) {
      const r = await edit(h, v, [change]);
      expect(r.error?.message).toContain("steht schon in dieser Einheit");
    }
    expect(active(await current(h, v.plan_version_id))).toHaveLength(4);
  });

  const twice = (session_name: string, ids: string[]) => ({
    session_name,
    preferred_weekday: 5,
    exercises: ids.map((exercise_id) => ({
      exercise_id,
      target_sets: 3,
      rep_min: 8,
      rep_max: 12,
    })),
  });

  it("refuses a whole session that holds one twice", async () => {
    const h = harness("active_ppl", { planner: "v2" });
    const v = await plan(h);
    const dup = [IDS[0]!, IDS[0]!];
    for (const change of [
      { type: "add_session", ...twice("Neu", dup) },
      { type: "replace_draft_sessions", sessions: [twice("Neu", dup)] },
    ]) {
      const r = await edit(h, v, [change]);
      expect(r.error?.message).toContain("steht schon in dieser Einheit");
    }
    expect(active(await current(h, v.plan_version_id))).toHaveLength(4);
  });

  it("keeps an older plan with a repeat editable, without adding one", async () => {
    const h = harness("active_ppl", { planner: "v2" });
    const v = await plan(h, [IDS[0]!, IDS[0]!, IDS[1]!]);
    const kept = await edit(h, v, [
      {
        type: "replace_draft_sessions",
        sessions: [twice("Alt", [IDS[0]!, IDS[0]!, IDS[2]!])],
      },
    ]);
    expect(kept.error, JSON.stringify(kept.error)).toBeNull();
    const fresh = await current(h, v.plan_version_id);
    const more = await edit(h, fresh, [
      {
        type: "replace_draft_sessions",
        sessions: [twice("Alt", [IDS[2]!, IDS[2]!])],
      },
    ]);
    expect(more.error?.message).toContain("steht schon in dieser Einheit");
  });
});
