/**
 * The running training of the card, stored set by set.
 *
 * The rows on screen say what the user did; this class brings Arnold to the
 * same state: the first tick opens the training, every tick stores a set, an
 * unticked or changed set is voided or corrected, "Training beenden" closes
 * it. The next write is always derived from the difference between a row and
 * what is stored of it, one write at a time, so quick taps cannot overtake
 * each other.
 *
 * Nothing is lost and nothing is stored twice:
 * - A write without an answer is sent again unchanged, with its request id,
 *   before anything else.
 * - Every set names its number. A place that is already taken (another card,
 *   an earlier try) is refused by the server; the stored set is then read
 *   and joined with the row.
 * - A value stored elsewhere meanwhile wins over an older one from here; the
 *   user is asked which is right.
 * - A row keeps its tick until Arnold confirmed the opposite.
 *
 * Opening a training only reads.
 */
import { z } from "zod";
import type {
  WorkoutContext,
  WriteResponse,
} from "../../shared/workout-contract.js";
import type { SetRow } from "../onboarding/screens.js";
import {
  addedExercise,
  cardMessage,
  changesOf,
  exerciseRows,
  extraSet,
  insteadOf,
  issueOf,
  keyOf,
  needsConfirmation,
  rowsOf,
  rpeInput,
  sameAmount,
  savedTwinId,
  setInput,
  setNumberAt,
  sideOfRow,
  storedExercise,
  storedRow,
  tick,
  startSet,
  valuesOf,
  type RowIssue,
  type SaveOutcome,
  type SavedValues,
  type SessionExercise,
} from "./training.js";

type Args = Record<string, unknown>;
type Tool =
  | "start_workout"
  | "log_workout_sets"
  | "update_set"
  | "void_set"
  | "complete_workout"
  | "cancel_workout"
  | "void_workout";

export type TrainingCalls = {
  write: (tool: Tool, args: Args) => Promise<WriteResponse>;
  read: (args: { workout_id: string }) => Promise<WorkoutContext>;
};

/** A failed call: Arnold's code, or none when no answer came. */
type Refusal = {
  code?: string;
  message?: string;
  retryable?: boolean;
  details?: readonly string[];
};

/** A saved training that gives way to this one. */
type Replaced = {
  id: string;
  revision: number;
  createdAt: string;
  /** Calendar day of the user's decision. */
  decidedOn: string;
};

type Op = {
  tool: Tool;
  args: Args;
  /** The rows it is about, with the values it sends. */
  rows: { id: string; values: SavedValues | null; number: number }[];
};

export type TrainingPhase =
  | "open"
  /** Finished: the summary. */
  | "saved"
  | "discarded"
  /** Finished or cancelled elsewhere while this card was open. */
  | "closed";

export type TrainingState = {
  phase: TrainingPhase;
  exercises: readonly SessionExercise[];
  rows: Readonly<Record<string, SetRow[]>>;
  rpe: number | null;
  workoutId: string | null;
  /** Calendar day of the training; null until it is stored. */
  date: string | null;
  saving: boolean;
  /** The end is on its way or has no answer yet: nothing can be changed. */
  ending: boolean;
  /** An attempt to end is running right now. */
  closing: boolean;
  /** An end without an answer: the same button sends it again. */
  pending: "finish" | "discard" | null;
  /** Why ticks are not stored yet; the ticks stay. */
  failure: string | null;
  /** The row the user has to look at; `n` counts the requests. */
  attention: { id: string; n: number } | null;
};

/** What Arnold does not have yet, readable, for the host's card state. */
export const UnsavedSchema = z.object({
  date: z.iso.date(),
  session: z.string(),
  exercises: z.array(
    z.object({ name: z.string(), instead_of: z.string().optional() }),
  ),
  sets: z.array(
    z.object({
      exercise: z.string(),
      set: z.number().int().positive(),
      side: z.enum(["left", "right"]).optional(),
      kg: z.string(),
      reps: z.string(),
      seconds: z.string().optional(),
    }),
  ),
});
export type Unsaved = z.infer<typeof UnsavedSchema>;

/**
 * A replacement that is not through: the new training may be finished while
 * the old one still counts. For the host's card state, so readable and
 * without ids: the times both were created tell the two apart. The decision
 * holds for the day it was made and for the old training as it was then.
 */
export const ReplacementSchema = z.object({
  date: z.iso.date(),
  session: z.string(),
  decided_on: z.iso.date(),
  old_created_at: z.string().min(1),
  old_revision: z.number().int().positive(),
  new_created_at: z.string().min(1),
});
export type Replacement = z.infer<typeof ReplacementSchema>;

const VOID_REFUSED =
  "Das frühere Training ließ sich nicht entfernen. Sag im Chat, welches von beiden weg soll.";
const takeBack = (old: { id: string; revision: number }, by: string) => ({
  workout_id: old.id,
  expected_row_revision: old.revision,
  correction_reason: "Durch ein neues Training desselben Tages ersetzt.",
  replaced_by_workout_id: by,
});

/**
 * What to do about the note in the card state. `wait`: a training in memory
 * sends its own writes. `drop`: too old or unreadable; both trainings stay.
 */
export function replacementStep(
  note: unknown,
  { today, running }: { today: string; running: boolean },
): { step: "none" | "wait" | "drop" } | { step: "go"; open: Replacement } {
  if (note == null) return { step: "none" };
  if (running) return { step: "wait" };
  const open = ReplacementSchema.safeParse(note).data;
  return open?.decided_on === today ? { step: "go", open } : { step: "drop" };
}

