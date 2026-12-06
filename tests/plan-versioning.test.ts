import type { EntityChange } from "../src/server/workout/infrastructure";
import { describe, expect, it } from "vitest";
import {
  exerciseNames,
  harness,
  itemOf,
  names,
  rawItems,
} from "./fixtures/arnold-plan";
import { canonical } from "../src/server/workout/infrastructure";
import type { PlanRule } from "../src/analytics/planner/types";
import {
  ArnoldDatasetSchema,
  type ArnoldDataset,
} from "../src/shared/arnold-schema-v1";
import { inputOf, SCAFFOLD_DATASET, scaffoldOf } from "./helpers/plan-scaffold";
import { PLANNER_MODES } from "./helpers/planner-modes";

/**
 * Versioning.
 *
 * The property that matters most: deriving a new version must leave the source
 * byte-for-byte untouched. Several tests therefore snapshot the source rows
 * with `canonical` before the operation and compare afterwards, rather than
 * spot-checking a few fields.
 */
describe("creating a new plan version", () => {
  it("derives an independent draft and leaves the active version untouched", async () => {
    const h = harness();
    const before = canonical(
      (await h.dataset()).plans.find((p) => p.plan_version_id === "pfx-v2"),
    );
    const beforeItems = canonical(rawItems(await h.dataset(), "pfx-v2"));

    const result = await h.ok("create_plan_version", {
      request_id: "r1",
      source_plan_version_id: "pfx-v2",
    });
    const version = result.plan!.version;
    expect(version.status).toBe("draft");
    expect(version.plan_family_id).toBe("pfx-family-ppl");
    expect(version.version_no).toBe(3);
    expect(result.plan!.based_on_plan_version_id).toBe("pfx-v2");

    const data = await h.dataset();
    expect(
      canonical(data.plans.find((p) => p.plan_version_id === "pfx-v2")),
    ).toBe(before);
    expect(canonical(rawItems(data, "pfx-v2"))).toBe(beforeItems);
  });

  it("copies the structure faithfully", async () => {
    const h = harness();
    const version = (
      await h.ok("create_plan_version", {
        request_id: "r1",
        source_plan_version_id: "pfx-v2",
      })
    ).plan!.version;
    expect(names(version)).toEqual(["Push", "Pull", "Legs"]);
    expect(exerciseNames(version, "Push")).toEqual([
      "plan-fx-bench",
      "plan-fx-incline",
      "plan-fx-lateral",
    ]);
    const bench = itemOf(version, "plan-fx-bench", "Push");
    expect([
      bench.target_sets,
      bench.rep_min,
      bench.rep_max,
      bench.target_load_kg,
    ]).toEqual([4, 6, 8, 75]);
    expect(bench.target_load_basis).toBe("total");
  });

  it("issues new plan item IDs for every position", async () => {
    const h = harness();
    const version = (
      await h.ok("create_plan_version", {
        request_id: "r1",
        source_plan_version_id: "pfx-v2",
      })
    ).plan!.version;
    const sourceIds = new Set(
      rawItems(await h.dataset(), "pfx-v2").map((i) => i.plan_item_id),
    );
    const newIds = version.sessions.flatMap((s) =>
      s.exercises.map((e) => e.plan_item_id),
    );
    expect(newIds).toHaveLength(9);
    for (const id of newIds) expect(sourceIds.has(id)).toBe(false);
  });

  it("keeps session IDs stable inside the same family", async () => {
    const h = harness();
    const version = (
      await h.ok("create_plan_version", {
        request_id: "r1",
        source_plan_version_id: "pfx-v2",
      })
    ).plan!.version;
    expect(version.sessions.map((s) => s.session_id)).toEqual([
      "pfx-s-push",
      "pfx-s-pull",
      "pfx-s-legs",
    ]);
  });

  it("issues new session IDs for an independent new family", async () => {
    const h = harness();
    const version = (
      await h.ok("create_plan_version", {
        request_id: "r1",
        source_plan_version_id: "pfx-v2",
        as_new_family: true,
        name: "Eigenständige Routine",
      })
    ).plan!.version;
    expect(version.plan_family_id).not.toBe("pfx-family-ppl");
    expect(version.version_no).toBe(1);
    for (const s of version.sessions)
      expect(["pfx-s-push", "pfx-s-pull", "pfx-s-legs"]).not.toContain(
        s.session_id,
      );
    // Exercise references are reused unchanged; only the plan structure is new.
    expect(exerciseNames(version, "Push")).toEqual([
      "plan-fx-bench",
      "plan-fx-incline",
      "plan-fx-lateral",
    ]);
  });

  it("increments the version number within the family", async () => {
    const h = harness();
    await h.ok("create_plan_version", {
      request_id: "r1",
      source_plan_version_id: "pfx-v2",
    });
    h.advance();
    const second = await h.ok("create_plan_version", {
      request_id: "r2",
      source_plan_version_id: "pfx-v2",
    });
    expect(second.plan!.version.version_no).toBe(4);
    const data = await h.dataset();
    const used = data.plans
      .filter((p) => p.plan_family_id === "pfx-family-ppl")
      .map((p) => p.version_no);
    expect([...used].sort()).toEqual([1, 2, 3, 4]);
  });

  it("never issues a duplicate version number under concurrency", async () => {
    const h = harness();
    // Both requests are dispatched before either resolves; the tracker lock
    // serialises them, so the second must read the first one's result.
    const [a, b] = await Promise.all([
      h.write("create_plan_version", {
        request_id: "ra",
        source_plan_version_id: "pfx-v2",
      }),
      h.write("create_plan_version", {
        request_id: "rb",
        source_plan_version_id: "pfx-v2",
      }),
    ]);
    expect(a.ok && b.ok).toBe(true);
    const numbers = [a, b]
      .map((r) => r.result!.plan!.version.version_no)
      .sort();
    expect(numbers).toEqual([3, 4]);
    const data = await h.dataset();
    const keys = data.plans.map((p) => `${p.plan_family_id}#${p.version_no}`);
    expect(new Set(keys).size).toBe(keys.length);
  });

  it("can derive a draft from an archived version to train by an old plan again", async () => {
    const h = harness();
    const archivedBefore = canonical(
      (await h.dataset()).plans.find((p) => p.plan_version_id === "pfx-v1"),
    );
    const result = await h.ok("create_plan_version", {
      request_id: "r1",
      source_plan_version_id: "pfx-v1",
      name: "Zurück zum alten Plan",
    });
    const version = result.plan!.version;
    expect(version.status).toBe("draft");
    expect(version.version_no).toBe(3);
    expect(exerciseNames(version, "Push")).toEqual([
      "plan-fx-bench",
      "plan-fx-lateral",
    ]);
    // The archived original is byte-identical afterwards.
    expect(
      canonical(
        (await h.dataset()).plans.find((p) => p.plan_version_id === "pfx-v1"),
      ),
    ).toBe(archivedBefore);
  });

  it("refuses to edit an archived version directly", async () => {
    const h = harness();
    const plan = (await h.dataset()).plans.find(
      (p) => p.plan_version_id === "pfx-v1",
    )!;
    const error = await h.fails("update_plan_draft", {
      request_id: "r1",
      plan_version_id: "pfx-v1",
      expected_row_revision: plan.row_revision,
      edits: [{ type: "update_plan_metadata", name: "Heimlich geändert" }],
    });
    expect(error.code).toBe("PLAN_NOT_EDITABLE");
  });

  it("refuses to edit the active version directly", async () => {
    const h = harness();
    const plan = (await h.dataset()).plans.find(
      (p) => p.plan_version_id === "pfx-v2",
    )!;
    const error = await h.fails("update_plan_draft", {
      request_id: "r1",
      plan_version_id: "pfx-v2",
      expected_row_revision: plan.row_revision,
      edits: [{ type: "update_plan_metadata", name: "Heimlich geändert" }],
    });
    expect(error.code).toBe("PLAN_NOT_EDITABLE");
    expect(error.message).toMatch(/create_plan_version/);
  });

  it("blocks a plan item write against a non-draft version at the storage layer", async () => {
    // Defence in depth: even if a caller bypassed the service, the shared
    // change validator refuses positions on an activated version.
    const h = harness();
    const data = await h.dataset();
    const item = rawItems(data, "pfx-v2")[0];
    await expect(
      apply(h, [
        {
          table: "planItems",
          before: item,
          after: {
            ...item,
            target_sets: 99,
            row_revision: item.row_revision + 1,
          },
        },
      ]),
    ).rejects.toThrow(/unveränderlich/);
  });

  it("blocks a content rewrite of an archived version at the storage layer", async () => {
    const h = harness();
    const plan = (await h.dataset()).plans.find(
      (p) => p.plan_version_id === "pfx-v1",
    )!;
    await expect(
      apply(h, [
        {
          table: "plans",
          before: plan,
          after: {
            ...plan,
            name: "Rückwirkend umbenannt",
            row_revision: plan.row_revision + 1,
          },
        },
      ]),
    ).rejects.toThrow(/unveränderlich/);
  });

  it("rejects an unknown source version", async () => {
    const h = harness();
    const error = await h.fails("create_plan_version", {
      request_id: "r1",
      source_plan_version_id: "nope",
    });
    expect(error.code).toBe("PLAN_VERSION_NOT_FOUND");
  });
});

