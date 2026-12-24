/**
 * Arnold's session proposal (`get_next_workout`) → the rows of the training
 * card, and one ticked row → one set of `log_workout_sets` or `update_set`.
 * When what is sent is decided in training-sync.ts.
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
  type EffortAnswer,
  type ProposedExercise,
  type SessionProposal,
  type WorkoutContext,
} from "../../shared/workout-contract.js";
import { traitRowOf } from "../../analytics/planner/exercise-traits.js";
import type { ArnoldDashboardView } from "../../shared/arnold-view.js";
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

/**
 * One exercise of the training on screen: the plan's, or one the user put in
 * for today only (`added`), also in place of a planned one (`replaces`).
 */
export type SessionExercise = ProposedExercise & {
  added?: true;
  /** Name of the planned exercise it stands in for today. */
  replaces?: string;
  /** That exercise, to take the swap back while nothing is ticked. */
  original?: SessionExercise;
};
type Session = Pick<SessionProposal, "session_id" | "session_name"> & {
  exercises: readonly SessionExercise[];
};

/** One key per exercise; an added exercise is in a training only once. */
export const keyOf = (e: ProposedExercise) =>
  e.plan_item_id ?? `extra-${e.exercise_id}`;

/**
 * A hold exercise (plank, wall sit) counts seconds: the answer carries
 * `target_seconds`, or its sets carry `duration_s`. Without either it is an
 * ordinary exercise, nothing changes.
 */
export const isHold = (e: ProposedExercise) =>
  e.target_seconds !== undefined ||
  e.sets.some((s) => s.duration_s !== undefined);

