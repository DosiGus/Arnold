/**
 * Property tests of `shorten` (ARN-WP W6-01, I-15, E5 P31): random units with
 * fixed seeds. Every message carries case number and seed.
 */
import { describe, expect, test } from "vitest";
import {
  MAIN_GROUPS,
  MAIN_GROUPS_LEG_SPLIT,
  REST_MIN_S,
  SETS_BELOW_MINIMUM_HINT,
  SHORTEN_MIN_STRENGTH_MIN,
  TIME_PLANNER_TARGET,
} from "../src/analytics/planner/constants";
import { legLoadOfDay } from "../src/analytics/planner/leg-load";
import { shorten } from "../src/analytics/planner/shorten";
import { fractionalSets, legSetsOf } from "../src/analytics/planner/set-count";
import type {
  CountedItem,
  ExerciseTraits,
  LegLoadLevel,
  Pattern,
  PrimaryGoal,
  Priority,
  SessionTimeInput,
  ShortenRequest,
  ShortenResult,
  SlotRole,
  VolumeGroup,
} from "../src/analytics/planner/types";
import { mulberry32 } from "./analytics-running-week-helpers";

type Item = SessionTimeInput["items"][number];

const SEED = 6001;
const CASES = 400;

interface Def {
  id: string;
  pattern: Pattern;
  compound: boolean;
  primary: string[];
  secondary: string[];
  long?: boolean;
}

const POOL: Def[] = [
  {
    id: "bench",
    pattern: "push_horizontal",
    compound: true,
    primary: ["chest"],
    secondary: ["triceps"],
    long: true,
  },
  {
    id: "ohp",
    pattern: "push_vertical",
    compound: true,
    primary: ["shoulders"],
    secondary: ["triceps"],
  },
  {
    id: "row",
    pattern: "pull_horizontal",
    compound: true,
    primary: ["upper_back"],
    secondary: ["biceps"],
  },
  {
    id: "pulldown",
    pattern: "pull_vertical",
    compound: true,
    primary: ["lats"],
    secondary: ["biceps"],
  },
  {
    id: "squat",
    pattern: "squat",
    compound: true,
    primary: ["quads", "glutes"],
    secondary: [],
    long: true,
  },
  {
    id: "rdl",
    pattern: "hinge",
    compound: true,
    primary: ["hamstrings", "glutes"],
    secondary: ["lower_back"],
    long: true,
  },
  {
    id: "legcurl",
    pattern: "knee_flexion",
    compound: true,
    primary: ["hamstrings"],
    secondary: [],
  },
  {
    id: "legext",
    pattern: "knee_extension",
    compound: false,
    primary: ["quads"],
    secondary: [],
  },
  {
    id: "fly",
    pattern: "isolation_upper",
    compound: false,
    primary: ["chest"],
    secondary: [],
  },
  {
    id: "raise",
    pattern: "isolation_upper",
    compound: false,
    primary: ["shoulders"],
    secondary: [],
  },
  {
    id: "curl",
    pattern: "isolation_upper",
    compound: false,
    primary: ["biceps"],
    secondary: [],
  },
  {
    id: "pushdown",
    pattern: "isolation_upper",
    compound: false,
    primary: ["triceps"],
    secondary: [],
  },
  {
    id: "calf",
    pattern: "calves",
    compound: false,
    primary: ["calves"],
    secondary: [],
  },
  {
    id: "abs",
    pattern: "core",
    compound: false,
    primary: ["abs"],
    secondary: [],
  },
];

const GOALS: PrimaryGoal[] = [
  "muscle_gain",
  "strength",
  "fat_loss",
  "general_fitness",
  "endurance_running",
];
const PRIORITIES: Priority[] = ["strength", "running", "balanced"];
const GROUPS: VolumeGroup[] = [
  "chest",
  "back",
  "shoulders",
  "legs",
  "legs_front",
  "legs_back",
];

function traitsOf(def: Def): ExerciseTraits {
  return {
    exercise_id: def.id,
    pattern: def.pattern,
    leg_damage: "none",
    area_load: {},
    core_type: null,
    runner_slot_types: def.id === "calf" ? [1] : [],
    measure: "reps",
    hold_s: null,
    plyo: null,
    delt_head: null,
    push_angle: null,
    isolation_group: null,
    main_ok: def.compound,
    compound: def.compound,
    unilateral: false,
    long_setup: def.long ?? false,
    derived: false,
  };
}

