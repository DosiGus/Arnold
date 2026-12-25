import { describe, expect, test } from "vitest";
import {
  CANDIDATES_MAX,
  candidatesFor,
  rankedCandidates,
  type PlannedSlot,
} from "../src/analytics/planner/candidates";
import { traitsOf } from "../src/analytics/planner/exercise-traits";
import {
  sessionSlots,
  specsOf,
  TEMPLATE_SLOTS,
  type SessionSlotsInput,
} from "../src/analytics/planner/template-slots";
import type {
  Level,
  Place,
  PlannerExercise,
  PlannerProfile,
  SessionTemplateKey,
} from "../src/analytics/planner/types";
import {
  CATALOG_7_NEW_IDS,
  CATALOG_8_NEW_IDS,
  STARTER_EXERCISES,
} from "../src/shared/exercise-starter-catalog";
import { mulberry32 } from "./analytics-running-week-helpers";

const CATALOG: PlannerExercise[] = STARTER_EXERCISES.map((e) => ({
  exercise_id: e.exercise_id,
  name_de: e.name_de,
  status: "active",
  family_key: e.family_key,
  muscle_group: e.muscle_group,
  primary_muscles: [...e.primary_muscles],
  secondary_muscles: [...e.secondary_muscles],
  mechanic: e.mechanic,
  kind: e.kind,
  level: e.level,
  needs: [...e.needs],
  default_execution_mode: e.execution_mode,
}));
const BY_ID = new Map(CATALOG.map((e) => [e.exercise_id, e]));

function profile(over: Partial<PlannerProfile> = {}): PlannerProfile {
  return {
    path: "arnold_plan",
    modules: {
      strength: true,
      running: false,
      mobility: false,
      morning_routine: false,
      mobility_sessions: false,
    },
    primary_goal: "muscle_gain",
    secondary_goals: [],
    strength_level: "advanced",
    strength_last_training: "current",
    inactive_3m: false,
    days_per_week: 3,
    training_days: null,
    days_change_weekly: null,
    session_minutes: 60,
    run_placement: null,
    priority_override: null,
    environment: "gym",
    place_by_weekday: null,
    equipment: [],
    split: "auto",
    focus_muscle_groups: [],
    preferred_exercise_ids: [],
    avoided_exercise_ids: [],
    protect_areas: [],
    protect_areas_temp: [],
    safety_state: "none",
    job: null,
    age_years: 35,
    health_notice: { text_version: "t", adult_confirmed: true },
    supersets_allowed: true,
    short_rests_by_choice: null,
    cardio_finisher_wanted: null,
    current_cardio_minutes_week: null,
    run: null,
    mobility: null,
    ...over,
  };
}

/** The five places of Handbuch 6.3. */
const PLACES: Record<string, { place: Place; equipment: string[] }> = {
  Studio: { place: "gym", equipment: [] },
  Körpergewicht: { place: "home", equipment: [] },
  "KH + Bank": { place: "home", equipment: ["dumbbells", "bench"] },
  Kettlebell: { place: "home", equipment: ["kettlebell"] },
  draußen: { place: "outdoor", equipment: [] },
};

/**
 * Handbuch 6.3 (OR-35), "alle (davon Anfänger)" per place, in slot order. The
 * beginner counts are those since catalog 9: without pike and raised-feet
 * push-ups, dips, negative and free pull-ups; a dropped movement counts its
 * neighbour. Since 25.12.2026 the free place of fb_a is for the side delts,
 * that of fb_light for the arms, and beginners get no raises on a bar.
 */
