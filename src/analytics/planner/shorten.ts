/**
 * Shortening of an existing strength session to the minutes at hand (ARN-WP,
 * W6-01; F64 steps 1 to 8, F65, R-F64-02, R-F65-01, R-F65-04, AB-45, AB-46,
 * G-18, U-b-3, Handbuch 4.5). Pure and deterministic: no clock, no I/O, no
 * randomness. The same request always gives the same result (R-F65-01); the
 * model never chooses exercises. Nobody calls it on the v1 path (W6-02 does
 * in v2).
 *
 * Method: one fixed list of cuts in the order of F64. Before each single cut
 * the time model (`estimateSessionTime`, the only time model) is asked whether
 * the session already fits `available_min`; the first cut that makes it fit
 * ends the run. Because the list does not depend on the minutes, fewer
 * minutes only apply a longer prefix of it: more minutes never give less
 * content (monotone). Cuts only lower sets, drop exercises, or reduce
 * finisher, warm-up and rest; nothing is added, so the leg load can only
 * fall. The scope (`week`, `month`, `range`) does not change the result of one
 * session (R-F65-02); only `today` and a time the user named cut on until it
 * fits: the caller shortens every session of the period with the same minutes.
 */
import {
  MAIN_GROUPS,
  MAIN_GROUPS_LEG_SPLIT,
  REST_MIN_S,
  REST_SECONDS,
  SETS_BELOW_MINIMUM_HINT,
  SHORTEN_MIN_STRENGTH_MIN,
  SLOT_SETS_FLOOR,
  SUPERSET_INTRA_REST_S,
  TIME_PLANNER_TARGET,
  WARMUP_SHORT_MIN,
  type NumberPair,
} from "./constants.js";
import { estimateSessionTime } from "./session-time.js";
import { fractionalSets, volumeGroupOf } from "./set-count.js";
import type {
  CountedItem,
  Pattern,
  SessionTimeEstimate,
  SessionTimeInput,
  ShortenRequest,
  ShortenResult,
  VolumeGroup,
} from "./types.js";

type Item = SessionTimeInput["items"][number];
type StepNo = ShortenResult["steps"][number]["step"];

const lowerOf = (v: number | NumberPair): number =>
  typeof v === "number" ? v : Math.min(v[0], v[1]);

/** Time of the strength block in minutes without rounding; null while unknown (OR-108: extras never count). */
function totalOf(estimate: SessionTimeEstimate): number | null {
  const p = estimate.parts;
  if (p.work === null || p.rest === null) return null;
  return p.warmup + p.work + p.rest + p.changeover;
}

/** Antagonist pairs of F64 step 4: push/pull and knee extension/flexion. */
function antagonists(a: Pattern, b: Pattern): boolean {
  const push = (p: Pattern) => p === "push_horizontal" || p === "push_vertical";
  const pull = (p: Pattern) => p === "pull_horizontal" || p === "pull_vertical";
  if ((push(a) && pull(b)) || (pull(a) && push(b))) return true;
  return (
    (a === "knee_extension" && b === "knee_flexion") ||
    (a === "knee_flexion" && b === "knee_extension")
  );
}

const copyItem = (item: Item): Item => ({ ...item });

const echo = (items: readonly Item[]): ShortenResult["items"] =>
  [...items]
    .sort((a, b) => a.exercise_order - b.exercise_order)
    .map((i) => ({
      plan_item_id: i.plan_item_id,
      sets: i.sets,
      rest_seconds: i.rest_seconds,
      superset_group: i.superset_group,
    }));

