/**
 * Mutation test of the plan check (ARN-WP W3-05; E5 2.3 M1 to M5, W3-6; OR-67).
 * For every one of the 23 hard and overridable rules there is a mutator
 * (`MUTATORS`) that turns a valid plan into one the rule must catch. The
 * corpus is the 24 filled profiles plus random profiles with fixed seeds and
 * beginner versions. Per rule:
 *
 * - M1 every application raises the code of the rule (and the rule is not
 *   raised by the plan before),
 * - M2 undoing the change on a copy (every differing path of the mutated
 *   plan, profile and scaffold set back to the original value) restores the
 *   original and the finding disappears; the check changes none of its inputs,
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

type Json = unknown;
const isBranch = (v: Json): v is Record<string, Json> =>
  typeof v === "object" && v !== null;

/** Paths where `mutated` differs from `original` (arrays of other length whole). */
function diffPaths(
  original: Json,
  mutated: Json,
  path: Array<string | number> = [],
): Array<Array<string | number>> {
  if (JSON.stringify(original) === JSON.stringify(mutated)) return [];
  if (
    isBranch(original) &&
    isBranch(mutated) &&
    Array.isArray(original) === Array.isArray(mutated) &&
    !(
      Array.isArray(original) &&
      original.length !== (mutated as unknown as Json[]).length
    )
  ) {
    const keys = new Set([...Object.keys(original), ...Object.keys(mutated)]);
    return [...keys].flatMap((k) =>
      diffPaths(
        (original as Record<string, Json>)[k],
        (mutated as Record<string, Json>)[k],
        [...path, Array.isArray(original) ? Number(k) : k],
      ),
    );
  }
  return [path];
}

const at = (root: Json, path: Array<string | number>): Json =>
  path.reduce<Json>((v, k) => (isBranch(v) ? v[k as string] : undefined), root);

/** Undoes the mutation on copies: every differing path gets the original value. */
function undo(original: Json, mutated: Json): Json {
  const out = JSON.parse(JSON.stringify(mutated)) as Json;
  for (const path of diffPaths(original, mutated)) {
    const value = at(original, path);
    if (path.length === 0) return JSON.parse(JSON.stringify(original)) as Json;
    const parent = at(out, path.slice(0, -1));
    if (!isBranch(parent)) continue;
    const key = String(path[path.length - 1]);
    if (value === undefined) delete parent[key];
    else parent[key] = JSON.parse(JSON.stringify(value)) as Json;
  }
  return inOrderOf(original, out);
}

/**
 * `value` with the keys of every object in the order of `reference`: a key
 * put back after a mutation (an area_load entry of another exercise) goes to
 * its old place, so the undone copy is the original byte for byte.
 */
function inOrderOf(reference: Json, value: Json): Json {
  if (Array.isArray(value))
    return value.map((v, i) =>
      inOrderOf(Array.isArray(reference) ? reference[i] : undefined, v),
    );
  if (!isBranch(value)) return value;
  const ref = isBranch(reference) ? reference : {};
  const keys = [
    ...Object.keys(ref).filter((k) => k in value),
    ...Object.keys(value).filter((k) => !(k in ref)),
  ];
  return Object.fromEntries(keys.map((k) => [k, inOrderOf(ref[k], value[k])]));
}

const APPLIED = new Map<CheckedCode, Application[]>(
  CHECKED_CODES.map((code) => [code, applications(code)]),
);

describe("M4 the corpus covers every rule", () => {
  test(`no rule has fewer than ${MIN_APPLICATIONS} applications; 23 rules`, () => {
    expect(CHECKED_CODES).toHaveLength(23);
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

  test("M2 undoing the mutation on a copy removes the finding, the check changes no input", () => {
    for (const a of list.slice(0, 12)) {
      const original = {
        plan: a.c.plan,
        profile: a.c.profile,
        scaffold: a.c.scaffold,
      };
      const mutated = {
        plan: a.edit.plan,
        profile: a.edit.profile ?? a.c.profile,
        scaffold: a.edit.scaffold ?? a.c.scaffold,
      };
      const before = JSON.stringify(original);
      expect(has(run(a), code), a.c.id).toBe(true);
      expect(diffPaths(original, mutated), `${a.c.id} changed`).not.toEqual([]);
      const undone = undo(original, mutated) as typeof original;
      expect(JSON.stringify(undone), a.c.id).toBe(before);
      const restored = evaluate(a.c, undone.plan, {
        profile: undone.profile,
        scaffold: undone.scaffold,
      });
      expect(has(restored, code), a.c.id).toBe(false);
      expect(JSON.stringify(original), "no input changed").toBe(before);
    }
  });

  test("M3 a matching override lifts it, one for another place does not", () => {
    const spec = specOf(code);
    if (spec.class !== "overridable") {
      // Hard rules take no override: the finding stays, whatever is given.
      expect(spec.class).toBe("hard");
      const sample = list.slice(0, 12);
      let checkedHard = 0;
      for (const a of sample) {
        const hard = findingOf(run(a), code);
        expect(hard?.class, a.c.id).toBe("hard");
        const withOverride = evaluate(a.c, a.edit.plan, {
          profile: a.edit.profile ?? a.c.profile,
          scaffold: a.edit.scaffold ?? a.c.scaffold,
          overrides: [
            {
              code: code as PlanRuleCode,
              scope: { ...hard?.scope },
              user_wording: "Ich will es so.",
              drawback_de: "x",
              created_at: "2026-12-01T10:00:00.000Z",
              plan_version: "pv-1",
            },
          ],
        });
        expect(findingOf(withOverride, code)?.status, a.c.id).toBe("open");
        checkedHard += 1;
      }
      expect(checkedHard).toBe(Math.min(12, list.length));
      return;
    }
    let checked = 0;
    for (const a of list.slice(0, 12)) {
      const found = findingOf(run(a), code);
      expect(found, a.c.id).toBeDefined();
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

      // Another place: the same code with a changed scope value.
      const wrong = overrideFor(found);
      const field = Object.keys(found.scope)[0] as keyof typeof found.scope;
      const value = found.scope[field];
      (wrong.scope as Record<string, unknown>)[field] =
        typeof value === "number" ? (value % 7) + 1 : `${String(value)}-other`;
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
    expect(checked).toBe(Math.min(12, list.length));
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
