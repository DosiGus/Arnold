/**
 * Mutation test of the plan check (ARN-WP W3-05; E5 2.3 M1 to M5, W3-6; OR-67).
 * For every one of the 41 hard and overridable rules there is a mutator
 * (`MUTATORS`) that turns a valid plan into one the rule must catch. The
 * corpus is the 24 filled profiles plus random profiles with fixed seeds and
 * beginner versions. Per rule:
 *
 * - M1 every application raises the code of the rule (and the rule is not
 *   raised by the plan before),
 * - M2 undoing the change restores the plan without the finding (the check
 *   changes none of its inputs),
 * - M3 a matching override lifts an overridable finding, one for another
 *   place does not,
 * - M4 at least `MIN_APPLICATIONS` applications; no rule below,
 * - M5 the check does not depend on the order of the units, and twice the
 *   same input gives the same findings.
 */
import { describe, expect, test } from "vitest";
import { specOf } from "../src/analytics/plan-rules/codes";
import type { PlanRuleCode } from "../src/analytics/planner/types";
import {
  CHECKED_CODES,
  MUTATORS,
  copy,
  evaluate,
  findingOf,
  has,
  overrideFor,
  type CheckedCode,
  type PlanCase,
} from "./analytics-plan-rules-fixtures";
import { mutationCorpus } from "./fixtures/plan-rules-v2-profiles";

/** M4: applications per rule. */
const MIN_APPLICATIONS = 20;
const CORPUS = mutationCorpus(90);

interface Application {
  c: PlanCase;
  code: CheckedCode;
  edit: NonNullable<ReturnType<(typeof MUTATORS)[CheckedCode]>>;
}

/** All applications of a mutator on the corpus where the plan lacks the code. */
function applications(code: CheckedCode): Application[] {
  const out: Application[] = [];
  for (const c of CORPUS) {
    if (has(evaluate(c, c.plan), code)) continue;
    const edit = MUTATORS[code](c);
    if (edit !== null) out.push({ c, code, edit });
  }
  return out;
}

const run = (a: Application) =>
  evaluate(a.c, a.edit.plan, {
    profile: a.edit.profile ?? a.c.profile,
    scaffold: a.edit.scaffold ?? a.c.scaffold,
  });

const APPLIED = new Map<CheckedCode, Application[]>(
  CHECKED_CODES.map((code) => [code, applications(code)]),
);

describe("M4 the corpus covers every rule", () => {
  test(`no rule has fewer than ${MIN_APPLICATIONS} applications; 41 rules`, () => {
    expect(CHECKED_CODES).toHaveLength(41);
    const below = CHECKED_CODES.filter(
      (code) => (APPLIED.get(code) ?? []).length < MIN_APPLICATIONS,
    ).map((code) => `${code}: ${(APPLIED.get(code) ?? []).length}`);
    expect(below).toEqual([]);
  });
});

describe.each(CHECKED_CODES)("%s", (code) => {
  const list = APPLIED.get(code) ?? [];

  test("M1 every application raises the code", () => {
    const misses = list.filter((a) => !has(run(a), code)).map((a) => a.c.id);
    expect(misses, `${list.length} applications`).toEqual([]);
  });

  test("M2 the undone plan is free of the finding, the check changes no input", () => {
    for (const a of list.slice(0, 12)) {
      const before = JSON.stringify([a.c.plan, a.c.profile, a.c.scaffold]);
      const mutated = run(a);
      expect(has(mutated, code), a.c.id).toBe(true);
      const restored = evaluate(a.c, copy(a.c.plan));
      expect(has(restored, code), a.c.id).toBe(false);
      expect(JSON.stringify([a.c.plan, a.c.profile, a.c.scaffold])).toBe(
        before,
      );
    }
  });

  test("M3 a matching override lifts it, one for another place does not", () => {
    const spec = specOf(code);
    if (spec.class !== "overridable") {
      // Hard rules take no override: the finding stays, whatever is given.
      const a = list[0];
      if (a === undefined) return;
      expect(spec.class).toBe("hard");
      const hard = findingOf(run(a), code);
      expect(hard?.class).toBe("hard");
      const withOverride = evaluate(a.c, a.edit.plan, {
        profile: a.edit.profile ?? a.c.profile,
        scaffold: a.edit.scaffold ?? a.c.scaffold,
        overrides: [
          {
            code: code as PlanRuleCode,
            scope: {},
            user_wording: "Ich will es so.",
            drawback_de: "x",
            created_at: "2026-12-01T10:00:00.000Z",
            plan_version: "pv-1",
          },
        ],
      });
      expect(findingOf(withOverride, code)?.status).toBe("open");
      return;
    }
    let checked = 0;
    for (const a of list.slice(0, 12)) {
      const found = findingOf(run(a), code);
      if (found === undefined) continue;
      const lifted = evaluate(a.c, a.edit.plan, {
        profile: a.edit.profile ?? a.c.profile,
        scaffold: a.edit.scaffold ?? a.c.scaffold,
        overrides: [overrideFor(found)],
      });
      const same = lifted.findings.find(
        (f) =>
          f.code === code &&
          JSON.stringify(f.scope) === JSON.stringify(found.scope),
      );
      expect(same?.status, a.c.id).toBe("overridden_pending");
      expect(lifted.unused_overrides, a.c.id).toEqual([]);

      // Another place: the same code with a changed scope value, or, for a
      // code without scope fields, an override of another rule.
      const wrong = overrideFor(found);
      const fields = Object.keys(found.scope) as Array<
        keyof typeof found.scope
      >;
      if (fields.length > 0) {
        const field = fields[0] as keyof typeof found.scope;
        const value = found.scope[field];
        (wrong.scope as Record<string, unknown>)[field] =
          typeof value === "number"
            ? (value % 7) + 1
            : `${String(value)}-other`;
      } else {
        wrong.code =
          code === "hard_runs_exceeded"
            ? "hard_units_exceeded"
            : "hard_runs_exceeded";
        wrong.drawback_de = overrideFor({
          ...found,
          code: wrong.code,
        }).drawback_de;
      }
      const stays = evaluate(a.c, a.edit.plan, {
        profile: a.edit.profile ?? a.c.profile,
        scaffold: a.edit.scaffold ?? a.c.scaffold,
        overrides: [wrong],
      });
      expect(
        stays.findings.find(
          (f) =>
            f.code === code &&
            JSON.stringify(f.scope) === JSON.stringify(found.scope),
        )?.status,
        a.c.id,
      ).toBe("open");
      checked += 1;
    }
    expect(checked).toBeGreaterThan(0);
  });

  test("M5 independent of the order of the units, repeatable", () => {
    for (const a of list.slice(0, 10)) {
      const first = run(a);
      const again = run(a);
      expect(again.findings, a.c.id).toEqual(first.findings);
      const shuffled = copy(a.edit.plan);
      shuffled.sessions.reverse();
      shuffled.runs.reverse();
      shuffled.cardio.reverse();
      for (const s of shuffled.sessions) s.items.reverse();
      const result = evaluate(a.c, shuffled, {
        profile: a.edit.profile ?? a.c.profile,
        scaffold: a.edit.scaffold ?? a.c.scaffold,
      });
      expect(has(result, code), a.c.id).toBe(true);
    }
  });
});
