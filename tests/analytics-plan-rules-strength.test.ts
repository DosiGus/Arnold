/**
 * Check rules for exercises, slots, patterns and doses (ARN-WP W3-03,
 * Handbuch 5.3, E5 1.5, E6 2.3, 2.5, E3-6, E3-10, G-17). Every code of the
 * package has a case that triggers and one that just does not. Plans come
 * from the planner (first candidate per slot) and are then changed like a
 * user or the model would; no test relies on fixed planner numbers.
 */
import { describe, expect, test } from "vitest";
import { specOf } from "../src/analytics/plan-rules/codes";
import {
  deriveRuleInput,
  evaluatePlanWith,
} from "../src/analytics/plan-rules/evaluate";
import { drawbackOf } from "../src/analytics/plan-rules/overrides";
import {
  STRENGTH_RULES,
  numberedNames,
} from "../src/analytics/plan-rules/rules-strength";
import { candidatesFor } from "../src/analytics/planner/candidates";
import { traitsOf } from "../src/analytics/planner/exercise-traits";
import type {
  CheckContext,
  EvaluationResult,
  Override,
  PlannerProfile,
  PlanRuleCode,
  PlanUnderCheck,
  StoredScaffold,
} from "../src/analytics/planner/types";
import {
  PLANNER_VERSION,
  PLAN_RULES_VERSION,
  SESSION_TIME_VERSION,
} from "../src/analytics/planner/version";
import { planWeek, standardStateFor } from "../src/analytics/planner/week";
import { traitRowOf } from "../src/analytics/planner/exercise-traits";
import { REP_RANGES } from "../src/analytics/planner/constants";
import {
  B_CASES,
  CATALOG,
  MON,
  p0,
  plan as planTemplateOf,
} from "./analytics-week-planner-fixtures";
import {
  expectFindingTextsOk,
  expectRuleTextsOk,
} from "./helpers/plan-rules-text";

type Planned = Extract<StoredScaffold, { kind: "planned" }>;
type Session = PlanUnderCheck["sessions"][number];
type Item = Session["items"][number];

/** The 28 codes of W3-03 (A2 7.2). */
const PACKAGE_CODES: PlanRuleCode[] = [
  "main_slot_unfilled",
  "pattern_week_missing",
  "no_compound",
  "main_not_first",
  "main_in_superset",
  "rep_range_missing",
  "avoided_exercise",
  "equipment_impossible",
  "unknown_exercise",
  "session_names_numbered",
  "protect_area_high_load",
  "rir_zero_main_lift",
  "top_backoff_beginner",
  "plyometric_beginner",
  "week_pattern_soft",
  "pattern_uncovered",
  "compound_lt_isolation",
  "wide_rep_range",
  "rep_range_extreme",
  "rest_below_60",
  "preferred_not_placed",
  "warmup_sets_skipped_heavy_main",
  "protect_area_high_load_unreviewed",
  "protect_area_medium_intensity",
  "unknown_sets",
  "unknown_muscle",
  "equipment_missing",
  "leg_day_accessory",
];

function scaffoldOf(profile: PlannerProfile): Planned {
  const template = planTemplateOf(profile, "rebuild");
  const standard_week = planWeek(
    template,
    standardStateFor(template, MON),
    profile,
  );
  return {
    format: 1,
    kind: "planned",
    planner_version: PLANNER_VERSION,
    rules_version: PLAN_RULES_VERSION,
    session_time_version: SESSION_TIME_VERSION,
    inputs_hash: "test",
    profile,
    template,
    standard_week,
    reference_load_au: standard_week.planned_load_au,
    bindings: Object.fromEntries(
      template.sessions.map((s) => [
        `s:${s.session_key}`,
        `sess-${s.session_key}`,
      ]),
    ),
    created_at_utc: "2026-12-01T00:00:00.000Z",
  };
}

/** A position of a catalog exercise (own exercises: `known` with derived traits). */
function itemOf(exerciseId: string, over: Partial<Item> = {}): Item {
  const row = CATALOG.find((e) => e.exercise_id === exerciseId);
  if (row === undefined) throw new Error(`not in catalog: ${exerciseId}`);
  return {
    plan_item_id: `x-${exerciseId}`,
    slot_id: null,
    exercise_id: row.exercise_id,
    traits: traitsOf(row),
    catalog: {
      known: true,
      kind: row.kind,
      level: row.level,
      needs: [...row.needs],
      execution_mode: row.default_execution_mode,
    },
    primary_muscles: [...row.primary_muscles],
    secondary_muscles: [...row.secondary_muscles],
    role: "accessory",
    sets: 3,
    reps_min: 8,
    reps_max: 12,
    target_seconds: null,
    target_rir: 2,
    rest_seconds: 90,
    set_scheme: null,
    superset_group: null,
    exercise_order: 99,
    ...over,
  };
}

/** The same position with another exercise (dose, slot and order stay). */
function swap(item: Item, exerciseId: string): Item {
  const other = itemOf(exerciseId);
  return {
    ...item,
    exercise_id: other.exercise_id,
    traits: other.traits,
    catalog: other.catalog,
    primary_muscles: other.primary_muscles,
    secondary_muscles: other.secondary_muscles,
  };
}

/** The plan filled from the first candidate of every slot. */
function planOf(scaffold: Planned): PlanUnderCheck {
  return {
    plan_version_id: "pv-1",
    days_per_week: scaffold.profile.days_per_week,
    sessions: scaffold.template.sessions.map((session) => ({
      session_id: `sess-${session.session_key}`,
      session_name: session.name_de,
      weekday: session.weekday,
      cardio_finisher_min: session.cardio_finisher_min,
      items: session.slots.flatMap((slot, index) => {
        const id = candidatesFor(slot, scaffold.profile, CATALOG, [])[0]
          ?.exercise_id;
        if (id === undefined) return [];
        return [
          itemOf(id, {
            plan_item_id: `${session.session_key}-${index + 1}`,
            slot_id: slot.slot_id,
            role: slot.role,
            sets: slot.sets_target,
            reps_min: slot.reps_min,
            reps_max: slot.reps_max,
            target_seconds: slot.target_seconds,
            target_rir: slot.target_rir,
            rest_seconds: slot.rest_s,
            set_scheme:
              slot.set_scheme === "top_backoff" ? "top_backoff" : null,
            exercise_order: index + 1,
          }),
        ];
      }),
    })),
    runs: [],
    cardio: [],
    mobility: [],
  };
}

const ctx: CheckContext = {
  week_state: null,
  version_state: "draft",
  hints_already_reported: [],
};

const PROFILE = p0();
const SCAFFOLD = scaffoldOf(PROFILE);
const PLAN = planOf(SCAFFOLD);

interface Case {
  plan?: PlanUnderCheck;
  scaffold?: StoredScaffold | null;
  profile?: PlannerProfile | null;
  overrides?: Override[];
}
function check(c: Case = {}): EvaluationResult {
  const result = evaluatePlanWith(
    STRENGTH_RULES,
    c.plan ?? PLAN,
    c.scaffold === undefined ? SCAFFOLD : c.scaffold,
    c.profile === undefined ? PROFILE : c.profile,
    c.overrides ?? [],
    ctx,
  );
  expectFindingTextsOk(result.findings);
  return result;
}
const codes = (r: EvaluationResult) => r.findings.map((f) => f.code);
const findingOf = (r: EvaluationResult, code: PlanRuleCode) =>
  r.findings.find((f) => f.code === code);

/** A deep copy of the plan with one session changed. */
function edit(
  plan: PlanUnderCheck,
  sessionIndex: number,
  change: (session: Session) => Session,
): PlanUnderCheck {
  const copy = structuredClone(plan);
  copy.sessions[sessionIndex] = change(copy.sessions[sessionIndex]!);
  return copy;
}
const setItems = (
  plan: PlanUnderCheck,
  sessionIndex: number,
  change: (items: Item[]) => Item[],
) => edit(plan, sessionIndex, (s) => ({ ...s, items: change(s.items) }));
/** Changes the first position that `pick` finds, anywhere in the plan. */
function editItem(
  plan: PlanUnderCheck,
  pick: (item: Item, session: Session) => boolean,
  over: Partial<Item>,
): PlanUnderCheck {
  const copy = structuredClone(plan);
  for (const session of copy.sessions) {
    const index = session.items.findIndex((i) => pick(i, session));
    if (index >= 0) {
      session.items[index] = { ...session.items[index]!, ...over };
      return copy;
    }
  }
  throw new Error("no position found");
}
const indexOfTemplate = (scaffold: Planned, key: string) =>
  scaffold.template.sessions.findIndex((s) => s.template === key);
