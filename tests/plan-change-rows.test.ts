import { describe, expect, it } from "vitest";
import { planChangeGroups } from "../src/shared/plan-change-rows";
import {
  PLAN_CHANGE_KINDS,
  type PlanChange,
} from "../src/shared/plan-contract";

const change = (
  kind: PlanChange["kind"],
  parts: Partial<PlanChange> = {},
): PlanChange => ({
  kind,
  session_id: null,
  session_name: null,
  plan_item_id: null,
  exercise_id: null,
  exercise_name: null,
  field: null,
  before: null,
  after: null,
  label: "technisch",
  ...parts,
});

describe("planChangeGroups", () => {
  it("shows a moved training day as position old → new", () => {
    const [group] = planChangeGroups([
      change("session_reordered", {
        session_name: "Pull",
        field: "session_order",
        before: "2",
        after: "1",
      }),
    ]);
    expect(group).toMatchObject({
      title: "Pull",
      rows: [
        { label: "Reihenfolge", before: "Position 2", after: "Position 1" },
      ],
    });
  });

  it("shows a swapped exercise under its training day", () => {
    const [group] = planChangeGroups([
      change("exercise_replaced", {
        session_name: "Push",
        exercise_name: "Schrägbankdrücken",
        before: "Bankdrücken",
        after: "Schrägbankdrücken",
      }),
    ]);
    expect(group).toMatchObject({
      title: "Push",
      status: "changed",
      rows: [{ before: "Bankdrücken", after: "Schrägbankdrücken" }],
    });
  });

  it("names added and removed things under their unit", () => {
    const groups = planChangeGroups([
      change("exercise_added", { session_name: "Push", after: "Dips" }),
      change("exercise_removed", { session_name: "Push", before: "Flys" }),
      change("session_added", { session_name: "Arme", after: "Arme" }),
      change("session_removed", { session_name: "Beine", before: "Beine" }),
    ]);
    expect(groups).toMatchObject([
      { title: "Push", status: "changed", added: ["Dips"], removed: ["Flys"] },
      { title: "Arme", status: "new" },
      { title: "Beine", status: "gone" },
    ]);
  });

  it("labels a target change with exercise and a readable field", () => {
    const [group] = planChangeGroups([
      change("targets_changed", {
        session_name: "Push",
        exercise_name: "Bankdrücken",
        field: "target_sets",
        before: "3",
        after: "4",
      }),
    ]);
    expect(group!.rows).toMatchObject([
      { label: "Bankdrücken · Sätze", before: "3", after: "4" },
    ]);
  });

  it("says 'nicht gesetzt' for a missing side, never null", () => {
    const [group] = planChangeGroups([
      change("targets_changed", {
        session_name: "Push",
        exercise_name: "Bankdrücken",
        field: "target_load_kg",
        before: null,
        after: "60 kg",
      }),
    ]);
    expect(group!.rows[0]!.before).toBe("nicht gesetzt");
  });

  it("shows every change kind, without null or undefined", () => {
    for (const kind of PLAN_CHANGE_KINDS) {
      const groups = planChangeGroups([change(kind, { session_name: "Push" })]);
      expect(groups, kind).toHaveLength(1);
      expect(JSON.stringify(groups), kind).not.toMatch(/: ?null|undefined/);
    }
  });

  it("gives an empty comparison no groups", () => {
    expect(planChangeGroups([])).toEqual([]);
  });
});
