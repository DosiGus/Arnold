/**
 * Review cadence: conversation, exercise swap and rebuild offers (ARN-WP,
 * W6-07; Handbuch 4.5a, F42/F85, D-031, R-F85-01 to -03 and -07, R-F87-05,
 * R-F102-04). Pure, no I/O, no clock (`today_local` comes in); calendar days
 * only as `YYYY-MM-DD` of the record's time zone, never a UTC calculation.
 *
 * The weeks since the plan began are `floor(calendar days / 7)`; the offer is
 * due exactly on day 42 / 56 / 84 (beginners 28 / 84 for conversation and
 * exercise swap). Of the three timed offers only the one with the latest
 * reached threshold is made, so nobody is asked three times at once. A
 * declined offer pauses its kind for `DECLINED_OFFER_PAUSE_WEEKS`; a new plan
 * is possible on request at any time (R-F85-07). Everything is an offer.
 *
 * Offers live in cycles of the pause length from their due day, so the
 * decline receipts (`offer-declined:<offer_id>`, which carry no date) can say
 * when an offer was last declined: the id names the cycle. Its form
 * `<date>:<key>:<swap|lighter|move>` is the one `decline_training_offer`
 * already accepts (W6-04b); a cadence offer is a "later" question (`move`).
 */
import {
  DECLINED_OFFER_PAUSE_WEEKS,
  EXERCISE_REFRESH_WEEKS,
  PLAN_REBUILD_WEEKS,
  PLAN_REVIEW_WEEKS,
} from "./constants.js";
import { addDays, compareDate, daysBetween, weekStart } from "../period.js";

/** Largest gap between the declared and the real sessions per week that is not "clear" (R-F87-05). */
export const DECLARED_MISMATCH_MIN_GAP = 2;
/** Weeks of real data for R-F87-05. */
export const DECLARED_MISMATCH_WEEKS = 4;

/**
 * Days with training in each full calendar week (Monday to Sunday) since
 * `since_local`, newest first, at most `DECLARED_MISMATCH_WEEKS`. The running
 * week and a week that began before `since_local` are not full and do not
 * count, so a new plan has no figures yet instead of weeks of nothing.
 */
export function fullWeekTrainingDays(
  dates: readonly string[],
  since_local: string,
  today_local: string,
): number[] {
  const out: number[] = [];
  const days = new Set(dates);
  for (let i = 1; i <= DECLARED_MISMATCH_WEEKS; i += 1) {
    const monday = addDays(weekStart(today_local), -7 * i);
    if (compareDate(monday, since_local) < 0) break;
    const sunday = addDays(monday, 6);
    out.push(
      [...days].filter(
        (d) => compareDate(d, monday) >= 0 && compareDate(d, sunday) <= 0,
      ).length,
    );
  }
  return out;
}

export type CadenceOfferKind =
  "plan_review" | "exercise_refresh" | "plan_rebuild" | "declared_mismatch";

export interface CadenceInput {
  today_local: string;
  /** Local calendar day the plan was activated (time zone of the record). */
  plan_activated_local: string;
  beginner: boolean;
  /** F102-04. */
  beginner_limits_ended: boolean;
  suggest_rebuild_from_plateaus: boolean;
  /** R-F87-05, last 4 weeks. */
  declared_vs_actual: {
    declared_per_week: number;
    actual_per_week: number[];
    /**
     * Local day this declaration has applied since: the start of the plan
     * family, which small changes (a new version) keep. Its offer cycles count
     * from here, so a decline stays known. Absent: the activation day.
     */
    since_local?: string;
  } | null;
  /** From the receipts of `decline_training_offer`. */
  offers: Array<{
    kind: CadenceOfferKind;
    offered_local: string | null;
    declined_local: string | null;
  }>;
}

export interface CadenceOffer {
  kind: CadenceOfferKind;
  offer_id: string;
  weeks_since: number;
  message_de: string;
}

const PAUSE_DAYS = DECLINED_OFFER_PAUSE_WEEKS * 7;

/** Day (since activation) on which the timed offer of this kind is due. */
export function cadenceDueDays(
  kind: CadenceOfferKind,
  beginner: boolean,
): number {
  const key = beginner ? "beginner" : "default";
  switch (kind) {
    case "plan_review":
      return 7 * PLAN_REVIEW_WEEKS[key];
    case "exercise_refresh":
      return 7 * EXERCISE_REFRESH_WEEKS[key];
    case "plan_rebuild":
      return 7 * PLAN_REBUILD_WEEKS;
    case "declared_mismatch":
      return 0;
  }
}

/**
 * The cycles of an offer up to today, oldest first: the offer ids a decline
 * receipt could carry. A cycle starts on the due day and then every pause
 * length later; an event-driven offer (rebuild from plateaus, data against
 * declaration) counts from the activation day.
 */