function build(i: number): ShortenRequest {
  const rnd = mulberry32(SEED + i * 7919);
  const pick = <T>(list: readonly T[]): T =>
    list[Math.floor(rnd() * list.length)] as T;
  const chance = (p: number) => rnd() < p;
  const count = 3 + Math.floor(rnd() * 6);
  const defs = [...POOL].sort(() => rnd() - 0.5).slice(0, count);
  // The main lift is a compound and comes first.
  defs.sort((a, b) => Number(b.compound) - Number(a.compound));
  const items: Item[] = defs.map((d, idx) => ({
    plan_item_id: `p-${d.id}`,
    traits: traitsOf(d),
    role: (idx === 0
      ? "main"
      : d.compound
        ? "secondary"
        : "accessory") as SlotRole,
    sets: 2 + Math.floor(rnd() * 4),
    reps_min: 6 + Math.floor(rnd() * 4),
    reps_max: 10 + Math.floor(rnd() * 5),
    target_seconds: null,
    rest_seconds: pick([null, 60, 90, 120, 150, 180]),
    superset_group: null,
    exercise_order: idx + 1,
  }));
  const groupOf: Record<string, number | null> = {};
  for (const g of GROUPS)
    groupOf[g] = chance(0.15) ? null : Math.floor(rnd() * 14);
  return {
    scope: pick(["today", "week", "month", "range"] as const),
    available_min: 10 + Math.floor(rnd() * 80),
    session: {
      items,
      warmup_sets_main: pick([null, 2, 3]),
      general_warmup_min: pick([5, 7]),
      cardio_finisher_min: pick([null, 10, 15]),
      mobility_after_min: pick([null, 10]),
      combine_run_min: null,
      budget_min: null,
    },
    goal: pick(GOALS),
    priority: pick(PRIORITIES),
    focus_muscle_groups: chance(0.3)
      ? [pick(["chest", "biceps", "shoulders", "legs"])]
      : [],
    preferred_exercise_ids: chance(0.3) ? [pick(defs).id] : [],
    supersets_allowed: chance(0.75),
    week_sets_other: groupOf,
    leg_split: chance(0.3),
    muscles: Object.fromEntries(
      defs.map((d) => [d.id, { primary: d.primary, secondary: d.secondary }]),
    ),
  };
}

const label = (i: number) => `case ${i} (seed ${SEED + i * 7919})`;
const CASE_NUMBERS = Array.from({ length: CASES }, (_, i) => i);
const exerciseOf = (req: ShortenRequest, id: string): string =>
  req.session.items.find((x) => x.plan_item_id === id)?.traits?.exercise_id ??
  "";
const itemOf = (req: ShortenRequest, id: string): Item =>
  req.session.items.find((x) => x.plan_item_id === id) as Item;
const setsOf = (r: ShortenResult, id: string): number | null =>
  r.items.find((x) => x.plan_item_id === id)?.sets ?? null;

const countedOf = (
  req: ShortenRequest,
  r: ShortenResult | null,
): CountedItem[] =>
  (r ? r.items : req.session.items).map((x) => ({
    exercise_id: exerciseOf(req, x.plan_item_id),
    sets: x.sets,
    target_rir: null,
    reps_max: itemOf(req, x.plan_item_id).reps_max,
    target_seconds: null,
    warmup_drill: false,
  }));

const musclesFn = (req: ShortenRequest) => (id: string) =>
  req.muscles[id] ?? { primary: [], secondary: [] };

const levelRank: Record<LegLoadLevel, number> = { none: 0, light: 1, heavy: 2 };

/** The result fed back as the next request (what the caller stores). */
function applied(req: ShortenRequest, r: ShortenResult): ShortenRequest {
  return {
    ...req,
    session: {
      ...req.session,
      items: r.items.map((x) => ({
        ...itemOf(req, x.plan_item_id),
        sets: x.sets,
        rest_seconds: x.rest_seconds,
        superset_group: x.superset_group,
      })),
      general_warmup_min: r.general_warmup_min,
      cardio_finisher_min: r.cardio_finisher_min,
      mobility_after_min: r.mobility_moved
        ? null
        : req.session.mobility_after_min,
    },
  };
}

