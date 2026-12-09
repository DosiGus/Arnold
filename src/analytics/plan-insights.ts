/**
 * What the plan proposal card shows besides the plan itself: weekly sets per
 * muscle group with the range that fits the experience, and an example week.
 * Pure, no I/O. The card only draws these numbers; it never counts itself.
 *
 * Sets are counted as direct working sets of the exercise's primary muscle
 * group, which is what the card says ("Direkte Arbeitssätze pro
 * Muskelgruppe"). An exercise without a set count or a muscle group is
 * reported, never counted as 0.
 *
 * The ranges are the table "Wochensätze pro Muskelgruppe" in
 * `trainingswissenschaft.md` (both skills, kept equal; a test compares the
 * table with these numbers).
 */

export const PLAN_INSIGHTS_VERSION = "1.0.0";

export type InsightExperience = "beginner" | "intermediate" | "advanced";

/** Weekly direct sets per muscle group that fit the experience. */
export const WEEKLY_SET_RANGES: Readonly<
  Record<InsightExperience, { readonly min: number; readonly max: number }>
> = {
  beginner: { min: 6, max: 10 },
  intermediate: { min: 10, max: 16 },
  advanced: { min: 12, max: 20 },
};

/** Groups always listed, even without sets, so a gap is visible. */
export const MAIN_MUSCLE_GROUPS = ["chest", "back", "shoulders", "legs"];

export interface InsightExercise {
  readonly exercise_id: string;
  readonly target_sets: number | null;
}
export interface InsightSession {
  readonly session_id: string;
  readonly exercises: readonly InsightExercise[];
  /** ISO weekday, 1 = Monday; null or absent = no fixed day. */
  readonly preferred_weekday?: number | null;
}
export interface InsightRun {
  /** ISO weekday, 1 = Monday; null = no preference. */
  readonly preferred_weekday: number | null;
}
export interface InsightMobility {
  readonly kind: "morning" | "session";
  readonly placement: "own_day" | "after_strength";
  readonly weekdays: readonly number[];
  readonly after_session_id: string | null;
}

export interface PlanInsightsInput {
  readonly sessions: readonly InsightSession[];
  readonly runs: readonly InsightRun[];
  readonly mobility: readonly InsightMobility[];
  /** exercise_id → muscle group key, or null when unknown. */
  readonly muscleOf: (exerciseId: string) => string | null;
  readonly groups: readonly string[];
  readonly experience: InsightExperience | null;
  /** Fixed training weekdays the user chose (1–7), if any. */
  readonly trainingDays: readonly number[];
  /**
   * How runs share the week with strength (`training.run_placement`):
   * `combine` puts a run without a day after a strength session, `split`
   * on a training day without strength; otherwise on a free day.
   */
  readonly runPlacement?: "split" | "combine" | "extra" | null;
}

export type WeekKind = "strength" | "run" | "mobility";

export interface PlanInsights {
  readonly version: typeof PLAN_INSIGHTS_VERSION;
  readonly weekly_sets: readonly {
    readonly muscle_group: string;
    readonly sets: number;
    /** Null when the experience is unknown: no range is claimed then. */
    readonly min: number | null;
    readonly max: number | null;
  }[];
  /** Exercises whose sets are not counted (no set count or no muscle group). */
  readonly uncounted_exercise_ids: readonly string[];
  /** Seven days, Monday first. */
  readonly week: readonly {
    readonly weekday: number;
    readonly kinds: WeekKind[];
  }[];
  readonly morning_weekdays: readonly number[];
  /** Planner v2: days and minutes for the card's head. */
  readonly summary?: PlanSummary;
  /** Planner v2: the plan in two sentences (`planner/why.ts`). */
  readonly why_de?: string[];
  /** Planner v2: what of the asked week is missing (`planner/plan-limits.ts`). */
  readonly limits_de?: string[];
}

/** The plan's size in days and minutes, without mobility and morning routine. */
export interface PlanSummary {
  readonly strength_days: number;
  readonly run_days: number;
  /** Mean planned minutes of a strength or run day; null when unknown. */
  readonly minutes_per_session: number | null;
  /**
   * Mean minutes of the strength block on a strength day, and of the runs on
   * a run day, apart (tester M6: one mean of both said "ca. 65 Min." for
   * 90-minute strength days and 50-minute runs). Null when none is planned
   * or any is unknown; absent where the caller passes no split minutes.
   */
  readonly strength_minutes_per_session?: number | null;
  readonly run_minutes_per_session?: number | null;
  /**
   * The minutes the user gave per session, set only when the strength block
   * stays well below them (M6, 09.12.2026): Arnold plans the sets the goal
   * needs, not more, so the card says why the session is shorter.
   */
  readonly strength_minutes_wanted?: number | null;
  /** First strength or run day of the week (1 = Monday); null without one. */
  readonly first_weekday: number | null;
  readonly first_kind: "strength" | "run" | null;
  /** Planned minutes of that day; null when unknown. */
  readonly first_minutes: number | null;
  /** Days without strength, run or own cardio, Monday first. */
  readonly rest_weekdays: number[];
}

