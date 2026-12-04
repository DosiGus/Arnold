/**
 * The plan check (ARN-WP W3-01, Handbuch 4.4, 4.6, F75–F79, OR-55 F1/F8).
 * Pure and deterministic: no I/O, no clock; dates come only through
 * `context.week_state`.
 *
 * 1. Mode: `planned` with a stored scaffold of kind `planned`, otherwise
 *    `analysis` (AB-37).
 * 2. Derived values, computed once here and handed to every rule
 *    (`RuleInput`): the week `planWeek(template, week_state ??
 *    standardStateFor(template, standard_week.week_start_local),
 *    scaffold.profile)`, slot matches, leg load per weekday, weekly sets,
 *    minutes per session and hard units. Leg load, weekly sets and hard
 *    units count the checked week (W3-01c, OR-62 F1): positions, runs and
 *    cardio left as created count with the week's values
 *    (`weekValuesOf`, `effectiveRuns`, `effectiveCardio`), own changes as
 *    stored. A `PlannerInputError` of the planner is never swallowed (the
 *    server maps it to `PLANNER_FAILED`).
 * 3. The six rule files run; class, rule id, status and source come from the
 *    register. With `profile = null` the four profile rules fall away.
 * 4. Every code + scope appears at most once per result (OR-55 F1); hints in
 *    `context.hints_already_reported` are left out. Nothing is stored and
 *    nothing is counted (no rule counter, OR-55 F1, E5 3.1).
 * 5. Planned mode: an overridable finding covered by an override is
 *    `overridden_pending` in a draft and `overridden` in an active version
 *    (U-b-32); an override without effect becomes `override_unused`.
 * 6. Analysis mode: the five data rules stay hard (U-b-30); everything else
 *    is a hint with status `analysis`, sorted by weight, at most three
 *    (U-b-31); codes without weight are not shown.
 */
import { WARMUP_BASE_MIN } from "../planner/constants.js";
import { legLoadOfDay } from "../planner/leg-load.js";
import { estimateSessionTime } from "../planner/session-time.js";
import { fractionalSets } from "../planner/set-count.js";
import type {
  CheckContext,
  CountedItem,
  EvaluationResult,
  ExerciseTraits,
  Finding,
  IsoWeekday,
  LegLoad,
  Override,
  PlannerProfile,
  PlanRule,
  PlanRuleCode,
  PlanUnderCheck,
  RuleClass,
  RuleInput,
  SessionTemplate,
  SessionTimeEstimate,
  StoredScaffold,
  VolumeGroup,
  WeekScaffold,
} from "../planner/types.js";
import { planWeek, standardStateFor } from "../planner/week.js";
import {
  ANALYSIS_HINTS_MAX,
  PROFILE_RULE_CODES,
  registerIndexOf,
  specOf,
} from "./codes.js";
import { matchSlots } from "./matching.js";
import { drawbackOf, overrideCovers, scopeKey } from "./overrides.js";
import { RUN_RULES } from "./rules-run.js";
import { SPACING_RULES } from "./rules-spacing.js";
import { STRENGTH_RULES } from "./rules-strength.js";
import { TIME_RULES } from "./rules-time.js";
import { VOLUME_RULES, weekValuesOf } from "./rules-volume.js";
import {
  WEEK_RULES,
  effectiveCardio,
  effectiveRuns,
  isHardRun,
} from "./rules-week.js";

/** The six rule files in a fixed order. */
export const PLAN_RULE_SET: readonly PlanRule[] = [
  ...WEEK_RULES,
  ...SPACING_RULES,
  ...STRENGTH_RULES,
  ...VOLUME_RULES,
  ...TIME_RULES,
  ...RUN_RULES,
];

/** Codes no rule may claim: evaluate writes `override_unused` itself. */
const EVALUATE_OWNED: readonly PlanRuleCode[] = ["override_unused"];

/**
 * A rule set is valid when every code is a `plan_check` code of the register,
 * belongs to one rule only and is not one evaluate writes itself. Throws
 * otherwise (fail closed); runs on import and on every evaluation.
 */
export function assertRuleSet(rules: readonly PlanRule[]): void {
  const owner = new Set<PlanRuleCode>();
  for (const rule of rules)
    for (const code of rule.codes) {
      const spec = specOf(code);
      if (spec.source !== "plan_check")
        throw new Error(`rule claims a runtime code: ${code}`);
      if (EVALUATE_OWNED.includes(code))
        throw new Error(`rule claims a code of evaluate: ${code}`);
      if (owner.has(code)) throw new Error(`two rules claim code: ${code}`);
      owner.add(code);
    }
}
assertRuleSet(PLAN_RULE_SET);

