import { describe, expect, it } from "vitest";
import { RUN_WALK } from "../src/analytics/running/catalog.js";
import {
  adaptRunLevel,
  scheduleRunWeek,
  type AdaptationRun,
} from "../src/analytics/running/index.js";
import {
  profile,
  run,
  scheduleInput,
  session,
} from "./analytics-running-week-helpers.js";
import {
  runWalkStep,
  type RunWalkStepInput,
  type RunWalkUnit,
} from "../src/analytics/running/run-walk-step.js";
import {
  RUN_WALK_STEP_RUN_S,
  RUN_WALK_STEP_WALK_S,
} from "../src/analytics/planner/constants.js";

/** W6-09: R-F96-03 to -05 and R-F96-09. Synthetic data only. */

const unit = (over: Partial<RunWalkUnit> = {}): RunWalkUnit => ({
  date_local: "2026-12-01",
  level: 2,
  fulfilment: 1,
  rpe: 4,
  parts_skipped: false,
  ...over,
});
const step = (units: RunWalkUnit[], over: Partial<RunWalkStepInput> = {}) =>
  runWalkStep({
    units,
    current_level: 2,
    expected_rpe: 4,
    pain_next_day: false,
    warning_sign: false,
    ...over,
  });

describe("runWalkStep: next level (R-F96-03)", () => {
  it("steps up after two units of at least 90 % with effort 5 and no pain", () => {
    const result = step([
      unit({ fulfilment: 0.9, rpe: 5 }),
      unit({ fulfilment: 0.95, rpe: 4 }),
    ]);
    expect(result.decision).toBe("next");
    expect(result.reason).toBe("two_units_fulfilled");
    expect(result.next_level).toBe(3);
    expect(result.delta).toEqual({ run_s: 30, walk_s: -15 });
  });

  it("does not step up just under 90 % (repeat)", () => {
    const result = step([unit({ fulfilment: 0.89 }), unit()]);
    expect(result.decision).toBe("repeat");
    expect(result.next_level).toBe(2);
    expect(result.delta).toBeNull();
  });

  it("does not step up with one unit only, or with units of another level", () => {
    expect(step([unit()]).reason).toBe("needs_two_units");
    expect(step([unit(), unit({ level: 1 })]).reason).toBe("needs_two_units");
  });

  it("holds without an answer to the pain question and asks (R-F96-09)", () => {
    const result = step([unit(), unit()], { pain_next_day: null });
    expect(result.decision).toBe("hold_unknown");
    expect(result.reason).toBe("pain_unknown");
    expect(result.next_level).toBe(2);
    expect(result.delta).toBeNull();
    expect(result.message_de).toContain("Schmerzen");
  });

  it("repeats with pain the next day, and says nothing diagnostic", () => {
    const result = step([unit(), unit()], { pain_next_day: true });
    expect(result.decision).toBe("repeat");
    expect(result.reason).toBe("pain_next_day");
    expect(result.message_de).not.toMatch(
      /Verletzung|Diagnose|Sehnen|Schienbein/,
    );
  });

  it("an unknown effort or fulfilment is not a success", () => {
    expect(step([unit({ rpe: null }), unit()]).decision).toBe("repeat");
    expect(step([unit({ fulfilment: null }), unit()]).reason).toBe(
      "unit_unknown",
    );
  });
});

describe("runWalkStep: repeat (R-F96-04)", () => {
  it("repeats at effort 6 in one unit, but not at effort 5", () => {
    expect(step([unit({ rpe: 5 }), unit({ rpe: 5 })]).decision).toBe("next");
    const six = step([unit({ rpe: 6 }), unit()]);
    expect(six.decision).toBe("repeat");
    expect(six.reason).toBe("rpe_6_or_parts_skipped");
  });

  it("repeats when a part was skipped, though fulfilment is high", () => {
    const result = step([unit({ parts_skipped: true }), unit()]);
    expect(result.decision).toBe("repeat");
    expect(result.reason).toBe("rpe_6_or_parts_skipped");
  });
});

describe("runWalkStep: one level back (R-F96-05)", () => {
  it("goes back when both units were two over the expectation", () => {
    const result = step([unit({ rpe: 6 }), unit({ rpe: 7 })]);
    expect(result.decision).toBe("back");
    expect(result.reason).toBe("both_too_hard");
    expect(result.next_level).toBe(1);
  });

  it("goes back when both were under 75 % fulfilled; not when just one", () => {
    expect(
      step([unit({ fulfilment: 0.7 }), unit({ fulfilment: 0.5 })]).decision,
    ).toBe("back");
    expect(
      step([unit({ fulfilment: 0.7 }), unit({ fulfilment: 0.75 })]).decision,
    ).toBe("repeat");
    expect(step([unit({ rpe: 6 }), unit({ rpe: 5 })]).decision).toBe("repeat");
  });

  it("never goes below level 0", () => {
    const result = step(
      [unit({ level: 0, rpe: 7 }), unit({ level: 0, rpe: 7 })],
      {
        current_level: 0,
      },
    );
    expect(result.decision).toBe("back");
    expect(result.next_level).toBe(0);
  });
});

