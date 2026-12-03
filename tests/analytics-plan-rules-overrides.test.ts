/**
 * Overrides (ARN-WP W3-01, F76, E5 P30, I-11, AB-38, U-b-33): only
 * overridable codes, the user's own words (5–200 characters), at most five,
 * none for `own_plan`, the drawback sentence from the server.
 */
import { describe, expect, test } from "vitest";
import { OVERRIDE_ERRORS, PLAN_RULES } from "../src/analytics/plan-rules/codes";
import {
  drawbackOf,
  overrideCovers,
  scopeKey,
  validateOverride,
} from "../src/analytics/plan-rules/overrides";
import {
  OVERRIDES_MAX_PER_VERSION,
  OVERRIDE_USER_WORDS_LEN,
} from "../src/analytics/planner/constants";
import {
  PLAN_RULE_CODES_HARD,
  PLAN_RULE_CODES_HINT,
  PLAN_RULE_CODES_OVERRIDABLE,
  type Override,
  type PlanRuleCode,
} from "../src/analytics/planner/types";

const WORDS = "Ich laufe gern am Tag nach dem Beintraining.";

const stored = (
  code: PlanRuleCode,
  scope: Override["scope"] = {},
  value?: number,
): Override => ({
  code,
  scope,
  user_wording: WORDS,
  ...(value === undefined ? {} : { value }),
  drawback_de: drawbackOf(code, scope),
  created_at: "2026-12-01T10:00:00.000Z",
  plan_version: "pv-1",
});

describe("validateOverride", () => {
  test("every overridable code is accepted with the user's words", () => {
    for (const code of PLAN_RULE_CODES_OVERRIDABLE)
      expect(
        validateOverride({ code, user_wording: WORDS }, [], "arnold_plan"),
        code,
      ).toEqual({ ok: true });
  });

  test("a hard, hint or unknown code gives OVERRIDE_NOT_ALLOWED (P30)", () => {
    for (const code of [
      ...PLAN_RULE_CODES_HARD,
      ...PLAN_RULE_CODES_HINT,
      "too_many_sessions",
      "OVERRIDE_LIMIT_EXCEEDED",
      "",
    ]) {
      const result = validateOverride(
        { code, user_wording: WORDS },
        [],
        "arnold_plan",
      );
      expect(result, code).toEqual({
        ok: false,
        error: "OVERRIDE_NOT_ALLOWED",
        fix_hint_de: OVERRIDE_ERRORS.OVERRIDE_NOT_ALLOWED.fix_hint_de,
      });
    }
  });

  test("own_plan takes no override at all (R-F76-09)", () => {
    for (const code of PLAN_RULE_CODES_OVERRIDABLE) {
      const result = validateOverride(
        { code, user_wording: WORDS },
        [],
        "own_plan",
      );
      expect(result.ok, code).toBe(false);
      if (!result.ok) {
        expect(result.error).toBe("OVERRIDE_NOT_ALLOWED");
        expect(result.fix_hint_de.length).toBeGreaterThan(0);
      }
    }
  });

  test("missing or too short or too long words give OVERRIDE_REASON_MISSING", () => {
    const code = "hard_run_after_heavy_legs";
    for (const words of [
      "",
      "    ",
      "abcd",
      "  abcd  ",
      "x".repeat(OVERRIDE_USER_WORDS_LEN.max + 1),
    ]) {
      const result = validateOverride(
        { code, user_wording: words },
        [],
        "arnold_plan",
      );
      expect(result.ok ? null : result.error, JSON.stringify(words)).toBe(
        "OVERRIDE_REASON_MISSING",
      );
    }
    for (const words of ["abcde", "x".repeat(OVERRIDE_USER_WORDS_LEN.max)])
      expect(
        validateOverride({ code, user_wording: words }, [], "arnold_plan"),
      ).toEqual({ ok: true });
  });

  test("the sixth override gives OVERRIDE_LIMIT_EXCEEDED (U-b-33)", () => {
    const existing: Override[] = [];
    const code = "hard_units_exceeded";
    for (let i = 0; i < OVERRIDES_MAX_PER_VERSION; i += 1) {
      expect(
        validateOverride(
          { code, user_wording: WORDS },
          existing,
          "arnold_plan",
        ),
      ).toEqual({ ok: true });
      existing.push(stored(code));
    }
    expect(OVERRIDES_MAX_PER_VERSION).toBe(5);
    expect(
      validateOverride({ code, user_wording: WORDS }, existing, "arnold_plan"),
    ).toEqual({
      ok: false,
      error: "OVERRIDE_LIMIT_EXCEEDED",
      fix_hint_de: OVERRIDE_ERRORS.OVERRIDE_LIMIT_EXCEEDED.fix_hint_de,
    });
  });

  test("scope fields outside the register's list or malformed are refused", () => {
    const ok = (code: string, scope: Override["scope"]) =>
      validateOverride({ code, scope, user_wording: WORDS }, [], "arnold_plan")
        .ok;
    expect(ok("weekly_sets_out_of_tolerance", { muscle_group: "legs" })).toBe(
      true,
    );
    expect(ok("weekly_sets_out_of_tolerance", { weekday: 2 })).toBe(false);
    expect(
      ok("weekly_sets_out_of_tolerance", { muscle_group: "glutes" as never }),
    ).toBe(false);
    expect(ok("hard_run_after_heavy_legs", { weekday: 3 })).toBe(true);
    expect(ok("hard_run_after_heavy_legs", { weekday: 8 as never })).toBe(
      false,
    );
    expect(ok("hard_run_after_heavy_legs", { run_session_id: "" })).toBe(false);
    expect(ok("hard_units_exceeded", { session_id: "s1" })).toBe(false);
    expect(
      validateOverride(
        { code: "hard_units_exceeded", user_wording: WORDS, value: -1 },
        [],
        "arnold_plan",
      ).ok,
    ).toBe(false);
  });
});