/**
 * Counts strength and run days of the week; mobility never counts. A day with
 * own cardio (`cardioWeekdays`) is no rest day.
 */
export function planSummaryOf(
  week: readonly {
    readonly kinds: readonly WeekKind[];
    readonly minutes?: number | null;
    /** Split minutes of the day (`cardDaysOf`); see `PlanSummary`. */
    readonly strength_minutes?: number | null;
    readonly run_minutes?: number | null;
  }[],
  cardioWeekdays: readonly (number | null)[] = [],
): PlanSummary {
  // Mean of one kind over the days that have it; unknown on any: unknown.
  const meanOf = (
    kind: WeekKind,
    of: (d: (typeof week)[number]) => number | null | undefined,
  ) => {
    const days = week.filter((d) => d.kinds.includes(kind));
    const values = days.map(of);
    if (!days.length || values.some((m) => typeof m !== "number" || m <= 0))
      return null;
    return Math.round(
      (values as number[]).reduce((a, b) => a + b, 0) / values.length,
    );
  };
  const split = week.some(
    (d) => d.strength_minutes !== undefined || d.run_minutes !== undefined,
  );
  const trained = week.filter(
    (d) => d.kinds.includes("strength") || d.kinds.includes("run"),
  );
  const known = trained
    .map((d) => d.minutes)
    .filter((m): m is number => typeof m === "number" && m > 0);
  const firstIdx = week.findIndex(
    (d) => d.kinds.includes("strength") || d.kinds.includes("run"),
  );
  const first = firstIdx >= 0 ? week[firstIdx]! : null;
  return {
    first_weekday: first ? firstIdx + 1 : null,
    first_kind: first
      ? first.kinds.includes("strength")
        ? "strength"
        : "run"
      : null,
    first_minutes:
      typeof first?.minutes === "number" && first.minutes > 0
        ? first.minutes
        : null,
    rest_weekdays: week
      .map((d, i) =>
        d.kinds.includes("strength") ||
        d.kinds.includes("run") ||
        cardioWeekdays.includes(i + 1)
          ? 0
          : i + 1,
      )
      .filter((d) => d > 0),
    strength_days: week.filter((d) => d.kinds.includes("strength")).length,
    run_days: week.filter((d) => d.kinds.includes("run")).length,
    // Unknown minutes on any day: unknown, not a mean of the rest.
    minutes_per_session:
      known.length > 0 && known.length === trained.length
        ? Math.round(known.reduce((a, b) => a + b, 0) / known.length)
        : null,
    ...(split
      ? {
          strength_minutes_per_session: meanOf(
            "strength",
            (d) => d.strength_minutes,
          ),
          run_minutes_per_session: meanOf("run", (d) => d.run_minutes),
        }
      : {}),
  };
}

/** Below this share of the given minutes the card explains the gap (M6). */
export const STRENGTH_TIME_SHORT_SHARE = 0.8;

/**
 * The given minutes when the planned strength block stays below
 * {@link STRENGTH_TIME_SHORT_SHARE} of them, else null. Unknown planned
 * minutes are unknown: null, never "short".
 */
export function strengthMinutesWanted(
  planned: number | null | undefined,
  given: number | null | undefined,
): number | null {
  if (typeof planned !== "number" || typeof given !== "number") return null;
  return planned < given * STRENGTH_TIME_SHORT_SHARE ? given : null;
}

/** Strength days for n sessions, spread so that rest days fall between. */
const SPREAD: readonly (readonly number[])[] = [
  [],
  [1],
  [1, 4],
  [1, 3, 5],
  [1, 2, 4, 5],
  [1, 2, 4, 5, 6],
  [1, 2, 3, 4, 5, 6],
  [1, 2, 3, 4, 5, 6, 7],
];

/**
 * The days `count` strength sessions take out of the chosen training days,
 * spread evenly (two of Mo, Di, Do, Fr: Mo and Do), so with `split` the days
 * between stay for the runs. Null when there are fewer days than sessions.
 */
export function strengthDaysOf(
  chosen: readonly number[],
  count: number,
): number[] | null {
  const days = [...new Set(chosen)].sort((a, b) => a - b);
  if (count <= 0 || days.length < count) return null;
  return Array.from(
    { length: count },
    (_, i) => days[Math.floor((i * days.length) / count)]!,
  );
}

