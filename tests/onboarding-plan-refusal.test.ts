import { expect, test } from "vitest";
import { PLAN_RULES } from "../src/analytics/plan-rules/codes";
import {
  missingAnswersText,
  planRefusalText,
} from "../src/server/onboarding/plan-refusal";

const UNKNOWN = planRefusalText([]);
/** A broken plan of Arnold's own making: no answer of the user helps. */
const ARNOLDS_FAULT = [
  "missing_required_input",
  "rep_range_missing",
  "unknown_exercise",
];

test("every blocking finding names the answer to change (Kevin 22.12.2026)", () => {
  for (const rule of PLAN_RULES.filter((r) => r.class !== "hint")) {
    const text = planRefusalText([`${rule.code}: ${rule.text_de}`]);
    if (ARNOLDS_FAULT.includes(rule.code)) expect(text).toBe(UNKNOWN);
    else expect(text, rule.code).not.toBe(UNKNOWN);
    expect(text).not.toMatch(/_|undefined/);
  }
});

test("too many days: says how the days are counted and what to do", () => {
  expect(planRefusalText(["days_total_exceeded: x", "no_compound: y"])).toBe(
    "Krafttage und Läufe zusammen ergeben mehr Tage, als du insgesamt angegeben hast. Erhöhe die Tage pro Woche oder nimm einen Krafttag oder einen Lauf heraus.",
  );
});

test("open answers are named", () => {
  expect(missingAnswersText(["Geräte zuhause"])).toBe(
    "Für deinen Plan fehlt noch: Geräte zuhause. Ergänze das in der Einrichtungskarte.",
  );
  expect(missingAnswersText([])).toContain("fehlen noch Angaben");
});