const TABLE_63: Record<string, Array<Record<string, [number, number]>>> = {
  fb_a: [
    {
      Studio: [39, 23],
      Körpergewicht: [9, 5],
      "KH + Bank": [20, 12],
      Kettlebell: [12, 6],
      draußen: [9, 5],
    },
    {
      Studio: [28, 19],
      Körpergewicht: [7, 4],
      "KH + Bank": [11, 7],
      Kettlebell: [8, 5],
      draußen: [10, 4],
    },
    {
      Studio: [17, 11],
      Körpergewicht: [0, 0],
      "KH + Bank": [4, 3],
      Kettlebell: [1, 0],
      draußen: [1, 1],
    },
    {
      Studio: [25, 19],
      Körpergewicht: [6, 4],
      "KH + Bank": [9, 5],
      Kettlebell: [6, 4],
      draußen: [6, 4],
    },
    {
      Studio: [6, 6],
      Körpergewicht: [0, 0],
      "KH + Bank": [2, 2],
      Kettlebell: [0, 0],
      draußen: [0, 0],
    },
  ],
  fb_b: [
    {
      Studio: [14, 7],
      Körpergewicht: [1, 1],
      "KH + Bank": [4, 4],
      Kettlebell: [4, 2],
      draußen: [1, 1],
    },
    {
      Studio: [15, 6],
      Körpergewicht: [2, 4],
      "KH + Bank": [7, 2],
      Kettlebell: [4, 5],
      draußen: [2, 4],
    },
    {
      Studio: [11, 7],
      Körpergewicht: [0, 0],
      "KH + Bank": [0, 0],
      Kettlebell: [0, 0],
      draußen: [4, 1],
    },
    {
      Studio: [26, 14],
      Körpergewicht: [8, 4],
      "KH + Bank": [16, 8],
      Kettlebell: [9, 4],
      draußen: [8, 4],
    },
    {
      Studio: [65, 48],
      Körpergewicht: [18, 14],
      "KH + Bank": [31, 24],
      Kettlebell: [20, 14],
      draußen: [22, 15],
    },
  ],
  fb_light: [
    {
      Studio: [28, 19],
      Körpergewicht: [7, 4],
      "KH + Bank": [11, 7],
      Kettlebell: [8, 5],
      draußen: [10, 4],
    },
    {
      Studio: [28, 18],
      Körpergewicht: [0, 0],
      "KH + Bank": [4, 3],
      Kettlebell: [1, 0],
      draußen: [5, 1],
    },
    {
      Studio: [15, 6],
      Körpergewicht: [2, 4],
      "KH + Bank": [7, 2],
      Kettlebell: [4, 5],
      draußen: [2, 4],
    },
    {
      Studio: [50, 40],
      Körpergewicht: [11, 9],
      "KH + Bank": [18, 14],
      Kettlebell: [13, 10],
      draußen: [11, 9],
    },
    {
      Studio: [65, 48],
      Körpergewicht: [18, 14],
      "KH + Bank": [31, 24],
      Kettlebell: [20, 14],
      draußen: [22, 15],
    },
  ],
  upper: [
    {
      Studio: [28, 19],
      Körpergewicht: [7, 4],
      "KH + Bank": [11, 7],
      Kettlebell: [8, 5],
      draußen: [10, 4],
    },
    {
      Studio: [28, 18],
      Körpergewicht: [0, 0],
      "KH + Bank": [4, 3],
      Kettlebell: [1, 0],
      draußen: [5, 1],
    },
    {
      Studio: [15, 6],
      Körpergewicht: [2, 4],
      "KH + Bank": [7, 2],
      Kettlebell: [4, 5],
      draußen: [2, 4],
    },
    {
      Studio: [28, 18],
      Körpergewicht: [0, 0],
      "KH + Bank": [4, 3],
      Kettlebell: [1, 0],
      draußen: [5, 1],
    },
    {
      // Fifth place: a second chest press at another angle (depends on slot 1,
      // not counted here, like push 3).
      Studio: [0, 0],
      Körpergewicht: [0, 0],
      "KH + Bank": [0, 0],
      Kettlebell: [0, 0],
      draußen: [0, 0],
    },
    {
      // One delt head per place since the heads alternate (side/rear).
      Studio: [7, 5],
      Körpergewicht: [0, 0],
      "KH + Bank": [2, 1],
      Kettlebell: [0, 0],
      draußen: [0, 0],
    },
    {
      Studio: [28, 24],
      Körpergewicht: [0, 0],
      "KH + Bank": [11, 8],
      Kettlebell: [0, 0],
      draußen: [0, 0],
    },
  ],
  lower_heavy: [
    {
      Studio: [39, 23],
      Körpergewicht: [9, 5],
      "KH + Bank": [20, 12],
      Kettlebell: [12, 6],
      draußen: [9, 5],
    },
    {
      Studio: [14, 7],
      Körpergewicht: [1, 1],
      "KH + Bank": [4, 4],
      Kettlebell: [4, 2],
      draußen: [1, 1],
    },
    {
      Studio: [41, 25],
      Körpergewicht: [12, 8],
      "KH + Bank": [23, 13],
      Kettlebell: [13, 8],
      draußen: [12, 8],
    },
    {
      Studio: [7, 5],
      Körpergewicht: [2, 0],
      "KH + Bank": [2, 0],
      Kettlebell: [2, 0],
      draußen: [2, 0],
    },
    {
      Studio: [12, 10],
      Körpergewicht: [6, 6],
      "KH + Bank": [8, 7],
      Kettlebell: [6, 6],
      draußen: [6, 6],
    },
    {
      Studio: [4, 3],
      Körpergewicht: [1, 0],
      "KH + Bank": [1, 0],
      Kettlebell: [1, 0],
      draußen: [1, 0],
    },
  ],
  lower_light: [
    {
      Studio: [18, 14],
      Körpergewicht: [4, 4],
      "KH + Bank": [7, 5],
      Kettlebell: [4, 4],
      draußen: [4, 4],
    },
    {
      Studio: [20, 16],
      Körpergewicht: [4, 3],
      "KH + Bank": [8, 7],
      Kettlebell: [6, 4],
      draußen: [4, 3],
    },
    {
      Studio: [5, 4],
      Körpergewicht: [1, 0],
      "KH + Bank": [1, 0],
      Kettlebell: [1, 0],
      draußen: [1, 0],
    },
    {
      Studio: [12, 10],
      Körpergewicht: [6, 6],
      "KH + Bank": [8, 7],
      Kettlebell: [6, 6],
      draußen: [6, 6],
    },
    {
      Studio: [37, 24],
      Körpergewicht: [18, 14],
      "KH + Bank": [20, 16],
      Kettlebell: [20, 14],
      draußen: [22, 15],
    },
  ],
  push: [
    {
      Studio: [28, 19],
      Körpergewicht: [7, 4],
      "KH + Bank": [11, 7],
      Kettlebell: [8, 5],
      draußen: [10, 4],
    },
    {
      Studio: [15, 6],
      Körpergewicht: [2, 4],
      "KH + Bank": [7, 2],
      Kettlebell: [4, 5],
      draußen: [2, 4],
    },
    {
      Studio: [28, 22],
      Körpergewicht: [7, 5],
      "KH + Bank": [11, 8],
      Kettlebell: [8, 6],
      draußen: [10, 7],
    },
    {
      Studio: [6, 6],
      Körpergewicht: [0, 0],
      "KH + Bank": [2, 2],
      Kettlebell: [0, 0],
      draußen: [0, 0],
    },
    {
      Studio: [11, 9],
      Körpergewicht: [0, 0],
      "KH + Bank": [4, 2],
      Kettlebell: [0, 0],
      draußen: [0, 0],
    },
  ],
  pull: [
    {
      Studio: [11, 7],
      Körpergewicht: [0, 0],
      "KH + Bank": [0, 0],
      Kettlebell: [0, 0],
      draußen: [4, 1],
    },
    {
      Studio: [17, 11],
      Körpergewicht: [0, 0],
      "KH + Bank": [4, 3],
      Kettlebell: [1, 0],
      draußen: [1, 1],
    },
    {
      Studio: [31, 18],
      Körpergewicht: [1, 1],
      "KH + Bank": [8, 7],
      Kettlebell: [5, 2],
      draußen: [2, 2],
    },
    {
      Studio: [7, 5],
      Körpergewicht: [0, 0],
      "KH + Bank": [2, 1],
      Kettlebell: [0, 0],
      draußen: [0, 0],
    },
    {
      Studio: [15, 13],
      Körpergewicht: [0, 0],
      "KH + Bank": [6, 5],
      Kettlebell: [0, 0],
      draußen: [0, 0],
    },
    {
      Studio: [37, 24],
      Körpergewicht: [18, 14],
      "KH + Bank": [20, 16],
      Kettlebell: [20, 14],
      draußen: [22, 15],
    },
  ],
  runner_strength: [
    {
      Studio: [11, 8],
      Körpergewicht: [4, 3],
      "KH + Bank": [5, 4],
      Kettlebell: [4, 3],
      draußen: [4, 3],
    },
    {
      Studio: [4, 4],
      Körpergewicht: [2, 2],
      "KH + Bank": [3, 3],
      Kettlebell: [2, 2],
      draußen: [2, 2],
    },
    {
      Studio: [25, 19],
      Körpergewicht: [8, 7],
      "KH + Bank": [14, 9],
      Kettlebell: [8, 7],
      draußen: [8, 7],
    },
    {
      Studio: [14, 8],
      Körpergewicht: [6, 4],
      "KH + Bank": [7, 5],
      Kettlebell: [7, 4],
      draußen: [6, 4],
    },
  ],
};

