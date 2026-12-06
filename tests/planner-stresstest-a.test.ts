/**
 * Planner findings of the stresstest (track A). Every setup is invented and
 * runs through the onboarding service of route v2 like the card saves it.
 */
import { describe, expect, test } from "vitest";
import { CARD_STRENGTH, stressPlan } from "./helpers/stresstest-plan";

/* eslint-disable @typescript-eslint/no-explicit-any */
const WD = ["mon", "tue", "wed", "thu", "fri", "sat", "sun"];

describe("stresstest 2: runs on their own days next to fixed strength days", () => {
  test.each([[["tue", "sat"]], [["thu", "sun"]], [["tue", "thu", "sun"]]])(
    "strength Mo/Mi/Fr, runs on %j: every run on its day",
    async (runDays) => {
      const r = await stressPlan({
        card: {
          ...CARD_STRENGTH,
          run: true,
          runGoals: ["fitness"],
          runStand: { recent: "gt10", years: "1to3" },
          runDays,
          runsPerWeek: runDays.length,
          runPlacement: "extra",
        } as any,
      });
      expect(r.done?.ok, JSON.stringify(r.done?.error)).toBe(true);
      const plan = r.done.state.plan;
      const runs = plan.run_sessions.map(
        (x: any) => WD[x.preferred_weekday - 1],
      );
      expect(runs.sort()).toEqual([...runDays].sort());
      const strength = plan.sessions.map(
        (x: any) => WD[x.preferred_weekday - 1],
      );
      expect(strength.sort()).toEqual(["fri", "mon", "wed"]);
    },
  );
});
