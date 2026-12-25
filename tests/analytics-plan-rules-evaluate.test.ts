/**
 * The plan check core (ARN-WP W3-01, Handbuch 4.4, 4.6; OR-55 F1, F8; E5
 * P29, P30, P34; I-11, I-13 in the reading of AB-53). The rule files are
 * empty in this package, so the behaviour of `evaluatePlan` is driven by
 * injected rules (`evaluatePlanWith`). No test relies on fixed planner
 * numbers: derived values are compared with the planner functions themselves.
 */
import { describe, expect, test } from "vitest";
import { specOf } from "../src/analytics/plan-rules/codes";
import {
  PLAN_RULE_SET,
  assertRuleSet,
  deriveRuleInput,
  evaluatePlan,
  evaluatePlanWith,
} from "../src/analytics/plan-rules/evaluate";
import { matchSlots } from "../src/analytics/plan-rules/matching";
import { drawbackOf } from "../src/analytics/plan-rules/overrides";
import { candidatesFor } from "../src/analytics/planner/candidates";
import { traitsOf } from "../src/analytics/planner/exercise-traits";
import { PlannerInputError } from "../src/analytics/planner/template";
import { PLAN_RULE_CODES_OVERRIDABLE } from "../src/analytics/planner/types";
import type {
  CheckContext,
  Finding,
  IsoWeekday,
  Override,
  PlannerProfile,
  PlanRule,
  PlanRuleCode,
  PlanUnderCheck,
  RuleInput,
  StoredScaffold,
} from "../src/analytics/planner/types";
import {
  PLANNER_VERSION,
  PLAN_RULES_VERSION,
  SESSION_TIME_VERSION,
} from "../src/analytics/planner/version";
import { planWeek, standardStateFor } from "../src/analytics/planner/week";
import {
  CATALOG,
  MON,
  addDays,
  p0,
  plan,
} from "./analytics-week-planner-fixtures";

type Planned = Extract<StoredScaffold, { kind: "planned" }>;

const PROFILE: PlannerProfile = p0();

function scaffoldOf(profile: PlannerProfile): Planned {
  const template = plan(profile, "onboarding");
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

/** A plan filled from the first candidate of every slot (no rule claims). */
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
        const row = CATALOG.find((e) => e.exercise_id === id);
        if (row === undefined) return [];
        return [
          {
            plan_item_id: `${session.session_key}-${index + 1}`,
            slot_id: slot.slot_id,
            exercise_id: row.exercise_id,
            traits: traitsOf(row),
            catalog: {
              known: true,
              kind: row.kind,
              level: row.level,
              needs: row.needs,
              execution_mode: row.default_execution_mode,
            },
            primary_muscles: row.primary_muscles,
            secondary_muscles: row.secondary_muscles,
            role: slot.role,
            sets: slot.sets_target,
            reps_min: slot.reps_min,
            reps_max: slot.reps_max,
            target_seconds: slot.target_seconds,
            target_rir: slot.target_rir,
            rest_seconds: slot.rest_s,
            set_scheme:
              slot.set_scheme === "top_backoff" ? "top_backoff" : null,
            superset_group: null,
            exercise_order: index + 1,
          },
        ];
      }),
    })),
    runs: [],
    cardio: [],
    mobility: [],
  };
}

const SCAFFOLD = scaffoldOf(PROFILE);
const PLAN = planOf(SCAFFOLD);
const ANALYSIS: StoredScaffold = {
  format: 1,
  kind: "analysis",
  reason: "own_plan",
  planner_version: PLANNER_VERSION,
  created_at_utc: "2026-12-01T00:00:00.000Z",
};
const ctx = (over: Partial<CheckContext> = {}): CheckContext => ({
  week_state: null,
  version_state: "draft",
  hints_already_reported: [],
  ...over,
});
const WORDS = "Ich will es genau so haben.";
const FIELD_VALUES = {
  weekday: 3,
  session_id: "s1",
  run_session_id: "r1",
  muscle_group: "legs",
} as const;
/** Every scope field of an overridable code, set (OR-58 Nr. 2); `{}` for others. */
const fullScope = (code: PlanRuleCode): Override["scope"] =>
  Object.fromEntries(
    (specOf(code).overridable_scope ?? []).map((f) => [f, FIELD_VALUES[f]]),
  );
