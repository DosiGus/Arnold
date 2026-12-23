import { describe, expect, test } from "vitest";
import { focusGainOf } from "../src/analytics/planner/focus-gain";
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
      /^\d Krafttage, je 90 Minuten und 2 Läufe pro Woche\. /,
    );
    expect(why![0]).toContain(
      "immer mit einem Tag Abstand zu harten und langen Läufen",
    );
    expect(why![1]).toMatch(/bekommen je \d+( bis \d+)? Sätze pro Woche\./);
    // Everyday words: none of the trainer's shorthand.
    expect(why!.join(" ")).not.toMatch(/schwere Beine|obere Ende| à /);
  });

  test("a beginner hears that Arnold grows slowly", () => {
    const t = planTemplate(
      p0({ strength_level: "beginner", days_per_week: 3 }),
      "onboarding",
      CATALOG,
    );
    const why = planWhyOf(t, 60)!;
    expect(why[0]).toMatch(
      /^3 Krafttage pro Woche, je 60 Minuten, dazu 4 Ruhetage zur Erholung\./,
    );
    expect(why[1]).toMatch(/^Zum Einstieg /);
    expect(why[1]).toContain("Arnold steigert langsam");
  });

  test("the focus is named in the second sentence", () => {
    const t = planTemplate(
      p0({ strength_level: "advanced", days_per_week: 3 }),
      "onboarding",
      CATALOG,
    );
    const why = planWhyOf(t, 60, null, ["back", "shoulders"])!;
    expect(why[1]).toContain(
      "Deine Schwerpunkte Rücken und Schultern bekommen",
    );
    expect(planWhyOf(t, 60)![1]).not.toContain("Schwerpunkt");
  });

  test("promises more sets only where the plan has them (N5)", () => {
    const t = planTemplate(
      p0({ strength_level: "advanced", days_per_week: 3 }),
      "onboarding",
      CATALOG,
    );
    const facts = {
      strength_sessions: 3,
      strength_days: 3,
      runs: 0,
      rest_days: 4,
      heavy_leg_days: [],
      minutes: 60,
      leg_spacing_kept: true,
      sets_in_range: true,
    };
    const say = (focus_gained: string[] | null) =>
      planWhyOf(t, 60, null, ["core", "glutes"], {
        ...facts,
        focus_gained,
      })![1];
    expect(say(["core"])).toContain(
      "Dein Schwerpunkt Bauch bekommt mehr Sätze als ohne Schwerpunkt.",
    );
    expect(say(["core"])).toContain("Für Po ist kaum mehr Platz");
    expect(say([])).not.toContain("bekommt mehr Sätze");
    expect(say(null)).toContain("soweit sie in deine Woche passen");
    expect(say(null)).not.toMatch(/Rumpf|Gesäß/);
  });

  test("a focus chosen by a part is named by that part, not by its group", () => {
    const t = planTemplate(
      p0({ strength_level: "advanced", days_per_week: 3 }),
      "onboarding",
      CATALOG,
    );
    const second = planWhyOf(t, 60, null, ["arms", "chest"], {
      strength_sessions: 3,
      strength_days: 3,
      runs: 0,
      rest_days: 4,
      heavy_leg_days: [],
      minutes: 60,
      leg_spacing_kept: true,
      sets_in_range: true,
      focus_gained: ["arms", "chest"],
      focus_detail: ["biceps"],
    })![1];
    expect(second).toContain("Deine Schwerpunkte Bizeps und Brust bekommen");
    expect(second).not.toContain("Arme");
  });

  test("the planner's own week counts as no gain without a focus (N5)", () => {
    const profile = p0({ strength_level: "advanced", days_per_week: 3 });
    expect(
      focusGainOf(
        { ...profile, focus_muscle_groups: ["chest"] },
        "onboarding",
        CATALOG,
        [],
      ),
    ).toEqual([]);
    const chest = CATALOG.find((e) => e.primary_muscles.includes("chest"))!;
    expect(
      focusGainOf(
        { ...profile, focus_muscle_groups: ["chest"] },
        "onboarding",
        CATALOG,
        [{ exercise_id: chest.exercise_id, sets: 99 }],
      ),
    ).toEqual(["chest"]);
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
