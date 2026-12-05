import {
  RUN_WALK_STEP_RUN_S,
  RUN_WALK_STEP_WALK_S,
} from "../planner/constants.js";

/**
 * Step of the run-walk levels (W6-09, R-F96-03 to -05, R-F96-09). After two
 * units of the current level: both done to at least 90 %, effort at most 5,
 * nothing skipped and no pain the next day lead one level up (run +30 s,
 * walk −15 s). Effort 6 or a skipped part repeats the level; effort two over
 * the expectation or under 75 % in both units goes one level back. Without an
 * answer to "Schmerz am Tag danach?" there is no step up (`hold_unknown`). The
 * answer is a volatile argument, never stored. Pure: no I/O.
 */

export const RUN_WALK_NEXT_FULFILMENT = 0.9;
export const RUN_WALK_BACK_FULFILMENT = 0.75;
/** Effort at most this allows the step up. */
export const RUN_WALK_NEXT_RPE_MAX = 5;
/** Effort over the expectation by this much in both units: one level back. */
export const RUN_WALK_BACK_RPE_OVER = 2;
export const RUN_WALK_UNITS = 2;

export interface RunWalkUnit {
  readonly date_local: string;
  readonly level: number;
  readonly fulfilment: number | null;
  readonly rpe: number | null;
  readonly parts_skipped: boolean;
}

export interface RunWalkStepInput {
  /** Newest first; only units of the current level count. */
  readonly units: readonly RunWalkUnit[];
  readonly current_level: number;
  /** For run_walk: 4. */
  readonly expected_rpe: number;
  /** Answer to "Schmerz am Tag danach?"; null = not asked or not answered. */
  readonly pain_next_day: boolean | null;
  /** R-F96-08: a warning sign stops the run-walk progression (F100). */
  readonly warning_sign: boolean;
}

export interface RunWalkStepResult {
  readonly decision: "next" | "repeat" | "back" | "hold_unknown" | "stop";
  readonly next_level: number;
  /** With "next": run += RUN_WALK_STEP_RUN_S, walk -= RUN_WALK_STEP_WALK_S. */
  readonly delta: { run_s: number; walk_s: number } | null;
  readonly reason:
    | "two_units_fulfilled"
    | "rpe_6_or_parts_skipped"
    | "both_too_hard"
    | "pain_next_day"
    | "needs_two_units"
    | "pain_unknown"
    | "unit_unknown"
    | "warning_sign";
  /** No diagnosis. */
  readonly message_de: string;
}

export function runWalkStep(input: RunWalkStepInput): RunWalkStepResult {
  const level = Math.max(0, Math.floor(input.current_level));
  const result = (
    decision: RunWalkStepResult["decision"],
    reason: RunWalkStepResult["reason"],
    message_de: string,
  ): RunWalkStepResult => ({
    decision,
    next_level:
      decision === "next"
        ? level + 1
        : decision === "back"
          ? Math.max(0, level - 1)
          : level,
    delta:
      decision === "next"
        ? { run_s: RUN_WALK_STEP_RUN_S, walk_s: -RUN_WALK_STEP_WALK_S }
        : null,
    reason,
    message_de,
  });

  if (input.warning_sign)
    return result(
      "stop",
      "warning_sign",
      "Die Lauf-Geh-Stufen werden nicht weiter gesteigert.",
    );

  const units = input.units
    .filter((unit) => unit.level === level)
    .slice(0, RUN_WALK_UNITS);
  if (units.length < RUN_WALK_UNITS)
    return result(
      "repeat",
      "needs_two_units",
      `Erst nach ${RUN_WALK_UNITS} Einheiten dieser Stufe entscheidet Arnold über die nächste (bisher ${units.length}).`,
    );

  const bothTooHard = units.every(
    (unit) =>
      (unit.rpe !== null &&
        unit.rpe >= input.expected_rpe + RUN_WALK_BACK_RPE_OVER) ||
      (unit.fulfilment !== null && unit.fulfilment < RUN_WALK_BACK_FULFILMENT),
  );
  if (bothTooHard)
    return result(
      "back",
      "both_too_hard",
      "Beide Einheiten waren deutlich zu schwer (Anstrengung zwei Punkte über der Erwartung oder unter 75 % erfüllt): eine Stufe zurück.",
    );

  if (
    units.some(
      (unit) =>
        unit.parts_skipped ||
        (unit.rpe !== null && unit.rpe > RUN_WALK_NEXT_RPE_MAX),
    )
  )
    return result(
      "repeat",
      "rpe_6_or_parts_skipped",
      "Anstrengung 6 oder ein Teil ausgelassen: die Stufe noch einmal laufen.",
    );

  if (units.some((unit) => unit.fulfilment === null || unit.rpe === null))
    return result(
      "repeat",
      "unit_unknown",
      "Erfüllung oder Anstrengung einer Einheit ist unbekannt: Stufe halten.",
    );

  if (units.some((unit) => unit.fulfilment! < RUN_WALK_NEXT_FULFILMENT))
    return result(
      "repeat",
      "rpe_6_or_parts_skipped",
      "Nur 75 bis 90 % erfüllt: die Stufe noch einmal laufen.",
    );

  if (input.pain_next_day === null)
    return result(
      "hold_unknown",
      "pain_unknown",
      "Beide Einheiten gut geschafft. Vor dem Aufstieg fragt Arnold: Hattest du am Tag danach Schmerzen? Ohne Antwort bleibt die Stufe.",
    );
  if (input.pain_next_day)
    return result(
      "repeat",
      "pain_next_day",
      "Schmerzen am Tag danach: die Stufe bleibt, nicht steigern.",
    );
  return result(
    "next",
    "two_units_fulfilled",
    "Zweimal mindestens 90 % erfüllt, Anstrengung höchstens 5 und kein Schmerz am Tag danach: nächste Stufe (30 Sekunden mehr laufen, 15 weniger gehen).",
  );
}