const override = (
  code: PlanRuleCode,
  scope: Override["scope"] = fullScope(code),
): Override => ({
  code,
  scope,
  user_wording: WORDS,
  drawback_de: drawbackOf(code, scope),
  created_at: "2026-12-01T10:00:00.000Z",
  plan_version: "pv-1",
});

type Raw = ReturnType<PlanRule["check"]>[number];
const raw = (
  code: PlanRuleCode,
  scope: Raw["scope"] = fullScope(code),
  data: Raw["data"] = {},
): Raw => ({
  code,
  message_de: "",
  fix_hint_de: null,
  drawback_de: null,
  scope,
  data,
});
/** A rule that owns `codes` and returns `findings` on every call. */
const ruleOf = (codes: PlanRuleCode[], findings: Raw[]): PlanRule => ({
  codes,
  check: () => findings.map((f) => ({ ...f, scope: { ...f.scope } })),
});

describe("evaluatePlan with empty rule files", () => {
  test("runs and passes in planned and in analysis mode (acceptance)", () => {
    for (const result of [
      evaluatePlanWith([], PLAN, SCAFFOLD, PROFILE, [], ctx()),
      evaluatePlanWith([], PLAN, ANALYSIS, null, [], ctx()),
      evaluatePlanWith([], PLAN, null, PROFILE, [], ctx()),
    ]) {
      expect(result.passes).toBe(true);
      expect(result.findings).toEqual([]);
      expect(result.unused_overrides).toEqual([]);
    }
    expect(evaluatePlanWith([], PLAN, SCAFFOLD, PROFILE, [], ctx()).mode).toBe(
      "planned",
    );
    expect(evaluatePlanWith([], PLAN, ANALYSIS, null, [], ctx()).mode).toBe(
      "analysis",
    );
  });

  test("evaluatePlan is evaluatePlanWith over the six rule files", () => {
    expect(() => assertRuleSet(PLAN_RULE_SET)).not.toThrow();
    expect(evaluatePlan(PLAN, SCAFFOLD, PROFILE, [], ctx())).toEqual(
      evaluatePlanWith(PLAN_RULE_SET, PLAN, SCAFFOLD, PROFILE, [], ctx()),
    );
  });
});

