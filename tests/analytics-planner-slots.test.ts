import { describe, expect, test } from "vitest";
import { candidatesFor } from "../src/analytics/planner/candidates";
import {
  REST_MIN_S,
  SUPERSET_INTRA_REST_S,
  PLANNER_TARGET_RIR_MAX,
} from "../src/analytics/planner/constants";
import { traitsOf } from "../src/analytics/planner/exercise-traits";
import {
  mainSlotCovered,
  mobilityAreasOf,
  mobilityCandidatesFor,
  mobilitySlots,
  pickTemplate,
  sessionSlots,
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
import { STARTER_EXERCISES } from "../src/shared/exercise-starter-catalog";
import { MOBILITY_CATALOG } from "../src/shared/mobility-catalog";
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

const NO_MODULES = {
  strength: true,
  running: false,
  mobility: false,
  morning_routine: false,
  mobility_sessions: false,
};
function profile(over: Partial<PlannerProfile> = {}): PlannerProfile {
  return {
    path: "arnold_plan",
    modules: NO_MODULES,
    primary_goal: "muscle_gain",
    secondary_goals: [],
    strength_level: "intermediate",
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

function input(
  over: Partial<SessionSlotsInput> = {},
  p: Partial<PlannerProfile> = {},
): SessionSlotsInput {
  const prof = profile(p);
  return {
    session_key: "S1",
    template: "fb_a",
    profile: prof,
    catalog: CATALOG,
    level: prof.strength_level,
    weekday: 1,
    leg_load: "heavy",
    place: prof.environment === "mixed" ? null : prof.environment,
    wave_day: null,
    budget_min: prof.session_minutes,
    combine_run_min: null,
    cardio_finisher_min: null,
    mobility_after_min: null,
    ...over,
  };
}

const ALL = Object.keys(TEMPLATE_SLOTS) as SessionTemplateKey[];

describe("sessionSlots: building (F26, F34–F38)", () => {
  test("fb_a in the gym: five slots, main first, values from the tables", () => {
    const r = sessionSlots(
      input({ budget_min: 120 }, { session_minutes: 120 }),
    );
    // Kevin 09.12.2026: 120 minutes also bring the four places of a long
    // session (from 75 minutes), after the table's five.
    expect(r.session.slots.map((x) => x.slot_id)).toEqual(
      // Places only the fill opens (22.12.2026) are not among them.
      TEMPLATE_SLOTS.fb_a
        .filter((x) => Number.isFinite(x.from_min ?? 0))
        .map((_, i) => `S1-${i + 1}`),
    );
    expect(
      TEMPLATE_SLOTS.fb_a.filter((x) => x.from_min === undefined),
    ).toHaveLength(5);
    const s = { ...r.session, slots: r.session.slots.slice(0, 5) };
    expect(s.slots.map((x) => x.slot_id)).toEqual([
      "S1-1",
      "S1-2",
      "S1-3",
      "S1-4",
      "S1-5",
    ]);
    expect(s.slots.map((x) => x.role)).toEqual([
      "main",
      "secondary",
      "secondary",
      "secondary",
      "accessory",
    ]);
    expect(s.slots.map((x) => x.required)).toEqual([
      true,
      true,
      true,
      true,
      false,
    ]);
    const main = s.slots[0]!;
    expect([
      main.reps_min,
      main.reps_max,
      main.target_rir,
      main.sets_min,
      main.sets_max,
    ]).toEqual([6, 10, 2, 3, 4]);
    expect(main.warmup_sets).toBe(2);
    expect(main.rest_s).toBeGreaterThanOrEqual(150);
    expect(s.general_warmup_min).toBeGreaterThanOrEqual(5);
    expect(s.supplementary).toBe(false);
    expect(s.superset_pairs).toEqual([]);
    expect(r.time.band).toBe("within");
    expect(s.planned_min).toBe(r.time.minutes);
    // Below 60 minutes the table alone.
    expect(
      sessionSlots(input({ budget_min: 45 })).session.slots.every(
        (x) => Number(x.slot_id.split("-")[1]) <= 5,
      ),
    ).toBe(true);
    // Kevin 23.12.2026: from 60 minutes an experienced user gets a compound
    // place of the long session; isolation without focus makes room for it.
    const sixty = sessionSlots(input({ budget_min: 60 })).session.slots;
    expect(sixty.some((x) => ["S1-6", "S1-7"].includes(x.slot_id))).toBe(true);
    expect(
      sixty.filter((x) => x.role !== "accessory").length,
    ).toBeGreaterThanOrEqual(5);
    // A beginner keeps the table.
    expect(
      sessionSlots(
        input({ budget_min: 60, level: "beginner" }),
      ).session.slots.every((x) => Number(x.slot_id.split("-")[1]) <= 5),
    ).toBe(true);
  });

  test("fb_c has five slots (E3-8)", () => {
    expect(
      TEMPLATE_SLOTS.fb_c
        .filter((x) => x.from_min === undefined)
        .map((x) => x.patterns[0]),
    ).toEqual([
      "push_horizontal",
      "squat",
      "pull_vertical",
      "hip_extension",
      "isolation_upper",
    ]);
  });

  test("strength goal: 4–6 reps, heavy ramp, top_backoff only on wave day A (U-a-26)", () => {
    const p = {
      primary_goal: "strength" as const,
      strength_level: "advanced" as const,
      session_minutes: 120,
    };
    for (const [wave, scheme] of [
      ["A", "top_backoff"],
      [null, "top_backoff"],
      ["B", "straight"],
    ] as const) {
      const main = sessionSlots(input({ wave_day: wave, budget_min: 120 }, p))
        .session.slots[0]!;
      expect([
        main.reps_min,
        main.reps_max,
        main.warmup_sets,
        main.set_scheme,
      ]).toEqual([4, 6, 3, scheme]);
      // P20: main 2–4 working sets for the strength goal.
      expect(main.sets_target).toBeGreaterThanOrEqual(2);
      expect(main.sets_target).toBeLessThanOrEqual(4);
    }
    const light = sessionSlots(
      input({ template: "lower_light", leg_load: "light", budget_min: 120 }, p),
    ).session;
    expect(light.slots.every((x) => x.set_scheme === "straight")).toBe(true);
  });

  test("P22 beginners: 2–3 sets, RIR 2–3, no top_backoff, no jumps", () => {
    for (const template of ALL) {
      const r = sessionSlots(
        input(
          { template, budget_min: 150 },
          {
            strength_level: "beginner",
            primary_goal: "strength",
            session_minutes: 150,
          },
        ),
      );
      for (const s of r.session.slots) {
        expect(s.sets_target).toBeGreaterThanOrEqual(2);
        expect(s.sets_target).toBeLessThanOrEqual(3);
        if (s.target_rir !== null) {
          expect(s.target_rir).toBeGreaterThanOrEqual(2);
          expect(s.target_rir).toBeLessThanOrEqual(3);
        }
        expect(s.set_scheme).toBe("straight");
        for (const c of candidatesFor(
          s,
          profile({ strength_level: "beginner" }),
          CATALOG,
          [],
        ))
          expect(BY_ID.get(c.exercise_id)?.kind).toBe("strength");
      }
    }
  });

  test("U-a-23: upper-body main of fb_light keeps the standard RIR; leg slots RIR >= 3", () => {
    const s = sessionSlots(
      input({ template: "fb_light", leg_load: "light", budget_min: 120 }),
    ).session;
    expect(s.slots[0]!.target_rir).toBe(2);
    const leg = s.slots.find((x) =>
      x.filter.patterns.includes("hip_extension"),
    );
    expect(leg?.target_rir).toBeGreaterThanOrEqual(3);
  });

  test("runner_strength: supplementary, no general warm-up, 1 warm-up set, 2 sets each (U-a-16, AB-17)", () => {
    const p = {
      modules: { ...NO_MODULES, running: true },
      primary_goal: "endurance_running" as const,
    };
    const r = sessionSlots(
      input(
        { template: "runner_strength", leg_load: "light", budget_min: 30 },
        p,
      ),
    );
    expect(r.session.supplementary).toBe(true);
    expect(r.session.general_warmup_min).toBe(0);
    expect(r.session.slots.map((x) => x.runner_slot_type)).toEqual([
      3, 2, 4, 6,
    ]);
    expect(r.session.slots[0]!.warmup_sets).toBe(1);
    expect(r.session.slots.every((x) => x.sets_target === 2)).toBe(true);
    // Too little time: the core slot goes first, then the unit.
    const short = sessionSlots(
      input(
        { template: "runner_strength", leg_load: "light", budget_min: 15 },
        p,
      ),
    );
    expect(short.session.slots.map((x) => x.runner_slot_type)).not.toContain(6);
    const tiny = sessionSlots(
      input(
        { template: "runner_strength", leg_load: "light", budget_min: 6 },
        p,
      ),
    );
    expect(tiny.unit_dropped).toBe(true);
  });

  test("hold candidates on accessory slots carry seconds, no reps, no RIR (U-b-42, R-Z-01)", () => {
    let seen = 0;
    const holds = CATALOG.filter((e) => traitsOf(e).hold_s !== null).map(
      (e) => e.exercise_id,
    );
    for (const template of ALL) {
      for (const s of sessionSlots(
        input(
          { template, budget_min: 150 },
          { session_minutes: 150, preferred_exercise_ids: holds },
        ),
      ).session.slots) {
        if (s.target_seconds === null) {
          expect(s.reps_min).not.toBeNull();
          continue;
        }
        seen += 1;
        expect(s.role).toBe("accessory");
        expect([s.reps_min, s.reps_max, s.target_rir]).toEqual([
          null,
          null,
          null,
        ]);
        expect(s.target_seconds).toBeGreaterThanOrEqual(20);
        expect(s.target_seconds).toBeLessThanOrEqual(60);
      }
    }
    expect(seen).toBeGreaterThan(0);
  });
});

describe("sessionSlots: dropped slots and template choice (E3-6, U-a-4)", () => {
  const bodyweight = { environment: "home" as const, equipment: [] };

  test("B29/Abnahme: bodyweight at home – every pull_* slot drops with pattern_uncovered", () => {
    for (const template of ALL) {
      const r = sessionSlots(
        input(
          { template, budget_min: 150 },
          { ...bodyweight, session_minutes: 150 },
        ),
      );
      const pulls = TEMPLATE_SLOTS[template]
        .map((spec, i) => ({ spec, id: `S1-${i + 1}` }))
        .filter(({ spec }) =>
          spec.patterns.every((p) => p.startsWith("pull_")),
        );
      // Kevin 09.12.2026: a place of a long session without a fitting
      // exercise is not created at all, so it names nothing.
      for (const { id } of pulls.filter(({ spec }) => spec.from_min)) {
        expect(r.session.slots.map((s) => s.slot_id)).not.toContain(id);
        expect(JSON.stringify([r.notices, r.hints])).not.toContain(`"${id}"`);
      }
      for (const { id } of pulls.filter(({ spec }) => !spec.from_min)) {
        expect(r.session.slots.map((s) => s.slot_id)).not.toContain(id);
        expect(r.notices).toContainEqual({
          code: "slot_dropped_no_candidate",
          data: expect.objectContaining({ slot_id: id }),
        });
        expect(r.hints).toContainEqual({
          code: "pattern_uncovered",
          data: expect.objectContaining({
            slot_id: id,
            suggest: "band_or_bar",
          }),
        });
      }
      expect(r.notices.map((n) => n.code as string)).not.toContain(
        "main_slot_unfilled",
      );
    }
  });

  test("pull without a bar is not chosen while another template is left", () => {
    const base = {
      profile: profile(bodyweight),
      catalog: CATALOG,
      level: "intermediate" as Level,
      place: "home" as Place,
      leg_load: "none" as const,
      session_key: "S1",
    };
    expect(mainSlotCovered({ ...base, template: "pull" })).toBe(false);
    expect(mainSlotCovered({ ...base, template: "push" })).toBe(true);
    expect(pickTemplate(["pull", "upper"], base)).toBe("upper");
    expect(pickTemplate(["pull"], base)).toBe("pull");
    const outdoor = {
      ...base,
      profile: profile({ environment: "outdoor" }),
      place: "outdoor" as Place,
    };
    expect(pickTemplate(["pull", "upper"], outdoor)).toBe("pull");
  });

  test("E3 3.3: slots with 1–2 candidates give a hint instead of an empty list", () => {
    const r = sessionSlots(
      input(
        { template: "lower_heavy", budget_min: 150 },
        { ...bodyweight, session_minutes: 150 },
      ),
    );
    const few = r.hints.filter((h) => h.code === "few_candidates");
    expect(few.length).toBeGreaterThan(0);
    for (const h of few) {
      if (h.code !== "few_candidates") continue;
      expect(h.data.count).toBeGreaterThanOrEqual(1);
      expect(h.data.count).toBeLessThan(3);
    }
  });

  test("B32: mixed place – the home day offers no barbell, a null place uses the common set", () => {
    const p = {
      environment: "mixed" as const,
      equipment: ["dumbbells"],
      place_by_weekday: { 1: "gym" as const, 3: "home" as const },
    };
    const gym = sessionSlots(input({ place: "gym", budget_min: 90 }, p)).session
      .slots[0]!;
    const home = sessionSlots(
      input({ place: "home", weekday: 3, budget_min: 90 }, p),
    ).session.slots[0]!;
    const unknown = sessionSlots(input({ place: null, budget_min: 90 }, p))
      .session.slots[0]!;
    const needs = (s: typeof gym) =>
      candidatesFor(s, profile(p), CATALOG, []).flatMap(
        (c) => BY_ID.get(c.exercise_id)!.needs,
      );
    expect(needs(gym)).toContain("barbell");
    for (const s of [home, unknown])
      expect(needs(s).every((n) => n === "dumbbells")).toBe(true);
  });
});

describe("sessionSlots: time budget (F28, F64, OR-22, OR-27)", () => {
  test("shortening runs the F64 steps in order, never drops the main lift and leaves the extras alone (OR-108)", () => {
    const r = sessionSlots(
      input(
        {
          template: "upper",
          budget_min: 35,
          mobility_after_min: 10,
          cardio_finisher_min: 15,
        },
        { session_minutes: 35 },
      ),
    );
    expect(r.steps).not.toContain(1);
    expect(r.steps).not.toContain(6);
    expect(r.mobility_moved).toBe(false);
    expect(r.session.mobility_after_min).toBe(10);
    expect(r.steps).toEqual([...r.steps].sort((a, b) => a - b));
    expect(r.session.slots[0]!.role).toBe("main");
    expect(r.time.budget_ratio).not.toBeNull();
    expect(r.time.budget_ratio!).toBeLessThanOrEqual(1.2);
    expect(r.session.cardio_finisher_min).toBe(15);
    // Tighter: the extras stay, the strength block shortens.
    const tight = sessionSlots(
      input(
        { template: "upper", budget_min: 28, cardio_finisher_min: 15 },
        { session_minutes: 35, supersets_allowed: false },
      ),
    );
    expect(tight.session.cardio_finisher_min).toBe(15);
  });

  test("OR-108: mobility and cardio on top do not make the strength block shorter", () => {
    const base = { template: "upper" as const, budget_min: 60 };
    const plain = sessionSlots(input(base, { session_minutes: 60 }));
    const extras = sessionSlots(
      input(
        { ...base, mobility_after_min: 10, cardio_finisher_min: 10 },
        { session_minutes: 60 },
      ),
    );
    const sets = (r: typeof plain) =>
      r.session.slots.reduce((n, x) => n + x.sets_target, 0);
    expect(sets(extras)).toBe(sets(plain));
    expect(extras.steps).toEqual(plain.steps);
    expect(extras.time.strength_minutes).toBe(plain.time.strength_minutes);
    expect(extras.time.extra_minutes).toBe(20);
    expect(extras.time.minutes).toBe((plain.time.minutes ?? 0) + 20);
    expect(extras.time.band).toBe(plain.time.band);
  });

  test("no shortening when the budget is ample", () => {
    const r = sessionSlots(
      input(
        { budget_min: 150, mobility_after_min: 10, cardio_finisher_min: 15 },
        { session_minutes: 150 },
      ),
    );
    expect(r.steps).toEqual([]);
    expect(r.session.mobility_after_min).toBe(10);
    expect(r.session.cardio_finisher_min).toBe(15);
  });

  test("supersets never hold the main lift for the strength goal; none when not allowed", () => {
    for (const template of [
      "upper",
      "push",
      "fb_a",
      "fb_light",
      "lower_heavy",
    ] as const) {
      const strength = sessionSlots(
        input(
          { template, budget_min: 25 },
          { primary_goal: "strength", session_minutes: 25 },
        ),
      );
      for (const [a, b] of strength.session.superset_pairs) {
        expect(
          strength.session.slots.find((s) => s.slot_id === a)?.role,
        ).not.toBe("main");
        expect(
          strength.session.slots.find((s) => s.slot_id === b)?.role,
        ).not.toBe("main");
      }
      const off = sessionSlots(
        input(
          { template, budget_min: 25 },
          { session_minutes: 25, supersets_allowed: false },
        ),
      );
      expect(off.session.superset_pairs).toEqual([]);
      expect(off.steps).not.toContain(4);
    }
  });

  test("below 30 minutes supersets come first (U-a-25); at 30 only under time pressure", () => {
    const short = sessionSlots(
      input({ template: "upper", budget_min: 25 }, { session_minutes: 25 }),
    );
    expect(short.session.superset_pairs.length).toBeGreaterThan(0);
    for (const [a, b] of short.session.superset_pairs) {
      const sa = short.session.slots.find((s) => s.slot_id === a)!;
      const sb = short.session.slots.find((s) => s.slot_id === b)!;
      expect([sa.superset_with, sb.superset_with, sa.rest_s]).toEqual([
        b,
        a,
        SUPERSET_INTRA_REST_S,
      ]);
    }
    const roomy = sessionSlots(
      input({ template: "upper", budget_min: 150 }, { session_minutes: 30 }),
    );
    expect(roomy.session.superset_pairs).toEqual([]);
  });

  test("B12: fat loss, beginner, 30 min, bodyweight at home – fits, pull uncovered, cardio <= 10", () => {
    const r = sessionSlots(
      input(
        { budget_min: 30, cardio_finisher_min: 10 },
        {
          primary_goal: "fat_loss",
          strength_level: "beginner",
          session_minutes: 30,
          environment: "home",
          equipment: [],
          job: "sitting",
        },
      ),
    );
    expect(r.hints.some((h) => h.code === "pattern_uncovered")).toBe(true);
    expect(r.session.cardio_finisher_min).toBeLessThanOrEqual(10);
    expect(r.time.band).toBe("within");
    expect(
      r.session.slots.filter((s) => s.role !== "accessory").length,
    ).toBeGreaterThanOrEqual(3);
  });

  test("B18: focus groups keep their sets and isolation when time is short", () => {
    const plain = sessionSlots(
      input(
        { template: "upper", budget_min: 30 },
        { session_minutes: 45, supersets_allowed: false },
      ),
    );
    const focus = sessionSlots(
      input(
        { template: "upper", budget_min: 30 },
        {
          session_minutes: 45,
          supersets_allowed: false,
          focus_muscle_groups: ["back", "chest"],
        },
      ),
    );
    const setsOf = (r: typeof plain, pattern: string) =>
      r.session.slots
        .filter((s) => s.pattern.startsWith(pattern))
        .reduce((a, s) => a + s.sets_target, 0);
    expect(setsOf(focus, "pull_")).toBeGreaterThanOrEqual(
      setsOf(plain, "pull_"),
    );
  });
});

describe("sessionSlots: protected areas (B14, B14b, F72)", () => {
  test("medium knee load on the representative exercise: RIR >= 3 and reps >= 8", () => {
    for (const template of ALL) {
      const p = profile({
        protect_areas: ["knee"],
        primary_goal: "strength",
        strength_level: "advanced",
      });
      const r = sessionSlots({
        ...input({ template, budget_min: 150 }),
        profile: p,
        level: "advanced",
      });
      for (const s of r.session.slots) {
        const top = candidatesFor(s, p, CATALOG, [])[0];
        const t = traitsOf(BY_ID.get(top!.exercise_id)!);
        expect(t.area_load.knee?.level).not.toBe("high");
        if (
          t.area_load.knee?.level === "medium" &&
          s.target_rir !== null &&
          s.role !== "accessory"
        ) {
          expect(s.target_rir).toBeGreaterThanOrEqual(3);
          expect(s.reps_min).toBeGreaterThanOrEqual(8);
          expect(s.set_scheme).toBe("straight");
        }
      }
    }
  });
});

describe("mobility slots (F58, F59, F92, F93, U-b-20, OR-20)", () => {
  const both = {
    modules: {
      strength: true,
      running: true,
      mobility: false,
      morning_routine: false,
      mobility_sessions: false,
    },
  };

  test("strength plus running: warm-ups before leg days and runs need Art 7; feet without a routine", () => {
    const slots = mobilitySlots({
      profile: profile(both),
      strength_days: [1, 4],
      leg_days: [1],
      run_days: [2, 6],
      hard_run_days: [6],
    });
    const by = new Map(slots.map((s) => [s.mobility_slot_id, s]));
    expect(by.get("M-W-LEG")).toMatchObject({
      kind: "warmup",
      before: "leg_day",
      weekdays: [1],
      require_runner_type_7: true,
      pre_training: true,
    });
    expect(by.get("M-W-STR")).toMatchObject({
      weekdays: [4],
      require_runner_type_7: false,
    });
    expect(by.get("M-W-RUN")).toMatchObject({
      weekdays: [2],
      require_feet: true,
      require_runner_type_7: true,
    });
    expect(by.get("M-W-HARD")).toMatchObject({
      weekdays: [6],
      before: "hard_run",
    });
  });

  test("morning routine only on the user's weekdays and with feet for runners (R-F92-02, U-b-20)", () => {
    const p = profile({
      modules: {
        strength: true,
        running: true,
        mobility: true,
        morning_routine: true,
        mobility_sessions: true,
      },
      mobility: {
        stiff_areas: ["neck"],
        morning_minutes: 10,
        morning_weekdays: [5, 1, 3],
        sessions_per_week: 2,
        sessions_minutes: 20,
        placement: "after_strength",
      },
      run: {
        goal: "fitness" as never,
        race_date: null,
        race_distance_km: null,
        runs_per_week: 3,
        long_run_weekday: null,
        base_minutes_per_week: null,
        longest_run_4w_min: null,
        long_run_minutes_max: null,
        long_run_minutes_firm: null,
        run_level: null,
        run_gap: null,
      },
    });
    const slots = mobilitySlots({
      profile: p,
      strength_days: [1],
      leg_days: [],
      run_days: [3],
      hard_run_days: [],
    });
    const morning = slots.find((s) => s.kind === "morning")!;
    expect(morning).toMatchObject({
      weekdays: [1, 3, 5],
      minutes: 10,
      require_feet: true,
      require_runner_type_7: true,
    });
    expect(morning.areas[0]).toBe("neck");
    expect(morning.areas.length).toBeLessThanOrEqual(3);
    expect(slots.filter((s) => s.kind === "after_strength")).toHaveLength(2);
    // With a routine the run warm-up need not carry the foot exercise.
    expect(
      slots.find((s) => s.mobility_slot_id === "M-W-RUN")?.require_feet,
    ).toBe(false);
  });

  test("R-F60-02: a protected area gets no plan points; stiff areas come first", () => {
    const p = profile({
      job: "sitting",
      protect_areas: ["hip"],
      mobility: {
        stiff_areas: [],
        morning_minutes: 5,
        morning_weekdays: null,
        sessions_per_week: null,
        sessions_minutes: null,
        placement: null,
      },
    });
    expect(mobilityAreasOf(p, 5)).not.toContain("hips");
    const stiff = profile({
      protect_areas: ["hip"],
      mobility: {
        stiff_areas: ["hips"],
        morning_minutes: 5,
        morning_weekdays: null,
        sessions_per_week: null,
        sessions_minutes: null,
        placement: null,
      },
    });
    expect(mobilityAreasOf(stiff, 5)[0]).toBe("hips");
  });

  test("timing_use: before training only pre/both and holds <= 30 s (U-b-13, R-F59-01)", () => {
    const [warm] = mobilitySlots({
      profile: profile(both),
      strength_days: [],
      leg_days: [1],
      run_days: [],
      hard_run_days: [],
    });
    const r = mobilityCandidatesFor(warm!, MOBILITY_CATALOG);
    const byId = new Map(MOBILITY_CATALOG.map((m) => [m.id, m]));
    expect(r.ids.length).toBeGreaterThan(0);
    for (const id of r.ids) {
      const m = byId.get(id as never)!;
      expect(m.timing_use).not.toBe("post");
      if (m.mode === "hold") expect(m.min_s).toBeLessThanOrEqual(30);
    }
    expect([r.art7_calf, r.art7_hip]).toEqual([true, true]);
  });
});

describe("sessionSlots: invariants (fixed seeds)", () => {
  test("deterministic and independent of catalog order", () => {
    const a = sessionSlots(
      input({ template: "push", budget_min: 40 }, { session_minutes: 40 }),
    );
    const b = sessionSlots({
      ...input({ template: "push", budget_min: 40 }, { session_minutes: 40 }),
      catalog: [...CATALOG].reverse(),
    });
    expect(JSON.stringify(b)).toBe(JSON.stringify(a));
  });

  test("property: slot invariants over random profiles (mulberry32(SEED + i × 7919))", () => {
    const SEED = 20251205;
    const goals = [
      "muscle_gain",
      "strength",
      "fat_loss",
      "general_fitness",
      "endurance_running",
    ] as const;
    const envs: Array<[Place, string[]]> = [
      ["gym", []],
      ["home", []],
      ["home", ["dumbbells", "bench"]],
      ["home", ["kettlebell"]],
      ["outdoor", []],
    ];
    for (let i = 0; i < 80; i += 1) {
      const rand = mulberry32(SEED + i * 7919);
      const pick = <T>(xs: readonly T[]) =>
        xs[Math.floor(rand() * xs.length)] as T;
      const template = pick(ALL);
      const [place, equipment] = pick(envs);
      const minutes = 20 + Math.floor(rand() * 100);
      const level = pick(["beginner", "intermediate", "advanced"] as const);
      const p = {
        primary_goal: pick(goals),
        strength_level: level,
        session_minutes: minutes,
        environment: place,
        equipment,
        protect_areas: (
          ["knee", "shoulder", "lower_back", "ankle"] as const
        ).filter(() => rand() < 0.25),
        supersets_allowed: rand() < 0.8,
      };
      const r = sessionSlots(
        input(
          {
            template,
            budget_min: minutes,
            place,
            cardio_finisher_min: rand() < 0.3 ? 15 : null,
            wave_day: pick(["A", "B", null] as const),
            leg_load: template.endsWith("light") ? "light" : "heavy",
          },
          p,
        ),
      );
      const ids = r.session.slots.map((s) => s.slot_id);
      expect(new Set(ids).size).toBe(ids.length);
      // Main never dropped by time when it had a candidate.
      const mainSpec = TEMPLATE_SLOTS[template][0]!;
      if (
        mainSpec.role === "main" &&
        !r.notices.some((n) => n.data.slot_id === "S1-1")
      )
        expect(ids[0]).toBe("S1-1");
      expect(r.time.budget_ratio).not.toBeNull();
      for (const s of r.session.slots) {
        if (s.target_rir !== null)
          expect(s.target_rir).toBeLessThanOrEqual(PLANNER_TARGET_RIR_MAX);
        if (s.superset_with === null)
          expect(s.rest_s).toBeGreaterThanOrEqual(REST_MIN_S);
        if (s.superset_with !== null && p.primary_goal === "strength")
          expect(s.role).not.toBe("main");
        if (s.set_scheme === "top_backoff")
          expect([
            level !== "beginner",
            r.session.wave_day !== "B",
            s.role,
          ]).toEqual([true, true, "main"]);
        expect(
          candidatesFor(s, profile(p), CATALOG, []).length,
        ).toBeGreaterThan(0);
      }
      if (!p.supersets_allowed) expect(r.session.superset_pairs).toEqual([]);
    }
  });
});
