/**
 * Volume rules of the plan check (ARN-WP W3-04, `rules-volume.ts`; Handbuch
 * 5.3, E6 2.4, 2.13 "Satztoleranz", G-1, G-11, G-20, G-22, U-a-10, U-b-8,
 * U-b-31; E5 1.5, 1.6; OR-55 F3/F5, OR-58, OR-60, OR-61 Nr. 3).
 *
 * Every code fires once and stays quiet once. Planned cases derive their
 * numbers from the planner's own week (T, tolerance, skeleton day), never
 * from fixed planner numbers; boundary cases of E5 1.6 use a synthetic plan
 * against a set T.
 */
import { describe, expect, test } from "vitest";
import { specOf } from "../src/analytics/plan-rules/codes";
import {
  deriveRuleInput,
  evaluatePlanWith,
} from "../src/analytics/plan-rules/evaluate";
import { drawbackOf } from "../src/analytics/plan-rules/overrides";
import { RUN_RULES } from "../src/analytics/plan-rules/rules-run";
import { TIME_RULES } from "../src/analytics/plan-rules/rules-time";
import {
  ANALYSIS_VOLUME_MIN_SETS,
  VOLUME_RULES,
  volumeCounter,
} from "../src/analytics/plan-rules/rules-volume";
import { candidatesFor } from "../src/analytics/planner/candidates";
import {
  FOCUS_MARGIN_SETS,
  LEG_DAY_CAP_HEAVY,
  LEG_DAY_CAP_HEAVY_BEGINNER,
  SESSION_GROUP_OVERLOAD_HINT,
  SESSION_WORKING_SETS_MAX,
  SETS_BELOW_MINIMUM_HINT,
} from "../src/analytics/planner/constants";
import { traitsOf } from "../src/analytics/planner/exercise-traits";
import { toleranceOf } from "../src/analytics/planner/template-volume";
import type {
  CheckContext,
  EvaluationResult,
  IsoWeekday,
  Override,
  PlannerProfile,
  PlanRule,
  PlanRuleCode,
  PlanUnderCheck,
  RuleInput,
  StoredScaffold,
  VolumeGroup,
  WeekScaffold,
} from "../src/analytics/planner/types";
import {
  PLANNER_VERSION,
  PLAN_RULES_VERSION,
  SESSION_TIME_VERSION,
} from "../src/analytics/planner/version";
import { planWeek, standardStateFor } from "../src/analytics/planner/week";
import {
  B_CASES,
  CATALOG,
  MON,
  p0,
  plan,
  withRun,
} from "./analytics-week-planner-fixtures";
import {
  expectFindingTextsOk,
  expectRuleTextsOk,
} from "./helpers/plan-rules-text";

type Planned = Extract<StoredScaffold, { kind: "planned" }>;
type Session = PlanUnderCheck["sessions"][number];
type Item = Session["items"][number];
type Raw = ReturnType<PlanRule["check"]>[number];

/* ------------------------------------------------------------ builders */

const ctx = (over: Partial<CheckContext> = {}): CheckContext => ({
  week_state: null,
  version_state: "draft",
  hints_already_reported: [],
  ...over,
});

function scaffoldOf(
  profile: PlannerProfile,
  start = MON,
  mode: Parameters<typeof plan>[1] = "onboarding",
): Planned {
  const template = plan(profile, mode);
  const standard_week = planWeek(
    template,
    standardStateFor(template, start),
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
    bindings: Object.fromEntries([
      ...template.sessions.map((s) => [
        `s:${s.session_key}`,
        `sess-${s.session_key}`,
      ]),
      ...template.runs.map((r) => [
        `r:${r.run_slot_id}`,
        `run-${r.run_slot_id}`,
      ]),
    ]),
    created_at_utc: "2026-12-01T00:00:00.000Z",
  };
}

const row = (id: string) => {
  const found = CATALOG.find((e) => e.exercise_id === id);
  if (found === undefined) throw new Error(`no catalog row ${id}`);
  return found;
};

let counter = 0;
/** A catalog position; `slot_id` null unless given. */
function itemOf(
  id: string,
  sets: number | null,
  over: Partial<Item> = {},
): Item {
  const r = row(id);
  return {
    plan_item_id: `${id}-${(counter += 1)}`,
    slot_id: null,
    exercise_id: r.exercise_id,
    traits: traitsOf(r),
    catalog: {
      known: true,
      kind: r.kind,
      level: r.level,
      needs: r.needs,
      execution_mode: r.default_execution_mode,
    },
    primary_muscles: r.primary_muscles,
    secondary_muscles: r.secondary_muscles,
    role: "accessory",
    sets,
    reps_min: 8,
    reps_max: 12,
    target_seconds: null,
    target_rir: 2,
    rest_seconds: 90,
    set_scheme: null,
    superset_group: null,
    exercise_order: 1,
    ...over,
  };
}

/**
 * The planner's plan: per slot the representative (else the first
 * candidate) with the week's sets (else the template's).
 */