describe("derived values (computed once, handed to every rule)", () => {
  test("the week is planWeek(template, week_state ?? standard state, profile) (OR-55 F8)", () => {
    const input = deriveRuleInput(PLAN, SCAFFOLD, PROFILE, ctx());
    expect(input.week).toEqual(
      planWeek(
        SCAFFOLD.template,
        standardStateFor(
          SCAFFOLD.template,
          SCAFFOLD.standard_week.week_start_local,
        ),
        SCAFFOLD.profile,
      ),
    );
    const state = standardStateFor(SCAFFOLD.template, addDays(MON, 14));
    const later = deriveRuleInput(
      PLAN,
      SCAFFOLD,
      PROFILE,
      ctx({ week_state: state }),
    );
    expect(later.week).toEqual(
      planWeek(SCAFFOLD.template, state, SCAFFOLD.profile),
    );
    expect(later.week?.week_start_local).toBe(state.week_start_local);
    expect(deriveRuleInput(PLAN, null, PROFILE, ctx()).week).toBeNull();
  });

  test("the time estimate takes the warm-up sets of the main position as the planner does (OR-64 Nr. 6)", () => {
    const first = SCAFFOLD.template.sessions[0]!;
    const main = first.slots.find((slot) => slot.role === "main");
    expect(main).toBeDefined();
    const withWarmup = (sets: number): Planned => ({
      ...SCAFFOLD,
      template: {
        ...SCAFFOLD.template,
        sessions: SCAFFOLD.template.sessions.map((s, i) =>
          i === 0
            ? {
                ...s,
                slots: s.slots.map((slot) =>
                  slot.role === "main" ? { ...slot, warmup_sets: sets } : slot,
                ),
              }
            : s,
        ),
      },
    });
    const warmupOf = (scaffold: Planned) =>
      deriveRuleInput(PLAN, scaffold, PROFILE, ctx()).session_minutes[
        `sess-${first.session_key}`
      ]?.parts.warmup;
    expect(warmupOf(withWarmup(0))).toBe(first.general_warmup_min);
    expect(warmupOf(withWarmup(1))).toBe(first.general_warmup_min + 1);
    expect(warmupOf(withWarmup(3))).toBe(first.general_warmup_min + 3);
  });

  test("a planner input error is never swallowed", () => {
    const broken: Planned = {
      ...SCAFFOLD,
      template: { ...SCAFFOLD.template, status: "needs_input" },
    };
    expect(() => evaluatePlan(PLAN, broken, PROFILE, [], ctx())).toThrow(
      PlannerInputError,
    );
  });

  test("every rule gets the same derived values; the result carries them", () => {
    const seen: RuleInput[] = [];
    const spy: PlanRule = {
      codes: ["feasibility"],
      check: (input) => {
        seen.push(input);
        return [];
      },
    };
    const other: PlanRule = { ...spy, codes: ["cardio_gap"] };
    const result = evaluatePlanWith(
      [spy, other],
      PLAN,
      SCAFFOLD,
      PROFILE,
      [],
      ctx(),
    );
    expect(seen).toHaveLength(2);
    expect(seen[0]).toBe(seen[1]);
    const input = seen[0] as RuleInput;
    expect(input.scaffold).toBe(SCAFFOLD);
    expect(input.profile).toBe(PROFILE);
    expect(result.weekly_sets).toEqual(input.weekly_sets);
    expect(result.leg_load_by_weekday).toEqual(input.leg_load_by_weekday);
    expect(result.hard_units).toBe(input.hard_units);

    // Leg load exactly for the weekdays with a strength session.
    const days = [
      ...new Set(PLAN.sessions.map((s) => s.weekday).filter((d) => d !== null)),
    ].sort();
    expect(Object.keys(input.leg_load_by_weekday).map(Number).sort()).toEqual(
      days,
    );
    // No runs and no cardio: the hard units are the heavy leg days.
    expect(input.hard_units).toBe(
      Object.values(input.leg_load_by_weekday).filter(
        (l) => l.level === "heavy",
      ).length,
    );
    // One time estimate per session, with the session's budget.
    expect(Object.keys(input.session_minutes).sort()).toEqual(
      PLAN.sessions.map((s) => s.session_id).sort(),
    );
    for (const estimate of Object.values(input.session_minutes)) {
      expect(estimate.minutes).not.toBeNull();
      expect(estimate.budget_ratio).not.toBeNull();
    }
    // Weekly sets are counted for the trained groups.
    expect(Object.keys(input.weekly_sets).length).toBeGreaterThan(0);
    for (const value of Object.values(input.weekly_sets))
      expect(value === null || value >= 0).toBe(true);
  });

  test("an unknown exercise makes its day heavy and its sets unknown", () => {
    const session = PLAN.sessions[0] as PlanUnderCheck["sessions"][number];
    const item = session.items[0] as (typeof session.items)[number];
    const unknown: PlanUnderCheck = {
      ...PLAN,
      sessions: [
        {
          ...session,
          items: [
            {
              ...item,
              exercise_id: "made-up",
              traits: null,
              catalog: {
                known: false,
                kind: null,
                level: null,
                needs: [],
                execution_mode: null,
              },
            },
            ...session.items.slice(1),
          ],
        },
        ...PLAN.sessions.slice(1),
      ],
    };
    const input = deriveRuleInput(unknown, SCAFFOLD, PROFILE, ctx());
    const load = input.leg_load_by_weekday[session.weekday as IsoWeekday];
    expect(load?.level).toBe("heavy");
    expect(load?.unknown).toBe(true);
    expect(input.session_minutes[session.session_id]?.minutes).toBeNull();
  });

  test("deterministic: the same input gives the same result (P1)", () => {
    const a = evaluatePlan(PLAN, SCAFFOLD, PROFILE, [], ctx());
    const b = evaluatePlan(
      structuredClone(PLAN),
      structuredClone(SCAFFOLD),
      PROFILE,
      [],
      ctx(),
    );
    expect(b).toEqual(a);
  });
});

