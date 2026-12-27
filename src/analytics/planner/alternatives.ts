/**
 * What can stand in for an exercise. The one ranking behind every swap
 * suggestion: the plan card shows the first six, the watch the first three of
 * the same list. Pure and deterministic: no I/O, no clock.
 *
 * Two questions decide. Is it the same work (`distance`: movement, muscles,
 * push or pull, trunk or shoulder part)? And does it fit here (the place in
 * the week scaffold, equipment, level, spared and avoided)? A plan without a
 * scaffold (own, imported, old) has no place and no profile: then only the
 * first question and what the plan itself already uses count.
 *
 * Nothing here is stored, so a better ranking reaches running plans at once.
 */
import { exerciseTier } from "../../shared/exercise-tiers.js";
import {
  MUSCLE_GROUP_LABEL,
  STARTER_EXERCISES,
} from "../../shared/exercise-starter-catalog.js";
import {
  equipmentOk,
  fitsMachineWish,
  fitsSlot,
  NO_JUMP_AREAS,
  protectedAreasOf,
  startsBelowEquipment,
  startsEasy,
} from "./candidates.js";
import { aboveEasyStart, harderThanAvoided } from "./ladder.js";
import { traitsOf } from "./exercise-traits.js";
import type {
  BodyArea,
  ExerciseTraits,
  Level,
  Place,
  PlannerExercise,
  PlannerProfile,
  SessionSlot,
} from "./types.js";

/** Most suggestions of the plan card; the watch takes the first three. */
export const MAX_ALTERNATIVES = 6;
/** Special variants are left out where at least this many others fit. */
const ENOUGH_OTHERS = 3;

export interface AlternativesInput {
  /** The account's exercises, own ones included. */
  catalog: readonly PlannerExercise[];
  exerciseId: string;
  /** How the position is measured; omitted: as the exercise itself. */
  measure?: "reps" | "seconds";
  /** Only what is measured alike; otherwise that merely comes first. */
  sameMeasure?: boolean;
  /** Never offered: in the session already, avoided, too hard. */
  exclude?: ReadonlySet<string>;
  /** The place of the position in the week scaffold. */
  slot?: SessionSlot | null;
  profile?: PlannerProfile | null;
  /** Where the session takes place; null: the profile's smallest set. */
  place?: Place | null;
  /** Equipment without a profile: false rules an exercise out. */
  possible?: (exercise: PlannerExercise) => boolean;
  /** Spared areas beyond the profile's. */
  spared?: readonly BodyArea[];
  /** What the plan trains: without a profile its equipment is surely there. */
  planIds?: ReadonlySet<string>;
}

const CATALOG_INDEX: ReadonlyMap<string, number> = new Map(
  STARTER_EXERCISES.map((e, i) => [e.exercise_id, i]),
);
const LEVELS: readonly Level[] = ["beginner", "intermediate", "advanced"];
const DAMAGE = ["none", "low", "medium", "high"] as const;
const levelOf = (level: string | null) =>
  Math.max(0, LEVELS.indexOf(level as Level));

const shared = (a: PlannerExercise, b: PlannerExercise) =>
  a.primary_muscles.filter((m) => b.primary_muscles.includes(m)).length;

/* ------------------------------------------------------------ same work? */

const COMPOUND_UPPER: Readonly<Record<string, "push" | "pull">> = {
  push_horizontal: "push",
  push_vertical: "push",
  pull_horizontal: "pull",
  pull_vertical: "pull",
};
const PULL_MUSCLES = ["lats", "upper_back", "traps", "biceps", "forearms"];

/** Pushing or pulling; null where it is both or neither. */
function direction(
  e: PlannerExercise,
  t: ExerciseTraits,
): "push" | "pull" | null {
  if (t.pattern !== "isolation_upper") return COMPOUND_UPPER[t.pattern] ?? null;
  if (t.delt_head === "rear") return "pull";
  const pull = e.primary_muscles.filter((m) => PULL_MUSCLES.includes(m)).length;
  if (pull === 0) return "push";
  return pull === e.primary_muscles.length ? "pull" : null;
}

