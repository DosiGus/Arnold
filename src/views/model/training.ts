/**
 * Arnold's session proposal (`get_next_workout`) → the training card, and the
 * card's ticked sets → one `log_workout` call.
 *
 * Mapping only: the proposed weights and repetitions are Arnold's (doppelte
 * Progression, `src/analytics/progression.ts`); the card shows them and sends
 * back what the user actually did. Unknown stays unknown: an empty weight is
 * sent as no weight, never as 0.
 */
import {
  EFFORT_ANSWERS,
  UNUSUAL_SET_LIMITS,
  isUnusualSet,
  isZeroExternalLoad,
  type SessionProposal,
  type WorkoutContext,
} from "../../shared/workout-contract.js";
import type { PlanContext } from "../../shared/plan-contract.js";
import type { PlanDay } from "../demo/model.js";
import { clock } from "./dashboard.js";
import type { SetRow } from "../onboarding/screens.js";

const kgText = (kg: number | null) =>
  kg === null ? "" : String(kg).replace(".", ",");

const range = (min: number | null, max: number | null) =>
  min === null && max === null
    ? "?"
    : min === max || max === null
      ? `${min}`
      : min === null
        ? `${max}`
        : `${min}–${max}`;

/** One key per exercise of the proposal. */
const keyOf = (e: SessionProposal["exercises"][number], i: number) =>
  e.plan_item_id ?? `extra-${i}-${e.exercise_id}`;

/**
 * A hold exercise (plank, wall sit) counts seconds: the answer carries
 * `target_seconds`, or its sets carry `duration_s`. Without either it is an
 * ordinary exercise, nothing changes.
 */
export const isHold = (e: SessionProposal["exercises"][number]) =>
  e.target_seconds !== undefined ||
  e.sets.some((s) => s.duration_s !== undefined);

/** Hold exercises of the proposal by key, with their target seconds. */
export function holdsOf(
  proposal: SessionProposal,
): Record<string, number | null> {
  return Object.fromEntries(
    proposal.exercises.flatMap((e, i) =>
      isHold(e) ? [[keyOf(e, i), e.target_seconds ?? null]] : [],
    ),
  );
}

/* ------------------------------------------------------------ set times */

/** The device clock as UTC, the only time source of a set (A1 9.5). */
export const utcNow = (now: Date = new Date()) =>
  now.toISOString().replace(/\.\d{3}Z$/, "Z");

const secondsBetween = (from: string, to: string) =>
  Math.max(0, Math.round((Date.parse(to) - Date.parse(from)) / 1000));

/** "läuft 0:21": the running set; null when it was not started. */
export function runningText(row: SetRow, now: Date): string | null {
  if (!row.startedAt || row.done) return null;
  return `läuft ${clock(secondsBetween(row.startedAt, utcNow(now)))}`;
}

/** The duration of a set that was started and ended, e.g. "0:48"; else null. */
export function setDuration(row: SetRow): string | null {
  if (!row.startedAt || !row.endedAt || !row.done) return null;
  return clock(secondsBetween(row.startedAt, row.endedAt));
}

/** True when a ticked, new set carries a start: then the times need `log_workout_sets`. */
export const hasSetTimes = (rows: Record<string, SetRow[]>) =>
  Object.values(rows).some((list) =>
    list.some((r) => r.done && !r.stored && r.startedAt),
  );

/** The row after a tick: the end is the moment of the tick, never estimated. */
export function tick(row: SetRow, done: boolean, now: Date): SetRow {
  if (!done) {
    const { endedAt: _gone, ...rest } = row;
    return { ...rest, done };
  }
  return {
    ...row,
    done,
    ...(row.startedAt ? { endedAt: utcNow(now) } : {}),
  };
}

/** The row after "Satz starten". */
export function startSet(row: SetRow, now: Date): SetRow {
  const { endedAt: _gone, ...rest } = row;
  return { ...rest, startedAt: utcNow(now) };
}