describe("derived values count the checked week (W3-01c)", () => {
  /** The standard state of the template, with today moved forward (partial week). */
  const partialState = (today: string) => ({
    ...standardStateFor(SCAFFOLD.template, MON),
    today_local: today,
  });
  const first = PLAN.sessions.find(
    (s) => s.weekday !== null && s.weekday <= 6 && s.items.length > 0,
  );
  const day = first?.weekday as IsoWeekday;
  const sum = (sets: RuleInput["weekly_sets"]) =>
    Object.values(sets).reduce<number>((a, v) => a + (v ?? 0), 0);

  test("a skipped day of a partial week counts no sets; a moved session counts as stored", () => {
    expect(first).toBeDefined();
    const state = partialState(addDays(MON, day));
    const week = planWeek(SCAFFOLD.template, state, SCAFFOLD.profile);
    expect(week.days[day - 1]?.skipped).toBe(true);
    const standard = deriveRuleInput(PLAN, SCAFFOLD, PROFILE, ctx());
    const partial = deriveRuleInput(
      PLAN,
      SCAFFOLD,
      PROFILE,
      ctx({ week_state: state }),
    );
    expect(partial.leg_load_by_weekday[day]?.level).toBe("none");
    expect(sum(partial.weekly_sets)).toBeLessThan(sum(standard.weekly_sets));
    // The user moved the session to Sunday: it counts with its stored sets.
    const moved = structuredClone(PLAN);
    const session = moved.sessions.find(
      (s) => s.session_id === first?.session_id,
    ) as PlanUnderCheck["sessions"][number];
    session.weekday = 7;
    const movedInput = deriveRuleInput(
      moved,
      SCAFFOLD,
      PROFILE,
      ctx({ week_state: state }),
    );
    expect(movedInput.leg_load_by_weekday[7]).toEqual(
      standard.leg_load_by_weekday[day],
    );
  });

  test("another weekday alone changes no sets of a lighter week (25.12.2026)", () => {
    const lighter = {
      ...partialState(MON),
      lighter_week: "strength" as const,
    };
    const setsOf = (p: PlanUnderCheck, over: Partial<CheckContext> = {}) =>
      deriveRuleInput(p, SCAFFOLD, PROFILE, ctx(over)).weekly_sets;
    const moved = structuredClone(PLAN);
    const session = moved.sessions.find(
      (s) => s.session_id === first?.session_id,
    ) as PlanUnderCheck["sessions"][number];
    session.weekday = 7;
    const kept = setsOf(PLAN, { week_state: lighter });
    expect(sum(kept)).toBeLessThan(sum(setsOf(PLAN)));
    expect(setsOf(moved, { week_state: lighter })).toEqual(kept);
  });

  test("a changed or duplicated position keeps its stored sets", () => {
    const state = partialState(addDays(MON, day));
    const items = (first as PlanUnderCheck["sessions"][number]).items;
    const target =
      items[0] as PlanUnderCheck["sessions"][number]["items"][number];
    const setsOf = (p: PlanUnderCheck) =>
      sum(
        deriveRuleInput(p, SCAFFOLD, PROFILE, ctx({ week_state: state }))
          .weekly_sets,
      );
    const base = setsOf(PLAN);
    // Changed: one set more than created, counted as stored (not 0).
    const changed = structuredClone(PLAN);
    const item = changed.sessions
      .find((s) => s.session_id === first?.session_id)
      ?.items.find((i) => i.plan_item_id === target.plan_item_id);
    (item as typeof target).sets = (target.sets as number) + 1;
    expect(setsOf(changed)).toBeGreaterThan(base);
    // A duplicate of the slot's position (same slot_id) counts as stored.
    const duplicated = structuredClone(PLAN);
    const session = duplicated.sessions.find(
      (s) => s.session_id === first?.session_id,
    ) as PlanUnderCheck["sessions"][number];
    session.items.push({
      ...structuredClone(target),
      plan_item_id: "dup-1",
      exercise_order: 99,
    });
    expect(setsOf(duplicated)).toBeGreaterThan(base);
  });

  test("hard units count the heavy days of the week, not the stored ones", () => {
    // Only a measured pause sets the re-entry stage (05.12.2026): 20 days.
    const profile = p0({ days_per_week: 6 });
    const sc = scaffoldOf(profile);
    const state = {
      ...standardStateFor(sc.template, MON),
      plan_start_date: MON,
      today_local: MON,
      run_block_start_date: null,
      strength_gap_days: 20,
    };
    const week = planWeek(sc.template, state, profile);
    expect(week.modifiers).toContain("reentry_strength");
    const own = planOf(sc);
    const input = deriveRuleInput(own, sc, profile, ctx({ week_state: state }));
    const standard = deriveRuleInput(own, sc, profile, ctx());
    expect(input.hard_units).toBeLessThan(standard.hard_units);
    expect(input.hard_units).toBe(
      Object.values(input.leg_load_by_weekday).filter(
        (l) => l.level === "heavy",
      ).length,
    );
  });
});

