/**
 * Load minutes and planned RPE of a unit (ARN-WP, W2-07; Handbuch 4.5, 5.4
 * 4.8, F82, E45, U-b-2, O5, OR-28). Pure, no I/O, no clock.
 *
 * `strengthLoadMinutes` gives the load minutes of a strength unit: work plus
 * half the rests plus the changeovers, without warm-up (F82, E45). Without a
 * known work and rest time it falls back to half the session minutes
 * (`STRENGTH_LOAD_NO_DETAIL_SHARE`); without those either it is unknown
 * (`null`, never 0). `plannedRpeOf` gives the planned session RPE after
 * `SESSION_RPE_PLANNED`. `planWeek` (W2-07) uses both for `planned_load_au`;
 * `weekLoad` (W6-03) rates the calendar week against the reference.
 */
import {
  isCardioWorkout,
  isMobilityWorkout,
  type ArnoldDataset,
} from "../../shared/arnold-schema-v1.js";
import { RUN_TYPES, type RunType } from "../../shared/run-contract.js";
import { addDays, compareDate } from "../period.js";
import {
  COMPLETED_RPE_FROM_RIR,
  SESSION_RPE_PLANNED,
  STRENGTH_LOAD_NO_DETAIL_SHARE,
  STRENGTH_LOAD_REST_WEIGHT,
  WEEK_LOAD_HINT_ABOVE,
  WEEK_LOAD_LOW_BELOW,
} from "./constants.js";
import { intensityClassOf } from "./run-classes.js";
import type {
  LegLoadLevel,
  SessionLoad,
  SessionLoadInput,
  SessionTimeEstimate,
  WeekLoad,
} from "./types.js";

/**
 * Load minutes of a strength unit (F82): `work + 0.5 × rest + changeover`
 * from the estimate; warm-up, cardio finisher, mobility and the combined run
 * never count (they are units of their own or no load). When work or rest is
 * unknown: `0.5 × session_minutes`; when that is unknown or invalid: `null`.
 */
export function strengthLoadMinutes(
  estimate: SessionTimeEstimate,
  session_minutes: number | null,
): number | null {
  const { work, rest, changeover } = estimate.parts;
  if (work !== null && rest !== null)
    return work + STRENGTH_LOAD_REST_WEIGHT * rest + changeover;
  if (
    session_minutes === null ||
    !Number.isFinite(session_minutes) ||
    session_minutes < 0
  )
    return null;
  return STRENGTH_LOAD_NO_DETAIL_SHARE * session_minutes;
}

const isRunType = (value: string): value is RunType =>
  (RUN_TYPES as readonly string[]).includes(value);

/**
 * Planned session RPE (F82, U-b-2, O5): easy, recovery and run-walk runs 3,
 * the long run 4, moderate 5, hard 7; strength K-0/K-l 6, K-h 7; the cardio
 * finisher 4 (cardio without intensity), own cardio by its intensity like a
 * run (easy 3, moderate 5, hard 7); mobility 0. Unknown means the cautious
 * value (F27: unknown leg load counts as heavy; an unknown run type as hard).
 */
export function plannedRpeOf(
  kind: "strength" | "run" | "cardio" | "mobility",
  detail: {
    leg_load?: LegLoadLevel;
    run_type?: string;
    intensity?: "easy" | "moderate" | "hard";
  },
): number {
  switch (kind) {
    case "mobility":
      return SESSION_RPE_PLANNED.mobility;
    case "strength":
      return detail.leg_load === "none" || detail.leg_load === "light"
        ? SESSION_RPE_PLANNED.strength_none_light
        : SESSION_RPE_PLANNED.strength_heavy;
    case "cardio":
      if (detail.intensity === "hard") return SESSION_RPE_PLANNED.hard_run;
      if (detail.intensity === "moderate")
        return SESSION_RPE_PLANNED.moderate_run;
      if (detail.intensity === "easy") return SESSION_RPE_PLANNED.easy_run;
      return SESSION_RPE_PLANNED.cardio_finisher;
    case "run": {
      const type = detail.run_type;
      if (type === undefined || !isRunType(type))
        return SESSION_RPE_PLANNED.hard_run;
      if (type === "long") return SESSION_RPE_PLANNED.long_run;
      if (type === "recovery") return SESSION_RPE_PLANNED.recovery_run;
      if (type === "run_walk") return SESSION_RPE_PLANNED.run_walk;
      const cls = intensityClassOf(type);
      return cls === "hard"
        ? SESSION_RPE_PLANNED.hard_run
        : cls === "moderate"
          ? SESSION_RPE_PLANNED.moderate_run
          : SESSION_RPE_PLANNED.easy_run;
    }
  }
}

/**
 * Load minutes of a done strength unit from its set times (F82, E45, R-F110-05):
 * the work (set start to set end) plus half of the pauses between sets of the
 * same exercise plus the full changeovers between exercises. Warm-up sets are
 * the caller's to leave out. Null when a set lacks a time, a time is unreadable
 * or the order is impossible (unknown is not 0).
 */