export function cadenceCycles(
  kind: CadenceOfferKind,
  plan_activated_local: string,
  today_local: string,
  dueDays: number,
): Array<{ offer_id: string; cycle_start_local: string }> {
  const origin = addDays(plan_activated_local, dueDays);
  const days = daysBetween(origin, today_local);
  if (days < 0) return [];
  const count = Math.floor(days / PAUSE_DAYS) + 1;
  return Array.from({ length: count }, (_, k) => {
    const start = addDays(origin, k * PAUSE_DAYS);
    return {
      offer_id: `${start}:cadence-${kind}:move`,
      cycle_start_local: start,
    };
  });
}

/** Last day of a cycle: the latest day a decline of that cycle's offer can have happened. */
export const cycleEndLocal = (cycle_start_local: string) =>
  addDays(cycle_start_local, PAUSE_DAYS - 1);

const MESSAGES: Record<CadenceOfferKind, (weeks: number) => string> = {
  plan_review: (w) =>
    `Du trainierst seit etwa ${w} Wochen nach diesem Plan. Möchtest du kurz besprechen, wie es läuft und ob etwas angepasst werden soll?`,
  exercise_refresh: (w) =>
    `Nach etwa ${w} Wochen tut etwas Abwechslung gut. Möchtest du ein paar Übungen gegen Varianten tauschen?`,
  plan_rebuild: (w) =>
    `Der Plan läuft seit etwa ${w} Wochen. Möchtest du einen neuen Plan aufbauen lassen?`,
  declared_mismatch: () =>
    "Du trainierst in letzter Zeit deutlich anders, als du angegeben hast. Möchtest du den Plan daran anpassen?",
};

function pausedUntil(
  input: CadenceInput,
  kind: CadenceOfferKind,
): string | null {
  const declined = input.offers
    .filter((o) => o.kind === kind && o.declined_local !== null)
    .map((o) => addDays(o.declined_local as string, PAUSE_DAYS))
    .sort();
  return declined.length ? declined[declined.length - 1] : null;
}

/**
 * Which offers are on the table today, before any decline: kind, the day the
 * count starts (`from_local`) and the day since then their cycles count from.
 * The server asks the decline receipts for exactly these cycles.
 */
export function cadencePlan(
  input: Omit<CadenceInput, "offers">,
): Array<{ kind: CadenceOfferKind; dueDays: number; from_local: string }> {
  const sinceDays = daysBetween(input.plan_activated_local, input.today_local);
  if (sinceDays < 0) return [];
  const from_local = input.plan_activated_local;
  const out: ReturnType<typeof cadencePlan> = [];
  const rebuildDue = cadenceDueDays("plan_rebuild", input.beginner);
  if (input.suggest_rebuild_from_plateaus || input.beginner_limits_ended) {
    out.push({
      kind: "plan_rebuild",
      dueDays: sinceDays >= rebuildDue ? rebuildDue : 0,
      from_local,
    });
  } else {
    // The latest reached threshold wins; the rebuild comes first on a tie.
    const timed = (["plan_rebuild", "exercise_refresh", "plan_review"] as const)
      .filter((kind) => sinceDays >= cadenceDueDays(kind, input.beginner))
      .sort(
        (a, b) =>
          cadenceDueDays(b, input.beginner) - cadenceDueDays(a, input.beginner),
      )[0];
    if (timed)
      out.push({
        kind: timed,
        dueDays: cadenceDueDays(timed, input.beginner),
        from_local,
      });
  }
  const d = input.declared_vs_actual;
  if (
    d &&
    d.actual_per_week.length >= DECLARED_MISMATCH_WEEKS &&
    (d.actual_per_week.every(
      (n) => n <= d.declared_per_week - DECLARED_MISMATCH_MIN_GAP,
    ) ||
      d.actual_per_week.every(
        (n) => n >= d.declared_per_week + DECLARED_MISMATCH_MIN_GAP,
      ))
  )
    out.push({
      kind: "declared_mismatch",
      dueDays: 0,
      from_local: d.since_local ?? from_local,
    });
  return out;
}

export function cadenceOffers(input: CadenceInput): CadenceOffer[] {
  const weeks_since = Math.floor(
    Math.max(0, daysBetween(input.plan_activated_local, input.today_local)) / 7,
  );
  const out: CadenceOffer[] = [];
  for (const { kind, dueDays, from_local } of cadencePlan(input)) {
    const cycles = cadenceCycles(kind, from_local, input.today_local, dueDays);
    const current = cycles[cycles.length - 1];
    if (!current) continue;
    const until = pausedUntil(input, kind);
    if (until !== null && input.today_local < until) continue;
    out.push({
      kind,
      offer_id: current.offer_id,
      weeks_since,
      message_de: MESSAGES[kind](weeks_since),
    });
  }
  return out;
}