describe("slot matching (AB-61)", () => {
  test("stored slot ids are kept", () => {
    const matches = matchSlots(PLAN, SCAFFOLD);
    const items = PLAN.sessions.flatMap((s) => s.items);
    expect(matches.map((m) => m.plan_item_id)).toEqual(
      items.map((i) => i.plan_item_id),
    );
    for (const [i, m] of matches.entries()) {
      expect(m.via).toBe("slot_id");
      expect(m.slot_id).toBe(items[i]?.slot_id);
    }
  });

  test("without slot ids: by pattern and role, inside the own session, each slot once", () => {
    const edited: PlanUnderCheck = {
      ...PLAN,
      sessions: PLAN.sessions.map((s) => ({
        ...s,
        items: s.items.map((i) => ({
          ...i,
          slot_id: i.plan_item_id.endsWith("-1") ? null : "stale-slot",
        })),
      })),
    };
    const matches = matchSlots(edited, SCAFFOLD);
    expect(matchSlots(edited, SCAFFOLD)).toEqual(matches);
    const slotSession = new Map(
      SCAFFOLD.template.sessions.flatMap((s) =>
        s.slots.map((x) => [x.slot_id, `sess-${s.session_key}`] as const),
      ),
    );
    const itemSession = new Map(
      edited.sessions.flatMap((s) =>
        s.items.map((i) => [i.plan_item_id, s.session_id] as const),
      ),
    );
    const used = matches.flatMap((m) =>
      m.slot_id === null ? [] : [m.slot_id],
    );
    expect(new Set(used).size).toBe(used.length);
    for (const m of matches) {
      expect(m.via).not.toBe("slot_id");
      if (m.slot_id !== null) {
        expect(m.via).toBe("pattern_role");
        expect(slotSession.get(m.slot_id)).toBe(
          itemSession.get(m.plan_item_id),
        );
      } else expect(m.via).toBe("none");
    }
    // The main slot of every session goes to its main exercise.
    const mains = matches.filter((m) => m.plan_item_id.endsWith("-1"));
    const firstSlot = new Map(
      SCAFFOLD.template.sessions.map((s) => [
        s.session_key,
        s.slots[0]?.slot_id,
      ]),
    );
    for (const m of mains)
      expect(m.slot_id).toBe(firstSlot.get(m.plan_item_id.replace(/-1$/, "")));
    expect(mains.length).toBeGreaterThan(0);
  });

  test("an unknown exercise, an unbound session and the analysis mode match nothing", () => {
    const session = PLAN.sessions[0] as PlanUnderCheck["sessions"][number];
    const loose: PlanUnderCheck = {
      ...PLAN,
      sessions: [
        {
          ...session,
          session_id: "not-bound",
          items: session.items.map((i) => ({ ...i, slot_id: null })),
        },
        {
          ...session,
          items: session.items.map((i) => ({
            ...i,
            plan_item_id: `x-${i.plan_item_id}`,
            slot_id: null,
            traits: null,
          })),
        },
      ],
    };
    for (const m of matchSlots(loose, SCAFFOLD)) {
      expect(m.via).toBe("none");
      expect(m.slot_id).toBeNull();
    }
    for (const m of matchSlots(PLAN, null))
      expect(m).toMatchObject({ slot_id: null, via: "none" });
  });

  test("duplicates share a slot id", () => {
    const session = PLAN.sessions[0] as PlanUnderCheck["sessions"][number];
    const first = session.items[0] as (typeof session.items)[number];
    const dup: PlanUnderCheck = {
      ...PLAN,
      sessions: [
        {
          ...session,
          items: [
            ...session.items,
            { ...first, plan_item_id: "dup", exercise_order: 99 },
          ],
        },
      ],
    };
    const byId = new Map(
      matchSlots(dup, SCAFFOLD).map((m) => [m.plan_item_id, m]),
    );
    expect(byId.get("dup")).toEqual({
      plan_item_id: "dup",
      slot_id: first.slot_id,
      via: "slot_id",
    });
  });
});

