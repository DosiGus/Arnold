import { describe, expect, it } from "vitest";
import { itemRows } from "../src/server/plan/adjustments";
import { ArnoldPlanItemSchema } from "../src/shared/arnold-schema-v1";
import type { ArnoldPlanItem } from "../src/shared/arnold-schema-v1";
import {
  PLAN_ITEM_FIELDS,
  POSITION_FIELDS,
  SESSION_SETTING_FIELDS,
  comparisonFields,
  displayField,
  rowLabels,
  rowWithoutNulls,
  type PlanItemField,
} from "../src/shared/plan-item-fields";
import {
  harness,
  rawItems,
  session,
  type Harness,
} from "./fixtures/arnold-plan";

/** Columns of a position that are identity or ordering, not register fields. */
const NOT_IN_REGISTER = [
  "plan_item_id",
  "plan_version_id",
  "session_id",
  "session_name",
  "session_order",
  "exercise_order",
  "exercise_id",
  "status",
  "row_revision",
];

/** A valid, non-default value for every field of the register. */
const SAMPLE: Record<PlanItemField, unknown> = {
  target_sets: 4,
  rep_min: 6,
  rep_max: 8,
  target_load_kg: 80,
  target_load_basis: "total",
  target_execution_mode: "bilateral_simultaneous",
  target_implement_count: 1,
  rest_seconds: 150,
  notes: "Pause nach dem Aufwärmen",
  exercise_role: "main",
  target_rir: 2,
  set_scheme: "top_backoff",
  preferred_weekday: 3,
  cardio_finisher_min: 10,
  target_seconds: 45,
  superset_group: 2,
  slot_id: "slot-a",
  load_confirmed: true,
};

/**
 * Migration 016 (OR-09): no tool reads or writes these three yet (W1-03 and
 * W3-07 follow), so tests that go through `create_training_plan` leave them
 * out; they are tested at the dataset level in db-planner-v2.test.ts.
 */
const DATASET_ONLY = [
  "target_seconds",
  "superset_group",
  "slot_id",
  "load_confirmed",
];
const TOOL_FIELDS = PLAN_ITEM_FIELDS.filter(
  (spec) => !DATASET_ONLY.includes(spec.field),
);

function schemaKeys(): string[] {
  // The schema is wrapped (refinement, readonly); walk down to the object.
  let node = ArnoldPlanItemSchema as unknown as {
    shape?: Record<string, unknown>;
    def?: { innerType?: unknown };
    unwrap?: () => unknown;
  };
  for (let i = 0; i < 5 && !node.shape; i++)
    node = (node.def?.innerType ?? node.unwrap?.()) as typeof node;
  return Object.keys(node.shape ?? {});
}

