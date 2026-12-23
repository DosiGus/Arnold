/**
 * The plan screen's run day: head and details name the same duration and the
 * week's line stands once. Synthetic data only.
 */
import { describe, expect, it } from "vitest";
import { RUN_TYPE_NAMES } from "../src/analytics/running/catalog";
import { withRunWeek } from "../src/views/model/plan-runs";

const run = {
  session_id: "s-run",
  date: "2026-03-03",
  run_type: "base",
  minutes: 32,
  minutes_reserved: false,
  distance_m: null,
};
const week = (over: Partial<typeof run> = {}) =>
  ({
    today: "2026-03-02",
    days: [],
    suggestions: [{ ...run, ...over }],
  }) as never;
const plan = {
  days: [
    {
      id: "s-run",
      kind: "run",
      runType: "fartlek",
      summary: "47 Min.",
      exercises: [
        { id: "a", name: "Dauer", detail: "47 Min." },
        { id: "b", name: "Anstrengung", detail: "4–6 von 10", note: "Spiel." },
      ],
    },
  ],
} as never;

describe("withRunWeek", () => {
  it("names one duration in head and details and says the line once", () => {
    const [day] = withRunWeek(plan, week()).days;
    expect(day!.summary).toBe("32 Min.");
    const texts = day!.exercises.map((e) => e.detail);
    expect(texts[0]).toContain("32 Min.");
    expect(texts[1]).toBe("4–6 von 10");
    expect(texts.filter((t) => t!.startsWith("Vorschlag"))).toHaveLength(1);
    expect(day!.exercises[0]!.note).toBe(
      `Im Plan: 47 Min. Diese Woche: ${RUN_TYPE_NAMES.base}.`,
    );
  });

  it("keeps the plan's duration when the week's is unknown", () => {
    const [day] = withRunWeek(
      plan,
      week({ minutes: null as never, run_type: "fartlek" }),
    ).days;
    expect(day!.summary).toBe("47 Min.");
  });
});
