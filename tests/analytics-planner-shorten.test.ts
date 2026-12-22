import { describe, expect, test } from "vitest";
import {
  REST_MIN_S,
  SHORTEN_MIN_STRENGTH_MIN,
  WARMUP_SHORT_MIN,
} from "../src/analytics/planner/constants";
import { shorten } from "../src/analytics/planner/shorten";
import type {
  ExerciseTraits,
  Pattern,
  PrimaryGoal,
  SessionTimeInput,
  ShortenRequest,
  ShortenResult,
  SlotRole,
} from "../src/analytics/planner/types";

type Item = SessionTimeInput["items"][number];

const traits = (id: string, over: Partial<ExerciseTraits>): ExerciseTraits => ({
  exercise_id: id,
  pattern: "isolation_upper",
  leg_damage: "none",
  area_load: {},
  core_type: null,
  runner_slot_types: [],
  measure: "reps",
  hold_s: null,
  plyo: null,
  delt_head: null,
  push_angle: null,
  isolation_group: null,
  main_ok: false,
  compound: false,
  unilateral: false,
  long_setup: false,
  derived: false,
  ...over,
});

interface Row {
  id: string;
  pattern: Pattern;
  role: SlotRole;
  compound: boolean;
  sets: number;
  rest: number | null;
  primary: string[];
  secondary?: string[];
  longSetup?: boolean;
}

/** Upper body unit: 3 blocks of compounds plus three isolations (7 items). */
const UPPER: Row[] = [
  {
    id: "bench",
    pattern: "push_horizontal",
    role: "main",
    compound: true,
    sets: 4,
    rest: 150,
    primary: ["chest"],
    secondary: ["triceps"],
    longSetup: true,
  },
  {
    id: "row",
    pattern: "pull_horizontal",
    role: "secondary",
    compound: true,
    sets: 4,
    rest: 120,
    primary: ["upper_back"],
    secondary: ["biceps"],
  },
  {
    id: "ohp",
    pattern: "push_vertical",
    role: "secondary",
    compound: true,
    sets: 3,
    rest: 120,
    primary: ["shoulders"],
    secondary: ["triceps"],
  },
  {
    id: "pulldown",
    pattern: "pull_vertical",
    role: "secondary",
    compound: true,
    sets: 3,
    rest: 120,
    primary: ["lats"],
    secondary: ["biceps"],
  },
  {
    id: "raise",
    pattern: "isolation_upper",
    role: "accessory",
    compound: false,
    sets: 3,
    rest: 90,
    primary: ["shoulders"],
  },
  {
    id: "curl",
    pattern: "isolation_upper",
    role: "accessory",
    compound: false,
    sets: 3,
    rest: 90,
    primary: ["biceps"],
  },
  {
    id: "pushdown",
    pattern: "isolation_upper",
    role: "accessory",
    compound: false,
    sets: 3,
    rest: 90,
    primary: ["triceps"],
  },
];

/** Lower body unit "Beine schwer". */
const LOWER: Row[] = [
  {
    id: "squat",
    pattern: "squat",
    role: "main",
    compound: true,
    sets: 4,
    rest: 150,
    primary: ["quads", "glutes"],
    longSetup: true,
  },
  {
    id: "rdl",
    pattern: "hinge",
    role: "secondary",
    compound: true,
    sets: 3,
    rest: 120,
    primary: ["hamstrings", "glutes"],
    longSetup: true,
  },
  {
    id: "press",
    pattern: "squat",
    role: "secondary",
    compound: true,
    sets: 3,
    rest: 120,
    primary: ["quads"],
  },
  {
    id: "curlleg",
    pattern: "knee_flexion",
    role: "secondary",
    compound: true,
    sets: 3,
    rest: 120,
    primary: ["hamstrings"],
  },
  {
    id: "ext",
    pattern: "knee_extension",
    role: "accessory",
    compound: false,
    sets: 3,
    rest: 90,
    primary: ["quads"],
  },
  {
    id: "calf",
    pattern: "calves",
    role: "accessory",
    compound: false,
    sets: 3,
    rest: 90,
    primary: ["calves"],
  },
  {
    id: "abs",
    pattern: "core",
    role: "accessory",
    compound: false,
    sets: 3,
    rest: 90,
    primary: ["abs"],
  },
];