function planOf(
  scaffold: Planned,
  week: WeekScaffold = scaffold.standard_week,
): PlanUnderCheck {
  const t = scaffold.template;
  return {
    plan_version_id: "pv-1",
    days_per_week: scaffold.profile.days_per_week,
    sessions: t.sessions.map((session) => {
      const day = week.days.find(
        (d) => d.strength?.session_key === session.session_key,
      );
      return {
        session_id: `sess-${session.session_key}`,
        session_name: session.name_de,
        weekday: session.weekday,
        cardio_finisher_min: session.cardio_finisher_min,
        items: session.slots.flatMap((slot, index) => {
          const id =
            slot.representative_id ??
            candidatesFor(slot, scaffold.profile, CATALOG, [])[0]?.exercise_id;
          if (id === undefined || id === null) return [];
          const sets =
            day?.strength?.slots.find((x) => x.slot_id === slot.slot_id)
              ?.sets_target ?? slot.sets_target;
          return [
            {
              ...itemOf(id, sets),
              plan_item_id: `${session.session_key}-${index + 1}`,
              slot_id: slot.slot_id,
              role: slot.role,
              reps_min: slot.reps_min,
              reps_max: slot.reps_max,
              target_seconds: slot.target_seconds,
              target_rir: slot.target_rir,
              rest_seconds: slot.rest_s,
              exercise_order: index + 1,
            },
          ];
        }),
      };
    }),
    runs: t.runs.map((r) => ({
      session_id: `run-${r.run_slot_id}`,
      run_type: r.run_type,
      weekday: r.weekday,
      minutes: r.minutes_max,
      work_s: null,
      placement: r.placement,
      after_session_id:
        r.after_session_key === null ? null : `sess-${r.after_session_key}`,
      same_day_split: false,
      is_race: r.is_race,
    })),
    cardio: t.cardio.map((c) => ({
      session_id: `cardio-${c.cardio_slot_id}`,
      weekday: c.weekday,
      minutes: c.minutes,
      intensity: c.intensity,
      modality: c.modality,
    })),
    mobility: [],
  };
}

/** A plan of free sessions (not bound to the scaffold, so no slot matches). */
function freePlan(
  sessions: Array<{ id?: string; weekday?: IsoWeekday | null; items: Item[] }>,
): PlanUnderCheck {
  return {
    plan_version_id: "pv-free",
    days_per_week: sessions.length,
    sessions: sessions.map((s, i) => ({
      session_id: s.id ?? `free-${i + 1}`,
      session_name: `Einheit ${String.fromCharCode(65 + i)}`,
      weekday:
        s.weekday === undefined ? ((i * 2 + 1) as IsoWeekday) : s.weekday,
      cardio_finisher_min: null,
      items: s.items.map((it, k) => ({ ...it, exercise_order: k + 1 })),
    })),
    runs: [],
    cardio: [],
    mobility: [],
  };
}

/** Derived input with an optional replaced week (synthetic T). */
function inputOf(
  p: PlanUnderCheck,
  scaffold: Planned | null,
  profile: PlannerProfile | null,
  week?: Partial<WeekScaffold>,
  c: CheckContext = ctx(),
): RuleInput {
  const base = deriveRuleInput(p, scaffold, profile, c);
  return week === undefined || base.week === null
    ? base
    : { ...base, week: { ...base.week, ...week } };
}

/** Fractional sets of a group in the planner's standard week (slot credits × week sets). */
function plannerSets(
  scaffold: Planned,
  profile: PlannerProfile,
  group: string,
): number {
  const week = planWeek(
    scaffold.template,
    standardStateFor(scaffold.template, MON),
    profile,
  );
  let sum = 0;
  for (const d of week.days) {
    if (d.skipped || d.strength === null) continue;
    const session = scaffold.template.sessions.find(
      (s) => s.session_key === d.strength!.session_key,
    )!;
    for (const slot of d.strength.slots) {
      const credits = (session.slots.find((s) => s.slot_id === slot.slot_id)
        ?.group_credits ?? {}) as Record<string, number>;
      sum += (credits[group] ?? 0) * slot.sets_target;
    }
  }
  return sum;
}

const check = (rules: readonly PlanRule[], input: RuleInput): Raw[] =>
  rules.flatMap((r) => r.check(input));
const of = (raws: readonly Raw[], code: PlanRuleCode) =>
  raws.filter((f) => f.code === code);
const evaluate = (
  p: PlanUnderCheck,
  scaffold: StoredScaffold | null,
  profile: PlannerProfile | null,
  overrides: Override[] = [],
  c: CheckContext = ctx(),
): EvaluationResult =>
  evaluatePlanWith(VOLUME_RULES, p, scaffold, profile, overrides, c);

const seen: Array<{
  code: string;
  message_de: string;
  fix_hint_de: string | null;
  drawback_de: string | null;
}> = [];
const keep = (r: EvaluationResult) => {
  seen.push(...r.findings);
  return r;
};

const P0 = p0();
const S0 = scaffoldOf(P0);
const PLAN0 = planOf(S0);
const T0 = S0.standard_week.weekly_sets_target;
/** A group of the week with a target and a primary single-group item in the plan. */
const CHEST: VolumeGroup = "chest";

/* ------------------------------------------------------------ tests */

describe("register texts of the volume rules (OR-58 Nr. 5)", () => {
  test("every code text is one short sentence without digits or promises", () => {
    expectRuleTextsOk(VOLUME_RULES);
    expect(VOLUME_RULES.flatMap((r) => r.codes)).toHaveLength(12);
  });
});