/**
 * An overridable finding on the first session of every plan (the only
 * overridable rule is the protected area; it names a session).
 */
const ALWAYS_OVERRIDABLE: PlanRule = {
  codes: ["protect_area_high_load"],
  check: (input) => [
    {
      code: "protect_area_high_load",
      message_de: "",
      fix_hint_de: null,
      drawback_de: null,
      scope: { session_id: input.plan.sessions[0]!.session_id },
      data: {},
    },
  ],
};

/**
 * A stored route v2 draft with scaffold, one exception, slot ids and an own
 * cardio session (invented), with ids that no later harness issues again.
 */
async function v2Source(): Promise<{ data: ArnoldDataset; id: string }> {
  const h = harness("empty", {
    dataset: SCAFFOLD_DATASET,
    planner: "v2",
    planRules: [ALWAYS_OVERRIDABLE],
  });
  const input = inputOf(scaffoldOf("B22"));
  const created = await h.plans.createFromScaffold({
    ...input,
    overrides: [
      {
        code: "protect_area_high_load",
        scope: { session_id: input.built.strength[0]!.session_key },
        user_wording: "Diese Woche darf es trotz Schonung so sein.",
      },
    ],
  });
  expect(created.ok, JSON.stringify(created.error)).toBe(true);
  const data = await h.dataset();
  const id = created.result!.plan!.version.plan_version_id;
  const withCardio = {
    ...data,
    planCardioSessions: [
      ...(data.planCardioSessions ?? []),
      {
        plan_cardio_session_id: "gen-cardio-row",
        plan_version_id: id,
        session_id: "gen-cardio-session",
        session_order: 1,
        session_name: "Rad locker",
        preferred_weekday: 6,
        minutes: 30,
        intensity: "easy",
        modality: "bike",
        status: "active",
        row_revision: 1,
      },
    ],
  };
  return {
    data: ArnoldDatasetSchema.parse(
      JSON.parse(JSON.stringify(withCardio).replaceAll('"gen-', '"src-')),
    ),
    id: id.replace(/^gen-/, "src-"),
  };
}