const itemsOf = (rows: Row[]): Item[] =>
  rows.map((r, i) => ({
    plan_item_id: `p-${r.id}`,
    traits: traits(r.id, {
      pattern: r.pattern,
      compound: r.compound,
      long_setup: r.longSetup ?? false,
      main_ok: r.role === "main",
    }),
    role: r.role,
    sets: r.sets,
    reps_min: r.role === "main" ? 6 : 8,
    reps_max: r.role === "main" ? 8 : 12,
    target_seconds: null,
    rest_seconds: r.rest,
    superset_group: null,
    exercise_order: i + 1,
  }));

const musclesOf = (rows: Row[]) =>
  Object.fromEntries(
    rows.map((r) => [
      r.id,
      { primary: r.primary, secondary: r.secondary ?? [] },
    ]),
  );

const request = (
  rows: Row[],
  available: number,
  over: Partial<ShortenRequest> & {
    goal?: PrimaryGoal;
    cardio?: number | null;
    mobility?: number | null;
  } = {},
): ShortenRequest => {
  const { cardio = 15, mobility = 10, ...rest } = over;
  return {
    scope: "today",
    available_min: available,
    session: {
      items: itemsOf(rows),
      warmup_sets_main: null,
      general_warmup_min: 5,
      cardio_finisher_min: cardio,
      mobility_after_min: mobility,
      combine_run_min: null,
      budget_min: null,
    },
    goal: "muscle_gain",
    priority: "strength",
    focus_muscle_groups: [],
    preferred_exercise_ids: [],
    supersets_allowed: true,
    // The week has enough sets elsewhere, so the limit of 4 never binds here.
    week_sets_other: { chest: 12, back: 12, shoulders: 12, legs: 12 },
    leg_split: false,
    muscles: musclesOf(rows),
    ...rest,
  };
};

const setsOf = (r: ShortenResult): number =>
  r.items.reduce((sum, i) => sum + (i.sets ?? 0), 0);
const idsOf = (r: ShortenResult): string[] =>
  r.items.map((i) => i.plan_item_id);