type Planned = Extract<StoredScaffold, { kind: "planned" }>;
type Item = PlanUnderCheck["sessions"][number]["items"][number];
type Session = PlanUnderCheck["sessions"][number];
type RawFinding = ReturnType<PlanRule["check"]>[number];

/** Stand-in traits of an unknown exercise: no jumps, high damage (unknown is not 0). */
const UNKNOWN_TRAITS: ExerciseTraits = {
  exercise_id: "",
  pattern: "isolation_lower",
  leg_damage: "high",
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
  derived: true,
};

/** Lookups by exercise id; an unknown exercise has no muscles (→ unknown). */
function lookups(plan: PlanUnderCheck) {
  const traits = new Map<string, ExerciseTraits>();
  const muscles = new Map<string, { primary: string[]; secondary: string[] }>();
  for (const session of plan.sessions)
    for (const item of session.items) {
      const known = item.catalog.known && item.traits !== null;
      if (!traits.has(item.exercise_id) || !known)
        traits.set(item.exercise_id, item.traits ?? UNKNOWN_TRAITS);
      if (!muscles.has(item.exercise_id) || !known)
        muscles.set(
          item.exercise_id,
          known
            ? {
                primary: [...item.primary_muscles],
                secondary: [...item.secondary_muscles],
              }
            : { primary: [], secondary: [] },
        );
    }
  return {
    traits: (id: string) => traits.get(id) ?? UNKNOWN_TRAITS,
    muscles: (id: string) => muscles.get(id) ?? { primary: [], secondary: [] },
  };
}

/** The week of the check (OR-55 F8); null in analysis mode. */
function weekOf(
  scaffold: Planned | null,
  context: CheckContext,
): WeekScaffold | null {
  if (scaffold === null) return null;
  const state =
    context.week_state ??
    standardStateFor(
      scaffold.template,
      scaffold.standard_week.week_start_local,
    );
  return planWeek(scaffold.template, state, scaffold.profile);
}

/** Bound session template of a plan session ("s:<key>" → session_id). */
function templatesBySession(
  scaffold: Planned | null,
): Map<string, SessionTemplate> {
  const out = new Map<string, SessionTemplate>();
  if (scaffold === null) return out;
  for (const [key, sessionId] of Object.entries(scaffold.bindings)) {
    if (!key.startsWith("s:") || out.has(sessionId)) continue;
    const template = scaffold.template.sessions.find(
      (s) => s.session_key === key.slice(2),
    );
    if (template !== undefined) out.set(sessionId, template);
  }
  return out;
}

function sessionMinutes(
  plan: PlanUnderCheck,
  scaffold: Planned | null,
  profile: PlannerProfile | null,
): Record<string, SessionTimeEstimate> {
  const templates = templatesBySession(scaffold);
  const out: Record<string, SessionTimeEstimate> = {};
  for (const session of plan.sessions) {
    const template = templates.get(session.session_id);
    const mobility = plan.mobility.filter(
      (m) => m.after_session_id === session.session_id,
    );
    const combine = plan.runs.filter(
      (r) =>
        r.placement === "after_strength" &&
        r.after_session_id === session.session_id,
    );
    const combineMin =
      combine.length === 0
        ? null
        : combine.every((r) => r.minutes !== null)
          ? combine.reduce((sum, r) => sum + (r.minutes as number), 0)
          : (template?.combine_run_min ?? null);
    out[session.session_id] = estimateSessionTime({
      items: session.items.map((item) => ({
        plan_item_id: item.plan_item_id,
        traits: item.catalog.known ? item.traits : null,
        role: item.role,
        sets: item.sets,
        reps_min: item.reps_min,
        reps_max: item.reps_max,
        target_seconds: item.target_seconds,
        rest_seconds: item.rest_seconds,
        superset_group: item.superset_group,
        exercise_order: item.exercise_order,
      })),
      // OR-64 Nr. 6: the main position's warm-up sets as the planner passes
      // them; OR-65 W2-09e (g): the position's own value comes first.
      warmup_sets_main:
        session.items.find((item) => item.role === "main")?.warmup_sets ??
        (template === undefined
          ? null
          : (template.slots.find((slot) => slot.role === "main")?.warmup_sets ??
            (template.template === "runner_strength" ? 1 : 0))),
      general_warmup_min: template?.general_warmup_min ?? WARMUP_BASE_MIN,
      cardio_finisher_min: session.cardio_finisher_min,
      mobility_after_min:
        mobility.length === 0
          ? null
          : mobility.reduce((sum, m) => sum + m.minutes, 0),
      combine_run_min: combineMin,
      budget_min: template?.budget_min ?? profile?.session_minutes ?? null,
    });
  }
  return out;
}

