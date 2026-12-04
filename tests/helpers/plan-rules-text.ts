/**
 * Text check for plan rules (ARN-WP W3-01b, OR-58 Nr. 5): the same rule as the
 * register test. Every user-facing sentence of a rule or finding is one
 * sentence of at most 140 characters, has no digit (except the age text of
 * `age_below_minimum`) and makes no promise. W3-02 to W3-04 call
 * `expectRuleTextsOk(RULES)` in their rule tests and
 * `expectFindingTextsOk(findings)` on the findings their golden cases produce.
 */
import { expect } from "vitest";
import { DRAWBACKS, specOf } from "../../src/analytics/plan-rules/codes";
import { DECISION_TEXT_MAX } from "../../src/analytics/planner/constants";
import type { PlanRule, PlanRuleCode } from "../../src/analytics/planner/types";

export const PROMISES =
  /optimal|garantiert|heilt|heilung|verletzungsfrei|sicher/i;

/** Only this code keeps a number in its texts (OR-55 F2). */
const DIGITS_ALLOWED_FOR: PlanRuleCode = "age_below_minimum";

/** One sentence: length, trimmed, ends in punctuation, digit and promise rules. */
export function expectTextOk(where: string, text: string, code?: string): void {
  expect(text.length, where).toBeGreaterThan(0);
  expect(text.length, where).toBeLessThanOrEqual(DECISION_TEXT_MAX);
  expect(text.trim(), where).toBe(text);
  expect(text, where).toMatch(/[.!?]$/);
  expect(PROMISES.test(text), where).toBe(false);
  if (code !== DIGITS_ALLOWED_FOR) expect(/\d/.test(text), where).toBe(false);
}

/** The findings' `message_de`, `fix_hint_de` (if set) and `drawback_de` (if set). */
export function expectFindingTextsOk(
  findings: ReadonlyArray<{
    code: string;
    message_de: string;
    fix_hint_de: string | null;
    drawback_de?: string | null;
  }>,
): void {
  for (const f of findings) {
    expectTextOk(`${f.code}.message_de`, f.message_de, f.code);
    if (f.fix_hint_de !== null)
      expectTextOk(`${f.code}.fix_hint_de`, f.fix_hint_de, f.code);
    if (f.drawback_de != null)
      expectTextOk(`${f.code}.drawback_de`, f.drawback_de, f.code);
  }
}

/** The register texts of every code a rule list owns (text, hint, drawback). */
export function expectRuleTextsOk(rules: readonly PlanRule[]): void {
  for (const rule of rules)
    for (const code of rule.codes) {
      const spec = specOf(code);
      expectTextOk(`${code}.text_de`, spec.text_de, code);
      if (spec.fix_hint_de !== null)
        expectTextOk(`${code}.fix_hint_de`, spec.fix_hint_de, code);
      if (spec.class !== "hint")
        expect(spec.fix_hint_de, `${code}.fix_hint_de`).not.toBeNull();
      const drawback = DRAWBACKS[code];
      if (drawback !== undefined)
        expectTextOk(`${code}.drawback`, drawback, code);
    }
}