/**
 * Catches up on a replacement the reload of the card cut off. The user has
 * already decided, so nothing is asked again, and nothing is taken back
 * unless the new training is really finished, the old one is as it was, and
 * the decision still stands. In doubt both stay. Returns what the user should
 * know; throws without a definite answer, then it is still to be done.
 */
export async function finishReplacement(
  open: Replacement,
  calls: TrainingCalls & {
    /** Ids of the completed trainings of a day. */
    completedOn: (date: string) => Promise<readonly string[]>;
    /** Whether nothing else was decided meanwhile. */
    stands: () => boolean;
  },
  requestId: string,
): Promise<{ done: boolean; failure: string | null }> {
  const find = async () => {
    const day = await Promise.all(
      (await calls.completedOn(open.date)).map(
        async (id) => (await calls.read({ workout_id: id })).workout,
      ),
    );
    const at = (time: string) =>
      day.find((w) => w?.status === "completed" && w.created_at_utc === time) ??
      null;
    const old = at(open.old_created_at);
    return {
      old,
      by: at(open.new_created_at),
      same: old?.row_revision === open.old_revision,
    };
  };
  const { old, by, same } = await find();
  // Already through, never finished, or the old one changed since.
  if (!old || !by || old === by || !same || !calls.stands())
    return { done: false, failure: null };
  try {
    await calls.write("void_workout", {
      request_id: requestId,
      ...takeBack(
        { id: old.workout_id, revision: open.old_revision },
        by.workout_id,
      ),
    });
    return { done: true, failure: null };
  } catch (e) {
    if (isUnclear(refusalOf(e))) throw e;
    // Another card may have been faster.
    const now = await find();
    return {
      done: !now.old,
      failure: now.same && now.by ? VOID_REFUSED : null,
    };
  }
}

const RETRY_MS = [4_000, 10_000, 30_000, 60_000];
const TYPING_MS = 900;
const NOT_SAVED = "Noch nicht gespeichert. Deine Haken bleiben hier stehen.";
const END_LOST = "Das Beenden kam nicht an. Tippe noch einmal darauf.";
const DISCARD_LOST = "Das Verwerfen kam nicht an. Versuche es noch einmal.";
const lostText = (tool: Tool) =>
  tool === "complete_workout" || tool === "void_workout"
    ? END_LOST
    : tool === "cancel_workout"
      ? DISCARD_LOST
      : NOT_SAVED;
/** The row changed elsewhere, or the training did: read it again. */
const STALE = new Set([
  "REVISION_CONFLICT",
  "SET_NOT_FOUND",
  "WORKOUT_NOT_FOUND",
  "INVALID_STATUS_TRANSITION",
  "DUPLICATE_OPERATION",
]);

const refusalOf = (e: unknown): Refusal =>
  e && typeof e === "object" ? (e as Refusal) : {};
/** No definite answer: the write may have happened. */
const isUnclear = (r: Refusal) =>
  r.code === undefined || !!r.retryable || r.code === "CONTRACT_MISMATCH";

const plural = (n: number) => (n === 1 ? "1 Satz" : `${n} Sätze`);

export class TrainingSync {
  private state: TrainingState;
  private listeners = new Set<() => void>();
  private busy = false;
  private active: Promise<void> = Promise.resolve();
  private op: Op | null = null;
  private revision = 0;
  private typing = new Set<string>();
  private typingTimer: ReturnType<typeof setTimeout> | null = null;
  private retryTimer: ReturnType<typeof setTimeout> | null = null;
  private retries = 0;
  /** After a refused batch the sets go one by one, to find the wrong one. */
  private single = false;
  private twins: readonly string[] | null = null;
  private stopping = false;
  private finishing = false;
  /** The saved training this one takes the place of, once it is finished. */
  private replacing: Replaced | null = null;
  /** The user was asked about a saved twin: older decisions are void. */
  private asked = false;
  /** When this training was created, as Arnold stored it. */
  private createdAt: string | null = null;
  private ids = 0;

  constructor(
    private options: {
      session: {
        plan_version_id: string | null;
        session_id: string | null;
        session_name: string;
      };
      exercises: readonly SessionExercise[];
      calls: TrainingCalls;
      requestId: () => string;
      today: () => string;
      timezone: string;
      /** The user wants a second training although one is open. */
      separate?: boolean;
      /** The day of ticks that never reached Arnold. */
      date?: string;
      now?: () => Date;
    },
  ) {
    const rows = rowsOf({ exercises: options.exercises });
    this.state = {
      phase: "open",
      exercises: options.exercises,
      rows: Object.fromEntries(
        Object.entries(rows).map(([k, list]) => [k, this.named(list)]),
      ),
      rpe: null,
      workoutId: null,
      date: options.date ?? null,
      saving: false,
      ending: false,
      closing: false,
      pending: null,
      failure: null,
      attention: null,
    };
  }

  get session() {
    return this.options.session;
  }
  readonly snapshot = () => this.state;
  readonly subscribe = (listener: () => void) => {
    this.listeners.add(listener);
    return () => void this.listeners.delete(listener);
  };
  private patch(next: Partial<TrainingState>) {
    this.state = { ...this.state, ...next };
    for (const listener of this.listeners) listener();
  }
  private named = (rows: SetRow[]) =>
    rows.map((r) => (r.id ? r : { ...r, id: `r${++this.ids}` }));
  private now = () => this.options.now?.() ?? new Date();

  /* --------------------------------------------------------- rows */

