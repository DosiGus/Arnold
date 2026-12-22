/**
 * Days in total (Kevin 09.12.2026): how stored answers become the planner's
 * counts, the old meaning of stored answers, the merge rules and the open
 * question. All values invented.
 */
import { describe, expect, it } from "vitest";
import {
  plannerProfileFor,
  withProfilePatch,
  type PlannerProfileRaw,
} from "../src/server/plan/planner-profile";
import {
  dayBudgetProblem,
  isProfileComplete,
  mergeProfile,
  openQuestions,
  readsLegacyDays,
  weekDaySplitOf,
  weekOf,
} from "../src/shared/onboarding-profile";
import type { OnboardingProfile } from "../src/shared/onboarding-contract";
import { HEALTH_NOTICE_TEXT_VERSION } from "../src/shared/health-notice";

type Training = OnboardingProfile["training"];

const RUN = {
  aims: ["fitness"],
  background: { recent: "gt10", years: "1to3" },
} as NonNullable<Training["run"]>;

const training = (over: Partial<Training> = {}): Training => ({
  primary_goal: "muscle_gain",
  experience: "intermediate",
  days_per_week: 4,
  session_minutes: 60,
  environment: "gym",
  modules: { running: true, mobility: false, morning_routine: false },
  run: RUN,
  ...over,
});

const profile = (t: Training): OnboardingProfile => ({
  path: "arnold_plan",
  person: {
    health_notice: {
      acknowledged_at_utc: "2026-12-09T08:00:00Z",
      text_version: HEALTH_NOTICE_TEXT_VERSION,
      adult_confirmed: true,
    },
  } as OnboardingProfile["person"],
  training: t,
  revision: 1,
  updated_at_utc: "2026-12-09T08:00:00Z",
});

const raw = (t: Training): PlannerProfileRaw => ({
  setup: profile(t),
  run_profile: null,
  mobility_profile: null,
  health_notice: { text_version: "hn-1", adult_confirmed: true },
  active_plan: null,
});

function plannerOf(t: Training) {
  const result = plannerProfileFor(raw(t));
  if (!result.ok) throw new Error(result.missing.join(","));
  return result.profile;
}

describe("weekDaySplitOf", () => {
  it("Kevin: 4 in total, strength Mon+Thu, runs Tue+Fri", () => {
    expect(
      weekDaySplitOf(
        training({
          training_days: ["mon", "thu"],
          run: { ...RUN, weekdays: ["tue", "fri"] },
        }),
      ),
    ).toEqual({
      mode: "set",
      total: 4,
      strength: 2,
      runs: 2,
      runsWithStrength: 0,
    });
  });

  it("runs on strength weekdays come after strength", () => {
    const split = weekDaySplitOf(
      training({
        training_days: ["mon", "tue", "thu", "fri"],
        run: { ...RUN, weekdays: ["tue", "fri"] },
      }),
    );
    expect(split).toMatchObject({ strength: 4, runs: 2, runsWithStrength: 2 });
  });

  it("changing weekdays count only the numbers", () => {
    const split = weekDaySplitOf(
      training({
        days_change_weekly: true,
        strength_days_per_week: 3,
        run: { ...RUN, weekdays: ["tue", "fri"] },
      }),
    );
    // 3 strength + 2 runs in 4 days: one run after a strength session.
    expect(split).toMatchObject({ strength: 3, runs: 2, runsWithStrength: 1 });
  });

  it("one side named: the other takes the rest of the days", () => {
    expect(
      weekDaySplitOf(training({ training_days: ["mon", "wed", "fri"] })),
    ).toMatchObject({ strength: 3, runs: 1, runsWithStrength: 0 });
    expect(
      weekDaySplitOf(training({ run: { ...RUN, runs_per_week: 3 } })),
    ).toMatchObject({ strength: 1, runs: 3, runsWithStrength: 0 });
  });

  it("nothing named: the days are shared (open)", () => {
    expect(weekDaySplitOf(training())).toEqual({ mode: "open", total: 4 });
    expect(weekOf(training()).placement).toBe("split");
  });
});

describe("stored answers of the old meaning (no migration)", () => {
  const kevin = training({
    days_change_weekly: true,
    run_placement: "extra",
    run: { ...RUN, weekdays: ["tue", "fri"] },
  });

  it("a stored placement without strength_days_per_week reads as before", () => {
    expect(readsLegacyDays(kevin)).toBe(true);
    expect(weekDaySplitOf(kevin).mode).toBe("legacy");
    expect(dayBudgetProblem(kevin)).toBeNull();
    expect(weekOf(kevin)).toMatchObject({
      placement: "extra",
      strength_sessions: 4,
      run_sessions: 2,
    });
    const planner = plannerOf(kevin);
    expect(planner.days_per_week).toBe(4);
    expect(planner.run_placement).toBe("extra");
    expect(planner.days_total).toBeUndefined();
  });

  it("answering the days again drops the old placement", () => {
    const next = mergeProfile(profile(kevin), {
      training: { strength_days_per_week: 2, run: { runs_per_week: 2 } },
    });
    expect(next.training.run_placement).toBeUndefined();
    expect(readsLegacyDays(next.training)).toBe(false);
    expect(weekDaySplitOf(next.training)).toMatchObject({
      mode: "set",
      strength: 2,
      runs: 2,
    });
  });

  it("a placement sent with the days keeps the old meaning", () => {
    const next = mergeProfile(profile(training()), {
      training: {
        training_days: ["mon", "wed", "fri"],
        run_placement: "extra",
      },
    });
    expect(next.training.run_placement).toBe("extra");
    expect(next.training.days_per_week).toBe(3);
  });
});

