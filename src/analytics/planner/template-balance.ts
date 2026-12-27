/**
 * Evens out a finished strength week (Kevin 25.12.2026: side delts, rear
 * delts and triceps are trained on their own, presses and rows do not stand in
 * for them). The fit and the fill work on whole groups ("shoulders", "arms"),
 * so a group can be full while one of its muscles has no exercise at all.
 *
 * This step knows a least number of direct sets per small muscle and hands
 * them out: first into free time, then in exchange for sets of what the week
 * has most of. It only proposes; `planTemplate` builds every proposal and
 * takes it when the week keeps its time, its movements and its minimums.
 */
import {
  BALANCE_FLOOR_SHARE,
  BALANCE_MIN_SETS,
  CALVES_FROM_AGE,
  FOCUS_SMALL_MIN_SETS,
  SLOT_SETS_FLOOR,
} from "./constants.js";
import type { PlannerProfile, SlotRole, VolumeGroup } from "./types.js";

/** What a place trains directly; compounds only count for the chest. */
export type BalanceKind =
  | "chest"
  | "delt:side"
  | "delt:rear"
  | "triceps"
  | "biceps"
  | "knee_flexion"
  | "core"
  | "calves"
  | "abductors";

export interface BalanceNeed {
  kind: BalanceKind;
  sets: number;
}

export interface BalanceSlot {
  slot_id: string;
  /** 0 = a place the session does not hold yet. */
  sets: number;
  role: SlotRole;
  kind: string | null;
  credits: Partial<Record<VolumeGroup, number>>;
  /** Trains a chosen focus: gives nothing. */
  focus: boolean;
  /** Must stay in the week, though it may give sets. */
  keep: boolean;
  /** Another place of the week trains the same movement. */
  twin: boolean;
  /** Trains the hamstrings themselves (a hip thrust does not). */
  hamstrings: boolean;
  /** Trains the glutes alone from the hip: may give for the hamstrings. */
  glutesOnly: boolean;
}

export interface BalanceSession {
  session_key: string;
  /** Planned time as a share of the asked time. */
  ratio: number;
  slots: BalanceSlot[];
}

export interface BalanceMove {
  /** The place that takes the sets. */
  slot_id: string;
  sets: Record<string, number>;
}

const FULL = 1 - 1e-9;
/** Sets of one head's exercise per day, as in the slot tables. */
const DELT_SETS_PER_DAY_MAX = 3;
/** Sets of one hamstring exercise per day, as in the slot tables. */
const HAMSTRING_SETS_PER_PLACE_MAX = 4;
/** Steps of one set a session gives at most for one place. */
const GIVE_STEPS_MAX = 4;

const isPull = (x: BalanceSlot) =>
  x.role !== "accessory" && (x.credits.back ?? 0) >= FULL;
const isLift = (x: BalanceSlot) => x.role !== "accessory";
const trainsLegs = (x: BalanceSlot) =>
  (x.credits.legs ?? 0) >= FULL ||
  (x.credits.legs_front ?? 0) >= FULL ||
  (x.credits.legs_back ?? 0) >= FULL;
const isPress = (x: BalanceSlot) =>
  x.role !== "accessory" &&
  ((x.credits.chest ?? 0) >= FULL || (x.credits.shoulders ?? 0) >= FULL);

