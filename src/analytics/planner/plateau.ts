/**
 * Plateau detection and the stages of the answer (ARN-WP, W6-07; Handbuch
 * 4.5a, F97, R-F97-01 to -08, R-F71-03, R-F85-06, K-D). Pure, no I/O, no
 * clock (`today_local` comes in).
 *
 * Stage 1 (stall -> weight -10 %) is only read from `progression.ts`. A
 * plateau needs the pre-check (adherence of the last 4 weeks, no "easy"
 * effort, at least 3 weeks in the plan, no re-entry) and the window of
 * `PLATEAU_WINDOW_WEEKS`: no new best result (weight x repetitions) in the
 * window, or the old best was not reached again within the window after a
 * reduction. Short rests are named only when `short_rests` is given. Every
 * finding is an offer, never a diagnosis; nothing here changes a plan.
 * A load that is unknown (`best` null) is unknown, not 0.
 */
import {
  PLATEAUS_FOR_REBUILD,
  PLATEAU_MIN_ADHERENCE,
  PLATEAU_WINDOW_WEEKS,
} from "./constants.js";
import { addDays, compareDate } from "../period.js";

/** Beginners get a hint about technique and start weight, not a swap (R-F97-07). */
export const PLATEAU_BEGINNER_WEEKS = 12;
/** Share of exercises judged strained that triggers stage 3 (R-F97-05). */
export const PLATEAU_FATIGUE_SHARE = 0.5;
/** An exercise needs this many weeks in the plan (R-F97-01). */
export const PLATEAU_MIN_WEEKS_IN_PLAN = 3;

type Decision = "increase" | "more_reps" | "top_reached" | "reduce";
type Reason = "all_sets_at_top" | "building_reps" | "missed_range" | "stalled";

export interface PlateauExerciseInput {
  exercise_id: string;
  weeks_in_plan: number;
  /** Newest first; best = weight x repetitions of the best set, null when the load is unknown. */
  sessions: Array<{
    date_local: string;
    best: number | null;
    effort: "easy" | "on_target" | "limit" | null;
    lighter: boolean;
  }>;
  /** End of the last reduction / lighter week, else null. */
  last_reduction_local: string | null;
  /** Stage 1 from progression.ts (read only). */
  verdict: {
    decision: Decision;
    reason: Reason;
    stalled_sessions: number;
  } | null;
  rest_finding: "short_rests" | "long_rests" | null;
  favourite: boolean;
  /** A variant of the same pattern (candidates.ts). */
  swap_candidate: string | null;
  rep_range: "6-8" | "10-15" | null;
}

export interface PlateauInput {
  today_local: string;
  planned_last_4_weeks: number;
  done_last_4_weeks: number;
  /** F71, from the plan-week state. */
  reentry_active: boolean;
  beginner: boolean;
  weeks_since_start: number;
  /** From strengthAdvice.lighter_week. */
  fatigue: { judged: number; strained: number };
  /** Stage 2: the group is below its upper limit (F19) and there was reserve. */
  volume_room: Record<string, boolean>;
  exercises: readonly PlateauExerciseInput[];
}

export interface PlateauFinding {
  exercise_id: string;
  stage: 1 | 2 | 3 | 4 | "technique_hint" | "pauses_first";
  kind:
    | "reduce_weight"
    | "add_set"
    | "lighter_week"
    | "swap_variant"
    | "change_rep_range"
    | "technique_hint"
    | "short_rests_note";
  /** Never a diagnosis, always an offer. */
  message_de: string;
}

export interface PlateauResult {
  eligible: boolean;
  blocked_by: "adherence_low" | "felt_easy" | "too_new" | "reentry" | null;
  findings: PlateauFinding[];
  /** Exercises in stage 4. */
  plateaus: string[];
  suggest_rebuild: boolean;
}

const SHORT_RESTS_NOTE =
  "Deine Pausen sind meist deutlich kürzer als geplant, das kann das Plateau erklären.";

const maxOf = (values: readonly (number | null)[]): number | null => {
  const known = values.filter((v): v is number => v !== null);
  return known.length ? Math.max(...known) : null;
};

/** Is this exercise at a plateau (R-F97-06)? Lighter sessions do not count. */
function atPlateau(ex: PlateauExerciseInput, today: string): boolean {
  if (ex.weeks_in_plan < PLATEAU_WINDOW_WEEKS) return false;
  const windowStart = addDays(today, -7 * PLATEAU_WINDOW_WEEKS);
  const sessions = ex.sessions.filter((s) => !s.lighter);
  if (ex.last_reduction_local !== null) {
    // After a reduction: within the window the old best must come back.
    const reduction = ex.last_reduction_local;
    if (compareDate(today, addDays(reduction, 7 * PLATEAU_WINDOW_WEEKS)) < 0)
      return false;
    const before = maxOf(
      sessions
        .filter((s) => compareDate(s.date_local, reduction) <= 0)
        .map((s) => s.best),
    );
    const since = sessions.filter(
      (s) => compareDate(s.date_local, reduction) > 0,
    );
    const after = maxOf(since.map((s) => s.best));
    return (
      before !== null && after !== null && since.length >= 2 && after < before
    );
  }
  const inWindow = sessions.filter(
    (s) => compareDate(s.date_local, windowStart) >= 0,
  );
  const older = maxOf(
    sessions
      .filter((s) => compareDate(s.date_local, windowStart) < 0)
      .map((s) => s.best),
  );
  const recent = maxOf(inWindow.map((s) => s.best));
  return (
    older !== null &&
    recent !== null &&
    inWindow.filter((s) => s.best !== null).length >= 2 &&
    recent <= older
  );
}