describe("shorten: properties (I-15, P31)", () => {
  test("same input, same result; the request is not changed", () => {
    for (const i of CASE_NUMBERS) {
      const req = build(i);
      const frozen = JSON.stringify(req);
      const a = shorten(req);
      expect(shorten(build(i)), label(i)).toEqual(a);
      expect(JSON.stringify(req), label(i)).toBe(frozen);
    }
  });

  test("below 15 min no strength session, from 15 min always one (G-18)", () => {
    for (const i of CASE_NUMBERS) {
      const req = build(i);
      const r = shorten(req);
      if (req.available_min < SHORTEN_MIN_STRENGTH_MIN) {
        expect(r.status, label(i)).toBe("no_strength_session");
        expect(r.offer, label(i)).toBe("mobility");
        expect(r.dropped, label(i)).toEqual([]);
      } else {
        expect(r.status, label(i)).not.toBe("no_strength_session");
      }
    }
  });

  test("main lift, its sets, no new exercise, sets never rise, main first", () => {
    for (const i of CASE_NUMBERS) {
      const req = build(i);
      const r = shorten(req);
      const ids = req.session.items.map((x) => x.plan_item_id);
      const main = req.session.items.find((x) => x.role === "main") as Item;
      expect(
        r.items.map((x) => x.plan_item_id),
        label(i),
      ).toContain(main.plan_item_id);
      if (req.scope === "today")
        expect(setsOf(r, main.plan_item_id), label(i)).toBeGreaterThanOrEqual(
          Math.min(2, main.sets as number),
        );
      else expect(setsOf(r, main.plan_item_id), label(i)).toBe(main.sets);
      expect(r.items[0]?.plan_item_id, label(i)).toBe(main.plan_item_id);
      for (const item of r.items) {
        expect(ids, label(i)).toContain(item.plan_item_id);
        expect(item.sets as number, label(i)).toBeLessThanOrEqual(
          itemOf(req, item.plan_item_id).sets as number,
        );
      }
      expect(
        [...r.items.map((x) => x.plan_item_id), ...r.dropped].sort(),
        label(i),
      ).toEqual([...ids].sort());
    }
  });

  test("focus groups are never cut", () => {
    for (const i of CASE_NUMBERS) {
      const req = build(i);
      // Today the time wins over these limits (owner, 22.12.2026).
      if (req.scope === "today") continue;
      const r = shorten(req);
      for (const item of req.session.items) {
        const muscles =
          req.muscles[item.traits?.exercise_id ?? ""]?.primary ?? [];
        const isFocus = muscles.some(
          (m) =>
            req.focus_muscle_groups.includes(m) ||
            (req.focus_muscle_groups.includes("legs") &&
              ["quads", "hamstrings", "glutes"].includes(m)),
        );
        if (!isFocus || item.role === "main") continue;
        expect(setsOf(r, item.plan_item_id), label(i)).toBe(item.sets);
      }
    }
  });

  test("rests of compounds never fall below the minimum by shortening", () => {
    for (const i of CASE_NUMBERS) {
      const req = build(i);
      const r = shorten(req);
      for (const item of r.items) {
        const before = itemOf(req, item.plan_item_id);
        if (item.rest_seconds === before.rest_seconds) continue;
        // Only a lowered rest changed it; it stops at the minimum.
        expect(item.rest_seconds as number, label(i)).toBeGreaterThanOrEqual(
          Math.min(REST_MIN_S, before.rest_seconds ?? REST_MIN_S),
        );
        expect(item.rest_seconds as number, label(i)).toBeLessThanOrEqual(
          before.rest_seconds ?? Number.POSITIVE_INFINITY,
        );
      }
    }
  });

  test("a main lift of a strength goal is never put in a superset (R-F65-04)", () => {
    for (const i of CASE_NUMBERS) {
      const req = { ...build(i), goal: "strength" as const };
      const r = shorten(req);
      const main = req.session.items.find((x) => x.role === "main") as Item;
      const out = r.items.find((x) => x.plan_item_id === main.plan_item_id);
      expect(out?.superset_group, label(i)).toBe(main.superset_group);
    }
  });

  test("no superset without permission (AB-46)", () => {
    for (const i of CASE_NUMBERS) {
      const req = { ...build(i), supersets_allowed: false };
      const r = shorten(req);
      expect(
        r.steps.some((s) => s.step === 4),
        label(i),
      ).toBe(false);
      expect(
        r.items.every((x) => x.superset_group === null),
        label(i),
      ).toBe(true);
    }
  });

  test("no main group falls below 4 weekly sets through shortening (AB-45)", () => {
    for (const i of CASE_NUMBERS) {
      const req = build(i);
      // Today the time wins over these limits (owner, 22.12.2026).
      if (req.scope === "today") continue;
      const r = shorten(req);
      const groups = req.leg_split ? MAIN_GROUPS_LEG_SPLIT : MAIN_GROUPS;
      const before = fractionalSets(
        countedOf(req, null),
        musclesFn(req),
        req.leg_split,
      );
      const after = fractionalSets(
        countedOf(req, r),
        musclesFn(req),
        req.leg_split,
      );
      for (const g of groups) {
        const was = before[g] ?? 0;
        const now = after[g] ?? 0;
        if (now >= was) continue;
        const other = req.week_sets_other[g];
        expect(other, label(i) + ` ${g}`).not.toBeNull();
        expect(now + (other ?? 0), label(i) + ` ${g}`).toBeGreaterThanOrEqual(
          SETS_BELOW_MINIMUM_HINT,
        );
      }
    }
  });

  test("the leg load can only fall", () => {
    for (const i of CASE_NUMBERS) {
      const req = build(i);
      const r = shorten(req);
      const muscles = musclesFn(req);
      const traits = (id: string) =>
        req.session.items.find((x) => x.traits?.exercise_id === id)
          ?.traits as ExerciseTraits;
      const before = countedOf(req, null);
      const after = countedOf(req, r);
      const legBefore = legSetsOf(before, muscles);
      const legAfter = legSetsOf(after, muscles);
      expect(legAfter as number, label(i)).toBeLessThanOrEqual(
        legBefore as number,
      );
      expect(
        levelRank[legLoadOfDay(after, traits, muscles).level],
        label(i),
      ).toBeLessThanOrEqual(
        levelRank[legLoadOfDay(before, traits, muscles).level],
      );
      const fBefore = fractionalSets(before, muscles, req.leg_split);
      const fAfter = fractionalSets(after, muscles, req.leg_split);
      for (const g of GROUPS)
        expect(fAfter[g] ?? 0, label(i) + ` ${g}`).toBeLessThanOrEqual(
          fBefore[g] ?? 0,
        );
    }
  });

  test("the time never rises; a result that fits says so", () => {
    for (const i of CASE_NUMBERS) {
      const req = build(i);
      if (req.available_min < SHORTEN_MIN_STRENGTH_MIN) continue;
      const r = shorten(req);
      const first = shorten({ ...req, available_min: 100000 });
      expect(r.estimate.minutes as number, label(i)).toBeLessThanOrEqual(
        (first.estimate.minutes ?? Number.POSITIVE_INFINITY) + 0,
      );
      expect(r.fits, label(i)).toBe(
        r.estimate.budget_ratio !== null &&
          r.estimate.budget_ratio <= TIME_PLANNER_TARGET,
      );
    }
  });

  test("more minutes never give less content (monotone)", () => {
    for (const i of CASE_NUMBERS) {
      const req = build(i);
      let previous: ShortenResult | null = null;
      for (const minutes of [15, 20, 25, 30, 35, 45, 60, 90, 150]) {
        const r = shorten({ ...req, available_min: minutes });
        if (previous) {
          const tag = `${label(i)} ${minutes} min`;
          const before = new Map(
            previous.items.map((x) => [x.plan_item_id, x.sets as number]),
          );
          for (const [id, sets] of before) {
            expect(setsOf(r, id), tag).not.toBeNull();
            expect(setsOf(r, id) as number, tag).toBeGreaterThanOrEqual(sets);
          }
          expect(r.dropped.length, tag).toBeLessThanOrEqual(
            previous.dropped.length,
          );
          expect(r.cardio_finisher_min ?? 0, tag).toBeGreaterThanOrEqual(
            previous.cardio_finisher_min ?? 0,
          );
          expect(r.general_warmup_min, tag).toBeGreaterThanOrEqual(
            previous.general_warmup_min,
          );
          if (r.mobility_moved) expect(previous.mobility_moved, tag).toBe(true);
        }
        previous = r;
      }
    }
  });

  test("a shortened unit that fits is stable when shortened again", () => {
    for (const i of CASE_NUMBERS) {
      const req = build(i);
      const r = shorten(req);
      if (r.status === "no_strength_session" || !r.fits) continue;
      const again = shorten(applied(req, r));
      expect(again.items, label(i)).toEqual(r.items);
      expect(again.dropped, label(i)).toEqual([]);
    }
  });

  test("the generator reaches every step and both ends of the limit", () => {
    const seen = new Set<number>();
    let shortened = 0;
    let fitting = 0;
    let none = 0;
    for (const i of CASE_NUMBERS) {
      const r = shorten(build(i));
      if (r.status === "shortened") shortened += 1;
      if (r.status === "no_strength_session") none += 1;
      if (r.status === "shortened" && r.fits) fitting += 1;
      for (const s of r.steps) seen.add(s.step);
    }
    // OR-108: steps 1 and 6 (mobility, cardio) are gone, extras never count.
    expect([...seen].sort()).toEqual([2, 3, 4, 5, 7, 8]);
    expect(shortened).toBeGreaterThan(100);
    expect(fitting).toBeGreaterThan(50);
    expect(none).toBeGreaterThan(10);
  });
});
