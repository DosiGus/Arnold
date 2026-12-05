/**
 * Warning signs of overload (ARN-WP, W6-10; Handbuch 4.5a, F69, R-F69-01 to
 * -04, -06, -07, R-F86-06). Pure, deterministic, no I/O, no clock: "today"
 * comes from the input, calendar days are `YYYY-MM-DD` strings.
 *
 * L1 fatigue in the strength history (the verdict of `strengthAdvice`), L2 the
 * efficiency of easy runs (pace per heart beat) over three weeks, L3 the
 * watch days (HRV status) and L4 missed planned units. Nothing here changes a
 * plan: the result is an offer or a note, and the user says yes first. It is
 * no diagnosis. What is unknown stays unknown: no consent or too few runs
 * gives no signal, never a guessed one. The load ratio triggers nothing alone
 * (R-F69-06), external load only shows through L3 and the self report (-07).
 */
import { addDays, daysBetween } from "../period.js";
import {
  LIGHTER_PAUSE_DAYS,
  OVERLOAD_L2_EFFICIENCY_DROP,
  OVERLOAD_L2_MIN_RUNS,
  OVERLOAD_L3_DAYS,
  OVERLOAD_L4_MISSED,
} from "./constants.js";
import type { ReadinessDay } from "./types.js";

/** Days of one efficiency window (R-F69: 21 days against the 21 before). */
export const OVERLOAD_L2_WINDOW_DAYS = 21;
/** A note is shown again after this many days (R-F69-03). */
export const OVERLOAD_NOTE_RECHECK_DAYS = 7;
/** A repeat within this many days of a lighter week gets the check-up advice (R-F69-04). */
export const OVERLOAD_CHECK_UP_DAYS = LIGHTER_PAUSE_DAYS;

/** The sentence of R-F69-04, word for word. */
export const CHECK_UP_MESSAGE_DE =
  "Das hält jetzt länger an. Lass das bitte ärztlich abklären, bevor wir wieder steigern.";

/** An easy run with a heart rate; `efficiency` null = cannot be judged. */
export interface OverloadRun {
  date_local: string;
  efficiency: number | null;
}

/** Pace per heart beat in metres per minute and bpm; null when a value is missing. */
export function runEfficiency(run: {
  distance_m: number | null;
  timer_s: number | null;
  hr_avg_bpm: number | null;
}): number | null {
  const { distance_m, timer_s, hr_avg_bpm } = run;
  if (
    distance_m === null ||
    timer_s === null ||
    hr_avg_bpm === null ||
    distance_m <= 0 ||
    timer_s <= 0 ||
    hr_avg_bpm <= 0
  )
    return null;
  return distance_m / (timer_s / 60) / hr_avg_bpm;
}

export interface OverloadInput {
  today_local: string;
  /** L1: `strengthAdvice(...).lighter_week.suggested`. */
  l1: boolean;
  /** The user said "tired for a long time" (R-F69-01); false = not said or not asked. */
  self_tired: boolean;
  /** Easy runs with a recorded heart rate, any order. */
  runs: readonly OverloadRun[];
  /** Watch days; null = no consent or no data (then no L3). */
  days: readonly ReadinessDay[] | null;
  /** Missed or abandoned planned units in the last 14 days; null = unknown. */
  missed_in_14: number | null;
  /** The newest lighter week the user has (confirmed or still a draft). */
  lighter_week: { end_local: string; confirmed: boolean } | null;
  /** The day a note was last shown; null = never or unknown. */
  last_note_local: string | null;
}

export type OverloadOffer = "lighter_week" | "note" | "check_up";

export interface OverloadResult {
  l1: boolean;
  l2: boolean;
  l3: boolean;
  l4: boolean;
  offer: OverloadOffer | null;
  /** Content of a lighter week: strength (A1/A2) or overload (A3). */
  variant: "strength" | "overload" | null;
  message_de: string | null;
}

const mean = (xs: readonly number[]): number =>
  xs.reduce((a, b) => a + b, 0) / xs.length;