/** Least direct sets of the week, most important first. */
export function balanceNeedsOf(
  profile: Pick<
    PlannerProfile,
    | "session_minutes"
    | "focus_muscle_groups"
    | "focus_detail"
    | "protect_areas"
    | "primary_goal"
    | "age_years"
    | "modules"
  >,
  strengthDays: number,
  beginner: boolean,
): BalanceNeed[] {
  if (strengthDays < 2) return [];
  const m = profile.session_minutes;
  const band = m >= 75 ? "long" : m >= 60 ? "hour" : m >= 45 ? "short" : "tiny";
  const days = strengthDays >= 3 ? "many" : "two";
  // Pure strength: the big lifts come first, one exercise per small muscle.
  const strength = profile.primary_goal === "strength";
  const row = BALANCE_MIN_SETS[days][band];
  const out = new Map<BalanceKind, number>();
  for (const [kind, sets] of Object.entries(row) as Array<
    [BalanceKind, number]
  >)
    out.set(
      kind,
      strength && kind !== "chest"
        ? Math.min(sets, SLOT_SETS_FLOOR)
        : beginner && kind !== "core" && sets > SLOT_SETS_FLOOR
          ? Math.max(SLOT_SETS_FLOOR, sets - 2)
          : sets,
    );
  const atLeast = (kind: BalanceKind, sets: number) =>
    out.set(kind, Math.max(out.get(kind) ?? 0, sets));
  if (profile.focus_muscle_groups.includes("arms")) {
    const detail = profile.focus_detail ?? [];
    const both = !detail.includes("biceps") && !detail.includes("triceps");
    const sets = days === "many" && m >= 60 ? (beginner ? 4 : 6) : 4;
    for (const arm of ["biceps", "triceps"] as const)
      if (both || detail.includes(arm)) atLeast(arm, sets);
  }
  // Rear delts on two days where the week has four or more.
  if (strengthDays >= 4 && m >= 60 && !beginner && !strength)
    atLeast("delt:rear", 2 * SLOT_SETS_FLOOR);
  // Calves for runners and for older users (falls, Achilles tendon).
  if (
    band !== "tiny" &&
    (profile.modules.running || (profile.age_years ?? 0) >= CALVES_FROM_AGE)
  )
    atLeast("calves", SLOT_SETS_FLOOR);
  // Sparing alone builds nothing up.
  if (profile.protect_areas.includes("shoulder"))
    atLeast("delt:rear", SLOT_SETS_FLOOR);
  if (profile.protect_areas.includes("hip"))
    atLeast("abductors", SLOT_SETS_FLOOR);
  return [...out].map(([kind, sets]) => ({ kind, sets }));
}

/** Direct sets of the week per kind. */
export function balanceTotals(
  sessions: readonly BalanceSession[],
): Map<string, number> {
  const out = new Map<string, number>();
  for (const s of sessions)
    for (const x of s.slots)
      if (x.kind !== null) out.set(x.kind, (out.get(x.kind) ?? 0) + x.sets);
  return out;
}

/** The need furthest below its number; null when all are met or given up. */
export function nextBalanceNeed(
  sessions: readonly BalanceSession[],
  needs: readonly BalanceNeed[],
  failed: ReadonlySet<BalanceKind>,
): BalanceNeed | null {
  const totals = balanceTotals(sessions);
  let best: { need: BalanceNeed; share: number } | null = null;
  for (const need of needs) {
    if (failed.has(need.kind)) continue;
    const share = (totals.get(need.kind) ?? 0) / need.sets;
    if (share >= 1 - 1e-9) continue;
    if (best === null || share < best.share - 1e-9) best = { need, share };
  }
  return best?.need ?? null;
}

/** Weekly sets below which no group is taken by an exchange. */
export function balanceFloors(
  planned: Partial<Record<VolumeGroup, number>>,
  rangeMin: Partial<Record<VolumeGroup, number>>,
  focus: readonly VolumeGroup[],
  strengthDays: number,
  minutes: number,
): Partial<Record<VolumeGroup, number>> {
  const share =
    strengthDays <= 2
      ? minutes >= 75
        ? BALANCE_FLOOR_SHARE.two_long
        : BALANCE_FLOOR_SHARE.two
      : minutes < 60
        ? BALANCE_FLOOR_SHARE.short
        : BALANCE_FLOOR_SHARE.many;
  return Object.fromEntries(
    (Object.entries(rangeMin) as Array<[VolumeGroup, number]>).map(
      ([g, min]) => {
        const now = planned[g] ?? 0;
        return [g, focus.includes(g) ? now : Math.min(now, min * share)];
      },
    ),
  );
}