const isMain = (item: Item) => item.role === "main";
const HEAVY_EDGE = REP_RANGES.strength.main[1];
/** Removes every position of a pattern (weekly duty tests). */
const without = (plan: PlanUnderCheck, pattern: string): PlanUnderCheck => ({
  ...plan,
  sessions: plan.sessions.map((s) => ({
    ...s,
    items: s.items.filter((i) => i.traits?.pattern !== pattern),
  })),
});

describe("register and texts", () => {
  test("the strength rules own exactly the 28 codes of the package", () => {
    const owned = STRENGTH_RULES.flatMap((r) => [...r.codes]);
    expect(new Set(owned).size).toBe(owned.length);
    expect([...owned].sort()).toEqual([...PACKAGE_CODES].sort());
    for (const code of owned)
      expect(specOf(code).source, code).toBe("plan_check");
  });

  test("register texts of every code (OR-58 Nr. 5)", () => {
    expectRuleTextsOk(STRENGTH_RULES);
  });

  test("the planner's own plan (P0) has no finding", () => {
    expect(check().findings).toEqual([]);
  });
});

describe("data rules", () => {
  test("unknown_exercise: an id outside catalog and own exercises blocks, also in analysis mode", () => {
    const unknown: Item = {
      ...itemOf("plank"),
      plan_item_id: "zzz",
      exercise_id: "zzz-unbekannt",
      traits: null,
      catalog: {
        known: false,
        kind: null,
        level: null,
        needs: [],
        execution_mode: null,
      },
      primary_muscles: [],
      secondary_muscles: [],
    };
    const plan = setItems(PLAN, 0, (items) => [...items, unknown]);
    const result = check({ plan });
    expect(findingOf(result, "unknown_exercise")).toMatchObject({
      class: "hard",
      scope: { session_id: "sess-S1" },
      data: { exercise_id: "zzz-unbekannt" },
    });
    expect(result.passes).toBe(false);
    const analysis = check({ plan, scaffold: null, profile: null });
    expect(codes(analysis)).toEqual(["unknown_exercise"]);
    expect(analysis.findings[0]?.class).toBe("hard");
  });

  test("unknown_exercise: an own exercise of the account is known", () => {
    const own: Item = {
      ...itemOf("plank"),
      plan_item_id: "own",
      exercise_id: "own-meine-uebung",
      traits: {
        ...traitsOf(CATALOG[0]!),
        exercise_id: "own-meine-uebung",
        derived: true,
      },
      catalog: {
        known: true,
        kind: "strength",
        level: null,
        needs: [],
        execution_mode: null,
      },
    };
    const result = check({
      plan: setItems(PLAN, 0, (items) => [...items, own]),
    });
    expect(codes(result)).not.toContain("unknown_exercise");
  });

  test("unknown_sets: a position without sets is a hint; with sets none", () => {
    const plan = editItem(PLAN, (i) => i.role === "accessory", { sets: null });
    expect(findingOf(check({ plan }), "unknown_sets")?.class).toBe("hint");
    expect(codes(check())).not.toContain("unknown_sets");
  });

  test("unknown_muscle: a known exercise without primary muscles is a hint", () => {
    const plan = editItem(PLAN, (i) => i.role === "accessory", {
      primary_muscles: [],
    });
    expect(findingOf(check({ plan }), "unknown_muscle")?.class).toBe("hint");
    expect(codes(check())).not.toContain("unknown_muscle");
  });
});

describe("session names (numberedNames, plan-quality.test.ts:344–364 as v2)", () => {
  const named = (names: string[]): PlanUnderCheck => ({
    ...PLAN,
    sessions: names.map((name, index) => ({
      ...(PLAN.sessions[index % PLAN.sessions.length] as Session),
      session_id: `n-${index}`,
      session_name: name,
    })),
  });

  test("flags names that differ only by a letter or a number", () => {
    for (const names of [
      ["Ganzkörper A", "Ganzkörper B", "Ganzkörper C"],
      ["Tag 1", "Tag 2"],
      ["Push I", "Push II"],
      ["Oberkörper", "Oberkörper 2"],
      ["Training 1", "Training 2"],
    ]) {
      expect(numberedNames(names).length, names.join()).toBeGreaterThan(0);
      const result = check({ plan: named(names) });
      expect(
        findingOf(result, "session_names_numbered")?.class,
        names.join(),
      ).toBe("hint");
    }
  });

  test("accepts names that say what the session is", () => {
    for (const names of [
      ["Beinfokus", "Rückenfokus", "Brustfokus"],
      ["Oberkörper", "Beine"],
      ["Oberkörper", "Unterkörper"],
      ["Bankdrücken & Rücken", "Kniebeugen & Beine"],
      // One session with a letter is no numbering.
      ["Ganzkörper A"],
      // A word that merely ends in such a letter is a word.
      ["Beine", "Bein"],
    ]) {
      expect(numberedNames(names), names.join()).toEqual([]);
      expect(codes(check({ plan: named(names) })), names.join()).not.toContain(
        "session_names_numbered",
      );
    }
  });

  test("the marker is only a–h, 1–99 and I–V (C3 8.2)", () => {
    expect(numberedNames(["Tag Eins", "Tag Zwei"])).toEqual([]);
    expect(numberedNames(["Push X", "Push Y"])).toEqual([]);
    expect(numberedNames(["Tag 100", "Tag 101"])).toEqual([]);
    expect(
      numberedNames(["Upper Body Workout 2", "Upper Body Workout 3"]),
    ).toHaveLength(2);
  });
});

