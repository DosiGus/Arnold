import { describe, expect, test } from "vitest";
import { planTemplate } from "../src/analytics/planner/template";
import { joinDe, planWhyOf } from "../src/analytics/planner/why";
import { cardPlanFrom } from "../src/views/model/onboarding";
import { CATALOG, p0, withRun } from "./analytics-week-planner-fixtures";

describe("the plan in two sentences (Kevin, 05.12.2026)", () => {
  test("joins weekdays in German", () => {
    expect(joinDe(["Montag"])).toBe("Montag");
    expect(joinDe(["Montag", "Freitag"])).toBe("Montag und Freitag");
    expect(joinDe(["Mo", "Mi", "Fr"])).toBe("Mo, Mi und Fr");
  });

  test("strength and runs: days, minutes, the leg guard rail and the sets", () => {
    const t = planTemplate(
      withRun(
        { strength_level: "advanced", days_per_week: 6, session_minutes: 90 },
        { runs_per_week: 2 },
      ),
      "onboarding",
      CATALOG,
    );
    const why = planWhyOf(t, 90);
    expect(why).not.toBeNull();
    expect(why).toHaveLength(2);
    expect(why![0]).toMatch(
      /^\d Krafttage à 90 Minuten und 2 Läufe pro Woche: /,
    );
    expect(why![0]).toContain("nie am Tag vor, nach oder mit einem harten");
    expect(why![1]).toMatch(/^Du startest mit \d+ bis \d+ Sätzen/);
  });

  test("a beginner hears that Arnold grows slowly", () => {
    const t = planTemplate(
      p0({ strength_level: "beginner", days_per_week: 3 }),
      "onboarding",
      CATALOG,
    );
    const why = planWhyOf(t, 60)!;
    expect(why[0]).toMatch(
      /^3 Krafttage à 60 Minuten pro Woche mit 4 Ruhetagen/,
    );
    expect(why[1]).toMatch(/^Als Neuer startest du/);
  });

  test("the focus is named in the second sentence", () => {
    const t = planTemplate(
      p0({ strength_level: "advanced", days_per_week: 3 }),
      "onboarding",
      CATALOG,
    );
    const why = planWhyOf(t, 60, null, ["back", "shoulders"])!;
    expect(why[1]).toContain("Schwerpunkt Rücken und Schultern");
    expect(planWhyOf(t, 60)![1]).not.toContain("Schwerpunkt");
  });

  test("no sentences without a planned week", () => {
    const t = planTemplate(p0({ strength_level: null }), "onboarding", CATALOG);
    expect(t.status).toBe("needs_input");
    expect(planWhyOf(t, 60)).toBeNull();
  });

  test("the card takes the sentences from Arnold's insights", () => {
    const plan = cardPlanFrom(
      {
        plan_version_id: "v1",
        split_key: "upper_lower",
        sessions: [],
      } as never,
      {
        version: "1.0.0",
        weekly_sets: [],
        uncounted_exercise_ids: [],
        week: Array.from({ length: 7 }, (_, i) => ({
          weekday: i + 1,
          kinds: [],
        })),
        morning_weekdays: [],
        why_de: ["Erster Satz.", "Zweiter Satz."],
      },
      [],
    );
    expect(plan?.why).toEqual(["Erster Satz.", "Zweiter Satz."]);
  });
});