/**
 * Proposals for one need: the session with most room first, a new place
 * before a further set, each first without and then with sets given away.
 */
export function balanceMovesFor(
  need: BalanceNeed,
  needs: readonly BalanceNeed[],
  sessions: readonly BalanceSession[],
  planned: Partial<Record<VolumeGroup, number>>,
  rangeMin: Partial<Record<VolumeGroup, number>>,
  floor: Partial<Record<VolumeGroup, number>>,
  strengthGoal = false,
): BalanceMove[] {
  const totals = balanceTotals(sessions);
  // A muscle without any set comes before the third or fourth of another.
  const missing = (totals.get(need.kind) ?? 0) === 0;
  const least = new Map(
    needs.map((n) => [
      n.kind as string,
      missing ? Math.min(n.sets, SLOT_SETS_FLOOR) : n.sets,
    ]),
  );
  const here = (s: BalanceSession) =>
    s.slots.reduce((n, x) => n + (x.kind === need.kind ? x.sets : 0), 0);
  const out: BalanceMove[] = [];
  const order = [...sessions].sort(
    (a, b) => here(a) - here(b) || a.ratio - b.ratio,
  );
  for (const session of order) {
    const own = session.slots.filter((x) => x.kind === need.kind);
    const held = own.filter((x) => x.sets > 0);
    // One exercise per small muscle and day; the chest may have two.
    const target =
      held.length === 0 || need.kind === "chest"
        ? (own.find((x) => x.sets === 0) ?? held.find((x) => x.sets < 3))
        : held.find((x) => x.sets < 3);
    if (!target) continue;
    const to = target.sets === 0 ? SLOT_SETS_FLOOR : target.sets + 1;
    const sets: Record<string, number> = { [target.slot_id]: to };
    out.push({ slot_id: target.slot_id, sets: { ...sets } });
    const week = { ...planned };
    for (const [g, v] of Object.entries(target.credits) as Array<
      [VolumeGroup, number]
    >)
      week[g] = (week[g] ?? 0) + v * (to - target.sets);
    const kinds = new Map(totals);
    const now = new Map(session.slots.map((x) => [x.slot_id, x.sets]));
    // Presses and pulls of the week: a pull only gives while the week pulls
    // more than it presses.
    let pulls = 0;
    let presses = 0;
    for (const s of sessions)
      for (const x of s.slots) {
        if (isPull(x)) pulls += x.sets;
        if (isPress(x)) presses += x.sets;
      }
    if (isPress(target)) presses += to - target.sets;
    for (let step = 0; step < GIVE_STEPS_MAX; step += 1) {
      const givers = session.slots.flatMap((x) => {
        const n = now.get(x.slot_id)!;
        if (x === target || n === 0 || x.focus || x.kind === need.kind)
          return [];
        // Pure strength: the main lift gives nothing, the lifts next to it
        // only a fourth set.
        if (strengthGoal && (x.role === "main" || (isLift(x) && n <= 3)))
          return [];
        // The main lift keeps three sets; a small place whose movement
        // another place trains may leave as a whole.
        const give =
          n > (x.role === "main" ? 3 : SLOT_SETS_FLOOR)
            ? 1
            : x.role !== "main" && !x.keep && x.twin
              ? n
              : 0;
        if (give === 0) return [];
        // Never the last big lift of its day.
        if (
          give === n &&
          x.role === "secondary" &&
          !session.slots.some(
            (y) => y !== x && y.role !== "accessory" && now.get(y.slot_id)! > 0,
          )
        )
          return [];
        // Nor the only leg work of its day.
        if (
          give === n &&
          trainsLegs(x) &&
          !session.slots.some(
            (y) => y !== x && trainsLegs(y) && now.get(y.slot_id)! > 0,
          )
        )
          return [];
        if (isPull(x) && pulls - give < presses) return [];
        const min = x.kind === null ? undefined : least.get(x.kind);
        const direct = x.kind === null ? 0 : (kinds.get(x.kind) ?? 0);
        // A small muscle keeps its least number, or at least its one place.
        if (x.kind !== null && direct - give < (min ?? 1)) return [];
        const main = (
          Object.entries(x.credits) as Array<[VolumeGroup, number]>
        ).filter(([, v]) => v >= FULL);
        const ok = main.every(
          ([g, v]) => (week[g] ?? 0) - v * give >= (floor[g] ?? 0) - 1e-9,
        );
        if (!ok) return [];
        // Where the week has most compared with what it needs.
        const surplus = Math.min(
          ...main.map(([g]) =>
            rangeMin[g] ? (week[g] ?? 0) / rangeMin[g]! : 2,
          ),
        );
        return [{ x, give, surplus: surplus - (give > 1 ? 0.5 : 0) }];
      });
      givers.sort(
        (a, b) =>
          b.surplus - a.surplus ||
          now.get(b.x.slot_id)! - now.get(a.x.slot_id)! ||
          (a.x.slot_id < b.x.slot_id ? 1 : -1),
      );
      const best = givers[0];
      if (!best) break;
      const n = now.get(best.x.slot_id)! - best.give;
      now.set(best.x.slot_id, n);
      sets[best.x.slot_id] = n;
      for (const [g, v] of Object.entries(best.x.credits) as Array<
        [VolumeGroup, number]
      >)
        week[g] = (week[g] ?? 0) - v * best.give;
      if (isPull(best.x)) pulls -= best.give;
      if (isPress(best.x)) presses -= best.give;
      if (best.x.kind !== null)
        kinds.set(best.x.kind, (kinds.get(best.x.kind) ?? 0) - best.give);
      out.push({ slot_id: target.slot_id, sets: { ...sets } });
    }
  }
  return out;
}