describe("drawbackOf", () => {
  test("one server sentence per overridable code; none otherwise", () => {
    for (const spec of PLAN_RULES) {
      if (spec.class === "overridable") {
        const text = drawbackOf(spec.code, {});
        expect(text.length).toBeGreaterThan(0);
        expect(drawbackOf(spec.code, { weekday: 2 })).toBe(text);
      } else expect(() => drawbackOf(spec.code, {})).toThrow();
    }
  });
});

describe("overrideCovers", () => {
  const finding = {
    code: "weekly_sets_out_of_tolerance" as const,
    scope: { muscle_group: "legs" as const },
    data: { value: 22 },
  };

  test("code and every set scope field must match; {} is the whole version", () => {
    expect(overrideCovers(stored(finding.code), finding)).toBe(true);
    expect(
      overrideCovers(stored(finding.code, { muscle_group: "legs" }), finding),
    ).toBe(true);
    expect(
      overrideCovers(stored(finding.code, { muscle_group: "chest" }), finding),
    ).toBe(false);
    expect(overrideCovers(stored("hard_units_exceeded"), finding)).toBe(false);
  });

  test("value bounds the finding's value; unknown value is not covered", () => {
    expect(overrideCovers(stored(finding.code, {}, 22), finding)).toBe(true);
    expect(overrideCovers(stored(finding.code, {}, 21), finding)).toBe(false);
    expect(
      overrideCovers(stored(finding.code, {}, 22), { ...finding, data: {} }),
    ).toBe(false);
  });

  test("a stored override with a hard code never covers anything", () => {
    const broken = { ...stored("hard_units_exceeded"), code: "no_rest_day" };
    expect(
      overrideCovers(broken as Override, {
        code: "no_rest_day",
        scope: {},
        data: {},
      }),
    ).toBe(false);
  });

  test("scope keys are canonical", () => {
    expect(scopeKey({ weekday: 2, session_id: "a" })).toBe(
      scopeKey({ session_id: "a", weekday: 2 }),
    );
    expect(scopeKey({})).toBe("");
    expect(scopeKey({ session_id: undefined })).toBe("");
  });
});
