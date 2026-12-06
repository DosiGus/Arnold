/**
 * Overrides (ARN-WP W3-01, F76, E5 P30, I-11, AB-38, U-b-33): only
 * overridable codes, the user's own words (5–200 characters), at most five,
 * none for `own_plan`, the drawback sentence from the server.
 */
import { describe, expect, test } from "vitest";
import {
  OVERRIDE_ERRORS,
  PLAN_RULES,
  specOf,
} from "../src/analytics/plan-rules/codes";
import {
  drawbackOf,
  overrideCovers,
  overrideValueOf,
  scopeKey,
  validateOverride,
} from "../src/analytics/plan-rules/overrides";
import {
  OVERRIDES_MAX_PER_VERSION,
  OVERRIDE_USER_WORDS_LEN,
} from "../src/analytics/planner/constants";
import { expectTextOk } from "./helpers/plan-rules-text";
import {
  PLAN_RULE_CODES_HARD,
  PLAN_RULE_CODES_HINT,
  PLAN_RULE_CODES_OVERRIDABLE,
  type Override,
  type PlanRuleCode,
} from "../src/analytics/planner/types";

const WORDS = "Ich laufe gern am Tag nach dem Beintraining.";

const FIELD_VALUES = {
  weekday: 3,
  session_id: "s1",
  run_session_id: "r1",
  muscle_group: "legs",
} as const;
/** Every scope field of the code, set; `{}` for codes without fields (OR-58 Nr. 1). */
const fullScope = (code: PlanRuleCode): Override["scope"] =>
  Object.fromEntries(
    (specOf(code).overridable_scope ?? []).map((f) => [f, FIELD_VALUES[f]]),
  );

const stored = (
  code: PlanRuleCode,
  scope: Override["scope"] = fullScope(code),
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
        validateOverride(
          { code, scope: fullScope(code), user_wording: WORDS },
          [],
          "arnold_plan",
        ),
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
    const code = "protect_area_high_load";
    for (const words of [
      "",
      "    ",
      "abcd",
      "  abcd  ",
      "x".repeat(OVERRIDE_USER_WORDS_LEN.max + 1),
    ]) {
      const result = validateOverride(
        { code, scope: fullScope(code), user_wording: words },
        [],
        "arnold_plan",
      );
      expect(result.ok ? null : result.error, JSON.stringify(words)).toBe(
        "OVERRIDE_REASON_MISSING",
      );
    }
    for (const words of ["abcde", "x".repeat(OVERRIDE_USER_WORDS_LEN.max)])
      expect(
        validateOverride(
          { code, scope: fullScope(code), user_wording: words },
          [],
          "arnold_plan",
        ),
      ).toEqual({ ok: true });
  });

  test("the sixth override gives OVERRIDE_LIMIT_EXCEEDED (U-b-33)", () => {
    const existing: Override[] = [];
    // The only overridable code, five times for five different sessions.
    const code = "protect_area_high_load";
    for (const n of [1, 2, 3, 4, 5]) {
      const scope = { session_id: `s${n}` };
      expect(
        validateOverride(
          { code, scope, user_wording: WORDS },
          existing,
          "arnold_plan",
        ),
      ).toEqual({ ok: true });
      existing.push(stored(code, scope));
    }
    expect(existing).toHaveLength(OVERRIDES_MAX_PER_VERSION);
    expect(OVERRIDES_MAX_PER_VERSION).toBe(5);
    expect(
      validateOverride(
        { code, scope: { session_id: "s6" }, user_wording: WORDS },
        existing,
        "arnold_plan",
      ),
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
    expect(ok("protect_area_high_load", { session_id: "s1" })).toBe(true);
    // Fields the code does not take.
    expect(ok("protect_area_high_load", { weekday: 2 })).toBe(false);
    expect(
      ok("protect_area_high_load", { session_id: "s1", muscle_group: "legs" }),
    ).toBe(false);
    expect(ok("protect_area_high_load", { session_id: "" })).toBe(false);
    expect(
      validateOverride(
        {
          code: "protect_area_high_load",
          scope: { session_id: "s1" },
          user_wording: WORDS,
          value: -1,
        },
        [],
        "arnold_plan",
      ).ok,
    ).toBe(false);
  });
});