describe("the planner's own plan raises no block (E6 2.13 Prüfsatz)", () => {
  test("B cases: no hard or overridable finding of the 26 W3-04 codes (focus aside, OR-60 b)", () => {
    const rules = [...VOLUME_RULES, ...TIME_RULES, ...RUN_RULES];
    let checked = 0;
    for (const bc of B_CASES) {
      const t = plan(bc.profile, bc.mode);
      if (t.status !== "ok") continue;
      const scaffold = scaffoldOf(bc.profile, bc.start ?? MON, bc.mode);
      const r = evaluatePlanWith(
        rules,
        planOf(scaffold),
        scaffold,
        bc.profile,
        [],
        ctx(),
      );
      const blocks = r.findings.filter(
        (f) => f.class !== "hint" && f.code !== "focus_not_emphasised",
      );
      expect(
        blocks.map((f) => f.code),
        bc.id,
      ).toEqual([]);
      expectFindingTextsOk(r.findings);
      checked += 1;
    }
    expect(checked).toBeGreaterThan(10);
  });
});

describe("weekly_sets_out_of_tolerance (R-F75-27, R-F80-04, R-F80-11, U-b-8)", () => {
  test("planner plan: inside the tolerance of the week's T", () => {
    const r = keep(evaluate(PLAN0, S0, P0));
    expect(r.findings.map((f) => f.code)).not.toContain(
      "weekly_sets_out_of_tolerance",
    );
  });

  test("raising a chest slot above T + d blocks with data.value; lowering below T − d blocks without", () => {
    const T = T0[CHEST] as number;
    const d = toleranceOf(T);
    const sessions = PLAN0.sessions.map((s) => ({
      ...s,
      items: s.items.map((i) => ({ ...i })),
    }));
    const chestItem = sessions
      .flatMap((s) => s.items)
      .find((i) => i.primary_muscles.includes("chest"));
    expect(chestItem).toBeDefined();
    const base = evaluate(PLAN0, S0, P0).weekly_sets[CHEST] as number;
    (chestItem as Item).sets =
      (chestItem!.sets as number) + Math.ceil(T + d - base) + 1;
    const up = keep(evaluate({ ...PLAN0, sessions }, S0, P0));
    const above = up.findings.find(
      (f) => f.code === "weekly_sets_out_of_tolerance",
    );
    expect(above?.scope).toEqual({ muscle_group: CHEST });
    expect(above?.class).toBe("overridable");
    expect(typeof above?.data.value).toBe("number");
    expect(above?.data.value as number).toBeGreaterThan(Math.min(T + d, 20));

    const low = freePlan([{ items: [itemOf("pec-deck", T - d - 1)] }]);
    const raws = of(
      check(
        VOLUME_RULES,
        inputOf(low, S0, P0, { weekly_sets_target: { [CHEST]: T } }),
      ),
      "weekly_sets_out_of_tolerance",
    );
    expect(raws.map((f) => f.scope)).toEqual([{ muscle_group: CHEST }]);
    expect(raws[0]!.data.value).toBeUndefined();
  });

  test("a re-entry week counts the week's sets of the own plan; raised sets count as stored (W3-01c)", () => {
    const profile = p0({ strength_last_training: "gt12m", days_per_week: 4 });
    const sc = scaffoldOf(profile);
    const first = {
      ...standardStateFor(sc.template, MON),
      plan_start_date: MON,
      today_local: MON,
      run_block_start_date: null,
    };
    const c = ctx({ week_state: first });
    const week = planWeek(sc.template, first, profile);
    expect(week.modifiers).toContain("reentry_strength");
    const T = week.weekly_sets_target[CHEST] as number;
    expect(T).toBeLessThan(
      sc.standard_week.weekly_sets_target[CHEST] as number,
    );
    // The plan as created (standard week): the week's sets count, no block.
    const own = planOf(sc);
    const input = inputOf(own, sc, profile, undefined, c);
    expect(
      of(check(VOLUME_RULES, input), "weekly_sets_out_of_tolerance"),
    ).toEqual([]);
    expect(input.weekly_sets[CHEST]).toEqual(
      volumeCounter(input).setsOf(own.sessions.flatMap((s) => s.items))[CHEST],
    );
    // The user raised every chest position by one set: stored sets count.
    const raised = structuredClone(own);
    for (const item of raised.sessions.flatMap((s) => s.items))
      if (item.primary_muscles.includes("chest") && item.sets !== null)
        item.sets += 1;
    const found = of(
      check(VOLUME_RULES, inputOf(raised, sc, profile, undefined, c)),
      "weekly_sets_out_of_tolerance",
    ).find((f) => f.scope.muscle_group === CHEST);
    expect(found?.data.value as number).toBeGreaterThan(
      Math.min(T + toleranceOf(T), 20),
    );
  });

  test("E5 1.6: T = 12, d = 2: 10 and 14 pass, 9 and 15 block; above 20 only by override", () => {
    const at = (sets: number, T = 12, id = "pec-deck") =>
      of(
        check(
          VOLUME_RULES,
          inputOf(freePlan([{ items: [itemOf(id, sets)] }]), S0, P0, {
            weekly_sets_target: { [CHEST]: T },
          }),
        ),
        "weekly_sets_out_of_tolerance",
      ).filter((f) => f.scope.muscle_group === CHEST).length;
    expect(toleranceOf(12)).toBe(2);
    expect([at(10), at(14)]).toEqual([0, 0]);
    expect([at(9), at(15)]).toEqual([1, 1]);
    // T = 18: d = 3, upper bound min(21, 20) = 20 (U-b-8).
    expect([at(20, 18), at(21, 18)]).toEqual([0, 1]);
    // A group without a week target (arms): only above 20 (R-F80-11).
    const arms = (sets: number) =>
      of(
        check(
          VOLUME_RULES,
          inputOf(
            freePlan([{ items: [itemOf("ez-bar-curl", sets)] }]),
            S0,
            P0,
            {
              weekly_sets_target: { [CHEST]: 0 },
            },
          ),
        ),
        "weekly_sets_out_of_tolerance",
      ).filter((f) => f.scope.muscle_group === "arms").length;
    expect([arms(20), arms(21)]).toEqual([0, 1]);
    // OR-64 Nr. 2: only primary credits count; 44 bench sets give arms 22
    // as secondary credit (0.5 each): no block, while 21 direct curl sets do.
    const secondary = of(
      check(
        VOLUME_RULES,
        inputOf(
          freePlan([{ items: [itemOf("dumbbell-bench-press", 44)] }]),
          S0,
          P0,
          { weekly_sets_target: { [CHEST]: 0 } },
        ),
      ),
      "weekly_sets_out_of_tolerance",
    ).filter((f) => f.scope.muscle_group === "arms");
    expect(secondary).toEqual([]);
  });

  test("race week (OR-55 F3, OR-64 Nr. 5): the standard week's tolerance also holds, for chest and for the leg chains", () => {
    const widened = (
      group: VolumeGroup,
      itemId: string,
      sets: number,
      notice: boolean,
      standard = 12,
      weekT = 6,
    ): number => {
      const scaffold: Planned = {
        ...S0,
        template: {
          ...S0.template,
          weekly_sets: {
            ...S0.template.weekly_sets,
            [group]: {
              target: standard,
              allowed_min: standard - 2,
              allowed_max: standard + 2,
              range_min: 8,
              range_max: 16,
            },
          },
        },
      };
      const week = {
        weekly_sets_target: { [group]: weekT },
        notices: notice
          ? [{ code: "race_day_units_dropped" as const, data: {} }]
          : [],
      };
      return of(
        check(
          VOLUME_RULES,
          inputOf(
            freePlan([{ items: [itemOf(itemId, sets)] }]),
            scaffold,
            P0,
            week,
          ),
        ),
        "weekly_sets_out_of_tolerance",
      ).filter((f) => f.scope.muscle_group === group).length;
    };
    // T = 6 (d = 2) allows 4..8; the standard 12 allows up to 14.
    expect(widened("chest", "pec-deck", 13, false)).toBe(1);
    expect(widened("chest", "pec-deck", 13, true)).toBe(0);
    expect(widened("chest", "pec-deck", 15, true)).toBe(1);
    // The other way round: standard 6 (4..8), the week's T 12 (10..14): 5 passes only in a race week.
    expect(widened("chest", "pec-deck", 5, false, 6, 12)).toBe(1);
    expect(widened("chest", "pec-deck", 5, true, 6, 12)).toBe(0);
    expect(widened("legs_front", "leg-extension", 13, false)).toBe(1);
    expect(widened("legs_front", "leg-extension", 13, true)).toBe(0);
    expect(widened("legs_back", "leg-curl", 13, false)).toBe(1);
    expect(widened("legs_back", "leg-curl", 13, true)).toBe(0);
  });

  test("an override with the full scope covers the finding; a smaller value does not", () => {
    const sessions = PLAN0.sessions.map((s) => ({
      ...s,
      items: s.items.map((i) =>
        i.primary_muscles.includes("chest")
          ? { ...i, sets: (i.sets ?? 0) + 6 }
          : i,
      ),
    }));
    const p = { ...PLAN0, sessions };
    const open = keep(evaluate(p, S0, P0));
    const f = open.findings.find(
      (x) => x.code === "weekly_sets_out_of_tolerance",
    );
    expect(f?.status).toBe("open");
    expect(open.passes).toBe(false);
    const scope = { muscle_group: f!.scope.muscle_group };
    expect(Object.keys(scope)).toEqual(
      specOf("weekly_sets_out_of_tolerance").overridable_scope,
    );
    const override = (value?: number): Override => ({
      code: "weekly_sets_out_of_tolerance",
      scope,
      user_wording: "Ich will mehr Brust trainieren.",
      ...(value === undefined ? {} : { value }),
      drawback_de: drawbackOf("weekly_sets_out_of_tolerance", scope),
      created_at: "2026-12-01T10:00:00.000Z",
      plan_version: "pv-1",
    });
    const covered = keep(
      evaluate(p, S0, P0, [override(f!.data.value as number)]),
    );
    const g = covered.findings.find(
      (x) => x.code === "weekly_sets_out_of_tolerance",
    );
    expect(g?.status).toBe("overridden_pending");
    expect(covered.unused_overrides).toEqual([]);
    const tooSmall = evaluate(p, S0, P0, [
      override((f!.data.value as number) - 1),
    ]);
    expect(
      tooSmall.findings.find((x) => x.code === "weekly_sets_out_of_tolerance")
        ?.status,
    ).toBe("open");
    expect(tooSmall.unused_overrides).toEqual([0]);
  });
});

