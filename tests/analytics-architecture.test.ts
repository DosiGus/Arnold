import { readFileSync, readdirSync } from "node:fs";
import { posix } from "node:path";
import { describe, expect, test } from "vitest";

const directory = new URL("../src/analytics/", import.meta.url);

/** Set to true by W8-02, when every planned file has to exist. */
const REQUIRE_ALL_PLANNED = false;

/** Files that exist today (relative to src/analytics, with subfolders). */
const EXISTING_FILES = [
  "activity.ts",
  "adjusted-days.ts",
  "dashboard.ts",
  "eligibility.ts",
  "goal-suggestions.ts",
  "goals.ts",
  "health-daily.ts",
  "health-freshness.ts",
  "health-summary.ts",
  "home.ts",
  "index.ts",
  "load.ts",
  "mobility/adherence.ts",
  "mobility/timing.ts",
  "period.ts",
  "plan-insights.ts",
  "plans.ts",
  "progress.ts",
  "position-history.ts",
  "progression.ts",
  "quality.ts",
  "recap.ts",
  "recording.ts",
  "schedule.ts",
  "records.ts",
  "run-records.ts",
  "running/adaptation.ts",
  "running/catalog.ts",
  "running/easy-effort.ts",
  "running/index.ts",
  "running/interference.ts",
  "running/metrics/bests.ts",
  "running/metrics/index.ts",
  "running/metrics/run.ts",
  "running/metrics/splits.ts",
  "running/metrics/types.ts",
  "running/metrics/week.ts",
  "running/plan-run-steps.ts",
  "running/plan-week.ts",
  "running/prescription.ts",
  "running/resize-run.ts",
  "running/run-routine.ts",
  "running/run-steps.ts",
  "running/run-walk-step.ts",
  "running/schedule.ts",
  "running/shorten-run.ts",
  "running/vdot.ts",
  "running/version.ts",
  "running/week-check.ts",
  "running/week-context.ts",
  "running/zones.ts",
  "scores.ts",
  "series-change.ts",
  "start-load-table.ts",
  "start-load.ts",
  "strength-advice.ts",
  "trends.ts",
  "types.ts",
  "validation.ts",
  "volume.ts",
  "warmup.ts",
];

/** Files of the planner rebuild (AB-50). A file not listed here is forbidden. */
const PLANNED_FILES = [
  ...[
    "types",
    "version",
    "constants",
    "exercise-traits-data",
    "exercise-traits",
    "session-time",
    "set-count",
    "leg-load",
    "run-classes",
    "spacing",
    "template",
    "template-volume",
    "template-fill",
    "template-balance",
    "template-runner",
    "jump-rules",
    "template-runs",
    "template-slots",
    "candidates",
    "alternatives",
    "week",
    "shorten",
    "week-load",
    "rest-adherence",
    "readiness",
    "ladder",
    "plateau",
    "cadence",
    "steps",
    "protect-temp",
    "overload",
    "missed",
    "why",
    "plan-limits",
    "focus-gain",
  ].map((name) => `planner/${name}.ts`),
  ...[
    "codes",
    "matching",
    "evaluate",
    "overrides",
    "rules-week",
    "rules-spacing",
    "rules-strength",
    "rules-volume",
    "rules-time",
    "rules-run",
    "card-week",
  ].map((name) => `plan-rules/${name}.ts`),
];

function listFiles(base: URL, prefix = ""): string[] {
  return readdirSync(base, { withFileTypes: true }).flatMap((entry) =>
    entry.isDirectory()
      ? listFiles(new URL(`${entry.name}/`, base), `${prefix}${entry.name}/`)
      : entry.name.endsWith(".ts")
        ? [`${prefix}${entry.name}`]
        : [],
  );
}

const files = listFiles(directory).sort();
const sourceOf = (name: string) =>
  readFileSync(new URL(name, directory), "utf8");
