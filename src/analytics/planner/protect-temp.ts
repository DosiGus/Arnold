/**
 * Temporary protected areas (ARN-WP W6-08, Handbuch 4.5a, F100).
 *
 * Pure. An entry holds only the area and the local day it was set: no free
 * text, no symptoms, no diagnosis (R-F100-07, D-143). The planner and the
 * check treat an active area like a protected one (F72); it lapses by itself.
 *
 * R-F100-05, as interpreted (OR-93): an entry lasts PROTECT_AREA_TEMP_DAYS
 * calendar days, counting the day it was set as day 1. From day 8 on the
 * user is advised to have it checked. The user can release it at any time;
 * a longer stay needs setting it again. All dates are local calendar days
 * (workout_date_local logic), never a UTC conversion.
 */
import { PROTECT_AREA_TEMP_DAYS } from "./constants.js";
import type { BodyArea, PlannerProfile } from "./types.js";

export interface TempProtectEntry {
  area: BodyArea;
  set_local: string;
}

/** From day 8 (more than 7 days) the advice to have it checked (R-F100-05). */
export const TEMP_ADVICE_FROM_DAY = 8;
/** R-F100-04: progression is free again after two pain-free sessions. */
const PAIN_FREE_SESSIONS = 2;

const DAY_MS = 24 * 60 * 60 * 1000;

const dayNo = (date: string): number => {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date))
    throw new RangeError(`Kein Kalendertag: ${date}`);
  const n = Date.parse(`${date}T00:00:00Z`);
  if (Number.isNaN(n)) throw new RangeError(`Kein Kalendertag: ${date}`);
  return Math.round(n / DAY_MS);
};
const dateOf = (n: number): string =>
  new Date(n * DAY_MS).toISOString().slice(0, 10);

const AREA_LABEL: Record<BodyArea, string> = {
  shoulder: "Schulter",
  elbow: "Ellbogen",
  wrist: "Handgelenk",
  neck: "Nacken",
  lower_back: "Unterer Rücken",
  hip: "Hüfte",
  knee: "Knie",
  ankle: "Sprunggelenk",
};

const byArea = (a: TempProtectEntry, b: TempProtectEntry): number =>
  a.area < b.area ? -1 : a.area > b.area ? 1 : 0;

/**
 * The first local day on which the entry no longer holds: set day plus 14
 * calendar days. The set day is day 1, so day 14 is the last active day and
 * day 15 (this date) is not.
 */
export function tempExpiryLocal(entry: TempProtectEntry): string {
  return dateOf(dayNo(entry.set_local) + PROTECT_AREA_TEMP_DAYS);
}

const isActive = (entry: TempProtectEntry, today_local: string): boolean => {
  const today = dayNo(today_local);
  // An entry dated after today (a zone shift) is not active yet.
  return (
    dayNo(entry.set_local) <= today && today < dayNo(tempExpiryLocal(entry))
  );
};

/** Areas that hold today; sorted, without duplicates. */
export function activeTempAreas(
  entries: readonly TempProtectEntry[],
  today_local: string,
): BodyArea[] {
  return [
    ...new Set(
      entries.filter((e) => isActive(e, today_local)).map((e) => e.area),
    ),
  ].sort();
}

/** All areas spared today, fixed and temporary; without duplicates. */
export function sparedAreasOn(
  person: {
    protect_areas?: readonly BodyArea[];
    protect_areas_temp?: readonly TempProtectEntry[];
  },
  today_local: string,
): BodyArea[] {
  return [
    ...new Set([
      ...(person.protect_areas ?? []),
      ...activeTempAreas(person.protect_areas_temp ?? [], today_local),
    ]),
  ].sort();
}

/**
 * The profile a plan was built with, sparing what is spared today: a scaffold
 * keeps the answers of its day, but an area named later counts at once and a
 * temporary one lapses. Unknown (null) keeps the plan's own areas.
 */
export const sparingToday = (
  profile: PlannerProfile,
  areas: readonly BodyArea[] | null | undefined,
): PlannerProfile =>
  areas == null
    ? profile
    : { ...profile, protect_areas: [...areas], protect_areas_temp: [] };

/** Sets an area for 14 days; setting it again renews instead of doubling. */
export function addTempArea(
  entries: readonly TempProtectEntry[],
  area: BodyArea,
  today_local: string,
): TempProtectEntry[] {
  dayNo(today_local);
  return [
    ...entries.filter((e) => e.area !== area),
    { area, set_local: today_local },
  ].sort(byArea);
}

/** The user lifts an area themselves (R-F100-05). */
export function releaseTempArea(
  entries: readonly TempProtectEntry[],
  area: BodyArea,
): TempProtectEntry[] {
  return entries.filter((e) => e.area !== area);
}

export interface TempAreaNote {
  area: BodyArea;
  note: "advise_check_after_7_days" | "may_release_after_2_pain_free";
  message_de: string;
}

/**
 * Notes for the areas that hold today: from day 8 the advice to have it
 * checked (no illness names, no training tip), after two pain-free sessions
 * the hint that the user may lift it. Arnold never lifts it by itself.
 */
export function tempAreaNotes(
  entries: readonly TempProtectEntry[],
  today_local: string,
  pain_free_sessions: Partial<Record<BodyArea, number>>,
): TempAreaNote[] {
  const today = dayNo(today_local);
  const notes: TempAreaNote[] = [];
  const active = entries.filter((e) => isActive(e, today_local)).sort(byArea);
  for (const e of active) {
    const label = AREA_LABEL[e.area];
    const day = today - dayNo(e.set_local) + 1;
    if (day >= TEMP_ADVICE_FROM_DAY)
      notes.push({
        area: e.area,
        note: "advise_check_after_7_days",
        message_de: `${label} schonst du seit mehr als einer Woche. Lass es bitte ärztlich abklären, wenn es anhält oder schlimmer wird.`,
      });
    if ((pain_free_sessions[e.area] ?? 0) >= PAIN_FREE_SESSIONS)
      notes.push({
        area: e.area,
        note: "may_release_after_2_pain_free",
        message_de: `${label} war in den letzten zwei Einheiten schmerzfrei. Wenn du magst, hebst du die Schonung selbst auf.`,
      });
  }
  return notes;
}