/** Calf work with a bent knee trains the soleus (runner type 2). */
const isSoleus = (t: ExerciseTraits) => t.runner_slot_types.includes(2);

/** Turning the shoulder or guiding the blade is no raise and no press. */
const isShoulderDrill = (e: PlannerExercise, t: ExerciseTraits) =>
  t.pattern === "isolation_upper" &&
  (e.family_key === "rotation" || e.family_key === "stability") &&
  e.primary_muscles.includes("shoulders");

const isJumpOrLift = (e: PlannerExercise) =>
  e.kind === "power" || e.kind === "plyometric";

/** Trunk types that come close to each other. */
const SIDEWAYS: ReadonlySet<string> = new Set(["lateral", "anti_rotation"]);

/**
 * How far the work of two exercises is apart: 0 the same, up to 3 for the
 * same muscle by another movement; null when one is no substitute for the
 * other.
 */
function distance(a: PlannerExercise, b: PlannerExercise): number | null {
  const s = traitsOf(a);
  const o = traitsOf(b);
  const common = shared(a, b);
  // Jumps for jumps, throws for throws, fast lifts for fast lifts.
  if (isJumpOrLift(a) || isJumpOrLift(b)) {
    if (a.kind !== b.kind || common === 0) return null;
    if (a.family_key !== b.family_key)
      return a.kind === "power" &&
        a.family_key !== "jump" &&
        b.family_key !== "jump"
        ? 1
        : null;
    // Hops for the calves are not a jump onto a box.
    const most = Math.max(a.primary_muscles.length, b.primary_muscles.length);
    return common * 2 < most ? 2 : 0;
  }
  const from = direction(a, s);
  const to = direction(b, o);
  if (from !== null && to !== null && from !== to) return null;

  if (s.pattern === o.pattern)
    switch (s.pattern) {
      case "isolation_upper": {
        if (common === 0 || isShoulderDrill(a, s) !== isShoulderDrill(b, o))
          return null;
        if (isShoulderDrill(a, s))
          return a.family_key === b.family_key ? 0 : null;
        if (s.delt_head === o.delt_head) return 0;
        // An own exercise may not say which part of the shoulder it trains.
        return (s.derived && s.delt_head === null) ||
          (o.derived && o.delt_head === null)
          ? 1
          : null;
      }
      case "isolation_lower":
        return common ? 0 : null;
      case "knee_extension":
        // A drill for the knee (low load) builds no thighs.
        return (s.leg_damage === "low") === (o.leg_damage === "low") ? 0 : 2;
      case "calves":
        return s.derived || o.derived || isSoleus(s) === isSoleus(o) ? 0 : 1;
      case "core": {
        if (common === 0) return null;
        if (s.core_type === o.core_type) return 0;
        if (s.core_type === "posterior" || o.core_type === "posterior")
          return null;
        return s.core_type !== null &&
          o.core_type !== null &&
          SIDEWAYS.has(s.core_type) === SIDEWAYS.has(o.core_type)
          ? 1
          : 2;
      }
      case "carry":
        return common ? 0 : 1;
      case "hip_extension":
        if (common === 0) return null;
        return s.unilateral === o.unilateral ? 0 : 1;
      case "squat":
      case "hinge":
        return s.unilateral === o.unilateral ? 0 : 1;
      case "push_horizontal":
        // A dip is for the triceps, a bench press for the chest.
        return common ? 0 : 1;
      case "pull_vertical":
        return common ? 0 : null;
      default:
        return 0;
    }

  const pair = new Set<string>([s.pattern, o.pattern]);
  const is = (x: string, y: string) => pair.has(x) && pair.has(y);
  if (is("pull_vertical", "pull_horizontal"))
    return s.compound && o.compound ? 2 : null;
  if (is("push_horizontal", "push_vertical"))
    return s.compound && o.compound ? 3 : null;
  if (is("core", "carry"))
    return common && s.core_type === o.core_type ? 2 : null;
  // Rows train the rear shoulder too, where nothing closer is there.
  if (s.delt_head === "rear" && o.pattern === "pull_horizontal")
    return b.secondary_muscles.includes("shoulders") ? 3 : null;
  if (common === 0) return null;
  if (is("hinge", "hip_extension")) return 2;
  if (is("hinge", "knee_flexion") || is("hip_extension", "knee_flexion"))
    return 3;
  if (is("squat", "knee_extension")) return 2;
  if (is("core", "hip_extension"))
    return s.core_type === "posterior" || o.core_type === "posterior"
      ? 1
      : null;
  // The same muscle with one joint or with several (pec deck, bench press).
  if (pair.has("isolation_upper") && from !== null && from === to)
    return isShoulderDrill(a, s) || isShoulderDrill(b, o)
      ? null
      : s.delt_head !== null || o.delt_head !== null
        ? 3 // a press is little for the side of the shoulder
        : 2;
  return null;
}

