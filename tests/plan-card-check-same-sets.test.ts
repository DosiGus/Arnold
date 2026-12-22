/**
 * The card's weekly sets and the check's findings name the same figure for a
 * group (stable-spread follow-up): a group the check calls too low never
 * shows a figure inside the usual frame on the card. Synthetic data only.
 */
import { describe, expect, test } from "vitest";
import { proposedPlan, STRENGTH } from "./helpers/v2-proposal";

const SETUPS = [
  ["advanced gym 3 days", { ...STRENGTH, experience: "advanced" }],
  ["intermediate gym 3 days", STRENGTH],
  [
    "advanced gym 4 days",
    {
      ...STRENGTH,
      experience: "advanced",
      days_per_week: 4,
      training_days: ["mon", "tue", "thu", "fri"],
    },
  ],
  [
    "beginner home",
    { ...STRENGTH, experience: "beginner", environment: "home", equipment: [] },
  ],
] as const;

describe("card and check count the same sets", () => {
  test.each(SETUPS)("%s", async (_name, training) => {
    const c = await proposedPlan(training as any);
    const state = await c.state();
    const rows = state.plan_insights!.weekly_sets;
    const findings = state.plan_validation!.findings!.filter(
      (f) => f.code === "volume_below_range",
    );
    for (const f of findings) {
      const row = rows.find((r) => r.muscle_group === f.scope.muscle_group)!;
      expect(row, String(f.scope.muscle_group)).toBeDefined();
      expect(row.sets).toBe(Math.floor((f.data as any).sets));
      expect(row.sets).toBeLessThan(row.min!);
    }
  });
});
