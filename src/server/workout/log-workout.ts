/**
 * The deviations of `log_workout` applied to a session proposal: swap, skip,
 * other values, or an extra exercise at the end. Pure; the service turns the
 * result into rows inside its transaction.
 */
import type { ArnoldDataset } from "../../shared/arnold-schema-v1.js";
import type {
  LogWorkoutExercise,
  ProposedExercise,
  ProposedSet,
} from "../../shared/workout-contract.js";
import { WriteError } from "./infrastructure.js";
import {
  asHoldSet,
  conventionsFor,
  asCounted,
  isHoldExercise,
  proposeExercise,
  sidesFor,
  type ProposalOptions,
} from "./proposal.js";

export const MISSING_LABEL = {
  sets: "Sätze",
  reps: "Wiederholungen",
  load: "Gewicht",
} as const;

/** The word for what is missing; a hold exercise misses seconds, not reps. */
export function missingLabel(
  slot: ProposedExercise,
  what: keyof typeof MISSING_LABEL,
): string {
  return what === "reps" && holdOf(slot)
    ? "Haltezeit in Sekunden"
    : MISSING_LABEL[what];
}

/** True when the slot is a hold exercise (seconds instead of repetitions). */
const holdOf = (slot: ProposedExercise) =>
  // An own hold outside a plan is known by the seconds of its sets.
  slot.sets.some((set) => set.duration_s !== undefined) ||
  isHoldExercise(
    { exercise_id: slot.exercise_id, family_key: "" },
    { target_seconds: slot.target_seconds },
  );

/**
 * Which of sets, reps and load are still unknown for these sets. A repetition
 * count counts as given when it is above 0 or, for a hold, when seconds are
 * given instead (`repsGiven` is true for either).
 */
function missingOf(
  slot: ProposedExercise,
  sets: ProposedSet[],
  repsGiven: boolean,
): ProposedExercise["missing"] {
  const missing: ProposedExercise["missing"] = [];
  if (!sets.length) missing.push("sets");
  if (!repsGiven && slot.missing.includes("reps")) missing.push("reps");
  if (
    slot.conventions.load_basis !== "bodyweight_only" &&
    (!sets.length || sets.some((s) => s.load_kg === null))
  )
    missing.push("load");
  return missing;
}

/** Sets after the shorthand or explicit values of one change. */
function withValues(
  base: ProposedExercise,
  change: LogWorkoutExercise,
): ProposedExercise {
  const hold = holdOf(base);
  // Seconds without repetitions: a hold, also of an own exercise.
  const timed =
    hold || (change.duration_s !== undefined && (change.reps ?? 0) === 0);
  const seconds = (set: ProposedSet): ProposedSet =>
    set.duration_s === undefined && !(set.reps > 0) ? set : asHoldSet(set);
  // "Klimmzüge mit 10 kg Zusatz": the load means something else today.
  const slot = change.load_basis
    ? {
        ...base,
        conventions: { ...base.conventions, load_basis: change.load_basis },
        sets: base.sets.map((s) => ({
          ...s,
          load_kg: change.load_basis === "bodyweight_only" ? null : s.load_kg,
        })),
      }
    : base;
  const bodyweight = slot.conventions.load_basis === "bodyweight_only";
  if (
    bodyweight &&
    [change.load_kg, ...(change.sets ?? []).map((s) => s.load_kg)].some(
      (l) => l !== undefined && l !== null && l > 0,
    )
  )
    throw new WriteError(
      "VALIDATION_ERROR",
      `${slot.exercise_name} wird mit Körpergewicht erfasst; dafür kein Gewicht angeben.`,
    );
  const sides = sidesFor(slot.conventions.execution_mode);
  if (change.sets) {
    const sets = change.sets.map((q) => {
      const set: ProposedSet = {
        reps: q.reps,
        load_kg: bodyweight ? null : (q.load_kg ?? null),
        side: q.side ?? sides[0],
        ...(q.duration_s !== undefined ? { duration_s: q.duration_s } : {}),
      };
      if (hold || (q.duration_s !== undefined && q.reps === 0))
        return asHoldSet(set);
      if (q.duration_s !== undefined) throw holdOnly(slot);
      return set;
    });
    return { ...slot, sets, missing: missingOf(slot, sets, true) };
  }
  if (change.duration_s !== undefined && !timed) throw holdOnly(slot);
  let sets = slot.sets;
  if (change.set_count !== undefined) {
    const per = sides.length;
    const groups: ProposedSet[][] = [];
    for (let i = 0; i < sets.length; i += per)
      groups.push(sets.slice(i, i + per));
    const template =
      groups.at(-1) ??
      sides.map((side) => {
        const set: ProposedSet = {
          reps: change.reps ?? 0,
          load_kg: bodyweight ? null : (change.load_kg ?? null),
          side,
        };
        return timed ? seconds(set) : set;
      });
    const resized: ProposedSet[][] = [];
    for (let n = 0; n < change.set_count; n++)
      resized.push(groups[n] ?? template);
    sets = resized.flat();
  }
  if (change.reps !== undefined)
    sets = sets.map((s) => {
      // Reps of a hold mean seconds (an old watch sends them that way).
      const { duration_s: _old, ...rest } = s;
      const set = { ...rest, reps: change.reps! };
      return timed ? seconds(set) : set;
    });
  if (change.duration_s !== undefined)
    sets = sets.map((s) => asHoldSet({ ...s, duration_s: change.duration_s }));
  if (change.load_kg !== undefined)
    sets = sets.map((s) => ({
      ...s,
      load_kg: bodyweight ? null : change.load_kg!,
    }));
  return {
    ...slot,
    sets,
    missing: missingOf(
      slot,
      sets,
      change.reps !== undefined || change.duration_s !== undefined,
    ),
  };
}