/** What a running training keeps while the card is closed. */
export type TrainingDraft = {
  rows: Record<string, SetRow[]>;
  /** Session RPE 0 to 10; null = not answered. */
  rpe: number | null;
};

/** The session to train: the one named, else the first of the plan. */
export function proposalFor(
  context: WorkoutContext,
  sessionId: string | null,
): SessionProposal | null {
  return (
    context.proposals.find((p) => p.session_id === sessionId) ??
    context.proposals[0] ??
    null
  );
}

export function trainingDayOf(proposal: SessionProposal): PlanDay {
  return {
    id: proposal.session_id,
    kind: "strength",
    name: proposal.session_name,
    focus: "Arnolds Vorschlag fürs nächste Training",
    exercises: proposal.exercises.map((e, i) => ({
      id: keyOf(e, i),
      name: e.exercise_name,
      sets: e.target_sets ?? (e.sets.length || null),
      reps: range(e.rep_min, e.rep_max),
      kg: e.sets[0]?.load_kg ?? null,
      estimated: false,
      bodyweight: e.conventions.load_basis === "bodyweight_only",
      ...(e.target_rir !== undefined
        ? {
            effort:
              e.target_rir === 0
                ? "bis ans Limit"
                : `${e.target_rir} in Reserve`,
          }
        : {}),
      ...(e.warmup?.length
        ? {
            warmup: e.warmup
              .map((w) => `${kgText(w.load_kg)} kg × ${w.reps}`)
              .join(" · "),
          }
        : {}),
      ...(e.set_scheme === "top_backoff" ? { effortAfterFirst: true } : {}),
      ...(e.set_scheme === "top_backoff" &&
      e.sets.length > 1 &&
      e.sets.every((s) => s.load_kg === e.sets[0]!.load_kg)
        ? {
            schemeHint:
              "Erster Satz schwer, die Sätze danach etwa 10 % leichter.",
          }
        : {}),
    })),
  };
}

export function rowsOf(proposal: SessionProposal): Record<string, SetRow[]> {
  return Object.fromEntries(
    proposal.exercises.map((e, i) => {
      const hold = isHold(e);
      const rows: SetRow[] = e.sets.length
        ? e.sets.map((s) => ({
            kg: kgText(s.load_kg),
            reps: s.reps === null ? "" : String(s.reps),
            ...(hold
              ? {
                  seconds:
                    s.duration_s === undefined ? "" : String(s.duration_s),
                }
              : {}),
            done: false,
          }))
        : Array.from({ length: e.target_sets ?? 1 }, () => ({
            kg: "",
            reps: "",
            ...(hold
              ? {
                  seconds:
                    e.target_seconds === undefined
                      ? ""
                      : String(e.target_seconds),
                }
              : {}),
            done: false,
          }));
      return [keyOf(e, i), rows];
    }),
  );
}

const number = (text: string) => {
  const t = text.trim().replace(",", ".");
  if (t === "") return null;
  const n = Number(t);
  return Number.isFinite(n) ? n : Number.NaN;
};

/** A ticked row as numbers, or why it cannot be stored as typed. */
function measured(
  exercise: string,
  r: SetRow,
  hold = false,
):
  | { ok: true; reps: number; kg: number | null; duration_s?: number }
  | { ok: false; error: string } {
  const kg = number(r.kg);
  if (Number.isNaN(kg) || (kg !== null && kg < 0))
    return { ok: false, error: `Das Gewicht bei ${exercise} ist keine Zahl.` };
  if (hold) {
    // Held seconds replace repetitions; the set is stored with reps 0.
    const seconds = number(r.seconds ?? "");
    if (seconds === null || !Number.isInteger(seconds) || seconds <= 0)
      return {
        ok: false,
        error: `Bei ${exercise} fehlen die Sekunden eines erledigten Satzes.`,
      };
    return { ok: true, reps: 0, kg, duration_s: seconds };
  }
  const reps = number(r.reps);
  if (reps === null || !Number.isInteger(reps) || reps <= 0)
    return {
      ok: false,
      error: `Bei ${exercise} fehlen die Wiederholungen eines erledigten Satzes.`,
    };
  return { ok: true, reps, kg };
}