/** A raw slot of a template, as sessionSlots builds it before shortening. */
function rawSlot(
  template: SessionTemplateKey,
  index: number,
  where: { place: Place; equipment: string[] },
  level: Level,
  over: Partial<PlannerProfile> = {},
): { slot: PlannedSlot; p: PlannerProfile } {
  const p = profile({
    environment: where.place,
    equipment: where.equipment,
    strength_level: level,
    ...over,
  });
  const input: SessionSlotsInput = {
    session_key: "S1",
    template,
    profile: p,
    catalog: CATALOG,
    level,
    weekday: null,
    leg_load:
      template.endsWith("light") || template === "runner_strength"
        ? "light"
        : "heavy",
    place: where.place,
    wave_day: null,
    budget_min: 600,
    combine_run_min: null,
    cardio_finisher_min: null,
    mobility_after_min: null,
    // A place only the fill opens exists once it has sets (22.12.2026).
    ...(TEMPLATE_SLOTS[template][index]?.from_min === Number.POSITIVE_INFINITY
      ? {
          sets_by_slot: { [`S1-${index + 1}`]: 2 },
        }
      : {}),
  };
  const built = sessionSlots(input).session.slots;
  const slot = built.find((s) => s.slot_id === `S1-${index + 1}`);
  if (slot) return { slot: slot as PlannedSlot, p };
  // Dropped slot: rebuild it from the gym to read its filter, then move it.
  const gym = sessionSlots({
    ...input,
    profile: profile({ strength_level: level, ...over }),
    place: "gym",
  });
  const s = gym.session.slots.find(
    (x) => x.slot_id === `S1-${index + 1}`,
  ) as PlannedSlot;
  return { slot: { ...s, filter: { ...s.filter, place: where.place } }, p };
}

