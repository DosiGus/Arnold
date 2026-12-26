import type { RunEnvironment, RunType } from "../../shared/run-contract.js";
import { compareDate, daysBetween } from "../period.js";
import {
  FIRST_CONTINUOUS_RUN_MIN,
  FIRST_CONTINUOUS_RUN_STEP_MAX,
  FIRST_CONTINUOUS_RUN_TARGET,
} from "../planner/constants.js";
import { decoupling, runFulfilment } from "./metrics/run.js";
import type { RunInput, RunSegmentInput } from "./metrics/types.js";
import { RUN_TYPE_RPE, type RunExperience } from "./catalog.js";
import {
  EASY_CHECK_TYPES,
  easyEffort,
  type EasyEffortRun,
} from "./easy-effort.js";
import { runLevelCeiling } from "./prescription.js";
import { runWalkStep, type RunWalkUnit } from "./run-walk-step.js";
import type { HrZoneSource } from "./zones.js";
import type { WeekHistoryRun } from "./week-context.js";

/**
 * Adaptation after runs (ARN-RUN, spec "Anpassung nach Läufen"): for one run
 * type the last two completed runs decide the next level — next level, hold
 * or one level back. Easy runs that were regularly too hard and a long run
 * with a heart-rate decoupling over 5 % stop a step up. The levels are those
 * of `prescription.ts` (`runLevelCeiling`). Unknown data never counts as
 * fulfilled: it holds the level. Run-walk levels step by `runWalkStep` (W6-09:
 * effort up to 5, repeat at 6, the question after pain the next day); easy runs
 * without a pulse count by their effort (`easyEffort`, R-F91-02). Pure: no I/O.
 */

/** Both runs at least this fulfilled (and effort as expected): next level. */
export const ADAPT_NEXT_FULFILMENT = 0.9;
/** Under this fulfilment (in both runs): one level back. */
export const ADAPT_BACK_FULFILMENT = 0.75;
/** Effort this many points over the expected one (in both runs): one level back. */
export const ADAPT_BACK_RPE_OVER = 2;
/** Long run: no extension with a decoupling over this percentage. */
export const LONG_DECOUPLING_MAX_PERCENT = 5;
/** Runs the decision looks at. */
export const ADAPT_RUNS = 2;

/**
 * A run of the history as the adaptation reads it. Segments come from the
 * watch; `planned_minutes` (from the stored prescription) lets a run without
 * segments count by its time. Heart-rate fields only with consent.
 */
export type AdaptationRun = WeekHistoryRun &
  Partial<
    Pick<
      RunInput,
      | "rpe"
      | "environment"
      | "distance_m"
      | "distance_source"
      | "splits_100m"
      | "hr_status"
      | "hr_zone_seconds"
      | "hr_samples"
      | "started_at_utc"
    >
  > & {
    readonly segments?: readonly RunSegmentInput[];
    readonly planned_minutes?: number | null;
  };

export type LevelDecisionKind = "next" | "hold" | "back";

export interface LevelDecision {
  readonly run_type: RunType;
  readonly previous_level: number;
  readonly level: number;
  readonly decision: LevelDecisionKind;
  /** Why, in German, for the card and for ChatGPT. */
  readonly reasons: readonly string[];
  readonly runs_considered: number;
  readonly easy_too_hard: boolean;
  readonly decoupling_percent: number | null;
  /** Beginners whose easy runs were too hard: walking breaks help. */
  readonly suggest_walk_breaks: boolean;
  /**
   * Run-walk: both units went well and only the answer to "Schmerz am Tag
   * danach?" is missing for the step up (Arnold asks; `pain_next_day`).
   */
  readonly ask_pain_next_day: boolean;
  /**
   * Run-walk: the last level went well (R-F96-06), from now on the unit is
   * an easy run without walking breaks (`firstContinuousMinutes`).
   */
  readonly runs_continuously: boolean;
}