describe("shorten: F64 steps and F65 table (B28)", () => {
  test("30 min muscle gain: 14 to 16 sets, isolation first, main stays first", () => {
    const r = shorten(request(UPPER, 30));
    expect(r.status).toBe("shortened");
    expect(setsOf(r)).toBeGreaterThanOrEqual(14);
    expect(setsOf(r)).toBeLessThanOrEqual(16);
    expect(r.fits).toBe(true);
    // Order of F64: warm-up, isolation (last first) ... (OR-108: the optional
    // extras mobility and cardio are not part of the time and stay as they are.)
    expect(r.mobility_moved).toBe(false);
    expect(r.general_warmup_min).toBe(WARMUP_SHORT_MIN);
    expect(r.dropped).toEqual(["p-pushdown", "p-curl", "p-raise"]);
    // AB-46: supersets only after steps 1 to 3 did not suffice.
    expect(r.steps.map((s) => s.step)).toEqual([2, 3, 4]);
    // ... extras untouched, no new exercise, main exercise first.
    expect(r.cardio_finisher_min).toBe(15);
    expect(idsOf(r)[0]).toBe("p-bench");
    expect(idsOf(r).every((id) => UPPER.some((u) => `p-${u.id}` === id))).toBe(
      true,
    );
    expect(r.estimate.strength_minutes).toBeLessThanOrEqual(30);
  });

  test("lower unit at 30 min fits, keeps the main lift, leg sets only fall", () => {
    const req = request(LOWER, 30, {
      week_sets_other: { legs: 12, core: 6, calves: 6 },
    });
    const r = shorten(req);
    expect(r.fits).toBe(true);
    expect(r.items[0]).toMatchObject({ plan_item_id: "p-squat", sets: 4 });
    expect(r.dropped).toEqual(
      expect.arrayContaining(["p-abs", "p-calf", "p-ext"]),
    );
    expect(setsOf(r)).toBeLessThan(23);
  });

  test("20 min: warm-up short, supersets of antagonists, 10 to 12 sets", () => {
    const r = shorten(request(UPPER, 20));
    expect(r.fits).toBe(true);
    expect(r.cardio_finisher_min).toBe(15);
    expect(r.mobility_moved).toBe(false);
    expect(setsOf(r)).toBeGreaterThanOrEqual(10);
    expect(setsOf(r)).toBeLessThanOrEqual(12);
    const grouped = r.items.filter((i) => i.superset_group !== null);
    expect(grouped.length).toBeGreaterThanOrEqual(2);
    expect(idsOf(r)[0]).toBe("p-bench");
  });

  test("20 min without supersets: 4 to 6 sets", () => {
    const r = shorten(request(UPPER, 20, { supersets_allowed: false }));
    expect(r.items.every((i) => i.superset_group === null)).toBe(true);
    expect(r.steps.some((s) => s.step === 4)).toBe(false);
    // With the rests of F36 (150 and 120 s) a second exercise does not fit
    // 20 min without supersets: the main lift stays alone with its 4 sets.
    expect(setsOf(r)).toBeGreaterThanOrEqual(4);
    expect(setsOf(r)).toBeLessThanOrEqual(6);
    expect(idsOf(r)).toContain("p-bench");
    expect(r.fits).toBe(true);
  });

  test("30 min without supersets: 7 to 9 sets, 2 to 3 exercises", () => {
    const r = shorten(request(UPPER, 30, { supersets_allowed: false }));
    expect(r.items.every((i) => i.superset_group === null)).toBe(true);
    expect(setsOf(r)).toBeGreaterThanOrEqual(7);
    expect(setsOf(r)).toBeLessThanOrEqual(9);
    expect(r.items.length).toBeGreaterThanOrEqual(2);
    expect(r.items.length).toBeLessThanOrEqual(3);
  });

  test("strength goal: the main lift is never in a superset (R-F65-04)", () => {
    const rows = UPPER.slice(0, 4).map((u) =>
      u.id === "bench" ? { ...u, sets: 3 } : u,
    );
    for (const minutes of [20, 22, 28, 30]) {
      const r = shorten(request(rows, minutes, { goal: "strength" }));
      const main = r.items.find((i) => i.plan_item_id === "p-bench");
      expect(main?.superset_group).toBeNull();
      expect(main?.sets).toBe(3);
    }
    const r = shorten(request(rows, 28, { goal: "strength" }));
    expect(
      r.items.filter((i) => i.superset_group !== null).length,
    ).toBeGreaterThanOrEqual(2);
  });

  test("the same unit without strength goal may pair the main lift", () => {
    const r = shorten(
      request(UPPER.slice(0, 4), 22, { cardio: null, mobility: null }),
    );
    expect(
      r.items.find((i) => i.plan_item_id === "p-bench")?.superset_group,
    ).not.toBeNull();
  });

  test("fat loss at 30 min leaves the optional cardio as it is (OR-108)", () => {
    const r = shorten(
      request(UPPER.slice(0, 4), 30, {
        goal: "fat_loss",
        mobility: null,
        cardio: 15,
      }),
    );
    expect(r.cardio_finisher_min).toBe(15);
  });

  test("a session that already fits is unchanged", () => {
    const r = shorten(
      request(UPPER.slice(0, 2), 90, { cardio: null, mobility: null }),
    );
    expect(r.status).toBe("unchanged");
    expect(r.fits).toBe(true);
    expect(r.dropped).toEqual([]);
    expect(r.steps).toEqual([]);
    expect(setsOf(r)).toBe(8);
  });

  test("cardio of 15 at 30 min stays 15: extras never count against the time (OR-108)", () => {
    const r = shorten(
      request(UPPER.slice(0, 2), 30, { mobility: null, cardio: 15 }),
    );
    expect(r.cardio_finisher_min).toBe(15);
    expect(r.steps.every((s) => s.step !== 6)).toBe(true);
  });
});

