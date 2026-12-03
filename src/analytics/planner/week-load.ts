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
 * `weekLoad` follows in W6-03 in this file.
 */
import { RUN_TYPES, type RunType } from "../../shared/run-contract.js";
import {
  SESSION_RPE_PLANNED,
  STRENGTH_LOAD_NO_DETAIL_SHARE,
  STRENGTH_LOAD_REST_WEIGHT,
} from "./constants.js";
import { intensityClassOf } from "./run-classes.js";
import type { LegLoadLevel, SessionTimeEstimate } from "./types.js";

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