describe("findings from the register", () => {
  test("class, rule id, source, status, texts and drawback come from the register", () => {
    const rule = ruleOf(
      ["no_rest_day", "protect_area_high_load", "cardio_gap"],
      [
        raw("cardio_gap"),
        raw("protect_area_high_load"),
        { ...raw("no_rest_day"), message_de: "Eigener Satz." },
      ],
    );
    const { findings, passes } = evaluatePlanWith(
      [rule],
      PLAN,
      SCAFFOLD,
      PROFILE,
      [],
      ctx(),
    );
    expect(findings.map((f) => f.code)).toEqual([
      "no_rest_day",
      "protect_area_high_load",
      "cardio_gap",
    ]);
    const [hard, ovr, hint] = findings as [Finding, Finding, Finding];
    expect(hard).toMatchObject({
      class: "hard",
      rule_id: "R-F10-01",
      source: "plan_check",
      status: "open",
      message_de: "Eigener Satz.",
      fix_hint_de: specOf("no_rest_day").fix_hint_de,
      drawback_de: null,
    });
    expect(ovr.drawback_de).toBe(drawbackOf("protect_area_high_load", {}));
    expect(ovr.message_de).toBe(specOf("protect_area_high_load").text_de);
    expect(hint).toMatchObject({
      class: "hint",
      status: "open",
      drawback_de: null,
    });
    expect(passes).toBe(false);
  });

  test("a rule set that breaks ownership fails closed", () => {
    expect(() =>
      assertRuleSet([ruleOf(["no_rest_day"], []), ruleOf(["no_rest_day"], [])]),
    ).toThrow();
    expect(() => assertRuleSet([ruleOf(["short_rests"], [])])).toThrow();
    expect(() => assertRuleSet([ruleOf(["override_unused"], [])])).toThrow();
    const liar = ruleOf(["no_rest_day"], [raw("protect_area_high_load")]);
    expect(() =>
      evaluatePlanWith([liar], PLAN, SCAFFOLD, PROFILE, [], ctx()),
    ).toThrow();
  });

  test("every code + scope at most once; repeated checks give no duplicate (OR-55 F1, P34)", () => {
    const rule = ruleOf(
      ["feasibility", "time_budget_long"],
      [
        raw("feasibility"),
        raw("feasibility", {}, { other: 1 }),
        raw("time_budget_long", { session_id: "a" }),
        raw("time_budget_long", { session_id: "b" }),
        raw("time_budget_long", { session_id: "a" }),
      ],
    );
    const first = evaluatePlanWith([rule], PLAN, SCAFFOLD, PROFILE, [], ctx());
    expect(
      first.findings.map((f) => `${f.code}:${f.scope.session_id ?? ""}`),
    ).toEqual(["time_budget_long:a", "time_budget_long:b", "feasibility:"]);
    const again = evaluatePlanWith([rule], PLAN, SCAFFOLD, PROFILE, [], ctx());
    expect(again).toEqual(first);
    // Also over another week of the same version.
    const state = standardStateFor(SCAFFOLD.template, addDays(MON, 7));
    expect(
      evaluatePlanWith(
        [rule],
        PLAN,
        SCAFFOLD,
        PROFILE,
        [],
        ctx({ week_state: state }),
      ).findings,
    ).toEqual(first.findings);
  });

  test("hints already reported are left out; hard and overridable never", () => {
    const rule = ruleOf(
      ["no_rest_day", "protect_area_high_load", "cardio_gap"],
      [raw("no_rest_day"), raw("protect_area_high_load"), raw("cardio_gap")],
    );
    const result = evaluatePlanWith(
      [rule],
      PLAN,
      SCAFFOLD,
      PROFILE,
      [],
      ctx({
        hints_already_reported: [
          "no_rest_day",
          "protect_area_high_load",
          "cardio_gap",
        ],
      }),
    );
    expect(result.findings.map((f) => f.code)).toEqual([
      "no_rest_day",
      "protect_area_high_load",
    ]);
  });

  test("without a profile the four profile rules fall away; unknown_exercise stays", () => {
    const codes: PlanRuleCode[] = [
      "missing_required_input",
      "age_below_minimum",
      "warning_sign_active",
      "race_beyond_half_marathon",
      "unknown_exercise",
    ];
    const rule = ruleOf(
      codes,
      codes.map((c) => raw(c)),
    );
    const without = evaluatePlanWith([rule], PLAN, ANALYSIS, null, [], ctx());
    expect(without.findings.map((f) => f.code)).toEqual(["unknown_exercise"]);
    const withProfile = evaluatePlanWith(
      [rule],
      PLAN,
      ANALYSIS,
      PROFILE,
      [],
      ctx(),
    );
    expect(withProfile.findings.map((f) => f.code).sort()).toEqual(
      [...codes].sort(),
    );
  });
});