describe("weekly_sets_below_minimum and volume_below_range (G-11, R-F64-03/-04, U-b-31)", () => {
  const groupHints = (raws: Raw[], group: VolumeGroup) =>
    raws
      .filter(
        (f) =>
          (f.code === "weekly_sets_below_minimum" ||
            f.code === "volume_below_range") &&
          f.scope.muscle_group === group,
      )
      .map((f) => f.code);
  // 3 chest-only sets plus one set with chest as secondary muscle (0.5): 3.5.
  const halfChest = CATALOG.find(
    (e) =>
      e.secondary_muscles.includes("chest") &&
      !e.primary_muscles.includes("chest") &&
      e.primary_muscles.length === 1 &&
      e.secondary_muscles.length === 1,
  );

  test("E5 1.6: 3.5 sets is below the minimum, 4.0 is not; one volume hint per group", () => {
    expect(halfChest).toBeDefined();
    const week = { weekly_sets_target: { [CHEST]: 6 } };
    const of35 = freePlan([
      { items: [itemOf("pec-deck", 3), itemOf(halfChest!.exercise_id, 1)] },
    ]);
    const of40 = freePlan([{ items: [itemOf("pec-deck", 4)] }]);
    const r35 = check(VOLUME_RULES, inputOf(of35, S0, P0, week));
    const r40 = check(VOLUME_RULES, inputOf(of40, S0, P0, week));
    expect(of(r35, "weekly_sets_below_minimum")[0]?.data.value).toBe(3.5);
    expect(groupHints(r35, CHEST)).toEqual(["weekly_sets_below_minimum"]);
    expect(SETS_BELOW_MINIMUM_HINT).toBe(4);
    // 4.0 is below the F19 range of the template, so the one hint is volume_below_range.
    expect(groupHints(r40, CHEST)).toEqual(["volume_below_range"]);
  });

  test("planned: below the F19 lower bound is a hint, at the lower bound nothing", () => {
    const rangeMin = S0.template.weekly_sets[CHEST]!.range_min;
    const week = { weekly_sets_target: { [CHEST]: rangeMin } };
    const below = check(
      VOLUME_RULES,
      inputOf(
        freePlan([{ items: [itemOf("pec-deck", rangeMin - 1)] }]),
        S0,
        P0,
        week,
      ),
    );
    const at = check(
      VOLUME_RULES,
      inputOf(
        freePlan([{ items: [itemOf("pec-deck", rangeMin)] }]),
        S0,
        P0,
        week,
      ),
    );
    expect(groupHints(below, CHEST)).toEqual(["volume_below_range"]);
    expect(of(below, "volume_below_range")[0]?.data.value).toBe(rangeMin - 1);
    expect(groupHints(at, CHEST)).toEqual([]);
  });

  test("analysis mode: fixed threshold 6 for the main groups, shown with weight 3 (OR-55 F5)", () => {
    const own = (chest: number) =>
      freePlan([
        {
          items: [
            itemOf("pec-deck", chest),
            itemOf("straight-arm-pulldown", 8),
            itemOf("lateral-raise", 8),
            itemOf("leg-extension", 4),
            itemOf("leg-curl", 4),
          ],
        },
      ]);
    expect(ANALYSIS_VOLUME_MIN_SETS).toBe(6);
    const five = keep(evaluate(own(5), null, null));
    const six = evaluate(own(6), null, null);
    expect(five.mode).toBe("analysis");
    const f = five.findings.filter((x) => x.code === "volume_below_range");
    expect(f.map((x) => x.scope)).toEqual([{ muscle_group: CHEST }]);
    expect(f[0]?.status).toBe("analysis");
    expect(six.findings.filter((x) => x.code === "volume_below_range")).toEqual(
      [],
    );
    // Below 4 the analysis still speaks through volume_below_range (weekly_sets_below_minimum has no weight).
    const two = evaluate(own(2), null, null);
    expect(two.findings.map((x) => x.code)).toEqual(["volume_below_range"]);
  });

  test("ramp week: no volume hint for a group the ramp lowered (OR-61 Nr. 3); without the notice it would be one", () => {
    const beginner = p0({ strength_level: "beginner", days_per_week: 3 });
    const t = plan(beginner, "rebuild");
    const scaffold = { ...scaffoldOf(beginner), template: t };
    const state = { ...standardStateFor(t, MON), plan_start_date: MON };
    const week = planWeek(t, state, beginner);
    expect(week.modifiers).toContain("ramp");
    const ramped = (week.notices ?? [])
      .filter((n) => n.code === "ramp_below_range")
      .map((n) => String(n.data.group) as VolumeGroup);
    expect(ramped.length).toBeGreaterThan(0);
    const p = planOf(scaffold, week);
    const c = ctx({ week_state: state });
    const r = keep(evaluate(p, scaffold, beginner, [], c));
    for (const g of ramped)
      expect(
        r.findings.filter(
          (f) =>
            (f.code === "volume_below_range" ||
              f.code === "weekly_sets_below_minimum") &&
            f.scope.muscle_group === g,
        ),
        g,
      ).toEqual([]);
    expect(r.findings.filter((f) => f.class !== "hint")).toEqual([]);
    // Mutation: the same week without the notice reports the shortfall.
    const withoutNotice = check(
      VOLUME_RULES,
      inputOf(p, scaffold, beginner, { notices: [] }, c),
    );
    for (const g of ramped)
      expect(groupHints(withoutNotice, g).length, g).toBe(1);
  });
});