describe("scope fields and duplicates (OR-58 Nr. 1, 4)", () => {
  const check = (
    code: string,
    scope: Override["scope"] | undefined,
    existing: Override[] = [],
  ) =>
    validateOverride(
      { code, scope, user_wording: WORDS },
      existing,
      "arnold_plan",
    );

  test("{} only for codes with an empty overridable_scope, else OVERRIDE_NOT_ALLOWED naming the field", () => {
    for (const spec of PLAN_RULES) {
      if (spec.class !== "overridable") continue;
      const fields = spec.overridable_scope ?? [];
      for (const scope of [undefined, {}]) {
        const result = check(spec.code, scope);
        if (fields.length === 0)
          expect(result, spec.code).toEqual({ ok: true });
        else {
          expect(result.ok, spec.code).toBe(false);
          if (!result.ok) {
            expect(result.error, spec.code).toBe("OVERRIDE_NOT_ALLOWED");
            expectTextOk(`${spec.code}.hint`, result.fix_hint_de);
          }
        }
      }
    }
    const hint = (code: string, scope: Override["scope"]) => {
      const result = check(code, scope);
      return result.ok ? "" : result.fix_hint_de;
    };
    expect(hint("protect_area_high_load", {})).toContain("Einheit");
  });

  test("an override with missing fields covers no finding", () => {
    const finding = {
      code: "protect_area_high_load" as const,
      scope: { session_id: "s1" },
      data: { count: 1 },
    };
    expect(overrideCovers(stored(finding.code, {}, 1), finding)).toBe(false);
    expect(
      overrideCovers(stored(finding.code, { session_id: "s1" }, 1), finding),
    ).toBe(true);
  });

  test("the same code and scope twice is refused; another place is fine", () => {
    const first = stored("protect_area_high_load", { session_id: "s1" });
    const again = check("protect_area_high_load", { session_id: "s1" }, [
      first,
    ]);
    expect(again.ok).toBe(false);
    if (!again.ok) {
      expect(again.error).toBe("OVERRIDE_NOT_ALLOWED");
      expectTextOk("duplicate.hint", again.fix_hint_de);
    }
    expect(
      check("protect_area_high_load", { session_id: "s2" }, [first]).ok,
    ).toBe(true);
    // With a value too: the place is what counts.
    expect(
      validateOverride(
        {
          code: "protect_area_high_load",
          scope: { session_id: "s1" },
          user_wording: WORDS,
          value: 3,
        },
        [first],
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
    code: "protect_area_high_load" as const,
    scope: { session_id: "A" },
    data: { count: 2 },
  };
  const here = { session_id: "A" };

  test("code and every scope field must match", () => {
    expect(overrideCovers(stored(finding.code, here, 2), finding)).toBe(true);
    expect(
      overrideCovers(stored(finding.code, { session_id: "B" }, 2), finding),
    ).toBe(false);
  });

  test("a hint code is never covered by an override", () => {
    const hint = {
      code: "weekly_sets_out_of_tolerance" as const,
      scope: {},
      data: { value: 22 },
    };
    const forged = { ...stored(finding.code, here, 22), code: hint.code };
    expect(overrideCovers(forged as Override, hint)).toBe(false);
  });

  test("A-7, B-14: a finding with a quantity needs `value`; it covers up to `value`", () => {
    // Without value the finding stays open.
    expect(overrideCovers(stored(finding.code, here), finding)).toBe(false);
    expect(overrideCovers(stored(finding.code, here, 2), finding)).toBe(true);
    // An override for 2 positions does not cover 3.
    expect(
      overrideCovers(stored(finding.code, here, 2), {
        ...finding,
        data: { count: 3 },
      }),
    ).toBe(false);
    // The server's value for an open finding (B-14).
    expect(overrideValueOf(finding)).toBe(2);
    // Unknown is not 0: a finding without the number takes no value.
    expect(
      overrideCovers(stored(finding.code, here), { ...finding, data: {} }),
    ).toBe(true);
    expect(
      overrideCovers(stored(finding.code, here, 2), { ...finding, data: {} }),
    ).toBe(false);
  });

  test("B-15: an override for a session covers the positions it was given for, not a further one", () => {
    const one = {
      code: "protect_area_high_load" as const,
      scope: { session_id: "A" },
      data: { plan_item_id: "a1", exercise_id: "barbell-lunge", count: 1 },
    };
    const two = { ...one, data: { ...one.data, count: 2 } };
    const override = stored(
      one.code,
      { session_id: "A" },
      overrideValueOf(one)!,
    );
    expect(overrideCovers(override, one)).toBe(true);
    expect(overrideCovers(override, two)).toBe(false);
  });

  describe("OR-78: direction of every kind of quantity", () => {
    const cases = [
      {
        name: "byCount (protect_area_high_load, data.count, up)",
        code: "protect_area_high_load" as const,
        scope: { session_id: "A" },
        data: (n: number) => ({ count: n }),
        at: 2,
        beyond: 3,
        wrong: 1,
      },
    ];
    for (const c of cases)
      test(`${c.name}: covered up to value, not beyond; a value on the other side does not cover`, () => {
        const finding = (n: number) => ({
          code: c.code,
          scope: c.scope,
          data: c.data(n),
        });
        const atValue = stored(c.code, c.scope, c.at);
        expect(overrideCovers(atValue, finding(c.at))).toBe(true);
        expect(overrideCovers(atValue, finding(c.beyond))).toBe(false);
        // An override given for the milder number does not cover the worse one.
        expect(
          overrideCovers(stored(c.code, c.scope, c.wrong), finding(c.at)),
        ).toBe(false);
        // The milder finding lies inside the accepted value.
        expect(overrideCovers(atValue, finding(c.wrong))).toBe(true);
        // Without value nothing is covered.
        expect(overrideCovers(stored(c.code, c.scope), finding(c.at))).toBe(
          false,
        );
        expect(overrideValueOf(finding(c.at))).toBe(c.at);
      });
  });

  test("a stored override with a hard code never covers anything", () => {
    const broken = {
      ...stored("protect_area_high_load", { session_id: "A" }),
      code: "no_rest_day",
    };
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