/** L2: easy runs >= 3 % less efficient than in the 21 days before, >= 3 runs in each window. */
function efficiencyDrop(runs: readonly OverloadRun[], today: string): boolean {
  const recentFrom = addDays(today, -(OVERLOAD_L2_WINDOW_DAYS - 1));
  const beforeFrom = addDays(recentFrom, -OVERLOAD_L2_WINDOW_DAYS);
  const known = runs.flatMap((r) =>
    r.efficiency === null || !(r.efficiency > 0) ? [] : [r],
  );
  const recent = known.filter(
    (r) => r.date_local >= recentFrom && r.date_local <= today,
  );
  const before = known.filter(
    (r) => r.date_local >= beforeFrom && r.date_local < recentFrom,
  );
  if (
    recent.length < OVERLOAD_L2_MIN_RUNS ||
    before.length < OVERLOAD_L2_MIN_RUNS
  )
    return false;
  const was = mean(before.map((r) => r.efficiency!));
  const now = mean(recent.map((r) => r.efficiency!));
  return (was - now) / was >= OVERLOAD_L2_EFFICIENCY_DROP - 1e-9;
}

/** L3: on at least 10 of the last 14 days the HRV status is unbalanced, low or poor. */
function strainedDays(
  days: readonly ReadinessDay[] | null,
  today: string,
): boolean {
  if (days === null) return false;
  const from = addDays(today, -(OVERLOAD_L3_DAYS.of_days - 1));
  const seen = new Set<string>();
  let bad = 0;
  for (const d of days) {
    if (d.local_date < from || d.local_date > today || seen.has(d.local_date))
      continue;
    seen.add(d.local_date);
    if (
      d.hrv_status === "unbalanced" ||
      d.hrv_status === "low" ||
      d.hrv_status === "poor"
    )
      bad += 1;
  }
  return bad >= OVERLOAD_L3_DAYS.days;
}

const none: Pick<OverloadResult, "offer" | "variant" | "message_de"> = {
  offer: null,
  variant: null,
  message_de: null,
};

/**
 * The signals and the one thing to say (R-F69-01 to -04). Order: the advice
 * to see a doctor first, then a lighter week, then a note. A lighter week
 * that is open, or one that ended less than 28 days ago, blocks a new offer
 * of a lighter week (R-F69-06); only the check-up advice goes through.
 */
export function overloadSignals(input: OverloadInput): OverloadResult {
  const today = input.today_local;
  const l1 = input.l1;
  const l2 = efficiencyDrop(input.runs, today);
  const l3 = strainedDays(input.days, today);
  const l4 =
    input.missed_in_14 !== null &&
    input.missed_in_14 >= OVERLOAD_L4_MISSED.missed;
  const signals = { l1, l2, l3, l4 };

  const lw = input.lighter_week;
  if (lw !== null && lw.end_local >= today) return { ...signals, ...none };

  const fatigue = l1 || input.self_tired;
  const sinceEnd =
    lw !== null && lw.confirmed ? daysBetween(lw.end_local, today) : null;
  if (
    sinceEnd !== null &&
    sinceEnd >= 1 &&
    sinceEnd <= OVERLOAD_CHECK_UP_DAYS &&
    (fatigue || l2) &&
    l3
  )
    return {
      ...signals,
      offer: "check_up",
      variant: null,
      message_de: CHECK_UP_MESSAGE_DE,
    };

  const paused = sinceEnd !== null && sinceEnd <= LIGHTER_PAUSE_DAYS;
  if (fatigue && !paused)
    return {
      ...signals,
      offer: "lighter_week",
      variant: "strength",
      message_de:
        "Mehrere Übungen laufen zuletzt schwer, oder du fühlst dich schon länger müde. Möchtest du eine leichtere Woche, mit weniger Sätzen und mehr Reserve?",
    };
  if (l2 && (l3 || l4) && !paused)
    return {
      ...signals,
      offer: "lighter_week",
      variant: "overload",
      message_de:
        "Deine lockeren Läufe fallen bei gleichem Puls etwas langsamer aus, und dazu kommt mehr Belastung oder Ausfall. Möchtest du eine leichtere Woche mit kürzeren Läufen und ohne harte Einheit?",
    };
  if (l2 || l3 || l4) {
    if (
      input.last_note_local !== null &&
      daysBetween(input.last_note_local, today) < OVERLOAD_NOTE_RECHECK_DAYS
    )
      return { ...signals, ...none };
    const what = l2
      ? "Deine lockeren Läufe fallen bei gleichem Puls etwas langsamer aus."
      : l3
        ? "Deine Uhr zeigt seit gut einer Woche eine erhöhte Belastung."
        : "Du hast in den letzten zwei Wochen mehrere Einheiten verpasst.";
    return {
      ...signals,
      offer: "note",
      variant: null,
      message_de: `${what} Ich ändere nichts am Plan, behalte es aber im Blick und schaue in einer Woche wieder darauf.`,
    };
  }
  return { ...signals, ...none };
}
