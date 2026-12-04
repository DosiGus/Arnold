/**
 * Watch offers (ARN-WP, W6-04a; Handbuch 4.5, 5.4 4.8, F66 to F69, O6, AB-44,
 * U-b-9, U-b-10, U-b-11). Pure, deterministic, no I/O, no clock: "today" comes
 * from the input, calendar days are counted on the `YYYY-MM-DD` strings.
 *
 * `readinessSignals` turns the watch days into the signal groups heart, sleep
 * and self report plus `baseline_ready`. `readinessOffers` turns them into at
 * most one offer per day and two per week. The heart group is mandatory (O6):
 * sleep or the self report alone never gives an offer, and neither does the
 * self report with sleep. An offer is never a change; the user says yes first.
 *
 * Only tier A values are read (`hrv_status`, `hrv_last_night_ms`,
 * `resting_hr_bpm`, `sleep_seconds`); `ReadinessDay` has no tier B or C field,
 * so they cannot reach this file. Unknown stays unknown (`null`), never 0.
 * A light unit and mobility never change because of watch values (R-F67-06):
 * only a hard unit (heavy strength, hard or long run, hard cardio) gets an offer.
 */
import {
  READINESS_LIGHTER_RIR_ADD,
  READINESS_LIGHTER_SETS_FACTOR,
  READINESS_LONG_RUN_FACTOR,
  READINESS_OFFERS_PER_DAY_MAX,
  READINESS_OFFERS_PER_WEEK_MAX,
  SLEEP_SHORT_LAST_NIGHT_H,
  SLEEP_SHORT_MEAN3_H,
  WATCH_BAND_SD,
  WATCH_BAND_WINDOW_DAYS,
  WATCH_BASELINE_MIN_NIGHTS,
  WATCH_BASELINE_RECENT_NIGHTS,
} from "./constants.js";
import {
  DEFAULT_SPACING_CONTEXT,
  isForbiddenForPlanner,
  legsEntry,
  pairRules,
  runEntry,
  type SpacingEntry,
} from "./spacing.js";
import type {
  DayPlan,
  ReadinessDay,
  ReadinessInput,
  ReadinessOffer,
  ReadinessResult,
} from "./types.js";

type Groups = ReadinessResult["groups"] & { baseline_ready: boolean };
type RunType = Parameters<typeof runEntry>[0]["run_type"];

/** Seconds per hour (unit conversion, no rule value). */
const SECONDS_PER_HOUR = 3600;
/** Nights of the sleep mean ("mean3", name of `SLEEP_SHORT_MEAN3_H`). */
const SLEEP_MEAN_NIGHTS = 3;
/** The recent window is the 7 days right before today, next to the band (U-b-9). */
const RECENT_DAYS = WATCH_BAND_WINDOW_DAYS.from_days_before - 1;
const MS_PER_DAY = 86_400_000;

/** Whole calendar days from `from` to `to` (`YYYY-MM-DD`); NaN for a bad date. */
function dayDiff(from: string, to: string): number {
  const parse = (s: string): number => {
    const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(s);
    return m ? Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3])) : NaN;
  };
  return (parse(to) - parse(from)) / MS_PER_DAY;
}

const mean = (xs: readonly number[]): number =>
  xs.reduce((a, b) => a + b, 0) / xs.length;

/** Sample standard deviation (n - 1); needs at least 2 values. */
function sd(xs: readonly number[]): number {
  const m = mean(xs);
  return Math.sqrt(xs.reduce((a, b) => a + (b - m) ** 2, 0) / (xs.length - 1));
}

const isNum = (v: number | null | undefined): v is number =>
  typeof v === "number" && Number.isFinite(v);

/**
 * Signal groups of today (F66, F67). `heart` and `sleep` are `null` when the
 * data to decide is missing; `self` is true when the user said something.
 */