  private entries() {
    return this.state.exercises.flatMap((exercise) => {
      const list = this.state.rows[keyOf(exercise)] ?? [];
      return list.map((row, index) => ({ exercise, list, row, index }));
    });
  }
  private setRows(key: string, rows: SetRow[]) {
    this.patch({ rows: { ...this.state.rows, [key]: this.named(rows) } });
  }
  private mapRow(id: string, change: (row: SetRow) => SetRow) {
    this.patch({
      rows: Object.fromEntries(
        Object.entries(this.state.rows).map(([key, list]) => [
          key,
          list.some((r) => r.id === id)
            ? list.map((r) => (r.id === id ? change(r) : r))
            : list,
        ]),
      ),
    });
  }

  /** Something was typed, started or changed: worth keeping on "back". */
  touched() {
    return (
      this.entries().some(
        ({ row }) => row.done || !!row.startedAt || !!row.extra || !!row.typed,
      ) || this.state.exercises.some((e) => e.added)
    );
  }

  /** What the user has to settle at a row; nothing while still typing. */
  issue(exercise: SessionExercise, row: SetRow): RowIssue | null {
    return row.id && this.typing.has(row.id) ? null : issueOf(exercise, row);
  }

  /** New values as typed. A stored set is corrected once typing pauses. */
  edit(id: string, values: Pick<Partial<SetRow>, "kg" | "reps" | "seconds">) {
    let done = false;
    this.typing.add(id);
    this.mapRow(id, (r) => {
      done = r.done;
      // A yes or a refusal never applies to other values.
      const {
        confirmed: _c,
        asked: _a,
        refused: _r,
        conflict: _x,
        ...rest
      } = r;
      return { ...rest, ...values, typed: true };
    });
    if (!done) return void this.typing.delete(id);
    if (this.typingTimer) clearTimeout(this.typingTimer);
    this.typingTimer = setTimeout(() => this.typed(), TYPING_MS);
  }
  private typed() {
    if (this.typingTimer) clearTimeout(this.typingTimer);
    this.typingTimer = null;
    if (!this.typing.size) return;
    this.typing.clear();
    this.patch({});
    void this.work();
  }

  tick(id: string, done: boolean) {
    this.typing.delete(id);
    this.mapRow(id, (r) => {
      const { asked: _a, refused: _r, conflict: _x, ...rest } = r;
      return tick(rest, done, this.now());
    });
    if (done) this.fillFollowing(id);
    void this.work();
  }

  /** Added exercises start empty: the next sets take over the first one. */
  private fillFollowing(id: string) {
    const at = this.entries().find((e) => e.row.id === id);
    if (!at?.exercise.added) return;
    this.setRows(
      keyOf(at.exercise),
      at.list.map((r, i) =>
        i <= at.index || r.done
          ? r
          : {
              ...r,
              kg: r.kg.trim() ? r.kg : at.row.kg,
              reps: r.reps.trim() ? r.reps : at.row.reps,
            },
      ),
    );
  }

  start(id: string) {
    this.mapRow(id, (r) => startSet(r, this.now()));
  }

  effort(id: string, effort: SetRow["effort"]) {
    this.mapRow(id, (r) => ({ ...r, effort }));
    void this.work();
  }

  /** "Ja, so speichern": exactly these values. */
  confirm(id: string) {
    this.mapRow(id, (r) => ({ ...r, confirmed: true }));
    void this.work();
  }

  /** Two values for one set: what was entered here, or what is stored. */
  resolve(id: string, mine: boolean) {
    this.mapRow(id, (r) => {
      const { conflict, confirmed: _c, ...rest } = r;
      if (!mine || !conflict) return { ...rest, confirmed: true };
      return conflict === "removed"
        ? { ...rest, done: false }
        : { ...rest, ...conflict };
    });
    void this.work();
  }

  setRpe(rpe: number | null) {
    this.patch({ rpe });
  }

  /* ------------------------------------------- sets and exercises */

  addSet(key: string) {
    const exercise = this.exercise(key);
    if (!exercise) return;
    const rows = this.state.rows[key] ?? [];
    this.setRows(key, [...rows, ...extraSet(exercise, rows)]);
  }

  /** Done, stored, or just being stored: never dropped from the screen. */
  private held = (r: SetRow) =>
    r.done || !!r.setId || !!this.op?.rows.some((x) => x.id === r.id);

  /** Whether the last set was added here and holds nothing yet. */
  canRemoveSet(key: string) {
    const last = this.state.rows[key]?.at(-1);
    return !!last?.extra && !this.held(last);
  }
  removeSet(key: string) {
    if (!this.canRemoveSet(key)) return;
    const rows = this.state.rows[key]!;
    const other = rows.at(-2);
    const both = rows.at(-1)!.side && other?.extra && !this.held(other);
    this.setRows(key, rows.slice(0, both ? -2 : -1));
  }

  private exercise(key: string) {
    return this.state.exercises.find((e) => keyOf(e) === key);
  }

  /** Another exercise for today. Sets already done stay with the old one. */
  swap(key: string, next: WorkoutContext["exercises"][number]) {
    const old = this.exercise(key);
    if (!old || this.has(next.exercise_id)) return;
    if (old.original?.exercise_id === next.exercise_id)
      return this.removeExercise(key);
    const rows = this.state.rows[key] ?? [];
    const done = rows.filter(this.held);
    const perSet = old.conventions.execution_mode === "unilateral" ? 2 : 1;
    const planned = done.length ? old : (old.original ?? old);
    const added: SessionExercise = {
      ...addedExercise(next, {
        exercise: planned,
        sets: Math.ceil((rows.length - done.length) / perSet),
      }),
      ...(done.length ? {} : { original: planned }),
    };
    this.replace(key, done.length ? [old, added] : [added], {
      ...(done.length ? { [key]: done } : {}),
      [keyOf(added)]: exerciseRows(added),
    });
  }