describe("shorten: the time covers the strength block only (OR-108)", () => {
  test("extras stay while the strength block is cut against X minutes", () => {
    const r = shorten(request(UPPER, 40));
    expect(r.estimate.strength_minutes).not.toBeNull();
    expect(r.estimate.strength_minutes!).toBeLessThanOrEqual(40 * 1.2);
    expect(r.cardio_finisher_min).toBe(15);
    expect(r.mobility_moved).toBe(false);
    expect(r.estimate.extra_minutes).toBe(25);
    expect(r.steps.every((s) => s.step !== 1 && s.step !== 6)).toBe(true);
  });

  test("a unit whose strength block fits is unchanged although the extras make it longer than X", () => {
    const r = shorten(request(UPPER.slice(0, 2), 40));
    expect(r.status).toBe("unchanged");
    expect(r.fits).toBe(true);
    expect(r.estimate.minutes!).toBeGreaterThan(40);
  });
});

describe("shorten: limit of 15 minutes (G-18, R-F65-07)", () => {
  test("14 min: no strength session, mobility offered, nothing cut", () => {
    const r = shorten(request(UPPER, SHORTEN_MIN_STRENGTH_MIN - 1));
    expect(r.status).toBe("no_strength_session");
    expect(r.offer).toBe("mobility");
    expect(r.fits).toBe(false);
    expect(r.dropped).toEqual([]);
    expect(setsOf(r)).toBe(23);
  });

  test("exactly 15 min: still a short strength session", () => {
    const r = shorten(request(UPPER, SHORTEN_MIN_STRENGTH_MIN));
    expect(r.status).toBe("shortened");
    expect(r.offer).toBeNull();
    expect(idsOf(r)).toContain("p-bench");
    expect(r.items.find((i) => i.plan_item_id === "p-bench")?.sets).toBe(4);
  });

  test("0 and negative minutes are no strength session", () => {
    expect(shorten(request(UPPER, 0)).status).toBe("no_strength_session");
    expect(shorten(request(UPPER, -5)).status).toBe("no_strength_session");
  });
});

describe("shorten: protections (R-F64-02, I-15, AB-45)", () => {
  // For more than one day; "today" cuts on until it fits (below).
  const overWeek: typeof request = (rows, available, over) => ({
    ...request(rows, available, over),
    scope: "week",
  });
  test("focus groups are never cut", () => {
    const r = shorten(overWeek(UPPER, 20, { focus_muscle_groups: ["biceps"] }));
    expect(idsOf(r)).toContain("p-curl");
    expect(r.items.find((i) => i.plan_item_id === "p-curl")?.sets).toBe(3);
  });

  test("a focus volume group protects its exercises too", () => {
    const r = shorten(
      overWeek(UPPER, 20, { focus_muscle_groups: ["shoulders"] }),
    );
    expect(idsOf(r)).toContain("p-raise");
    expect(idsOf(r)).toContain("p-ohp");
  });

  test("preferred exercises go last within a step", () => {
    const r = shorten(
      overWeek(UPPER, 30, { preferred_exercise_ids: ["curl"] }),
    );
    expect(r.dropped.indexOf("p-curl")).toBeGreaterThan(
      r.dropped.indexOf("p-pushdown"),
    );
  });

  test("rest of a compound never falls below the minimum", () => {
    const r = shorten(overWeek(UPPER, 20, { supersets_allowed: false }));
    for (const item of r.items) {
      const row = UPPER.find((u) => `p-${u.id}` === item.plan_item_id);
      if (row?.compound && item.rest_seconds !== null)
        expect(item.rest_seconds).toBeGreaterThanOrEqual(REST_MIN_S);
    }
  });

  test("a main group is not cut below 4 weekly sets (AB-45)", () => {
    // Chest has no sets elsewhere: the bench keeps its sets and the unit
    // stays above the time, nothing makes chest fall below 4.
    const r = shorten(
      overWeek(UPPER, 15, {
        week_sets_other: { chest: 0, back: 0, shoulders: 0 },
      }),
    );
    const own = (id: string) =>
      r.items.find((i) => i.plan_item_id === id)?.sets ?? 0;
    expect(own("p-bench")).toBeGreaterThanOrEqual(4);
    // Shoulders: ohp 3 + raise 3 = 6; cuts may stop at 4.
    expect(own("p-ohp") + own("p-raise")).toBeGreaterThanOrEqual(4);
    expect(own("p-row") + own("p-pulldown")).toBeGreaterThanOrEqual(4);
  });

  test("unknown sets elsewhere (null) block the cut instead of counting as 0", () => {
    const blocked = shorten(
      overWeek(UPPER, 20, {
        week_sets_other: { chest: 12, back: 12, shoulders: null },
      }),
    );
    expect(idsOf(blocked)).toContain("p-raise");
    expect(idsOf(blocked)).toContain("p-ohp");
  });

  test("an exercise without muscle information is not cut", () => {
    const req = overWeek(UPPER, 20);
    const r = shorten({
      ...req,
      muscles: { ...req.muscles, curl: { primary: [], secondary: [] } },
    });
    expect(idsOf(r)).toContain("p-curl");
  });

  test("no new exercise, no new id, sets never rise", () => {
    const req = overWeek(UPPER, 20);
    const r = shorten(req);
    for (const item of r.items) {
      const before = req.session.items.find(
        (i) => i.plan_item_id === item.plan_item_id,
      );
      expect(before).toBeDefined();
      expect(item.sets as number).toBeLessThanOrEqual(before?.sets as number);
    }
  });
});