describe("profile choices", () => {
  test("avoided_exercise: a planned exercise from the avoided list blocks", () => {
    const id = PLAN.sessions[0]!.items[0]!.exercise_id;
    const result = check({
      profile: { ...PROFILE, avoided_exercise_ids: [id] },
    });
    expect(findingOf(result, "avoided_exercise")).toMatchObject({
      class: "hard",
      data: { exercise_id: id },
    });
  });

  test("avoided_exercise: another exercise of the same family is fine", () => {
    const item = PLAN.sessions[0]!.items[0]!;
    const family = CATALOG.find(
      (e) => e.exercise_id === item.exercise_id,
    )!.family_key;
    const sibling = CATALOG.find(
      (e) => e.family_key === family && e.exercise_id !== item.exercise_id,
    )!;
    const result = check({
      profile: { ...PROFILE, avoided_exercise_ids: [sibling.exercise_id] },
    });
    expect(codes(result)).not.toContain("avoided_exercise");
  });

  const HOME = p0({ environment: "home", equipment: [], days_per_week: 3 });
  const HOME_SCAFFOLD = scaffoldOf(HOME);
  const HOME_PLAN = planOf(HOME_SCAFFOLD);
  const squatSession = HOME_PLAN.sessions.findIndex((s) =>
    s.items.some((i) => i.traits?.pattern === "squat"),
  );
  const withSquat = (id: string, plan = HOME_PLAN) =>
    setItems(plan, squatSession, (items) =>
      items.map((i) => (i.traits?.pattern === "squat" ? swap(i, id) : i)),
    );

  test("equipment_impossible (B29): barbell back squat at home without equipment blocks", () => {
    const result = check({
      plan: withSquat("squat"),
      scaffold: HOME_SCAFFOLD,
      profile: HOME,
    });
    expect(findingOf(result, "equipment_impossible")?.class).toBe("hard");
    expect(codes(result)).not.toContain("equipment_missing");
  });

  test("equipment_impossible: bodyweight squat at home is fine", () => {
    const result = check({
      plan: withSquat("bodyweight-squat"),
      scaffold: HOME_SCAFFOLD,
      profile: HOME,
    });
    expect(codes(result)).not.toContain("equipment_impossible");
  });

  test("equipment: mixed with a gym day allows the barbell on that day", () => {
    const weekday = HOME_PLAN.sessions[squatSession]!.weekday!;
    const mixed = p0({
      environment: "mixed",
      equipment: [],
      days_per_week: 3,
      place_by_weekday: { [weekday]: "gym" },
    });
    const onGymDay = check({
      plan: withSquat("squat"),
      scaffold: HOME_SCAFFOLD,
      profile: mixed,
    });
    expect(codes(onGymDay)).not.toContain("equipment_impossible");
    expect(codes(onGymDay)).not.toContain("equipment_missing");
  });

  test("equipment (OR-65 F2): mixed with an unknown place plans with the smallest common set; a lack is hard without a gym day", () => {
    const mixed = p0({
      environment: "mixed",
      equipment: [],
      days_per_week: 3,
      place_by_weekday: null,
    });
    const result = check({
      plan: withSquat("squat"),
      scaffold: HOME_SCAFFOLD,
      profile: mixed,
    });
    expect(findingOf(result, "equipment_impossible")?.class).toBe("hard");
    expect(codes(result)).not.toContain("equipment_missing");
    // The smallest common set is the home set: bodyweight is fine there.
    expect(
      codes(
        check({
          plan: withSquat("bodyweight-squat"),
          scaffold: HOME_SCAFFOLD,
          profile: mixed,
        }),
      ),
    ).not.toContain("equipment_impossible");
    // An empty weekday map is no gym day either.
    expect(
      codes(
        check({
          plan: withSquat("squat"),
          scaffold: HOME_SCAFFOLD,
          profile: { ...mixed, place_by_weekday: {} },
        }),
      ),
    ).toContain("equipment_impossible");
  });

  test("equipment (A-8, OR-65 F2 as written): an unknown place with a gym day elsewhere is hard as well; a known home day is hard", () => {
    const weekday = HOME_PLAN.sessions[squatSession]!.weekday!;
    const other = (weekday % 7) + 1;
    expect(other).not.toBe(weekday);
    const places = (map: Record<number, string>) =>
      map as unknown as PlannerProfile["place_by_weekday"];
    const mixed = p0({
      environment: "mixed",
      equipment: [],
      days_per_week: 3,
      place_by_weekday: places({ [other]: "gym" }),
    });
    const unknownPlace = check({
      plan: withSquat("squat"),
      scaffold: HOME_SCAFFOLD,
      profile: mixed,
    });
    expect(findingOf(unknownPlace, "equipment_impossible")?.class).toBe("hard");
    expect(codes(unknownPlace)).not.toContain("equipment_missing");
    // The same session without weekday: still hard (no lever).
    const loose = check({
      plan: edit(withSquat("squat"), squatSession, (s) => ({
        ...s,
        weekday: null,
      })),
      scaffold: HOME_SCAFFOLD,
      profile: mixed,
    });
    expect(findingOf(loose, "equipment_impossible")?.class).toBe("hard");
    const homeDay = check({
      plan: withSquat("squat"),
      scaffold: HOME_SCAFFOLD,
      profile: {
        ...mixed,
        place_by_weekday: places({ [weekday]: "home", [other]: "gym" }),
      },
    });
    expect(findingOf(homeDay, "equipment_impossible")?.class).toBe("hard");
    expect(codes(homeDay)).not.toContain("equipment_missing");
  });

  test("preferred_not_placed: a favourite missing from the plan is a hint; a placed one is not", () => {
    const placed = PLAN.sessions[0]!.items[0]!.exercise_id;
    const absent = CATALOG.find(
      (e) =>
        !PLAN.sessions.some((s) =>
          s.items.some((i) => i.exercise_id === e.exercise_id),
        ),
    )!.exercise_id;
    const hit = check({
      profile: { ...PROFILE, preferred_exercise_ids: [absent] },
    });
    expect(findingOf(hit, "preferred_not_placed")).toMatchObject({
      class: "hint",
      data: { exercise_id: absent },
    });
    expect(
      codes(
        check({ profile: { ...PROFILE, preferred_exercise_ids: [placed] } }),
      ),
    ).not.toContain("preferred_not_placed");
  });
});

describe("protected areas (B14, B14b, E3-10, G-17)", () => {
  const KNEE = { ...PROFILE, protect_areas: ["knee" as const] };
  const KNEE_SCAFFOLD = scaffoldOf(KNEE);
  const KNEE_PLAN = planOf(KNEE_SCAFFOLD);
  const add = (id: string, over: Partial<Item> = {}) =>
    setItems(KNEE_PLAN, 0, (items) => [...items, itemOf(id, over)]);

  test("B14: the planner's plan with protected knees has no area finding", () => {
    const b14 = B_CASES.find((c) => c.id === "B14")!.profile;
    const scaffold = scaffoldOf(b14);
    const result = check({ plan: planOf(scaffold), scaffold, profile: b14 });
    expect(codes(result).filter((c) => c.startsWith("protect_area"))).toEqual(
      [],
    );
  });

  test("protect_area_high_load: a reviewed high knee load blocks (overridable)", () => {
    expect(traitRowOf("squat")?.area_load.knee).toEqual({
      level: "high",
      reviewed: true,
    });
    const result = check({
      plan: add("squat"),
      scaffold: KNEE_SCAFFOLD,
      profile: KNEE,
    });
    expect(findingOf(result, "protect_area_high_load")).toMatchObject({
      class: "overridable",
      scope: { session_id: "sess-S1" },
      data: { exercise_id: "squat", area: "knee" },
    });
    expect(result.passes).toBe(false);
    expect(
      codes(check({ plan: add("squat"), scaffold: KNEE_SCAFFOLD })),
    ).not.toContain("protect_area_high_load");
  });

  test("protect_area_high_load: an override with the full scope lifts it", () => {
    const scope = { session_id: "sess-S1" };
    const override: Override = {
      code: "protect_area_high_load",
      scope,
      // B-15: the one position it is given for.
      value: 1,
      user_wording: "Ich will die Kniebeuge behalten.",
      drawback_de: drawbackOf("protect_area_high_load", scope),
      created_at: "2026-12-01T10:00:00.000Z",
      plan_version: "pv-1",
    };
    const result = check({
      plan: add("squat", { target_rir: 3, reps_min: 10, reps_max: 12 }),
      scaffold: KNEE_SCAFFOLD,
      profile: KNEE,
      overrides: [override],
    });
    expect(findingOf(result, "protect_area_high_load")?.status).toBe(
      "overridden_pending",
    );
    expect(result.unused_overrides).toEqual([]);
    expect(result.passes).toBe(true);
  });

  test("protect_area_high_load_unreviewed: an unreviewed high load is only a hint", () => {
    expect(traitRowOf("smith-squat")?.area_load.knee).toEqual({
      level: "high",
      reviewed: false,
    });
    const result = check({
      plan: add("smith-squat"),
      scaffold: KNEE_SCAFFOLD,
      profile: KNEE,
    });
    expect(findingOf(result, "protect_area_high_load_unreviewed")?.class).toBe(
      "hint",
    );
    expect(codes(result)).not.toContain("protect_area_high_load");
    expect(result.passes).toBe(true);
  });

  test("protect_area_medium_intensity: medium with RIR 2 or below eight reps is a hint; RIR 3 and eight reps not", () => {
    expect(traitRowOf("leg-press")?.area_load.knee?.level).toBe("medium");
    for (const over of [
      { role: "secondary" as const, target_rir: 2, reps_min: 8, reps_max: 12 },
      { role: "secondary" as const, target_rir: 3, reps_min: 6, reps_max: 10 },
    ])
      expect(
        findingOf(
          check({
            plan: add("leg-press", over),
            scaffold: KNEE_SCAFFOLD,
            profile: KNEE,
          }),
          "protect_area_medium_intensity",
        )?.class,
      ).toBe("hint");
    const ok = check({
      plan: add("leg-press", {
        role: "secondary",
        target_rir: 3,
        reps_min: 8,
        reps_max: 12,
      }),
      scaffold: KNEE_SCAFFOLD,
      profile: KNEE,
    });
    expect(codes(ok)).not.toContain("protect_area_medium_intensity");
  });

  test("B14b: protected ankle blocks a reviewed high ankle load only", () => {
    const b14b = B_CASES.find((c) => c.id === "B14b")!.profile;
    const scaffold = scaffoldOf(b14b);
    const plan = planOf(scaffold);
    expect(
      codes(check({ plan, scaffold, profile: b14b })).filter((c) =>
        c.startsWith("protect_area_high"),
      ),
    ).toEqual([]);
    const ankleHigh = CATALOG.find(
      (e) => traitRowOf(e.exercise_id)?.area_load.ankle?.level === "high",
    );
    expect(ankleHigh).toBeDefined();
    const reviewed =
      traitRowOf(ankleHigh!.exercise_id)?.area_load.ankle?.reviewed === true;
    const result = check({
      plan: setItems(plan, 0, (items) => [
        ...items,
        itemOf(ankleHigh!.exercise_id),
      ]),
      scaffold,
      profile: b14b,
    });
    expect(codes(result)).toContain(
      reviewed ? "protect_area_high_load" : "protect_area_high_load_unreviewed",
    );
  });
});