export function readinessSignals(
  days: readonly ReadinessDay[],
  today_local: string,
  self_report: ReadinessInput["self_report"],
): Groups {
  // age = days before today; the same date twice counts once (the first row).
  const seen = new Set<string>();
  const rows: Array<{ age: number; day: ReadinessDay }> = [];
  for (const day of days) {
    if (seen.has(day.local_date)) continue;
    seen.add(day.local_date);
    const age = dayDiff(day.local_date, today_local);
    if (Number.isFinite(age)) rows.push({ age, day });
  }
  const at = (from: number, to: number) =>
    rows.filter((r) => r.age >= from && r.age <= to).map((r) => r.day);
  const band = at(
    WATCH_BAND_WINDOW_DAYS.from_days_before,
    WATCH_BAND_WINDOW_DAYS.to_days_before,
  );
  const recent = at(1, RECENT_DAYS);
  const today = rows.find((r) => r.age === 0)?.day ?? null;

  // A night counts when a heart value (the band variables) exists.
  const hasNight = (d: ReadinessDay) =>
    isNum(d.hrv_last_night_ms) || isNum(d.resting_hr_bpm);
  const baseline_ready =
    band.filter(hasNight).length >= WATCH_BASELINE_MIN_NIGHTS &&
    recent.filter(hasNight).length >= WATCH_BASELINE_RECENT_NIGHTS;

  // Heart: the status of last night decides; without a status the 7-day mean
  // of HRV (below the band) or resting pulse (above the band).
  let heart: boolean | null = null;
  const status = today?.hrv_status ?? null;
  if (status !== null) {
    heart = status === "low" || status === "poor";
  } else if (baseline_ready) {
    const outside = (
      pick: (d: ReadinessDay) => number | null,
      side: "below" | "above",
    ): boolean | null => {
      const base = band.map(pick).filter(isNum);
      const now = recent.map(pick).filter(isNum);
      if (
        base.length < WATCH_BASELINE_MIN_NIGHTS ||
        now.length < WATCH_BASELINE_RECENT_NIGHTS
      )
        return null;
      const m = mean(base);
      const width = WATCH_BAND_SD * sd(base);
      return side === "below" ? mean(now) < m - width : mean(now) > m + width;
    };
    const hrv = outside((d) => d.hrv_last_night_ms, "below");
    const rhr = outside((d) => d.resting_hr_bpm, "above");
    if (hrv === true || rhr === true) heart = true;
    else if (hrv === false || rhr === false) heart = false;
  }

  // Sleep: last night under the limit or the mean of the last nights under it.
  const hours = (age: number): number | null => {
    const s = rows.find((r) => r.age === age)?.day.sleep_seconds;
    return isNum(s) ? s / SECONDS_PER_HOUR : null;
  };
  const last = hours(0);
  const nights = Array.from({ length: SLEEP_MEAN_NIGHTS }, (_, i) => hours(i));
  const mean3 = nights.every(isNum) ? mean(nights as number[]) : null;
  const shortLast = last === null ? null : last < SLEEP_SHORT_LAST_NIGHT_H;
  const shortMean = mean3 === null ? null : mean3 < SLEEP_SHORT_MEAN3_H;
  const sleep: boolean | null =
    shortLast === true || shortMean === true
      ? true
      : shortLast === null && shortMean === null
        ? null
        : false;

  return { heart, sleep, self: self_report !== null, baseline_ready };
}

/* ------------------------------------------------------------- offers */

const isHardRun = (r: DayPlan["runs"][number]) =>
  r.counts_as_hard || r.long || r.is_race;

/** Spacing entries of a day (strength legs, runs, cardio as a run). */
function entriesOfDay(day: DayPlan): SpacingEntry[] {
  const out: SpacingEntry[] = [];
  if (day.strength) out.push(legsEntry(day.leg_load));
  for (const r of day.runs)
    out.push(
      runEntry({
        run_type: r.run_type as RunType,
        is_race: r.is_race,
        minutes: r.minutes,
      }),
    );
  for (const c of day.cardio)
    out.push({
      kind: "run",
      role: c.intensity === "hard" ? "hard" : "easy",
      race: false,
      minutes: c.minutes,
    });
  return out;
}

const emptyDay = (day: DayPlan): boolean =>
  !day.strength &&
  day.runs.length === 0 &&
  day.cardio.length === 0 &&
  (day.kind === "rest" || day.kind === "mobility_only");

/**
 * Does the week hold the distances of F50/F51 when the entries of two days
 * change? Checks every pair that touches a changed day against the table of
 * `spacing.ts` (rows the planner never builds); the context is the default.
 */
function spacingHolds(
  days: readonly DayPlan[],
  changed: ReadonlyMap<number, SpacingEntry[]>,
): boolean {
  const entries = days.map((d, i) => changed.get(i) ?? entriesOfDay(d));
  for (let i = 0; i < days.length; i += 1)
    for (let j = i + 1; j < days.length; j += 1) {
      if (!changed.has(i) && !changed.has(j)) continue;
      for (const first of entries[i]!)
        for (const second of entries[j]!)
          for (const row of pairRules(
            { first, second, gap: j - i },
            DEFAULT_SPACING_CONTEXT,
          ))
            if (isForbiddenForPlanner(row)) return false;
    }
  return true;
}

/** Id of the only unit of a light single-unit day, in the key space of the bindings (4.5). */
function easyUnitKey(day: DayPlan): string | null {
  if (day.skipped || day.strength || day.runs.length + day.cardio.length !== 1)
    return null;
  const run = day.runs[0];
  if (run) return isHardRun(run) ? null : `r:${run.run_slot_id}`;
  const cardio = day.cardio[0]!;
  return cardio.intensity === "hard" ? null : `c:${cardio.cardio_slot_id}`;
}