export interface AdaptationInput {
  readonly run_type: RunType;
  /** Level of the session now (0 = standard start). */
  readonly level: number;
  readonly experience: RunExperience;
  readonly environment?: RunEnvironment;
  readonly has_paces?: boolean;
  /**
   * Answer to "Schmerz am Tag danach?" for the run-walk step (volatile, never
   * stored); null or absent = not asked, no step up.
   */
  readonly pain_next_day?: boolean | null;
  /** Source of the heart-rate zones; only changes the wording of a hint. */
  readonly zone_source?: HrZoneSource;
  /** The run history (any run types; the function picks what it needs). */
  readonly history: readonly AdaptationRun[];
}

const newestFirst = (a: AdaptationRun, b: AdaptationRun) => {
  const byDate = compareDate(b.workout_date_local, a.workout_date_local);
  if (byDate !== 0) return byDate;
  return (b.started_at_utc ?? "") < (a.started_at_utc ?? "") ? -1 : 1;
};

const completed = (runs: readonly AdaptationRun[]) =>
  runs.filter((run) => run.status === "completed");

/** Fulfilment of one run: from its segments, else its time against the plan. */
export function fulfilmentOf(run: AdaptationRun): number | null {
  if (run.segments && run.segments.length > 0) {
    const value = runFulfilment(run.segments).value;
    if (value !== null) return value;
  }
  if (
    run.planned_minutes !== null &&
    run.planned_minutes !== undefined &&
    run.planned_minutes > 0 &&
    run.timer_s !== null
  )
    return Math.min(1, run.timer_s / 60 / run.planned_minutes);
  return null;
}

/** Share of the zone time in zones 3–5; null without zone times. */
export function shareAboveZone2(run: AdaptationRun): number | null {
  const zones = run.hr_status === "recorded" ? run.hr_zone_seconds : null;
  if (!zones || zones.length !== 5) return null;
  const total = zones.reduce((sum, value) => sum + value, 0);
  if (total <= 0) return null;
  return (zones[2] + zones[3] + zones[4]) / total;
}

/** The adaptation's run as `easyEffort` reads it. */
const easyRunOf = (run: AdaptationRun): EasyEffortRun => ({
  workout_date_local: run.workout_date_local,
  run_type: run.run_type,
  rpe: run.rpe ?? null,
  hr_status:
    run.hr_status === "recorded"
      ? "recorded"
      : run.hr_status === undefined
        ? null
        : "none",
  share_above_cap: shareAboveZone2(run),
});

/**
 * Easy runs regularly too hard: with zone times each of the last two easy runs
 * spent more than 20 % of it above zone 2; without them (R-F91-02) the last
 * two easy runs one after the other felt hard (effort 5 or more).
 */
export function easyRunsTooHard(
  history: readonly AdaptationRun[],
  experience: RunExperience = "intermediate",
  zone_source: HrZoneSource = "profile",
): {
  readonly too_hard: boolean;
  readonly shares: readonly number[];
  readonly basis: "heart_rate" | "rpe" | "none";
  readonly message_de: string | null;
} {
  const result = easyEffort({
    history: completed(history)
      .filter((run) => EASY_CHECK_TYPES.includes(run.run_type))
      .sort(newestFirst)
      .map(easyRunOf),
    experience,
    zone_source,
  });
  return {
    too_hard: result.slow_down,
    shares: result.shares,
    basis: result.basis,
    message_de: result.slow_down ? result.message_de : null,
  };
}

/** Decoupling of a run in percent, when the metrics can compute it. */
export function decouplingPercent(run: AdaptationRun): number | null {
  if (
    run.hr_status !== "recorded" ||
    !run.splits_100m ||
    !run.hr_samples ||
    run.environment === undefined
  )
    return null;
  const value = decoupling({
    ...run,
    distance_m: run.distance_m ?? null,
    distance_source: run.distance_source ?? null,
  } as unknown as RunInput).value;
  return value === null ? null : value.percent;
}

/** The runs without walking breaks since the last run-walk unit, newest first. */
function continuousSince(history: readonly AdaptationRun[]) {
  const runs = completed(history).sort(newestFirst);
  const last = runs.findIndex((run) => run.run_type === "run_walk");
  return runs
    .slice(0, Math.max(0, last))
    .filter(
      (run) =>
        CONTINUOUS_AFTER_WALK.includes(run.run_type) &&
        run.timer_s !== null &&
        run.timer_s >= FIRST_CONTINUOUS_RUN_MIN[0] * 60,
    );
}
const CONTINUOUS_AFTER_WALK: readonly RunType[] = ["base", "long", "strides"];