describe("slots and weekly patterns", () => {
  const lower = indexOfTemplate(SCAFFOLD, "lower_heavy");

  test("main_slot_unfilled: the lower body day without a squat on its main slot gives a hint", () => {
    const plan = setItems(PLAN, lower, (items) =>
      items.filter((i) => !isMain(i)),
    );
    const result = check({ plan });
    expect(findingOf(result, "main_slot_unfilled")).toMatchObject({
      class: "hint",
      scope: { session_id: PLAN.sessions[lower]!.session_id },
      data: { role: "main" },
    });
  });

  test("main_slot_unfilled: leg press (pattern squat) on the main slot is fine", () => {
    expect(traitRowOf("leg-press")?.pattern).toBe("squat");
    const plan = setItems(PLAN, lower, (items) =>
      items.map((i) => (isMain(i) ? swap(i, "leg-press") : i)),
    );
    expect(codes(check({ plan }))).not.toContain("main_slot_unfilled");
  });

  test("main_slot_unfilled: every squat avoided and no substitute gives only pattern_uncovered", () => {
    const squats = CATALOG.filter(
      (e) => traitRowOf(e.exercise_id)?.pattern === "squat",
    ).map((e) => e.exercise_id);
    const profile = { ...PROFILE, avoided_exercise_ids: squats };
    // Squats out; a slot that also takes a hip extension gets one (E5 1.5).
    const plan: PlanUnderCheck = {
      ...PLAN,
      sessions: PLAN.sessions.map((s, index) => {
        const slots = SCAFFOLD.template.sessions[index]!.slots;
        return {
          ...s,
          items: s.items
            .map((i) => {
              if (i.traits?.pattern !== "squat") return i;
              const slot = slots.find((x) => x.slot_id === i.slot_id);
              return slot?.filter.patterns.includes("hip_extension")
                ? swap(i, "hip-thrust")
                : { ...i, exercise_id: "removed" };
            })
            .filter((i) => i.exercise_id !== "removed"),
        };
      }),
    };
    const result = check({ plan, profile });
    expect(codes(result)).not.toContain("main_slot_unfilled");
    expect(codes(result)).not.toContain("pattern_week_missing");
    expect(findingOf(result, "pattern_uncovered")).toMatchObject({
      class: "hint",
      data: { patterns: "squat" },
    });
    // Without the avoided list the empty main slot has a candidate: block.
    expect(codes(check({ plan }))).toContain("main_slot_unfilled");
  });

  test("pattern_week_missing: three or more strength days without any pull_vertical give a hint", () => {
    expect(PLAN.sessions.length).toBeGreaterThanOrEqual(3);
    const result = check({ plan: without(PLAN, "pull_vertical") });
    expect(findingOf(result, "pattern_week_missing")).toMatchObject({
      class: "hint",
      scope: {},
      data: { patterns: "pull_vertical" },
    });
  });

  test("RK-1 pattern_week_missing: a hint, never blocking, takes no override", () => {
    const plan = without(PLAN, "pull_vertical");
    const open = check({ plan });
    const f = findingOf(open, "pattern_week_missing");
    expect(f?.class).toBe("hint");
    expect(f?.drawback_de).toBeNull();
    expect(open.passes).toBe(true);
    const forged: Override = {
      code: "pattern_week_missing",
      scope: {},
      user_wording: "Ich will keine Klimmzüge.",
      drawback_de: "x",
      created_at: "2026-12-05T10:00:00.000Z",
      plan_version: "pv-1",
    };
    const stored = check({ plan, overrides: [forged] });
    expect(findingOf(stored, "pattern_week_missing")?.status).toBe("open");
    expect(stored.unused_overrides).toEqual([0]);
  });

  test("RK-1 no_compound: a hint with the session, never blocking, takes no override", () => {
    const only = setItems(PLAN, indexOfTemplate(SCAFFOLD, "upper"), () =>
      ["dumbbell-curl", "leg-extension"].map((id, n) =>
        itemOf(id, { plan_item_id: `i${n}`, exercise_order: n + 1 }),
      ),
    );
    const f = findingOf(check({ plan: only }), "no_compound");
    expect(f?.class).toBe("hint");
    expect(f?.scope).toEqual({ session_id: expect.any(String) });
    expect(check({ plan: only }).passes).toBe(true);
    const forged: Override = {
      code: "no_compound",
      scope: f!.scope,
      user_wording: "Heute nur Isolationsübungen.",
      drawback_de: "x",
      created_at: "2026-12-05T10:00:00.000Z",
      plan_version: "pv-1",
    };
    const stored = check({ plan: only, overrides: [forged] });
    expect(findingOf(stored, "no_compound")?.status).toBe("open");
    expect(stored.unused_overrides).toEqual([0]);
  });

  test("pattern_week_missing: two strength days, day A pull_horizontal, day B pull_vertical is fine", () => {
    const two = p0({ days_per_week: 2 });
    const scaffold = scaffoldOf(two);
    const plan = planOf(scaffold);
    expect(plan.sessions).toHaveLength(2);
    const pulls = plan.sessions.map((s) =>
      s.items.filter((i) => i.traits?.pattern.startsWith("pull_")),
    );
    expect(pulls.every((p) => p.length > 0)).toBe(true);
    expect(codes(check({ plan, scaffold, profile: two }))).not.toContain(
      "pattern_week_missing",
    );
    // Two days need one pull plane only.
    const onlyHorizontal = without(plan, "pull_vertical");
    expect(
      codes(check({ plan: onlyHorizontal, scaffold, profile: two })),
    ).not.toContain("pattern_week_missing");
  });

  test("pattern_week_missing: the squat duty counts too; the supplementary runner session does not count", () => {
    expect(
      findingOf(check({ plan: without(PLAN, "squat") }), "pattern_week_missing")
        ?.data.patterns,
    ).toBe("squat");
    const b08 = B_CASES.find((c) => c.id === "B08")!.profile;
    const scaffold = scaffoldOf(b08);
    const plan = planOf(scaffold);
    const runner = indexOfTemplate(scaffold, "runner_strength");
    expect(runner).toBeGreaterThanOrEqual(0);
    expect(codes(check({ plan, scaffold, profile: b08 }))).not.toContain(
      "pattern_week_missing",
    );
    // A squat only in the runner session does not cover the duty (G-12).
    const moved = setItems(without(plan, "squat"), runner, (items) => [
      ...items,
      itemOf("goblet-squat", { plan_item_id: "runner-squat" }),
    ]);
    const result = check({ plan: moved, scaffold, profile: b08 });
    // The duty stays open: as a missing pattern, or, where the profile's
    // places hold no substitute, as pattern_uncovered (both hints).
    const open =
      findingOf(result, "pattern_week_missing") ??
      findingOf(result, "pattern_uncovered");
    expect(open?.class).toBe("hint");
    expect(String(open?.data.patterns)).toContain("squat");
  });

  test("pattern_uncovered (B29): bodyweight at home without a bar is a hint, not a block", () => {
    const b29 = B_CASES.find((c) => c.id === "B29")!.profile;
    const scaffold = scaffoldOf(b29);
    const result = check({ plan: planOf(scaffold), scaffold, profile: b29 });
    const hint = result.findings.find(
      (f) => f.code === "pattern_uncovered" && f.scope.session_id === undefined,
    );
    expect(hint).toMatchObject({
      class: "hint",
      data: { suggest: "band_or_bar" },
    });
    expect(String(hint?.data.patterns)).toContain("pull_vertical");
    expect(codes(result)).not.toContain("pattern_week_missing");
    expect(codes(result)).not.toContain("main_slot_unfilled");
    // With a pull-up bar there is a substitute: missing pull_vertical blocks.
    const bar = { ...b29, equipment: ["pull_up_bar"] };
    const barScaffold = scaffoldOf(bar);
    const barPlan = planOf(barScaffold);
    expect(
      codes(check({ plan: barPlan, scaffold: barScaffold, profile: bar })),
    ).not.toContain("pattern_week_missing");
    const withBar = check({
      plan: without(barPlan, "pull_vertical"),
      scaffold: barScaffold,
      profile: bar,
    });
    expect(findingOf(withBar, "pattern_week_missing")?.data.patterns).toContain(
      "pull_vertical",
    );
  });

  test("pattern_uncovered: not for the gym plan", () => {
    expect(codes(check())).not.toContain("pattern_uncovered");
  });

  test("week_pattern_soft: three or more days without push_vertical is a hint; with it none", () => {
    const result = check({ plan: without(PLAN, "push_vertical") });
    expect(findingOf(result, "week_pattern_soft")).toMatchObject({
      class: "hint",
      data: { patterns: "push_vertical" },
    });
    expect(codes(result)).not.toContain("pattern_week_missing");
    expect(codes(check())).not.toContain("week_pattern_soft");
  });
});