/**
 * The effort the user answered for an exercise, as repetitions in reserve:
 * the answer on its last row (on its first row when the first set is the
 * heavy one), when that row is ticked. Absent without one.
 */
function effortOf(
  rows: readonly SetRow[],
  first = false,
): { effort_rir?: number } {
  const asked = rows[effortRow(rows.length, first)];
  return asked?.done && asked.effort
    ? { effort_rir: EFFORT_ANSWERS[asked.effort] }
    : {};
}

/** The row the effort question belongs to; -1 without rows. */
export const effortRow = (count: number, first = false) =>
  count === 0 ? -1 : first ? 0 : count - 1;

const heavyFirst = (e: SessionProposal["exercises"][number]) =>
  e.set_scheme === "top_backoff";

/**
 * The `log_workout` arguments for the ticked sets, or an error sentence when
 * a ticked set cannot be stored as typed.
 */
export function logWorkoutInput(
  proposal: SessionProposal,
  rows: Record<string, SetRow[]>,
  options: {
    requestId: string;
    date: string;
    timezone: string;
    /** The user's answer 0 to 10; absent: not asked or skipped. */
    sessionRpe?: number | null;
  },
): { ok: true; input: Record<string, unknown> } | { ok: false; error: string } {
  const exercises: Record<string, unknown>[] = [];
  for (const [i, e] of proposal.exercises.entries()) {
    const done = (rows[keyOf(e, i)] ?? []).filter((r) => r.done);
    if (!done.length) {
      if (e.plan_item_id)
        exercises.push({ plan_item_id: e.plan_item_id, skip: true });
      continue;
    }
    const sets: { reps: number; load_kg?: number; duration_s?: number }[] = [];
    for (const r of done) {
      const checked = measured(e.exercise_name, r, isHold(e));
      if (!checked.ok) return checked;
      const { reps, kg, duration_s } = checked;
      sets.push({
        reps,
        ...(kg !== null ? { load_kg: kg } : {}),
        ...(duration_s !== undefined ? { duration_s } : {}),
      });
    }
    const effort = effortOf(rows[keyOf(e, i)] ?? [], heavyFirst(e));
    exercises.push(
      e.plan_item_id
        ? { plan_item_id: e.plan_item_id, sets, ...effort }
        : { exercise_id: e.exercise_id, sets, ...effort },
    );
  }
  return {
    ok: true,
    input: {
      request_id: options.requestId,
      workout_date_local: options.date,
      timezone: options.timezone,
      plan_version_id: proposal.plan_version_id,
      session_id: proposal.session_id,
      exercises,
      ...rpeInput(options.sessionRpe),
    },
  };
}

/** `session_rpe` only when the user chose one: never estimated, never 0 by default. */
export const rpeInput = (rpe: number | null | undefined) =>
  rpe === null || rpe === undefined ? {} : { session_rpe: rpe };

/* ------------------------------------------------------ open training */

/** The latest strength training that was started and never finished. */
export function openWorkoutOf(
  context: WorkoutContext,
): WorkoutContext["workouts"][number] | null {
  return (
    context.workouts
      .filter(
        (w) =>
          w.status === "in_progress" &&
          (w.activity_type === undefined || w.activity_type === "strength"),
      )
      .sort((a, b) => b.created_at_utc.localeCompare(a.created_at_utc))[0] ??
    null
  );
}

type StoredSet = WorkoutContext["sets"][number];

/**
 * The proposal's rows with what an open training already holds: stored sets
 * first (ticked, not changeable), then the proposal's remaining sets.
 */
