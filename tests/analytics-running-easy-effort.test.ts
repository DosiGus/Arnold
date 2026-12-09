import { describe, expect, it } from "vitest";
import {
  adaptRunLevel,
  easyEffort,
  easyHrCap,
  easyRunsTooHard,
  hrZones,
  buildRunPrescription,
  RUN_EXPERIENCES,
  RUN_RULES_VERSION,
  type AdaptationRun,
  type EasyEffortRun,
} from "../src/analytics/running/index.js";
import { RUN_TYPES } from "../src/shared/run-contract.js";
import { run } from "./analytics-running-week-helpers.js";

/** W6-09: R-F91-02, R-F91-04, R-F49-02 to -05. Synthetic data only. */

const easy = (over: Partial<EasyEffortRun> = {}): EasyEffortRun => ({
  workout_date_local: "2026-12-01",
  run_type: "base",
  rpe: 3,
  hr_status: "none",
  share_above_cap: null,
  ...over,
});
const effort = (
  history: EasyEffortRun[],
  over: { experience?: "beginner" | "intermediate" } = {},
) =>
  easyEffort({
    history,
    experience: over.experience ?? "intermediate",
    zone_source: "profile",
  });

describe("easyEffort without a pulse (R-F91-02)", () => {
  it("slows down after two easy runs in a row with effort 5 or more", () => {
    const result = effort([easy({ rpe: 5 }), easy({ rpe: 6 })]);
    expect(result.slow_down).toBe(true);
    expect(result.basis).toBe("rpe");
    expect(result.message_de).toContain("langsamer laufen");
    expect(result.suggest_walk_breaks).toBe(false);
  });

  it("offers walking breaks to beginners only", () => {
    const result = effort([easy({ rpe: 5 }), easy({ rpe: 5 })], {
      experience: "beginner",
    });
    expect(result.suggest_walk_breaks).toBe(true);
    expect(result.message_de).toContain("Gehpausen");
  });

  it("does not trigger just under: effort 4, or only one of two", () => {
    expect(effort([easy({ rpe: 4 }), easy({ rpe: 4 })]).slow_down).toBe(false);
    expect(effort([easy({ rpe: 5 }), easy({ rpe: 4 })]).slow_down).toBe(false);
    expect(effort([easy({ rpe: 5 })]).slow_down).toBe(false);
  });

  it("an unknown effort stays unknown and never counts", () => {
    const result = effort([easy({ rpe: 6 }), easy({ rpe: null })]);
    expect(result.slow_down).toBe(false);
    expect(result.basis).toBe("none");
  });
});

describe("easyEffort with a pulse, pulse against feeling (R-F91-04)", () => {
  const pulse = (share: number, rpe: number | null = 3) =>
    easy({ hr_status: "recorded", share_above_cap: share, rpe });

  it("the pulse decides: more than 20 % in both, but not exactly 20 %", () => {
    expect(effort([pulse(0.21), pulse(0.3)]).slow_down).toBe(true);
    expect(effort([pulse(0.21), pulse(0.3)]).basis).toBe("heart_rate");
    expect(effort([pulse(0.2), pulse(0.3)]).slow_down).toBe(false);
  });

  it("a hard feeling does not override a calm pulse (too hard counts by pulse)", () => {
    expect(effort([pulse(0.05, 7), pulse(0.1, 7)]).slow_down).toBe(false);
  });

  it("a calm feeling does not override a pulse that was too high", () => {
    expect(effort([pulse(0.5, 2), pulse(0.4, 2)]).slow_down).toBe(true);
  });

  it("too easy counts by feeling", () => {
    const result = effort([easy({ rpe: 1 }), easy({ rpe: 1 })]);
    expect(result.too_easy_by_feel).toBe(true);
    expect(result.slow_down).toBe(false);
    expect(effort([easy({ rpe: 1 }), easy({ rpe: 3 })]).too_easy_by_feel).toBe(
      false,
    );
  });
});