describe("focus_not_emphasised (R-F20-06, R-F80-06, U-a-10, E5 B18)", () => {
  const focusPlan = (chest: number) =>
    freePlan([
      {
        items: [
          itemOf("pec-deck", chest),
          itemOf("straight-arm-pulldown", 12),
          itemOf("lateral-raise", 12),
        ],
      },
    ]);
  const week = { weekly_sets_target: { chest: 14, back: 12, shoulders: 12 } };
  const at = (chest: number, focus: string[]) =>
    of(
      check(
        VOLUME_RULES,
        inputOf(focusPlan(chest), S0, p0({ focus_muscle_groups: focus }), week),
      ),
      "focus_not_emphasised",
    );

  test("chest 13 at median 12 blocks, 14 does not", () => {
    expect(FOCUS_MARGIN_SETS).toBe(2);
    const f = at(13, ["chest"]);
    expect(f.map((x) => x.scope)).toEqual([{ muscle_group: "chest" }]);
    expect(f[0]!.data).toMatchObject({ median: 12, margin: 2, value: 13 });
    expect(at(14, ["chest"])).toEqual([]);
  });

  test("more than two focus groups halve the bonus: margin 1, so 13 passes and 12 blocks", () => {
    expect(at(13, ["chest", "arms", "core"])).toEqual([]);
    expect(at(12, ["chest", "arms", "core"]).length).toBe(1);
  });

  test("OR-64 Nr. 3: the margin is the bonus the planner granted; a capped bonus lowers it, the notice keeps the full margin", () => {
    const profile = p0({ focus_muscle_groups: ["chest"] });
    const base = scaffoldOf(profile);
    const withTargets = (chest: number, other: number): Planned => ({
      ...base,
      template: {
        ...base.template,
        notices: base.template.notices.filter(
          (n) => n.code !== "focus_margin_unreachable",
        ),
        weekly_sets: {
          ...base.template.weekly_sets,
          chest: { ...base.template.weekly_sets.chest!, target: chest },
          back: { ...base.template.weekly_sets.back!, target: other },
          shoulders: {
            ...base.template.weekly_sets.shoulders!,
            target: other,
          },
        },
      },
    });
    const run = (scaffold: Planned, chest: number) =>
      of(
        check(VOLUME_RULES, inputOf(focusPlan(chest), scaffold, profile, week)),
        "focus_not_emphasised",
      ).length;
    // Bonus 2 granted (14 vs 12): margin 2, so chest 13 at median 12 blocks.
    expect(run(withTargets(14, 12), 13)).toBe(1);
    // Bonus capped at 1 (13 vs 12): margin 1, so 13 passes and 12 blocks.
    expect(run(withTargets(13, 12), 13)).toBe(0);
    expect(run(withTargets(13, 12), 12)).toBe(1);
    // With the planner notice the full margin stays (OR-60 b) where the plan
    // lies below the planner week's sets (OR-69, the user cut sets).
    const capped = withTargets(13, 12);
    const unreachable: Planned = {
      ...capped,
      template: {
        ...capped.template,
        notices: [
          {
            code: "focus_margin_unreachable",
            data: { group: "chest", sets: 13, median: 12, margin: 2 },
          },
        ],
      },
    };
    const own = plannerSets(unreachable, profile, "chest");
    expect(own).toBeGreaterThan(13);
    expect(run(unreachable, 13)).toBe(1);
    expect(
      of(
        check(VOLUME_RULES, inputOf(focusPlan(13), unreachable, profile, week)),
        "focus_not_emphasised",
      )[0]!.data,
    ).toMatchObject({ margin: 2 });
  });

  describe("OR-69, OR-72 Nr. 2: focus_margin_unreachable on the planner's own level", () => {
    const profile = p0({ focus_muscle_groups: ["chest"] });
    const base = scaffoldOf(profile);
    const own = Math.round(plannerSets(base, profile, "chest"));
    const back = Math.round(plannerSets(base, profile, "back"));
    const shoulders = Math.round(plannerSets(base, profile, "shoulders"));
    const week = {
      weekly_sets_target: { chest: own, back, shoulders },
    };
    const plan = (c: number, b: number, s: number) =>
      freePlan([
        {
          items: [
            itemOf("pec-deck", c),
            itemOf("straight-arm-pulldown", b),
            itemOf("lateral-raise", s),
          ],
        },
      ]);
    const withNotice = (group: string): Planned => ({
      ...base,
      template: {
        ...base.template,
        notices: [
          ...base.template.notices.filter(
            (n) => n.code !== "focus_margin_unreachable",
          ),
          {
            code: "focus_margin_unreachable",
            data: { group, sets: own, median: back, margin: 2 },
          },
        ],
      },
    });
    const found = (scaffold: Planned, c: number, b: number, s: number) =>
      of(
        check(VOLUME_RULES, inputOf(plan(c, b, s), scaffold, profile, week)),
        "focus_not_emphasised",
      );

    test("the planner's own level misses median + 2, so the case is real", () => {
      expect(own).toBeLessThan((back + shoulders) / 2 + FOCUS_MARGIN_SETS);
      expect(own).toBeGreaterThanOrEqual(1);
    });

    test("focus and the other groups at the planner's level: no blocking finding", () => {
      expect(found(withNotice("chest"), own, back, shoulders)).toEqual([]);
    });

    test("the focus cut one set below the planner's level: the finding stays with the full margin", () => {
      const f = found(withNotice("chest"), own - 1, back, shoulders);
      expect(f.length).toBe(1);
      expect(f[0]!.data).toMatchObject({ margin: FOCUS_MARGIN_SETS });
    });

    test("other groups raised above the planner week's median, focus at the planner's level: the finding stays overridable", () => {
      const f = found(withNotice("chest"), own, back + 2, shoulders + 2);
      expect(f.length).toBe(1);
      expect(specOf("focus_not_emphasised").class).toBe("overridable");
    });
  });

  test("without a focus nothing; the planner's focus plan through evaluate is overridable at most", () => {
    expect(at(10, [])).toEqual([]);
    const focus = p0({ focus_muscle_groups: ["chest"] });
    const scaffold = scaffoldOf(focus);
    const r = keep(evaluate(planOf(scaffold), scaffold, focus));
    const margin = scaffold.template.notices.some(
      (n) => n.code === "focus_margin_unreachable",
    );
    expect(r.findings.some((f) => f.code === "focus_not_emphasised")).toBe(
      margin,
    );
  });
});