  add(next: WorkoutContext["exercises"][number]) {
    if (this.has(next.exercise_id)) return;
    const added = addedExercise(next);
    this.patch({ exercises: [...this.state.exercises, added] });
    this.setRows(keyOf(added), exerciseRows(added));
  }

  has(exerciseId: string) {
    return this.state.exercises.some((e) => e.exercise_id === exerciseId);
  }

  canRemoveExercise(key: string) {
    return (
      !!this.exercise(key)?.added &&
      !(this.state.rows[key] ?? []).some(this.held)
    );
  }
  /** Takes an added exercise out again; a swapped one gives its place back. */
  removeExercise(key: string) {
    const gone = this.exercise(key);
    if (!gone || !this.canRemoveExercise(key)) return;
    const back = gone.original;
    this.replace(
      key,
      back ? [back] : [],
      back ? { [keyOf(back)]: exerciseRows(back) } : {},
    );
  }

  private replace(
    key: string,
    by: SessionExercise[],
    rows: Record<string, SetRow[]>,
  ) {
    const { [key]: _old, ...rest } = this.state.rows;
    this.patch({
      exercises: this.state.exercises.flatMap((e) =>
        keyOf(e) === key ? by : [e],
      ),
      rows: {
        ...rest,
        ...Object.fromEntries(
          Object.entries(rows).map(([k, list]) => [k, this.named(list)]),
        ),
      },
    });
  }

  /* --------------------------------------------------- what is stored */

  /** Continues a training Arnold already has. Reads only. */
  async open(workoutId: string): Promise<void> {
    await this.active;
    // An end without an answer is asked for again, not guessed from here.
    if (this.pendingEnd()) return;
    const context = await this.options.calls.read({ workout_id: workoutId });
    this.take(workoutId, context);
  }

  private take(workoutId: string, context: WorkoutContext) {
    const workout = context.workout;
    if (workout) this.revision = workout.row_revision;
    if (workout) this.createdAt = workout.created_at_utc;
    this.patch({
      workoutId,
      date: workout?.workout_date_local ?? this.state.date,
    });
    this.merge(context.sets);
    if (workout?.status === "in_progress") return;
    this.op = null;
    if (workout?.status === "completed" && this.finishing && !this.missing())
      return this.patch({ phase: "saved", failure: null });
    if (workout?.status === "cancelled" && this.stopping)
      return this.patch({ phase: "discarded", failure: null });
    const lost = this.loose();
    this.patch({
      phase: "closed",
      failure: lost
        ? `Dieses Training ist inzwischen beendet. ${plural(lost)} von hier ${lost === 1 ? "ist" : "sind"} nicht gespeichert.`
        : this.missing()
          ? "Dieses Training ist inzwischen beendet. Deine letzte Änderung ist nicht gespeichert. Du kannst den Satz in deinen Einheiten korrigieren."
          : null,
    });
  }

  /** Ticked sets Arnold has never stored. */
  loose() {
    return this.entries().filter(({ row }) => row.done && !row.setId).length;
  }

  /** Joins the stored sets with the rows. Unsaved input stays. */
  private merge(sets: WorkoutContext["sets"]) {
    const active = sets
      .filter((s) => s.status === "active")
      .sort(
        (a, b) =>
          a.exercise_order - b.exercise_order || a.set_number - b.set_number,
      );
    const ids = new Set(active.map((s) => s.set_id));
    // Voided elsewhere: the row is open again.
    for (const { row } of this.entries())
      if (row.setId && !ids.has(row.setId))
        this.mapRow(row.id!, (r) => this.unsavedRow({ ...r, done: false }));
    for (const s of active) {
      const key = this.placeFor(s);
      const exercise = this.exercise(key)!;
      const list = this.state.rows[key] ?? [];
      const stored = storedRow(s);
      const known = list.find((r) => r.setId === s.set_id);
      if (known) {
        if (known.revision === s.row_revision) continue;
        const mine = !known.done || changesOf(exercise, known) !== null;
        const moved = !sameAmount(known.saved!, stored.saved!);
        this.mapRow(known.id!, (r) =>
          mine
            ? this.join(exercise, r, stored, moved)
            : { ...stored, id: r.id },
        );
        continue;
      }
      const at = list.find(
        (r, i) =>
          !r.setId &&
          sideOfRow(exercise, r) === s.side &&
          setNumberAt(list, i) === s.set_number,
      );
      if (!at) this.setRows(key, [...list, stored]);
      else
        this.mapRow(at.id!, (r) =>
          r.done
            ? this.join(exercise, r, stored, true)
            : { ...stored, id: r.id },
        );
    }
  }

  /**
   * A row with input of its own meets the stored set. The input goes on where
   * nothing else was stored; a value someone else stored meanwhile is neither
   * overwritten nor hidden: it shows, and the user chooses.
   */
  private join(
    exercise: SessionExercise,
    r: SetRow,
    stored: SetRow,
    foreign: boolean,
  ): SetRow {
    const theirs = stored.saved!;
    // Written by this card, only the answer is missing.
    const sent = this.op?.rows.find((x) => x.id === r.id)?.values;
    if (foreign && !(sent && sameAmount(sent, theirs))) {
      if (!r.done) return { ...stored, id: r.id, conflict: "removed" };
      const mine = valuesOf(exercise, r);
      if (mine && !sameAmount(mine, theirs))
        return { ...stored, id: r.id, conflict: entered(r) };
    }
    return {
      ...r,
      setId: stored.setId,
      revision: stored.revision,
      number: stored.number,
      saved: theirs,
    };
  }