/**
 * Minutes of the next runs after the last run-walk level (R-F96-06): the
 * first one 20 minutes without a break, then at most 3 minutes more for every
 * run done (two of them count a week) up to 30. Null from there on: then the
 * week's volume lengthens it like any easy run. Runs that felt hard keep the
 * length.
 */
export function firstContinuousMinutes(
  history: readonly AdaptationRun[],
  today: string,
): number | null {
  const runs = continuousSince(history);
  if (runs.length === 0) return FIRST_CONTINUOUS_RUN_MIN[1];
  const longest = Math.max(...runs.map((run) => run.timer_s! / 60));
  if (longest >= FIRST_CONTINUOUS_RUN_TARGET) return null;
  const expected = RUN_TYPE_RPE.base.expected!;
  const well = runs.filter(
    (run) =>
      daysBetween(run.workout_date_local, today) <= 7 &&
      (run.rpe ?? expected) < expected + ADAPT_BACK_RPE_OVER,
  ).length;
  return Math.min(
    FIRST_CONTINUOUS_RUN_TARGET,
    Math.max(FIRST_CONTINUOUS_RUN_MIN[1], Math.floor(longest)) +
      Math.min(ADAPT_RUNS, well) * FIRST_CONTINUOUS_RUN_STEP_MAX,
  );
}

