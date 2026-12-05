/**
 * The single time model of the weekly planner (ARN-WP, W1-07; F63, R-F63-08,
 * Handbuch 4.5). Pure and deterministic: no clock, no I/O. Nobody calls it on
 * the v1 path yet (W2-05, W3-04, W5-03 and W6-01 do later).
 */
import {
  CHANGEOVER_MIN_BARBELL,
  CHANGEOVER_MIN_OTHER,
  COMBINE_TRANSITION_MIN,
  FALLBACK_SET_MIN_COMPOUND,
  FALLBACK_SET_MIN_ISOLATION,
  HOLD_WORK_EXTRA_S,
  TIME_HINT_ABOVE,
  TIME_OVERRIDABLE_ABOVE,
  UNILATERAL_WORK_FACTOR,
  WARMUP_SETS_MAIN,
  WORK_S_MAX,
  WORK_S_MIN,
  WORK_S_PER_REP,
} from "./constants.js";
import { SESSION_TIME_VERSION } from "./version.js";
import type { SessionTimeEstimate, SessionTimeInput } from "./types.js";

type Item = SessionTimeInput["items"][number];

/** Seconds of one set of work, or null when the plan does not say enough. */
function workSeconds(item: Item): number | null {
  const traits = item.traits;
  if (!traits) return null;
  const factor = traits.unilateral ? UNILATERAL_WORK_FACTOR : 1;
  if (traits.measure === "seconds") {
    // R-F63-08: hold time in real seconds plus the extra; the table value only
    // stands in when the plan item carries no target.
    const hold = item.target_seconds ?? traits.hold_s;
    return hold === null ? null : (hold + HOLD_WORK_EXTRA_S) * factor;
  }
  const bounds = [item.reps_min, item.reps_max].filter(
    (v): v is number => v !== null,
  );
  if (bounds.length === 0) return null;
  const mid = bounds.reduce((a, b) => a + b, 0) / bounds.length;
  const clamped = Math.min(
    WORK_S_MAX,
    Math.max(WORK_S_MIN, WORK_S_PER_REP * mid),
  );
  return clamped * factor;
}

/** Whole-set duration in minutes when rest_seconds is missing (U-b-24). */
const fallbackSetMin = (item: Item): number =>
  item.traits?.compound
    ? FALLBACK_SET_MIN_COMPOUND
    : FALLBACK_SET_MIN_ISOLATION;

/** Guards against float noise at the band limits (54.0 = 45 x 1.2). */
const settle = (v: number): number => Math.round(v * 1e9) / 1e9;

export function estimateSessionTime(
  input: SessionTimeInput,
): SessionTimeEstimate {
  const items = [...input.items].sort(
    (a, b) => a.exercise_order - b.exercise_order,
  );

  // Blocks: a superset group is one block, every other item its own block.
  const blocks: Item[][] = [];
  const groupAt = new Map<number, Item[]>();
  for (const item of items) {
    if (item.superset_group === null) {
      blocks.push([item]);
      continue;
    }
    let block = groupAt.get(item.superset_group);
    if (!block) {
      block = [];
      groupAt.set(item.superset_group, block);
      blocks.push(block);
    }
    block.push(item);
  }

  const unknown = new Set<string>();
  let workMin = 0;
  let restMin = 0;
  let changeoverMin = 0;

  blocks.forEach((block, index) => {
    // Rounds: the longest member decides, shorter members drop out later.
    const setsOf = block.map((i) => i.sets);
    const unknownHere = block.filter(
      (i) => i.sets === null || i.traits === null,
    );
    for (const i of unknownHere) unknown.add(i.plan_item_id);
    if (unknownHere.length > 0) return;
    const rounds = Math.max(...setsOf.map((s) => s as number));

    const knownRests = block
      .map((i) => i.rest_seconds)
      .filter((r): r is number => r !== null);
    const sharedRest = knownRests.length > 0 ? Math.max(...knownRests) : null;

    let blockWork = 0;
    let blockRest = 0;
    let blockUnknown = false;
    for (let round = 0; round < rounds; round += 1) {
      const members = block.filter((i) => (i.sets as number) > round);
      if (sharedRest === null) {
        // No rest anywhere: every set counts as a whole fallback set.
        blockWork += members.reduce((sum, i) => sum + fallbackSetMin(i), 0);
        continue;
      }
      for (const i of members) {
        if (workSeconds(i) === null) {
          blockUnknown = true;
          unknown.add(i.plan_item_id);
        }
      }
      if (blockUnknown) break;
      blockWork +=
        members.reduce((sum, i) => sum + (workSeconds(i) as number), 0) / 60;
      blockRest += sharedRest / 60;
    }
    if (blockUnknown) return;
    workMin += blockWork;
    restMin += blockRest;

    // One changeover before every block except the first (superset: one).
    if (index > 0) {
      changeoverMin += block.some((i) => i.traits?.long_setup)
        ? CHANGEOVER_MIN_BARBELL
        : CHANGEOVER_MIN_OTHER;
    }
  });

  const unknownItems = [...unknown];
  const known = unknownItems.length === 0;

  const hasMain = items.some((i) => i.role === "main");
  const warmupSets =
    input.warmup_sets_main ?? (hasMain ? Math.max(...WARMUP_SETS_MAIN) : 0);
  const warmup = input.general_warmup_min + warmupSets;
  const cardio = input.cardio_finisher_min ?? 0;
  const mobility = input.mobility_after_min ?? 0;
  const combine =
    input.combine_run_min === null
      ? 0
      : input.combine_run_min + COMBINE_TRANSITION_MIN;

  // OR-108 (TB-1): the budget covers the strength block only (warm-up, work,
  // rest, changeover). Mobility after strength, the cardio finisher and the
  // combined run are optional extras on top; `minutes` stays the whole unit.
  const strength = known ? warmup + workMin + restMin + changeoverMin : null;
  const extra = cardio + mobility + combine;
  const total = strength === null ? null : strength + extra;
  const ratio =
    strength !== null && input.budget_min !== null && input.budget_min > 0
      ? settle(strength / input.budget_min)
      : null;
  const band: SessionTimeEstimate["band"] =
    ratio === null
      ? null
      : ratio <= TIME_HINT_ABOVE
        ? "within"
        : ratio <= TIME_OVERRIDABLE_ABOVE
          ? "long"
          : "exceeded";

  return {
    minutes: total === null ? null : Math.ceil(settle(total)),
    strength_minutes: strength === null ? null : Math.ceil(settle(strength)),
    extra_minutes: Math.ceil(settle(extra)),
    parts: {
      warmup,
      work: known ? settle(workMin) : null,
      rest: known ? settle(restMin) : null,
      changeover: changeoverMin,
      cardio,
      mobility_after: mobility,
      combine_run: combine,
    },
    unknown_items: unknownItems,
    budget_ratio: ratio,
    band,
    model_version: SESSION_TIME_VERSION,
  };
}
