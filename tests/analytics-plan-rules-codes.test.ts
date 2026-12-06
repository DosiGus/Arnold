/**
 * Register of the check codes (ARN-WP W3-01, Handbuch 4.10 Nr. 2, 5.3,
 * R-F99-03, OR-55 F2): 18/23/50 check codes plus 3 error codes, texts of at
 * most 140 characters without digits (except `age_below_minimum`), a fix hint
 * for every hard and overridable code, no dropped name.
 */
import { readFileSync } from "node:fs";
import { describe, expect, test } from "vitest";
import {
  ANALYSIS_HINTS_MAX,
  DRAWBACKS,
  OVERRIDE_ERRORS,
  PLAN_RULES,
  PROFILE_RULE_CODES,
  isPlanRuleCode,
  registerIndexOf,
  specOf,
} from "../src/analytics/plan-rules/codes";
import {
  PLAN_RULE_SET,
  evaluatePlanWith,
} from "../src/analytics/plan-rules/evaluate";
import {
  expectFindingTextsOk,
  expectRuleTextsOk,
  expectTextOk,
} from "./helpers/plan-rules-text";
import {
  DECISION_TEXT_MAX,
  OVERRIDE_ERROR_CODES,
  REMOVED_RULE_CODES,
} from "../src/analytics/planner/constants";
import {
  PLAN_RULE_CODES,
  PLAN_RULE_CODES_HARD,
  PLAN_RULE_CODES_HINT,
  PLAN_RULE_CODES_OVERRIDABLE,
} from "../src/analytics/planner/types";

const PROMISES = /optimal|garantiert|heilt|heilung|verletzungsfrei|sicher/i;
const codes = PLAN_RULES.map((s) => s.code);
const byClass = (c: string) =>
  PLAN_RULES.filter((s) => s.class === c).map((s) => s.code);

/** Every user-facing sentence of the register (with the error table). */
const sentences = (): Array<[string, string]> => [
  ...PLAN_RULES.flatMap((s): Array<[string, string]> => [
    [`${s.code}.text_de`, s.text_de],
    ...(s.fix_hint_de === null
      ? []
      : ([[`${s.code}.fix_hint_de`, s.fix_hint_de]] as Array<
          [string, string]
        >)),
  ]),
  ...Object.entries(OVERRIDE_ERRORS).flatMap(
    ([code, e]): Array<[string, string]> => [
      [`${code}.text_de`, e.text_de],
      [`${code}.fix_hint_de`, e.fix_hint_de],
    ],
  ),
  ...Object.entries(DRAWBACKS).map(([code, text]): [string, string] => [
    `${code}.drawback`,
    text as string,
  ]),
];