export function adaptRunLevel(input: AdaptationInput): LevelDecision {
  const type = input.run_type;
  const previous = Math.max(0, Math.floor(input.level));
  const ceiling = runLevelCeiling(
    type,
    input.experience,
    input.environment ?? "outdoor",
    input.has_paces ?? false,
  );
  const runs = completed(input.history)
    .filter((run) => run.run_type === type)
    .sort(newestFirst)
    .slice(0, ADAPT_RUNS);
  const reasons: string[] = [];
  const decide = (
    decision: LevelDecisionKind,
    extra: Partial<LevelDecision> = {},
  ): LevelDecision => ({
    run_type: type,
    previous_level: previous,
    level:
      decision === "next"
        ? Math.min(previous + 1, ceiling)
        : decision === "back"
          ? Math.max(previous - 1, 0)
          : Math.min(previous, ceiling),
    decision,
    reasons,
    runs_considered: runs.length,
    easy_too_hard: false,
    decoupling_percent: null,
    suggest_walk_breaks: false,
    ask_pain_next_day: false,
    runs_continuously: false,
    ...extra,
  });

  const expected = RUN_TYPE_RPE[type].expected;
  if (ceiling === 0 || expected === null) {
    reasons.push("Diese Laufart wird nicht in Stufen gesteigert.");
    return decide("hold");
  }
  if (
    type === "run_walk" &&
    previous >= ceiling &&
    runs.length > 0 &&
    continuousSince(input.history).length > 0
  ) {
    reasons.push("Du läufst jetzt ohne Gehpausen durch.");
    return decide("hold", { runs_continuously: true });
  }
  if (runs.length < ADAPT_RUNS) {
    reasons.push(
      `Erst nach ${ADAPT_RUNS} Durchführungen passt Arnold die Stufe an (bisher ${runs.length}).`,
    );
    return decide("hold");
  }

  const rated = runs.map((run) => ({
    fulfilment: fulfilmentOf(run),
    over: run.rpe === null || run.rpe === undefined ? null : run.rpe - expected,
  }));
  // Run-walk steps by its own rule (W6-09); the others as before.
  const walk =
    type === "run_walk"
      ? runWalkStep({
          units: runs.map((run, i): RunWalkUnit => ({
            date_local: run.workout_date_local,
            level: previous,
            fulfilment: rated[i].fulfilment,
            rpe: run.rpe ?? null,
            parts_skipped:
              run.segments?.some(
                (s) => s.kind === "work" && s.status === "skipped",
              ) ?? false,
          })),
          current_level: previous,
          expected_rpe: expected,
          pain_next_day: input.pain_next_day ?? null,
          warning_sign: false, // R-F96-08 comes with W8-04
        })
      : null;
  const back = walk
    ? walk.decision === "back"
    : rated.every(
        (r) =>
          (r.over !== null && r.over >= ADAPT_BACK_RPE_OVER) ||
          (r.fulfilment !== null && r.fulfilment < ADAPT_BACK_FULFILMENT),
      );
  const next = walk
    ? walk.decision === "next" || walk.decision === "hold_unknown"
    : rated.every(
        (r) =>
          r.fulfilment !== null &&
          r.fulfilment >= ADAPT_NEXT_FULFILMENT &&
          r.over !== null &&
          r.over <= 0,
      );

  const easy = EASY_CHECK_TYPES.includes(type)
    ? easyRunsTooHard(input.history, input.experience, input.zone_source)
    : {
        too_hard: false,
        shares: [],
        basis: "none" as const,
        message_de: null,
      };
  const latestDecoupling = type === "long" ? decouplingPercent(runs[0]) : null;
  const extra: Partial<LevelDecision> = {
    easy_too_hard: easy.too_hard,
    decoupling_percent: latestDecoupling,
    suggest_walk_breaks: easy.too_hard && input.experience === "beginner",
  };

  if (back) {
    reasons.push(
      walk
        ? walk.message_de
        : "Die letzten zwei Läufe dieser Art waren deutlich zu schwer (Anstrengung zwei Punkte über der Erwartung oder unter 75 % erfüllt): eine Stufe zurück.",
    );
    return decide(previous === 0 ? "hold" : "back", extra);
  }

  const blockers: string[] = [];
  // Run-walk: effort 5 is allowed by its own rule (R-F96-03); a feeling alone
  // ("langsamer laufen", R-F91-02) is shown, but a pulse still blocks.
  const feelingOnly = walk !== null && easy.basis === "rpe";
  if (easy.too_hard && easy.message_de && !feelingOnly)
    blockers.push(easy.message_de);
  if (
    latestDecoupling !== null &&
    latestDecoupling > LONG_DECOUPLING_MAX_PERCENT
  )
    blockers.push(
      `Puls-Entkopplung im letzten langen Lauf ${latestDecoupling.toFixed(1)} % (über ${LONG_DECOUPLING_MAX_PERCENT} %): den langen Lauf noch nicht verlängern.`,
    );

  if (next && blockers.length === 0) {
    if (previous >= ceiling && walk?.decision === "next") {
      reasons.push(
        "Die letzte Lauf-Geh-Stufe ist zweimal gut geschafft: Jetzt läufst du ohne Gehpausen durch, zuerst kurz.",
      );
      return decide("hold", { ...extra, runs_continuously: true });
    }
    if (previous >= ceiling && !walk) {
      reasons.push("Zweimal gut erfüllt, aber die höchste Stufe ist erreicht.");
      return decide("hold", extra);
    }
    if (walk?.decision === "hold_unknown") {
      reasons.push(walk.message_de);
      if (feelingOnly && easy.message_de) reasons.push(easy.message_de);
      return decide("hold", { ...extra, ask_pain_next_day: true });
    }
    reasons.push(
      walk
        ? walk.message_de
        : "Zweimal mindestens 90 % erfüllt und die Anstrengung höchstens wie erwartet: nächste Stufe.",
    );
    if (feelingOnly && easy.message_de) reasons.push(easy.message_de);
    return decide("next", extra);
  }

  reasons.push(...blockers);
  if (walk && !next) {
    reasons.push(walk.message_de);
  } else if (!next) {
    if (rated.some((r) => r.fulfilment === null || r.over === null))
      reasons.push(
        "Erfüllung oder Anstrengung eines Laufs ist unbekannt: Stufe halten.",
      );
    else
      reasons.push(
        "Anstrengung über der Erwartung oder nur 75 bis 90 % erfüllt: Stufe halten.",
      );
  }
  return decide("hold", extra);
}
