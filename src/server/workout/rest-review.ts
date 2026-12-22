/**
 * Pause hint for the overview, the recap and `get_next_workout` (ARN-WP, W6-03;
 * Handbuch 4.10 Nr. 7 and Nr. 11, F110, U-b-6). Only gathers and maps: the
 * figures come from `restAdherence` (src/analytics/planner).
 *
 * Set times have two sources per training (4.10 Nr. 11): the columns
 * `sets.started_at_utc/ended_at_utc` first; when no set has them, the watch
 * recording `workout_recordings.set_timings` (pre-017 watch uploads). The
 * recording only knows the rest before each set, so each set gets a clock
 * built from those rests; a missing rest leaves that set's start unknown.
 *
 * Nothing is stored (Nr. 7): the cooldown of 28 days is recomputed by running
 * `restAdherence` for the training days of the 28 days before the newest
 * training. The hint is due only if no finding stood on any of those days.
 * Read only, fails quiet: a source that cannot answer gives no hint, and a
 * hint never blocks anything.
 */
import { addDays, compareDate } from "../../analytics/period.js";
import { restAdherence } from "../../analytics/planner/rest-adherence.js";
import { REST_HINT_COOLDOWN_DAYS } from "../../analytics/planner/constants.js";
import type { RestAdherenceInput } from "../../analytics/planner/types.js";
import {
  isStrengthWorkout,
  type ArnoldDataset,
  type ArnoldSet,
} from "../../shared/arnold-schema-v1.js";
import type { RestHintView } from "../../shared/recap-contract.js";
import type { ArnoldDataSource, WatchRecordingData } from "../arnold-source.js";

/** A hint only belongs to a training that is still recent. */
export const REST_HINT_MAX_AGE_DAYS = 14;
/** History read for the last three measured sessions. */
const HISTORY_DAYS = 84;

type Session = RestAdherenceInput["sessions"][number];

const MESSAGES = {
  short_rests: "Deine Pausen sind meist deutlich kürzer als geplant.",
  long_rests:
    "Deine Pausen sind meist länger als geplant; die Einheit dauert dadurch länger.",
} as const;

const timingKey = (s: {
  exercise_order: number;
  set_number: number;
  side: string;
}) => `${s.exercise_order}|${s.set_number}|${s.side}`;

/** Start and end per set from the recording's rests (see file comment). */
function clockFromRecording(
  recording: WatchRecordingData,
): Map<string, { started: string | null; ended: string | null }> {
  const out = new Map<
    string,
    { started: string | null; ended: string | null }
  >();
  let clock = Date.parse(recording.started_at_utc);
  if (!Number.isFinite(clock)) return out;
  for (const timing of recording.set_timings) {
    const known =
      timing.rest_before_s !== null && Number.isFinite(timing.rest_before_s);
    if (known) clock += timing.rest_before_s! * 1000;
    const at = new Date(clock).toISOString();
    out.set(timingKey(timing), { started: known ? at : null, ended: at });
  }
  return out;
}

function sessionOf(
  dataset: ArnoldDataset,
  workout: ArnoldDataset["workouts"][number],
  recording: WatchRecordingData | undefined,
): Session | null {
  const sets = dataset.sets
    .filter(
      (s) =>
        s.workout_id === workout.workout_id &&
        s.status === "active" &&
        s.set_type !== "warmup",
    )
    .sort(
      (a, b) =>
        a.exercise_order - b.exercise_order || a.set_number - b.set_number,
    );
  if (sets.length === 0) return null;
  const fromColumns = sets.some(
    (s) => s.started_at_utc !== undefined || s.ended_at_utc !== undefined,
  );
  const clock =
    !fromColumns && recording ? clockFromRecording(recording) : undefined;
  const items = new Map(dataset.planItems.map((i) => [i.plan_item_id, i]));
  const mechanics = new Map(
    dataset.exercises.map((e) => [e.exercise_id, e.mechanic]),
  );
  const exercises = new Map<string, Session["exercises"][number]>();
  for (const set of sets as ArnoldSet[]) {
    const item = set.plan_item_id ? items.get(set.plan_item_id) : undefined;
    const timed = clock?.get(timingKey(set));
    let entry = exercises.get(set.exercise_id);
    if (!entry) {
      entry = {
        exercise_id: set.exercise_id,
        role: item?.exercise_role ?? null,
        compound: mechanics.get(set.exercise_id) === "compound",
        planned_rest_s: item?.rest_seconds ?? null,
        sets: [],
      };
      exercises.set(set.exercise_id, entry);
    }
    entry.sets.push({
      set_number: set.set_number,
      side: set.side,
      started_at_utc: fromColumns
        ? (set.started_at_utc ?? null)
        : (timed?.started ?? null),
      ended_at_utc: fromColumns
        ? (set.ended_at_utc ?? null)
        : (timed?.ended ?? null),
    });
  }
  return {
    workout_id: workout.workout_id,
    date_local: workout.workout_date_local,
    exercises: [...exercises.values()],
  };
}

