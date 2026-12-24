/**
 * Which past sets speak for a position of the plan. The same exercise can
 * stand in a week twice with different jobs (Monday 5–6 heavy, Saturday
 * 12–15 light): each position then has its own history. Positions with the
 * same repetition range share one, and so does an exercise planned once.
 *
 * Position ids change with every plan version, so positions are recognised
 * by what they ask for (the range, or the hold time), then by their session,
 * which keeps its id across versions. Pure.
 */

/** A position as far as it says what its sets are for. */
export interface PositionTargets {
  /** Null for sets that belong to no position (an extra, a swap). */
  session_id: string | null;
  rep_min: number | null;
  rep_max: number | null;
  target_seconds?: number;
}

const rangeOf = (p: PositionTargets) => {
  if (p.target_seconds !== undefined)
    return { unit: "s", lo: p.target_seconds, hi: p.target_seconds };
  const lo = p.rep_min ?? p.rep_max;
  const hi = p.rep_max ?? p.rep_min;
  return lo === null || hi === null ? null : { unit: "reps", lo, hi };
};

/**
 * How far two positions are apart; 0 is the same target. The steps: ranges
 * that overlap (first in the same session), the same session, anything else;
 * within a step the nearer range.
 */
export function positionDistance(
  a: PositionTargets,
  b: PositionTargets,
): number {
  const x = rangeOf(a);
  const y = rangeOf(b);
  if (x === null && y === null) return 0;
  const session = a.session_id !== null && a.session_id === b.session_id;
  if (x === null || y === null || x.unit !== y.unit)
    return session ? 3000 : 5000;
  if (x.lo === y.lo && x.hi === y.hi) return 0;
  const middles = Math.abs(x.lo + x.hi - y.lo - y.hi) / 2;
  const overlap = x.lo <= y.hi && y.lo <= x.hi;
  return (overlap ? (session ? 1000 : 2000) : session ? 3000 : 4000) + middles;
}

/**
 * True when sets done for the position `done` count as history of `position`:
 * no other position of the exercise in today's plan (`now`) is closer to
 * them, and none in the plan they were done under (`then`) was closer to
 * `position`. With one position in both plans that is always so.
 */
export function countsForPosition(
  position: PositionTargets,
  done: PositionTargets,
  now: readonly PositionTargets[],
  then: readonly PositionTargets[],
): boolean {
  const distance = positionDistance(done, position);
  return (
    now.every((p) => distance <= positionDistance(done, p)) &&
    then.every((p) => distance <= positionDistance(p, position))
  );
}

/** What a position asks for in weight and hold time. */
export interface StatedTargets {
  target_load_kg: number | null;
  target_seconds?: number;
}

/**
 * What the user changed about a position since it was last trained: `before`
 * is the position as it was then. A weight copied into a new version is
 * equal, so it is no change. Where no weight stood before, Arnold may have
 * filled it in: he takes the weight of the user's own training first
 * (`filled`: what that was at each moment the draft was open), so only a
 * figure that differs from all of them is the user's. If there was a moment
 * without such a weight it could be an estimate, and it does not count.
 */
export function changedTargets(
  position: StatedTargets,
  before: StatedTargets,
  filled: () => readonly (number | null)[],
): { load_kg?: number; seconds?: number } {
  const out: { load_kg?: number; seconds?: number } = {};
  const load = position.target_load_kg;
  if (load !== null && load > 0 && load !== before.target_load_kg) {
    if (
      before.target_load_kg !== null ||
      filled().every((own) => own !== null && own !== load)
    )
      out.load_kg = load;
  }
  if (
    position.target_seconds !== undefined &&
    position.target_seconds !== before.target_seconds
  )
    out.seconds = position.target_seconds;
  return out;
}

/**
 * Repetitions for the first session at a weight the user set: a harder
 * weight starts at the bottom of the range, any other keeps last time's
 * repetitions inside it. Null without a range and without a last time.
 */
export function repsAtNewLoad(input: {
  rep_min: number | null;
  rep_max: number | null;
  last_reps: number | null;
  harder: boolean;
}): number | null {
  const lo = input.rep_min ?? input.rep_max;
  const hi = input.rep_max ?? input.rep_min;
  if (lo === null || hi === null) return input.last_reps;
  if (input.harder || input.last_reps === null) return lo;
  return Math.min(hi, Math.max(lo, input.last_reps));
}