describe("session structure", () => {
  const upper = indexOfTemplate(SCAFFOLD, "upper");
  const lower = indexOfTemplate(SCAFFOLD, "lower_heavy");

  test("no_compound: a session of isolation only gives a hint; one compound is enough", () => {
    const iso = ["dumbbell-curl", "leg-extension"];
    expect(iso.every((id) => itemOf(id).traits?.compound === false)).toBe(true);
    const only = setItems(PLAN, upper, () =>
      iso.map((id, n) =>
        itemOf(id, { plan_item_id: `i${n}`, exercise_order: n + 1 }),
      ),
    );
    expect(findingOf(check({ plan: only }), "no_compound")?.class).toBe("hint");
    const one = setItems(only, upper, (items) => [
      ...items,
      itemOf("squat", { plan_item_id: "c", exercise_order: 3 }),
    ]);
    expect(codes(check({ plan: one }))).not.toContain("no_compound");
  });

  test("no_compound: the easy bridge is enough for someone new, not for others", () => {
    const found = (strength_last_training: "never" | "current") => {
      const profile = p0({
        age_years: 30,
        strength_level: "beginner",
        strength_last_training,
      });
      const scaffold = scaffoldOf(profile);
      const plan = setItems(planOf(scaffold), 0, () =>
        ["glute-bridge", "calf-raise"].map((id, n) =>
          itemOf(id, { plan_item_id: `i${n}`, exercise_order: n + 1 }),
        ),
      );
      return codes(check({ plan, scaffold, profile }));
    };
    expect(found("never")).not.toContain("no_compound");
    expect(found("current")).toContain("no_compound");
  });

  test("no_compound: the supplementary runner session has no compound duty (G-12)", () => {
    const b08 = B_CASES.find((c) => c.id === "B08")!.profile;
    const scaffold = scaffoldOf(b08);
    const runner = indexOfTemplate(scaffold, "runner_strength");
    const plan = setItems(planOf(scaffold), runner, () => [
      itemOf("leg-extension", { plan_item_id: "r1", exercise_order: 1 }),
      itemOf("plank", {
        plan_item_id: "r2",
        exercise_order: 2,
        reps_min: null,
        reps_max: null,
        target_seconds: 30,
        target_rir: null,
      }),
    ]);
    const result = check({ plan, scaffold, profile: b08 });
    expect(codes(result)).not.toContain("no_compound");
    expect(codes(result)).not.toContain("compound_lt_isolation");
  });

  test("compound_lt_isolation: more isolation than compounds is a hint; not in fb_light", () => {
    const mix = (plan: PlanUnderCheck, index: number) =>
      setItems(plan, index, () => [
        itemOf("squat", { role: "main", exercise_order: 1, plan_item_id: "a" }),
        itemOf("dumbbell-curl", { exercise_order: 2, plan_item_id: "b" }),
        itemOf("leg-extension", { exercise_order: 3, plan_item_id: "c" }),
      ]);
    const result = check({ plan: mix(PLAN, upper) });
    expect(findingOf(result, "compound_lt_isolation")).toMatchObject({
      class: "hint",
      data: { value: 1, isolation: 2 },
    });
    const b01 = B_CASES.find((c) => c.id === "B01")!.profile;
    const scaffold = scaffoldOf(b01);
    const light = indexOfTemplate(scaffold, "fb_light");
    expect(light).toBeGreaterThanOrEqual(0);
    const mixed = mix(planOf(scaffold), light);
    expect(
      check({ plan: mixed, scaffold, profile: b01 }).findings.filter(
        (f) =>
          f.code === "compound_lt_isolation" &&
          f.scope.session_id === mixed.sessions[light]!.session_id,
      ),
    ).toEqual([]);
    expect(codes(check())).not.toContain("compound_lt_isolation");
  });

  const moveMain = (plan: PlanUnderCheck, index: number, order: number) =>
    setItems(plan, index, (items) =>
      items.map((i) =>
        isMain(i)
          ? { ...i, exercise_order: order }
          : i.exercise_order <= order
            ? { ...i, exercise_order: i.exercise_order - 1 }
            : i,
      ),
    );

  test("main_not_first: the main lift on place three gives a hint", () => {
    const result = check({ plan: moveMain(PLAN, upper, 3) });
    expect(findingOf(result, "main_not_first")).toMatchObject({
      class: "hint",
      data: { position: 3 },
    });
  });

  test("main_not_first: second behind one jump is fine, second behind a normal lift is not", () => {
    const jumpFirst = setItems(PLAN, lower, (items) => [
      itemOf("box-jump", { plan_item_id: "jump", exercise_order: 0 }),
      ...items,
    ]);
    expect(codes(check({ plan: jumpFirst }))).not.toContain("main_not_first");
    const curlFirst = setItems(PLAN, lower, (items) => [
      itemOf("dumbbell-curl", { plan_item_id: "curl", exercise_order: 0 }),
      ...items,
    ]);
    expect(codes(check({ plan: curlFirst }))).toContain("main_not_first");
  });

  const superset = (plan: PlanUnderCheck, withPartner: boolean) =>
    setItems(plan, upper, (items) =>
      items.map((i, n) =>
        isMain(i) || (withPartner && n === 1) ? { ...i, superset_group: 1 } : i,
      ),
    );

  test("main_in_superset: the main lift of the strength goal in a superset gives a hint", () => {
    const strength = { ...PROFILE, primary_goal: "strength" as const };
    const result = check({ plan: superset(PLAN, true), profile: strength });
    expect(findingOf(result, "main_in_superset")?.class).toBe("hint");
    // A group of one is no superset.
    expect(
      codes(check({ plan: superset(PLAN, false), profile: strength })),
    ).not.toContain("main_in_superset");
  });

  test("main_in_superset: muscle gain may pair the main lift", () => {
    expect(codes(check({ plan: superset(PLAN, true) }))).not.toContain(
      "main_in_superset",
    );
  });

  test("leg_day_accessory: core on the heavy lower body day is a hint; on the upper body day not", () => {
    const plank = (index: number) =>
      setItems(PLAN, index, (items) => [
        ...items,
        itemOf("plank", {
          plan_item_id: "plank",
          reps_min: null,
          reps_max: null,
          target_seconds: 30,
          target_rir: null,
        }),
      ]);
    expect(
      findingOf(check({ plan: plank(lower) }), "leg_day_accessory"),
    ).toMatchObject({
      class: "hint",
      data: { kind: "core" },
    });
    expect(codes(check({ plan: plank(upper) }))).not.toContain(
      "leg_day_accessory",
    );
  });

  test("warmup_sets_skipped_heavy_main: a heavy main lift on a slot without warm-up sets is a hint", () => {
    const mainItem = PLAN.sessions[lower]!.items.find(isMain)!;
    const scaffold = structuredClone(SCAFFOLD);
    const slot = scaffold.template.sessions
      .flatMap((s) => s.slots)
      .find((s) => s.slot_id === mainItem.slot_id)!;
    expect(slot.warmup_sets).toBeGreaterThan(0);
    slot.warmup_sets = 0;
    const heavy = editItem(
      PLAN,
      (i) => i.plan_item_id === mainItem.plan_item_id,
      {
        reps_min: 4,
        reps_max: 6,
      },
    );
    expect(
      findingOf(
        check({ plan: heavy, scaffold }),
        "warmup_sets_skipped_heavy_main",
      )?.class,
    ).toBe("hint");
    // Lighter main lift or a slot with warm-up sets: no hint.
    const light = editItem(
      PLAN,
      (i) => i.plan_item_id === mainItem.plan_item_id,
      {
        reps_min: 8,
        reps_max: 12,
      },
    );
    expect(codes(check({ plan: light, scaffold }))).not.toContain(
      "warmup_sets_skipped_heavy_main",
    );
    expect(codes(check({ plan: heavy }))).not.toContain(
      "warmup_sets_skipped_heavy_main",
    );
  });
});