describe("leg_load_above_skeleton and heavy_leg_sets_range (R-F75-26, R-F80-07, G-20, R-F23-04)", () => {
  test("heavy legs on a skeleton day without legs block with weekday and session; less is allowed", () => {
    const noneDay = S0.template.days.find(
      (d) =>
        d.leg_load === "none" &&
        PLAN0.sessions.some((s) => s.weekday === d.weekday),
    );
    expect(noneDay).toBeDefined();
    const sessions = PLAN0.sessions.map((s) =>
      s.weekday === noneDay!.weekday
        ? {
            ...s,
            items: [...s.items, itemOf("leg-extension", 6, { target_rir: 3 })],
          }
        : s,
    );
    const r = keep(evaluate({ ...PLAN0, sessions }, S0, P0));
    const f = r.findings.filter((x) => x.code === "leg_load_above_skeleton");
    const session = sessions.find((s) => s.weekday === noneDay!.weekday)!;
    expect(f.map((x) => x.scope)).toEqual([
      { weekday: noneDay!.weekday, session_id: session.session_id },
    ]);
    expect(Object.keys(f[0]!.scope).sort()).toEqual(
      [...(specOf("leg_load_above_skeleton").overridable_scope ?? [])].sort(),
    );
    // Lower than the skeleton: no leg exercises at all on the heavy days.
    const lighter = PLAN0.sessions.map((s) => ({
      ...s,
      items: s.items.filter(
        (i) =>
          !i.primary_muscles.some((m) =>
            [
              "quads",
              "hamstrings",
              "glutes",
              "adductors",
              "abductors",
            ].includes(m),
          ),
      ),
    }));
    expect(
      evaluate({ ...PLAN0, sessions: lighter }, S0, P0).findings.filter(
        (x) => x.code === "leg_load_above_skeleton",
      ),
    ).toEqual([]);
    expect(
      evaluate(PLAN0, S0, P0).findings.filter(
        (x) => x.code === "leg_load_above_skeleton",
      ),
    ).toEqual([]);
  });

  test("a heavy day above 16 leg sets is a hint, a beginner's above 10", () => {
    const day = (sets: number) =>
      freePlan([{ weekday: 1, items: [itemOf("leg-extension", sets)] }]);
    const hint = (sets: number, profile: PlannerProfile) =>
      of(
        check(VOLUME_RULES, inputOf(day(sets), null, profile)),
        "heavy_leg_sets_range",
      );
    expect(hint(LEG_DAY_CAP_HEAVY, P0)).toEqual([]);
    const f = hint(LEG_DAY_CAP_HEAVY + 1, P0);
    expect(f.map((x) => x.scope)).toEqual([{ weekday: 1 }]);
    expect(f[0]!.data.value).toBe(LEG_DAY_CAP_HEAVY + 1);
    const beginner = p0({ strength_level: "beginner" });
    expect(hint(LEG_DAY_CAP_HEAVY_BEGINNER, beginner)).toEqual([]);
    expect(hint(LEG_DAY_CAP_HEAVY_BEGINNER + 1, beginner).length).toBe(1);
  });
});