describe("overrides in the check (U-b-32, P30, I-11)", () => {
  const rule = ruleOf(
    ["protect_area_high_load", "no_rest_day"],
    [raw("protect_area_high_load", { session_id: "s1" })],
  );

  test("a draft override lifts the finding as pending; an active one as overridden", () => {
    const ovr = [override("protect_area_high_load", { session_id: "s1" })];
    const draft = evaluatePlanWith([rule], PLAN, SCAFFOLD, PROFILE, ovr, ctx());
    expect(draft.findings[0]?.status).toBe("overridden_pending");
    expect(draft.passes).toBe(true);
    expect(draft.unused_overrides).toEqual([]);
    const active = evaluatePlanWith(
      [rule],
      PLAN,
      SCAFFOLD,
      PROFILE,
      ovr,
      ctx({ version_state: "active" }),
    );
    expect(active.findings[0]?.status).toBe("overridden");
    expect(active.passes).toBe(true);
  });

  test("without an override the overridable finding blocks", () => {
    const result = evaluatePlanWith([rule], PLAN, SCAFFOLD, PROFILE, [], ctx());
    expect(result.findings[0]?.status).toBe("open");
    expect(result.passes).toBe(false);
  });

  test("an override without effect becomes override_unused (R-F76-03)", () => {
    const ovr = [
      override("protect_area_high_load", { session_id: "s2" }),
      override("protect_area_high_load", { session_id: "s3" }),
    ];
    const result = evaluatePlanWith(
      [rule],
      PLAN,
      SCAFFOLD,
      PROFILE,
      ovr,
      ctx(),
    );
    expect(result.passes).toBe(false);
    expect(result.unused_overrides).toEqual([0, 1]);
    const unused = result.findings.filter((f) => f.code === "override_unused");
    expect(unused.map((f) => f.data.override_index)).toEqual([0, 1]);
    expect(unused[0]).toMatchObject({
      class: "hint",
      scope: { session_id: "s2" },
      status: "open",
    });
  });

  test("a stored override never lifts a hard finding", () => {
    const hard = ruleOf(["no_rest_day"], [raw("no_rest_day")]);
    const corrupt = [
      {
        ...override("protect_area_high_load"),
        code: "no_rest_day",
      } as Override,
    ];
    const result = evaluatePlanWith(
      [hard],
      PLAN,
      SCAFFOLD,
      PROFILE,
      corrupt,
      ctx(),
    );
    expect(result.findings[0]).toMatchObject({
      code: "no_rest_day",
      status: "open",
    });
    expect(result.passes).toBe(false);
    expect(result.unused_overrides).toEqual([0]);
  });

  test("the user's wording never appears in the result (I-11)", () => {
    const ovr = [override("protect_area_high_load", { session_id: "s1" })];
    const result = evaluatePlanWith(
      [rule],
      PLAN,
      SCAFFOLD,
      PROFILE,
      ovr,
      ctx(),
    );
    expect(JSON.stringify(result).includes(WORDS)).toBe(false);
  });
});

describe("analysis mode (U-b-30, U-b-31, P29, I-13 in the reading of AB-53)", () => {
  const codes: PlanRuleCode[] = [
    "time_budget_long",
    "split_low_frequency",
    "volume_below_range",
    "no_rest_day",
    "hard_run_after_heavy_legs",
    "long_run_next_to_heavy_legs",
  ];
  const rule = ruleOf(
    codes,
    codes.map((c) => raw(c)),
  );

  test("at most three hints by weight, no overridable class, overrides do nothing", () => {
    const ovr = [override("protect_area_high_load")];
    for (const scaffold of [ANALYSIS, null]) {
      const result = evaluatePlanWith([rule], PLAN, scaffold, null, ovr, ctx());
      expect(result.mode).toBe("analysis");
      expect(result.findings.map((f) => f.code)).toEqual([
        "hard_run_after_heavy_legs",
        "long_run_next_to_heavy_legs",
        "no_rest_day",
      ]);
      for (const f of result.findings)
        expect(f).toMatchObject({
          class: "hint",
          status: "analysis",
          drawback_de: null,
        });
      expect(result.passes).toBe(true);
      expect(result.unused_overrides).toEqual([0]);
    }
  });

  test("the five data rules stay hard and can block (AB-53)", () => {
    const data = ruleOf(
      [...codes, "unknown_exercise", "warning_sign_active"],
      [...codes, "unknown_exercise", "warning_sign_active"].map((c) =>
        raw(c as PlanRuleCode),
      ),
    );
    const result = evaluatePlanWith([data], PLAN, ANALYSIS, PROFILE, [], ctx());
    expect(result.findings.map((f) => f.code)).toEqual([
      "unknown_exercise",
      "warning_sign_active",
      "hard_run_after_heavy_legs",
      "long_run_next_to_heavy_legs",
      "no_rest_day",
    ]);
    expect(result.findings[0]).toMatchObject({ class: "hard", status: "open" });
    expect(result.passes).toBe(false);
  });

  test("hints already reported make room for the next by weight", () => {
    const result = evaluatePlanWith(
      [rule],
      PLAN,
      ANALYSIS,
      null,
      [],
      ctx({ hints_already_reported: ["hard_run_after_heavy_legs"] }),
    );
    expect(result.findings.map((f) => f.code)).toEqual([
      "long_run_next_to_heavy_legs",
      "no_rest_day",
      "volume_below_range",
    ]);
  });

  test("rules see no scaffold, no week and no slot match", () => {
    let seen: RuleInput | null = null;
    const spy: PlanRule = {
      codes: ["feasibility"],
      check: (input) => {
        seen = input;
        return [];
      },
    };
    evaluatePlanWith([spy], PLAN, ANALYSIS, null, [], ctx());
    const input = seen as unknown as RuleInput;
    expect(input.scaffold).toBeNull();
    expect(input.week).toBeNull();
    expect(input.matches.every((m) => m.via === "none")).toBe(true);
  });
});