/** `duration_s` with repetitions on an exercise that is counted in repetitions. */
const holdOnly = (slot: ProposedExercise) =>
  new WriteError(
    "VALIDATION_ERROR",
    `${slot.exercise_name} wird in Wiederholungen gezählt; Sekunden (duration_s) gibt es nur bei Halteübungen. Entweder Wiederholungen oder gehaltene Sekunden (dann Wiederholungen 0) angeben.`,
  );

/**
 * Applies the deviations of `log_workout` to the proposal: swap, skip, other
 * values, or an extra exercise at the end.
 */
/** The same sets with the weight unknown (bodyweight stays as it is). */
function withoutLoad(slot: ProposedExercise): ProposedExercise {
  const sets = slot.sets.map((s) => ({ ...s, load_kg: null }));
  return { ...slot, sets, missing: missingOf(slot, sets, true) };
}

/** An exercise as it is saved: the proposal plus the effort the user reported. */
export type LoggedExercise = ProposedExercise & { effort_rir?: number };

/** Adds the reported effort of a change to its slot; absent stays absent. */
const withEffort = (
  slot: ProposedExercise,
  change: LogWorkoutExercise,
): LoggedExercise =>
  change.effort_rir === undefined
    ? slot
    : { ...slot, effort_rir: change.effort_rir };

export function applyChanges(
  data: ArnoldDataset,
  proposal: readonly ProposedExercise[],
  changes: readonly LogWorkoutExercise[],
  options: ProposalOptions,
): LoggedExercise[] {
  const slots: LoggedExercise[] = [...proposal];
  const exercise = (id: string) => {
    const found = data.exercises.find(
      (e) => e.exercise_id === id && e.status === "active",
    );
    if (!found)
      throw new WriteError(
        "EXERCISE_NOT_FOUND",
        "Aktive Übung nicht gefunden.",
      );
    return found;
  };
  for (const change of changes) {
    if (!change.plan_item_id) {
      if (change.skip)
        throw new WriteError(
          "VALIDATION_ERROR",
          "Weglassen braucht die Planposition (plan_item_id).",
        );
      const extra = proposeExercise(
        data,
        exercise(change.exercise_id!),
        undefined,
        options,
      );
      // An exercise named in the chat brings its own weight. Last time's
      // weight is not assumed: a missing one is asked for, never guessed.
      slots.push(withEffort(withValues(withoutLoad(extra), change), change));
      continue;
    }
    const index = slots.findIndex(
      (s) => s.plan_item_id === change.plan_item_id,
    );
    if (index < 0)
      throw new WriteError(
        "VALIDATION_ERROR",
        "Planposition gehört nicht zu diesem Trainingstag oder wurde schon geändert.",
      );
    if (change.skip) {
      slots.splice(index, 1);
      continue;
    }
    let slot = slots[index];
    if (change.exercise_id && change.exercise_id !== slot.exercise_id) {
      const next = exercise(change.exercise_id);
      const swapped = proposeExercise(data, next, undefined, options);
      // A swap keeps the planned volume. The weight is never carried over,
      // neither from the old exercise nor from the new one's history: the
      // user names it, or Arnold asks.
      const conventions =
        swapped.source !== "plan" ? swapped.conventions : conventionsFor(next);
      const sides = sidesFor(conventions.execution_mode);
      const oldSides = sidesFor(slot.conventions.execution_mode).length;
      const count =
        slot.target_sets ??
        Math.max(1, Math.round(slot.sets.length / oldSides));
      // A hold takes over the seconds of the old position; else the reps.
      const holdSwap = isHoldExercise(asCounted(data, next));
      const oldSeconds = slot.sets[0]?.duration_s ?? slot.target_seconds;
      const reps = holdSwap
        ? 0
        : (slot.sets[0]?.reps ?? slot.rep_max ?? slot.rep_min ?? 0);
      const sets: ProposedSet[] = [];
      for (let n = 0; n < count; n++)
        for (const side of sides)
          sets.push(
            holdSwap
              ? {
                  reps: 0,
                  load_kg: null,
                  side,
                  ...(oldSeconds !== undefined
                    ? { duration_s: oldSeconds }
                    : {}),
                }
              : { reps, load_kg: null, side },
          );
      slot = {
        ...swapped,
        conventions,
        source: "plan",
        last_date: null,
        target_sets: slot.target_sets,
        rep_min: slot.rep_min,
        rep_max: slot.rep_max,
        sets,
        missing: [],
      };
      slot = {
        ...slot,
        missing: missingOf(
          slot,
          sets,
          holdSwap ? oldSeconds !== undefined : reps > 0,
        ),
      };
    }
    slots[index] = withEffort(withValues(slot, change), change);
  }
  return slots;
}
