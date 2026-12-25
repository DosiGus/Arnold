/**
 * Strength for running in every week with both (Kevin 23.12.2026).
 *
 * The slot tables are made for muscle and strength, so a runner's week had
 * calf work in about every third plan, one-legged work in every second one
 * and never anything for the side of the hip. This step runs once, after the
 * week is complete, and gives existing places to that work: a place keeps
 * its sets and its session keeps its time. It looks for
 *
 *   single  one one-legged leg exercise (runner type 3)
 *   calf    one calf place (types 1 and 2)
 *   hip     one place for the side of the hip and the pelvis (type 4)
 *   soleus  where calves come twice, one of them with a bent knee (type 2)
 *   shin    one small place for the front of the shin (type 5; Kevin
 *           23.12.2026, before that O3 kept it to the mobility)
 *   adductor  one place, only where a small group has more than it needs
 *
 *   jump    one jump exercise, only after the user's own yes (`run.jumps`)
 *
 * With priority on strength, calves and one of `single` or `hip` are enough.
 * What gives way, in this order: the choice inside a leg place, an accessory
 * place, single sets of places above two sets. Never: the main lift's place,
 * a wish, a focus, trunk work, the last place for the biceps or the triceps,
 * the last place of a weekly movement, or a muscle group's weekly minimum.
 * Where the session has time left, a new place comes before all of that.
 * The shin only takes free time, single sets, or a small place whose muscles
 * the week trains elsewhere too. New calf and shin work goes on the day before a hard or long run only where every
 * strength day is one. Where nothing may give way the week stays as it is; the
 * step never blocks a plan.
 *
 * Pure: it proposes, `planTemplate` builds, checks and takes or drops it.
 */
import {
  LEG_DAY_CAP_LIGHT,
  RUNNER_PLACE_SETS,
  RUNNER_ROOM_FROM_MIN,
  SLOT_SETS_FLOOR,
} from "./constants.js";
import { traitsOf } from "./exercise-traits.js";
import {
  isLongBreak,
  noJumpsReasonOf,
  type NoJumpsReason,
} from "./jump-rules.js";
import type { SlotSpec } from "./template-slots.js";
import type {
  ExerciseTraits,
  LegLoadLevel,
  Level,
  Pattern,
  PlannerExercise,
  PlannerProfile,
  Priority,
  SessionSlot,
  SlotRole,
  VolumeGroup,
} from "./types.js";

/** What a place is given to. `jump` only with the user's yes. */
export type RunnerPlace =
  | "single_front"
  | "single_back"
  | "calf"
  | "soleus"
  | "hip"
  | "shin"
  | "adductor"
  | "jump";

export type RunnerNeed =
  "single" | "calf" | "hip" | "soleus" | "shin" | "adductor" | "jump";

/** The row of a place given to running; `base` is the table's row, if any. */
export function runnerSpec(place: RunnerPlace, base?: SlotSpec): SlotSpec {
  if (place === "single_front" || place === "single_back")
    return {
      patterns: [place === "single_front" ? "squat" : "hinge"],
      role: base?.role ?? "accessory",
      sets: base?.sets ?? [2, 3],
      runner_slot_type: 3,
      ...(base?.leg_low_medium ? { leg_low_medium: true } : {}),
    };
  const small = { role: "accessory", sets: [2, 3] } as const;
  switch (place) {
    case "calf":
      return { ...small, patterns: ["calves"], runner_slot_type: 1 };
    case "soleus":
      return { ...small, patterns: ["calves"], runner_slot_type: 2 };
    case "jump":
      // Two short sets of rope skipping do next to nothing: hops instead.
      return {
        ...small,
        patterns: ["plyo"],
        extra: { exclude_ids: ["jump-rope"] },
      };
    case "shin":
      // Known by its muscle: the stored slot types stay 1 to 4 and 6.
      return {
        ...small,
        patterns: ["isolation_lower"],
        extra: { primary_muscles_any: ["tibialis"] },
      };
    default:
      return {
        ...small,
        patterns: ["isolation_lower"],
        runner_slot_type: 4,
        extra: {
          primary_muscles_any: [place === "hip" ? "abductors" : "adductors"],
        },
      };
  }
}

/** The place given to the shin, in a built or a stored week. */
export const isShinPlace = (slot: Pick<SessionSlot, "filter">): boolean =>
  slot.filter?.primary_muscles_any?.includes("tibialis") === true;