describe("easyHrCap (R-F49-02, -03, -05)", () => {
  it("78 % with estimated zones: a hint, a bpm only when the maximum is known", () => {
    const zones = hrZones({ max_hr: 190 });
    expect(zones.source).toBe("max_hr_default");
    const cap = easyHrCap(zones, 190);
    expect(cap.cap_pct).toBe(78);
    expect(cap.cap_bpm).toBe(148);
    expect(cap.hint_de).toBe("locker, unter etwa 78 % deines Maximalpulses");
    expect(easyHrCap(zones, null).cap_bpm).toBeNull();
  });

  it("with the zones of the user: zone 2 as before, no hint", () => {
    const zones = hrZones({ bounds: [100, 120, 140, 160, 175, 190] });
    const cap = easyHrCap(zones, null);
    expect(cap).toMatchObject({
      source: "profile",
      cap_bpm: 140,
      cap_pct: null,
      hint_de: null,
    });
  });

  it("without zones: nothing, never an invented value", () => {
    expect(easyHrCap(hrZones(), null)).toEqual({
      source: "none",
      cap_bpm: null,
      cap_pct: null,
      hint_de: null,
    });
  });
});

describe("the adaptation uses the rule", () => {
  const done = (daysAgo: number, rpe: number | null): AdaptationRun => ({
    ...run(daysAgo, 40, "base"),
    planned_minutes: 40,
    rpe,
  });

  it("easyRunsTooHard without pulse: two runs with effort 5 trigger, effort 4 does not", () => {
    expect(easyRunsTooHard([done(2, 5), done(5, 5)]).too_hard).toBe(true);
    expect(easyRunsTooHard([done(2, 5), done(5, 5)]).basis).toBe("rpe");
    expect(easyRunsTooHard([done(2, 4), done(5, 5)]).too_hard).toBe(false);
    expect(easyRunsTooHard([done(2, null), done(5, 5)]).too_hard).toBe(false);
  });

  it("holds the level and says 'langsamer laufen' when both runs felt hard", () => {
    const long = (daysAgo: number): AdaptationRun => ({
      ...run(daysAgo, 60, "long"),
      planned_minutes: 60,
      rpe: 5,
    });
    const decision = adaptRunLevel({
      run_type: "long",
      level: 1,
      experience: "beginner",
      history: [long(2), long(9)],
    });
    expect(decision.decision).toBe("hold");
    expect(decision.easy_too_hard).toBe(true);
    expect(decision.suggest_walk_breaks).toBe(true);
    expect(decision.reasons.join(" ")).toContain("langsamer laufen");
  });

  it("the hint line appears only with estimated zones; prescription, alarms and tempo stay the same", () => {
    const plan = (
      run_type: (typeof RUN_TYPES)[number],
      experience: (typeof RUN_EXPERIENCES)[number],
      hr_zones?: ReturnType<typeof hrZones>,
    ) => {
      const result = buildRunPrescription({
        run_type,
        environment: "outdoor",
        experience,
        minutes: 40,
        hr_zones,
      });
      if (!result.ok) return null;
      return result;
    };
    const estimated = hrZones({ max_hr: 190 });
    const profile = hrZones({ bounds: [100, 120, 140, 160, 175, 190] });
    let hinted = 0;
    for (const type of RUN_TYPES)
      for (const exp of RUN_EXPERIENCES) {
        const none = plan(type, exp);
        const est = plan(type, exp, estimated);
        const prof = plan(type, exp, profile);
        if (!none || !est || !prof) continue;
        // Same session, same alarms, same summary in all cases.
        expect(est.prescription, `${type} ${exp}`).toEqual(none.prescription);
        expect(est.summary).toEqual(none.summary);
        expect(none.rationale.join("\n")).not.toContain("78 %");
        expect(prof.rationale.join("\n")).not.toContain("78 %");
        if (
          est.rationale
            .join("\n")
            .includes("unter etwa 78 % deines Maximalpulses")
        )
          hinted += 1;
      }
    expect(hinted).toBeGreaterThan(0);
    const easyRun = plan("base", "intermediate", estimated)!;
    expect(easyRun.rationale.join("\n")).toContain(
      "Locker, unter etwa 78 % deines Maximalpulses.",
    );
    // A hard run gets no easy limit.
    const tempo = plan("intervals", "advanced", estimated);
    if (tempo) expect(tempo.rationale.join("\n")).not.toContain("78 %");
  });

  it("is rules version 1.4.0 or later", () => {
    const [major, minor] = RUN_RULES_VERSION.split(".").map(Number);
    expect(major * 100 + minor).toBeGreaterThanOrEqual(104);
  });
});