/**
 * The next set for side or rear delts from time that is left: the head with
 * fewer sets first, in the session with most room, one exercise per head and
 * day. `same` names the places of that head on the day: where one finds no
 * room, neither do the others. Null when both reached `wish` or no place is left.
 */
export function nextFreeDeltStep(
  sessions: readonly BalanceSession[],
  wish: number,
  full: ReadonlySet<string>,
): { slot_id: string; sets: number; same: string[] } | null {
  const totals = balanceTotals(sessions);
  const heads = (["delt:rear", "delt:side"] as const)
    .map((kind) => ({ kind, now: totals.get(kind) ?? 0 }))
    .sort((a, b) => a.now - b.now);
  for (const { kind, now } of heads)
    for (const session of [...sessions].sort((a, b) => a.ratio - b.ratio)) {
      const own = session.slots.filter((x) => x.kind === kind);
      const held = own.filter((x) => x.sets > 0);
      for (const slot of held.length > 0 ? held : own) {
        const sets = slot.sets === 0 ? SLOT_SETS_FLOOR : slot.sets + 1;
        if (sets > DELT_SETS_PER_DAY_MAX || now + sets - slot.sets > wish)
          continue;
        if (!full.has(slot.slot_id))
          return {
            slot_id: slot.slot_id,
            sets,
            same: own.map((x) => x.slot_id),
          };
      }
    }
  return null;
}

/** Sets of the week that train the hamstrings themselves. */
export function hamstringSets(sessions: readonly BalanceSession[]): number {
  return sessions
    .flatMap((s) => s.slots)
    .reduce((n, x) => n + (x.hamstrings ? x.sets : 0), 0);
}

/**
 * Proposals for more hamstring work: first from time that is left, then in
 * exchange for a set of a glute exercise of the same day. No other muscle
 * gives. A further set comes before a new place, the emptiest day first.
 */