/** What an exercise does for a runner. */
export function servesOf(
  exercise: PlannerExercise,
  traits: ExerciseTraits,
): ReadonlySet<RunnerNeed> {
  const out = new Set<RunnerNeed>();
  if (traits.plyo !== null) return new Set(["jump"]);
  if (traits.runner_slot_types.includes(3)) out.add("single");
  if (traits.pattern === "calves") {
    out.add("calf");
    if (traits.runner_slot_types.includes(2)) out.add("soleus");
  }
  if (exercise.primary_muscles.includes("abductors")) out.add("hip");
  if (exercise.primary_muscles.includes("tibialis")) out.add("shin");
  if (exercise.primary_muscles.includes("adductors")) out.add("adductor");
  return out;
}

/** What these exercises together do for a runner. */
export function runnerStrengthOf(
  catalog: readonly PlannerExercise[],
  exerciseIds: readonly string[],
): ReadonlySet<RunnerNeed> {
  const ids = new Set(exerciseIds);
  return new Set(
    catalog
      .filter((e) => ids.has(e.exercise_id))
      .flatMap((e) => [...servesOf(e, traitsOf(e))]),
  );
}

export interface RunnerSlotView {
  slot_id: string;
  role: SlotRole;
  sets: number;
  pattern: Pattern;
  /** Counts as leg sets. */
  leg: boolean;
  credits: Partial<Record<VolumeGroup, number>>;
  serves: ReadonlySet<RunnerNeed>;
  /** The muscles the exercise is made for. */
  muscles: readonly string[];
  /** The arm muscles a direct arm exercise is made for, else empty. */
  arms: readonly string[];
  /** The table asks for a one-legged exercise or a free leg choice here. */
  leg_choice: boolean;
  /** A wish of the user: never touched. */
  wish: boolean;
  /** A wish, a focus or trunk work: never gives a set or its muscles away. */
  fixed: boolean;
}

export interface RunnerSessionView {
  session_key: string;
  leg_load: LegLoadLevel;
  /** Whole leg sets this day may hold. */
  leg_cap: number;
  /** Order in which the days are asked for the jumps; null = never here. */
  jump_order: number | null;
  /** A hard or long run comes the day after. */
  before_hard: boolean;
  /** Minutes left up to the wished length, a run right after counted. */
  room_min: number;
  /** A place the session does not use yet. */
  free_id: string;
  slots: RunnerSlotView[];
}

export interface RunnerWeekView {
  sessions: RunnerSessionView[];
  /** Fractional sets of the week per group. */
  planned: Partial<Record<VolumeGroup, number>>;
  /** Lower end of the weekly range per group with a target. */
  floor: Partial<Record<VolumeGroup, number>>;
}

/** One way to meet a need: places given away and the sets they then have. */
export interface RunnerMove {
  places: Record<string, RunnerPlace>;
  sets: Record<string, number>;
  /** The size of the change; the smallest is tried first. */
  cost: number;
}

/** What a week of this priority should hold, the most important first. */
export function runnerNeedsOf(
  priority: Priority,
  view: RunnerWeekView,
  failed: ReadonlySet<RunnerNeed>,
  jumps = false,
  shin = true,
): RunnerNeed[] {
  const slots = view.sessions.flatMap((s) => s.slots);
  const has = (need: RunnerNeed) => slots.some((s) => s.serves.has(need));
  const out: RunnerNeed[] = [];
  const either = has("single") || has("hip");
  if (!has("single") && !(priority === "strength" && either))
    out.push("single");
  if (!has("calf")) out.push("calf");
  if (
    !has("hip") &&
    (priority !== "strength" || (!either && failed.has("single")))
  )
    out.push("hip");
  if (!has("soleus") && slots.filter((s) => s.serves.has("calf")).length > 1)
    out.push("soleus");
  // The wished jumps take free time before the inner thigh does.
  if (jumps && !has("jump")) out.push("jump");
  if (shin && !has("shin")) out.push("shin");
  if (priority !== "strength" && view.sessions.length >= 3 && !has("adductor"))
    out.push("adductor");
  return out.filter((n) => !failed.has(n));
}

const FULL = 1 - 1e-9;
const groupsOf = (slot: RunnerSlotView) =>
  Object.entries(slot.credits) as Array<[VolumeGroup, number]>;

/** Whether the week stays at the minimum of the group a slot trains without these sets. */
function spare(
  view: RunnerWeekView,
  slot: RunnerSlotView,
  sets: number,
  below = 0.5,
): boolean {
  return groupsOf(slot).every(([g, v]) => {
    const floor = view.floor[g];
    // What a press only helps along holds no set of it back.
    if (floor === undefined || v < FULL) return true;
    return (view.planned[g] ?? 0) - v * sets >= floor - below;
  });
}

const PLACE_OF: Readonly<Record<RunnerNeed, readonly RunnerPlace[]>> = {
  single: ["single_front", "single_back"],
  calf: ["calf"],
  hip: ["hip"],
  soleus: ["soleus"],
  shin: ["shin"],
  adductor: ["adductor"],
  jump: ["jump"],
};