export function buildPlanInsights(input: PlanInsightsInput): PlanInsights {
  // ------------------------------------------------------------ weekly sets
  const sets = new Map<string, number>();
  const uncounted: string[] = [];
  for (const session of input.sessions)
    for (const exercise of session.exercises) {
      const group = input.muscleOf(exercise.exercise_id);
      if (group === null || exercise.target_sets === null) {
        uncounted.push(exercise.exercise_id);
        continue;
      }
      sets.set(group, (sets.get(group) ?? 0) + exercise.target_sets);
    }
  const range = input.experience ? WEEKLY_SET_RANGES[input.experience] : null;
  const weekly_sets = input.groups
    .filter(
      (group) =>
        (sets.get(group) ?? 0) > 0 ||
        (input.sessions.length > 0 && MAIN_MUSCLE_GROUPS.includes(group)),
    )
    .map((group) => ({
      muscle_group: group,
      sets: sets.get(group) ?? 0,
      min: range?.min ?? null,
      max: range?.max ?? null,
    }))
    .sort((a, b) => b.sets - a.sets);

  // ----------------------------------------------------------- example week
  const days: WeekKind[][] = Array.from({ length: 7 }, () => []);
  const strength = input.sessions.length;
  const isDay = (d: unknown): d is number =>
    Number.isInteger(d) && (d as number) >= 1 && (d as number) <= 7;
  const chosen = [...new Set(input.trainingDays.filter(isDay))].sort(
    (a, b) => a - b,
  );
  // A session's own weekday wins; the others take the chosen training days
  // (spread evenly when there are more days than sessions), else SPREAD.
  const own = input.sessions.map((s) =>
    isDay(s.preferred_weekday) ? s.preferred_weekday : null,
  );
  const open = own.filter((d) => d === null).length;
  const taken = new Set(own.filter((d): d is number => d !== null));
  const free = (list: readonly number[]) => list.filter((d) => !taken.has(d));
  const spread = SPREAD[Math.min(strength, 7)]!;
  const picks = strengthDaysOf(free(chosen), open) ??
    strengthDaysOf(free(spread), open) ?? [...spread];
  let next = 0;
  const strengthDays = own.map(
    (d) => d ?? picks[next++ % Math.max(picks.length, 1)] ?? 1,
  );
  // More than seven sessions wrap around the week.
  for (let i = 0; i < strength; i++)
    days[(strengthDays[i]! - 1) % 7]!.push("strength");
  const sessionDay = new Map(
    input.sessions.map((s, i) => [s.session_id, strengthDays[i]!]),
  );

  /** A free day, preferring one away from strength days. */
  const freeDay = (): number => {
    const score = (d: number) =>
      days[d - 1]!.length * 10 +
      (days[(d + 5) % 7]!.includes("strength") ? 1 : 0) +
      (days[d % 7]!.includes("strength") ? 1 : 0);
    let best = 1;
    for (let d = 2; d <= 7; d++) if (score(d) < score(best)) best = d;
    return best;
  };

  /** Where a run without its own day goes, by the placement. */
  const runDay = (): number => {
    if (input.runPlacement === "combine") {
      const day = strengthDays.find((d) => !days[d - 1]!.includes("run"));
      if (day !== undefined) return day;
    }
    if (input.runPlacement === "split") {
      const day = chosen.find((d) => days[d - 1]!.length === 0);
      if (day !== undefined) return day;
    }
    return freeDay();
  };
  const runs = [
    ...input.runs.filter((r) => isDay(r.preferred_weekday)),
    ...input.runs.filter((r) => !isDay(r.preferred_weekday)),
  ];
  for (const run of runs)
    days[
      (isDay(run.preferred_weekday) ? run.preferred_weekday : runDay()) - 1
    ]!.push("run");

  const morning = new Set<number>();
  for (const routine of input.mobility) {
    if (routine.kind === "morning") {
      for (const day of routine.weekdays) morning.add(day);
      continue;
    }
    const after =
      routine.placement === "after_strength" && routine.after_session_id
        ? sessionDay.get(routine.after_session_id)
        : undefined;
    const day = after ?? routine.weekdays[0] ?? freeDay();
    days[day - 1]!.push("mobility");
  }

  return {
    version: PLAN_INSIGHTS_VERSION,
    weekly_sets,
    uncounted_exercise_ids: uncounted,
    week: days.map((kinds, i) => ({ weekday: i + 1, kinds })),
    morning_weekdays: [...morning].sort((a, b) => a - b),
  };
}