export function strengthMinutesFromSets(
  sets: ReadonlyArray<{
    exercise_order: number;
    started_at_utc: string | null;
    ended_at_utc: string | null;
  }>,
): number | null {
  if (sets.length === 0) return null;
  const timed: Array<{ order: number; start: number; end: number }> = [];
  for (const set of sets) {
    const start = set.started_at_utc ? Date.parse(set.started_at_utc) : NaN;
    const end = set.ended_at_utc ? Date.parse(set.ended_at_utc) : NaN;
    if (!Number.isFinite(start) || !Number.isFinite(end) || end < start)
      return null;
    timed.push({ order: set.exercise_order, start, end });
  }
  timed.sort((a, b) => a.start - b.start);
  let seconds = 0;
  for (let i = 0; i < timed.length; i += 1) {
    seconds += (timed[i].end - timed[i].start) / 1000;
    const next = timed[i + 1];
    if (!next) break;
    const gap = (next.start - timed[i].end) / 1000;
    if (gap < 0) return null;
    seconds +=
      next.order === timed[i].order ? STRENGTH_LOAD_REST_WEIGHT * gap : gap;
  }
  return seconds / 60;
}

const round = (value: number, digits: number) => {
  const f = 10 ** digits;
  return Math.round(value * f) / f;
};
const validRpe = (v: number | null): v is number =>
  v !== null && Number.isFinite(v) && v >= 0 && v <= 10;

/**
 * One unit's load (F82): `rpe x minutes`, minutes rounded to whole minutes
 * first so the shown numbers multiply. Mobility is a known 0 AU (U-b-1, AB-43).
 * RPE by kind: a done run = run RPE; any done unit = session RPE; a done
 * strength unit then `clamp(10 - median RIR, 4, 9)`; last the planned RPE
 * (own cardio by its intensity, AB-60). A planned unit uses the planned RPE.
 * A missing value makes the load `null`, never 0.
 */
function sessionLoadOf(input: SessionLoadInput): SessionLoad {
  const minutes =
    input.minutes !== null &&
    Number.isFinite(input.minutes) &&
    input.minutes >= 0
      ? Math.round(input.minutes)
      : null;
  const base = {
    date_local: input.date_local,
    kind: input.kind,
    status: input.status,
    minutes,
    minutes_source: minutes === null ? null : input.minutes_source,
  };
  if (input.kind === "mobility")
    return { ...base, rpe: null, rpe_source: "none", load_au: 0 };
  let rpe: number | null = null;
  let rpe_source: SessionLoad["rpe_source"] = null;
  const pick = (value: number | null, source: SessionLoad["rpe_source"]) => {
    if (rpe === null && validRpe(value)) {
      rpe = value;
      rpe_source = source;
    }
  };
  if (input.status === "done") {
    if (input.kind === "run") pick(input.run_rpe, "run_rpe");
    pick(input.session_rpe, "session_rpe");
    if (
      input.kind === "strength" &&
      input.median_rir !== null &&
      Number.isFinite(input.median_rir)
    )
      pick(
        Math.min(
          COMPLETED_RPE_FROM_RIR.max,
          Math.max(
            COMPLETED_RPE_FROM_RIR.min,
            COMPLETED_RPE_FROM_RIR.base - input.median_rir,
          ),
        ),
        "rir",
      );
  }
  pick(input.planned_rpe, "planned");
  return {
    ...base,
    rpe,
    rpe_source,
    load_au: rpe === null || minutes === null ? null : round(rpe * minutes, 1),
  };
}

/**
 * Load of one calendar week Mon-Sun by `workout_date_local` (F82, U-b-39).
 * The week load is the sum of the known unit loads (a lower bound while some
 * are unknown; `known_share` is their share by count); null when none besides
 * mobility is known. `finding` is set only above 1.2 x the reference, only once per week
 * (the caller says so) and never blocks (I-20). There is no acute-to-chronic
 * ratio (R-F82-04): `ratio` is the week against its own reference, nothing
 * else, and no code reads it for decisions. `low_weeks_in_row` counts the
 * completed weeks before this one (`previous_weeks_au`, most recent first)
 * below 0.6 x the reference in a row; an unknown week ends the row.
 */