/** The table of the handbook counts the catalog before catalog 7. */
const HANDBOOK_CATALOG = CATALOG.filter(
  (e) =>
    !CATALOG_7_NEW_IDS.has(e.exercise_id) &&
    !CATALOG_8_NEW_IDS.has(e.exercise_id),
);
const count = (slot: PlannedSlot, p: PlannerProfile) =>
  rankedCandidates(slot, p, HANDBOOK_CATALOG, []).length;

describe("candidatesFor: counts against Handbuch 6.3 (OR-35)", () => {
  for (const [template, rows] of Object.entries(TABLE_63)) {
    rows.forEach((row, index) => {
      if (template === "push" && index === 2) return; // other angle: depends on slot 1
      if (template === "upper" && index === 4) return; // other angle: depends on slot 1
      test(`${template} ${index + 1}`, () => {
        for (const [place, [all, beginner]] of Object.entries(row)) {
          const where = PLACES[place] as { place: Place; equipment: string[] };
          const adv = rawSlot(
            template as SessionTemplateKey,
            index,
            where,
            "advanced",
          );
          const beg = rawSlot(
            template as SessionTemplateKey,
            index,
            where,
            "beginner",
          );
          expect([place, count(adv.slot, adv.p)]).toEqual([place, all]);
          expect([place, count(beg.slot, beg.p)]).toEqual([place, beginner]);
        }
      });
    });
  }

  test("legs_heavy/legs_light use the lower tables", () => {
    expect(TEMPLATE_SLOTS.legs_heavy).toBe(TEMPLATE_SLOTS.lower_heavy);
    expect(TEMPLATE_SLOTS.legs_light).toBe(TEMPLATE_SLOTS.lower_light);
  });

  test("acceptance: every required gym slot has at least 3 candidates, also for beginners", () => {
    for (const template of Object.keys(
      TEMPLATE_SLOTS,
    ) as SessionTemplateKey[]) {
      for (const level of ["beginner", "advanced"] as const) {
        const r = sessionSlots({
          session_key: "S1",
          template,
          profile: profile({ strength_level: level }),
          catalog: CATALOG,
          level,
          weekday: null,
          leg_load: "heavy",
          place: "gym",
          wave_day: null,
          budget_min: 600,
          combine_run_min: null,
          cardio_finisher_min: null,
          mobility_after_min: null,
        });
        expect(r.hints).toEqual([]);
        for (const slot of r.session.slots) {
          expect(
            candidatesFor(slot, profile({ strength_level: level }), CATALOG, [])
              .length,
          ).toBeGreaterThanOrEqual(3);
        }
      }
    }
  });
});