export function detectPlateaus(input: PlateauInput): PlateauResult {
  const none = (blocked_by: PlateauResult["blocked_by"]): PlateauResult => ({
    eligible: false,
    blocked_by,
    findings: [],
    plateaus: [],
    suggest_rebuild: false,
  });
  if (input.reentry_active) return none("reentry");
  if (
    input.planned_last_4_weeks <= 0 ||
    input.done_last_4_weeks / input.planned_last_4_weeks < PLATEAU_MIN_ADHERENCE
  )
    return none("adherence_low");

  const excluded = (ex: PlateauExerciseInput) =>
    ex.weeks_in_plan < PLATEAU_MIN_WEEKS_IN_PLAN
      ? ("too_new" as const)
      : ex.sessions[0]?.effort === "easy"
        ? ("felt_easy" as const)
        : null;
  const candidates = input.exercises.filter((ex) => excluded(ex) === null);
  if (input.exercises.length > 0 && candidates.length === 0) {
    const reasons = new Set(input.exercises.map(excluded));
    return none(reasons.size === 1 ? [...reasons][0] : "too_new");
  }

  const findings: PlateauFinding[] = [];
  const plateaus: string[] = [];
  const stalledIds: string[] = [];
  for (const ex of candidates) {
    const plateau = atPlateau(ex, input.today_local);
    const stalled = ex.verdict?.reason === "stalled";
    if (plateau) {
      if (ex.rest_finding === "short_rests") {
        // Pauses first (R-F97-02): the swap only follows if this does not help.
        findings.push({
          exercise_id: ex.exercise_id,
          stage: "pauses_first",
          kind: "short_rests_note",
          message_de: SHORT_RESTS_NOTE,
        });
      } else if (
        input.beginner &&
        input.weeks_since_start < PLATEAU_BEGINNER_WEEKS
      ) {
        findings.push({
          exercise_id: ex.exercise_id,
          stage: "technique_hint",
          kind: "technique_hint",
          message_de:
            "Es geht gerade nicht voran. Sollen wir zuerst Technik und Startgewicht anschauen?",
        });
      } else if (!ex.favourite && ex.swap_candidate !== null) {
        plateaus.push(ex.exercise_id);
        findings.push({
          exercise_id: ex.exercise_id,
          stage: 4,
          kind: "swap_variant",
          message_de:
            "Seit einigen Wochen gibt es hier kein neues Bestes. Möchtest du eine Variante derselben Übung ausprobieren?",
        });
      } else if (ex.rep_range !== null) {
        plateaus.push(ex.exercise_id);
        findings.push({
          exercise_id: ex.exercise_id,
          stage: 4,
          kind: "change_rep_range",
          message_de:
            ex.rep_range === "6-8"
              ? "Seit einigen Wochen gibt es hier kein neues Bestes. Möchtest du den Wiederholungsbereich auf 10 bis 12 ändern?"
              : "Seit einigen Wochen gibt es hier kein neues Bestes. Möchtest du den Wiederholungsbereich auf 6 bis 8 ändern?",
        });
      }
      continue;
    }
    if (!stalled && ex.verdict?.decision !== "reduce") continue;
    stalledIds.push(ex.exercise_id);
    if (ex.verdict?.decision === "reduce")
      findings.push({
        exercise_id: ex.exercise_id,
        stage: 1,
        kind: "reduce_weight",
        message_de:
          "Hier stockt es seit einigen Einheiten. Möchtest du etwa 10 Prozent weniger Gewicht nehmen und neu aufbauen?",
      });
    if (input.volume_room[ex.exercise_id])
      findings.push({
        exercise_id: ex.exercise_id,
        stage: 2,
        kind: "add_set",
        message_de:
          "Für diese Muskelgruppe ist noch Platz im Wochenvolumen. Möchtest du einen Satz mehr probieren?",
      });
  }
  if (
    stalledIds.length > 0 &&
    input.fatigue.judged > 0 &&
    input.fatigue.strained / input.fatigue.judged >= PLATEAU_FATIGUE_SHARE
  )
    findings.push({
      exercise_id: stalledIds[0],
      stage: 3,
      kind: "lighter_week",
      message_de:
        "Viele Übungen fühlen sich gerade schwer an. Möchtest du eine leichtere Woche einlegen?",
    });

  return {
    eligible: true,
    blocked_by: null,
    findings,
    plateaus,
    suggest_rebuild: plateaus.length >= PLATEAUS_FOR_REBUILD,
  };
}