export function weekLoad(input: {
  week_start_local: string;
  sessions: SessionLoadInput[];
  reference_load_au: number | null;
  previous_weeks_au: Array<number | null>;
  already_hinted_this_week: boolean;
}): WeekLoad {
  const first = input.week_start_local;
  const last = addDays(first, 6);
  const sessions = input.sessions
    .filter(
      (s) =>
        compareDate(s.date_local, first) >= 0 &&
        compareDate(s.date_local, last) <= 0,
    )
    .map(sessionLoadOf)
    .sort((a, b) => compareDate(a.date_local, b.date_local));
  const known = sessions.filter((s) => s.load_au !== null);
  // Mobility is 0 AU by rule, so on its own it says nothing about the week:
  // with the other units' load unknown, the week's load is unknown, not 0.
  const week_load_au = !known.some((s) => s.kind !== "mobility")
    ? null
    : round(
        known.reduce((sum, s) => sum + (s.load_au ?? 0), 0),
        1,
      );
  const reference =
    input.reference_load_au !== null &&
    Number.isFinite(input.reference_load_au) &&
    input.reference_load_au > 0
      ? input.reference_load_au
      : null;
  const ratio =
    week_load_au !== null && reference !== null
      ? round(week_load_au / reference, 3)
      : null;
  const above =
    week_load_au !== null &&
    reference !== null &&
    week_load_au - WEEK_LOAD_HINT_ABOVE * reference > 1e-9;
  let low = 0;
  for (const au of input.previous_weeks_au) {
    if (reference === null || au === null) break;
    if (au - WEEK_LOAD_LOW_BELOW * reference < -1e-9) low += 1;
    else break;
  }
  return {
    week_start_local: first,
    sessions,
    week_load_au,
    known_share:
      sessions.length === 0 ? 0 : round(known.length / sessions.length, 3),
    reference_load_au: reference,
    ratio,
    finding:
      above && !input.already_hinted_this_week
        ? "week_load_above_reference"
        : null,
    low_weeks_in_row: low,
  };
}

/**
 * Load minutes of a done strength unit and where they come from (F82): the
 * set times when every working set has them (`set_times`), else half the
 * duration from start to end of the unit (`duration`, via
 * `strengthLoadMinutes`); else unknown (`null`, never 0).
 */
export function doneStrengthMinutes(input: {
  sets: ReadonlyArray<{
    exercise_order: number;
    started_at_utc: string | null;
    ended_at_utc: string | null;
  }>;
  started_at_utc: string | null;
  ended_at_utc: string | null;
}): {
  minutes: number | null;
  minutes_source: SessionLoadInput["minutes_source"];
} {
  const fromSets = strengthMinutesFromSets(input.sets);
  if (fromSets !== null)
    return { minutes: fromSets, minutes_source: "set_times" };
  const start = input.started_at_utc ? Date.parse(input.started_at_utc) : NaN;
  const end = input.ended_at_utc ? Date.parse(input.ended_at_utc) : NaN;
  if (!Number.isFinite(start) || !Number.isFinite(end) || end < start)
    return { minutes: null, minutes_source: null };
  const minutes = strengthLoadMinutes(
    {
      minutes: null,
      strength_minutes: null,
      extra_minutes: 0,
      parts: {
        warmup: 0,
        work: null,
        rest: null,
        changeover: 0,
        cardio: 0,
        mobility_after: 0,
        combine_run: 0,
      },
      unknown_items: [],
      budget_ratio: null,
      band: null,
      model_version: "",
    },
    (end - start) / 60_000,
  );
  return minutes === null
    ? { minutes: null, minutes_source: null }
    : { minutes, minutes_source: "duration" };
}

/**
 * Facts the overview's strength-only dataset does not carry but the week load
 * needs (W6-03b, OR-82): own cardio sessions, the recorded run effort and the
 * days of done mobility. Read from the raw dataset by the loader and carried
 * next to it; plain data, no rating.
 */
export interface WeekLoadExtras {
  cardio: ReadonlyArray<{
    date_local: string;
    minutes: number | null;
    intensity: "easy" | "moderate" | "hard" | null;
    session_rpe: number | null;
  }>;
  /** Recorded effort (1-10) per completed run; null when none was recorded. */
  run_rpe: ReadonlyArray<{ workout_id: string; rpe: number | null }>;
  mobility_dates: readonly string[];
}

/**
 * The extras of a raw dataset: done own cardio with its minutes (result row,
 * else the span from start to end, else unknown), intensity and session RPE;
 * the run RPE of runs; the days of done mobility.
 */
export function weekLoadExtrasOf(
  dataset: Pick<ArnoldDataset, "workouts" | "runs" | "cardioResults">,
): WeekLoadExtras {
  const cardio: Array<WeekLoadExtras["cardio"][number]> = [];
  const results = new Map(
    (dataset.cardioResults ?? []).map((r) => [r.workout_id, r]),
  );
  for (const w of dataset.workouts) {
    if (w.status !== "completed" || !isCardioWorkout(w)) continue;
    const result = results.get(w.workout_id);
    const start = w.started_at_utc ? Date.parse(w.started_at_utc) : NaN;
    const end = w.ended_at_utc ? Date.parse(w.ended_at_utc) : NaN;
    const span =
      Number.isFinite(start) && Number.isFinite(end) && end >= start
        ? (end - start) / 60_000
        : null;
    cardio.push({
      date_local: w.workout_date_local,
      minutes: result?.minutes ?? span,
      intensity: result?.intensity ?? null,
      session_rpe: w.session_rpe ?? null,
    });
  }
  return {
    cardio,
    run_rpe: (dataset.runs ?? []).map((r) => ({
      workout_id: r.workout_id,
      rpe: r.rpe,
    })),
    mobility_dates: dataset.workouts
      .filter((w) => w.status === "completed" && isMobilityWorkout(w))
      .map((w) => w.workout_date_local),
  };
}