const importsOf = (source: string) =>
  [...source.matchAll(/(?:\bfrom|\bimport)\s*\(?\s*["']([^"']+)["']/g)].map(
    (match) => match[1],
  );

/** Resolves an import of `file` to a path below src/, without extension. */
const resolveTarget = (file: string, specifier: string) =>
  posix
    .join("analytics", posix.dirname(file), specifier)
    .replace(/\.(js|ts)$/, "");

const BASE = ["shared/arnold-schema-v1"];
const PLANNER_READS = [
  ...BASE,
  "shared/run-contract",
  "shared/min-age",
  "shared/weekdays",
  "shared/mobility-catalog",
  "shared/exercise-starter-catalog",
  "shared/exercise-tiers",
  "analytics/period",
];

/**
 * What a file may import besides `zod`, as exact targets or prefixes (a
 * trailing `/` means the whole folder tree).
 */
function allowedTargets(file: string): string[] {
  if (file.startsWith("running/"))
    return [
      ...BASE,
      "shared/run-contract",
      // The warm-up and cool-down exercises of a run (run-routine.ts).
      "shared/mobility-catalog",
      "analytics/period",
      "analytics/running/",
      "analytics/planner/",
    ];
  if (file.startsWith("mobility/"))
    return [
      ...BASE,
      "shared/mobility-catalog",
      "analytics/period",
      "analytics/mobility/",
    ];
  if (file.startsWith("planner/"))
    return [...PLANNER_READS, "analytics/running/", "analytics/planner/"];
  if (file.startsWith("plan-rules/"))
    return [
      ...PLANNER_READS,
      "analytics/running/",
      "analytics/planner/",
      "analytics/plan-rules/",
    ];
  // The top level: Zod, the validated raw schema and anything inside the
  // layer (like today, "./…" has never been restricted).
  return [...BASE, "analytics/"];
}

/** Every import of `source` (a file at `file`) that the folder rules forbid. */
export function importViolations(file: string, source: string): string[] {
  const allowed = allowedTargets(file);
  const found: string[] = [];
  for (const specifier of importsOf(source)) {
    if (specifier === "zod") continue;
    if (!specifier.startsWith(".")) {
      found.push(specifier);
      continue;
    }
    const target = resolveTarget(file, specifier);
    const ok = allowed.some((rule) =>
      rule.endsWith("/") ? target.startsWith(rule) : target === rule,
    );
    if (!ok) found.push(specifier);
  }
  return found;
}

/** Wall clock and randomness: `new Date(ms)` with an argument stays allowed. */
export function clockViolations(source: string): string[] {
  return source.match(/new Date\(\s*\)|Date\.now\(|Math\.random/g) ?? [];
}

/** Guards the architectural boundary the engine is built on. */
describe("analytics engine boundaries", () => {
  test("every file is on the list, and every existing file is present", () => {
    const known = new Set([...EXISTING_FILES, ...PLANNED_FILES]);
    expect(
      files.filter((name) => !known.has(name)),
      "a file that is not in EXISTING_FILES or PLANNED_FILES is forbidden",
    ).toEqual([]);
    expect(EXISTING_FILES.filter((name) => !files.includes(name))).toEqual([]);
    if (REQUIRE_ALL_PLANNED)
      expect(PLANNED_FILES.filter((name) => !files.includes(name))).toEqual([]);
  });

  test("the file lists have no duplicates and keep the folders apart", () => {
    const all = [...EXISTING_FILES, ...PLANNED_FILES];
    expect(new Set(all).size).toBe(all.length);
    expect(
      EXISTING_FILES.filter((n) => /^(planner|plan-rules)\//.test(n)),
    ).toEqual([]);
  });

  test("every file imports only what its folder allows", () => {
    for (const name of files)
      expect(
        importViolations(name, sourceOf(name)),
        `${name} imports a forbidden file`,
      ).toEqual([]);
  });

  test("no module reads a wall clock or randomness", () => {
    for (const name of files)
      expect(
        clockViolations(sourceOf(name)),
        `${name} must stay deterministic`,
      ).toEqual([]);
  });

  test("the demo calculations and storage stay untouched by the new layer", () => {
    for (const name of files)
      for (const specifier of importsOf(sourceOf(name)))
        expect(specifier).not.toMatch(
          /calculations|schemas|storage|google|mcp|http|express|react|recharts|node:fs/i,
        );
  });

  test("shared/planner-contract imports only planner/types and planner/constants", () => {
    const contract = new URL(
      "../src/shared/planner-contract.ts",
      import.meta.url,
    );
    let source: string;
    try {
      source = readFileSync(contract, "utf8");
    } catch {
      return; // W1-01 creates the file
    }
    for (const specifier of importsOf(source))
      if (specifier.includes("analytics"))
        expect(specifier).toMatch(/analytics\/planner\/(types|constants)\.js$/);
  });
});

describe("the architecture rules catch violations (negative tests)", () => {
  test("planner/ may import its allowed files", () => {
    const source = [
      'import { z } from "zod";',
      'import { a } from "./types.js";',
      'import { b } from "../period.js";',
      'import { c } from "../../shared/run-contract.js";',
      'import { d } from "../running/prescription.js";',
    ].join("\n");
    expect(importViolations("planner/week.ts", source)).toEqual([]);
  });

  test("planner/ must not import plan-rules, services or other layers", () => {
    for (const specifier of [
      "../plan-rules/evaluate.js",
      "../../server/db/store.js",
      "../../shared/plan-contract.js",
      "../plan-insights.js",
      "node:fs",
      "express",
    ])
      expect(
        importViolations("planner/week.ts", `import x from "${specifier}";`),
        specifier,
      ).toEqual([specifier]);
  });

  test("plan-rules/ may import planner/, never the other way round", () => {
    expect(
      importViolations(
        "plan-rules/evaluate.ts",
        'import { t } from "../planner/types.js";',
      ),
    ).toEqual([]);
    expect(
      importViolations(
        "planner/types.ts",
        'import { e } from "../plan-rules/evaluate.js";',
      ),
    ).toEqual(["../plan-rules/evaluate.js"]);
  });

  test("the top level and mobility/ keep their narrow lists", () => {
    expect(
      importViolations("load.ts", 'import x from "../shared/run-contract.js";'),
    ).toEqual(["../shared/run-contract.js"]);
    expect(
      importViolations(
        "mobility/timing.ts",
        'import x from "../running/zones.js";',
      ),
    ).toEqual(["../running/zones.js"]);
    expect(
      importViolations(
        "mobility/timing.ts",
        'import x from "../../shared/mobility-catalog.js";',
      ),
    ).toEqual([]);
  });

  test("Date.now(), new Date() and Math.random are caught, new Date(ms) is not", () => {
    expect(clockViolations("const t = Date.now();")).toHaveLength(1);
    expect(clockViolations("const t = new Date();")).toHaveLength(1);
    expect(clockViolations("const t = new Date( );")).toHaveLength(1);
    expect(clockViolations("const r = Math.random();")).toHaveLength(1);
    expect(clockViolations("const t = new Date(ms);")).toEqual([]);
  });
});