describe("scope of a finding (OR-58 Nr. 2)", () => {
  const run = (findings: Raw[]) =>
    evaluatePlanWith(
      [ruleOf(["protect_area_high_load", "no_rest_day"], findings)],
      PLAN,
      SCAFFOLD,
      PROFILE,
      [],
      ctx(),
    );

  test("a field outside the code's overridable_scope throws", () => {
    expect(() =>
      run([raw("protect_area_high_load", { session_id: "s1", weekday: 2 })]),
    ).toThrow(/outside: \[weekday\]/);
  });

  test("a missing field of a code with fields throws", () => {
    expect(() => run([raw("protect_area_high_load", {})])).toThrow(
      /missing: \[session_id\]/,
    );
    expect(() =>
      run([raw("protect_area_high_load", { session_id: undefined })]),
    ).toThrow(/missing/);
  });

  test("exactly the fields of the code pass; hard codes name their place freely", () => {
    const result = run([
      raw("protect_area_high_load", { session_id: "s1" }),
      raw("no_rest_day", {}),
    ]);
    expect(result.findings).toHaveLength(2);
  });

  test("every overridable code's default finding passes with its full scope", () => {
    for (const code of PLAN_RULE_CODES_OVERRIDABLE)
      expect(() =>
        evaluatePlanWith(
          [ruleOf([code], [raw(code)])],
          PLAN,
          SCAFFOLD,
          PROFILE,
          [],
          ctx(),
        ),
      ).not.toThrow();
  });
});

describe("unknown run type counts as hard (OR-58 Nr. 3)", () => {
  const withRun = (run_type: string, is_race = false) => {
    let seen: RuleInput | null = null;
    const spy: PlanRule = {
      codes: ["feasibility"],
      check: (input) => {
        seen = input;
        return [];
      },
    };
    const slot = {
      run_slot_id: "r-x",
      weekday: 6,
      run_type,
      intensity_class: "easy",
      counts_as_hard: false,
      long: false,
      is_race,
      leg_demanding: false,
      minutes_min: 30,
      minutes_max: 40,
      budget_min: 40,
      placement: "own_day",
      after_session_key: null,
    } as unknown as PlanUnderCheck["runs"][number];
    evaluatePlanWith(
      [spy],
      { ...PLAN, runs: [slot] },
      SCAFFOLD,
      PROFILE,
      [],
      ctx(),
    );
    return (seen as unknown as RuleInput).hard_units;
  };
  const heavy = Object.values(
    evaluatePlanWith([], PLAN, SCAFFOLD, PROFILE, [], ctx())
      .leg_load_by_weekday,
  ).filter((l) => l.level === "heavy").length;

  test("an unknown type adds a hard unit, an easy one does not", () => {
    expect(withRun("base")).toBe(heavy);
    expect(withRun("tempo")).toBe(heavy + 1);
    expect(withRun("no_such_type")).toBe(heavy + 1);
    expect(withRun("")).toBe(heavy + 1);
  });

  test("a race stays out of the hard units, known or not", () => {
    expect(withRun("no_such_type", true)).toBe(heavy);
    expect(withRun("test", true)).toBe(heavy);
  });
});