/**
 * The pause hint for the newest completed strength training up to
 * `referenceDate`, or undefined. Never throws.
 */
export async function restHintFor(
  dataset: ArnoldDataset,
  source: Pick<ArnoldDataSource, "watchRecordings"> | undefined,
  referenceDate: string,
): Promise<RestHintView | undefined> {
  try {
    // R-F110-06: a user who chose short rests gets no `short_rests`; the
    // flag is a profile field stored with the plan's scaffold.
    const scaffold = dataset.plans.find(
      (p) => p.status === "active",
    )?.week_scaffold;
    const shortRestsByChoice =
      scaffold?.kind === "planned" &&
      scaffold.profile.short_rests_by_choice === true;
    const done = dataset.workouts
      .filter(
        (w) =>
          w.status === "completed" &&
          isStrengthWorkout(w) &&
          compareDate(w.workout_date_local, referenceDate) <= 0 &&
          compareDate(
            w.workout_date_local,
            addDays(referenceDate, -HISTORY_DAYS),
          ) >= 0,
      )
      .sort(
        (a, b) =>
          compareDate(a.workout_date_local, b.workout_date_local) ||
          a.created_at_utc.localeCompare(b.created_at_utc),
      );
    const newest = done.at(-1);
    if (
      !newest ||
      compareDate(
        newest.workout_date_local,
        addDays(referenceDate, -REST_HINT_MAX_AGE_DAYS),
      ) < 0
    )
      return undefined;
    // Second source: only for trainings whose sets carry no times at all.
    const needRecording = done.filter(
      (w) =>
        w.client_session_id &&
        !dataset.sets.some(
          (s) =>
            s.workout_id === w.workout_id &&
            s.status === "active" &&
            (s.started_at_utc !== undefined || s.ended_at_utc !== undefined),
        ),
    );
    const recordings = new Map<string, WatchRecordingData>();
    if (needRecording.length && source?.watchRecordings) {
      const rows = await source.watchRecordings(
        needRecording.map((w) => w.client_session_id as string),
      );
      for (const row of rows) recordings.set(row.client_session_id, row);
    }
    const sessions = done.flatMap((w) => {
      const s = sessionOf(
        dataset,
        w,
        w.client_session_id ? recordings.get(w.client_session_id) : undefined,
      );
      return s ? [s] : [];
    });
    const at = (asOf: string, hinted: string[]) =>
      restAdherence({
        sessions: sessions.filter((s) => compareDate(s.date_local, asOf) <= 0),
        short_rests_by_choice: shortRestsByChoice,
        recently_hinted: hinted,
      });
    const day = newest.workout_date_local;
    const hinted = new Set<string>();
    const from = addDays(day, -REST_HINT_COOLDOWN_DAYS);
    for (const date of new Set(sessions.map((s) => s.date_local)))
      if (compareDate(date, from) >= 0 && compareDate(date, day) < 0)
        for (const e of at(date, []).per_exercise)
          if (e.finding) hinted.add(e.exercise_id);
    const inNewest = new Set(
      sessions
        .filter((s) => s.date_local === day)
        .flatMap((s) => s.exercises.map((e) => e.exercise_id)),
    );
    const hit = at(day, [...hinted]).per_exercise.find(
      (e) => e.finding !== null && inNewest.has(e.exercise_id),
    );
    if (!hit?.finding) return undefined;
    const name =
      dataset.sets.find((s) => s.exercise_id === hit.exercise_id)
        ?.exercise_name_snapshot ?? null;
    return {
      exercise_id: hit.exercise_id,
      kind: hit.finding,
      message_de: name
        ? `${name}: ${MESSAGES[hit.finding]}`
        : MESSAGES[hit.finding],
    };
  } catch {
    return undefined;
  }
}