export function hamstringMovesFor(
  sessions: readonly BalanceSession[],
): BalanceMove[] {
  const free: BalanceMove[] = [];
  const traded: BalanceMove[] = [];
  for (const session of [...sessions].sort((a, b) => a.ratio - b.ratio)) {
    const own = session.slots.filter((x) => x.hamstrings);
    const targets = [
      ...own.filter((x) => x.sets > 0 && x.sets < HAMSTRING_SETS_PER_PLACE_MAX),
      ...own.filter((x) => x.sets === 0),
    ];
    for (const target of targets) {
      const to = target.sets === 0 ? SLOT_SETS_FLOOR : target.sets + 1;
      const sets = { [target.slot_id]: to };
      free.push({ slot_id: target.slot_id, sets });
      for (const giver of session.slots) {
        if (!giver.glutesOnly || giver.focus || giver.sets === 0) continue;
        const left = giver.sets - (to - target.sets);
        // A place keeps its two sets or leaves as a whole; a big lift stays.
        if (left < SLOT_SETS_FLOOR && (giver.keep || isLift(giver))) continue;
        traded.push({
          slot_id: target.slot_id,
          sets: { ...sets, [giver.slot_id]: left < SLOT_SETS_FLOOR ? 0 : left },
        });
      }
    }
  }
  return [...free, ...traded];
}

/** The small muscles that count their own exercises only. */
const SMALL_KINDS: readonly BalanceKind[] = [
  "delt:side",
  "delt:rear",
  "biceps",
  "triceps",
  "calves",
  "core",
];

/**
 * Small muscles that still miss sets of their own at the very end, the chosen
 * focus first: from 45 minutes and three days (or an hour and two days) none
 * stays empty, a focus reaches `FOCUS_SMALL_MIN_SETS`. What these sets need comes
 * from time that is left, never from another muscle.
 */
export function openSmallNeeds(
  sessions: readonly BalanceSession[],
  profile: Pick<
    PlannerProfile,
    "session_minutes" | "focus_muscle_groups" | "focus_detail"
  >,
  strengthDays: number,
): BalanceNeed[] {
  const totals = balanceTotals(sessions);
  const names = profile.focus_muscle_groups;
  const detail = profile.focus_detail ?? [];
  const part = (parent: string, name: string, other: string) =>
    detail.includes(name) ||
    (names.includes(parent) && !detail.includes(other));
  const chosen: Partial<Record<BalanceKind, boolean>> = {
    "delt:side": detail.includes("shoulders_side"),
    "delt:rear": detail.includes("shoulders_rear"),
    biceps: part("arms", "biceps", "triceps"),
    triceps: part("arms", "triceps", "biceps"),
    calves: names.includes("calves"),
    core: names.includes("core"),
  };
  const m = profile.session_minutes;
  const all = strengthDays >= 3 ? m >= 45 : strengthDays === 2 && m >= 60;
  return SMALL_KINDS.flatMap((kind) => {
    const sets =
      chosen[kind] === true
        ? strengthDays >= 2
          ? FOCUS_SMALL_MIN_SETS.many
          : FOCUS_SMALL_MIN_SETS.one
        : all
          ? SLOT_SETS_FLOOR
          : 0;
    return (totals.get(kind) ?? 0) < sets ? [{ kind, sets }] : [];
  }).sort((a, b) => b.sets - a.sets);
}

/** Places for one more small exercise or set, the day with fewest of it first. */
export function smallMovesFor(
  need: BalanceNeed,
  sessions: readonly BalanceSession[],
): BalanceMove[] {
  const here = (s: BalanceSession) =>
    s.slots.reduce((n, x) => n + (x.kind === need.kind ? x.sets : 0), 0);
  return [...sessions]
    .sort((a, b) => here(a) - here(b) || a.ratio - b.ratio)
    .flatMap((session) => {
      const own = session.slots.filter((x) => x.kind === need.kind);
      const held = own.filter((x) => x.sets > 0);
      // One exercise per small muscle and day.
      return (held.length > 0 ? held.filter((x) => x.sets < 3) : own).map(
        (x) => ({
          slot_id: x.slot_id,
          sets: { [x.slot_id]: x.sets === 0 ? SLOT_SETS_FLOOR : x.sets + 1 },
        }),
      );
    });
}