/**
 * An own exercise nobody has classified: all there is to go by is the family
 * and the muscle group it was given as text.
 */
function distanceByGroup(
  a: PlannerExercise,
  b: PlannerExercise,
): number | null {
  if (isJumpOrLift(a) !== isJumpOrLift(b)) return null;
  if (a.family_key === b.family_key && shared(a, b) === 0) {
    // A catalog family ("press") spans the body; the group must agree then.
    if (!b.primary_muscles.length) return 0;
  }
  const word = (e: PlannerExercise) => {
    const text = e.muscle_group.trim().toLowerCase();
    return (
      Object.entries(MUSCLE_GROUP_LABEL).find(
        ([key, label]) => key === text || label.toLowerCase() === text,
      )?.[0] ?? text
    );
  };
  const group = word(a);
  if (group === "" || group === "nicht angegeben" || group !== word(b))
    return null;
  return a.family_key === b.family_key ? 0 : 1;
}

/* ------------------------------------------------------------ how alike? */

/** Body weight on a piece of equipment (inverted row under the barbell). */
const BODYWEIGHT_ONLY: ReadonlySet<string> = new Set(
  STARTER_EXERCISES.filter((e) => e.load_basis === "bodyweight_only").map(
    (e) => e.exercise_id,
  ),
);

/** Weight that goes up step by step; "machine" also stands for an ab wheel. */
function isLoaded(e: PlannerExercise, t: ExerciseTraits): boolean {
  const trunk = t.pattern === "core";
  if (!trunk && BODYWEIGHT_ONLY.has(e.exercise_id)) return false;
  return e.needs.some(
    (n) =>
      n === "cable" ||
      n === "barbell" ||
      n === "dumbbells" ||
      n === "kettlebell" ||
      (n === "machine" && (!trunk || !t.compound)),
  );
}

/** Primary muscles only one of the two has; rows count lats and back alike. */
function muscleGap(a: PlannerExercise, b: PlannerExercise): number[] {
  if (
    traitsOf(a).pattern === "pull_horizontal" &&
    traitsOf(b).pattern === "pull_horizontal"
  )
    return [0, 0];
  const common = shared(a, b);
  return [a.primary_muscles.length - common, b.primary_muscles.length - common];
}

/** Joints the other exercise loads more than this one. */
function harderAreas(s: ExerciseTraits, o: ExerciseTraits): number {
  const rank = (t: ExerciseTraits, area: string) =>
    DAMAGE.indexOf(t.area_load[area as BodyArea]?.level ?? "none");
  return Object.keys(o.area_load).filter((a) => rank(o, a) > rank(s, a)).length;
}

/** Exercises done at the same station in the same way. */
const station = (e: PlannerExercise): string => {
  const t = traitsOf(e);
  return [t.pattern, t.push_angle, t.core_type, t.delt_head, ...e.needs].join();
};

const flag = (value: boolean) => (value ? 1 : 0);

/**
 * Suggestions for one exercise, best first, at most `limit`. A longer list
 * only adds to a shorter one, so the watch and the card agree.
 *
 * Left out: what is no substitute (`distance`), the exercises of the session,
 * what the user avoids, what the equipment or the level does not allow, high
 * load on a spared area, and special variants (`on_request`) unless hardly
 * anything else is close. Then in this order: fits the place, measured alike,
 * the same work, an exercise the user asked for, a weight for a weight, core
 * before selection, and how alike the details are.
 */