describe("register of plan position fields (I-08)", () => {
  it("has exactly one entry per column outside identity and ordering", () => {
    const expected = schemaKeys()
      .filter((key) => !NOT_IN_REGISTER.includes(key))
      .sort();
    const registered = PLAN_ITEM_FIELDS.map((spec) => spec.field);
    expect(expected.length).toBeGreaterThan(10);
    expect(new Set(registered).size).toBe(registered.length);
    expect([...registered].sort()).toEqual(expected);
  });

  it("has a sample value for each field, valid in the schema", () => {
    expect(Object.keys(SAMPLE).sort()).toEqual(
      PLAN_ITEM_FIELDS.map((spec) => spec.field).sort(),
    );
  });

  it("keeps today's exceptions", () => {
    const by = Object.fromEntries(PLAN_ITEM_FIELDS.map((s) => [s.field, s]));
    expect(SESSION_SETTING_FIELDS.map((s) => s.field)).toEqual([
      "preferred_weekday",
      "cardio_finisher_min",
    ]);
    // A copied session is another day, but keeps its cardio.
    expect(by.preferred_weekday.on_duplicate).toBe(false);
    expect(by.cardio_finisher_min.on_duplicate).toBe(true);
    // A temporary adjustment drops both.
    expect(by.preferred_weekday.on_adjustment).toBe("skip");
    expect(by.cardio_finisher_min.on_adjustment).toBe("skip");
    // The weight belongs to the movement, role and effort to the place.
    expect(by.target_load_kg.on_replace).toBe("clear");
    expect(by.exercise_role.on_replace).toBe("place");
    expect(by.target_rir.on_replace).toBe("place");
    expect(by.set_scheme.on_replace).toBe("place");
    // Absent rather than null in a stored row.
    expect(
      PLAN_ITEM_FIELDS.filter((s) => s.absent_when_null).map((s) => s.field),
    ).toEqual([
      "exercise_role",
      "target_rir",
      "set_scheme",
      "preferred_weekday",
      "cardio_finisher_min",
      "target_seconds",
      "superset_group",
      "slot_id",
      "load_confirmed",
    ]);
  });

  it("derives the comparison lists and labels", () => {
    expect(comparisonFields("target").map(([field]) => field)).toEqual([
      "target_sets",
      "rep_min",
      "rep_max",
      "target_load_kg",
      "target_load_basis",
      "rest_seconds",
      "notes",
      "exercise_role",
      "target_rir",
      "set_scheme",
      "target_seconds",
      "superset_group",
    ]);
    expect(comparisonFields("execution")).toEqual([
      ["target_execution_mode", "Ausführung"],
      ["target_implement_count", "Anzahl Geräte"],
    ]);
    expect(rowLabels().target_sets).toBe("Sätze");
    expect(rowLabels().preferred_weekday).toBeUndefined();
    expect(displayField("target_load_kg", 80)).toBe("80 kg");
    expect(displayField("rest_seconds", 90)).toBe("90 s");
    expect(displayField("notes", null)).toBeNull();
    expect(displayField("rep_min", 6)).toBe("6");
  });

  it("reads null columns as absent, and only those", () => {
    const row = rowWithoutNulls({
      target_sets: null,
      notes: null,
      exercise_role: null,
      target_rir: 0,
      set_scheme: null,
      preferred_weekday: null,
      cardio_finisher_min: 10,
    });
    expect(row).toEqual({
      target_sets: null,
      notes: null,
      target_rir: 0,
      cardio_finisher_min: 10,
    });
    expect("exercise_role" in row).toBe(false);
  });
});

/** A session with every field of the register filled in. */
const full = () =>
  session("Voll", ["plan-fx-bench"], {
    ...Object.fromEntries(
      POSITION_FIELDS.filter((spec) => !DATASET_ONLY.includes(spec.field)).map(
        (spec) => [spec.field, SAMPLE[spec.field]],
      ),
    ),
  });

async function fullDraft(h: Harness) {
  const result = await h.ok("create_training_plan", {
    request_id: "full-1",
    name: "Voller Plan",
    sessions: [
      {
        ...full(),
        preferred_weekday: SAMPLE.preferred_weekday,
        cardio_finisher_min: SAMPLE.cardio_finisher_min,
      },
    ],
  });
  return result.plan!.version;
}

const rowsOf = async (h: Harness, versionId: string) =>
  rawItems(await h.dataset(), versionId).filter(
    (row) => row.status === "active",
  ) as unknown as Record<string, unknown>[];

