/**
 * The week's training days as the setup counts them (Kevin, 09.12.2026).
 *
 * The user gives the days of the week in total (strength and running
 * together, mandatory), then per area the weekdays (or, with changing days,
 * only how many). A run on a strength weekday comes after the strength
 * session and takes no day of its own; every other run takes one of the
 * days. Mobility never counts: its sessions are short and light.
 *
 * Pure and shared: the card shows "3 von 4 Tagen vergeben" and blocks with
 * the same words the server refuses with, and the planner reads the same
 * split. Nothing here guesses: an unknown total is unknown.
 */
import {
  MAX_TRAINING_WEEKDAYS,
  NEEDS_REST_DAY_DE,
  type Weekday,
} from "./weekdays.js";

export interface DayBudgetInput {
  /** Training days per week in total (`training.days_per_week`). */
  readonly total: number | null | undefined;
  readonly strength: boolean;
  readonly running: boolean;
  /** Fixed strength weekdays (`training.training_days`); empty = none fixed. */
  readonly strengthDays?: readonly Weekday[];
  /** Strength days with changing weekdays (`training.strength_days_per_week`). */
  readonly strengthCount?: number | null;
  /** Fixed run weekdays (`training.run.weekdays`); empty = none fixed. */
  readonly runDays?: readonly Weekday[];
  /** Runs per week with changing weekdays (`training.run.runs_per_week`). */
  readonly runCount?: number | null;
}

export interface DayBudget {
  readonly total: number | null;
  /** Strength sessions per week. */
  readonly strengthSessions: number;
  /** Runs per week. */
  readonly runSessions: number;
  /** Runs on a day of their own. */
  readonly runsOwnDay: number;
  /** Runs after a strength session, on its day. */
  readonly runsWithStrength: number;
  /** Days with strength or running. */
  readonly daysUsed: number;
  /** Days of the total still free for training; null without a total. */
  readonly free: number | null;
  /** More days used than the total allows, or runs with no day left. */
  readonly over: boolean;
  /** No weekday left without strength or running. */
  readonly restDayMissing: boolean;
  /**
   * One area only, with fixed weekdays, and fewer of them than the total:
   * the plan would drop the rest in silence, so the user names them or
   * lowers the total (Kevin 09.12.2026: the total is a fixed answer).
   */
  readonly short: boolean;
  /** Why the answers do not fit, in plain German; null when they do. */
  readonly message_de: string | null;
}

const fixed = (days: readonly Weekday[] | undefined) =>
  days && days.length > 0 ? days : null;

/** "2 von 4 Tagen vergeben"; null without a total. */
export const dayBudgetLabel = (b: DayBudget): string | null =>
  b.total === null ? null : `${b.daysUsed} von ${b.total} Tagen vergeben`;

/**
 * The week in one line, as the plan will hold it: "3× Kraft, 1× Laufen, 3
 * Ruhetage". A run on a strength day is said, or the days do not add up.
 */
export function daySummary(b: DayBudget): string {
  const rest = 7 - b.daysUsed;
  const shared = b.runsWithStrength;
  const runs =
    shared === 0
      ? ""
      : shared === b.runSessions
        ? " (nach dem Krafttraining)"
        : ` (davon ${shared} nach dem Krafttraining)`;
  return [
    ...(b.strengthSessions ? [`${b.strengthSessions}× Kraft`] : []),
    ...(b.runSessions ? [`${b.runSessions}× Laufen${runs}`] : []),
    `${rest} ${rest === 1 ? "Ruhetag" : "Ruhetage"}`,
  ].join(", ");
}

/** Mobility never counts as a training day (Kevin, 09.12.2026). */
export const DAYS_BESIDES_DE =
  "Mobility und Morgenroutine kommen dazu und zählen nicht als Trainingstag.";

export function dayBudgetOf(input: DayBudgetInput): DayBudget {
  const total =
    typeof input.total === "number" && input.total > 0 ? input.total : null;
  const sDays = input.strength ? fixed(input.strengthDays) : null;
  const rDays = input.running ? fixed(input.runDays) : null;
  const strengthSessions = input.strength
    ? (sDays?.length ?? Math.max(0, input.strengthCount ?? 0))
    : 0;
  const runSessions = input.running
    ? (rDays?.length ?? Math.max(0, input.runCount ?? 0))
    : 0;

  let runsWithStrength: number;
  let runsOwnDay: number;
  if (sDays && rDays) {
    // Both fixed: a run on a strength weekday shares that day.
    runsWithStrength = rDays.filter((d) => sDays.includes(d)).length;
    runsOwnDay = runSessions - runsWithStrength;
  } else if (rDays && !input.strength) {
    runsWithStrength = 0;
    runsOwnDay = runSessions;
  } else {
    // Counts only (or one side fixed): runs take free days of the total
    // first; what does not fit comes after strength sessions.
    const room =
      total === null ? runSessions : Math.max(0, total - strengthSessions);
    runsOwnDay = Math.min(runSessions, room);
    runsWithStrength = runSessions - runsOwnDay;
  }
  const daysUsed = strengthSessions + runsOwnDay;
  // Runs after strength need a strength session each.
  const noHost = runsWithStrength > strengthSessions;
  const over = (total !== null && daysUsed > total) || noHost;
  const restDayMissing =
    daysUsed > MAX_TRAINING_WEEKDAYS ||
    (total !== null && total > MAX_TRAINING_WEEKDAYS);
  const short =
    total !== null &&
    input.strength !== input.running &&
    (sDays ?? rDays) !== null &&
    daysUsed < total;
  const message_de = restDayMissing
    ? NEEDS_REST_DAY_DE
    : over && total !== null && daysUsed > total
      ? `Du hast ${daysUsed} Trainingstage gewählt, aber ${total} ${total === 1 ? "Tag" : "Tage"} pro Woche angegeben. Nimm einen Tag heraus, ${input.strength && input.running ? "lege einen Lauf auf einen Krafttag " : ""}oder erhöhe die Tage pro Woche.`
      : noHost
        ? `Für ${runSessions} Läufe reichen deine ${total ?? daysUsed} Tage nicht. Wähle weniger Läufe oder mehr Tage pro Woche.`
        : short
          ? `Du hast ${daysUsed} von ${total} Tagen gewählt. Wähle noch ${total! - daysUsed} dazu oder stelle oben ${daysUsed} Tage ein.`
          : null;
  return {
    total,
    strengthSessions,
    runSessions,
    runsOwnDay,
    runsWithStrength,
    daysUsed,
    free: total === null ? null : Math.max(0, total - daysUsed),
    over,
    restDayMissing,
    short,
    message_de,
  };
}

/** True when the answers about the days keep the plan from being built. */
export const dayBudgetBlocks = (b: DayBudget): boolean =>
  b.over || b.restDayMissing || b.short;
