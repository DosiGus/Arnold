/**
 * What the watch gets and sends for runs, as pure helpers: list entries from
 * stored prescriptions, the ETag of a prescription and the executed segments
 * of a result turned into rows. No I/O; the service reads and writes.
 */
import { createHash } from "node:crypto";
import {
  RUN_DURATION_TYPES,
  RUN_LIMITS,
  RUN_SEGMENT_KINDS,
  RUN_TARGET_TYPES,
  RUN_WATCH_BUDGET_BYTES,
  RunSegmentStatusSchema,
  jsonBytes,
  type RunPrescription,
  type RunRoutine,
  type RunRoutinePart,
  type WatchRunRequest,
  type WatchRunRoutine,
} from "../../shared/run-contract.js";
import { mobilityExercise } from "../../shared/mobility-catalog.js";
import type { WatchLanguage } from "../watch/router.js";
import type { ResultSegment } from "./result.js";
import { expandPrescription, plannedTotals } from "./views.js";

/**
 * Short stable tag of what `GET /runs/:id` answers (its ETag): the
 * prescription and, where the run has one, the routine around it. Without a
 * routine it is the tag of the prescription alone, as before app 0.5.0.
 */
export function prescriptionTag(
  prescription: RunPrescription,
  routine: WatchRunRoutine | null = null,
): string {
  return createHash("sha256")
    .update(JSON.stringify(routine ? [prescription, routine] : prescription))
    .digest("base64url")
    .slice(0, 12);
}

/** Easy minutes before the drills of a run without a warm-up segment. */
const EASY_START_S = 300;

/** Where in the run the drills come; null before the start (a race without a warm-up segment). */
function drillsAt(
  prescription: RunPrescription,
  when: NonNullable<RunRoutine["drills"]>["when"],
): [number, number] | null {
  const segments = expandPrescription(prescription);
  if (when === "strides") {
    const first = segments.findIndex((s) => s.repetition !== null);
    if (first > 0) return [first, 0];
  }
  if (when === "run_in") {
    const first = segments.findIndex(
      ({ tuple }) => RUN_SEGMENT_KINDS[tuple[0]] !== "warmup",
    );
    return first > 0 ? [first, 0] : null;
  }
  return [0, EASY_START_S];
}

/**
 * Warm-up and running drills as the watch shows them. The voluntary mobility
 * after the run stays on the card. They never cost the run: what does not fit
 * the budget goes without the cues, then not at all.
 */
export function watchRoutine(
  prescription: RunPrescription,
  routine: RunRoutine | null,
  lang: WatchLanguage,
): WatchRunRoutine | null {
  if (!routine || (!routine.before && !routine.drills)) return null;
  const build = (cues: boolean): WatchRunRoutine => {
    const part = (p: RunRoutinePart) => ({
      m: p.minutes,
      ex: p.items.map((item) => {
        const exercise = mobilityExercise(item.exercise_id);
        if (!exercise) throw new Error("unknown mobility exercise");
        return {
          n: lang === "de" ? exercise.name_de : exercise.name_en,
          ...(cues
            ? { h: lang === "de" ? exercise.cue_de : exercise.cue_en }
            : {}),
          s: item.sides,
          t: item.seconds,
          r: item.reps ?? null,
        };
      }),
    });
    return {
      b: routine.before && part(routine.before),
      d: routine.drills && {
        at: drillsAt(prescription, routine.drills.when),
        ...part(routine.drills),
      },
    };
  };
  // What the answer carries besides the two parts (envelope, id, keys).
  const room =
    RUN_WATCH_BUDGET_BYTES.prescription - 250 - jsonBytes(prescription);
  return [build(true), build(false)].find((r) => jsonBytes(r) <= room) ?? null;
}

/**
 * One list entry. Minutes or metres are given only when the whole run is set
 * by that measure; an open or mixed run has neither (honestly unknown).
 */
export function watchEntry(
  id: string,
  date: string | undefined,
  prescription: RunPrescription,
  routine: WatchRunRoutine | null,
) {
  const totals = plannedTotals(prescription);
  return {
    id,
    ...(date ? { d: date } : {}),
    n: prescription.n,
    k: prescription.k,
    m:
      totals.total_s === null
        ? null
        : Math.min(600, Math.max(1, Math.round(totals.total_s / 60))),
    dm:
      totals.distance_m === null
        ? null
        : Math.min(RUN_LIMITS.maxMeters, totals.distance_m),
    e: prescription.e,
    tag: prescriptionTag(prescription, routine),
  };
}

/**
 * The executed segments of a watch result as result segments. A segment is
 * matched with the prescription position of the same index only if kind and
 * repetition agree; otherwise it is kept as a lap without a target, so a run
 * is never lost because the prescription changed after it was downloaded.
 */
export function watchSegments(
  request: WatchRunRequest,
  prescription: RunPrescription | null,
  warnings: string[],
): ResultSegment[] {
  const expanded = prescription ? expandPrescription(prescription) : [];
  let mismatched = false;
  const out = request.segments.map((segment): ResultSegment => {
    const kind = RUN_SEGMENT_KINDS[segment.kind];
    const slot = expanded[segment.i];
    const matches =
      slot !== undefined &&
      RUN_SEGMENT_KINDS[slot.tuple[0]] === kind &&
      slot.repetition === segment.rep;
    if (prescription && !matches) mismatched = true;
    return {
      segment_index: segment.i,
      repetition: matches ? segment.rep : null,
      kind: matches ? kind : "lap",
      planned: matches
        ? {
            duration_type: RUN_DURATION_TYPES[slot.tuple[1]],
            duration_value: slot.tuple[2],
            target_type: RUN_TARGET_TYPES[slot.tuple[3]],
            target_low: slot.tuple[4],
            target_high: slot.tuple[5],
          }
        : null,
      timer_s: segment.t,
      distance_m: segment.dm,
      time_in_target_s: matches ? segment.tz : null,
      status: matches
        ? RunSegmentStatusSchema.options[segment.st]
        : "completed",
      hr: segment.hr ? [segment.hr[0], segment.hr[1]] : null,
    };
  });
  if (mismatched)
    warnings.push(
      "Einige Abschnitte passen nicht mehr zur Vorgabe und sind als Runden ohne Ziel gespeichert.",
    );
  return out;
}