describe.each(PLANNER_MODES)(
  "deriveDraft keeps the planner v2 data, planner %s (Handbuch 3.5, OR-63)",
  (planner) => {
    it("copies scaffold, exceptions, slot_id and cardio unchanged within the family", async () => {
      const source = await v2Source();
      const h = harness("empty", {
        dataset: source.data,
        planner,
        planRules: [ALWAYS_OVERRIDABLE],
      });
      const before = canonical(source.data);
      const result = await h.ok("create_plan_version", {
        request_id: "derive-v2",
        source_plan_version_id: source.id,
      });
      const data = await h.dataset();
      const from = data.plans.find((p) => p.plan_version_id === source.id)!;
      const copy = data.plans.find(
        (p) => p.plan_version_id === result.plan!.version.plan_version_id,
      )!;
      expect(copy.plan_version_id).not.toBe(from.plan_version_id);
      expect(canonical(copy.week_scaffold)).toBe(canonical(from.week_scaffold));
      // The exception keeps its words, drawback and version of recording.
      expect(canonical(copy.overrides)).toBe(canonical(from.overrides));
      expect(copy.overrides![0]!.plan_version).toBe(source.id);
      const slots = (version: string) =>
        data.planItems
          .filter((i) => i.plan_version_id === version && i.status === "active")
          .map((i) => i.slot_id)
          .sort();
      expect(slots(copy.plan_version_id).length).toBeGreaterThan(0);
      expect(slots(copy.plan_version_id)).toEqual(slots(source.id));
      const cardio = (version: string) =>
        (data.planCardioSessions ?? []).filter(
          (c) => c.plan_version_id === version,
        );
      expect(cardio(copy.plan_version_id)).toHaveLength(1);
      const [row] = cardio(copy.plan_version_id);
      expect(row).toMatchObject({
        session_id: "src-cardio-session",
        minutes: 30,
        intensity: "easy",
        modality: "bike",
        preferred_weekday: 6,
        row_revision: 1,
      });
      expect(row!.plan_cardio_session_id).not.toBe("src-cardio-row");
      // The projection shows both, and the source is untouched.
      expect(result.plan!.version.cardio_sessions).toHaveLength(1);
      expect(result.plan!.version.overrides).toHaveLength(1);
      expect(
        canonical({
          ...data,
          plans: data.plans.filter(
            (p) => p.plan_version_id !== copy.plan_version_id,
          ),
          planItems: data.planItems.filter(
            (i) => i.plan_version_id !== copy.plan_version_id,
          ),
          planRunSessions: data.planRunSessions.filter(
            (r) => r.plan_version_id !== copy.plan_version_id,
          ),
          planCardioSessions: cardio(source.id),
        }),
      ).toBe(before);
      if (planner === "v2") {
        // Planned mode with the exception still lifting the finding.
        expect(result.validation!.rule_mode).toBe("planned");
        expect(result.validation!.findings?.[0]?.status).toBe(
          "overridden_pending",
        );
      } else {
        expect(result.validation!.findings).toBeUndefined();
      }
    });

    it("a new family takes cardio and slot_id, but neither scaffold nor exceptions (analysis mode)", async () => {
      const source = await v2Source();
      const h = harness("empty", {
        dataset: source.data,
        planner,
        planRules: [ALWAYS_OVERRIDABLE],
      });
      const result = await h.ok("create_plan_version", {
        request_id: "derive-new-family",
        source_plan_version_id: source.id,
        as_new_family: true,
        name: "Neue Routine",
      });
      const data = await h.dataset();
      const copy = data.plans.find(
        (p) => p.plan_version_id === result.plan!.version.plan_version_id,
      )!;
      expect(copy.week_scaffold).toBeUndefined();
      expect(copy.overrides).toBeUndefined();
      const cardio = (data.planCardioSessions ?? []).filter(
        (c) => c.plan_version_id === copy.plan_version_id,
      );
      expect(cardio).toHaveLength(1);
      expect(cardio[0]!.session_id).not.toBe("src-cardio-session");
      expect(
        data.planItems
          .filter((i) => i.plan_version_id === copy.plan_version_id)
          .every((i) => typeof i.slot_id === "string"),
      ).toBe(true);
      if (planner === "v2")
        expect(result.validation!.rule_mode).toBe("analysis");
    });
  },
);

/** Writes raw row changes straight into the store, bypassing the service. */
function apply(h: ReturnType<typeof harness>, changes: EntityChange[]) {
  return h.store.write((tx) =>
    tx.commit({
      requestId: `raw-${Math.random()}`,
      fingerprint: "raw",
      actor: "test",
      changes,
      audit: [],
      result: { workout: null, sets: [], exercise: null, warnings: [] },
    }),
  );
}
