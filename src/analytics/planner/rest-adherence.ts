/**
 * Actual rests against planned rests (ARN-WP, W6-03; Handbuch 4.5, 5.4 4.8,
 * F110, R-F110-01 to -06, U-b-6). Pure, no I/O, no clock.
 *
 * `rest_actual_s` is the start of a set minus the end of the previous set of
 * the same exercise and side in the same session; the changeover between
 * exercises never counts. A value below 10 s or above 900 s, or a missing
 * time, is `null` (never 0). The ratio of a session is the median of its
 * rests over the planned rest. A finding needs the last three sessions with
 * a measurement (each with at least two rests): `short_rests` below 0.6 for a
 * main or secondary compound exercise, `long_rests` above 1.5. It is not given
 * for an exercise hinted in the last 28 days, nor `short_rests` when the user
 * chose short rests. A finding is a hint and blocks nothing; the plan is
 * never changed by it (R-F110-05).
 */
import {
  LONG_RESTS_RATIO,
  REST_ACTUAL_MAX_S,
  REST_ACTUAL_MIN_S,
  SHORT_RESTS_MIN_MEASURED,
  SHORT_RESTS_RATIO,
  SHORT_RESTS_SESSIONS,
} from "./constants.js";
import type { RestAdherence, RestAdherenceInput } from "./types.js";

type Session = RestAdherenceInput["sessions"][number];

const round4 = (v: number) => Math.round(v * 1e4) / 1e4;

function median(values: readonly number[]): number {
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
}

/** Rest in whole seconds between two sets, or null when not usable. */
function restBetween(
  previous_end: string | null,
  start: string | null,
): number | null {
  const end = previous_end ? Date.parse(previous_end) : NaN;
  const begin = start ? Date.parse(start) : NaN;
  if (!Number.isFinite(end) || !Number.isFinite(begin)) return null;
  const seconds = Math.round((begin - end) / 1000);
  return seconds < REST_ACTUAL_MIN_S || seconds > REST_ACTUAL_MAX_S
    ? null
    : seconds;
}

export function restAdherence(input: RestAdherenceInput): RestAdherence {
  const rests: RestAdherence["rests"] = [];
  const sessions = [...input.sessions].sort(
    (a, b) =>
      a.date_local.localeCompare(b.date_local) ||
      a.workout_id.localeCompare(b.workout_id),
  );
  const byExercise = new Map<
    string,
    {
      role: Session["exercises"][number]["role"];
      compound: boolean;
      /** One entry per session containing the exercise, oldest first. */
      ratios: Array<number | null>;
    }
  >();
  for (const session of sessions) {
    const merged = new Map<string, Session["exercises"]>();
    for (const ex of session.exercises)
      merged.set(ex.exercise_id, [...(merged.get(ex.exercise_id) ?? []), ex]);
    for (const [exercise_id, parts] of merged) {
      const measured: number[] = [];
      for (const part of parts) {
        const groups = new Map<string, typeof part.sets>();
        for (const set of part.sets) {
          const key = set.side ?? "";
          groups.set(key, [...(groups.get(key) ?? []), set]);
        }
        for (const group of groups.values()) {
          const ordered = [...group].sort(
            (a, b) => a.set_number - b.set_number,
          );
          for (let i = 1; i < ordered.length; i += 1) {
            const rest_actual_s = restBetween(
              ordered[i - 1].ended_at_utc,
              ordered[i].started_at_utc,
            );
            rests.push({
              workout_id: session.workout_id,
              exercise_id,
              set_number: ordered[i].set_number,
              rest_actual_s,
            });
            if (rest_actual_s !== null) measured.push(rest_actual_s);
          }
        }
      }
      const planned =
        parts.find((p) => p.planned_rest_s !== null)?.planned_rest_s ?? null;
      const ratio =
        measured.length >= SHORT_RESTS_MIN_MEASURED &&
        planned !== null &&
        planned > 0
          ? round4(median(measured) / planned)
          : null;
      const entry = byExercise.get(exercise_id) ?? {
        role: parts[0].role,
        compound: parts[0].compound,
        ratios: [],
      };
      // The newest session decides what the exercise is.
      entry.role = parts[0].role;
      entry.compound = parts[0].compound;
      entry.ratios.push(ratio);
      byExercise.set(exercise_id, entry);
    }
  }
  const hinted = new Set(input.recently_hinted);
  const per_exercise: RestAdherence["per_exercise"] = [];
  for (const [exercise_id, entry] of byExercise) {
    const measuredRatios = entry.ratios.filter((r): r is number => r !== null);
    const last = measuredRatios.slice(-SHORT_RESTS_SESSIONS);
    const mean_ratio_last3 =
      last.length === SHORT_RESTS_SESSIONS
        ? round4(last.reduce((sum, r) => sum + r, 0) / last.length)
        : null;
    let finding: RestAdherence["per_exercise"][number]["finding"] = null;
    if (mean_ratio_last3 !== null && !hinted.has(exercise_id)) {
      const base =
        entry.compound && (entry.role === "main" || entry.role === "secondary");
      if (mean_ratio_last3 < SHORT_RESTS_RATIO)
        finding = base && !input.short_rests_by_choice ? "short_rests" : null;
      else if (mean_ratio_last3 > LONG_RESTS_RATIO) finding = "long_rests";
    }
    per_exercise.push({
      exercise_id,
      sessions_measured: measuredRatios.length,
      ratios: entry.ratios,
      mean_ratio_last3,
      finding,
    });
  }
  return { per_exercise, rests };
}