  /** The exercise a stored set belongs to; one unknown here is put in. */
  private placeFor(s: WorkoutContext["sets"][number]): string {
    const list = this.state.exercises;
    const found =
      list.find((e) => e.plan_item_id && e.plan_item_id === s.plan_item_id) ??
      list.find((e) => e.exercise_id === s.exercise_id);
    if (found) return keyOf(found);
    const name = insteadOf(s.notes);
    const planned = name
      ? list.find((e) => !e.added && e.exercise_name === name)
      : undefined;
    const added: SessionExercise = {
      ...storedExercise(s),
      ...(planned ? { replaces: planned.exercise_name } : {}),
    };
    if (planned) {
      // A swap made earlier: the planned exercise keeps what was done of it.
      const key = keyOf(planned);
      const rows = this.state.rows[key] ?? [];
      const done = rows.filter(this.held);
      const open = extraSetRows(added, rows.length - done.length);
      this.replace(key, done.length ? [planned, added] : [added], {
        ...(done.length ? { [key]: done } : {}),
        [keyOf(added)]: open,
      });
    } else {
      this.patch({ exercises: [...list, added] });
      this.setRows(keyOf(added), []);
    }
    return keyOf(added);
  }

  private unsavedRow = (r: SetRow): SetRow => {
    const { setId: _s, revision: _r, saved: _v, number: _n, ...rest } = r;
    return rest;
  };

  /** Ticks (and corrections of stored sets) Arnold does not have. */
  private missing() {
    return this.entries().filter(({ exercise, row }) =>
      row.done
        ? !row.setId ||
          !valuesOf(exercise, row) ||
          changesOf(exercise, row) !== null
        : !!row.setId,
    ).length;
  }

  /** The replacement on its way, until the old training is taken back. */
  replacement(): Replacement | null {
    const { phase, date } = this.state;
    if (phase !== "open" || !this.replacing || !this.createdAt || !date)
      return null;
    return {
      date,
      session: this.options.session.session_name,
      decided_on: this.replacing.decidedOn,
      old_created_at: this.replacing.createdAt,
      old_revision: this.replacing.revision,
      new_created_at: this.createdAt,
    };
  }

  /**
   * What belongs into the card state about replacing: this training's own
   * replacement while it is on its way; null once something else was decided
   * (a new question, saved, discarded); undefined leaves the note as it is.
   */
  replacementNote(): Replacement | null | undefined {
    const { phase } = this.state;
    return (
      this.replacement() ??
      (this.asked || phase === "saved" || phase === "discarded"
        ? null
        : undefined)
    );
  }

  unsaved(): Unsaved | null {
    const { phase, exercises } = this.state;
    if (phase !== "open" && phase !== "closed") return null;
    const open = phase === "open";
    const sets = this.entries()
      .filter(
        ({ exercise, row }) =>
          row.done &&
          (!row.setId ||
            // A correction belongs to its training; that one is closed.
            (open &&
              (changesOf(exercise, row) !== null ||
                typeof row.conflict === "object"))),
      )
      .map(({ exercise, list, row, index }) => {
        const mine = typeof row.conflict === "object" ? row.conflict : row;
        return {
          exercise: exercise.exercise_name,
          set: row.number ?? setNumberAt(list, index),
          ...(row.side ? { side: row.side } : {}),
          kg: mine.kg,
          reps: mine.reps,
          ...(mine.seconds !== undefined ? { seconds: mine.seconds } : {}),
        };
      });
    if (!open && !sets.length) return null;
    const added = exercises
      .filter(
        (e) =>
          e.added && !(this.state.rows[keyOf(e)] ?? []).some((r) => r.setId),
      )
      .map((e) => ({
        name: e.exercise_name,
        ...(e.replaces ? { instead_of: e.replaces } : {}),
      }));
    if (!sets.length && !added.length) return null;
    return {
      date: this.state.date ?? this.options.today(),
      session: this.options.session.session_name,
      exercises: added,
      sets,
    };
  }

  /**
   * Puts back what the card held when it was closed. Nothing is sent: with a
   * training already open the next `work` does it, else the user decides.
   */
  restore(unsaved: Unsaved, catalog: WorkoutContext["exercises"]) {
    for (const x of unsaved.exercises) {
      const next = catalog.find((e) => e.name_de === x.name);
      if (!next) continue;
      const old = this.state.exercises.find(
        (e) => e.exercise_name === x.instead_of,
      );
      if (old) this.swap(keyOf(old), next);
      else this.add(next);
    }
    for (const s of unsaved.sets) {
      const named = () =>
        this.state.exercises.find((e) => e.exercise_name === s.exercise);
      const known = catalog.find((e) => e.name_de === s.exercise);
      if (!named() && known) this.add(known);
      const exercise = named();
      if (!exercise) continue;
      const key = keyOf(exercise);
      const place = () => {
        const list = this.state.rows[key] ?? [];
        return list.find(
          (r, i) =>
            r.side === s.side && (r.number ?? setNumberAt(list, i)) === s.set,
        );
      };
      for (let n = 0; n < 30 && !place(); n++) this.addSet(key);
      const row = place();
      if (row)
        this.mapRow(row.id!, ({ confirmed: _c, ...r }) => {
          const mine: SetRow = {
            ...r,
            kg: s.kg,
            reps: s.reps,
            ...(s.seconds !== undefined ? { seconds: s.seconds } : {}),
            done: true,
          };
          if (!r.setId) return mine;
          // The set is stored by now, perhaps newer than this old input.
          const values = valuesOf(exercise, mine);
          return !values || sameAmount(values, r.saved!)
            ? row
            : { ...row, conflict: entered(mine) };
        });
    }
    const open = this.missing();
    if (open && !this.state.workoutId)
      this.patch({
        failure: `${plural(open)} von hier ${open === 1 ? "ist" : "sind"} noch nicht gespeichert.`,
      });
  }