describe("a field with on_duplicate survives every copy path", () => {
  it("starts from a row that holds every field", async () => {
    const h = harness("empty");
    const version = await fullDraft(h);
    const [row] = await rowsOf(h, version.plan_version_id);
    for (const spec of TOOL_FIELDS)
      expect(row[spec.field], spec.field).toEqual(SAMPLE[spec.field]);
  });

  it("duplicate_session", async () => {
    const h = harness("empty");
    const version = await fullDraft(h);
    const result = await h.ok("update_plan_draft", {
      request_id: "dup-1",
      plan_version_id: version.plan_version_id,
      expected_row_revision: version.row_revision,
      edits: [
        {
          type: "duplicate_session",
          session_id: version.sessions[0].session_id,
          session_name: "Kopie",
        },
      ],
    });
    const rows = await rowsOf(h, result.plan!.version.plan_version_id);
    const copy = rows.find((row) => row.session_name === "Kopie")!;
    expect(copy).toBeDefined();
    for (const spec of TOOL_FIELDS) {
      if (spec.on_duplicate)
        expect(copy[spec.field], spec.field).toEqual(SAMPLE[spec.field]);
      else expect(copy[spec.field], spec.field).toBeUndefined();
    }
  });

  it("deriving a version keeps the position fields and the session settings", async () => {
    const h = harness("empty");
    const version = await fullDraft(h);
    const derived = (
      await h.ok("create_plan_version", {
        request_id: "derive-1",
        source_plan_version_id: version.plan_version_id,
      })
    ).plan!.version;
    const [row] = await rowsOf(h, derived.plan_version_id);
    // Deriving keeps the day as well; every field survives.
    for (const spec of TOOL_FIELDS)
      expect(row[spec.field], spec.field).toEqual(SAMPLE[spec.field]);
  });

  it("an adjustment copies the fields, except the session settings", async () => {
    const h = harness("empty");
    const version = await fullDraft(h);
    const [source] = (await rowsOf(
      h,
      version.plan_version_id,
    )) as unknown as ArnoldPlanItem[];
    let n = 0;
    const [out] = itemRows(
      {
        session_id: source.session_id,
        session_name: source.session_name,
        items: [
          {
            source,
            exercise_id: source.exercise_id,
            target_sets: source.target_sets,
            rest_seconds: source.rest_seconds,
            replaced: false,
          },
        ],
      },
      0,
      "temp-version",
      "week",
      new Map(),
      () => `new-${++n}`,
    );
    const row = out as unknown as Record<string, unknown>;
    for (const spec of TOOL_FIELDS) {
      if (spec.kind === "session_setting")
        expect(row[spec.field], spec.field).toBeUndefined();
      else expect(row[spec.field], spec.field).toEqual(SAMPLE[spec.field]);
    }
  });

  it("an adjusted swap clears what belongs to the old movement", async () => {
    const h = harness("empty");
    const version = await fullDraft(h);
    const [source] = (await rowsOf(
      h,
      version.plan_version_id,
    )) as unknown as ArnoldPlanItem[];
    const [out] = itemRows(
      {
        session_id: source.session_id,
        session_name: source.session_name,
        items: [
          {
            source,
            exercise_id: "other",
            target_sets: 2,
            rest_seconds: 60,
            replaced: true,
          },
        ],
      },
      0,
      "temp-version",
      "week",
      new Map(),
      () => "new-1",
      true,
    );
    expect(out.target_load_kg).toBeNull();
    expect(out).not.toHaveProperty("load_confirmed");
    expect(out.target_implement_count).toBeNull();
    expect(out.target_load_basis).toBeNull();
    expect(out.target_sets).toBe(2);
    expect(out.rest_seconds).toBe(60);
    expect(out.exercise_role).toBe("main");
    // Lighter: two more in reserve than the plan, capped at five.
    expect(out.target_rir).toBe(4);
  });
});

describe("replacing an exercise follows the register", () => {
  it("keeps sets, repetitions, rest, role, effort and scheme; clears weight and note", async () => {
    const h = harness("empty");
    const version = await fullDraft(h);
    const item = version.sessions[0].exercises[0];
    const result = await h.ok("update_plan_draft", {
      request_id: "rep-1",
      plan_version_id: version.plan_version_id,
      expected_row_revision: version.row_revision,
      edits: [
        {
          type: "replace_plan_exercise",
          plan_item_id: item.plan_item_id,
          new_exercise_id: "plan-fx-db-bench",
        },
      ],
    });
    const [row] = await rowsOf(h, result.plan!.version.plan_version_id);
    expect(row.exercise_id).toBe("plan-fx-db-bench");
    for (const spec of POSITION_FIELDS) {
      if (spec.on_replace === "clear" || DATASET_ONLY.includes(spec.field))
        continue;
      expect(row[spec.field], spec.field).toEqual(SAMPLE[spec.field]);
    }
    expect(row.target_load_kg).toBeNull();
    expect(row.notes).toBeNull();
    expect(row.preferred_weekday).toBe(3);
    expect(row.cardio_finisher_min).toBe(10);
  });
});