describe("session_group_overload and session_sets_max (R-F23-02, R-F23-05)", () => {
  test("more than 12 sets of one group in a session is a hint, 12 is not", () => {
    const at = (sets: number) =>
      of(
        check(
          VOLUME_RULES,
          inputOf(
            freePlan([{ id: "a", items: [itemOf("pec-deck", sets)] }]),
            null,
            P0,
          ),
        ),
        "session_group_overload",
      );
    expect(at(SESSION_GROUP_OVERLOAD_HINT)).toEqual([]);
    expect(at(SESSION_GROUP_OVERLOAD_HINT + 1).map((f) => f.scope)).toEqual([
      { session_id: "a", muscle_group: "chest" },
    ]);
  });

  test("more than 30 working sets in a session is a hint, 30 is not", () => {
    const at = (last: number) =>
      of(
        check(
          VOLUME_RULES,
          inputOf(
            freePlan([
              {
                id: "a",
                items: [
                  itemOf("pec-deck", 10),
                  itemOf("straight-arm-pulldown", 10),
                  itemOf("lateral-raise", last),
                ],
              },
            ]),
            null,
            P0,
          ),
        ),
        "session_sets_max",
      );
    expect(SESSION_WORKING_SETS_MAX).toBe(30);
    expect(at(10)).toEqual([]);
    const f = at(11);
    expect(f.map((x) => x.scope)).toEqual([{ session_id: "a" }]);
    expect(f[0]!.data.value).toBe(31);
    // Sets above the working RIR do not count.
    expect(
      of(
        check(
          VOLUME_RULES,
          inputOf(
            freePlan([{ items: [itemOf("pec-deck", 31, { target_rir: 5 })] }]),
            null,
            P0,
          ),
        ),
        "session_sets_max",
      ),
    ).toEqual([]);
  });
});