/** Everything the rules get besides plan, scaffold, profile and context. */
export function deriveRuleInput(
  plan: PlanUnderCheck,
  scaffold: Planned | null,
  profile: PlannerProfile | null,
  context: CheckContext,
): RuleInput {
  const week = weekOf(scaffold, context);
  const { traits, muscles } = lookups(plan);
  // Positions, runs and cardio as the checked week has them (W3-01c,
  // OR-62 F1): leg load, weekly sets and hard units count the week.
  const weekValues = weekValuesOf({ plan, scaffold, week });
  const countedOf = (item: Item): CountedItem => {
    const values = weekValues.get(item.plan_item_id);
    return {
      exercise_id: item.exercise_id,
      sets: values?.sets ?? item.sets,
      target_rir: values === undefined ? item.target_rir : values.target_rir,
      reps_max: item.reps_max,
      target_seconds: item.target_seconds,
      warmup_drill: false,
    };
  };
  const loadOf = (sessions: readonly Session[]): LegLoad =>
    legLoadOfDay(
      sessions.flatMap((s) => s.items.map(countedOf)),
      traits,
      muscles,
    );

  const byWeekday = new Map<IsoWeekday, Session[]>();
  for (const session of plan.sessions)
    if (session.weekday !== null)
      byWeekday.set(session.weekday, [
        ...(byWeekday.get(session.weekday) ?? []),
        session,
      ]);
  const leg_load_by_weekday: Partial<Record<IsoWeekday, LegLoad>> = {};
  for (const day of [...byWeekday.keys()].sort((a, b) => a - b))
    leg_load_by_weekday[day] = loadOf(byWeekday.get(day) as Session[]);

  // Split legs exactly when the week's targets do (F106, G-1).
  const target = week?.weekly_sets_target ?? {};
  const legSplit = "legs_front" in target || "legs_back" in target;
  const weekly_sets: Partial<Record<VolumeGroup, number | null>> =
    fractionalSets(
      plan.sessions.flatMap((s) => s.items.map(countedOf)),
      muscles,
      legSplit,
    );

  // Hard units without races (G-13): hard runs, hard cardio, heavy leg days
  // of the checked week; a heavy session without a weekday counts on its own.
  const heavyDays = Object.values(leg_load_by_weekday).filter(
    (load) => load.level === "heavy",
  ).length;
  const heavyLoose = plan.sessions.filter(
    (s) => s.weekday === null && loadOf([s]).level === "heavy",
  ).length;
  const hard_units =
    effectiveRuns({ plan, scaffold, week }).filter(isHardRun).length +
    effectiveCardio({ plan, scaffold, week }).filter(
      (c) => c.intensity === "hard",
    ).length +
    heavyDays +
    heavyLoose;

  return {
    plan,
    scaffold,
    profile,
    context,
    week,
    matches: matchSlots(plan, scaffold),
    leg_load_by_weekday,
    weekly_sets,
    session_minutes: sessionMinutes(plan, scaffold, profile),
    hard_units,
  };
}

const CLASS_ORDER: Record<RuleClass, number> = {
  hard: 0,
  overridable: 1,
  hint: 2,
};

interface Ranked {
  finding: Finding;
  order: number;
}

/** Full finding from a raw one; class, rule id, texts from the register. */
function complete(raw: RawFinding): Finding {
  const spec = specOf(raw.code);
  if (spec.class === "overridable") {
    // OR-58 Nr. 2: the scope carries exactly the fields of the code, all set;
    // otherwise an override could never match (or would match too much).
    const allowed = spec.overridable_scope ?? [];
    const set = (
      Object.keys(raw.scope) as Array<keyof typeof raw.scope>
    ).filter((field) => raw.scope[field] !== undefined);
    const outside = set.filter((field) => !allowed.includes(field));
    const missing = allowed.filter((field) => raw.scope[field] === undefined);
    if (outside.length > 0 || missing.length > 0)
      throw new Error(
        `finding ${raw.code}: scope must set exactly [${allowed.join(", ")}]` +
          ` (outside: [${outside.join(", ")}], missing: [${missing.join(", ")}])`,
      );
  }
  const message = raw.message_de.trim();
  return {
    code: raw.code,
    class: spec.class,
    rule_id: spec.rule_ids[0] ?? raw.code,
    source: "plan_check",
    message_de: message === "" ? spec.text_de : message,
    fix_hint_de: raw.fix_hint_de ?? spec.fix_hint_de,
    drawback_de:
      spec.class === "overridable" ? drawbackOf(raw.code, raw.scope) : null,
    scope: { ...raw.scope },
    status: "open",
    data: { ...raw.data },
  };
}