/** Why a wish for jumps is not planned (null = it can be). */
export type JumpBlock = "no_strength" | "beginner" | NoJumpsReason;

/**
 * Jumps need the user's yes and then: strength days to put them on, what
 * every jump of a runner needs (jump-rules.ts), and some strength training
 * without a long break behind the user.
 */
export function jumpBlockOf(
  profile: PlannerProfile,
  strengthLevel: Level | null,
): JumpBlock | null {
  if (!profile.modules.strength) return "no_strength";
  const reason = noJumpsReasonOf(profile);
  if (reason === "protected" || reason === "age") return reason;
  if ((strengthLevel ?? "beginner") === "beginner") return "beginner";
  if (isLongBreak(profile.strength_last_training)) return "break";
  return reason;
}

/**
 * The ways to meet a need, the smallest change first. Every one keeps the
 * limits this view can judge; time and the exercises are judged on the built
 * week.
 */
export function runnerMovesFor(
  need: RunnerNeed,
  view: RunnerWeekView,
  priority: Priority,
): RunnerMove[] {
  const moves: RunnerMove[] = [];
  const all = view.sessions.flatMap((s) => s.slots);
  // Calves, shin and jumps count no leg sets.
  const legPlace = need === "single" || need === "hip" || need === "adductor";
  const push = (cost: number, move: Omit<RunnerMove, "cost">) =>
    moves.push({ ...move, cost });
  const freeDay = view.sessions.some((s) => !s.before_hard);
  /** Another day, not before a hard or long run, still has calf work. */
  const calfElsewhere = (slot: RunnerSlotView) =>
    view.sessions.some(
      (s) =>
        !s.before_hard &&
        s.slots.some((x) => x !== slot && x.serves.has("calf")),
    );

  for (const session of view.sessions) {
    if (need === "jump" && session.jump_order === null) continue;
    // Tired calves cost the fast run of the next day more than they give.
    if ((need === "calf" || need === "shin") && session.before_hard && freeDay)
      continue;
    // The better day first, whatever its place costs.
    const day =
      need === "jump"
        ? session.jump_order! * 10
        : need === "soleus" && session.before_hard
          ? 10
          : 0;
    const legSets = session.slots.reduce((n, s) => n + (s.leg ? s.sets : 0), 0);
    const legPlaces = session.slots.filter((s) => s.leg).length;

    if (need === "single")
      for (const slot of session.slots) {
        if (!slot.leg || slot.role === "main" || slot.wish) continue;
        if (slot.serves.size > 0) continue;
        const front =
          slot.pattern === "squat" || slot.pattern === "knee_extension";
        // A secondary lift changes last, with priority on strength never.
        const lift = slot.role === "secondary" && !slot.leg_choice;
        if (lift && priority === "strength") continue;
        const cost = slot.leg_choice ? 0 : lift ? 4 : 1;
        for (const place of PLACE_OF.single) {
          const other = (place === "single_front") === front ? 0 : 0.5;
          // A focus place keeps its side of the leg and its sets.
          if (slot.fixed && other > 0) continue;
          const places = { [slot.slot_id]: place };
          push(cost + other, { places, sets: {} });
          // Both sides take longer: a set less where the time is full.
          if (
            !slot.fixed &&
            slot.sets > SLOT_SETS_FLOOR &&
            spare(view, slot, 1)
          )
            push(cost + other + 0.3, {
              places,
              sets: { [slot.slot_id]: slot.sets - 1 },
            });
        }
      }

    if (need === "soleus") {
      for (const slot of session.slots)
        if (slot.serves.has("calf") && !slot.wish)
          push(day, { places: { [slot.slot_id]: "soleus" }, sets: {} });
      continue;
    }

    if (need !== "single")
      for (const slot of session.slots) {
        if (slot.role !== "accessory" || slot.fixed) continue;
        // A light day keeps its leg work (F27).
        if (
          !legPlace &&
          slot.leg &&
          session.leg_load === "light" &&
          legPlaces < 2
        )
          continue;
        // Nor does the hinge or the hip thrust go for the inner thigh: a
        // runner has more from it.
        if (
          (need === "adductor" || need === "shin") &&
          (slot.serves.size > 0 ||
            slot.pattern === "hinge" ||
            slot.pattern === "hip_extension")
        )
          continue;
        // The shin takes a place only from what the week trains twice.
        if (
          need === "shin" &&
          !slot.muscles.every((m) =>
            all.some((x) => x !== slot && x.muscles.includes(m)),
          )
        )
          continue;
        // Work for running gives way only where the week has it twice.
        if (
          [...slot.serves].some(
            (n) => all.filter((x) => x.serves.has(n)).length < 2,
          )
        )
          continue;
        // What stays of the calf work is not all right before a fast run.
        if (
          slot.serves.has("calf") &&
          !session.before_hard &&
          !calfElsewhere(slot)
        )
          continue;
        // Biceps and triceps each keep a place of their own.
        const arms = slot.arms.length > 0;
        if (
          slot.arms.some(
            (m) => !all.some((x) => x !== slot && x.arms.includes(m)),
          )
        )
          continue;
        if (legPlace && !slot.leg) {
          if (session.leg_load === "none") continue;
          if (legPlaces + 1 > LEG_DAY_CAP_LIGHT) continue;
        }
        const most =
          need === "jump" || need === "adductor" || need === "shin"
            ? RUNNER_PLACE_SETS
            : slot.sets;
        for (const sets of new Set([Math.min(most, 3), SLOT_SETS_FLOOR])) {
          const legs = legSets - (slot.leg ? slot.sets : 0) + sets;
          if (legPlace && legs > session.leg_cap) continue;
          // The jumps are the user's own wish: a small place may go for them.
          const below = need === "jump" && slot.role === "accessory" ? 2 : 0.5;
          if (!spare(view, slot, slot.sets, below)) continue;
          // An adductor place only from what a group has beyond its need.
          if (
            need === "adductor" &&
            !arms &&
            !groupsOf(slot).every(
              ([g, v]) =>
                view.floor[g] === undefined ||
                (view.planned[g] ?? 0) - v * slot.sets >= view.floor[g]! + 1,
            )
          )
            continue;
          push(
            day +
              (arms ? 1 : slot.leg === legPlace ? 1.5 : 2) +
              // A place that loses half its sets leaves the session short:
              // a new place for single sets comes first.
              Math.max(0, slot.sets - sets - 1) * 1.5 +
              (3 - sets) / 10,
            {
              places: { [slot.slot_id]: PLACE_OF[need][0]! },
              sets: { [slot.slot_id]: sets },
            },
          );
          if (sets === SLOT_SETS_FLOOR) break;
        }
      }

    // A new place of two sets: into the time that is left, before anything
    // else gives way, or for single sets of the others.
    const room = need !== "single" && session.room_min >= RUNNER_ROOM_FROM_MIN;
    if (need === "adductor" && !room) continue;
    if (legPlace) {
      if (session.leg_load === "none") continue;
      if (legPlaces + 1 > LEG_DAY_CAP_LIGHT) continue;
    }
    const sets: Record<string, number> = {
      [session.free_id]: RUNNER_PLACE_SETS,
    };
    const planned = { ...view.planned };
    const left = new Map(session.slots.map((s) => [s.slot_id, s.sets]));
    let legsNow = legSets;
    for (let trimmed = 0; trimmed <= 4; trimmed += 1) {
      if (!legPlace || legsNow + RUNNER_PLACE_SETS <= session.leg_cap)
        for (const place of PLACE_OF[need])
          push(day + (room && trimmed === 0 ? 0.5 : 1.8 + trimmed / 2), {
            places: { [session.free_id]: place },
            sets: { ...sets },
          });
      if (need === "adductor") break;
      const next = session.slots
        .filter((s) => {
          const now = left.get(s.slot_id)!;
          const floor = s.role === "main" ? 3 : SLOT_SETS_FLOOR;
          if (s.fixed || now <= floor) return false;
          if (s.role === "main" && (priority === "strength" || need === "shin"))
            return false;
          return spare({ ...view, planned }, s, 1);
        })
        .map((s) => ({
          s,
          room: Math.min(
            99,
            ...groupsOf(s).flatMap(([g, v]) =>
              v >= FULL && view.floor[g] !== undefined
                ? [(planned[g] ?? 0) - view.floor[g]!]
                : [],
            ),
          ),
        }))
        .sort(
          (a, b) =>
            Number(a.s.role === "main") - Number(b.s.role === "main") ||
            (legPlace ? Number(b.s.leg) - Number(a.s.leg) : 0) ||
            b.room - a.room ||
            left.get(b.s.slot_id)! - left.get(a.s.slot_id)! ||
            (a.s.slot_id < b.s.slot_id ? -1 : 1),
        )[0]?.s;
      if (next === undefined) break;
      const to = left.get(next.slot_id)! - 1;
      left.set(next.slot_id, to);
      sets[next.slot_id] = to;
      if (next.leg) legsNow -= 1;
      for (const [g, v] of groupsOf(next)) planned[g] = (planned[g] ?? 0) - v;
    }
  }
  return moves.sort((a, b) => a.cost - b.cost);
}