export function shorten(request: ShortenRequest): ShortenResult {
  const { session, available_min: available } = request;
  const estimateOf = (
    items: readonly Item[],
    warmup: number,
    cardio: number | null,
    mobility: number | null,
  ): SessionTimeEstimate =>
    estimateSessionTime({
      ...session,
      items: items as Item[],
      general_warmup_min: warmup,
      cardio_finisher_min: cardio,
      mobility_after_min: mobility,
      budget_min: available,
    });

  const original = estimateOf(
    session.items,
    session.general_warmup_min,
    session.cardio_finisher_min,
    session.mobility_after_min,
  );
  const untouched = (
    status: ShortenResult["status"],
    offer: ShortenResult["offer"],
  ): ShortenResult => ({
    status,
    items: echo(session.items),
    dropped: [],
    steps: [],
    general_warmup_min: session.general_warmup_min,
    cardio_finisher_min: session.cardio_finisher_min,
    mobility_moved: false,
    estimate: original,
    fits:
      original.budget_ratio !== null
        ? original.budget_ratio <= TIME_PLANNER_TARGET
        : false,
    offer,
  });

  // G-18, R-F65-07: below the limit there is no strength session.
  if (!(available >= SHORTEN_MIN_STRENGTH_MIN)) {
    return { ...untouched("no_strength_session", "mobility"), fits: false };
  }
  // Unknown is not 0: without sets or traits the time is unknown, so no cut
  // can be measured and none is made.
  if (original.minutes === null)
    return { ...untouched("unchanged", null), fits: false };

  let items = session.items.map(copyItem);
  let warmup = session.general_warmup_min;
  const cardio = session.cardio_finisher_min;
  const mobility = session.mobility_after_min;
  const dropped: string[] = [];
  const stepIds = new Map<StepNo, string[]>();
  const note = (step: StepNo, ids: string[] = []) => {
    const list = stepIds.get(step) ?? [];
    for (const id of ids) if (!list.includes(id)) list.push(id);
    stepIds.set(step, list);
  };

  const estimate = () => estimateOf(items, warmup, cardio, mobility);
  const over = (): boolean => {
    const ratio = estimate().budget_ratio;
    return ratio === null || ratio > TIME_PLANNER_TARGET;
  };
  const total = (): number => totalOf(estimate()) ?? Number.POSITIVE_INFINITY;

  // ----------------------------------------------------------- protections
  const strengthGoal = request.goal === "strength";
  const focus = new Set(request.focus_muscle_groups);
  const preferred = new Set(request.preferred_exercise_ids);
  const musclesOf = (id: string) =>
    request.muscles[id] ?? { primary: [], secondary: [] };
  const exerciseOf = (item: Item): string => item.traits?.exercise_id ?? "";
  const isMain = (item: Item): boolean => item.role === "main";
  const isCompound = (item: Item): boolean => item.traits?.compound === true;
  /** R-F64-02: a focus group is never cut (muscle or its volume group). */
  const isFocus = (item: Item): boolean =>
    musclesOf(exerciseOf(item)).primary.some(
      (m) =>
        focus.has(m) ||
        focus.has(volumeGroupOf(m, request.leg_split) ?? "") ||
        focus.has(volumeGroupOf(m, false) ?? ""),
    );
  const mainGroups: readonly VolumeGroup[] = request.leg_split
    ? MAIN_GROUPS_LEG_SPLIT
    : MAIN_GROUPS;
  const countedOf = (list: readonly Item[]): CountedItem[] =>
    list.map((i) => ({
      exercise_id: exerciseOf(i),
      sets: i.sets,
      target_rir: null,
      reps_max: i.reps_max,
      target_seconds: i.target_seconds,
      warmup_drill: false,
    }));
  /**
   * AB-45, F64 step 8 limit, I-15: a cut may not push a main group below
   * `SETS_BELOW_MINIMUM_HINT` weekly sets. Sets of the other sessions that
   * are unknown (`null`) or an exercise without muscle information cannot
   * prove the limit, so such a cut is not made (unknown is not 0).
   */
  const cutAllowed = (touched: Item, after: readonly Item[]): boolean => {
    if (after.length === 0) return false;
    if (musclesOf(exerciseOf(touched)).primary.length === 0) return false;
    const before = fractionalSets(
      countedOf(items),
      musclesOf,
      request.leg_split,
    );
    const next = fractionalSets(countedOf(after), musclesOf, request.leg_split);
    for (const group of mainGroups) {
      const now = before[group] ?? 0;
      const then = next[group] ?? 0;
      if (then >= now) continue;
      const other = request.week_sets_other[group] ?? 0;
      if (request.week_sets_other[group] === null) return false;
      if (then + other < SETS_BELOW_MINIMUM_HINT) return false;
    }
    return true;
  };

  /** Last exercise first; preferred at the end of the cutting (F64 step 3). */
  const cutOrder = (list: readonly Item[]): Item[] => {
    const rank = (i: Item): number => {
      if (preferred.has(exerciseOf(i))) return 2;
      const runner =
        request.priority === "running" &&
        (i.traits?.runner_slot_types.length ?? 0) > 0;
      return runner ? 1 : 0;
    };
    return [...list].sort(
      (a, b) =>
        rank(a) - rank(b) ||
        b.exercise_order - a.exercise_order ||
        (a.plan_item_id < b.plan_item_id ? -1 : 1),
    );
  };

  const without = (list: readonly Item[], victim: Item): Item[] => {
    const rest = list
      .filter((i) => i.plan_item_id !== victim.plan_item_id)
      .map((i) => ({ ...i }));
    // A superset that lost its partner is a single exercise again.
    const groupSize = new Map<number, number>();
    for (const i of rest)
      if (i.superset_group !== null)
        groupSize.set(
          i.superset_group,
          (groupSize.get(i.superset_group) ?? 0) + 1,
        );
    for (const i of rest)
      if (
        i.superset_group !== null &&
        (groupSize.get(i.superset_group) ?? 0) < 2
      ) {
        i.superset_group = null;
        // The superset rest was only for the pair: the own rest comes back.
        const first = session.items.find(
          (o) => o.plan_item_id === i.plan_item_id,
        );
        if (first) i.rest_seconds = first.rest_seconds;
      }
    return rest;
  };
  const replaced = (list: readonly Item[], next: Item): Item[] =>
    list.map((i) => (i.plan_item_id === next.plan_item_id ? next : i));

  // ---------------------------------------------------------------- Step 1
  // OR-108: the extras (mobility, cardio finisher) are optional and never
  // count against the time, so shortening to X minutes leaves them as they
  // are; it cuts the strength block only.
  // ---------------------------------------------------------------- Step 2
  // The warm-up sets of the main lift stay (they are in the time model).
  if (over() && warmup > WARMUP_SHORT_MIN) {
    warmup = WARMUP_SHORT_MIN;
    note(2);
  }
  // ---------------------------------------------------------------- Step 3
  if (over()) {
    const droppable = cutOrder(
      items.filter((i) => !isMain(i) && !isCompound(i) && !isFocus(i)),
    );
    for (const victim of droppable) {
      if (!over()) break;
      const after = without(items, victim);
      if (!cutAllowed(victim, after)) continue;
      items = after;
      dropped.push(victim.plan_item_id);
      note(3, [victim.plan_item_id]);
    }
  }
  // ---------------------------------------------------------------- Step 4
  // AB-46: only when steps 1 to 3 did not suffice; `supersets_allowed = false`
  // blocks it; the main lift of a strength goal is never paired (R-F65-04);
  // never two exercises with a long set-up.
  if (over() && request.supersets_allowed) {
    let nextGroup =
      items.reduce((m, i) => Math.max(m, i.superset_group ?? 0), 0) + 1;
    const free = [...items]
      .filter((i) => i.superset_group === null && !(isMain(i) && strengthGoal))
      .sort((a, b) => a.exercise_order - b.exercise_order);
    const paired = new Set<string>();
    for (let a = 0; a < free.length; a += 1) {
      const first = free[a] as Item;
      if (paired.has(first.plan_item_id)) continue;
      for (let b = a + 1; b < free.length; b += 1) {
        if (!over()) break;
        const second = free[b] as Item;
        if (paired.has(second.plan_item_id)) continue;
        if (!first.traits || !second.traits) continue;
        if (!antagonists(first.traits.pattern, second.traits.pattern)) continue;
        if (first.traits.long_setup && second.traits.long_setup) continue;
        const ease = (i: Item): Item => ({
          ...i,
          superset_group: nextGroup,
          // Only ever lower: a shorter rest of the user stays.
          rest_seconds:
            i.rest_seconds === null
              ? SUPERSET_INTRA_REST_S
              : Math.min(i.rest_seconds, SUPERSET_INTRA_REST_S),
        });
        const before = total();
        const trial = replaced(replaced(items, ease(first)), ease(second));
        const trialTotal = totalOf(estimateOf(trial, warmup, cardio, mobility));
        if (trialTotal === null || !(trialTotal < before)) continue;
        items = trial;
        paired.add(first.plan_item_id);
        paired.add(second.plan_item_id);
        nextGroup += 1;
        note(4, [first.plan_item_id, second.plan_item_id]);
        break;
      }
      if (!over()) break;
    }
  }
  // ---------------------------------------------------------------- Step 5
  // Rest down to the lower end of the F36 table, never below REST_MIN_S;
  // only where it really saves time; a shorter rest of the user stays.
  if (over()) {
    for (const item of cutOrder(items).filter(
      (i) => i.superset_group === null,
    )) {
      if (!over()) break;
      if (!item.traits) continue;
      const role =
        item.role ?? (item.traits.compound ? "secondary" : "accessory");
      const row = REST_SECONDS[request.goal] as Record<
        string,
        number | NumberPair
      >;
      const floor = Math.max(
        REST_MIN_S,
        lowerOf(row[role] as number | NumberPair),
      );
      if (item.rest_seconds !== null && item.rest_seconds <= floor) continue;
      const before = total();
      const trial = replaced(items, { ...item, rest_seconds: floor });
      const trialTotal = totalOf(estimateOf(trial, warmup, cardio, mobility));
      if (trialTotal === null || !(trialTotal < before)) continue;
      items = trial;
      note(5, [item.plan_item_id]);
    }
  }
  // ---------------------------------------------------------------- Step 7
  // One set less (4 to 3, 3 to 2, never below the floor) on compounds that
  // are neither the main lift nor focus.
  if (over()) {
    const trimmable = cutOrder(
      items.filter(
        (i) =>
          !isMain(i) &&
          isCompound(i) &&
          !isFocus(i) &&
          i.sets !== null &&
          i.sets > SLOT_SETS_FLOOR,
      ),
    );
    for (const item of trimmable) {
      if (!over()) break;
      const next = { ...item, sets: (item.sets as number) - 1 };
      const after = replaced(items, next);
      if (!cutAllowed(item, after)) continue;
      items = after;
      note(7, [item.plan_item_id]);
    }
  }
  // ---------------------------------------------------------------- Step 8
  if (over()) {
    const droppable = cutOrder(
      items.filter((i) => !isMain(i) && isCompound(i) && !isFocus(i)),
    );
    for (const victim of droppable) {
      if (!over()) break;
      const after = without(items, victim);
      if (!cutAllowed(victim, after)) continue;
      items = after;
      dropped.push(victim.plan_item_id);
      note(8, [victim.plan_item_id]);
    }
  }

  // ------------------------------------------------------------- Last cuts
  // Owner 22.12.2026: "heute nur 20 Minuten" never gives a longer session.
  // When the weekly minimum and the focus held cuts back, the time wins: sets
  // of the others down to the floor, then the exercises, the first main lift
  // last with two sets. Without a main lift the first compound stays. The same
  // holds over several days for minutes the user named (`time_is_firm`); only
  // without them does the weekly minimum of a muscle count more.
  if ((request.scope === "today" || request.time_is_firm) && over()) {
    const order = [...items].sort(
      (a, b) => a.exercise_order - b.exercise_order,
    );
    const anchor =
      order.find(isMain) ?? order.find(isCompound) ?? (order[0] as Item);
    const others = () =>
      cutOrder(items.filter((i) => i.plan_item_id !== anchor.plan_item_id));
    const lowerSets = (id: string) => {
      const item = items.find((i) => i.plan_item_id === id);
      while (over()) {
        const now = items.find((i) => i.plan_item_id === item?.plan_item_id);
        if (!now || now.sets === null || now.sets <= SLOT_SETS_FLOOR) break;
        items = replaced(items, { ...now, sets: now.sets - 1 });
        note(7, [id]);
      }
    };
    const rank = (i: Item) => (isMain(i) ? 2 : isCompound(i) ? 1 : 0);
    const byRank = () => others().sort((a, b) => rank(a) - rank(b));
    for (const item of byRank()) lowerSets(item.plan_item_id);
    for (const victim of byRank()) {
      if (!over()) break;
      items = without(items, victim);
      dropped.push(victim.plan_item_id);
      note(isCompound(victim) ? 8 : 3, [victim.plan_item_id]);
    }
    lowerSets(anchor.plan_item_id);
  }

  const final = estimate();
  // A step that only touched exercises dropped later left no trace (steps 4,
  // 5 and 7 name the items they changed); steps 1, 2 and 6 name none.
  const kept = new Set(items.map((i) => i.plan_item_id));
  const steps = [...stepIds.entries()]
    .sort((a, b) => a[0] - b[0])
    .map(([step, ids]) => ({
      step,
      plan_item_ids: ids.filter(
        (id) => kept.has(id) || step === 3 || step === 8,
      ),
      named: ids.length > 0,
    }))
    .filter((s) => !s.named || s.plan_item_ids.length > 0)
    .map(({ step, plan_item_ids }) => ({ step, plan_item_ids }));
  return {
    status: steps.length > 0 ? "shortened" : "unchanged",
    items: echo(items),
    dropped,
    steps,
    general_warmup_min: warmup,
    cardio_finisher_min: cardio,
    mobility_moved: false,
    estimate: final,
    fits:
      final.budget_ratio !== null && final.budget_ratio <= TIME_PLANNER_TARGET,
    offer: null,
  };
}