  /* ---------------------------------------------------------- writing */

  /** Sends what is missing. Safe to call at any time. */
  work(): Promise<void> {
    this.retries = 0;
    return this.run();
  }
  private run(): Promise<void> {
    if (this.busy) return this.active;
    if (this.state.phase !== "open") return Promise.resolve();
    if (!this.op && !this.next()) {
      if (this.state.failure && !this.missing()) this.patch({ failure: null });
      return Promise.resolve();
    }
    this.busy = true;
    if (this.retryTimer) clearTimeout(this.retryTimer);
    this.retryTimer = null;
    this.patch({ saving: true, failure: null });
    this.active = this.loop();
    return this.active;
  }

  private async loop() {
    let reloads = 0;
    this.single = false;
    try {
      while (this.state.phase === "open") {
        this.op ??= this.next();
        const op = this.op;
        if (!op) break;
        try {
          const answer = await this.options.calls.write(op.tool, op.args);
          this.op = null;
          this.retries = 0;
          this.applied(op, answer);
        } catch (e) {
          const refusal = refusalOf(e);
          if (isUnclear(refusal)) {
            this.fail(lostText(op.tool), true);
            break;
          }
          this.op = null;
          if (!(await this.refused(op, refusal, ++reloads))) break;
        }
      }
    } finally {
      // In the same step as the last look for work: a tap after this point
      // starts a new round, one before it was seen.
      this.busy = false;
      this.patch({ saving: false, ...this.end() });
    }
  }

  private pendingEnd = (): TrainingState["pending"] =>
    this.op?.tool === "complete_workout" || this.op?.tool === "void_workout"
      ? "finish"
      : this.op?.tool === "cancel_workout"
        ? "discard"
        : null;
  private end = () => {
    const closing = this.finishing || this.stopping;
    const pending = this.pendingEnd();
    return { closing, pending, ending: closing || pending !== null };
  };

  private fail(message: string, again: boolean) {
    this.patch({ failure: message });
    if (!again) return;
    const wait = RETRY_MS[Math.min(this.retries, RETRY_MS.length - 1)]!;
    if (this.retries++ < 20)
      this.retryTimer = setTimeout(() => void this.run(), wait);
  }

  private write(tool: Tool, args: Args, rows: Op["rows"] = []): Op {
    return {
      tool,
      args: { request_id: this.options.requestId(), ...args },
      rows,
    };
  }

  private next(): Op | null {
    if (this.stopping) return null;
    const { workoutId } = this.state;
    const ready = this.entries().filter(
      ({ exercise, row }) =>
        row.done && !this.typing.has(row.id!) && !issueOf(exercise, row),
    );
    const fresh = ready.filter(({ row }) => !row.setId);
    if (!workoutId) {
      if (!fresh.length) return null;
      const { session } = this.options;
      return this.write("start_workout", {
        workout_date_local: this.state.date ?? this.options.today(),
        timezone: this.options.timezone,
        session_name: session.session_name,
        ...(session.plan_version_id && session.session_id
          ? {
              plan_version_id: session.plan_version_id,
              session_id: session.session_id,
            }
          : {}),
        ...(this.options.separate ? { confirm_duplicate: true } : {}),
      });
    }
    for (const { row } of this.entries())
      if (!row.done && row.setId)
        return this.write(
          "void_set",
          { set_id: row.setId, expected_row_revision: row.revision },
          [{ id: row.id!, values: null, number: 0 }],
        );
    for (const { exercise, row } of ready) {
      const changes = row.setId ? changesOf(exercise, row) : null;
      if (changes)
        return this.write(
          "update_set",
          {
            set_id: row.setId,
            expected_row_revision: row.revision,
            changes,
            ...(needsConfirmation(exercise, row)
              ? { confirm_unusual_values: true }
              : {}),
          },
          [
            {
              id: row.id!,
              values: valuesOf(exercise, row),
              number: row.number ?? 0,
            },
          ],
        );
    }
    // Confirmed values travel apart: the yes is about them alone.
    const unusual = (e: (typeof fresh)[number]) =>
      needsConfirmation(e.exercise, e.row);
    const plain = fresh.filter((e) => !unusual(e));
    const all = plain.length ? plain : fresh;
    const batch = this.single ? all.slice(0, 1) : all;
    if (!batch.length) return null;
    const taken = new Map<string, Set<number>>();
    const free = (e: (typeof fresh)[number]) => {
      const place = (exerciseId: string, side: string) => {
        const id = `${exerciseId}|${side}`;
        let numbers = taken.get(id);
        if (!numbers) {
          numbers = new Set(
            this.entries().flatMap(({ exercise, row }) =>
              row.setId &&
              row.number &&
              exercise.exercise_id === exerciseId &&
              sideOfRow(exercise, row) === side
                ? [row.number]
                : [],
            ),
          );
          taken.set(id, numbers);
        }
        return numbers;
      };
      const numbers = place(
        e.exercise.exercise_id,
        sideOfRow(e.exercise, e.row),
      );
      let number = setNumberAt(e.list, e.index);
      while (numbers.has(number)) number++;
      numbers.add(number);
      return number;
    };
    const rows = batch.map((e) => ({
      id: e.row.id!,
      values: valuesOf(e.exercise, e.row),
      number: free(e),
    }));
    return this.write(
      "log_workout_sets",
      {
        workout_id: workoutId,
        sets: batch.map((e, i) => setInput(e.exercise, e.row, rows[i]!.number)),
        ...(plain.length ? {} : { confirm_unusual_values: true }),
      },
      rows,
    );
  }

