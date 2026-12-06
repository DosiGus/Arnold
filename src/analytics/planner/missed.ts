/**
 * A missed unit moves to a free day up to Sunday, or falls away (ARN-WP,
 * W6-10; Handbuch 4.5a, R-F86-01 to -04). Pure, no clock: "today" comes from
 * the input, days are `YYYY-MM-DD`.
 *
 * Units keep their weekday; only the missed one moves, never into next week
 * (R-F86-04) and never onto a day that already has a unit (R-F86-03: no
 * merging). A day is free when no other unit sits on it, it is a weekday the
 * user trains on, and the spacing table (`spacing.ts`, F10, F50, F51) has no
 * forbidden or overridable finding against any other unit of the week. Several
 * missed units: main goal first, then long run, hard run, strength with the
 * muscle group that otherwise appears once, other strength, cardio, easy run
 * (R-F86-02). The result is an offer; the plan changes only after a yes.
 */
import { addDays, compareDate, weekStart } from "../period.js";
import {
  DEFAULT_SPACING_CONTEXT,
  isForbiddenForPlanner,
  pairRules,
  type SpacingContext,
  type SpacingEntry,
} from "./spacing.js";

export type MissedKind =
  "long_run" | "hard_run" | "strength" | "cardio" | "easy_run";

export interface MissedUnit {
  /** The key the caller knows the unit by (session id or run slot id). */
  id: string;
  /** The day it was planned for. */
  date_local: string;
  kind: MissedKind;
  /** Spacing entry of the unit; null = no spacing rule applies (cardio, unknown). */
  entry: SpacingEntry | null;
  /** The unit serves the main goal (R-F86-02). */
  main_goal: boolean;
  /** Strength: its muscle group otherwise appears only once this week. */
  scarce_group?: boolean;
}

/** Another unit of the week (planned or done) that stays where it is. */
export interface PlacedUnit {
  date_local: string;
  entry: SpacingEntry | null;
}

export interface MissedInput {
  today_local: string;
  missed: readonly MissedUnit[];
  /** Every other unit this week, planned or done. */
  placed: readonly PlacedUnit[];
  /** ISO weekdays (1 = Monday) the user trains on; null = any. */
  weekdays_allowed: readonly number[] | null;
  ctx?: SpacingContext;
}

export type MissedReason =
  "moved" | "no_free_day" | "nothing_missed" | "before_this_week";

export interface MissedMove {
  unit_id: string;
  move_to_local: string | null;
  reason: Exclude<MissedReason, "nothing_missed">;
}

export interface MissedResult {
  /** The unit of highest priority, null when nothing is missed. */
  unit_id: string | null;
  /** Where it can go; null = it falls away this week. */
  move_to_local: string | null;
  reason: MissedReason;
  /** The answer for every missed unit, in priority order. */
  moves: MissedMove[];
}

const KIND_RANK: Readonly<Record<MissedKind, number>> = {
  long_run: 0,
  hard_run: 1,
  strength: 2,
  cardio: 3,
  easy_run: 4,
};

const rankOf = (u: MissedUnit): number =>
  u.kind === "strength" && u.scarce_group !== true
    ? KIND_RANK.strength + 0.5
    : KIND_RANK[u.kind];

/** Priority order of R-F86-02. */
export function missedPriority(units: readonly MissedUnit[]): MissedUnit[] {
  return [...units].sort(
    (a, b) =>
      Number(b.main_goal) - Number(a.main_goal) ||
      rankOf(a) - rankOf(b) ||
      compareDate(a.date_local, b.date_local) ||
      (a.id < b.id ? -1 : a.id > b.id ? 1 : 0),
  );
}

const isoWeekday = (date: string): number => {
  const d = new Date(`${date}T00:00:00Z`).getUTCDay();
  return d === 0 ? 7 : d;
};

/** The spacing table has no forbidden or overridable finding for these two days. */
function holds(
  a: { date_local: string; entry: SpacingEntry | null },
  b: { date_local: string; entry: SpacingEntry | null },
  ctx: SpacingContext,
): boolean {
  if (a.entry === null || b.entry === null) return true;
  const [first, second] =
    compareDate(a.date_local, b.date_local) <= 0 ? [a, b] : [b, a];
  const gap = Math.round(
    (Date.parse(`${second.date_local}T00:00:00Z`) -
      Date.parse(`${first.date_local}T00:00:00Z`)) /
      86_400_000,
  );
  return pairRules(
    { first: first.entry!, second: second.entry!, gap },
    ctx,
  ).every(
    (row) =>
      !isForbiddenForPlanner(row) && (row.rule_class ?? "hint") === "hint",
  );
}

export function rescheduleMissed(input: MissedInput): MissedResult {
  const ctx = input.ctx ?? DEFAULT_SPACING_CONTEXT;
  const monday = weekStart(input.today_local);
  const sunday = addDays(monday, 6);
  const ordered = missedPriority(input.missed);
  if (ordered.length === 0)
    return {
      unit_id: null,
      move_to_local: null,
      reason: "nothing_missed",
      moves: [],
    };

  const taken: PlacedUnit[] = [...input.placed];
  const moves: MissedMove[] = [];
  for (const unit of ordered) {
    if (compareDate(unit.date_local, monday) < 0) {
      moves.push({
        unit_id: unit.id,
        move_to_local: null,
        reason: "before_this_week",
      });
      continue;
    }
    let target: string | null = null;
    for (
      let day = input.today_local;
      compareDate(day, sunday) <= 0 && target === null;
      day = addDays(day, 1)
    ) {
      if (taken.some((p) => p.date_local === day)) continue;
      if (
        input.weekdays_allowed !== null &&
        !input.weekdays_allowed.includes(isoWeekday(day))
      )
        continue;
      const candidate = { date_local: day, entry: unit.entry };
      if (taken.every((p) => holds(candidate, p, ctx))) target = day;
    }
    if (target !== null) taken.push({ date_local: target, entry: unit.entry });
    moves.push({
      unit_id: unit.id,
      move_to_local: target,
      reason: target === null ? "no_free_day" : "moved",
    });
  }
  const first = moves[0];
  return {
    unit_id: first.unit_id,
    move_to_local: first.move_to_local,
    reason: first.reason,
    moves,
  };
}