/** `evaluatePlan` with an explicit rule set (tests inject rules here). */
export function evaluatePlanWith(
  rules: readonly PlanRule[],
  plan: PlanUnderCheck,
  scaffold: StoredScaffold | null,
  profile: PlannerProfile | null,
  overrides: readonly Override[],
  context: CheckContext,
): EvaluationResult {
  assertRuleSet(rules);
  const planned = scaffold?.kind === "planned" ? scaffold : null;
  const mode = planned === null ? "analysis" : "planned";
  const input = deriveRuleInput(plan, planned, profile, context);

  // Run the rules; keep the first finding of every code + scope (OR-55 F1).
  const seen = new Set<string>();
  const ranked: Ranked[] = [];
  const push = (finding: Finding) => {
    const key = `${finding.code}|${scopeKey(finding.scope)}`;
    if (seen.has(key)) return;
    seen.add(key);
    ranked.push({ finding, order: ranked.length });
  };
  for (const rule of rules)
    for (const raw of rule.check(input)) {
      if (!rule.codes.includes(raw.code))
        throw new Error(`rule returned a code it does not own: ${raw.code}`);
      if (profile === null && PROFILE_RULE_CODES.includes(raw.code)) continue;
      push(complete(raw));
    }

  // Overrides (planned mode only; own_plan never has a scaffold).
  const used = new Set<number>();
  if (mode === "planned")
    for (const { finding } of ranked) {
      if (finding.class !== "overridable") continue;
      const index = overrides.findIndex((o) => overrideCovers(o, finding));
      if (index < 0) continue;
      used.add(index);
      finding.status =
        context.version_state === "draft" ? "overridden_pending" : "overridden";
    }
  const unused_overrides = overrides
    .map((_, index) => index)
    .filter((index) => !used.has(index));
  for (const index of unused_overrides) {
    const override = overrides[index] as Override;
    const spec = specOf("override_unused");
    push({
      code: "override_unused",
      class: spec.class,
      rule_id: spec.rule_ids[0] as string,
      source: "plan_check",
      message_de: spec.text_de,
      fix_hint_de: spec.fix_hint_de,
      drawback_de: null,
      scope: { ...override.scope },
      status: "open",
      data: { override_index: index, override_code: override.code },
    });
  }

  let findings: Ranked[];
  if (mode === "planned") {
    findings = ranked
      .filter(
        ({ finding }) =>
          finding.class !== "hint" ||
          !context.hints_already_reported.includes(finding.code),
      )
      .sort(
        (a, b) =>
          CLASS_ORDER[a.finding.class] - CLASS_ORDER[b.finding.class] ||
          registerIndexOf(a.finding.code) - registerIndexOf(b.finding.code) ||
          a.order - b.order,
      );
  } else {
    const hard: Ranked[] = [];
    const hints: Ranked[] = [];
    for (const item of ranked) {
      const spec = specOf(item.finding.code);
      if (spec.analysis === "keep_hard") {
        item.finding.class = "hard";
        item.finding.status = "open";
        hard.push(item);
        continue;
      }
      if (spec.analysis_weight === null) continue;
      if (context.hints_already_reported.includes(item.finding.code)) continue;
      item.finding.class = "hint";
      item.finding.status = "analysis";
      item.finding.drawback_de = null;
      hints.push(item);
    }
    const byRegister = (a: Ranked, b: Ranked) =>
      registerIndexOf(a.finding.code) - registerIndexOf(b.finding.code) ||
      a.order - b.order;
    hints.sort(
      (a, b) =>
        (specOf(a.finding.code).analysis_weight as number) -
          (specOf(b.finding.code).analysis_weight as number) ||
        byRegister(a, b),
    );
    findings = [
      ...hard.sort(byRegister),
      ...hints.slice(0, ANALYSIS_HINTS_MAX),
    ];
  }

  const list = findings.map(({ finding }) => finding);
  return {
    mode,
    findings: list,
    passes: !list.some(
      (f) =>
        f.class === "hard" ||
        (f.class === "overridable" && f.status === "open"),
    ),
    unused_overrides,
    weekly_sets: input.weekly_sets,
    leg_load_by_weekday: input.leg_load_by_weekday,
    hard_units: input.hard_units,
  };
}

/** The plan check (Handbuch 4.4): all six rule files. */
export function evaluatePlan(
  plan: PlanUnderCheck,
  scaffold: StoredScaffold | null,
  profile: PlannerProfile | null,
  overrides: readonly Override[],
  context: CheckContext,
): EvaluationResult {
  return evaluatePlanWith(
    PLAN_RULE_SET,
    plan,
    scaffold,
    profile,
    overrides,
    context,
  );
}
