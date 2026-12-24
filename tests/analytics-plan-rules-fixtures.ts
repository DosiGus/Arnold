/**
 * Shared builders of the W3-05 suite (ARN-WP; matrix, mutation, round trip).
 * Not a test file. A scaffold is built from the planner's template, the plan
 * is the planner's own filling (first candidate per slot, runs and cardio as
 * in the template, week values for sets and RIR), and the helpers change it
 * the way a user or the model would. Everything here is pure.
 */
import {
  deriveRuleInput,
  evaluatePlan,
} from "../src/analytics/plan-rules/evaluate";
import { volumeCounter } from "../src/analytics/plan-rules/rules-volume";
import {
  drawbackOf,
  overrideValueOf,
} from "../src/analytics/plan-rules/overrides";
import { specOf } from "../src/analytics/plan-rules/codes";
import {
  effectiveRuns,
  isHardRun,
  planDays,
} from "../src/analytics/plan-rules/rules-week";
import { candidatesFor } from "../src/analytics/planner/candidates";
import {
  BEGINNER_DAYS_OVERRIDABLE_ABOVE,
  BEGINNER_MAX_STRENGTH_DAYS_WISH,
  CARDIO_HARD_UNITS_MAX,
  HARD_RUNS_ABSOLUTE_MAX,
  HEAVY_AFTER_LONG_BLOCK_MIN,
  REENTRY_NO_HARD_ABOVE_DAYS,
} from "../src/analytics/planner/constants";
import { traitsOf } from "../src/analytics/planner/exercise-traits";
import {
  PLAN_RULE_CODES_HARD,
  PLAN_RULE_CODES_OVERRIDABLE,
} from "../src/analytics/planner/types";
import type {
  BodyArea,
  CheckContext,
  EvaluationResult,
  Finding,
  IsoWeekday,
  Override,
  PlannerExercise,
  PlannerProfile,
  PlannerState,
  PlanRuleCode,
  PlanUnderCheck,
  StoredScaffold,
  StrengthRunnerSlotType,
  WeekScaffold,
  WeekTemplate,
} from "../src/analytics/planner/types";
import {
  PLANNER_VERSION,
  PLAN_RULES_VERSION,
  SESSION_TIME_VERSION,
} from "../src/analytics/planner/version";
import { planWeek, standardStateFor } from "../src/analytics/planner/week";
import { CATALOG, MON, RUN, plan } from "./analytics-week-planner-fixtures";

export type Planned = Extract<StoredScaffold, { kind: "planned" }>;
export type Session = PlanUnderCheck["sessions"][number];
export type Item = Session["items"][number];
export type Run = PlanUnderCheck["runs"][number];
export type Cardio = PlanUnderCheck["cardio"][number];

/** A planned scaffold of a template (bindings for sessions, runs, cardio). */
export function scaffoldFromTemplate(
  profile: PlannerProfile,
  template: WeekTemplate,
): Planned {
  const standard_week = planWeek(
    template,
    standardStateFor(template, MON),
    profile,
  );
  const bindings: Record<string, string> = {};
  for (const s of template.sessions)
    bindings[`s:${s.session_key}`] = `sess-${s.session_key}`;
  for (const r of template.runs)
    bindings[`r:${r.run_slot_id}`] = `run-${r.run_slot_id}`;
  for (const c of template.cardio)
    bindings[`c:${c.cardio_slot_id}`] = `cardio-${c.cardio_slot_id}`;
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
    bindings,
    created_at_utc: "2026-12-01T00:00:00.000Z",
  };
}

/** Plan the profile (throws like the planner) and build its scaffold. */
export function scaffoldOf(
  profile: PlannerProfile,
  mode: "onboarding" | "rebuild" = "onboarding",
): Planned {
  return scaffoldFromTemplate(profile, plan(profile, mode));
}