/** A day with exactly one unit of strength, run or cardio (nothing combined). */
const isSingleUnitDay = (day: DayPlan): boolean =>
  !day.skipped &&
  (day.strength ? 1 : 0) + day.runs.length + day.cardio.length === 1;

const percent = (x: number): number => Math.round(x * 100);

function reasonDe(groups: ReadinessOffer["groups"]): string {
  const sleep = groups.includes("sleep");
  const self = groups.includes("self");
  const rest =
    sleep && self
      ? "dazu eine kurze Nacht und deine Angabe von heute"
      : sleep
        ? "dazu eine kurze Nacht"
        : "dazu deine Angabe von heute";
  return `Deine Uhr zeigt Erholungswerte unter deinem Normalbereich, ${rest}.`;
}

/**
 * Offers of today (F67 to F69): none without consent, without a baseline,
 * without a mandatory heart signal plus sleep or self report, outside a hard
 * unit, after a "no" for this unit today, or over the limits of the day and the
 * week. Otherwise the first possible one in the order swap, lighter, move.
 */
export function readinessOffers(input: ReadinessInput): ReadinessResult {
  const groups = readinessSignals(
    input.days,
    input.today_local,
    input.self_report,
  );
  const result = (offers: ReadinessOffer[]): ReadinessResult => ({
    baseline_ready: groups.baseline_ready,
    groups: { heart: groups.heart, sleep: groups.sleep, self: groups.self },
    offers: offers.slice(0, READINESS_OFFERS_PER_DAY_MAX),
  });

  const unit = input.today_unit;
  if (
    !input.enabled ||
    !groups.baseline_ready ||
    groups.heart !== true ||
    (groups.sleep !== true && !groups.self) ||
    unit === null ||
    !(unit.hard || unit.long) ||
    input.offers_this_week >= READINESS_OFFERS_PER_WEEK_MAX
  )
    return result([]);

  const prefix = `${input.today_local}:${unit.session_id}:`;
  if (input.declined_offer_ids.some((id) => id.startsWith(prefix)))
    return result([]);

  const shown: ReadinessOffer["groups"] = ["heart"];
  if (groups.sleep === true) shown.push("sleep");
  if (groups.self) shown.push("self");
  const base = { groups: shown } as const;
  const reason = reasonDe(shown);
  const idOf = (kind: ReadinessOffer["kind"]) => `${prefix}${kind}`;

  const days = input.week.days;
  const todayIdx = days.findIndex((d) => d.date_local === input.today_local);
  const today = todayIdx >= 0 ? days[todayIdx]! : null;
  const movable = today !== null && isSingleUnitDay(today);

  // 1. Swap with an easy single unit later in the same week.
  if (movable) {
    for (let j = todayIdx + 1; j < days.length; j += 1) {
      const other = days[j]!;
      const key = easyUnitKey(other);
      if (key === null) continue;
      const ok = spacingHolds(
        days,
        new Map([
          [todayIdx, entriesOfDay(other)],
          [j, entriesOfDay(today)],
        ]),
      );
      if (!ok) continue;
      return result([
        {
          ...base,
          offer_id: idOf("swap"),
          kind: "swap",
          message_de: `${reason} Wollen wir die heutige Einheit mit der lockeren am ${other.date_local} tauschen?`,
          apply: {
            tool: "create_plan_adjustment",
            input: { kind: "today", session_id: key },
          },
        },
      ]);
    }
  }

  // 2. Lighter (strength and runs; hard cardio has no lighter form).
  if (unit.kind !== "cardio") {
    const how =
      unit.kind === "strength"
        ? `etwa ${percent(1 - READINESS_LIGHTER_SETS_FACTOR)} % weniger Sätze und ${READINESS_LIGHTER_RIR_ADD} Wiederholung mehr in Reserve`
        : unit.long
          ? `${percent(READINESS_LONG_RUN_FACTOR)} % der Dauer, locker gelaufen`
          : "locker gelaufen statt hart";
    return result([
      {
        ...base,
        offer_id: idOf("lighter"),
        kind: "lighter",
        message_de: `${reason} Soll es heute leichter sein? Das wären ${how}.`,
        apply: {
          tool: "create_plan_adjustment",
          input: { kind: "today", lighter: true },
        },
      },
    ]);
  }

  // 3. Move to a free day later in the week; Arnold offers it in the talk.
  if (movable) {
    for (let j = todayIdx + 1; j < days.length; j += 1) {
      const free = days[j]!;
      if (free.skipped || !emptyDay(free)) continue;
      if (
        !spacingHolds(
          days,
          new Map([
            [todayIdx, []],
            [j, entriesOfDay(today)],
          ]),
        )
      )
        continue;
      return result([
        {
          ...base,
          offer_id: idOf("move"),
          kind: "move",
          message_de: `${reason} Wollen wir die heutige Einheit auf den ${free.date_local} verschieben?`,
          apply: null,
        },
      ]);
    }
  }
  return result([]);
}
