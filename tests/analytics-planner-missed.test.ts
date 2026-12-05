import { describe, expect, test } from "vitest";
import {
  missedPriority,
  rescheduleMissed,
  type MissedUnit,
  type PlacedUnit,
} from "../src/analytics/planner/missed";
import { legsEntry, runEntry } from "../src/analytics/planner/spacing";

// Wednesday 2026-10-14; the week runs from Monday the 12th to Sunday the 18th.
const TODAY = "2026-10-14";
const unit = (over: Partial<MissedUnit> & { id: string }): MissedUnit => ({
  date_local: "2026-10-12",
  kind: "easy_run",
  entry: runEntry({ run_type: "base", minutes: 30 }),
  main_goal: true,
  ...over,
});
const at = (date_local: string, entry: PlacedUnit["entry"]): PlacedUnit => ({
  date_local,
  entry,
});
const input = (missed: MissedUnit[], placed: PlacedUnit[] = []) => ({
  today_local: TODAY,
  missed,
  placed,
  weekdays_allowed: null,
});

describe("rescheduleMissed", () => {
  test("nothing missed", () => {
    expect(rescheduleMissed(input([]))).toMatchObject({
      unit_id: null,
      reason: "nothing_missed",
    });
  });
  test("an easy run moves to the first free day up to Sunday", () => {
    const out = rescheduleMissed(input([unit({ id: "r1" })]));
    expect(out).toMatchObject({
      unit_id: "r1",
      move_to_local: TODAY,
      reason: "moved",
    });
  });
  test("a day with a unit is not free; no merging (R-F86-03)", () => {
    const out = rescheduleMissed(
      input(
        [unit({ id: "r1" })],
        [at("2026-10-14", null), at("2026-10-15", null)],
      ),
    );
    expect(out.move_to_local).toBe("2026-10-16");
  });
  test("a hard run does not go the day after heavy legs (F10, F50)", () => {
    const hard = unit({
      id: "r2",
      kind: "hard_run",
      entry: runEntry({ run_type: "intervals", minutes: 40 }),
    });
    // Heavy legs on the 14th (done today): the 15th is too close, the 16th is free.
    const out = rescheduleMissed(
      input([hard], [at("2026-10-14", legsEntry("heavy"))]),
    );
    expect(out.reason).toBe("moved");
    expect(out.move_to_local).not.toBe("2026-10-15");
    expect(out.move_to_local).not.toBe("2026-10-14");
  });
  test("no free day up to Sunday: the unit falls away, nothing is carried over (R-F86-04)", () => {
    const full = [
      "2026-10-14",
      "2026-10-15",
      "2026-10-16",
      "2026-10-17",
      "2026-10-18",
    ].map((d) => at(d, null));
    const out = rescheduleMissed(input([unit({ id: "r1" })], full));
    expect(out).toMatchObject({ move_to_local: null, reason: "no_free_day" });
  });
  test("only the user's training weekdays count", () => {
    const out = rescheduleMissed({
      ...input([unit({ id: "r1" })]),
      weekdays_allowed: [6], // Saturday only
    });
    expect(out.move_to_local).toBe("2026-10-17");
  });
  test("a unit of an earlier week is not moved", () => {
    const out = rescheduleMissed(
      input([unit({ id: "old", date_local: "2026-10-09" })]),
    );
    expect(out).toMatchObject({
      move_to_local: null,
      reason: "before_this_week",
    });
  });
  test("priority: main goal first, then long > hard > easy; scarce strength first", () => {
    const order = missedPriority([
      unit({ id: "easy" }),
      unit({ id: "hard", kind: "hard_run" }),
      unit({ id: "long", kind: "long_run" }),
      unit({ id: "side-long", kind: "long_run", main_goal: false }),
      unit({ id: "str", kind: "strength" }),
      unit({ id: "str-scarce", kind: "strength", scarce_group: true }),
    ]).map((u) => u.id);
    expect(order).toEqual([
      "long",
      "hard",
      "str-scarce",
      "str",
      "easy",
      "side-long",
    ]);
  });
  test("two missed units do not take the same day", () => {
    const out = rescheduleMissed(
      input([unit({ id: "a" }), unit({ id: "b", date_local: "2026-10-13" })]),
    );
    const days = out.moves.map((m) => m.move_to_local);
    expect(new Set(days).size).toBe(2);
  });
  test("reading changes nothing", () => {
    const i = input([unit({ id: "r1" })], [at("2026-10-15", null)]);
    const before = JSON.stringify(i);
    rescheduleMissed(i);
    expect(JSON.stringify(i)).toBe(before);
  });
});
