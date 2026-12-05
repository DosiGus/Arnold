import { describe, expect, it } from "vitest";
import {
  cardioEdit,
  fixedEdits,
  flexibleEdits,
  flexibleSentence,
  moveUnitEdits,
  shortSessionName,
  weekStripOf,
  type WeekUnit,
} from "../src/views/model/onboarding.js";

const unit = (
  id: string,
  kind: WeekUnit["kind"],
  day: number | null,
  name = id,
): WeekUnit => ({ id, kind, day, name });
const days = (edits: { session_id: string; preferred_weekday: unknown }[]) =>
  Object.fromEntries(edits.map((e) => [e.session_id, e.preferred_weekday]));

const units = [
  unit("a", "strength", 1, "Ganzkörper A"),
  unit("b", "strength", 4, "Ganzkörper B"),
  unit("r", "run", 2, "Locker"),
];

describe("week of the plan proposal", () => {
  it("swaps the days of two sessions of the same kind", () => {
    expect(days(moveUnitEdits(units, "a", 4))).toEqual({ a: 4, b: 1 });
  });

  it("moves to a free day or onto the other kind without a swap", () => {
    expect(days(moveUnitEdits(units, "a", 3))).toEqual({ a: 3 });
    expect(days(moveUnitEdits(units, "a", 2))).toEqual({ a: 2 });
    expect(moveUnitEdits(units, "a", 1)).toEqual([]);
  });

  it("hands the empty day over when the moved session had none", () => {
    const open = [unit("a", "strength", null), unit("b", "strength", 4)];
    expect(days(moveUnitEdits(open, "a", 4))).toEqual({ a: 4, b: null });
  });

  it("removes every day for flexible", () => {
    expect(days(flexibleEdits(units))).toEqual({ a: null, b: null, r: null });
  });

  it("takes fixed days from the example week", () => {
    const open = units.map((u) => ({ ...u, day: null }));
    const week = [["strength"], [], ["run", "strength"], [], [], [], []];
    expect(
      days(fixedEdits(open, week as Parameters<typeof fixedEdits>[1])),
    ).toEqual({ a: 1, b: 3, r: 3 });
  });

  it("gives a session the week has no place for a free day", () => {
    const week = [["strength"], [], [], [], [], [], []];
    expect(
      days(
        fixedEdits(units.slice(0, 2), week as Parameters<typeof fixedEdits>[1]),
      ),
    ).toEqual({ a: 1, b: 2 });
  });

  it("names only the kind of a day, never the session", () => {
    const week = [
      ["strength"],
      ["run"],
      [],
      ["strength"],
      [],
      ["mobility"],
      [],
    ] as Parameters<typeof weekStripOf>[0];
    expect(weekStripOf(week).map((d) => d.map((e) => e.label))).toEqual([
      ["Kraft"],
      ["Lauf"],
      [],
      ["Kraft"],
      [],
      ["Mobility"],
      [],
    ]);
    expect(weekStripOf(week)[0]![0]!.label).toBe("Kraft");
  });

  it("shortens session names for a narrow column", () => {
    expect(shortSessionName("Oberkörper B")).toBe("OK B");
    expect(shortSessionName("Push – Brust und Schulter")).toBe("Push");
    expect(shortSessionName("Beine")).toBe("Beine");
    expect(shortSessionName("Rückenfokus")).toBe("Rück.");
  });

  it("says what flexible means, with and without runs", () => {
    expect(flexibleSentence(units)).toBe(
      "2 Krafteinheiten und 1 Lauf pro Woche, an Tagen deiner Wahl. Arnold schlägt dir jeweils die nächste Einheit vor.",
    );
    expect(flexibleSentence([units[0]!])).toMatch(/^1 Krafteinheit pro Woche,/);
  });

  it("switches the cardio finisher with 15 minutes or off", () => {
    expect(cardioEdit(true).cardio_finisher_min).toBe(15);
    expect(cardioEdit(false).cardio_finisher_min).toBeNull();
  });
});