describe("frequency and split (R-F70-04, R-F15-08, R-F17-02, R-F17-03, R-F75-36)", () => {
  const full = (sets = 3) => [
    itemOf("pec-deck", sets),
    itemOf("straight-arm-pulldown", sets),
    itemOf("lateral-raise", sets),
    itemOf("leg-extension", sets),
  ];
  const upper = () => [
    itemOf("pec-deck", 3),
    itemOf("straight-arm-pulldown", 3),
    itemOf("lateral-raise", 3),
  ];
  const codes = (p: PlanUnderCheck, profile: PlannerProfile) =>
    check(VOLUME_RULES, inputOf(p, null, profile)).filter((f) =>
      [
        "beginner_group_frequency_low",
        "split_low_frequency",
        "split_missing_group",
        "split_days_mismatch",
      ].includes(f.code),
    );
  const beginner = p0({ strength_level: "beginner" });

  test("beginner with 3 sessions: a group only once blocks (overridable), twice passes", () => {
    const once = codes(
      freePlan([{ items: full() }, { items: upper() }, { items: upper() }]),
      beginner,
    );
    expect(once.map((f) => [f.code, f.scope])).toEqual([
      ["beginner_group_frequency_low", { muscle_group: "legs" }],
    ]);
    expect(specOf("beginner_group_frequency_low").overridable_scope).toEqual([
      "muscle_group",
    ]);
    expect(
      codes(
        freePlan([{ items: full() }, { items: full() }, { items: upper() }]),
        beginner,
      ),
    ).toEqual([]);
    // Not a beginner: the same plan is only a split hint.
    expect(
      codes(
        freePlan([{ items: full() }, { items: upper() }, { items: upper() }]),
        P0,
      ).map((f) => f.code),
    ).toEqual(["split_low_frequency"]);
  });

  test("split_low_frequency: a main group once with two sessions; twice is quiet", () => {
    const r = codes(freePlan([{ items: full() }, { items: upper() }]), P0);
    expect(r.map((f) => [f.code, f.scope])).toEqual([
      ["split_low_frequency", { muscle_group: "legs" }],
    ]);
    expect(codes(freePlan([{ items: full() }, { items: full() }]), P0)).toEqual(
      [],
    );
  });

  test("split_missing_group: a main group never trained; one session with all groups is quiet", () => {
    const r = codes(freePlan([{ items: upper() }]), P0);
    expect(r.map((f) => [f.code, f.scope])).toEqual([
      ["split_missing_group", { muscle_group: "legs" }],
    ]);
    expect(codes(freePlan([{ items: full() }]), P0)).toEqual([]);
  });

  test("split_days_mismatch: upper/lower on three sessions or the planner's fallback; four sessions fit", () => {
    const ul = p0({ split: "upper_lower" });
    const three = codes(
      freePlan([{ items: full() }, { items: full() }, { items: full() }]),
      ul,
    );
    expect(three.map((f) => f.code)).toEqual(["split_days_mismatch"]);
    const four = codes(
      freePlan([
        { items: full() },
        { items: full() },
        { items: full() },
        { items: full() },
      ]),
      ul,
    );
    expect(four).toEqual([]);
    // The notice split_wish_fallback is at most a hint (OR-55 F3).
    const withNotice = {
      ...S0,
      template: {
        ...S0.template,
        notices: [
          ...S0.template.notices,
          { code: "split_wish_fallback" as const, data: {} },
        ],
      },
    };
    const r = keep(evaluate(PLAN0, withNotice, P0));
    expect(
      r.findings
        .filter((f) => f.code === "split_days_mismatch")
        .map((f) => f.class),
    ).toEqual(["hint"]);
    expect(
      evaluate(PLAN0, S0, P0).findings.some(
        (f) => f.code === "split_days_mismatch",
      ),
    ).toBe(false);
  });

  test("the planner's beginner plan with three days keeps every main group twice", () => {
    const b = p0({ strength_level: "beginner", days_per_week: 3 });
    const scaffold = scaffoldOf(b);
    const r = keep(evaluate(planOf(scaffold), scaffold, b));
    expect(
      r.findings.filter((f) => f.code === "beginner_group_frequency_low"),
    ).toEqual([]);
  });
});

describe("texts of the findings these tests produced", () => {
  test("every finding text is one short sentence without digits or promises", () => {
    expect(seen.length).toBeGreaterThan(0);
    expectFindingTextsOk(seen);
  });
});

// Keep withRun in use for a runner plan sanity check of the leg rules.
describe("runner plan", () => {
  test("a runner's planner plan has no leg block of the volume rules", () => {
    const runner = withRun();
    const scaffold = scaffoldOf(runner);
    const r = evaluate(planOf(scaffold), scaffold, runner);
    expect(r.findings.filter((f) => f.class !== "hint")).toEqual([]);
  });
});