export function resumeRows(
  proposal: SessionProposal,
  stored: readonly StoredSet[],
): Record<string, SetRow[]> {
  const proposed = rowsOf(proposal);
  return Object.fromEntries(
    proposal.exercises.map((e, i) => {
      const key = keyOf(e, i);
      const kept = stored
        .filter(
          (s) =>
            s.status === "active" &&
            (e.plan_item_id
              ? s.plan_item_id === e.plan_item_id
              : s.plan_item_id === null && s.exercise_id === e.exercise_id),
        )
        .sort((a, b) => a.set_number - b.set_number)
        .map((s) => ({
          kg: kgText(s.load_kg),
          reps: String(s.reps),
          ...(s.duration_s !== undefined
            ? { seconds: String(s.duration_s) }
            : {}),
          ...(s.started_at_utc ? { startedAt: s.started_at_utc } : {}),
          ...(s.ended_at_utc ? { endedAt: s.ended_at_utc } : {}),
          done: true,
          stored: true,
        }));
      return [key, [...kept, ...(proposed[key] ?? []).slice(kept.length)]];
    }),
  );
}

/** The newly ticked sets of a continued training, for `log_workout_sets`. */
export function newSetsOf(
  proposal: SessionProposal,
  rows: Record<string, SetRow[]>,
):
  { ok: true; sets: Record<string, unknown>[] } | { ok: false; error: string } {
  const sets: Record<string, unknown>[] = [];
  for (const [i, e] of proposal.exercises.entries()) {
    const all = rows[keyOf(e, i)] ?? [];
    for (const [n, r] of all.entries()) {
      if (!r.done || r.stored) continue;
      const checked = measured(e.exercise_name, r, isHold(e));
      if (!checked.ok) return checked;
      // The effort answer sits on one row of the exercise and is that set's.
      const effort =
        n === effortRow(all.length, heavyFirst(e))
          ? effortOf(all, heavyFirst(e)).effort_rir
          : undefined;
      sets.push({
        ...(effort !== undefined ? { rir: effort } : {}),
        exercise_id: e.exercise_id,
        plan_item_id: e.plan_item_id,
        set_type: "working",
        reps: checked.reps,
        ...(checked.duration_s !== undefined
          ? { duration_s: checked.duration_s }
          : {}),
        // A start is only what the user pressed; the end is the tick.
        ...(r.startedAt ? { started_at_utc: r.startedAt } : {}),
        ...(r.startedAt && r.endedAt ? { ended_at_utc: r.endedAt } : {}),
        load_kg: checked.kg,
        side: e.sets[n]?.side ?? e.sets[0]?.side ?? "both",
        ...e.conventions,
      });
    }
  }
  return { ok: true, sets };
}

/* ------------------------------------------------------ Arnold asks back */

/** A refusal the card can answer: its question and the taps that answer it. */
export interface SaveQuestion {
  question: string;
  choices: {
    label: string;
    kind: "primary" | "soft" | "ghost";
    /** Absent: only closes the question, nothing is written. */
    run?: () => Promise<SaveOutcome>;
  }[];
}

/** Null: stored. A string: why not. A question: the user decides. */
export type SaveOutcome = string | SaveQuestion | null;

/** Server texts address the model; the card keeps what concerns the user. */
export function cardMessage(message: string): string {
  const cut = message.indexOf(" Es wurde nichts gespeichert.");
  return cut < 0 ? message : `${message.slice(0, cut)} Nichts gespeichert.`;
}