describe("dose per position", () => {
  const accessory = (i: Item) => i.role === "accessory" && !isHoldItem(i);
  const isHoldItem = (i: Item) => i.traits?.measure === "seconds";

  test("rep_range_missing: missing or inverted bounds block; a hold has no reps", () => {
    for (const over of [
      { reps_min: null },
      { reps_max: null },
      { reps_min: 12, reps_max: 8 },
      { reps_min: 0, reps_max: 8 },
    ])
      expect(
        findingOf(
          check({ plan: editItem(PLAN, accessory, over) }),
          "rep_range_missing",
        )?.class,
        JSON.stringify(over),
      ).toBe("hard");
    const hold = setItems(PLAN, 0, (items) => [
      ...items,
      itemOf("plank", {
        plan_item_id: "hold",
        reps_min: null,
        reps_max: null,
        target_seconds: 30,
        target_rir: null,
      }),
    ]);
    expect(codes(check({ plan: hold }))).not.toContain("rep_range_missing");
  });

  test("wide_rep_range: width outside two to five (weighted) or four to ten (bodyweight) is a hint", () => {
    const weighted = (min: number, max: number) =>
      setItems(PLAN, 0, (items) => [
        ...items,
        itemOf("dumbbell-curl", {
          plan_item_id: "w",
          reps_min: min,
          reps_max: max,
        }),
      ]);
    expect(
      findingOf(check({ plan: weighted(6, 15) }), "wide_rep_range"),
    ).toMatchObject({
      class: "hint",
      data: { value: 9 },
    });
    expect(codes(check({ plan: weighted(8, 9) }))).toContain("wide_rep_range");
    expect(codes(check({ plan: weighted(8, 12) }))).not.toContain(
      "wide_rep_range",
    );
    const bodyweight = (min: number, max: number) =>
      setItems(PLAN, 0, (items) => [
        ...items,
        itemOf("bodyweight-squat", {
          plan_item_id: "b",
          reps_min: min,
          reps_max: max,
        }),
      ]);
    expect(codes(check({ plan: bodyweight(10, 20) }))).not.toContain(
      "wide_rep_range",
    );
    expect(codes(check({ plan: bodyweight(8, 10) }))).toContain(
      "wide_rep_range",
    );
  });

  test("rep_range_extreme: weighted below three or above twenty reps is a hint; bodyweight not", () => {
    const weighted = (min: number, max: number) =>
      setItems(PLAN, 0, (items) => [
        ...items,
        itemOf("dumbbell-curl", {
          plan_item_id: "w",
          reps_min: min,
          reps_max: max,
        }),
      ]);
    expect(
      findingOf(check({ plan: weighted(1, 3) }), "rep_range_extreme")?.class,
    ).toBe("hint");
    expect(codes(check({ plan: weighted(18, 22) }))).toContain(
      "rep_range_extreme",
    );
    expect(codes(check({ plan: weighted(3, 6) }))).not.toContain(
      "rep_range_extreme",
    );
    const bodyweight = setItems(PLAN, 0, (items) => [
      ...items,
      itemOf("bodyweight-squat", {
        plan_item_id: "b",
        reps_min: 15,
        reps_max: 25,
      }),
    ]);
    expect(codes(check({ plan: bodyweight }))).not.toContain(
      "rep_range_extreme",
    );
  });

  test("rest_below_60: under a minute is a hint; a minute is not", () => {
    expect(
      findingOf(
        check({ plan: editItem(PLAN, accessory, { rest_seconds: 45 }) }),
        "rest_below_60",
      ),
    ).toMatchObject({ class: "hint", data: { value: 45 } });
    expect(
      codes(check({ plan: editItem(PLAN, accessory, { rest_seconds: 60 }) })),
    ).not.toContain("rest_below_60");
  });

  test("rir_zero_main_lift: RIR 0 on the main lift gives a hint; RIR 1 not; RIR 0 on other isolation not", () => {
    const zero = editItem(PLAN, isMain, { target_rir: 0 });
    const result = check({ plan: zero });
    const f = findingOf(result, "rir_zero_main_lift");
    expect(f).toMatchObject({ class: "hint", status: "open" });
    expect(Object.keys(f!.scope)).toEqual(["session_id"]);
    expect(
      codes(check({ plan: editItem(PLAN, isMain, { target_rir: 1 }) })),
    ).not.toContain("rir_zero_main_lift");
    const iso = setItems(PLAN, 0, (items) => [
      ...items,
      itemOf("dumbbell-curl", { plan_item_id: "c", target_rir: 0 }),
    ]);
    expect(codes(check({ plan: iso }))).not.toContain("rir_zero_main_lift");
  });

  test("rir_zero_main_lift: a high-damage leg exercise with RIR 0 blocks", () => {
    expect(traitRowOf("squat")?.leg_damage).toBe("high");
    const plan = setItems(PLAN, 0, (items) => [
      ...items,
      itemOf("squat", { plan_item_id: "s", role: "secondary", target_rir: 0 }),
    ]);
    expect(codes(check({ plan }))).toContain("rir_zero_main_lift");
  });

  test("rir_zero_main_lift: a hint never blocks, whatever is stored", () => {
    const zero = editItem(PLAN, isMain, { target_rir: 0 });
    const session_id = check({ plan: zero }).findings.find(
      (f) => f.code === "rir_zero_main_lift",
    )!.scope.session_id!;
    expect(check({ plan: zero }).passes).toBe(true);
    const result = check({
      plan: zero,
      overrides: [
        {
          code: "rir_zero_main_lift",
          scope: { session_id },
          value: 1,
          user_wording: "Ich gehe bewusst bis zum Versagen.",
          drawback_de: "x",
          created_at: "2026-12-01T10:00:00.000Z",
          plan_version: "pv-1",
        },
      ],
    });
    expect(findingOf(result, "rir_zero_main_lift")?.status).toBe("open");
    expect(result.unused_overrides).toEqual([0]);
  });

  const BEGINNER = { ...PROFILE, strength_level: "beginner" as const };
  const BEGINNER_SCAFFOLD = scaffoldOf(BEGINNER);
  const BEGINNER_PLAN = planOf(BEGINNER_SCAFFOLD);
  const asBeginner = (plan: PlanUnderCheck) =>
    check({ plan, scaffold: BEGINNER_SCAFFOLD, profile: BEGINNER });

  test("top_backoff_beginner: a beginner with a top set gets a hint; intermediate not", () => {
    const top = editItem(BEGINNER_PLAN, isMain, { set_scheme: "top_backoff" });
    expect(findingOf(asBeginner(top), "top_backoff_beginner")).toMatchObject({
      class: "hint",
      scope: { session_id: expect.any(String) },
    });
    expect(codes(asBeginner(BEGINNER_PLAN))).not.toContain(
      "top_backoff_beginner",
    );
    const intermediate = editItem(PLAN, isMain, { set_scheme: "top_backoff" });
    expect(codes(check({ plan: intermediate }))).not.toContain(
      "top_backoff_beginner",
    );
  });

  test("plyometric_beginner (B01): box jumps for a beginner give a hint; intermediate not", () => {
    expect(itemOf("box-jump").catalog.kind).toBe("plyometric");
    const jumps = (plan: PlanUnderCheck) =>
      setItems(plan, 0, (items) => [
        itemOf("box-jump", { plan_item_id: "jump", exercise_order: 0 }),
        ...items,
      ]);
    expect(
      findingOf(asBeginner(jumps(BEGINNER_PLAN)), "plyometric_beginner")?.class,
    ).toBe("hint");
    expect(codes(check({ plan: jumps(PLAN) }))).not.toContain(
      "plyometric_beginner",
    );
    expect(codes(asBeginner(BEGINNER_PLAN))).not.toContain(
      "plyometric_beginner",
    );
  });
});

