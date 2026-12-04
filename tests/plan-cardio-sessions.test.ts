/**
 * W3-07c (ARN-WP, AB-60, AB-61, PB-09, I-10): own cardio sessions are written
 * with the version and edited with `add`/`update`/`remove_cardio_session` in
 * route v2; route v1 refuses those edits as before. `slot_id` stays on a
 * position through replacement and reordering. All plans and values are
 * invented (planner B case B22 over a new tracker's starter catalog, and the
 * plan fixture "Push Pull Legs").
 */
import type { McpServer } from "@modelcontextprotocol/server";
import { describe, expect, it } from "vitest";
import { registerPlanTools } from "../src/server/mcp-plan";
import type { PlanRule } from "../src/analytics/planner/types";
import {
  cardioSessionName,
  diffCardioSessions,
} from "../src/server/plan/cardio-sessions";
import { planFixtureDataset } from "../src/server/plan/fixture";
import {
  canonical,
  type EntityChange,
} from "../src/server/workout/infrastructure";
import {
  ArnoldDatasetSchema,
  type ArnoldDataset,
  type ArnoldPlanCardioSession,
} from "../src/shared/arnold-schema-v1";
import { PlanAdjustmentWriteResponseSchema } from "../src/shared/plan-adjustment-contract";
import type {
  TrainingPlanCardioSession,
  TrainingPlanVersion,
} from "../src/shared/plan-contract";
import { harness, type Harness } from "./fixtures/arnold-plan";
import { inputOf, SCAFFOLD_DATASET, scaffoldOf } from "./helpers/plan-scaffold";
import { PLANNER_MODES } from "./helpers/planner-modes";

/** No rule at all: activation is never blocked by a finding. */
const NO_RULES: readonly PlanRule[] = [];

/**
 * A stored route v2 draft from the scaffold of B22 (real rules), with ids
 * that no later harness issues again ("src-" instead of "gen-").
 */
async function v2Source(
  extraCardio: ArnoldPlanCardioSession[] = [],
): Promise<{ data: ArnoldDataset; id: string }> {
  const h = harness("empty", { dataset: SCAFFOLD_DATASET, planner: "v2" });
  const created = await h.plans.createFromScaffold(inputOf(scaffoldOf("B22")));
  expect(created.ok, JSON.stringify(created.error)).toBe(true);
  const data = await h.dataset();
  const id = created.result!.plan!.version.plan_version_id;
  const withCardio = {
    ...data,
    planCardioSessions: [
      ...(data.planCardioSessions ?? []),
      ...extraCardio.map((row) => ({ ...row, plan_version_id: id })),
    ],
  };
  return {
    data: ArnoldDatasetSchema.parse(
      JSON.parse(JSON.stringify(withCardio).replaceAll('"gen-', '"src-')),
    ),
    id: id.replace(/^gen-/, "src-"),
  };
}

const cardioRow = (
  over: Partial<ArnoldPlanCardioSession> = {},
): ArnoldPlanCardioSession => ({
  plan_cardio_session_id: "gen-cardio-row",
  plan_version_id: "set-by-v2Source",
  session_id: "gen-cardio-session",
  session_order: 1,
  session_name: "Rad locker",
  minutes: 30,
  intensity: "easy",
  modality: "bike",
  status: "active",
  row_revision: 1,
  ...over,
});

/** The version as stored now. */
async function current(h: Harness, id: string) {
  return (await h.plans.getPlan({ plan_version_id: id })).plan;
}

let requests = 0;
async function edit(h: Harness, id: string, edits: Record<string, unknown>[]) {
  const version = await current(h, id);
  return h.write("update_plan_draft", {
    request_id: `cardio-${++requests}`,
    plan_version_id: id,
    expected_row_revision: version.row_revision,
    edits,
  });
}

