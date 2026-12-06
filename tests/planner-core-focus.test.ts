import { describe, expect, test } from "vitest";
import { planTemplate } from "../src/analytics/planner/template";
import { CATALOG, p0 } from "./analytics-week-planner-fixtures";

describe("core focus (Kevin, 05.12.2026)", () => {
  test("every strength day gets core work and the back keeps its sets", () => {
    const t = planTemplate(
      p0({
        strength_level: "advanced",
        days_per_week: 3,
        session_minutes: 90,
        focus_muscle_groups: ["back", "core"],
      }),
      "onboarding",
      CATALOG,
    );
    expect(t.status).toBe("ok");
    for (const s of t.sessions.filter((x) => !x.supplementary))
      expect(
        s.slots.some((sl) => sl.pattern === "core" && sl.sets_target >= 2),
      ).toBe(true);
    expect(t.weekly_sets.back!.target).toBeGreaterThanOrEqual(14);
  });

  test("chest plus back width: the pulls keep their sets, width leads", () => {
    const t = planTemplate(
      p0({
        strength_level: "advanced",
        days_per_week: 3,
        session_minutes: 90,
        focus_muscle_groups: ["back", "chest"],
        focus_detail: ["back_width"],
      }),
      "onboarding",
      CATALOG,
    );
    expect(t.status).toBe("ok");
    expect(t.weekly_sets.back!.target).toBeGreaterThanOrEqual(12);
    const sets = (pattern: string) =>
      t.sessions
        .flatMap((s) => s.slots)
        .filter((sl) => sl.pattern === pattern)
        .reduce((a, sl) => a + sl.sets_target, 0);
    expect(sets("pull_vertical")).toBeGreaterThan(sets("pull_horizontal"));
  });
});