/** An own exercise of the account: derived traits, `compound: false` whether the mechanic is isolation or unknown. */
function ownItem(id: string, over: Partial<Item> = {}): Item {
  const base = itemOf("dumbbell-curl");
  return {
    ...base,
    plan_item_id: id,
    exercise_id: `own-${id}`,
    traits: { ...base.traits!, exercise_id: `own-${id}`, derived: true },
    ...over,
  };
}

/** A catalog isolation exercise with jump contacts, for the `traits.plyo` checks. */
function jumpingCurl(): Item {
  const base = itemOf("dumbbell-curl");
  return {
    ...base,
    plan_item_id: "jc",
    traits: {
      ...base.traits!,
      plyo: { contact_class: "low", contacts_per_rep: 1 },
    } as Item["traits"],
  };
}

describe("OR-65 F3: an unknown mechanic is neither isolation nor compound", () => {
  const upper = indexOfTemplate(SCAFFOLD, "upper");

  test("a session of own exercises only has no no_compound and no compound_lt_isolation", () => {
    const plan = setItems(PLAN, upper, () => [
      ownItem("a", { exercise_order: 1 }),
      ownItem("b", { exercise_order: 2 }),
      ownItem("c", { exercise_order: 3 }),
    ]);
    const result = check({ plan });
    expect(codes(result)).not.toContain("no_compound");
    expect(codes(result)).not.toContain("compound_lt_isolation");
  });

  test("own exercises do not tip the balance: one compound against two own ones is fine", () => {
    const plan = setItems(PLAN, upper, () => [
      itemOf("squat", { role: "main", exercise_order: 1, plan_item_id: "m" }),
      ownItem("a", { exercise_order: 2 }),
      ownItem("b", { exercise_order: 3 }),
    ]);
    expect(codes(check({ plan }))).not.toContain("compound_lt_isolation");
  });

  test("an own exercise next to a catalog isolation does not make it a pure isolation session", () => {
    const plan = setItems(PLAN, upper, () => [
      itemOf("dumbbell-curl", { plan_item_id: "i", exercise_order: 1 }),
      ownItem("a", { exercise_order: 2 }),
    ]);
    expect(codes(check({ plan }))).not.toContain("no_compound");
  });

  test("a catalog isolation (mechanic isolation) still counts: pure isolation and more isolation than compounds hint", () => {
    const pure = setItems(PLAN, upper, () => [
      itemOf("dumbbell-curl", { plan_item_id: "i", exercise_order: 1 }),
      itemOf("leg-extension", { plan_item_id: "j", exercise_order: 2 }),
    ]);
    expect(findingOf(check({ plan: pure }), "no_compound")?.class).toBe("hint");
    const more = setItems(PLAN, upper, () => [
      itemOf("squat", { role: "main", exercise_order: 1, plan_item_id: "m" }),
      itemOf("dumbbell-curl", { plan_item_id: "i", exercise_order: 2 }),
      itemOf("leg-extension", { plan_item_id: "j", exercise_order: 3 }),
    ]);
    expect(codes(check({ plan: more }))).toContain("compound_lt_isolation");
  });

  test("equal numbers of compounds and isolations is no finding", () => {
    for (const extra of [1, 2]) {
      const plan = setItems(PLAN, upper, () => [
        ...Array.from({ length: extra }, (_, n) =>
          itemOf("squat", {
            role: n === 0 ? "main" : "secondary",
            exercise_order: n + 1,
            plan_item_id: `c${n}`,
          }),
        ),
        ...Array.from({ length: extra }, (_, n) =>
          itemOf("dumbbell-curl", {
            exercise_order: extra + n + 1,
            plan_item_id: `i${n}`,
          }),
        ),
      ]);
      const result = check({ plan });
      expect(codes(result), String(extra)).not.toContain(
        "compound_lt_isolation",
      );
      expect(codes(result), String(extra)).not.toContain("no_compound");
    }
  });

  test("jump contacts make an exercise compound even when the pattern is not plyo", () => {
    const jumping = jumpingCurl();
    expect(jumping.traits!.pattern).not.toBe("plyo");
    const plan = setItems(PLAN, upper, () => [jumping]);
    expect(codes(check({ plan }))).not.toContain("no_compound");
  });
});