describe("register of the check codes", () => {
  test("91 codes: 22 hard, 1 overridable, 68 hint, plus 3 error codes (94)", () => {
    expect(PLAN_RULES).toHaveLength(91);
    expect(new Set(codes).size).toBe(91);
    expect(byClass("hard").sort()).toEqual([...PLAN_RULE_CODES_HARD].sort());
    expect(byClass("overridable").sort()).toEqual(
      [...PLAN_RULE_CODES_OVERRIDABLE].sort(),
    );
    expect(byClass("hint").sort()).toEqual([...PLAN_RULE_CODES_HINT].sort());
    expect(new Set(codes)).toEqual(new Set(PLAN_RULE_CODES));
    expect(Object.keys(OVERRIDE_ERRORS).sort()).toEqual(
      [...OVERRIDE_ERROR_CODES].sort(),
    );
    expect(codes.length + Object.keys(OVERRIDE_ERRORS).length).toBe(94);
    expect(specOf("run_inside_heavy_leg_session").class).toBe("hard");
    expect(byClass("overridable")).toEqual(["protect_area_high_load"]);
  });

  test("no dropped name and no code in use today appears in the register", () => {
    const text = readFileSync(
      new URL("../src/analytics/plan-rules/codes.ts", import.meta.url),
      "utf8",
    );
    for (const name of REMOVED_RULE_CODES) {
      expect(isPlanRuleCode(name), name).toBe(false);
      expect(text.includes(`"${name}"`), name).toBe(false);
    }
    expect(isPlanRuleCode("hard_run_after_leg_day")).toBe(false);
    expect(isPlanRuleCode("too_many_sessions")).toBe(false);
  });

  test("texts: one sentence of at most 140 characters, no digit, no promise", () => {
    expect(DECISION_TEXT_MAX).toBe(140);
    for (const [where, text] of sentences()) {
      expect(text.length, where).toBeGreaterThan(0);
      expect(text.length, where).toBeLessThanOrEqual(DECISION_TEXT_MAX);
      expect(text.trim(), where).toBe(text);
      expect(text, where).toMatch(/[.!?]$/);
      expect(PROMISES.test(text), where).toBe(false);
      // OR-55 F2: only the age text keeps its number.
      if (where !== "age_below_minimum.text_de")
        expect(/\d/.test(text), where).toBe(false);
    }
  });

  test("text helper for W3-02 to W3-04 (OR-58 Nr. 5): accepts the register, refuses bad texts", () => {
    expect(() => expectRuleTextsOk(PLAN_RULE_SET)).not.toThrow();
    expect(() =>
      expectRuleTextsOk([
        { codes: PLAN_RULES.map((s) => s.code), check: () => [] },
      ]),
    ).not.toThrow();
    const finding = (
      message_de: string,
      fix_hint_de: string | null = null,
    ) => ({
      code: "no_rest_day",
      message_de,
      fix_hint_de,
      drawback_de: null,
    });
    expect(() =>
      expectFindingTextsOk([finding("Ein Ruhetag fehlt.")]),
    ).not.toThrow();
    for (const bad of [
      "x".repeat(141) + ".",
      "Drei Tage am Stück.".replace("Drei", "3"),
      "Das ist optimal geplant.",
      "Das ist garantiert gut.",
      "Ohne Satzzeichen",
      "",
    ])
      expect(() => expectFindingTextsOk([finding(bad)]), bad).toThrow();
    expect(() =>
      expectFindingTextsOk([finding("Ok.", "Plane 2 Tage.")]),
    ).toThrow();
    expect(() =>
      expectFindingTextsOk([
        { ...finding("Ok."), drawback_de: "Mehr als 5 Einheiten." },
      ]),
    ).toThrow();
    // Only the age code keeps its number.
    expect(() =>
      expectTextOk("age", "Mindestalter 16.", "age_below_minimum"),
    ).not.toThrow();
    expect(() =>
      expectTextOk("age", "Mindestalter 16.", "no_rest_day"),
    ).toThrow();
    // Findings from a real evaluation (no rules yet: none, still callable).
    const result = evaluatePlanWith(
      [],
      { sessions: [], runs: [], cardio: [], mobility: [] } as never,
      null,
      null,
      [],
      {
        week_state: null,
        version_state: "draft",
        hints_already_reported: [],
      },
    );
    expect(() => expectFindingTextsOk(result.findings)).not.toThrow();
  });

  test("every hard and overridable code has a fix hint", () => {
    for (const spec of PLAN_RULES)
      if (spec.class !== "hint")
        expect(spec.fix_hint_de, spec.code).not.toBeNull();
  });

  test("scope and drawback for every overridable code; no scope for the rest", () => {
    for (const spec of PLAN_RULES) {
      if (spec.class === "overridable") {
        expect(Array.isArray(spec.overridable_scope), spec.code).toBe(true);
        expect(DRAWBACKS[spec.code], spec.code).toBeTypeOf("string");
      } else {
        expect(spec.overridable_scope, spec.code).toBeNull();
      }
    }
  });

  test("rule ids, evidence and source", () => {
    for (const spec of PLAN_RULES) {
      expect(spec.rule_ids.length, spec.code).toBeGreaterThan(0);
      for (const id of spec.rule_ids) expect(id, spec.code).toMatch(/^\S+$/);
      expect(["belegt", "fachkonsens", "faustregel", "produkt"]).toContain(
        spec.evidence,
      );
    }
    // W8-01 source check (E4 lists 2 and 3): direction is documented, the numbers are rules of thumb
    expect(specOf("hard_run_after_heavy_legs").evidence).toBe("fachkonsens");
    expect(specOf("hard_run_same_day_heavy_legs").evidence).toBe("fachkonsens");
    expect(specOf("long_run_next_to_heavy_legs").evidence).toBe("faustregel");
    expect(
      PLAN_RULES.filter((s) => s.source === "runtime")
        .map((s) => s.code)
        .sort(),
    ).toEqual(["long_rests", "short_rests", "week_load_above_reference"]);
    expect(specOf("override_unused").rule_ids).toEqual(["R-F76-03"]);
  });

  test("analysis mode: five data rules stay hard, weights 1 to 4 (U-b-30, U-b-31)", () => {
    expect(
      PLAN_RULES.filter((s) => s.analysis === "keep_hard")
        .map((s) => s.code)
        .sort(),
    ).toEqual([
      "age_below_minimum",
      "missing_required_input",
      "race_beyond_half_marathon",
      "unknown_exercise",
      "warning_sign_active",
    ]);
    for (const spec of PLAN_RULES)
      if (spec.analysis === "keep_hard")
        expect(spec.analysis_weight, spec.code).toBeNull();
    expect(specOf("no_rest_day").analysis_weight).toBe(2);
    expect(specOf("volume_below_range").analysis_weight).toBe(3);
    expect(specOf("time_budget_long").analysis_weight).toBe(4);
    for (const code of [
      "hard_run_after_heavy_legs",
      "hard_run_same_day_heavy_legs",
      "long_run_next_to_heavy_legs",
    ] as const)
      expect(specOf(code).analysis_weight).toBe(1);
    expect(ANALYSIS_HINTS_MAX).toBe(3);
    expect([...PROFILE_RULE_CODES].sort()).toEqual([
      "age_below_minimum",
      "missing_required_input",
      "race_beyond_half_marathon",
      "warning_sign_active",
    ]);
  });

  test("lookups fail closed", () => {
    expect(() => specOf("too_many_sessions" as never)).toThrow();
    expect(registerIndexOf("missing_required_input")).toBe(0);
    expect(registerIndexOf("override_unused")).toBe(90);
  });
});