export function alternativesFor(
  input: AlternativesInput,
  limit = MAX_ALTERNATIVES,
): PlannerExercise[] {
  const source = input.catalog.find((e) => e.exercise_id === input.exerciseId);
  if (!source) return [];
  const s = traitsOf(source);
  const profile = input.profile ?? null;
  const measure = input.measure ?? s.measure;
  const classified = source.primary_muscles.length > 0;
  const preferred = new Set(profile?.preferred_exercise_ids ?? []);
  const avoided = new Set(profile?.avoided_exercise_ids ?? []);
  // The planner's own limits: no harder step of what is avoided, and an easy
  // start as long as the exercise itself is one.
  const userLevel =
    input.slot?.filter.level_max ?? profile?.strength_level ?? null;
  const harder = harderThanAvoided([...avoided], userLevel);
  const easy =
    profile !== null &&
    startsEasy(profile, userLevel) &&
    !aboveEasyStart(input.exerciseId);
  const areas = [
    ...new Set([
      ...(profile ? protectedAreasOf(profile) : []),
      ...(input.spared ?? []),
    ]),
  ];
  const noJumps = areas.some((area) => NO_JUMP_AREAS.includes(area));
  // The place counts as long as the exercise on it is what the place is for:
  // after a swap the user insisted on, the exercise itself leads.
  const slot = input.slot ?? null;
  const place =
    slot !== null && slot.filter.patterns.includes(s.pattern) ? slot : null;
  const level = profile
    ? Math.max(
        levelOf(slot?.filter.level_max ?? profile.strength_level),
        levelOf(source.level),
      )
    : levelOf(source.level) + 1;
  const damage = slot
    ? Math.max(
        DAMAGE.indexOf(slot.leg_damage_max),
        DAMAGE.indexOf(s.leg_damage),
      )
    : DAMAGE.length;
  // Without a profile: the equipment the plan already uses is surely there.
  const usual = new Set(
    profile
      ? []
      : input.catalog
          .filter((e) => input.planIds?.has(e.exercise_id))
          .flatMap((e) => e.needs),
  );
  const inGym = usual.has("machine") || usual.has("cable");
  /** Needs something the plan does not use so far. */
  const elsewhere = (e: PlannerExercise) =>
    usual.size > 0 && !inGym && !e.needs.every((n) => usual.has(n));
  const atGym = profile
    ? (input.place ?? profile.environment) === "gym"
    : inGym;

  const rows: {
    exercise: PlannerExercise;
    key: number[];
    own: boolean;
    close: boolean;
  }[] = [];
  for (const other of input.catalog) {
    const id = other.exercise_id;
    if (
      id === input.exerciseId ||
      other.status !== "active" ||
      input.exclude?.has(id) ||
      avoided.has(id)
    )
      continue;
    const away =
      classified && other.primary_muscles.length
        ? distance(source, other)
        : distanceByGroup(source, other);
    if (away === null) continue;
    const o = traitsOf(other);
    const own = !CATALOG_INDEX.has(id);
    const wished = preferred.has(id);
    // An own exercise says nothing about joints: not offered where one is
    // spared, and otherwise only when it clearly is the same work.
    if (own && classified && (areas.length > 0 || away > 0)) continue;
    if (
      own &&
      classified &&
      !(other.kind === "strength" || isJumpOrLift(other))
    )
      continue;
    if (
      !wished &&
      (levelOf(other.level) > level ||
        harder.has(id) ||
        (easy && aboveEasyStart(id)))
    )
      continue;
    if (input.sameMeasure && o.measure !== measure) continue;
    if (DAMAGE.indexOf(o.leg_damage) > damage) continue;
    if (noJumps && isJumpOrLift(other)) continue;
    if (areas.some((area) => o.area_load[area]?.level === "high")) continue;
    if (profile && !equipmentOk(other, input.place ?? null, profile)) continue;
    if (
      profile &&
      !wished &&
      !fitsMachineWish(other, input.place ?? null, profile)
    )
      continue;
    if (input.possible && !input.possible(other)) continue;
    const fits = place === null || fitsSlot(place, other, o);
    // The place for jumps is planned with many small contacts: a jump onto a
    // box or a squat jump is another dose, so one tap never offers it.
    if (place?.pattern === "plyo" && !(fits && o.plyo?.contact_class === "low"))
      continue;
    // Another movement on a place the week counts on would leave it empty.
    if (
      !fits &&
      place !== null &&
      place.role !== "accessory" &&
      !place.filter.patterns.includes(o.pattern)
    )
      continue;
    const loaded = isLoaded(source, s);
    // In a gym the loaded form is the usual one; trunk and small hip work has
    // its own order.
    const wantsLoad =
      atGym && !["core", "carry", "isolation_lower"].includes(s.pattern);
    const tier = exerciseTier(id);
    const lighter = (loaded || wantsLoad) && !isLoaded(other, o);
    // Without a profile, nobody said what is there: a weight for a weight
    // counts more than equipment the plan is known to have, and a bodyweight
    // exercise, which needs none, is no better known for that. For the calves
    // the bent or straight knee counts more than the weight.
    const guess =
      profile || ["core", "carry", "isolation_lower"].includes(s.pattern)
        ? 0
        : (loaded && lighter ? (s.pattern === "calves" ? 0.5 : 1.5) : 0) +
          (elsewhere(other) ? 1 : 0);
    rows.push({
      exercise: other,
      own,
      close: away <= 1,
      key: [
        flag(!fits),
        flag(o.measure !== measure),
        // A special variant of the same work comes before another movement.
        away + (tier === "on_request" && !wished ? 2.5 : 0) + guess,
        flag(!wished),
        flag(
          profile !== null &&
            startsBelowEquipment(
              id,
              place?.reps_max ?? place?.reps_min ?? null,
              profile,
            ),
        ),
        flag(elsewhere(other)),
        s.pattern === "core"
          ? flag(loaded !== isLoaded(other, o))
          : flag(lighter),
        areas.filter((area) => o.area_load[area]?.level === "medium").length,
        flag(tier !== "core"),
        ...muscleGap(source, other),
        flag(o.push_angle !== s.push_angle),
        flag(o.compound !== s.compound),
        flag(other.default_execution_mode !== source.default_execution_mode),
        flag(
          s.runner_slot_types.length > 0 &&
            !s.runner_slot_types.some((t) => o.runner_slot_types.includes(t)),
        ),
        harderAreas(s, o),
        flag(other.family_key !== source.family_key),
        flag(
          source.secondary_muscles.length > 0 &&
            !source.secondary_muscles.some((m) =>
              other.secondary_muscles.includes(m),
            ),
        ),
        CATALOG_INDEX.get(id) ?? CATALOG_INDEX.size,
      ],
    });
  }
  rows.sort((a, b) => {
    const at = a.key.findIndex((value, i) => value !== b.key[i]);
    if (at >= 0) return a.key[at]! - b.key[at]!;
    return a.exercise.exercise_id < b.exercise.exercise_id ? -1 : 1;
  });
  // Three grips on one pulldown help nobody who finds it taken: the third row
  // comes from another station where one is just as close.
  const [first, second, third] = rows;
  if (
    first &&
    second &&
    third &&
    station(first.exercise) === station(second.exercise) &&
    station(second.exercise) === station(third.exercise)
  ) {
    const at = rows.findIndex(
      (r) =>
        station(r.exercise) !== station(first.exercise) &&
        [0, 1, 2].every((i) => r.key[i] === third.key[i]),
    );
    if (at > 2) rows.splice(2, 0, ...rows.splice(at, 1));
  }
  const usualOnes = rows.filter(
    (r) =>
      exerciseTier(r.exercise.exercise_id) !== "on_request" ||
      preferred.has(r.exercise.exercise_id),
  );
  const close = usualOnes.filter((r) => r.close).length;
  const pool = close >= ENOUGH_OTHERS ? usualOnes : rows;
  const picked = pool.slice(0, limit);
  // The user's own exercise that fits keeps the last row of the card.
  const own = pool.find((r) => r.own);
  if (own && limit > ENOUGH_OTHERS && !picked.includes(own))
    picked[picked.length - 1] = own;
  return picked.map((r) => r.exercise);
}