/** Weekdays without a strength, run or cardio session. */
function freeDays(version: TrainingPlanVersion): number[] {
  const taken = new Set<number>();
  for (const s of version.sessions)
    if (s.preferred_weekday) taken.add(s.preferred_weekday);
  for (const r of version.run_sessions ?? [])
    if (r.preferred_weekday) taken.add(r.preferred_weekday);
  for (const c of version.cardio_sessions ?? [])
    if (c.preferred_weekday) taken.add(c.preferred_weekday);
  return [1, 2, 3, 4, 5, 6, 7].filter((d) => !taken.has(d));
}

const cardioRows = (data: ArnoldDataset, id: string) =>
  (data.planCardioSessions ?? []).filter((c) => c.plan_version_id === id);

const add = (over: Record<string, unknown> = {}) => ({
  type: "add_cardio_session",
  minutes: 30,
  intensity: "easy",
  modality: "bike",
  preferred_weekday: null,
  ...over,
});

/** Writes raw row changes straight into the store, bypassing the service. */
function apply(h: Harness, changes: EntityChange[]) {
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

describe.each(PLANNER_MODES)("cardio edits, planner %s", (planner) => {
  it(
    planner === "v2"
      ? "adds, changes and removes a cardio session (tombstone)"
      : "refuses add, update and remove with VALIDATION_ERROR and changes nothing",
    async () => {
      const source = await v2Source([cardioRow()]);
      const h = harness("empty", { dataset: source.data, planner });
      const before = canonical(await h.dataset());
      const sessionId = "src-cardio-session";
      if (planner === "v1") {
        for (const e of [
          add(),
          { type: "update_cardio_session", session_id: sessionId, minutes: 40 },
          { type: "remove_cardio_session", session_id: sessionId },
          // Out of range stays a shape error in route v1.
          add({ minutes: 5 }),
        ]) {
          const response = await edit(h, source.id, [e]);
          expect(response.ok, String(e.type)).toBe(false);
          expect(response.error!.code, String(e.type)).toBe("VALIDATION_ERROR");
        }
        expect(canonical(await h.dataset())).toBe(before);
        return;
      }
      const version = await current(h, source.id);
      const [day] = freeDays(version);
      expect(day).toBeDefined();
      // Add, on a free day, without a name: Arnold names it.
      const added = await edit(h, source.id, [
        add({ preferred_weekday: day, intensity: "moderate" }),
      ]);
      expect(added.ok, JSON.stringify(added.error)).toBe(true);
      let rows = cardioRows(await h.dataset(), source.id);
      expect(rows).toHaveLength(2);
      const fresh = rows.find((r) => r.session_id !== sessionId)!;
      expect(fresh).toMatchObject({
        session_name: cardioSessionName("bike", "moderate"),
        preferred_weekday: day,
        minutes: 30,
        intensity: "moderate",
        modality: "bike",
        status: "active",
        row_revision: 1,
      });
      // The new session id is free in the whole version.
      const others = [
        ...version.sessions.map((s) => s.session_id),
        ...(version.run_sessions ?? []).map((s) => s.session_id),
      ];
      expect(others).not.toContain(fresh.session_id);

      // A planned draft keeps a weekday per unit (A-1, W3-09a): "no day"
      // is refused and changes nothing.
      const noDay = await edit(h, source.id, [
        {
          type: "update_cardio_session",
          session_id: fresh.session_id,
          preferred_weekday: null,
        },
      ]);
      expect(noDay.ok).toBe(false);
      expect(noDay.error!.code).toBe("VALIDATION_ERROR");
      // Change: minutes, intensity and the day; Arnold's name follows.
      const [other] = freeDays(await current(h, source.id));
      const changed = await edit(h, source.id, [
        {
          type: "update_cardio_session",
          session_id: fresh.session_id,
          minutes: 45,
          intensity: "hard",
          preferred_weekday: other,
        },
      ]);
      expect(changed.ok, JSON.stringify(changed.error)).toBe(true);
      rows = cardioRows(await h.dataset(), source.id);
      const after = rows.find((r) => r.session_id === fresh.session_id)!;
      expect(after).toMatchObject({
        session_name: cardioSessionName("bike", "hard"),
        minutes: 45,
        intensity: "hard",
        row_revision: 2,
      });
      expect(after.preferred_weekday).toBe(other);
      // A name the user gave stays when the kind changes.
      await edit(h, source.id, [
        {
          type: "update_cardio_session",
          session_id: sessionId,
          modality: "rowing",
        },
      ]);
      expect(
        cardioRows(await h.dataset(), source.id).find(
          (r) => r.session_id === sessionId,
        ),
      ).toMatchObject({ session_name: "Rad locker", modality: "rowing" });

      // Remove: the row stays as a tombstone, the projection drops it.
      const removed = await edit(h, source.id, [
        { type: "remove_cardio_session", session_id: fresh.session_id },
      ]);
      expect(removed.ok, JSON.stringify(removed.error)).toBe(true);
      const tomb = cardioRows(await h.dataset(), source.id).find(
        (r) => r.session_id === fresh.session_id,
      )!;
      expect(tomb).toMatchObject({ status: "removed", row_revision: 3 });
      const projected = removed.result!.plan!.version.cardio_sessions ?? [];
      expect(projected.map((c) => c.session_id)).toEqual([sessionId]);
      expect(
        (
          await h.plans.getPlan({
            plan_version_id: source.id,
            include_removed: true,
          })
        ).plan.cardio_sessions?.map((c) => c.status),
      ).toContain("removed");
      // A removed session is gone for further edits.
      const again = await edit(h, source.id, [
        { type: "remove_cardio_session", session_id: fresh.session_id },
      ]);
      expect(again.error!.code).toBe("SESSION_NOT_FOUND");
      // The change lines of the write speak German and name the session.
      expect(removed.result!.changes.map((c) => c.label)).toContain(
        `Cardio-Einheit "${cardioSessionName("bike", "hard")}" entfernt`,
      );
    },
  );
});

describe("cardio edits in route v2", () => {
  it("stores a version with two cardio sessions in one batch", async () => {
    const source = await v2Source();
    const h = harness("empty", { dataset: source.data, planner: "v2" });
    const [first, second] = freeDays(await current(h, source.id));
    expect(second).toBeDefined();
    const response = await edit(h, source.id, [
      add({ preferred_weekday: first, session_name: "Rad am Morgen" }),
      add({
        preferred_weekday: second,
        modality: "walking",
        minutes: 40,
        session_order: 1,
      }),
    ]);
    expect(response.ok, JSON.stringify(response.error)).toBe(true);
    const projected = response.result!.plan!.version.cardio_sessions!;
    expect(projected.map((c) => [c.session_name, c.session_order])).toEqual([
      [cardioSessionName("walking", "easy"), 1],
      ["Rad am Morgen", 2],
    ]);
    expect(new Set(projected.map((c) => c.session_id)).size).toBe(2);
    expect(cardioRows(await h.dataset(), source.id)).toHaveLength(2);
    // Audit: one event per new cardio session, values only, never the name.
    const events = [...h.store.audit.events.values()].filter(
      (e) => e.operation_id === `cardio-${requests}`,
    );
    const created = events.filter(
      (e) => e.event_type === "PLAN_CARDIO_SESSION_CREATED",
    );
    expect(created.map((e) => e.entity_id).sort()).toEqual(
      projected.map((c) => c.session_id).sort(),
    );
    expect(created[0]!.changes).toMatchObject({
      minutes: { before: null },
      intensity: { before: null },
      modality: { before: null },
      status: { before: null, after: "active" },
    });
    expect(JSON.stringify(events)).not.toContain("Rad am Morgen");
    expect(events.some((e) => e.event_type === "SESSION_ADDED")).toBe(false);
  });

  it("records change and removal as their own audit events without the name", async () => {
    const source = await v2Source([cardioRow({ session_name: "Mein Rad" })]);
    const h = harness("empty", { dataset: source.data, planner: "v2" });
    await edit(h, source.id, [
      {
        type: "update_cardio_session",
        session_id: "src-cardio-session",
        minutes: 50,
        session_name: "Mein neues Rad",
      },
    ]);
    const updateId = `cardio-${requests}`;
    await edit(h, source.id, [
      { type: "remove_cardio_session", session_id: "src-cardio-session" },
    ]);
    const removeId = `cardio-${requests}`;
    const audit = [...h.store.audit.events.values()];
    const updated = audit.find(
      (e) =>
        e.operation_id === updateId &&
        e.event_type === "PLAN_CARDIO_SESSION_UPDATED",
    )!;
    expect(updated.entity_id).toBe("src-cardio-session");
    expect(updated.changes).toEqual({
      minutes: { before: 30, after: 50 },
      session_name: { before: null, after: null },
    });
    const removed = audit.find(
      (e) =>
        e.operation_id === removeId &&
        e.event_type === "PLAN_CARDIO_SESSION_REMOVED",
    )!;
    expect(removed.changes).toEqual({
      status: { before: "active", after: "removed" },
    });
    expect(JSON.stringify(audit)).not.toContain("Mein");
  });

  it.each([
    ["minutes below 10", add({ minutes: 5 })],
    ["minutes above 90", add({ minutes: 95 })],
    ["unknown intensity", add({ intensity: "extreme" })],
    ["unknown kind", add({ modality: "swimming" })],
    [
      "update with minutes above 90",
      {
        type: "update_cardio_session",
        session_id: "src-cardio-session",
        minutes: 120,
      },
    ],
    [
      "update with an unknown intensity",
      {
        type: "update_cardio_session",
        session_id: "src-cardio-session",
        intensity: "max",
      },
    ],
  ])(
    "refuses %s with CARDIO_EDIT_INVALID and writes nothing",
    async (_, bad) => {
      const source = await v2Source([cardioRow()]);
      const h = harness("empty", { dataset: source.data, planner: "v2" });
      const before = canonical(await h.dataset());
      const response = await edit(h, source.id, [bad]);
      expect(response.ok).toBe(false);
      expect(response.error!.code).toBe("CARDIO_EDIT_INVALID");
      expect(response.error!.details.join(" ")).toMatch(/^edits\.0\./);
      expect(canonical(await h.dataset())).toBe(before);
    },
  );

  it("refuses a day that a strength, run or cardio session already has (CARDIO_EDIT_INVALID)", async () => {
    const source = await v2Source([cardioRow({ preferred_weekday: 7 })]);
    const h = harness("empty", { dataset: source.data, planner: "v2" });
    const version = await current(h, source.id);
    const strengthDay = version.sessions.find(
      (s) => s.preferred_weekday,
    )?.preferred_weekday;
    const occupied = [strengthDay, 7].filter((d): d is number => !!d);
    const runDay = (version.run_sessions ?? []).find(
      (r) => r.preferred_weekday,
    )?.preferred_weekday;
    if (runDay) occupied.push(runDay);
    expect(occupied.length).toBeGreaterThanOrEqual(2);
    const before = canonical(await h.dataset());
    for (const day of occupied) {
      const response = await edit(h, source.id, [
        add({ preferred_weekday: day }),
      ]);
      expect(response.error?.code, `day ${day}`).toBe("CARDIO_EDIT_INVALID");
    }
    // Moving a second cardio session onto the day of the first one, too.
    const [free] = freeDays(version);
    const added = await edit(h, source.id, [
      add({ preferred_weekday: free, session_name: "Gehen" }),
    ]);
    expect(added.ok, JSON.stringify(added.error)).toBe(true);
    const walk = added.result!.plan!.version.cardio_sessions!.find(
      (c) => c.session_name === "Gehen",
    )!;
    const moved = await edit(h, source.id, [
      {
        type: "update_cardio_session",
        session_id: walk.session_id,
        preferred_weekday: 7,
      },
    ]);
    expect(moved.error?.code).toBe("CARDIO_EDIT_INVALID");
    // Keeping its own day is no collision.
    const same = await edit(h, source.id, [
      {
        type: "update_cardio_session",
        session_id: walk.session_id,
        preferred_weekday: free,
        minutes: 35,
      },
    ]);
    expect(same.ok, JSON.stringify(same.error)).toBe(true);
    expect(before).not.toBe(canonical(await h.dataset()));
  });

  it("shares the name and id space with the other sessions of the version", async () => {
    const source = await v2Source([cardioRow()]);
    const h = harness("empty", { dataset: source.data, planner: "v2" });
    const version = await current(h, source.id);
    const strength = version.sessions[0]!;
    const clash = await edit(h, source.id, [
      add({ session_name: strength.session_name }),
    ]);
    expect(clash.error?.code).toBe("VALIDATION_ERROR");
    // A strength session cannot take the cardio session's name either.
    const rename = await edit(h, source.id, [
      {
        type: "rename_session",
        session_id: strength.session_id,
        session_name: "Rad locker",
      },
    ]);
    expect(rename.error?.code).toBe("VALIDATION_ERROR");
    const unknown = await edit(h, source.id, [
      {
        type: "update_cardio_session",
        session_id: strength.session_id,
        minutes: 40,
      },
    ]);
    expect(unknown.error?.code).toBe("SESSION_NOT_FOUND");
  });

  it("checks after every cardio edit with the real rules; writing and reading give the same findings", async () => {
    const source = await v2Source();
    const h = harness("empty", { dataset: source.data, planner: "v2" });
    // Two hard cardio sessions: at most one per week (AB-60), each on a
    // free day (a planned draft needs a weekday per unit, A-1).
    const [first, second] = freeDays(await current(h, source.id));
    const response = await edit(h, source.id, [
      add({
        intensity: "hard",
        session_name: "Rudern hart",
        modality: "rowing",
        preferred_weekday: first,
      }),
      add({
        intensity: "hard",
        session_name: "Rad hart",
        preferred_weekday: second,
      }),
    ]);
    expect(response.ok, JSON.stringify(response.error)).toBe(true);
    const written = response.result!.validation!;
    expect(written.rule_mode).toBe("planned");
    expect(written.findings!.map((f) => f.code)).toEqual(
      expect.arrayContaining([
        expect.stringMatching(/^(hard_units_exceeded|hard_run_forbidden)$/),
      ]),
    );
    const read = await h.plans.validate({ plan_version_id: source.id });
    expect(read.findings).toEqual(written.findings);
    expect(read.valid).toBe(written.valid);
    // Removing one of them is checked again.
    const hard = response.result!.plan!.version.cardio_sessions!;
    const fewer = await edit(h, source.id, [
      { type: "remove_cardio_session", session_id: hard[0]!.session_id },
    ]);
    expect(fewer.ok).toBe(true);
    const again = await h.plans.validate({ plan_version_id: source.id });
    expect(again.findings).toEqual(fewer.result!.validation!.findings);
    expect(again.findings!.some((f) => f.data?.hard_cardio === 2)).toBe(false);
  });
});

describe("cardio rows of an activated version", () => {
  it("are frozen: no edit, no raw row change (I-10)", async () => {
    const source = await v2Source([cardioRow()]);
    const h = harness("empty", {
      dataset: source.data,
      planner: "v2",
      planRules: NO_RULES,
    });
    const version = await current(h, source.id);
    await h.ok("activate_training_plan", {
      request_id: "act-cardio",
      plan_version_id: source.id,
      expected_row_revision: version.row_revision,
      confirmation: {
        plan_version_id: source.id,
        row_revision: version.row_revision,
        confirmed: true,
      },
    });
    const edited = await edit(h, source.id, [
      {
        type: "update_cardio_session",
        session_id: "src-cardio-session",
        minutes: 40,
      },
    ]);
    expect(edited.error?.code).toBe("PLAN_NOT_EDITABLE");
    const [row] = cardioRows(await h.dataset(), source.id);
    await expect(
      apply(h, [
        {
          table: "planCardioSessions",
          before: row!,
          after: { ...row!, minutes: 40, row_revision: row!.row_revision + 1 },
        },
      ]),
    ).rejects.toMatchObject({ code: "PERMISSION_DENIED" });
  });

  it("are not inherited by a temporary version of an adjustment", async () => {
    const base = planFixtureDataset("active_ppl");
    const dataset = ArnoldDatasetSchema.parse({
      ...base,
      planCardioSessions: [
        cardioRow({
          plan_cardio_session_id: "pfx-cardio-row",
          plan_version_id: "pfx-v2",
          session_id: "pfx-cardio",
        }),
      ],
    });
    const h = harness("active_ppl", {
      dataset,
      now: "2026-11-17T09:00:00Z",
      planner: "v2",
    });
    const response = PlanAdjustmentWriteResponseSchema.parse(
      await h.plans.adjustments.execute("create_plan_adjustment", {
        request_id: "adj-cardio",
        timezone: "Europe/Berlin",
        kind: "week",
        sessions_per_week: 2,
        minutes_per_session: 30,
      }),
    );
    expect(response.error, JSON.stringify(response.error)).toBeNull();
    const data = await h.dataset();
    const temporary = data.plans.filter((p) => p.status === "temporary");
    expect(temporary).toHaveLength(1);
    expect(cardioRows(data, temporary[0]!.plan_version_id)).toEqual([]);
    expect(cardioRows(data, "pfx-v2")).toHaveLength(1);
  });
});

describe.each(PLANNER_MODES)(
  "slot_id on the positions, planner %s (AB-61)",
  (planner) => {
    it("stays on replacement and reordering", async () => {
      const source = await v2Source();
      const h = harness("empty", { dataset: source.data, planner });
      const version = await current(h, source.id);
      const data = await h.dataset();
      const slotOf = (rows: ArnoldDataset, planItemId: string) =>
        rows.planItems.find((i) => i.plan_item_id === planItemId)?.slot_id;
      const session = version.sessions.find((s) => s.exercises.length >= 2)!;
      const [first, second] = session.exercises;
      const slot = slotOf(data, first!.plan_item_id);
      expect(slot).toEqual(expect.any(String));
      // Another movement: a new position id, the same place.
      const other = data.exercises.find(
        (e) =>
          e.exercise_id !== first!.exercise_id &&
          e.exercise_id !== second!.exercise_id &&
          e.default_execution_mode === first!.target_execution_mode &&
          !session.exercises.some((x) => x.exercise_id === e.exercise_id),
      )!;
      const replaced = await edit(h, source.id, [
        {
          type: "replace_plan_exercise",
          plan_item_id: first!.plan_item_id,
          new_exercise_id: other.exercise_id,
        },
      ]);
      expect(replaced.ok, JSON.stringify(replaced.error)).toBe(true);
      let rows = await h.dataset();
      const fresh = rows.planItems.find(
        (i) =>
          i.plan_version_id === source.id &&
          i.status === "active" &&
          i.exercise_id === other.exercise_id,
      )!;
      expect(fresh.plan_item_id).not.toBe(first!.plan_item_id);
      expect(fresh.slot_id).toBe(slot);
      // The same movement with new targets keeps the position and its place.
      const secondSlot = slotOf(rows, second!.plan_item_id);
      await edit(h, source.id, [
        {
          type: "replace_plan_exercise",
          plan_item_id: second!.plan_item_id,
          new_exercise_id: second!.exercise_id,
          target_sets: 4,
        },
      ]);
      rows = await h.dataset();
      expect(slotOf(rows, second!.plan_item_id)).toBe(secondSlot);
      // Reordering the positions and the sessions moves nothing else.
      const ids = (await current(h, source.id)).sessions
        .find((s) => s.session_id === session.session_id)!
        .exercises.map((e) => e.plan_item_id);
      const slotsBefore = new Map(ids.map((id) => [id, slotOf(rows, id)]));
      const order = (await current(h, source.id)).sessions.map(
        (s) => s.session_id,
      );
      const reordered = await edit(h, source.id, [
        {
          type: "reorder_plan_exercises",
          session_id: session.session_id,
          plan_item_ids: [...ids].reverse(),
        },
        ...(order.length > 1
          ? [{ type: "reorder_sessions", session_ids: [...order].reverse() }]
          : []),
      ]);
      expect(reordered.ok, JSON.stringify(reordered.error)).toBe(true);
      rows = await h.dataset();
      for (const [id, value] of slotsBefore)
        expect(slotOf(rows, id), id).toBe(value);
    });
  },
);

describe("diffCardioSessions", () => {
  const row = (
    over: Partial<TrainingPlanCardioSession> = {},
  ): TrainingPlanCardioSession => ({
    plan_cardio_session_id: "c-row",
    session_id: "c1",
    session_name: "Rad locker",
    session_order: 1,
    preferred_weekday: 2,
    minutes: 30,
    intensity: "easy",
    modality: "bike",
    status: "active",
    row_revision: 1,
    ...over,
  });

  it("reports added, renamed, changed and removed sessions in German", () => {
    const changes = diffCardioSessions(
      [row(), row({ session_id: "c2", session_name: "Gehen" })],
      [
        row({
          session_name: "Rad zügig",
          minutes: 40,
          intensity: "moderate",
          preferred_weekday: null,
        }),
        row({ session_id: "c3", session_name: "Rudern", modality: "rowing" }),
      ],
    );
    expect(changes.map((c) => c.label)).toEqual([
      'Cardio-Einheit umbenannt: "Rad locker" → "Rad zügig"',
      'Cardio-Einheit "Rad zügig": Dauer 30 Min. → 40 Min.',
      'Cardio-Einheit "Rad zügig": Intensität locker → mittel',
      'Cardio-Einheit "Rad zügig": Wunschtag Di → kein fester Tag',
      'Cardio-Einheit "Rudern" hinzugefügt (30 Min., Rudern, locker)',
      'Cardio-Einheit "Gehen" entfernt',
    ]);
    // Stored values stay machine-readable.
    expect(changes.find((c) => c.field === "intensity")).toMatchObject({
      before: "easy",
      after: "moderate",
    });
  });

  it("ignores removed rows and pairs across families by name", () => {
    expect(
      diffCardioSessions(
        [row({ status: "removed" })],
        [row({ status: "removed", minutes: 60 })],
      ),
    ).toEqual([]);
    expect(diffCardioSessions([row()], [row({ session_id: "other" })])).toEqual(
      [],
    );
  });
});

describe.each(PLANNER_MODES)(
  "update_plan_draft description, planner %s",
  (planner) => {
    it(
      planner === "v2"
        ? "names the cardio edits and CARDIO_EDIT_INVALID"
        : "keeps its text without the cardio edits",
      () => {
        const descriptions = new Map<string, string>();
        const server = {
          registerTool: (name: string, spec: { description?: string }) =>
            descriptions.set(name, spec.description ?? ""),
        } as unknown as McpServer;
        registerPlanTools(server, harness("empty", { planner }).plans);
        const text = descriptions.get("update_plan_draft")!;
        expect(text.length).toBeGreaterThan(80);
        for (const word of [
          "add_cardio_session",
          "update_cardio_session",
          "remove_cardio_session",
          "CARDIO_EDIT_INVALID",
        ])
          if (planner === "v2") expect(text).toContain(word);
          else expect(text).not.toContain(word);
      },
    );
  },
);