describe("planner profile from the day split", () => {
  it("named split: extra week with the strength days, total and shared runs", () => {
    const planner = plannerOf(
      training({
        training_days: ["mon", "tue", "thu", "fri"],
        run: { ...RUN, weekdays: ["tue", "fri"] },
      }),
    );
    expect(planner).toMatchObject({
      days_per_week: 4,
      days_total: 4,
      runs_with_strength: 2,
      run_placement: "extra",
    });
    expect(planner.run?.runs_per_week).toBe(2);
  });

  it("changing weekdays: no fixed run weekdays reach the planner", () => {
    const planner = plannerOf(
      training({
        days_change_weekly: true,
        strength_days_per_week: 2,
        run: { ...RUN, weekdays: ["tue", "fri"], runs_per_week: 2 },
      }),
    );
    expect(planner.run?.run_weekdays).toBeNull();
    expect(planner).toMatchObject({ days_per_week: 2, days_total: 4 });
  });

  it("only the total: shared days (split)", () => {
    const planner = plannerOf(training());
    expect(planner).toMatchObject({ days_per_week: 4, run_placement: "split" });
    expect(planner.days_total).toBeUndefined();
  });

  // Owner, 22.12.2026: the user names the days, a gap is asked.
  describe("a rebuild with new days (profile_changes)", () => {
    const planner = plannerOf(
      training({
        training_days: ["mon", "thu"],
        run: { ...RUN, weekdays: ["tue", "fri"] },
      }),
    );

    it("total, strength days and runs hold exactly; unchanged weekdays stay", () => {
      const { profile: next } = withProfilePatch(planner, {
        days_per_week: 6,
        strength_days_per_week: 2,
        run: { runs_per_week: 4 },
        priority_override: "running",
      });
      expect(next).toMatchObject({
        run_placement: "extra",
        days_total: 6,
        days_per_week: 2,
        runs_with_strength: 0,
        training_days: [1, 4],
        priority_override: "running",
        run: { runs_per_week: 4, run_weekdays: null },
      });
    });

    it("more runs than free days go after strength", () => {
      const { profile: next } = withProfilePatch(planner, {
        run: { runs_per_week: 3 },
      });
      expect(next).toMatchObject({ days_total: 4, runs_with_strength: 1 });
    });

    it("a total the counts do not fill is asked, never filled", () => {
      const more = withProfilePatch(planner, { days_per_week: 6 });
      expect(more.profile).toBeNull();
      expect(more.problem).toBe(
        "2× Kraft und 2× Laufen ergeben 4 Trainingstage, nicht 6. Wie viele Krafttage und wie viele Läufe sollen es sein?",
      );
      expect(withProfilePatch(planner, { days_per_week: 3 }).problem).toContain(
        "4 Trainingstage",
      );
    });

    it("no change of the days keeps them", () => {
      expect(withProfilePatch(planner, undefined).profile).toBe(planner);
      expect(
        withProfilePatch(planner, { session_minutes: 45 }).profile,
      ).toEqual({ ...planner, session_minutes: 45 });
    });
  });
});

describe("merge, completeness and the open question", () => {
  it("fixed strength weekdays leave the total alone with running", () => {
    const next = mergeProfile(profile(training()), {
      training: { training_days: ["mon", "thu"] },
    });
    expect(next.training.days_per_week).toBe(4);
    expect(next.training.training_days).toEqual(["mon", "thu"]);
  });

  it("strength alone: the total stays the answer, weekdays only fill an open one", () => {
    const strengthOnly = (days_per_week: number | null) =>
      profile(
        training({
          days_per_week,
          modules: { running: false, mobility: false, morning_routine: false },
          run: undefined,
        }),
      );
    const patch = {
      training: { training_days: ["mon", "wed", "fri"] as const },
    };
    const kept = mergeProfile(strengthOnly(5), patch as never);
    expect(kept.training.days_per_week).toBe(5);
    expect(dayBudgetProblem(kept.training)).toContain("3 von 5 Tagen");
    expect(
      mergeProfile(strengthOnly(null), patch as never).training.days_per_week,
    ).toBe(3);
  });

  it("too many days are saved, but the setup names the mismatch", () => {
    const t = training({
      training_days: ["mon", "tue", "thu", "fri"],
      run: { ...RUN, weekdays: ["wed", "sat"] },
    });
    const p = profile(t);
    expect(dayBudgetProblem(t)).toContain("6 Trainingstage");
    expect(isProfileComplete(p)).toBe(false);
    const question = openQuestions(p, { required: false, ready: true }).find(
      (q) => q.id === "training.run_placement",
    );
    expect(question?.ask).toContain("6 Trainingstage");
  });

  it("changing weekdays with both areas need both numbers", () => {
    const t = training({ days_change_weekly: true });
    expect(isProfileComplete(profile(t))).toBe(false);
    expect(
      isProfileComplete(
        profile({
          ...t,
          strength_days_per_week: 2,
          run: { ...RUN, runs_per_week: 2 },
        }),
      ),
    ).toBe(true);
  });

  it("the total alone is not enough: strength days and runs are asked", () => {
    expect(isProfileComplete(profile(training()))).toBe(false);
    expect(
      isProfileComplete(
        profile(
          training({
            strength_days_per_week: 2,
            run: { ...RUN, runs_per_week: 2 },
          }),
        ),
      ),
    ).toBe(true);
  });
});