describe("runWalkStep: warning sign and the catalog", () => {
  it("stops the progression with a warning sign (comes with W8-04)", () => {
    const result = step([unit(), unit()], { warning_sign: true });
    expect(result.decision).toBe("stop");
    expect(result.next_level).toBe(2);
  });

  it("the step of the rule is the step of the level table", () => {
    expect(RUN_WALK.run_step_s).toBe(RUN_WALK_STEP_RUN_S);
    expect(RUN_WALK.walk_step_s).toBe(RUN_WALK_STEP_WALK_S);
  });
});

/* ------------------------------------------- inside the adaptation and the week */

const walked = (
  daysAgo: number,
  rpe: number | null,
  actual = 30,
  extra: Partial<AdaptationRun> = {},
): AdaptationRun => ({
  ...run(daysAgo, actual, "run_walk"),
  planned_minutes: 30,
  rpe,
  ...extra,
});
const adapt = (history: AdaptationRun[], pain?: boolean | null) =>
  adaptRunLevel({
    run_type: "run_walk",
    level: 1,
    experience: "beginner",
    pain_next_day: pain,
    history,
  });

describe("adaptRunLevel for run-walk", () => {
  it("steps up with effort 5 (the old rule wanted 4) and a 'no' to pain", () => {
    const decision = adapt([walked(2, 5), walked(5, 5)], false);
    expect(decision.decision).toBe("next");
    expect(decision.level).toBe(2);
    expect(decision.ask_pain_next_day).toBe(false);
  });

  it("holds and asks without an answer; the answer is not needed for other decisions", () => {
    const asked = adapt([walked(2, 4), walked(5, 4)]);
    expect(asked.decision).toBe("hold");
    expect(asked.level).toBe(1);
    expect(asked.ask_pain_next_day).toBe(true);
    expect(asked.reasons.join(" ")).toContain("Schmerzen");
    expect(adapt([walked(2, 4), walked(5, 4)], null).ask_pain_next_day).toBe(
      true,
    );
    // Not asked when the step would not come anyway.
    expect(adapt([walked(2, 6), walked(5, 4)]).ask_pain_next_day).toBe(false);
  });

  it("pain the next day repeats; effort 6 repeats with the reason; a skipped part repeats", () => {
    expect(adapt([walked(2, 4), walked(5, 4)], true).decision).toBe("hold");
    expect(adapt([walked(2, 4), walked(5, 4)], true).ask_pain_next_day).toBe(
      false,
    );
    const six = adapt([walked(2, 6), walked(5, 4)], false);
    expect(six.decision).toBe("hold");
    expect(six.reasons.join(" ")).toContain("noch einmal");
    const skipped = adapt(
      [
        walked(2, 4, 30, {
          segments: [
            {
              segment_index: 0,
              repetition: 1,
              kind: "work",
              planned_duration_type: "time",
              planned_duration_value: 60,
              target_type: "none",
              target_low: null,
              target_high: null,
              timer_s: 0,
              distance_m: 0,
              time_in_target_s: null,
              status: "skipped",
              hr_avg_bpm: null,
              hr_max_bpm: null,
            },
          ],
        } as unknown as Partial<AdaptationRun>),
        walked(5, 4),
      ],
      false,
    );
    expect(skipped.decision).toBe("hold");
  });

  it("goes back after two clearly too hard units", () => {
    const decision = adapt([walked(2, 6), walked(5, 7)], false);
    expect(decision.decision).toBe("back");
    expect(decision.level).toBe(0);
  });

  it("a feeling-only 'langsamer laufen' is shown but does not take back the allowed effort 5", () => {
    const decision = adapt([walked(2, 5), walked(5, 5)], false);
    expect(decision.easy_too_hard).toBe(true);
    expect(decision.reasons.join(" ")).toContain("langsamer laufen");
  });

  it("other run types keep their rule: effort over the expectation holds, pain is ignored", () => {
    const base = (rpe: number): AdaptationRun => ({
      ...run(2, 40, "base"),
      planned_minutes: 40,
      rpe,
    });
    const decide = (rpe: number) =>
      adaptRunLevel({
        run_type: "base",
        level: 1,
        experience: "intermediate",
        history: [
          base(rpe),
          { ...base(rpe), workout_date_local: "2026-11-20" },
        ],
      });
    expect(decide(4).decision).toBe("hold");
    const next = decide(3);
    expect(next.decision).toBe("next");
    expect(next.ask_pain_next_day).toBe(false);
  });
});

describe("pain_next_day in the week planning", () => {
  const history = [walked(2, 4), walked(5, 4), walked(9, 4)];
  const plan = (pain?: boolean) =>
    scheduleRunWeek(
      scheduleInput({
        profile: profile({ runs_per_week: 1, running_experience_months: 1 }),
        history,
        sessions: [session(1, "run_walk", null, { level: 1 })],
        pain_next_day: pain,
      }),
    );

  it("asks with a note when there is no answer, steps up with 'no', not with 'yes'", () => {
    const missing = plan();
    expect(missing.runs[0].level).toBe(1);
    expect(missing.notes.map((n) => n.text).join(" ")).toContain("Schmerzen");
    expect(plan(false).runs[0].level).toBe(2);
    expect(plan(true).runs[0].level).toBe(1);
  });
});
