/**
 * Shared fixtures of the planner suite (ARN-WP W2-08, E5 1.2, 2.1, 2.2).
 * Not a test file. Profile P0 and state S0 of E5 1.2, the generator of E5
 * 2.1 with its six mandatory streams, and the helpers that read the planner
 * output back (week codes, spacing pairs, leg-load recomputation).
 */
import { planTemplate } from "../src/analytics/planner/template";
import { isShinPlace } from "../src/analytics/planner/template-runner";
import { LEG_SET_PATTERNS } from "../src/analytics/planner/template-slots";
import {
  isForbiddenForPlanner,
  legsEntry,
  pairRules,
  runEntry,
  type SpacingEntry,
} from "../src/analytics/planner/spacing";
import type {
  IsoWeekday,
  PlannerExercise,
  PlannerMode,
  PlannerProfile,
  PlannerState,
  PrimaryGoal,
  VolumeGroup,
  WeekTemplate,
  SessionSlot,
} from "../src/analytics/planner/types";
import { standardStateFor } from "../src/analytics/planner/week";
import { STARTER_EXERCISES } from "../src/shared/exercise-starter-catalog";

export const CATALOG: PlannerExercise[] = STARTER_EXERCISES.map((e) => ({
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

export type Run = NonNullable<PlannerProfile["run"]>;
/** "Läufer int." of E5 1.2. */
export const RUN: Run = {
  goal: "fitness",
  race_date: null,
  race_distance_km: null,
  runs_per_week: null,
  long_run_weekday: null,
  base_minutes_per_week: 120,
  longest_run_4w_min: 45,
  long_run_minutes_max: null,
  long_run_minutes_firm: false,
  run_level: "intermediate",
  run_gap: "none",
};
/** "Läufer Anf." of E5 1.2. */
export const RUN_BEGINNER: Partial<Run> = {
  longest_run_4w_min: 0,
  base_minutes_per_week: 0,
  run_level: "beginner",
  /** Mapping of runs_last_3m = 0: no runs in the last three months. */
  run_gap: "3to12m",
};
export const MODULES = {
  strength: true,
  running: false,
  mobility: false,
  morning_routine: false,
  mobility_sessions: false,
};

/** P0 of E5 1.2. */
export function p0(over: Partial<PlannerProfile> = {}): PlannerProfile {
  return {
    path: "arnold_plan",
    modules: MODULES,
    primary_goal: "muscle_gain",
    secondary_goals: [],
    strength_level: "intermediate",
    strength_last_training: "current",
    inactive_3m: false,
    days_per_week: 4,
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
    job: "moving",
    age_years: null,
    health_notice: { text_version: "v1", adult_confirmed: true },
    supersets_allowed: true,
    short_rests_by_choice: null,
    cardio_finisher_wanted: null,
    current_cardio_minutes_week: null,
    run: null,
    mobility: null,
    ...over,
  };
}
export const withRun = (
  over: Partial<PlannerProfile> = {},
  run: Partial<Run> = {},
): PlannerProfile =>
  p0({
    modules: { ...MODULES, running: true },
    run_placement: "split",
    ...over,
    run: { ...RUN, ...run },
  });
export const runOnly = (
  over: Partial<PlannerProfile> = {},
  run: Partial<Run> = {},
): PlannerProfile =>
  withRun(
    {
      modules: { ...MODULES, strength: false, running: true },
      primary_goal: "endurance_running",
      strength_level: null,
      run_placement: null,
      ...over,
    },
    run,
  );

/** S0: Monday 2026-12-07. */
export const MON = "2026-12-07";
export const addDays = (date: string, n: number): string => {
  const [y, m, d] = date.split("-").map(Number) as [number, number, number];
  return new Date(Date.UTC(y, m - 1, d + n)).toISOString().slice(0, 10);
};
export const isoWeekdayOf = (date: string): IsoWeekday => {
  const [y, m, d] = date.split("-").map(Number) as [number, number, number];
  return (((new Date(Date.UTC(y, m - 1, d)).getUTCDay() + 6) % 7) +
    1) as IsoWeekday;
};

export const plan = (
  profile: PlannerProfile,
  mode: PlannerMode = "rebuild",
): WeekTemplate => planTemplate(profile, mode, CATALOG);

/* ------------------------------------------------------------ read-back */

export function codeOf(t: WeekTemplate, day: number): string {
  const d = t.days[day - 1]!;
  const parts: string[] = [];
  const s = t.sessions.find((x) => x.weekday === day && !x.supplementary);
  if (s)
    parts.push(
      s.leg_load === "heavy" ? "Kh" : s.leg_load === "light" ? "Kl" : "K0",
    );
  for (const id of d.run_slot_ids) {
    const r = t.runs.find((x) => x.run_slot_id === id)!;
    parts.push(
      r.is_race ? "Race" : r.counts_as_hard ? "Lh" : r.long ? "Llang" : "Le",
    );
  }
  if (t.sessions.some((x) => x.weekday === day && x.supplementary))
    parts.push("Kr");
  if (d.cardio_slot_ids.length > 0) parts.push("C");
  return parts.length ? parts.join("+") : "R";
}
export const weekCodes = (t: WeekTemplate): string[] =>
  [1, 2, 3, 4, 5, 6, 7].map((d) => codeOf(t, d));

const TRAINING_KINDS = new Set(["strength", "run", "strength_run", "cardio"]);
export const trainingDays = (t: WeekTemplate): number[] =>
  t.days.filter((d) => TRAINING_KINDS.has(d.kind)).map((d) => d.weekday);
export const restDays = (t: WeekTemplate): number => 7 - trainingDays(t).length;
export const heavyDays = (t: WeekTemplate): number[] =>
  t.days.filter((d) => d.leg_load === "heavy").map((d) => d.weekday);
export const hardUnits = (t: WeekTemplate): number =>
  t.runs.filter((r) => r.counts_as_hard && !r.is_race).length +
  heavyDays(t).length +
  t.cardio.filter((c) => c.counts_as_hard).length;
export const nextDay = (d: number): IsoWeekday => ((d % 7) + 1) as IsoWeekday;

/** Every pair of the week the planner must never build (U-a-15), recomputed from the output. */
export function forbiddenPairs(t: WeekTemplate): string[] {
  const ctx = {
    priority: t.priority,
    beginner_or_early_block: t.levels.strength === "beginner",
  };
  type Item = { e: SpacingEntry; session: string | null };
  const entries = (day: number): Item[] => {
    const out: Item[] = [];
    for (const s of t.sessions.filter((x) => x.weekday === day))
      out.push({ e: legsEntry(s.leg_load), session: s.session_key });
    for (const r of t.runs.filter((x) => x.weekday === day))
      out.push({
        e: runEntry({ run_type: r.run_type as "base", minutes: r.minutes_max }),
        session: r.after_session_key,
      });
    for (const c of t.cardio.filter((x) => x.weekday === day))
      out.push({
        e: {
          kind: "run",
          role: c.counts_as_hard ? "hard" : "easy",
          race: false,
          minutes: c.minutes,
        },
        session: null,
      });
    return out;
  };
  const found: string[] = [];
  for (let a = 1; a <= 7; a++)
    for (let b = 1; b <= 7; b++) {
      const gap = (b - a + 7) % 7;
      const xs = entries(a);
      const ys = entries(b);
      xs.forEach((x, i) =>
        ys.forEach((y, j) => {
          if (gap === 0 && i >= j) return;
          const same =
            gap === 0 &&
            ((x.e.kind === "legs" && y.session === x.session) ||
              (y.e.kind === "legs" && x.session === y.session));
          for (const row of pairRules(
            { first: x.e, second: y.e, gap, same_session: same },
            ctx,
          ))
            if (isForbiddenForPlanner(row)) found.push(`${row.id}@${a}->${b}`);
        }),
      );
    }
  const walk = t.runs
    .filter((r) => r.run_type === "run_walk")
    .map((r) => r.weekday!);
  for (const d of walk)
    if (walk.includes(nextDay(d))) found.push(`run_walk@${d}`);
  return found;
}

/**
 * Patterns of a slot that carries leg sets (VA-4: `LEG_SET_PATTERNS`, the leg
 * patterns plus `isolation_lower`; a slot is named after its representative).
 */
export const LEG_SLOT_PATTERNS: ReadonlySet<string> = new Set(LEG_SET_PATTERNS);
/** The place for the shin has such a pattern but holds no leg sets. */
export const carriesLegSets = (slot: Pick<SessionSlot, "pattern" | "filter">) =>
  LEG_SLOT_PATTERNS.has(slot.pattern) && !isShinPlace(slot);
export type LegLevel = "none" | "light" | "heavy";
const LEG_RANK: Record<LegLevel, number> = { none: 0, light: 1, heavy: 2 };
export const legRank = (l: LegLevel): number => LEG_RANK[l];

/** F27 recomputed from the slots of a session (P11). Unknown counts heavy. */
export function legLoadFromSlots(
  t: WeekTemplate,
  sessionKey: string,
): { level: LegLevel; legSets: number } {
  const s = t.sessions.find((x) => x.session_key === sessionKey)!;
  let sets = 0;
  let lowRir = false;
  let unknown = false;
  for (const slot of s.slots) {
    if (!carriesLegSets(slot)) continue;
    sets += slot.sets_target;
    if (slot.sets_target > 0) {
      // A hold row has no RIR target: null has no effect there (CountedItem).
      if (slot.target_rir === null && slot.target_seconds === null)
        unknown = true;
      else if (slot.target_rir === null) continue;
      else if (slot.target_rir < 3) lowRir = true;
    }
  }
  if (unknown || sets >= 6 || (sets > 0 && lowRir))
    return { level: "heavy", legSets: sets };
  return { level: sets === 0 ? "none" : "light", legSets: sets };
}

/**
 * W2-09b: days on which the week dropped a unit with a notice (race day, X−1,
 * X+1, taper, K2); `all` when the run-walk re-entry capped the runs.
 */
export function droppedDays(w: {
  notices?: Array<{ code: string; data: Record<string, unknown> }>;
}): { dates: Set<string>; all: boolean } {
  const dates = new Set<string>();
  let all = false;
  for (const n of w.notices ?? []) {
    if (n.code === "run_walk_capped") all = true;
    if (typeof n.data.date_local === "string") dates.add(n.data.date_local);
  }
  return { dates, all };
}

/** Leg sets of one planned day, from its slots (calves and the rest never count). */
export function legSetsOfPlannedDay(
  t: WeekTemplate,
  d: {
    strength: {
      session_key: string;
      slots: Array<{ slot_id: string; sets_target: number }>;
    } | null;
  },
): number {
  if (d.strength === null) return 0;
  const s = t.sessions.find((x) => x.session_key === d.strength!.session_key)!;
  let sum = 0;
  for (const slot of d.strength.slots) {
    const def = s.slots.find((x) => x.slot_id === slot.slot_id);
    if (def && carriesLegSets(def)) sum += slot.sets_target;
  }
  return sum;
}

/* -------------------------------------------------------------- generator */

export const SEED = 20261203;
export const pick = <T>(rng: () => number, values: readonly T[]): T =>
  values[Math.floor(rng() * values.length)]!;
const weighted = <T>(rng: () => number, rows: Array<[T, number]>): T => {
  const total = rows.reduce((s, r) => s + r[1], 0);
  let x = rng() * total;
  for (const [v, w] of rows) {
    x -= w;
    if (x < 0) return v;
  }
  return rows[rows.length - 1]![0];
};
const ALL_DAYS: IsoWeekday[] = [1, 2, 3, 4, 5, 6, 7];
const subset = <T>(rng: () => number, values: readonly T[], n: number): T[] => {
  const pool = [...values];
  const out: T[] = [];
  while (out.length < n && pool.length > 0)
    out.push(pool.splice(Math.floor(rng() * pool.length), 1)[0]!);
  return out;
};

/** Streams of E5 2.1: a to f. `free` is the open generator. */
export type Stream = "free" | "a" | "b" | "c" | "d" | "f";

export interface GeneratorOptions {
  stream?: Stream;
  /** Index inside the stream (cells of stream d). */
  index?: number;
}

const FIXED_BLOCKS: IsoWeekday[][] = [
  [1, 2, 3],
  [4, 5, 6],
  [6, 7, 1],
];

export function randomProfile(
  rng: () => number,
  opts: GeneratorOptions = {},
): PlannerProfile {
  const stream = opts.stream ?? "free";
  const mod = weighted<"s" | "r" | "b">(rng, [
    ["s", 40],
    ["r", 15],
    ["b", 45],
  ]);
  let strength = mod !== "r";
  let running = mod !== "s";
  let days = weighted<number>(rng, [
    [1, 5],
    [2, 5],
    [3, 21],
    [4, 21],
    [5, 21],
    [6, 21],
    [7, 5],
  ]);
  let sessionMinutes = pick(rng, [20, 30, 45, 60, 75, 90, 120]);
  let cellPriority: "strength" | "running" | "balanced" | null = null;
  if (stream === "b") days = 1;
  if (stream === "c") sessionMinutes = pick(rng, [90, 105, 120]);
  if (stream === "f") {
    strength = true;
    running = true;
  }
  if (stream === "d") {
    const cell = opts.index ?? 0;
    days = 2 + (cell % 5);
    cellPriority = (["strength", "running", "balanced"] as const)[
      Math.floor(cell / 5) % 3
    ]!;
    strength = true;
    running = true;
  }
  const goals: PrimaryGoal[] = running
    ? [
        "muscle_gain",
        "strength",
        "fat_loss",
        "general_fitness",
        "endurance_running",
      ]
    : ["muscle_gain", "strength", "fat_loss", "general_fitness"];
  let primary: PrimaryGoal = strength
    ? pick(rng, goals)
    : pick(rng, ["endurance_running", "general_fitness"] as PrimaryGoal[]);
  if (cellPriority === "running") primary = "endurance_running";
  if (cellPriority === "strength")
    primary = pick(rng, [
      "muscle_gain",
      "strength",
      "general_fitness",
    ] as const);
  if (cellPriority === "balanced") primary = "muscle_gain";

  const fixedRoll = rng();
  let trainingDays: IsoWeekday[] | null = null;
  if (stream === "a") trainingDays = pick(rng, FIXED_BLOCKS);
  else if (fixedRoll >= 0.4 && fixedRoll < 0.8)
    trainingDays = subset(rng, ALL_DAYS, days).sort();
  else if (fixedRoll >= 0.8 && fixedRoll < 0.9) trainingDays = [1, 2, 3];
  else if (fixedRoll >= 0.9) {
    const n = Math.max(1, Math.min(7, days + (rng() < 0.5 ? -1 : 1)));
    trainingDays = subset(rng, ALL_DAYS, n).sort();
  }
  if (stream === "a") days = trainingDays!.length;

  const env = pick(rng, ["gym", "gym", "home", "outdoor", "mixed"] as const);
  const place: PlannerProfile["place_by_weekday"] =
    env === "mixed" && rng() < 0.3
      ? Object.fromEntries(
          subset(rng, ALL_DAYS, 3).map((d) => [d, pick(rng, ["gym", "home"])]),
        )
      : null;
  const beginnerRunner = rng() < 0.35;
  let run: Run | null = null;
  if (running) {
    const goal = pick(rng, [
      "fitness",
      "fitness",
      "5k",
      "10k",
      "half_marathon",
    ] as const);
    const km: Record<string, number | null> = {
      fitness: null,
      "5k": 5,
      "10k": 10,
      half_marathon: 21.0975,
    };
    run = {
      ...RUN,
      goal,
      race_date: null,
      race_distance_km: km[goal] ?? null,
      runs_per_week: rng() < 0.3 ? null : 1 + Math.floor(rng() * 6),
      long_run_weekday: rng() < 0.6 ? null : pick(rng, ALL_DAYS),
      long_run_minutes_max:
        rng() < 0.6 ? null : pick(rng, [45, 60, 75, 90, 120]),
      long_run_minutes_firm: rng() < 0.25,
      longest_run_4w_min: beginnerRunner
        ? 0
        : pick(rng, [15, 30, 45, 60, 90, 120]),
      base_minutes_per_week: beginnerRunner
        ? 0
        : pick(rng, [30, 60, 120, 200, null]),
      run_level: beginnerRunner
        ? "beginner"
        : pick(rng, ["intermediate", "advanced"] as const),
      run_gap: pick(rng, ["none", "none", "lt3m", "3to12m", "gt12m"] as const),
    };
    if (cellPriority !== null && cellPriority !== "strength") {
      run.goal = "10k";
      run.race_distance_km = 10;
    }
    if (cellPriority === "strength") {
      run.goal = "fitness";
      run.race_distance_km = null;
    }
    run.race_date = run.race_distance_km === null ? null : "2027-03-01";
  }
  const both = strength && running;
  const placement = both
    ? stream === "f"
      ? null
      : weighted<PlannerProfile["run_placement"]>(rng, [
          [null, 25],
          ["split", 30],
          ["combine", 25],
          ["extra", 20],
        ])
    : null;
  const age = weighted<number | null>(rng, [
    [null, 40],
    [18 + Math.floor(rng() * 42), 30],
    [60 + Math.floor(rng() * 21), 30],
  ]);
  const protect = subset(
    rng,
    [
      "shoulder",
      "elbow",
      "wrist",
      "neck",
      "lower_back",
      "hip",
      "knee",
      "ankle",
    ] as const,
    weighted<number>(rng, [
      [0, 60],
      [1, 25],
      [2, 10],
      [3, 5],
    ]),
  );
  const profile = p0({
    modules: { ...MODULES, strength, running },
    primary_goal: primary,
    secondary_goals:
      rng() < 0.5
        ? subset(
            rng,
            goals.filter((g) => g !== primary),
            1 + Math.floor(rng() * 2),
          )
        : [],
    strength_level: strength
      ? // Since 05.12.2026 an unknown level gives needs_input; the fourth
        // choice stays so the seeds keep their sequence.
        pick(rng, ["beginner", "intermediate", "advanced", "advanced"] as const)
      : null,
    strength_last_training: pick(rng, [
      "current",
      "lt3m",
      "3to12m",
      "gt12m",
      "never",
      null,
    ] as const),
    inactive_3m: pick(rng, [false, false, true, null] as const),
    days_per_week: days,
    training_days: trainingDays,
    session_minutes: sessionMinutes,
    environment: env,
    place_by_weekday: place,
    equipment: env === "home" && rng() < 0.5 ? [] : ["dumbbells", "bench"],
    run_placement: placement,
    priority_override: cellPriority,
    focus_muscle_groups: subset(
      rng,
      ["chest", "back", "shoulders", "legs", "arms", "abs"],
      weighted<number>(rng, [
        [0, 70],
        [1, 15],
        [2, 10],
        [3, 5],
      ]),
    ),
    avoided_exercise_ids:
      rng() < 0.2
        ? subset(rng, CATALOG, 1 + Math.floor(rng() * 3)).map(
            (e) => e.exercise_id,
          )
        : [],
    protect_areas: protect,
    protect_areas_temp:
      rng() < 0.1 ? [pick(rng, ["knee", "shoulder", "ankle"] as const)] : [],
    job: pick(rng, ["sitting", "moving", "physical", "mixed", null] as const),
    age_years: age,
    cardio_finisher_wanted: rng() < 0.15 ? true : null,
    current_cardio_minutes_week: rng() < 0.3 ? Math.floor(rng() * 120) : null,
    run,
  });
  if (stream !== "d") return profile;
  // Stream d: the 15 clean cells of the F9 table (days 2 to 6 x priority).
  return {
    ...profile,
    run_placement: "split",
    training_days: null,
    strength_level: "intermediate",
    strength_last_training: "current",
    inactive_3m: false,
    protect_areas: [],
    protect_areas_temp: [],
    age_years: null,
    job: "moving",
    secondary_goals: [],
    run: profile.run
      ? {
          ...profile.run,
          runs_per_week: null,
          run_level: "intermediate",
          run_gap: "none",
          longest_run_4w_min: 45,
          long_run_weekday: null,
          long_run_minutes_max: null,
        }
      : null,
  };
}

/** A random state for planWeek (E5 2.1 "Zustand"). */
export function randomState(
  rng: () => number,
  t: WeekTemplate,
  profile: PlannerProfile,
): PlannerState {
  const weeksSince = Math.floor(rng() * 31);
  const mon = addDays("2026-01-05", 7 * Math.floor(rng() * 100));
  const mid = weeksSince === 0 && rng() < 0.3;
  const hasRace = profile.run?.race_distance_km != null;
  const base = standardStateFor(t, mon);
  return {
    ...base,
    week_start_local: mon,
    today_local: mid ? addDays(mon, Math.floor(rng() * 5)) : mon,
    plan_start_date: mid
      ? addDays(mon, 1 + Math.floor(rng() * 5))
      : addDays(mon, -7 * weeksSince),
    completed: {
      strength: Math.floor(rng() * 60),
      runs: Math.floor(rng() * 60),
      mobility: 0,
    },
    days_to_race: hasRace && rng() < 0.5 ? 5 + Math.floor(rng() * 196) : null,
    longest_30d_min: rng() < 0.5 ? null : Math.floor(rng() * 151),
    strength_gap_days: rng() < 0.5 ? null : Math.floor(rng() * 401),
    run_gap_days: rng() < 0.6 ? null : Math.floor(rng() * 121),
    weeks_since_lighter_week: Math.floor(rng() * 9),
    run_build_week: 1 + Math.floor(rng() * 4),
    leg_block_week: 1 + Math.floor(rng() * 8),
    // W2-09b (B-17): the branches without a property test so far.
    ...randomLocks(rng, mon),
  };
}

function randomLocks(
  rng: () => number,
  mon: string,
): Pick<
  PlannerState,
  | "run_block_start_date"
  | "lighter_week"
  | "days_since_race"
  | "last_race_distance"
  | "plyo_block_week"
> {
  const since = rng() < 0.2 ? Math.floor(rng() * 9) : null;
  const lighter = rng();
  return {
    run_block_start_date:
      rng() < 0.3 ? addDays(mon, -Math.floor(rng() * 40)) : null,
    lighter_week:
      lighter < 0.1 ? "strength" : lighter < 0.15 ? "overload" : null,
    days_since_race: since,
    last_race_distance:
      since === null ? null : pick(rng, ["5k", "10k", "half_marathon", null]),
    plyo_block_week: rng() < 0.2 ? 1 + Math.floor(rng() * 16) : null,
  };
}

/* ------------------------------------------------------------ B cases */

const HM = 21.0975;
export interface BCase {
  id: string;
  profile: PlannerProfile;
  mode: PlannerMode;
  /** Plan start for planWeek (Monday S0 unless stated). */
  start?: string;
}
export const B03 = (): PlannerProfile =>
  withRun(
    {
      secondary_goals: ["endurance_running"],
      run_placement: "split",
      days_per_week: 4,
    },
    { goal: "fitness" },
  );
export const B19 = (): PlannerProfile =>
  withRun(
    {
      primary_goal: "strength",
      run_placement: "combine",
      days_per_week: 4,
      session_minutes: 90,
    },
    { runs_per_week: 2 },
  );
export const B07 = (): PlannerProfile =>
  withRun(
    {
      primary_goal: "strength",
      strength_level: "advanced",
      run_placement: "extra",
      days_per_week: 5,
    },
    { ...RUN_BEGINNER, runs_per_week: 2, run_gap: "3to12m" },
  );
const race = (km: number, date: string): Partial<Run> => ({
  goal: km === 5 ? "5k" : km === 10 ? "10k" : "half_marathon",
  race_distance_km: km,
  race_date: date,
});
const hmRun = (extra: Partial<Run> = {}): PlannerProfile =>
  withRun(
    { primary_goal: "endurance_running", days_per_week: 4 },
    {
      ...race(HM, "2027-03-29"),
      longest_run_4w_min: 60,
      runs_per_week: 3,
      ...extra,
    },
  );

/** B01 to B37 as planner inputs (E5 1.3), with variants. */
export const B_CASES: BCase[] = [
  {
    id: "B01",
    mode: "rebuild",
    profile: p0({
      strength_level: "beginner",
      days_per_week: 3,
      session_minutes: 45,
    }),
  },
  { id: "B02", mode: "rebuild", profile: p0() },
  { id: "B03", mode: "rebuild", profile: B03() },
  { id: "B04", mode: "rebuild", profile: { ...B03(), run_placement: null } },
  {
    id: "B05",
    mode: "rebuild",
    profile: withRun(
      { days_per_week: 4, run_placement: "extra" },
      { ...race(10, "2027-03-01"), runs_per_week: 2 },
    ),
  },
  {
    id: "B06",
    mode: "rebuild",
    profile: withRun(
      { primary_goal: "endurance_running", days_per_week: 5 },
      { ...race(HM, "2027-03-29"), longest_run_4w_min: 60 },
    ),
  },
  { id: "B07", mode: "rebuild", profile: B07() },
  { id: "B07-4+2", mode: "rebuild", profile: { ...B07(), days_per_week: 4 } },
  {
    id: "B07-combine",
    mode: "rebuild",
    profile: { ...B07(), run_placement: "combine" },
  },
  {
    id: "B08",
    mode: "rebuild",
    profile: withRun(
      {
        primary_goal: "endurance_running",
        strength_level: "beginner",
        days_per_week: 4,
      },
      { ...race(10, "2027-03-01"), longest_run_4w_min: 70 },
    ),
  },
  {
    id: "B09a",
    mode: "rebuild",
    profile: p0({ strength_level: "beginner", days_per_week: 6 }),
  },
  {
    id: "B09b",
    mode: "rebuild",
    profile: p0({
      strength_level: "beginner",
      days_per_week: 6,
      split: "upper_lower",
    }),
  },
  {
    id: "B10",
    mode: "rebuild",
    profile: p0({ training_days: [1, 2, 3], days_per_week: 3 }),
  },
  {
    id: "B11",
    mode: "rebuild",
    profile: withRun(
      { primary_goal: "strength", run_placement: "combine", days_per_week: 3 },
      { runs_per_week: 2 },
    ),
  },
  {
    id: "B12",
    mode: "rebuild",
    profile: p0({
      primary_goal: "fat_loss",
      strength_level: "beginner",
      days_per_week: 2,
      session_minutes: 30,
      environment: "home",
      job: "sitting",
    }),
  },
  {
    id: "B13",
    mode: "rebuild",
    profile: runOnly(
      { days_per_week: 2 },
      { ...RUN_BEGINNER, ...race(HM, "2027-01-18") },
    ),
  },
  {
    id: "B14",
    mode: "rebuild",
    profile: { ...B03(), protect_areas: ["knee"] },
  },
  {
    id: "B14b",
    mode: "rebuild",
    profile: { ...B03(), protect_areas: ["ankle"] },
  },
  {
    id: "B15",
    mode: "rebuild",
    profile: p0({
      primary_goal: "strength",
      days_per_week: 3,
      job: "physical",
    }),
  },
  {
    id: "B17",
    mode: "rebuild",
    profile: runOnly(
      { primary_goal: "general_fitness", days_per_week: 3 },
      { runs_per_week: 3 },
    ),
  },
  {
    id: "B18",
    mode: "rebuild",
    profile: p0({ focus_muscle_groups: ["chest", "back"] }),
  },
  { id: "B19", mode: "rebuild", profile: B19() },
  { id: "B19b", mode: "rebuild", profile: { ...B19(), session_minutes: 120 } },
  {
    id: "B19c",
    mode: "rebuild",
    profile: p0({ primary_goal: "strength", session_minutes: 120 }),
  },
  {
    id: "B19d",
    mode: "rebuild",
    profile: p0({ primary_goal: "fat_loss", session_minutes: 90 }),
  },
  { id: "B21", mode: "rebuild", profile: hmRun() },
  {
    id: "B21-75",
    mode: "rebuild",
    profile: hmRun({ long_run_minutes_max: 75 }),
  },
  {
    id: "B21-75firm",
    mode: "rebuild",
    profile: hmRun({ long_run_minutes_max: 75, long_run_minutes_firm: true }),
  },
  {
    id: "B22",
    mode: "rebuild",
    profile: withRun(
      { primary_goal: "fat_loss", days_per_week: 4, session_minutes: 45 },
      { runs_per_week: 2 },
    ),
  },
  {
    id: "B23",
    mode: "rebuild",
    profile: p0({ primary_goal: "strength", session_minutes: 45 }),
  },
  {
    id: "B25",
    mode: "rebuild",
    profile: withRun(
      {
        primary_goal: "general_fitness",
        age_years: 68,
        days_per_week: 3,
        session_minutes: 45,
      },
      { runs_per_week: 1 },
    ),
  },
  {
    id: "B25-40",
    mode: "rebuild",
    profile: withRun(
      {
        primary_goal: "general_fitness",
        age_years: 40,
        days_per_week: 3,
        session_minutes: 45,
      },
      { runs_per_week: 1 },
    ),
  },
  {
    id: "B26",
    mode: "rebuild",
    profile: runOnly(
      { days_per_week: 3 },
      { ...RUN_BEGINNER, goal: "5k", runs_per_week: 3 },
    ),
  },
  {
    id: "B27a",
    mode: "rebuild",
    profile: withRun(
      { primary_goal: "endurance_running", days_per_week: 5 },
      { ...race(10, "2026-12-13"), runs_per_week: 4 },
    ),
  },
  {
    id: "B29",
    mode: "rebuild",
    profile: p0({ days_per_week: 3, session_minutes: 45, environment: "home" }),
  },
  {
    id: "B30",
    mode: "rebuild",
    profile: withRun(
      {
        primary_goal: "endurance_running",
        strength_level: "beginner",
        days_per_week: 3,
      },
      { ...race(10, "2027-03-01"), runs_per_week: 2 },
    ),
  },
  {
    id: "B31",
    mode: "rebuild",
    profile: withRun(
      {
        strength_level: "beginner",
        primary_goal: "general_fitness",
        days_per_week: 4,
      },
      { runs_per_week: 2 },
    ),
  },
  {
    id: "B32",
    mode: "rebuild",
    profile: p0({
      environment: "mixed",
      place_by_weekday: { 1: "gym", 3: "home", 5: "gym" },
      days_per_week: 3,
    }),
  },
  {
    id: "B33",
    mode: "rebuild",
    profile: withRun(
      {
        primary_goal: "fat_loss",
        job: "sitting",
        strength_last_training: "gt12m",
        inactive_3m: true,
        days_per_week: 4,
      },
      RUN_BEGINNER,
    ),
  },
  { id: "B37", mode: "rebuild", profile: B03(), start: "2026-12-10" },
];

/**
 * W2-09c (OR-53 Nr. 1, OR-54 Nr. 1): fractional sets of a group in a planned
 * week, counted with the slots' `group_credits` as the template counts T
 * (F22, U-b-7). Skipped days do not count.
 */
export function groupSetsOfWeek(
  t: WeekTemplate,
  w: {
    days: Array<{
      skipped?: boolean;
      strength: {
        session_key: string;
        slots: Array<{ slot_id: string; sets_target: number }>;
      } | null;
    }>;
  },
  group: VolumeGroup,
): number {
  let sum = 0;
  for (const d of w.days) {
    if (d.strength === null || d.skipped) continue;
    const s = t.sessions.find(
      (x) => x.session_key === d.strength!.session_key,
    )!;
    for (const slot of d.strength.slots) {
      const def = s.slots.find((x) => x.slot_id === slot.slot_id)!;
      sum += (def.group_credits?.[group] ?? 0) * slot.sets_target;
    }
  }
  return sum;
}

/** Tolerance of `weekly_sets_out_of_tolerance` (D-060): `[T − d, min(T + d, 20)]`, `d = max(2, round_half_up(0.15 × T))`. */
export function withinSetTolerance(sets: number, T: number): boolean {
  const d = Math.max(2, Math.floor(0.15 * T + 0.5));
  return sets >= T - d && sets <= Math.min(T + d, 20);
}
