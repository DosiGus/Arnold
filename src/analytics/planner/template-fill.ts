/**
 * Fills a strength session up to the time the user named (Kevin 22.12.2026:
 * "90 minutes means the strength training takes 90 minutes").
 *
 * `fitWeekSets` holds every group at its weekly target, so a session whose
 * groups reached it could end far below the asked time. This step hands out
 * further sets, one per session and round, only within the limits the
 * planner knows anyway: the F19 range of a group (its focus cap), 20 sets a
 * week, the sets of a group and of the legs per session (F23, F21), the
 * working sets of a session (F23), at most four sets per exercise (R-F23-03).
 * What the limits leave open is said on the card (`session_time_short`).
 *
 * Pure: it picks, `planTemplate` builds and measures.
 */
import {
  SESSION_WORKING_SETS_MAX,
  SLOT_SETS_FLOOR,
  WEEKLY_SETS_HARD_CAP_NO_WISH,
} from "./constants.js";
import type { SlotRole, VolumeGroup } from "./types.js";

/** Working sets of one exercise at most. Source: R-F23-03 (2–4). */
export const SETS_PER_EXERCISE_MAX = 4;

export interface FillSlot {
  slot_id: string;
  role: SlotRole;
  /** Sets now; 0 = a place the session does not hold yet. */
  sets: number;
  /** Upper end of the slot table. */
  table_max: number;
  leg: boolean;
  /** Credit of one set per group (1 = primary, less = secondary). */
  credits: Partial<Record<VolumeGroup, number>>;
  /** Trains a weekly movement no place of the week trains yet. */
  needed?: boolean;
  /** Small muscle it trains directly (side delts, hamstring curl, ...). */
  small?: string | null;
}

export interface FillSession {
  slots: FillSlot[];
  /** Whole leg sets this day may hold. */
  leg_cap: number;
}

export interface FillLimits {
  /** Sets a group may reach in the week. */
  week_max: Partial<Record<VolumeGroup, number>>;
  /** Lower end of the weekly range: far below it a group comes first. */
  week_min?: Partial<Record<VolumeGroup, number>>;
  /** Groups counted with half credits too (they have a weekly target). */
  with_target: ReadonlySet<VolumeGroup>;
  /** Fractional sets of one group in one session. */
  session_group_cap: number;
  focus: readonly VolumeGroup[];
  /** Sets of a small muscle's exercise at most (without a focus on it). */
  small_max?: number;
  /** Direct sets of a small muscle in the week at most. */
  small_week_max?: Readonly<Record<string, number>>;
  /** Sets a focus keeps above the median of the other groups. */
  focus_margin: number;
}

/** Below this share of its weekly minimum a main group goes before small ones. */
const FILL_STARVED_SHARE = 0.6;

const FULL = 1 - 1e-9;
const entriesOf = (slot: FillSlot) =>
  Object.entries(slot.credits) as Array<[VolumeGroup, number]>;

function weekTotals(
  sessions: readonly FillSession[],
  limits: FillLimits,
): Map<VolumeGroup, number> {
  const totals = new Map<VolumeGroup, number>();
  for (const session of sessions)
    for (const slot of session.slots)
      for (const [g, v] of entriesOf(slot)) {
        if (v < FULL && !limits.with_target.has(g)) continue;
        totals.set(g, (totals.get(g) ?? 0) + v * slot.sets);
      }
  return totals;
}

const medianOf = (values: number[]): number => {
  const s = [...values].sort((a, b) => a - b);
  const mid = s.length >> 1;
  return s.length === 0
    ? 0
    : s.length % 2
      ? s[mid]!
      : (s[mid - 1]! + s[mid]!) / 2;
};

/**
 * The next set (or new place with two sets) for one session, or null when a
 * limit stops every one. Order: a movement the week leaves out, a small
 * muscle no place trains directly, sets within the slot table, then a new
 * place, then up to four sets; inside each the group with most room left to
 * its weekly limit, a focus first.
 */