describe("candidatesFor: rules", () => {
  const gymSlot = (
    t: SessionTemplateKey,
    i: number,
    over: Partial<PlannerProfile> = {},
  ) =>
    rawSlot(
      t,
      i,
      PLACES.Studio as { place: Place; equipment: string[] },
      "advanced",
      over,
    );

  test("at most eight, best first, ties by exercise_id", () => {
    const { slot, p } = gymSlot("fb_a", 0);
    const c = candidatesFor(slot, p, CATALOG, []);
    expect(c).toHaveLength(CANDIDATES_MAX);
    expect(c.every((x) => x.why.includes("pattern:squat"))).toBe(true);
    expect(candidatesFor(slot, p, [...CATALOG].reverse(), [])).toEqual(c);
  });

  test("preferred exercise is always among the candidates when it fits (R-F31-01)", () => {
    for (const id of [
      "zercher-squat",
      "pistol-squat",
      "box-squat",
      "goblet-squat",
    ].filter((x) => BY_ID.has(x))) {
      const { slot, p } = gymSlot("fb_a", 0, {
        preferred_exercise_ids: [id],
        strength_level: "beginner",
      });
      const fits = traitsOf(BY_ID.get(id) as PlannerExercise).main_ok;
      const ids = candidatesFor(
        { ...slot, filter: { ...slot.filter, level_max: "beginner" } },
        p,
        CATALOG,
        [],
      ).map((c) => c.exercise_id);
      expect(ids.includes(id)).toBe(fits);
      if (fits) expect(ids[0]).toBe(id);
    }
  });

  test("avoided exercises never appear", () => {
    const { slot, p } = gymSlot("fb_a", 0);
    const first = candidatesFor(slot, p, CATALOG, [])[0]?.exercise_id as string;
    const again = candidatesFor(
      slot,
      { ...p, avoided_exercise_ids: [first] },
      CATALOG,
      [],
    );
    expect(again.map((c) => c.exercise_id)).not.toContain(first);
  });

  test("holds: excluded on main/secondary, allowed on accessory and runner slots (OR-35)", () => {
    const { slot: sec, p } = gymSlot("lower_light", 0);
    expect(
      rankedCandidates(sec, p, CATALOG, []).some(
        (c) => c.traits.hold_s !== null,
      ),
    ).toBe(false);
    const { slot: core, p: p2 } = gymSlot("lower_light", 4);
    expect(
      rankedCandidates(core, p2, CATALOG, []).some(
        (c) => c.traits.hold_s !== null,
      ),
    ).toBe(true);
  });

  test("shoulder and arm slots filter on isolation_group (4.2)", () => {
    for (const [t, i, group] of [
      ["upper", 5, "shoulder"],
      ["upper", 6, "arms"],
      ["push", 3, "shoulder"],
      ["pull", 4, "arms"],
    ] as const) {
      const { slot, p } = gymSlot(t, i);
      const ranked = rankedCandidates(slot, p, CATALOG, []);
      expect(ranked.length).toBeGreaterThan(0);
      expect(ranked.every((c) => c.traits.isolation_group === group)).toBe(
        true,
      );
    }
  });

  test("B14/B14b: knee protected – no area_load high for the knee, no jumps", () => {
    for (const areas of [
      ["knee"],
      ["hip"],
      ["lower_back"],
      ["ankle"],
    ] as const) {
      for (const [t, rows] of Object.entries(TEMPLATE_SLOTS)) {
        rows.forEach((spec, i) => {
          const built = () =>
            gymSlot(t as SessionTemplateKey, i, {
              protect_areas: [...areas],
            });
          let got: ReturnType<typeof built>;
          try {
            got = built();
          } catch (error) {
            // A place of a long session without a fitting exercise is not
            // created at all (Kevin 09.12.2026): nothing to check there.
            if (spec.from_min !== undefined) return;
            throw error;
          }
          const { slot, p } = got;
          expect(slot.filter.exclude_jumps_and_fast_lifts).toBe(true);
          for (const c of rankedCandidates(slot, p, CATALOG, [])) {
            expect(c.traits.area_load[areas[0]]?.level).not.toBe("high");
            expect(c.exercise.kind).toBe("strength");
          }
        });
      }
    }
    // Temporary protection works like the fixed one (R-F72-08).
    const { slot, p } = gymSlot("fb_a", 0, { protect_areas_temp: ["knee"] });
    expect(
      rankedCandidates(slot, p, CATALOG, []).every(
        (c) => c.traits.area_load.knee?.level !== "high",
      ),
    ).toBe(true);
  });

  test("light slots never offer leg_damage high (F27, F30)", () => {
    for (const t of [
      "fb_light",
      "lower_light",
      "legs_light",
      "runner_strength",
    ] as const) {
      TEMPLATE_SLOTS[t].forEach((_, i) => {
        const { slot, p } = gymSlot(t, i);
        expect(
          rankedCandidates(slot, p, CATALOG, []).every(
            (c) => c.traits.leg_damage !== "high",
          ),
        ).toBe(true);
      });
    }
  });

  test("runner slots never take type 5 and prefer unused runner types (O3, R-F26-04)", () => {
    const p = profile({
      modules: {
        strength: true,
        running: true,
        mobility: false,
        morning_routine: false,
        mobility_sessions: false,
      },
    });
    const { slot } = gymSlot("runner_strength", 0);
    const ranked = rankedCandidates(slot, p, CATALOG, []);
    expect(ranked.every((c) => c.traits.runner_slot_types.includes(3))).toBe(
      true,
    );
    const { slot: acc } = gymSlot("fb_light", 4);
    const top = rankedCandidates(acc, p, CATALOG, [])[0];
    expect(top?.why.some((w) => w.startsWith("runner_type:"))).toBe(true);
  });

  test("property: candidates always pass the slot filter and the profile rules (fixed seeds)", () => {
    const SEED = 20251205;
    const templates = Object.keys(TEMPLATE_SLOTS) as SessionTemplateKey[];
    const placeKeys = Object.keys(PLACES);
    const areas = [
      "shoulder",
      "elbow",
      "wrist",
      "neck",
      "lower_back",
      "hip",
      "knee",
      "ankle",
    ] as const;
    for (let i = 0; i < 60; i += 1) {
      const rand = mulberry32(SEED + i * 7919);
      const t = templates[
        Math.floor(rand() * templates.length)
      ] as SessionTemplateKey;
      const where = PLACES[
        placeKeys[Math.floor(rand() * placeKeys.length)] as string
      ] as { place: Place; equipment: string[] };
      const level = (["beginner", "intermediate", "advanced"] as const)[
        Math.floor(rand() * 3)
      ] as Level;
      const protect = areas.filter(() => rand() < 0.2);
      const avoided = CATALOG.filter(() => rand() < 0.05).map(
        (e) => e.exercise_id,
      );
      const specs = specsOf(t);
      const index = Math.floor(rand() * specs.length);
      const { slot, p } = rawSlot(t, index, where, level, {
        protect_areas: [...protect],
        avoided_exercise_ids: avoided,
      });
      const c = candidatesFor(slot, p, CATALOG, []);
      expect(c.length).toBeLessThanOrEqual(CANDIDATES_MAX);
      for (const x of c) {
        const e = BY_ID.get(x.exercise_id) as PlannerExercise;
        const tr = traitsOf(e);
        expect(avoided).not.toContain(x.exercise_id);
        expect(slot.filter.patterns).toContain(tr.pattern);
        for (const a of protect)
          expect(tr.area_load[a]?.level).not.toBe("high");
        if (slot.role !== "accessory") expect(tr.hold_s).toBeNull();
        if (slot.role === "main") expect(tr.main_ok).toBe(true);
        if (where.place === "home")
          expect(e.needs.every((n) => where.equipment.includes(n))).toBe(true);
      }
    }
  });
});