  private applied(op: Op, answer: WriteResponse) {
    const workout = answer.result?.workout;
    if (workout && op.tool !== "void_set" && op.tool !== "update_set")
      this.revision = workout.row_revision;
    switch (op.tool) {
      case "start_workout":
        this.patch({
          workoutId: workout!.workout_id,
          date: workout!.workout_date_local,
        });
        return;
      case "log_workout_sets":
      case "update_set":
        op.rows.forEach(({ id, values, number }, i) => {
          const set = answer.result!.sets[i]!;
          // The values sent, not the ones on screen: those may have moved on.
          this.mapRow(id, (r) => ({
            ...r,
            setId: set.set_id,
            revision: set.row_revision,
            number,
            saved: values!,
          }));
        });
        return;
      case "void_set":
        this.mapRow(op.rows[0]!.id, this.unsavedRow);
        return;
      case "complete_workout":
        this.completed();
        return;
      case "void_workout":
        this.patch({ phase: "saved" });
        return;
      case "cancel_workout":
        this.patch({ phase: "discarded" });
        return;
    }
  }

  /**
   * Finished. Only now the training it replaces is taken back: whatever
   * happens in between, one of the two is always there.
   */
  private completed() {
    if (!this.replacing) return this.patch({ phase: "saved" });
    this.op = this.write(
      "void_workout",
      takeBack(this.replacing, this.state.workoutId!),
    );
  }

  /** A definite no. True: go on with the next write. */
  private async refused(
    op: Op,
    refusal: Refusal,
    reloads: number,
  ): Promise<boolean> {
    const { code, message = "", details = [] } = refusal;
    if (op.tool === "complete_workout" && code === "DUPLICATE_WORKOUT") {
      this.twins = details;
      return false;
    }
    if (op.tool === "void_workout") {
      // Taken back elsewhere meanwhile is just as good.
      const old = await this.options.calls
        .read({ workout_id: String(op.args.workout_id) })
        .catch(() => null);
      this.patch({
        phase: "saved",
        failure: old?.workout?.status === "voided" ? null : VOID_REFUSED,
      });
      return false;
    }
    const known =
      op.tool === "start_workout" && code === "DUPLICATE_WORKOUT"
        ? (/^workout_id=(.+)$/.exec(details[0] ?? "")?.[1] ?? null)
        : null;
    if (known || (this.state.workoutId && code && STALE.has(code))) {
      if (reloads > 4) {
        this.fail(NOT_SAVED, false);
        return false;
      }
      const id = known ?? this.state.workoutId!;
      try {
        const context = await this.options.calls.read({ workout_id: id });
        // Finished by a write whose answer got lost, or on another card.
        if (
          op.tool === "complete_workout" &&
          context.workout?.status === "completed"
        ) {
          this.merge(context.sets);
          this.completed();
          return true;
        }
        this.take(id, context);
        return true;
      } catch {
        this.fail(lostText(op.tool), true);
        return false;
      }
    }
    if (op.rows.length && op.tool !== "void_set") {
      if (code === "CONFIRMATION_REQUIRED") {
        for (const { id } of op.rows)
          this.mapRow(id, ({ confirmed: _c, ...r }) => ({ ...r, asked: true }));
        return true;
      }
      if (code === "VALIDATION_ERROR" || code === "EXERCISE_NOT_FOUND") {
        if (op.rows.length > 1) this.single = true;
        else
          this.mapRow(op.rows[0]!.id, (r) => ({
            ...r,
            refused: cardMessage(message) || "Dieser Satz geht so nicht.",
          }));
        return true;
      }
    }
    this.fail(cardMessage(message) || NOT_SAVED, false);
    return false;
  }

  /* ------------------------------------------------------- the end */

  /** The first ticked row that cannot be stored; it moves into view. */
  private showIssue(): string | null {
    for (const { exercise, row } of this.entries()) {
      const issue = issueOf(exercise, row);
      if (!issue) continue;
      this.patch({
        attention: { id: row.id!, n: (this.state.attention?.n ?? 0) + 1 },
      });
      return issue.text;
    }
    return null;
  }