export function nextFill(
  sessions: readonly FillSession[],
  index: number,
  limits: FillLimits,
  banned: ReadonlySet<string>,
): { slot_id: string; sets: number } | null {
  const session = sessions[index]!;
  const totals = weekTotals(sessions, limits);
  const working = session.slots.reduce((n, s) => n + s.sets, 0);
  const legs = session.slots.reduce((n, s) => n + (s.leg ? s.sets : 0), 0);
  const inSession = (g: VolumeGroup) =>
    session.slots.reduce((n, s) => n + (s.credits[g] ?? 0) * s.sets, 0);
  const isFocus = (g: VolumeGroup) => limits.focus.includes(g);

  /** A focus that stands out keeps standing out. */
  const keepsFocus = (slot: FillSlot, add: number): boolean => {
    const groups = [...limits.with_target];
    const others = groups.filter((g) => !isFocus(g));
    if (others.length === 0) return true;
    const before = medianOf(others.map((g) => totals.get(g) ?? 0));
    const after = medianOf(
      others.map((g) => (totals.get(g) ?? 0) + (slot.credits[g] ?? 0) * add),
    );
    return limits.focus.every((f) => {
      if (!limits.with_target.has(f)) return true;
      const own = totals.get(f) ?? 0;
      const ownAfter = own + (slot.credits[f] ?? 0) * add;
      return (
        after <= before + 1e-9 ||
        ownAfter >= after + limits.focus_margin - 1e-9 ||
        ownAfter - after >= own - before - 1e-9
      );
    });
  };

  // Small muscles the week trains directly already.
  const direct = new Set(
    sessions.flatMap((s) =>
      s.slots.flatMap((x) => (x.sets > 0 && x.small ? [x.small] : [])),
    ),
  );
  const directSets = (small: string) =>
    sessions.reduce(
      (n, s) =>
        n + s.slots.reduce((m, x) => m + (x.small === small ? x.sets : 0), 0),
      0,
    );
  const options = session.slots.flatMap((slot) => {
    if (banned.has(slot.slot_id)) return [];
    const sets = slot.sets === 0 ? SLOT_SETS_FLOOR : slot.sets + 1;
    const add = sets - slot.sets;
    if (
      slot.small &&
      limits.small_max !== undefined &&
      sets > Math.max(limits.small_max, slot.table_max) &&
      !entriesOf(slot).some(([g, v]) => v >= FULL && isFocus(g))
    )
      return [];
    const weekMax = slot.small
      ? limits.small_week_max?.[slot.small]
      : undefined;
    if (weekMax !== undefined && directSets(slot.small!) + add > weekMax)
      return [];
    // One exercise per small muscle and day (three triceps exercises stood in
    // a beginner's session); a focus may have more.
    if (
      slot.sets === 0 &&
      slot.small &&
      !entriesOf(slot).some(([g, v]) => v >= FULL && isFocus(g)) &&
      session.slots.some((s) => s.sets > 0 && s.small === slot.small)
    )
      return [];
    if (sets > Math.max(SETS_PER_EXERCISE_MAX, slot.table_max)) return [];
    if (working + add > SESSION_WORKING_SETS_MAX) return [];
    if (slot.leg && legs + add > session.leg_cap) return [];
    const credits = entriesOf(slot);
    const main = credits.filter(([, v]) => v >= FULL);
    if (main.length === 0) return [];
    for (const [g, v] of credits) {
      const counted = v >= FULL || limits.with_target.has(g);
      // Half credits of a row or press fill no shoulder: they only stop at
      // the cap of every group.
      const own = limits.week_max[g] ?? Number.POSITIVE_INFINITY;
      const max = v >= FULL ? own : Math.max(own, WEEKLY_SETS_HARD_CAP_NO_WISH);
      if (counted && (totals.get(g) ?? 0) + v * add > max + 1e-9) return [];
      if (
        limits.with_target.has(g) &&
        inSession(g) + v * add > limits.session_group_cap + 1e-9
      )
        return [];
    }
    if (!keepsFocus(slot, add)) return [];
    const room = Math.max(
      ...main.map(([g]) => {
        const max = limits.week_max[g];
        return max ? 1 - (totals.get(g) ?? 0) / max : 0;
      }),
    );
    // Beyond the table compounds come first, isolation last.
    const starved =
      slot.sets === 0 &&
      main.some(
        ([g]) =>
          (totals.get(g) ?? 0) <
          FILL_STARVED_SHARE * (limits.week_min?.[g] ?? 0),
      );
    const step = slot.needed
      ? -1
      : starved
        ? -0.75
        : slot.sets === 0 && slot.small && !direct.has(slot.small)
          ? -0.5
          : slot.sets === 0
            ? 1
            : sets <= slot.table_max
              ? 0
              : slot.role === "accessory"
                ? 3
                : 2;
    return [
      { slot, sets, step, room, focus: main.some(([g]) => isFocus(g)) ? 0 : 1 },
    ];
  });
  options.sort(
    (a, b) =>
      a.step - b.step ||
      a.focus - b.focus ||
      b.room - a.room ||
      (a.slot.slot_id < b.slot.slot_id ? -1 : 1),
  );
  const best = options[0];
  return best ? { slot_id: best.slot.slot_id, sets: best.sets } : null;
}