describe("shorten: today never takes longer than the time at hand (owner, 22.12.2026)", () => {
  test.each([15, 20, 25, 30])(
    "%i minutes: it fits, a main lift with two sets or more stays",
    (minutes) => {
      const r = shorten(
        request(UPPER, minutes, {
          supersets_allowed: false,
          focus_muscle_groups: ["shoulders", "biceps"],
          week_sets_other: { chest: 0, back: 0, shoulders: null },
        }),
      );
      expect(r.fits).toBe(true);
      expect(r.estimate.strength_minutes!).toBeLessThanOrEqual(minutes);
      const bench = r.items.find((i) => i.plan_item_id === "p-bench");
      expect(bench?.sets).toBeGreaterThanOrEqual(2);
      // Every exercise is either still there or named as dropped.
      expect(r.items.length + r.dropped.length).toBe(UPPER.length);
      expect(r.steps.length).toBeGreaterThan(0);
    },
  );
});

describe("shorten: unknown is not 0, determinism, scope", () => {
  test("unknown sets: nothing is cut, time stays unknown", () => {
    const req = request(UPPER, 20);
    req.session.items[3] = { ...(req.session.items[3] as Item), sets: null };
    const r = shorten(req);
    expect(r.status).toBe("unchanged");
    expect(r.fits).toBe(false);
    expect(r.estimate.minutes).toBeNull();
    expect(r.items[3]?.sets).toBeNull();
    expect(r.dropped).toEqual([]);
  });

  test("an unknown exercise (no traits) is not shortened", () => {
    const req = request(UPPER, 20);
    req.session.items[2] = { ...(req.session.items[2] as Item), traits: null };
    const r = shorten(req);
    expect(r.status).toBe("unchanged");
    expect(r.estimate.unknown_items).toEqual(["p-ohp"]);
  });

  test("the same request gives the same result, the request is not changed", () => {
    const req = request(UPPER, 25);
    const frozen = JSON.stringify(req);
    const a = shorten(req);
    const b = shorten(structuredClone(req));
    expect(a).toEqual(b);
    expect(JSON.stringify(req)).toBe(frozen);
  });

  test("scope does not change the result of one session (R-F65-02)", () => {
    const base = shorten(request(UPPER, 25));
    for (const scope of ["week", "month", "range"] as const)
      expect(shorten({ ...request(UPPER, 25), scope })).toEqual(base);
  });

  test("a superset that lost its partner is a single exercise again", () => {
    const req = request(UPPER, 30, { supersets_allowed: false });
    req.session.items[1] = {
      ...(req.session.items[1] as Item),
      superset_group: 1,
      rest_seconds: 60,
    };
    req.session.items[4] = {
      ...(req.session.items[4] as Item),
      superset_group: 1,
      rest_seconds: 60,
    };
    const r = shorten(req);
    if (r.dropped.includes("p-raise"))
      expect(
        r.items.find((i) => i.plan_item_id === "p-row")?.superset_group,
      ).toBeNull();
  });

  test("the estimate is the one of the time model for the shortened unit", () => {
    const r = shorten(request(UPPER, 30));
    expect(r.estimate.budget_ratio).not.toBeNull();
    expect(r.estimate.model_version).toBeTruthy();
  });
});