/** The plan the scaffold describes: first candidate per slot, runs, cardio. */
export function planOf(scaffold: Planned): PlanUnderCheck {
  const t = scaffold.template;
  const weekSlots = new Map(
    scaffold.standard_week.days.flatMap((d) =>
      (d.strength?.slots ?? []).map((s) => [s.slot_id, s] as const),
    ),
  );
  // As `buildPlanFromPicks` fills it: the first candidate of every slot (the
  // runner slot types already used count), supersets from the session's pairs.
  const used: StrengthRunnerSlotType[] = [];
  const sessions = t.sessions.map((session) => {
    const groups = new Map<string, number>();
    session.superset_pairs.forEach(([a, b], i) => {
      groups.set(a, i + 1);
      groups.set(b, i + 1);
    });
    const items: Item[] = [];
    for (const slot of session.slots) {
      const id = candidatesFor(slot, scaffold.profile, CATALOG, used)[0]
        ?.exercise_id;
      const row = CATALOG.find((e) => e.exercise_id === id);
      if (row === undefined) continue;
      const week = weekSlots.get(slot.slot_id);
      items.push({
        plan_item_id: `${session.session_key}-${items.length + 1}`,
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
        sets: week?.sets_target ?? slot.sets_target,
        reps_min: slot.reps_min,
        reps_max: slot.reps_max,
        target_seconds: slot.target_seconds,
        target_rir: week?.target_rir ?? slot.target_rir,
        rest_seconds: slot.rest_s,
        set_scheme: slot.set_scheme === "top_backoff" ? "top_backoff" : null,
        warmup_sets: slot.warmup_sets,
        superset_group: groups.get(slot.slot_id) ?? null,
        exercise_order: items.length + 1,
      });
    }
    for (const slot of session.slots)
      if (slot.runner_slot_type !== null) used.push(slot.runner_slot_type);
    return {
      session_id: `sess-${session.session_key}`,
      session_name: session.name_de,
      weekday: session.weekday,
      cardio_finisher_min: session.cardio_finisher_min,
      items,
    };
  });
  return {
    plan_version_id: "pv-1",
    days_per_week: scaffold.profile.days_per_week,
    sessions,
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

/** One case of the suite: profile, scaffold, plan and the checked week's state. */
export interface PlanCase {
  id: string;
  profile: PlannerProfile;
  scaffold: Planned;
  plan: PlanUnderCheck;
  state: PlannerState | null;
}

export function caseOf(
  id: string,
  profile: PlannerProfile,
  state: PlannerState | null = null,
  mode: "onboarding" | "rebuild" = "onboarding",
  /** The week of this profile and mode, where the caller has planned it. */
  template?: WeekTemplate,
): PlanCase {
  const scaffold = template
    ? scaffoldFromTemplate(profile, template)
    : scaffoldOf(profile, mode);
  return { id, profile, scaffold, plan: planOf(scaffold), state };
}

/** A copy of the plan (tests change it freely). */
export const copy = <T>(value: T): T => structuredClone(value);

export const ctx = (
  week_state: PlannerState | null = null,
  over: Partial<CheckContext> = {},
): CheckContext => ({
  week_state,
  version_state: "draft",
  hints_already_reported: [],
  ...over,
});

/** The full check of a case with its own plan, or with a changed one. */
export function evaluate(
  c: Pick<PlanCase, "scaffold" | "profile" | "state">,
  p: PlanUnderCheck,
  over: {
    profile?: PlannerProfile | null;
    scaffold?: StoredScaffold | null;
    overrides?: readonly Override[];
    version_state?: CheckContext["version_state"];
  } = {},
): EvaluationResult {
  const scaffold = over.scaffold === undefined ? c.scaffold : over.scaffold;
  const profile = over.profile === undefined ? c.profile : over.profile;
  return evaluatePlan(
    p,
    scaffold,
    profile,
    over.overrides ?? [],
    ctx(c.state, { version_state: over.version_state ?? "draft" }),
  );
}

/** Findings that block: hard, or overridable and not overridden. */
export const blocking = (result: EvaluationResult): Finding[] =>
  result.findings.filter(
    (f) =>
      f.class === "hard" || (f.class === "overridable" && f.status === "open"),
  );

export const codesOf = (findings: readonly Finding[]): PlanRuleCode[] => [
  ...new Set(findings.map((f) => f.code)),
];

export const has = (result: EvaluationResult, code: PlanRuleCode): boolean =>
  result.findings.some((f) => f.code === code);

export const findingOf = (
  result: EvaluationResult,
  code: PlanRuleCode,
): Finding | undefined => result.findings.find((f) => f.code === code);

export const WORDS = "Ich will es genau so haben, das ist mir wichtig.";

/**
 * An override for a finding: its own code and scope, the server's drawback
 * and, for a code with a quantity, the finding's number as `value` (A-7,
 * B-14: as the server sets it from the open finding).
 */
export function overrideFor(f: Finding): Override {
  const value = overrideValueOf(f);
  return {
    code: f.code,
    scope: { ...f.scope },
    ...(value === null ? {} : { value }),
    user_wording: WORDS,
    drawback_de: drawbackOf(f.code, f.scope),
    created_at: "2026-12-01T10:00:00.000Z",
    plan_version: "pv-1",
  };
}

/** Scope fields every rule of the code must set (OR-58 Nr. 2). */
export const scopeFieldsOf = (code: PlanRuleCode): string[] =>
  [...(specOf(code).overridable_scope ?? [])] as string[];

/* ------------------------------------------------------------ plan edits */

export const ALL_DAYS: IsoWeekday[] = [1, 2, 3, 4, 5, 6, 7];

export const usedDays = (p: PlanUnderCheck): Set<number> =>
  new Set(
    [
      ...p.sessions.map((s) => s.weekday),
      ...p.runs.filter((r) => !r.is_race).map((r) => r.weekday),
      ...p.cardio.map((c) => c.weekday),
    ].filter((d): d is IsoWeekday => d !== null),
  );

export const freeDays = (p: PlanUnderCheck): IsoWeekday[] =>
  ALL_DAYS.filter((d) => !usedDays(p).has(d));

export const easyRun = (
  id: string,
  weekday: IsoWeekday | null,
  over: Partial<Run> = {},
): Run => ({
  session_id: id,
  run_type: "base",
  weekday,
  minutes: 30,
  work_s: null,
  placement: "own_day",
  after_session_id: null,
  same_day_split: false,
  is_race: false,
  ...over,
});

export const cardioUnit = (
  id: string,
  weekday: IsoWeekday,
  intensity: Cardio["intensity"],
  minutes = 40,
): Cardio => ({
  session_id: id,
  weekday,
  minutes,
  intensity,
  modality: "bike",
});

export const weekOf = (
  s: Planned,
  state: PlannerState | null = null,
): WeekScaffold =>
  planWeek(s.template, state ?? standardStateFor(s.template, MON), s.profile);

/** Items of a plan in plan order. */
export const itemsOf = (p: PlanUnderCheck): Item[] =>
  p.sessions.flatMap((s) => s.items);

/** Set the weekday of a strength session (and of the runs that follow it). */
export function moveSession(
  p: PlanUnderCheck,
  sessionId: string,
  weekday: IsoWeekday | null,
): void {
  const s = p.sessions.find((x) => x.session_id === sessionId);
  if (s !== undefined) s.weekday = weekday;
}

/* ------------------------------------------------------------ mutators */

/**
 * A mutator turns a valid case into one that must raise its rule's code (E5
 * 2.3): it changes the plan like a user or the model would, and for rules
 * that compare the plan with an input (age, avoided exercises, days, ...) it
 * changes that input like the user would. It returns null when the case has
 * no place for the change (the mutation test counts the applications).
 */
export interface Edit {
  plan: PlanUnderCheck;
  profile?: PlannerProfile;
  scaffold?: Planned;
}
export type Mutator = (c: PlanCase) => Edit | null;

export const rowOf = (id: string): PlannerExercise => {
  const row = CATALOG.find((e) => e.exercise_id === id);
  if (row === undefined) throw new Error(`no exercise ${id}`);
  return row;
};
const firstRow = (test: (r: PlannerExercise) => boolean): PlannerExercise => {
  const row = CATALOG.find(test);
  if (row === undefined) throw new Error("no matching exercise");
  return row;
};

/** Core isolation without equipment: no compound, no pattern of a slot. */
export const FILLER = rowOf("crunch");
export const BARBELL = rowOf("bench-press");
export const JUMP = rowOf("jump-squat");
/** A squat without equipment: with eight sets a heavy leg day. */
export const LEG_ROW = firstRow(
  (r) =>
    r.kind === "strength" &&
    r.needs.length === 0 &&
    traitsOf(r).pattern === "squat" &&
    traitsOf(r).measure === "reps",
);

/** An exercise with a `medium` load in a body area (reviewed or not). */
export const MEDIUM_PICK = (() => {
  for (const row of CATALOG) {
    const traits = traitsOf(row);
    if (row.kind !== "strength" || traits.measure !== "reps") continue;
    for (const [area, load] of Object.entries(traits.area_load))
      if (load !== undefined && load.level === "medium")
        return { row, area: area as BodyArea };
  }
  throw new Error("no medium area load in the catalog");
})();

/** An exercise with a reviewed `high` load in a body area. */
export const PROTECT_PICK = (() => {
  for (const row of CATALOG) {
    const traits = traitsOf(row);
    if (row.kind !== "strength" || traits.measure !== "reps") continue;
    for (const [area, load] of Object.entries(traits.area_load))
      if (load !== undefined && load.level === "high" && load.reviewed)
        return { row, area: area as BodyArea };
  }
  throw new Error("no reviewed high area load in the catalog");
})();

export function swapTo(item: Item, row: PlannerExercise): void {
  item.exercise_id = row.exercise_id;
  item.traits = traitsOf(row);
  item.catalog = {
    known: true,
    kind: row.kind,
    level: row.level,
    needs: [...row.needs],
    execution_mode: row.default_execution_mode,
  };
  item.primary_muscles = [...row.primary_muscles];
  item.secondary_muscles = [...row.secondary_muscles];
}

export const wrap = (d: number): IsoWeekday =>
  (((((d - 1) % 7) + 7) % 7) + 1) as IsoWeekday;
const lastItemOf = (s: Session): Item | undefined =>
  s.items[s.items.length - 1];

/** Sessions of the scaffold that are no `runner_strength` add-on. */
export function fullSessions(c: PlanCase, p: PlanUnderCheck): Session[] {
  const supplementary = new Set<string>();
  for (const [key, id] of Object.entries(c.scaffold.bindings)) {
    if (!key.startsWith("s:")) continue;
    const t = c.scaffold.template.sessions.find(
      (s) => s.session_key === key.slice(2),
    );
    if (t?.supplementary === true) supplementary.add(id);
  }
  return p.sessions.filter((s) => !supplementary.has(s.session_id));
}

export const strengthBeginnerOf = (c: PlanCase): boolean =>
  c.scaffold.template.levels.strength === "beginner";
export const runBeginnerOf = (c: PlanCase): boolean =>
  c.scaffold.template.levels.run === "beginner";

/** A heavy leg day: an existing one, or the last position of a session made one. */
export function heavyDayOf(
  c: PlanCase,
  p: PlanUnderCheck,
): { weekday: IsoWeekday; session: Session } | null {
  const level = (day: IsoWeekday) =>
    evaluate(c, p).leg_load_by_weekday[day]?.level;
  const existing = ALL_DAYS.find((d) => level(d) === "heavy");
  if (existing !== undefined) {
    const session = p.sessions.find((s) => s.weekday === existing);
    if (session !== undefined) return { weekday: existing, session };
  }
  const session = p.sessions.find(
    (s) => s.weekday !== null && s.items.length >= 2,
  );
  const last = session === undefined ? undefined : lastItemOf(session);
  if (session === undefined || last === undefined) return null;
  swapTo(last, LEG_ROW);
  last.sets = 8;
  last.target_rir = 1;
  const weekday = session.weekday as IsoWeekday;
  return level(weekday) === "heavy" ? { weekday, session } : null;
}

export const addRun = (
  p: PlanUnderCheck,
  weekday: IsoWeekday | null,
  run_type: string,
  minutes: number,
  over: Partial<Run> = {},
): Run => {
  const run = easyRun(`mut-run-${p.runs.length + 1}`, weekday, {
    run_type,
    minutes,
    ...over,
  });
  p.runs.push(run);
  return run;
};

export const trainingDaysOf = (p: PlanUnderCheck): Set<IsoWeekday> =>
  planDays(p).days;

const standardDayCount = (s: Planned): number =>
  s.standard_week.days.filter(
    (d) =>
      !d.skipped &&
      (d.strength !== null ||
        d.runs.some((r) => r.is_race !== true) ||
        d.cardio.length > 0),
  ).length;

const DAY_CAP_NOTICES = [
  "days_capped_fixed_weekdays",
  "beginner_days_capped",
  "modules_exceed_days",
  "strength_days_wish_raised",
];

/** Positions that train a group as primary group, as the rules count it. */
export function itemsOfGroup(
  c: PlanCase,
  p: PlanUnderCheck,
  sessions: readonly Session[],
  group: string,
): Array<{ session: Session; item: Item }> {
  const counter = volumeCounter(
    deriveRuleInput(p, c.scaffold, c.profile, ctx(c.state)),
  );
  return sessions.flatMap((session) =>
    session.items
      .filter((item) => counter.primaryGroupsOf(item).includes(group as never))
      .map((item) => ({ session, item })),
  );
}

const edit = (
  c: PlanCase,
  change: (p: PlanUnderCheck) => boolean | void,
): Edit | null => {
  const p = copy(c.plan);
  return change(p) === false ? null : { plan: p };
};
const withProfile = (
  c: PlanCase,
  patch: Partial<PlannerProfile>,
  change: (p: PlanUnderCheck) => boolean | void = () => undefined,
): Edit | null => {
  const p = copy(c.plan);
  if (change(p) === false) return null;
  return { plan: p, profile: { ...c.profile, ...patch } };
};

export type CheckedCode =
  | (typeof PLAN_RULE_CODES_HARD)[number]
  | (typeof PLAN_RULE_CODES_OVERRIDABLE)[number];

/** One mutator per hard and overridable rule (the 41 rules of E5 1.5). */
export const MUTATORS: Record<CheckedCode, Mutator> = {
  /* ---- hard */
  missing_required_input: (c) => withProfile(c, { health_notice: null }),
  age_below_minimum: (c) => withProfile(c, { age_years: 17 }),
  days_total_exceeded: (c) => {
    const count = trainingDaysOf(c.plan).size;
    const extra =
      c.profile.modules.strength &&
      c.profile.modules.running &&
      c.profile.run_placement === "extra";
    if (
      count < 2 ||
      extra ||
      c.scaffold.template.notices.some((n) => DAY_CAP_NOTICES.includes(n.code))
    )
      return null;
    return withProfile(c, { days_per_week: count - 1 });
  },
  fixed_day_violated: (c) => {
    // Stresstest r2: extra runs without running days may lie besides the
    // fixed (strength) days, so a strength day is taken out first.
    const strengthDays = c.plan.sessions
      .map((s) => s.weekday)
      .filter((d): d is IsoWeekday => d !== null);
    const day =
      [...strengthDays].sort()[0] ?? [...trainingDaysOf(c.plan)].sort()[0];
    if (day === undefined) return null;
    return withProfile(c, {
      training_days: ALL_DAYS.filter((d) => d !== day),
    });
  },
  no_rest_day: (c) =>
    edit(c, (p) => {
      for (const d of freeDays(p)) addRun(p, d, "base", 30);
    }),
  rep_range_missing: (c) =>
    edit(c, (p) => {
      const item = itemsOf(p).find(
        (i) => i.traits !== null && i.traits.measure === "reps",
      );
      if (item === undefined) return false;
      item.reps_min = null;
    }),
  avoided_exercise: (c) => {
    const item = itemsOf(c.plan)[0];
    if (item === undefined) return null;
    return withProfile(c, { avoided_exercise_ids: [item.exercise_id] });
  },
  equipment_impossible: (c) =>
    withProfile(
      c,
      { environment: "home", equipment: [], place_by_weekday: null },
      (p) => {
        const last = itemsOf(p).at(-1);
        if (last === undefined) return false;
        swapTo(last, BARBELL);
      },
    ),
  unknown_exercise: (c) =>
    edit(c, (p) => {
      const item = itemsOf(p)[0];
      if (item === undefined) return false;
      item.exercise_id = "zzz-unbekannt";
      item.traits = null;
      item.catalog = {
        known: false,
        kind: null,
        level: null,
        needs: [],
        execution_mode: null,
      };
    }),
  warning_sign_active: (c) =>
    withProfile(c, { safety_state: "stop_and_check" }),
  race_beyond_half_marathon: (c) =>
    withProfile(c, {
      modules: { ...c.profile.modules, running: true },
      run: { ...(c.profile.run ?? RUN), race_distance_km: 42.195 },
    }),
  /* ---- overridable */
  strength_sessions_mismatch: (c) =>
    edit(c, (p) => {
      const first = p.sessions[0];
      p.sessions.push(
        first === undefined
          ? {
              session_id: "mut-s",
              session_name: "Extra",
              weekday: null,
              cardio_finisher_min: null,
              items: [],
            }
          : { ...copy(first), session_id: "mut-s", weekday: null },
      );
    }),
  run_sessions_mismatch: (c) =>
    edit(c, (p) => {
      addRun(p, null, "base", 30);
    }),
  fewer_days_than_skeleton: (c) =>
    edit(c, (p) => {
      const { days, unplaced } = planDays(p);
      const sorted = [...days].sort((a, b) => a - b);
      if (unplaced > 0 || sorted.length < 2) return false;
      if (sorted.length - 1 >= standardDayCount(c.scaffold)) return false;
      const [keep, drop] = sorted as [IsoWeekday, IsoWeekday];
      for (const s of p.sessions) if (s.weekday === drop) s.weekday = keep;
      for (const r of p.runs) if (r.weekday === drop) r.weekday = keep;
      for (const u of p.cardio) if (u.weekday === drop) u.weekday = keep;
    }),
  hard_run_after_heavy_legs: (c) =>
    edit(c, (p) => {
      const heavy = heavyDayOf(c, p);
      if (heavy === null) return false;
      addRun(p, wrap(heavy.weekday + 1), "intervals", 40);
    }),
  run_inside_heavy_leg_session: (c) =>
    edit(c, (p) => {
      const heavy = heavyDayOf(c, p);
      if (heavy === null) return false;
      addRun(p, null, "base", 20, {
        placement: "after_strength",
        after_session_id: heavy.session.session_id,
      });
    }),
  hard_run_same_day_heavy_legs: (c) =>
    edit(c, (p) => {
      const heavy = heavyDayOf(c, p);
      if (heavy === null) return false;
      addRun(p, heavy.weekday, "intervals", 40);
    }),
  long_run_next_to_heavy_legs: (c) =>
    edit(c, (p) => {
      const heavy = heavyDayOf(c, p);
      if (heavy === null) return false;
      addRun(p, heavy.weekday, "long", HEAVY_AFTER_LONG_BLOCK_MIN + 30);
    }),
  hard_run_before_heavy_legs: (c) =>
    edit(c, (p) => {
      // Running first bundles the hard days (R-F50-04): no finding there.
      if (c.scaffold.template.priority === "running") return false;
      const heavy = heavyDayOf(c, p);
      if (heavy === null) return false;
      addRun(p, wrap(heavy.weekday - 1), "intervals", 40);
    }),
  long_run_before_heavy_legs: (c) =>
    edit(c, (p) => {
      const heavy = heavyDayOf(c, p);
      if (heavy === null) return false;
      addRun(
        p,
        wrap(heavy.weekday - 1),
        "long",
        HEAVY_AFTER_LONG_BLOCK_MIN - 30,
      );
    }),
  leg_load_above_skeleton: (c) =>
    edit(c, (p) => {
      const week = weekOf(c.scaffold, c.state);
      const rank = { none: 0, light: 1, heavy: 2 } as const;
      const session = p.sessions.find((s) => {
        if (s.weekday === null || s.items.length < 2) return false;
        const tpl = c.scaffold.template.days.find(
          (d) => d.weekday === s.weekday,
        );
        const wk = week.days.find((d) => d.weekday === s.weekday && !d.skipped);
        return (
          Math.max(
            rank[tpl?.leg_load ?? "none"],
            rank[wk?.leg_load ?? "none"],
          ) < 2
        );
      });
      const last = session === undefined ? undefined : lastItemOf(session);
      if (last === undefined) return false;
      swapTo(last, LEG_ROW);
      last.sets = 10;
      last.target_rir = 1;
    }),
  protect_area_high_load: (c) =>
    withProfile(c, { protect_areas: [PROTECT_PICK.area] }, (p) => {
      const last = itemsOf(p).at(-1);
      if (last === undefined) return false;
      swapTo(last, PROTECT_PICK.row);
    }),
  time_budget_exceeded: (c) =>
    edit(c, (p) => {
      const session = p.sessions.find((x) =>
        x.items.some((i) => i.sets !== null),
      );
      const item = session?.items.find((i) => i.sets !== null);
      if (session === undefined || item === undefined) return false;
      // More sets until the session needs more than 1.5 times its budget.
      for (let i = 0; i < 12; i++) {
        item.sets = (item.sets as number) + 20;
        const ratio = deriveRuleInput(p, c.scaffold, c.profile, ctx(c.state))
          .session_minutes[session.session_id]?.budget_ratio;
        if (ratio !== null && ratio !== undefined && ratio > 1.5) return;
      }
      return false;
    }),
};

/** The 41 checked rules, hard first (E5 1.5, A2-abgleich 4). */
export const CHECKED_CODES: readonly CheckedCode[] = [
  ...PLAN_RULE_CODES_HARD,
  ...PLAN_RULE_CODES_OVERRIDABLE,
];
