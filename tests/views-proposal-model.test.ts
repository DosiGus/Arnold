/**
 * The editable proposal rows (OBP-006): which pill, which text, the warm-up
 * line, the missing weights and the wheel's steps. Pure mapping.
 */
import { describe, expect, it } from "vitest";
import type { OnboardingState } from "../src/shared/onboarding-contract";
import {
  loadWheelOf,
  missingLoadsOf,
  missingLoadsText,
  movedIds,
  proposalLoadOf,
  proposalSessionsOf,
  warmupLineOf,
} from "../src/views/model/onboarding";

const item = (
  plan_item_id: string,
  exercise_name: string,
  target_load_kg: number | null,
  target_load_basis: string | null,
) => ({
  plan_item_id,
  exercise_name,
  target_load_kg,
  target_load_basis,
  status: "active",
  target_sets: 3,
  rep_min: 8,
  rep_max: 10,
});

const state = {
  plan: {
    sessions: [
      {
        session_id: "s1",
        exercises: [
          item("a", "Bankdrücken", 60, "total"),
          item("b", "Schulterdrücken", 14, "per_implement"),
          item("c", "Latzug", null, "machine_display"),
          item("d", "Liegestütze", null, "bodyweight_only"),
          { ...item("e", "Alt", 10, "total"), status: "removed" },
        ],
      },
    ],
  },
  load_estimates: [{ plan_item_id: "a", lighter: 55, normal: 60, heavier: 65 }],
  proposal: {
    sessions: [
      {
        session_id: "s1",
        warmup: {
          general_minutes: 5,
          plan_item_id: "a",
          exercise_name: "Bankdrücken",
          sets: [
            { reps: 8, load_kg: 27.5 },
            { reps: 3, load_kg: 40 },
          ],
          note: null,
        },
        exercises: [
          {
            plan_item_id: "a",
            equipment_label: "Langhantel",
            can_have_load: true,
          },
          {
            plan_item_id: "b",
            equipment_label: "Kurzhantel",
            can_have_load: true,
          },
          {
            plan_item_id: "c",
            equipment_label: "Maschine",
            can_have_load: true,
          },
          {
            plan_item_id: "d",
            equipment_label: "Körpergewicht",
            can_have_load: false,
          },
        ],
      },
    ],
  },
} as unknown as OnboardingState;

describe("the proposal rows", () => {
  const session = proposalSessionsOf(state).get("s1")!;

  it("shows estimate, set weight, open weight and bodyweight", () => {
    expect(session.rows.map((r) => r.load.text)).toEqual([
      "≈ 60 kg",
      "14 kg",
      "Gewicht offen",
      "Körpergewicht",
    ]);
    expect(session.rows.map((r) => r.load.kind)).toEqual([
      "estimated",
      "set",
      "open",
      "bodyweight",
    ]);
  });

  it("adds per dumbbell and the equipment line, never removed rows", () => {
    const b = session.rows[1]!;
    expect(b.load.kind !== "bodyweight" && b.load.suffix).toBe("je Hantel");
    expect(session.rows[0]!.detail).toBe("Langhantel · 3 × 8–10");
    expect(session.rows.map((r) => r.name)).not.toContain("Alt");
  });

  it("writes the warm-up in German numbers", () => {
    expect(session.warmup).toBe(
      "Aufwärmen: 5 Min. locker, dann Bankdrücken 8 × 27,5 kg und 3 × 40 kg",
    );
    expect(
      warmupLineOf({
        general_minutes: 5,
        plan_item_id: null,
        exercise_name: null,
        sets: [],
        note: "Erster Satz leicht.",
      }),
    ).toBe("Aufwärmen: 5 Min. locker. Erster Satz leicht.");
  });

  it("counts only open weights that can be set", () => {
    const sessions = proposalSessionsOf(state);
    expect(missingLoadsOf(sessions)).toBe(1);
    expect(missingLoadsText(1)).toBe("Bei 1 Übung fehlt noch ein Gewicht.");
    expect(missingLoadsText(3)).toBe("Bei 3 Übungen fehlt noch ein Gewicht.");
  });

  it("writes a decimal weight with a comma", () => {
    expect(
      proposalLoadOf({
        kg: 22.5,
        canHaveLoad: true,
        estimated: true,
        basis: "total",
      }).text,
    ).toBe("≈ 22,5 kg");
  });
});

describe("the weight wheel", () => {
  it("steps 2,5 kg around a total weight", () => {
    const w = loadWheelOf(60, "total");
    expect(w.value).toBe(60);
    expect(w.values).toContain(57.5);
    expect(w.values).toContain(62.5);
    expect(w.values[0]).toBe(10);
    expect(w.values.at(-1)).toBe(110);
  });

  it("steps 1 kg, then 2 kg per dumbbell and keeps an odd current weight", () => {
    const w = loadWheelOf(13, "per_implement");
    expect(w.values.slice(0, 3)).toEqual([1, 2, 3]);
    expect(w.values).toContain(12);
    expect(w.values).toContain(13);
    expect(w.values).toContain(14);
  });

  it("starts at the smallest weight without one", () => {
    expect(loadWheelOf(null, "total").value).toBe(2.5);
    expect(loadWheelOf(null, "per_implement").value).toBe(1);
  });
});

describe("moving a row", () => {
  it("moves one id and leaves the rest in order", () => {
    expect(movedIds(["a", "b", "c"], 0, 2)).toEqual(["b", "c", "a"]);
    expect(movedIds(["a", "b", "c"], 2, 0)).toEqual(["c", "a", "b"]);
    expect(movedIds(["a", "b"], 1, 1)).toEqual(["a", "b"]);
  });
});