describe("OR-65 F4/F5: without a profile and boundaries", () => {
  const accessory = (i: Item) => i.role === "accessory";
  const lower = indexOfTemplate(SCAFFOLD, "lower_heavy");
  const jumps = (plan: PlanUnderCheck) =>
    setItems(plan, 0, (items) => [
      itemOf("box-jump", { plan_item_id: "jump", exercise_order: 0 }),
      ...items,
    ]);

  test("F4, A-14 (W3-09b): the scaffold's level comes first; without profile and scaffold the beginner rules fall away", () => {
    const plan = jumps(editItem(PLAN, isMain, { set_scheme: "top_backoff" }));
    // With the profile at beginner both fire (guards the scenario).
    const beginner = { ...PROFILE, strength_level: "beginner" as const };
    const beginnerScaffold = scaffoldOf(beginner);
    const withProfile = check({
      plan,
      scaffold: beginnerScaffold,
      profile: beginner,
    });
    expect(codes(withProfile)).toContain("top_backoff_beginner");
    expect(codes(withProfile)).toContain("plyometric_beginner");
    // A-14: the beginner scaffold blocks with profile = null as well.
    const noProfile = check({
      plan,
      scaffold: beginnerScaffold,
      profile: null,
    });
    expect(codes(noProfile)).toContain("top_backoff_beginner");
    expect(codes(noProfile)).toContain("plyometric_beginner");
    // An advanced scaffold or no scaffold at all (unknown level): none.
    for (const scaffold of [SCAFFOLD, null]) {
      const result = check({ plan, scaffold, profile: null });
      expect(codes(result)).not.toContain("top_backoff_beginner");
      expect(codes(result)).not.toContain("plyometric_beginner");
    }
    // A-14, U-b-37: without a scaffold, `last_training = never` is a beginner
    // (raw findings: the analysis mode shows only weighted hints).
    const raw = (profile: PlannerProfile) =>
      STRENGTH_RULES.flatMap((rule) =>
        rule.check(deriveRuleInput(plan, null, profile, ctx)),
      ).map((f) => f.code);
    expect(
      raw({
        ...PROFILE,
        strength_level: "advanced",
        strength_last_training: "never",
      }),
    ).toContain("top_backoff_beginner");
    expect(raw({ ...PROFILE, strength_level: "advanced" })).not.toContain(
      "top_backoff_beginner",
    );
  });

  const withLevel = (level: "beginner" | "advanced" | null) => {
    const scaffold = structuredClone(SCAFFOLD);
    scaffold.template.levels.strength = level;
    return {
      scaffold,
      profile: { ...PROFILE, strength_level: level },
    };
  };

  test("F5: level null counts as beginner like in the planner; advanced does not", () => {
    const plan = jumps(editItem(PLAN, isMain, { set_scheme: "top_backoff" }));
    const nullLevel = check({ plan, ...withLevel(null) });
    expect(codes(nullLevel)).toContain("top_backoff_beginner");
    expect(codes(nullLevel)).toContain("plyometric_beginner");
    const advanced = check({ plan, ...withLevel("advanced") });
    expect(codes(advanced)).not.toContain("top_backoff_beginner");
    expect(codes(advanced)).not.toContain("plyometric_beginner");
  });

  test("F5: jump contacts on a non-plyo exercise are a jump for beginners", () => {
    const jumping = jumpingCurl();
    const plan = setItems(PLAN, 0, (items) => [...items, jumping]);
    expect(jumping.catalog.kind).toBe("strength");
    expect(jumping.traits!.pattern).not.toBe("plyo");
    expect(codes(check({ plan, ...withLevel("beginner") }))).toContain(
      "plyometric_beginner",
    );
    expect(codes(check({ plan, ...withLevel("advanced") }))).not.toContain(
      "plyometric_beginner",
    );
  });

  const repsOf = (min: number, max: number, id = "dumbbell-curl") =>
    setItems(PLAN, 0, (items) => [
      ...items,
      itemOf(id, { plan_item_id: "w", reps_min: min, reps_max: max }),
    ]);

  test("F5: rep_range_extreme at the edges 20/21 and 2/3, weighted only", () => {
    const has = (min: number, max: number) =>
      codes(check({ plan: repsOf(min, max) })).includes("rep_range_extreme");
    expect(has(12, 20)).toBe(false);
    expect(has(12, 21)).toBe(true);
    expect(has(3, 8)).toBe(false);
    expect(has(2, 8)).toBe(true);
    expect(
      codes(check({ plan: repsOf(15, 21, "bodyweight-squat") })),
    ).not.toContain("rep_range_extreme");
  });

  test("F5: wide_rep_range at the edges, weighted 2 to 5 and bodyweight 4 to 10, width 0 included", () => {
    const has = (min: number, max: number, id?: string) =>
      codes(check({ plan: repsOf(min, max, id) })).includes("wide_rep_range");
    expect(has(8, 8)).toBe(true);
    expect(has(8, 9)).toBe(true);
    expect(has(8, 10)).toBe(false);
    expect(has(8, 13)).toBe(false);
    expect(has(8, 14)).toBe(true);
    expect(has(10, 13, "bodyweight-squat")).toBe(true);
    expect(has(10, 14, "bodyweight-squat")).toBe(false);
    expect(has(10, 20, "bodyweight-squat")).toBe(false);
    expect(has(10, 21, "bodyweight-squat")).toBe(true);
  });

  test("F5: rest_below_60 edge is exact at 59/60", () => {
    const has = (rest: number) =>
      codes(
        check({ plan: editItem(PLAN, accessory, { rest_seconds: rest }) }),
      ).includes("rest_below_60");
    expect(has(59)).toBe(true);
    expect(has(60)).toBe(false);
  });

  const slotWarmups = (n: number) => {
    const scaffold = structuredClone(SCAFFOLD);
    const mainItem = PLAN.sessions[lower]!.items.find(isMain)!;
    scaffold.template.sessions
      .flatMap((s) => s.slots)
      .find((s) => s.slot_id === mainItem.slot_id)!.warmup_sets = n;
    return scaffold;
  };

  test("F5: one warm-up set is enough, none is a hint; reps_max at the heavy edge", () => {
    const mainItem = PLAN.sessions[lower]!.items.find(isMain)!;
    const has = (plan: PlanUnderCheck, warmups: number) =>
      codes(check({ plan, scaffold: slotWarmups(warmups) })).includes(
        "warmup_sets_skipped_heavy_main",
      );
    const heavyAt = (max: number) =>
      editItem(PLAN, (i) => i.plan_item_id === mainItem.plan_item_id, {
        reps_min: 3,
        reps_max: max,
      });
    expect(has(heavyAt(HEAVY_EDGE), 0)).toBe(true);
    expect(has(heavyAt(HEAVY_EDGE), 1)).toBe(false);
    // One above the heavy limit is not a heavy main lift.
    expect(has(heavyAt(HEAVY_EDGE + 1), 0)).toBe(false);
  });

  test("F5: week_pattern_soft starts at three strength days, not at two", () => {
    const two = p0({ days_per_week: 2 });
    const scaffold = scaffoldOf(two);
    const plan = without(
      without(planOf(scaffold), "push_vertical"),
      "knee_flexion",
    );
    expect(plan.sessions).toHaveLength(2);
    expect(codes(check({ plan, scaffold, profile: two }))).not.toContain(
      "week_pattern_soft",
    );
    // Exactly three strength days: the soft duty applies.
    const p3 = p0({ days_per_week: 3 });
    const scaffold3 = scaffoldOf(p3);
    const exact = without(
      without(planOf(scaffold3), "push_vertical"),
      "knee_flexion",
    );
    expect(exact.sessions).toHaveLength(3);
    expect(
      findingOf(
        check({ plan: exact, scaffold: scaffold3, profile: p3 }),
        "week_pattern_soft",
      ),
    ).toBeDefined();
    const three = without(without(PLAN, "push_vertical"), "knee_flexion");
    expect(three.sessions.length).toBeGreaterThanOrEqual(3);
    expect(
      findingOf(check({ plan: three }), "week_pattern_soft")?.data.patterns,
    ).toContain("push_vertical");
  });

  test("F5: a hold does not count for the weekly duty", () => {
    const hold = (item: Item): Item => ({
      ...item,
      traits: { ...item.traits!, measure: "seconds", hold_s: 30 },
      reps_min: null,
      reps_max: null,
      target_seconds: 30,
      target_rir: null,
    });
    const plan: PlanUnderCheck = {
      ...PLAN,
      sessions: PLAN.sessions.map((s) => ({
        ...s,
        items: s.items.map((i) =>
          i.traits?.pattern === "squat" ? hold(i) : i,
        ),
      })),
    };
    expect(findingOf(check({ plan }), "pattern_week_missing")).toMatchObject({
      class: "hint",
      data: { patterns: "squat" },
    });
  });

  test("F5: only a high load triggers the high-load codes, only a medium load the medium code", () => {
    const KNEE = { ...PROFILE, protect_areas: ["knee" as const] };
    const scaffold = scaffoldOf(KNEE);
    const base = planOf(scaffold);
    const loaded = (level: "medium" | "high", reviewed: boolean) => {
      const i = itemOf("goblet-squat", {
        plan_item_id: "l",
        role: "secondary",
        target_rir: 0,
        reps_min: 3,
        reps_max: 5,
      });
      return setItems(base, 0, (items) => [
        ...items,
        {
          ...i,
          traits: { ...i.traits!, area_load: { knee: { level, reviewed } } },
        },
      ]);
    };
    const run = (level: "medium" | "high", reviewed: boolean) =>
      codes(check({ plan: loaded(level, reviewed), scaffold, profile: KNEE }));
    const medium = run("medium", true);
    expect(medium).toContain("protect_area_medium_intensity");
    expect(medium).not.toContain("protect_area_high_load");
    expect(medium).not.toContain("protect_area_high_load_unreviewed");
    const high = run("high", true);
    expect(high).toContain("protect_area_high_load");
    // A-10 (W3-09b): RIR 0 at 3 repetitions is below the conditions an
    // override keeps (R-F72-09), so the intensity hint stands beside it.
    expect(high).toContain("protect_area_medium_intensity");
    expect(high).not.toContain("protect_area_high_load_unreviewed");
    const unreviewed = run("high", false);
    expect(unreviewed).toContain("protect_area_high_load_unreviewed");
    expect(unreviewed).not.toContain("protect_area_medium_intensity");
    expect(unreviewed).not.toContain("protect_area_high_load");
  });

  test("F5: main_slot_unfilled needs a required slot whose role is not accessory", () => {
    const plan = setItems(PLAN, lower, (items) =>
      items.filter((i) => !isMain(i)),
    );
    const mainSlotId = PLAN.sessions[lower]!.items.find(isMain)!.slot_id;
    const alter = (
      change: (slot: { required: boolean; role: string }) => void,
    ) => {
      const scaffold = structuredClone(SCAFFOLD);
      change(
        scaffold.template.sessions
          .flatMap((s) => s.slots)
          .find((s) => s.slot_id === mainSlotId)!,
      );
      return codes(check({ plan, scaffold }));
    };
    expect(alter(() => {})).toContain("main_slot_unfilled");
    expect(
      alter((slot) => {
        slot.required = false;
      }),
    ).not.toContain("main_slot_unfilled");
    expect(
      alter((slot) => {
        slot.role = "accessory";
      }),
    ).not.toContain("main_slot_unfilled");
    expect(
      alter((slot) => {
        slot.role = "secondary";
      }),
    ).toContain("main_slot_unfilled");
  });
});

describe("planner plans and the strength rules (F81-03)", () => {
  const planned = B_CASES.filter((c) => c.profile.modules.strength).flatMap(
    (c) => {
      const template = planTemplateOf(c.profile, c.mode);
      return template.status === "ok" ? [{ id: c.id, profile: c.profile }] : [];
    },
  );

  test("no B case gets a hard or overridable finding apart from the numbered names", () => {
    expect(planned.length).toBeGreaterThan(10);
    for (const { id, profile } of planned) {
      const scaffold = scaffoldOf(profile);
      const result = check({ plan: planOf(scaffold), scaffold, profile });
      expect(
        result.findings
          .filter(
            (f) => f.class !== "hint" && f.code !== "session_names_numbered",
          )
          .map((f) => f.code),
        id,
      ).toEqual([]);
    }
  });

  // OR-65 W2-09e (a): the planner names full-body days after their main slot.
  test("planner session names are never numbered", () => {
    for (const { id, profile } of planned) {
      const names = scaffoldOf(profile).template.sessions.map((s) => s.name_de);
      expect(numberedNames(names), id).toEqual([]);
    }
  });
});
