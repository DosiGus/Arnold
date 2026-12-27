/**
 * Kevin 27.12.2026: the rear shoulder hardly came into a plan, while a focus
 * on the width of the back brought shrugs. All people are invented.
 */
import { describe, expect, it } from "vitest";
import { traitsOf } from "../src/analytics/planner/exercise-traits";
import { planTemplate } from "../src/analytics/planner/template";
import type {
  DeltHead,
  PlannerProfile,
  WeekTemplate,
} from "../src/analytics/planner/types";
import { CATALOG, p0 } from "./analytics-week-planner-fixtures";

const BY_ID = new Map(CATALOG.map((e) => [e.exercise_id, e]));

const planOf = (over: Partial<PlannerProfile>): WeekTemplate => {
  const template = planTemplate(p0(over), "onboarding", CATALOG);
  expect(template.status).toBe("ok");
  return template;
};
/** The exercises of the week with their sets. */
const workOf = (template: WeekTemplate) =>
  template.sessions.flatMap((s) =>
    s.slots.map((x) => {
      const exercise = BY_ID.get(x.representative_id!)!;
      return { exercise, traits: traitsOf(exercise), sets: x.sets_target };
    }),
  );
const deltSets = (template: WeekTemplate, head: DeltHead) =>
  workOf(template)
    .filter(
      (x) =>
        x.traits.pattern === "isolation_upper" && x.traits.delt_head === head,
    )
    .reduce((n, x) => n + x.sets, 0);

describe("a focus on the width of the back", () => {
  const backExtras = (
    detail: PlannerProfile["focus_detail"],
    seed: string,
    days: number,
  ) =>
    workOf(
      planOf({
        days_per_week: days,
        session_minutes: 90,
        strength_level: "advanced",
        focus_muscle_groups: ["back"],
        focus_detail: detail,
        variation_seed: seed,
      }),
    )
      .filter((x) => x.traits.isolation_group === "chest_back")
      .map((x) => x.exercise.primary_muscles);

  it("takes the lats as its extra exercise, never shrugs", () => {
    let seen = 0;
    for (const days of [3, 4, 5])
      for (const seed of ["a", "b", "c", "d"])
        for (const muscles of backExtras(["back_width"], seed, days)) {
          if (muscles.includes("chest")) continue;
          seen += 1;
          expect(muscles, `${days} ${seed}`).toContain("lats");
        }
    expect(seen).toBeGreaterThan(0);
  });

  it("leaves the choice open for the whole back", () => {
    const all = ["a", "b", "c", "d"].flatMap((seed) =>
      backExtras(["back_width", "back_thickness"], seed, 4),
    );
    expect(all.some((m) => m.includes("traps"))).toBe(true);
  });
});

describe("a beginner's week of five strength days", () => {
  // Before: presses and rows had filled the shoulders, the rear got nothing.
  it.each([60, 75, 90])(
    "holds side and rear delts in %i minutes",
    (session_minutes) => {
      for (const primary_goal of ["muscle_gain", "strength"] as const) {
        const template = planOf({
          days_per_week: 5,
          session_minutes,
          primary_goal,
          strength_level: "beginner",
        });
        for (const head of ["side", "rear"] as const)
          expect(
            deltSets(template, head),
            `${primary_goal} ${head}`,
          ).toBeGreaterThanOrEqual(2);
      }
    },
  );
});