  async finish(
    answer: Args = {},
    replacing: Replaced | null = null,
  ): Promise<SaveOutcome> {
    if (!this.op) this.replacing = replacing;
    this.finishing = true;
    this.patch(this.end());
    try {
      return await this.close(answer);
    } finally {
      this.finishing = false;
      this.patch(this.end());
    }
  }
  private async close(answer: Args): Promise<SaveOutcome> {
    if (this.typingTimer) clearTimeout(this.typingTimer);
    this.typing.clear();
    const wrong = this.pendingEnd() ? null : this.showIssue();
    if (wrong) return wrong;
    for (let n = 0; n < 4; n++) {
      // Everything ticked is stored first; the training closes after that.
      await this.work();
      if (this.phase() !== "open") break;
      const refused = this.showIssue();
      if (refused) return refused;
      if (this.op || this.missing()) return this.state.failure ?? NOT_SAVED;
      const id = this.state.workoutId;
      if (!id) return "Hake zuerst einen Satz ab.";
      // One look before the end: the summary shows what is stored, also what
      // another card or the chat changed meanwhile.
      try {
        this.take(id, await this.options.calls.read({ workout_id: id }));
      } catch {
        return END_LOST;
      }
      if (this.phase() !== "open") break;
      const changed = this.showIssue();
      if (changed) return changed;
      if (this.missing()) continue;
      this.twins = null;
      this.op = this.write("complete_workout", {
        workout_id: id,
        expected_row_revision: this.revision,
        ...rpeInput(this.state.rpe),
        ...answer,
      });
      await this.work();
      if (this.twins) return this.askTwin(this.twins);
      if (this.op) return END_LOST;
      if (this.phase() === "open" && this.state.failure)
        return this.state.failure;
    }
    return this.phase() === "saved"
      ? null
      : (this.state.failure ?? "Dieses Training ist inzwischen beendet.");
  }
  private phase = (): TrainingPhase => this.state.phase;

  /** The same session is already saved for the day, e.g. by the watch. */
  private async askTwin(details: readonly string[]): Promise<SaveOutcome> {
    this.asked = true;
    this.replacing = null;
    this.patch({});
    const id = savedTwinId(details);
    let twin: WorkoutContext["workout"] = null;
    try {
      if (id)
        twin = (await this.options.calls.read({ workout_id: id })).workout;
    } catch {
      return END_LOST;
    }
    return {
      question: `„${this.options.session.session_name}“ ist für ${this.state.date === this.options.today() ? "heute" : "diesen Tag"} schon gespeichert.`,
      choices: [
        ...(id && twin
          ? [
              {
                label: "Gespeichertes ersetzen",
                kind: "primary" as const,
                run: () =>
                  this.finish(
                    { confirm_duplicate: true },
                    {
                      id,
                      revision: twin.row_revision,
                      createdAt: twin.created_at_utc,
                      decidedOn: this.options.today(),
                    },
                  ),
              },
            ]
          : []),
        {
          label: "Zusätzlich speichern",
          kind: "soft",
          run: () => this.finish({ confirm_duplicate: true }),
        },
        { label: "Abbrechen", kind: "ghost" },
      ],
    };
  }

  /** Throws the training away; its sets no longer count. */
  async discard(): Promise<string | null> {
    this.stopping = true;
    this.patch(this.end());
    try {
      if (this.typingTimer) clearTimeout(this.typingTimer);
      // A write without an answer first: it may have opened the training.
      await this.work();
      await this.active;
      for (let n = 0; n < 3 && this.phase() === "open"; n++) {
        if (this.op) break;
        if (!this.state.workoutId) {
          this.patch({ phase: "discarded", failure: null });
          break;
        }
        this.op = this.write("cancel_workout", {
          workout_id: this.state.workoutId,
          expected_row_revision: this.revision,
        });
        await this.work();
      }
      if (this.phase() === "discarded") return null;
      return this.phase() === "open"
        ? DISCARD_LOST
        : "Dieses Training ist inzwischen beendet. Du findest es in deinen Einheiten.";
    } finally {
      this.stopping = false;
      this.patch(this.end());
    }
  }

  /** The user does not want the ticks of a training closed elsewhere. */
  abandon() {
    if (this.state.phase === "closed") this.patch({ phase: "discarded" });
  }

  /** The ticks of a training closed elsewhere become one of their own. */
  detach() {
    if (this.state.phase !== "closed") return;
    this.options = { ...this.options, separate: true };
    this.revision = 0;
    this.createdAt = null;
    this.replacing = null;
    this.op = null;
    this.patch({
      phase: "open",
      workoutId: null,
      failure: null,
      rows: Object.fromEntries(
        Object.entries(this.state.rows).map(([key, list]) => [
          key,
          list.map((r) =>
            r.setId ? this.unsavedRow({ ...r, done: false }) : r,
          ),
        ]),
      ),
    });
    void this.work();
  }

  /** The card left the screen: what was typed last goes out now. */
  leave() {
    this.typed();
  }
}

/** What the user entered in a row. */
const entered = ({ kg, reps, seconds, effort }: SetRow) => ({
  kg,
  reps,
  ...(seconds !== undefined ? { seconds } : {}),
  ...(effort ? { effort } : {}),
});

/** Open rows of a swapped exercise, shaped like its stored set. */
const extraSetRows = (e: SessionExercise, count: number): SetRow[] => {
  const perSet = e.conventions.execution_mode === "unilateral" ? 2 : 1;
  const rows = exerciseRows({
    ...e,
    sets: [],
    target_sets: Math.max(1, Math.ceil(count / perSet)),
    ...(e.sets[0]?.duration_s !== undefined
      ? { target_seconds: e.sets[0].duration_s }
      : {}),
  });
  return rows.map((r) => ({
    ...r,
    kg:
      e.sets[0]?.load_kg == null
        ? ""
        : String(e.sets[0].load_kg).replace(".", ","),
    reps: r.seconds !== undefined ? r.reps : String(e.sets[0]?.reps ?? ""),
  }));
};