/** Hold exercises of the proposal by key, with their target seconds. */
export function holdsOf(
  proposal: Pick<Session, "exercises">,
): Record<string, number | null> {
  return Object.fromEntries(
    proposal.exercises.flatMap((e) =>
      isHold(e) ? [[keyOf(e), e.target_seconds ?? null]] : [],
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

export function trainingDayOf(proposal: Session): PlanDay {
  return {
    id: proposal.session_id,
    kind: "strength",
    name: proposal.session_name,
    focus: "Arnolds Vorschlag für dein Training",
    exercises: proposal.exercises.map((e) => ({
      id: keyOf(e),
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

/** A planned set of a one-sided exercise is one row per side. */
const sidesOf = (e: ProposedExercise): StoredSet["side"][] =>
  e.conventions.execution_mode === "unilateral"
    ? ["left", "right"]
    : e.conventions.execution_mode === "alternating"
      ? ["alternating"]
      : ["both"];

const sided = (side: StoredSet["side"]): Pick<SetRow, "side"> =>
  side === "left" || side === "right" ? { side } : {};

export const sideOfRow = (e: ProposedExercise, row: SetRow) =>
  row.side ?? e.sets[0]?.side ?? sidesOf(e)[0]!;

/** The proposed rows of one exercise, none ticked. */
export function exerciseRows(e: ProposedExercise): SetRow[] {
  const hold = isHold(e);
  if (e.sets.length)
    return e.sets.map((s) => ({
      kg: kgText(s.load_kg),
      reps: s.reps === null ? "" : String(s.reps),
      ...(hold
        ? { seconds: s.duration_s === undefined ? "" : String(s.duration_s) }
        : {}),
      ...sided(s.side),
      done: false,
    }));
  return Array.from({ length: e.target_sets ?? 1 }, () =>
    sidesOf(e).map((side) => ({
      kg: "",
      reps: "",
      ...(hold
        ? {
            seconds:
              e.target_seconds === undefined ? "" : String(e.target_seconds),
          }
        : {}),
      ...sided(side),
      done: false,
    })),
  ).flat();
}

export const rowsOf = (
  proposal: Pick<Session, "exercises">,
): Record<string, SetRow[]> =>
  Object.fromEntries(
    proposal.exercises.map((e) => [keyOf(e), exerciseRows(e)]),
  );

/** The row the effort question belongs to: the last, or the heavy first. */
export const effortRow = (count: number, first: boolean) =>
  first ? 0 : count - 1;

/** Position of a row in its exercise, counted per side from 1. */
export const setNumberAt = (rows: readonly SetRow[], index: number) =>
  rows.slice(0, index + 1).filter((r) => r.side === rows[index]!.side).length;

/** One more set (both sides of it), with the values of the last one. */
export function extraSet(e: ProposedExercise, rows: readonly SetRow[]) {
  const last = rows.slice(-sidesOf(e).length);
  if (!last.length) return exerciseRows({ ...e, sets: [], target_sets: 1 });
  return last.map((r): SetRow => ({
    kg: r.kg,
    reps: r.reps,
    ...(r.seconds !== undefined ? { seconds: r.seconds } : {}),
    ...(r.side ? { side: r.side } : {}),
    done: false,
    extra: true,
  }));
}

/* ------------------------------------------- other exercises, today only */

type CatalogExercise = WorkoutContext["exercises"][number];

/**
 * A catalog exercise as part of today's training. In place of `from` it takes
 * over the open sets and their repetitions or seconds; the weight is never
 * carried over, it belongs to the other exercise.
 */
export function addedExercise(
  exercise: CatalogExercise,
  from?: { exercise: SessionExercise; sets: number },
): SessionExercise {
  const hold = (traitRowOf(exercise.exercise_id)?.hold_s ?? null) !== null;
  const old = from?.exercise.sets[0];
  const conventions = {
    load_basis: exercise.default_load_basis,
    execution_mode: exercise.default_execution_mode,
    implement_count: exercise.default_implement_count,
    reps_basis:
      exercise.default_execution_mode === "unilateral"
        ? ("per_side" as const)
        : ("total" as const),
  };
  const keeps = from && isHold(from.exercise) === hold;
  const base: SessionExercise = {
    plan_item_id: null,
    exercise_id: exercise.exercise_id,
    exercise_name: exercise.name_de,
    conventions,
    sets: [],
    source: "plan",
    last_date: null,
    target_sets: from ? Math.max(1, from.sets) : null,
    rep_min: keeps ? from.exercise.rep_min : null,
    rep_max: keeps ? from.exercise.rep_max : null,
    missing: [],
    added: true,
    ...(from ? { replaces: from.exercise.exercise_name } : {}),
  };
  const seconds = keeps
    ? (old?.duration_s ?? from.exercise.target_seconds)
    : undefined;
  // A hold is known by its seconds; without any the field starts at 30.
  if (hold) return { ...base, target_seconds: seconds ?? 30 };
  const reps = keeps ? (old?.reps ?? from.exercise.rep_max) : null;
  if (!reps) return base;
  return {
    ...base,
    sets: Array.from({ length: Math.max(1, from!.sets) }, () =>
      sidesOf(base).map((side) => ({ reps, load_kg: null, side })),
    ).flat(),
  };
}

/** Kept with the sets of a swap, so another chat shows the swap as well. */
const INSTEAD = "Statt ";
export const insteadNote = (e: SessionExercise) =>
  e.replaces ? `${INSTEAD}${e.replaces}` : undefined;
export const insteadOf = (notes: string | null | undefined) =>
  notes?.startsWith(INSTEAD) ? notes.slice(INSTEAD.length) : undefined;

const number = (text: string) => {
  const t = text.trim().replace(",", ".");
  if (t === "") return null;
  const n = Number(t);
  return Number.isFinite(n) ? n : Number.NaN;
};

/** A ticked row as numbers, or why it cannot be stored as typed. */
export function measured(
  e: ProposedExercise,
  r: SetRow,
):
  | { ok: true; reps: number; kg: number | null; duration_s?: number }
  | { ok: false; error: string } {
  const exercise = e.exercise_name;
  const bodyweight = e.conventions.load_basis === "bodyweight_only";
  const kg = bodyweight ? null : number(r.kg);
  if (Number.isNaN(kg) || (kg !== null && kg < 0))
    return { ok: false, error: `Das Gewicht bei ${exercise} ist keine Zahl.` };
  // Unknown is not 0: Arnold stores a loaded set only with its weight.
  if (!bodyweight && kg === null)
    return {
      ok: false,
      error: `Bei ${exercise} fehlt das Gewicht eines erledigten Satzes.`,
    };
  if (isHold(e)) {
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

/** The values of a row as Arnold has them. */
export type SavedValues = {
  kg: number | null;
  reps: number;
  seconds?: number;
  rir: number | null;
};

const effortOfRir = (rir: number | null | undefined) =>
  (Object.keys(EFFORT_ANSWERS) as EffortAnswer[]).find(
    (a) => EFFORT_ANSWERS[a] === rir,
  );

/** What a row says, once it can be stored. */
export function valuesOf(e: ProposedExercise, row: SetRow): SavedValues | null {
  const m = measured(e, row);
  if (!m.ok) return null;
  // An effort the card has no answer for (from the chat) stays as it is.
  const kept =
    row.saved && effortOfRir(row.saved.rir) === undefined
      ? row.saved.rir
      : null;
  return {
    kg: m.kg,
    reps: m.reps,
    ...(m.duration_s !== undefined ? { seconds: m.duration_s } : {}),
    rir: row.effort ? EFFORT_ANSWERS[row.effort] : kept,
  };
}

/** The `update_set` changes of a saved row; null when nothing changed. */
export function changesOf(
  e: ProposedExercise,
  row: SetRow,
): Record<string, number | null> | null {
  const now = valuesOf(e, row);
  if (!now || !row.saved) return null;
  const changes: Record<string, number | null> = {};
  if (now.kg !== row.saved.kg) changes.load_kg = now.kg;
  if (now.seconds !== undefined) {
    if (now.seconds !== row.saved.seconds) changes.duration_s = now.seconds;
  } else if (now.reps !== row.saved.reps) changes.reps = now.reps;
  if (now.rir !== row.saved.rir) changes.rir = now.rir;
  return Object.keys(changes).length ? changes : null;
}

/** One ticked row as a set of `log_workout_sets`. */
export function setInput(
  e: SessionExercise,
  row: SetRow,
  setNumber: number,
): Record<string, unknown> | null {
  const v = valuesOf(e, row);
  if (!v) return null;
  const note = insteadNote(e);
  return {
    exercise_id: e.exercise_id,
    plan_item_id: e.plan_item_id,
    set_type: "working",
    set_number: setNumber,
    reps: v.reps,
    ...(v.seconds !== undefined ? { duration_s: v.seconds } : {}),
    // A start is only what the user pressed; the end is the tick.
    ...(row.startedAt ? { started_at_utc: row.startedAt } : {}),
    ...(row.startedAt && row.endedAt ? { ended_at_utc: row.endedAt } : {}),
    load_kg: v.kg,
    side: sideOfRow(e, row),
    ...(v.rir !== null ? { rir: v.rir } : {}),
    ...(note ? { notes: note } : {}),
    ...e.conventions,
  };
}

/** `session_rpe` only when the user chose one: never estimated, never 0 by default. */
export const rpeInput = (rpe: number | null | undefined) =>
  rpe === null || rpe === undefined ? {} : { session_rpe: rpe };

/* ------------------------------------------------------ open training */

/**
 * What the training screen opens with. An open training of today's session
 * simply goes on; any other open one is the user's decision.
 */
export const continuesToday = (
  open: Pick<
    WorkoutContext["workouts"][number],
    "workout_date_local" | "session_id"
  >,
  sessionId: string | null,
  today: string,
) =>
  open.workout_date_local === today &&
  (sessionId === null || open.session_id === sessionId);

type OpenWorkout = WorkoutContext["workouts"][number];

/** Strength trainings that were started and never finished, latest first. */
export function openWorkoutsOf(
  context: Pick<WorkoutContext, "workouts">,
): OpenWorkout[] {
  return context.workouts
    .filter(
      (w) =>
        w.status === "in_progress" &&
        (w.activity_type === undefined || w.activity_type === "strength"),
    )
    .sort((a, b) => b.created_at_utc.localeCompare(a.created_at_utc));
}

/**
 * The open training to go on with (`ask` false) or to ask about. One without
 * a set is nothing to ask about (a tick taken back at once leaves it): today's
 * is used again, any other passed over.
 */
export async function openTrainingOf(
  context: Pick<WorkoutContext, "workouts">,
  sessionId: string | null,
  today: string,
  read: (args: { workout_id: string }) => Promise<Pick<WorkoutContext, "sets">>,
  /** The one the user tapped to go on with: taken without a question. */
  wanted: string | null = null,
): Promise<{ workout: OpenWorkout; ask: boolean } | null> {
  const all = openWorkoutsOf(context);
  const tapped = all.find((w) => w.workout_id === wanted);
  if (tapped) return { workout: tapped, ask: false };
  const now = all.find((w) => continuesToday(w, sessionId, today));
  if (now) return { workout: now, ask: false };
  for (const workout of all) {
    const { sets } = await read({ workout_id: workout.workout_id });
    if (sets.some((s) => s.status === "active")) return { workout, ask: true };
  }
  return null;
}

type StoredSet = WorkoutContext["sets"][number];

/** A stored set as a ticked row. */
export const storedRow = (s: StoredSet): SetRow => {
  const effort = effortOfRir(s.rir);
  return {
    kg: kgText(s.load_kg),
    reps: String(s.reps),
    ...(s.duration_s !== undefined ? { seconds: String(s.duration_s) } : {}),
    ...(s.started_at_utc ? { startedAt: s.started_at_utc } : {}),
    ...(s.ended_at_utc ? { endedAt: s.ended_at_utc } : {}),
    ...sided(s.side),
    ...(effort ? { effort } : {}),
    done: true,
    // Stored means accepted; only an edit makes a value questionable again.
    confirmed: true,
    setId: s.set_id,
    revision: s.row_revision,
    number: s.set_number,
    saved: {
      kg: s.load_kg,
      reps: s.reps,
      ...(s.duration_s !== undefined ? { seconds: s.duration_s } : {}),
      rir: s.rir,
    },
  };
};

/** An exercise the training has sets of but the plan does not name. */
export const storedExercise = (s: StoredSet): SessionExercise => ({
  plan_item_id: null,
  exercise_id: s.exercise_id,
  exercise_name: s.exercise_name_snapshot,
  conventions: {
    load_basis: s.load_basis,
    execution_mode: s.execution_mode,
    implement_count: s.implement_count,
    reps_basis: s.reps_basis,
  },
  sets: [
    {
      reps: s.reps,
      load_kg: s.load_kg,
      side: s.side,
      ...(s.duration_s !== undefined ? { duration_s: s.duration_s } : {}),
    },
  ],
  source: "last_time",
  last_date: null,
  target_sets: null,
  rep_min: null,
  rep_max: null,
  missing: [],
  added: true,
});

/**
 * The proposal for a training that is already open. Its plan version may be
 * older than the active one: a position is only named where that version has
 * it, else the set is stored without one (Arnold refuses a foreign position).
 */
export function exercisesForWorkout(
  proposal: SessionProposal | null,
  workout: Pick<
    WorkoutContext["workouts"][number],
    "plan_version_id" | "session_id"
  >,
  planItems: WorkoutContext["plan_items"],
): SessionExercise[] {
  if (!proposal) return [];
  if (
    proposal.plan_version_id === workout.plan_version_id &&
    proposal.session_id === workout.session_id
  )
    return [...proposal.exercises];
  return proposal.exercises.map((e) => ({
    ...e,
    plan_item_id:
      planItems.find(
        (i) =>
          i.plan_version_id === workout.plan_version_id &&
          i.session_id === workout.session_id &&
          i.exercise_id === e.exercise_id &&
          i.status === "active",
      )?.plan_item_id ?? null,
  }));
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

/** What stands between a ticked row and saving it. */
export type RowIssue = {
  /**
   * `wrong`: the value cannot be stored. `ask`: it needs the user's yes.
   * `conflict`: something else was stored meanwhile; the user chooses.
   */
  kind: "wrong" | "ask" | "conflict";
  text: string;
  /** Label of the yes (`ask`), or of what was entered here (`conflict`). */
  yes?: string;
  /** `conflict`: what is stored. */
  keep?: string;
};

/** "8 × 62,5 kg", "10 Wdh.", "45 s": the values of a row in words. */
export function rowText(
  e: ProposedExercise,
  r: Pick<SetRow, "kg" | "reps" | "seconds">,
): string {
  const kg = r.kg.trim();
  const bare = e.conventions.load_basis === "bodyweight_only" || !kg;
  if (isHold(e)) return `${r.seconds?.trim()} s${bare ? "" : ` · ${kg} kg`}`;
  return bare ? `${r.reps.trim()} Wdh.` : `${r.reps.trim()} × ${kg} kg`;
}

/** Load and amount are the same; the effort is not compared. */
export const sameAmount = (a: SavedValues, b: SavedValues) =>
  a.kg === b.kg && a.reps === b.reps && a.seconds === b.seconds;

/** A value Arnold stores only with `confirm_unusual_values`. */
export function needsConfirmation(e: ProposedExercise, row: SetRow): boolean {
  const v = valuesOf(e, row);
  if (!v) return false;
  const set = {
    load_kg: v.kg,
    reps: v.reps,
    duration_s: v.seconds,
    load_basis: e.conventions.load_basis,
  };
  return !!row.asked || isZeroExternalLoad(set) || isUnusualSet(set);
}

export function issueOf(e: ProposedExercise, row: SetRow): RowIssue | null {
  if (!row.done) return null;
  if (row.conflict) {
    const keep = rowText(e, row);
    return row.conflict === "removed"
      ? {
          kind: "conflict",
          text: `Gespeichert ist inzwischen ${keep}. Hier war der Satz zurückgenommen.`,
          keep: "Behalten",
          yes: "Satz entfernen",
        }
      : {
          kind: "conflict",
          text: `Gespeichert ist ${keep}, hier stand ${rowText(e, row.conflict)}. Was stimmt?`,
          keep,
          yes: rowText(e, row.conflict),
        };
  }
  const m = measured(e, row);
  if (!m.ok) return { kind: "wrong", text: m.error };
  if (row.refused) return { kind: "wrong", text: row.refused };
  if (row.confirmed) return null;
  const name = e.exercise_name;
  const { load_basis } = e.conventions;
  if (!needsConfirmation(e, row)) return null;
  const yes = "Ja, so speichern";
  if (isZeroExternalLoad({ load_kg: m.kg, load_basis }))
    return { kind: "ask", text: `0 kg bei ${name}. Stimmt das?`, yes };
  const found: string[] = [];
  if (isUnusualSet({ load_kg: m.kg, load_basis }))
    found.push(`${row.kg.trim()} kg`);
  if ((m.duration_s ?? 0) > UNUSUAL_SET_LIMITS.duration_s)
    found.push(`${row.seconds?.trim()} Sekunden`);
  if (m.reps > UNUSUAL_SET_LIMITS.reps)
    found.push(`${row.reps.trim()} Wiederholungen`);
  return {
    kind: "ask",
    text: found.length
      ? `Ungewöhnlich hoch: ${found.join(", ")} bei ${name}. Stimmt das?`
      : `Ein Wert bei ${name} ist ungewöhnlich. Stimmt er?`,
    yes,
  };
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

/** "Rad, locker". */
export const cardioKind = (c: Pick<CardioUnit, "modality" | "intensity">) =>
  `${MODALITY_LABEL[c.modality] ?? "Cardio"}, ${INTENSITY_LABEL[c.intensity]}`;

/** "Cardio: Rad, locker". */
export const cardioTitle = (c: Pick<CardioUnit, "modality" | "intensity">) =>
  `Cardio: ${cardioKind(c)}`;

/** The own cardio of today: what is still to do, and what is done. */
export interface CardioDay {
  units: CardioUnit[];
  done: {
    id: string;
    sessionId: string | null;
    name: string;
    minutes: number | null;
  }[];
}

/**
 * Today's own cardio as the dashboard answer carries it. Without the user's
 * time zone nothing counts as today's.
 */
export function cardioDayOf(
  view: Pick<ArnoldDashboardView, "home" | "reference"> | null | undefined,
): CardioDay {
  const rows =
    view?.reference?.source === "timezone"
      ? (view.home.today?.cardio ?? [])
      : [];
  return {
    units: rows.flatMap((c) =>
      !c.done && c.session_id && c.plan_version_id && c.minutes && c.intensity
        ? [
            {
              sessionId: c.session_id,
              planVersionId: c.plan_version_id,
              name: c.name,
              minutes: c.minutes,
              intensity: c.intensity,
              modality: c.modality ?? "other",
            },
          ]
        : [],
    ),
    done: rows
      .filter((c) => c.done)
      .map((c, i) => ({
        id: c.workout_id ?? `cardio-done-${i}`,
        sessionId: c.session_id,
        name: c.name,
        minutes: c.minutes,
      })),
  };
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
    /** The user's yes to a second entry of the same unit today. */
    again?: boolean;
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
      ...(options.again ? { confirm_duplicate: true } : {}),
    },
  };
}

/* ------------------------------------------------------------- summary */

/** What was just saved: exercises with their sets, as the rows say. */
export function summaryOf(
  exercises: readonly SessionExercise[],
  rows: Readonly<Record<string, readonly SetRow[]>>,
) {
  const items = exercises.flatMap((e) => {
    const done = (rows[keyOf(e)] ?? []).filter((r) => r.done);
    if (!done.length) return [];
    return [
      {
        key: keyOf(e),
        name: e.exercise_name,
        sets: done.length,
        line: done.map((r) => rowText(e, r)).join(" · "),
      },
    ];
  });
  const sets = items.reduce((n, i) => n + i.sets, 0);
  return {
    items,
    text: `${items.length} ${items.length === 1 ? "Übung" : "Übungen"} · ${sets} ${sets === 1 ? "Satz" : "Sätze"}`,
  };
}