/** Names the ticked values behind a `CONFIRMATION_REQUIRED`. */
export function unusualQuestion(
  proposal: SessionProposal,
  rows: Record<string, SetRow[]>,
): string {
  const found: string[] = [];
  const zero: string[] = [];
  for (const [i, e] of proposal.exercises.entries())
    for (const r of rows[keyOf(e, i)] ?? []) {
      if (!r.done || r.stored) continue;
      const kg = number(r.kg);
      const reps = number(r.reps);
      if (
        isZeroExternalLoad({
          load_kg: kg,
          load_basis: e.conventions.load_basis,
        })
      )
        zero.push(e.exercise_name);
      if (
        kg !== null &&
        isUnusualSet({ load_kg: kg, load_basis: e.conventions.load_basis })
      )
        found.push(`${r.kg.trim()} kg bei ${e.exercise_name}`);
      const seconds = number(r.seconds ?? "");
      if (seconds !== null && seconds > UNUSUAL_SET_LIMITS.duration_s)
        found.push(`${r.seconds?.trim()} Sekunden bei ${e.exercise_name}`);
      if (reps !== null && reps > UNUSUAL_SET_LIMITS.reps)
        found.push(`${r.reps.trim()} Wiederholungen bei ${e.exercise_name}`);
    }
  // The server asks about the missing weight first.
  if (zero.length)
    return `0 kg bei ${[...new Set(zero)].join(", ")}. Stimmt das?`;
  return found.length
    ? `Ungewöhnlich hoch: ${[...new Set(found)].join(", ")}. Stimmt das?`
    : "Ein Wert ist ungewöhnlich hoch. Stimmt er?";
}

/**
 * The one saved training a `DUPLICATE_WORKOUT` is about (`workout_id=…` in
 * its details), if unambiguous.
 */
export function savedTwinId(details: readonly string[]): string | null {
  const ids = details.flatMap((d) => /^workout_id=(.+)$/.exec(d)?.[1] ?? []);
  return ids.length === 1 ? ids[0]! : null;
}

/* ---------------------------------------------------------- cardio unit */

/** An own cardio unit of the active plan, as the card shows it. */
export interface CardioUnit {
  sessionId: string;
  planVersionId: string;
  name: string;
  minutes: number;
  intensity: "easy" | "moderate" | "hard";
  modality: string;
}

const MODALITY_LABEL: Record<string, string> = {
  bike: "Rad",
  cross_trainer: "Crosstrainer",
  rowing: "Rudern",
  walking: "Gehen",
  other: "Cardio",
};
const INTENSITY_LABEL = { easy: "locker", moderate: "mittel", hard: "hart" };

/** "Cardio: Rad, locker". */
export const cardioTitle = (c: Pick<CardioUnit, "modality" | "intensity">) =>
  `Cardio: ${MODALITY_LABEL[c.modality] ?? "Cardio"}, ${INTENSITY_LABEL[c.intensity]}`;

/**
 * The cardio units the answer carries that are due: active, on today's
 * weekday (1 = Monday) or without a fixed day. Empty when the answer has
 * none: nothing is shown then.
 */
export function cardioUnitsOf(
  context: PlanContext | null,
  weekday: number,
): CardioUnit[] {
  const plan = context?.plan;
  if (!plan) return [];
  return (plan.cardio_sessions ?? [])
    .filter(
      (c) =>
        c.status === "active" &&
        (c.preferred_weekday == null || c.preferred_weekday === weekday),
    )
    .sort((a, b) => a.session_order - b.session_order)
    .map((c) => ({
      sessionId: c.session_id,
      planVersionId: plan.plan_version_id,
      name: c.session_name,
      minutes: c.minutes,
      intensity: c.intensity,
      modality: c.modality,
    }));
}

/** The `log_workout` arguments of a done cardio unit; minutes as typed. */
export function cardioInput(
  unit: CardioUnit,
  minutesText: string,
  options: {
    requestId: string;
    date: string;
    timezone: string;
    sessionRpe?: number | null;
  },
): { ok: true; input: Record<string, unknown> } | { ok: false; error: string } {
  const minutes = number(minutesText);
  if (
    minutes === null ||
    !Number.isInteger(minutes) ||
    minutes < 1 ||
    minutes > 600
  )
    return {
      ok: false,
      error: "Die Minuten sind eine ganze Zahl von 1 bis 600.",
    };
  return {
    ok: true,
    input: {
      request_id: options.requestId,
      workout_date_local: options.date,
      timezone: options.timezone,
      plan_version_id: unit.planVersionId,
      session_id: unit.sessionId,
      kind: "cardio",
      minutes,
      intensity: unit.intensity,
      modality: unit.modality,
      ...rpeInput(options.sessionRpe),
    },
  };
}
