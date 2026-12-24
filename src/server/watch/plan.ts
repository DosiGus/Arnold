/**
 * The plan for the watch in parts (07 D-22, UMSETZUNG §3.2).
 *
 * GET /plan is a directory (plan version, next day, per day id, name,
 * exercise count, minutes and the ETag of that day). GET /plan/sessions/{id}
 * is one day: every exercise once in a catalog, items point at it by index,
 * sets run-length encoded. GET /plan/recent lists up to ten recently trained
 * exercises for "add exercise".
 *
 * Nothing is computed here: proposals come from proposeSession (progression,
 * else last time, else plan), the next day from nextSession, alternatives
 * from planAlternatives (the plan card's list), steps from weightStep. Unknown values stay unknown
 * (null, and named in `x`), never 0.
 */
import { createHash } from "node:crypto";
import {
  isCardioWorkout,
  strengthTrainingView,
} from "../../shared/arnold-schema-v1.js";
import type { BodyArea } from "../../shared/onboarding-contract.js";
import type {
  ArnoldDataset,
  ArnoldExercise,
  ArnoldPlanItem,
} from "../../shared/arnold-schema-v1.js";
import type {
  ProposedExercise,
  ProposedSet,
  SessionProposal,
} from "../../shared/workout-contract.js";
import {
  WATCH_PLAN_BUDGET_BYTES,
  WatchPlanAckRequestSchema,
  WatchPlanAckResponseSchema,
  WatchPlanDirectorySchema,
  WatchPlanRecentSchema,
  WatchPlanSessionSchema,
  type WatchCatalogEntry,
  type WatchPlanDirectory,
  type WatchPlanSession,
} from "../../shared/watch-contract.js";
import { prepareAnalyticsInput } from "../../analytics/eligibility.js";
import { nextSession } from "../../analytics/home.js";
import { localDayOrNull } from "../reference-day.js";
import {
  adjustmentBudget,
  minutesWithin,
  trainingView,
} from "../plan/adjustment-rules.js";
import { planAlternatives } from "../plan/swaps.js";
import { weightStep } from "../../analytics/progression.js";
import {
  exerciseGoalMarks,
  type ExerciseGoalMark,
} from "../../analytics/goals.js";
import { WARMUP_BASE_MIN } from "../../analytics/planner/constants.js";
import { traitsOf } from "../../analytics/planner/exercise-traits.js";
import type { SessionTimeInput } from "../../analytics/planner/types.js";
import {
  pastSessions,
  proposeActivePlan,
  proposeExercise,
} from "../workout/proposal.js";
import type { DatabaseArnoldRuntime } from "../db/runtime.js";
import { LOAD_SUFFIX, lastTimeText, progressionHint } from "./i18n.js";
import {
  WatchApiError,
  watchEnvelope,
  type WatchCall,
  type WatchLanguage,
  type WatchReply,
  type WatchRoute,
} from "./router.js";

/** Rest when the plan names none, as in the plan editor. */
export const DEFAULT_REST_S = 120;
export const MAX_ALTERNATIVES = 3;
export const MAX_RECENT = 10;

type SetRun = WatchCatalogEntry["s"][number];

const grams = (kg: number) => Math.round(kg * 1000);

/**
 * [count, reps, load_g, side?]; side is left out for "both" (D-22). A hold
 * exercise carries its seconds as repetitions (Teil 4.10 Nr. 12): an old watch
 * reads those, a new one reads `hs` of the item.
 */
export function encodeRuns(
  sets: readonly ProposedSet[],
  repsUnknown: boolean,
): SetRun[] {
  const runs: SetRun[] = [];
  let key = "";
  for (const set of sets) {
    const reps = repsUnknown ? null : (set.duration_s ?? set.reps);
    const load = set.load_kg === null ? null : grams(set.load_kg);
    const next = JSON.stringify([reps, load, set.side]);
    const last = runs.at(-1);
    if (last && next === key) {
      last[0] += 1;
      continue;
    }
    key = next;
    runs.push(
      set.side === "both"
        ? [1, reps, load]
        : ([1, reps, load, set.side] as unknown as SetRun),
    );
  }
  return runs;
}

/** The goal on the wire; a weight in another load convention is left out. */
function watchGoal(
  mark: ExerciseGoalMark | undefined,
  basis: ProposedExercise["conventions"]["load_basis"],
): WatchCatalogEntry["gl"] {
  if (!mark || (mark.kind === "exercise_load" && mark.load_basis !== basis))
    return undefined;
  const load = mark.kind === "exercise_load";
  const value = (v: number) => (load ? grams(v) : Math.round(v));
  return {
    u: load ? "g" : "reps",
    t: value(mark.target_value),
    ...(mark.current_value === null ? {} : { b: value(mark.current_value) }),
    ...(mark.progress === null ? {} : { p: Math.round(mark.progress * 1000) }),
  };
}

function catalogEntry(
  exercise: ArnoldExercise,
  proposal: ProposedExercise,
  lang: WatchLanguage,
  mark: ExerciseGoalMark | undefined,
): WatchCatalogEntry {
  const { load_basis, reps_basis } = proposal.conventions;
  const suffix = LOAD_SUFFIX[lang][load_basis];
  const goal = watchGoal(mark, load_basis);
  return {
    id: exercise.exercise_id,
    n: (lang === "en" ? exercise.name_en : null) ?? exercise.name_de,
    g: grams(weightStep(exercise.equipment, load_basis)),
    l: { b: load_basis, ...(suffix ? { s: suffix } : {}) },
    ...(reps_basis === "per_side" ? { rb: "per_side" as const } : {}),
    s: encodeRuns(proposal.sets, proposal.missing.includes("reps")),
    ...(goal ? { gl: goal } : {}),
  };
}

function activePlan(dataset: ArnoldDataset) {
  const plan = dataset.plans.find((p) => p.status === "active");
  const proposals = plan ? proposeActivePlan(dataset) : [];
  if (!plan || !proposals.length)
    throw new WatchApiError("NO_ACTIVE_PLAN", 404);
  return { plan, proposals };
}

function sessionBody(
  dataset: WatchPlanData,
  proposal: SessionProposal,
  lang: WatchLanguage,
): WatchPlanSession {
  const exercises = new Map(dataset.exercises.map((e) => [e.exercise_id, e]));
  const items = new Map<string, ArnoldPlanItem>(
    dataset.planItems.map((i) => [i.plan_item_id, i]),
  );
  const goals = exerciseGoalMarks(dataset);
  const cat: WatchCatalogEntry[] = [];
  const index = new Map<string, number>();
  const add = (exercise: ArnoldExercise, proposed: ProposedExercise) => {
    const known = index.get(exercise.exercise_id);
    if (known !== undefined) return known;
    index.set(exercise.exercise_id, cat.length);
    cat.push(
      catalogEntry(exercise, proposed, lang, goals.get(exercise.exercise_id)),
    );
    return cat.length - 1;
  };
  const planned = proposal.exercises.flatMap((proposed) => {
    const exercise = exercises.get(proposed.exercise_id);
    const item = proposed.plan_item_id
      ? items.get(proposed.plan_item_id)
      : undefined;
    return exercise && item ? [{ proposed, exercise, item }] : [];
  });
  // Planned exercises first, with their own proposal; an exercise that is
  // also someone's alternative must not get the alternative's proposal. An
  // exercise planned twice on one day keeps its first position's proposal.
  const main = planned.map(({ exercise, proposed }) => add(exercise, proposed));
  const sessionItems = planned.map(({ proposed, exercise, item }, i) => {
    // The card's list, so both say the same. The watch keeps the unit of the
    // position: a hold instead of repetitions would count ten seconds.
    const alternatives = planAlternatives(dataset, item, {
      limit: MAX_ALTERNATIVES,
      ...(dataset.spared ? { spared: dataset.spared } : {}),
      sameMeasure: true,
    }).map((alt) => add(alt, proposeExercise(dataset, alt, undefined)));
    const last = pastSessions(dataset, exercise.exercise_id, {
      position: item,
    })[0];
    const hint = progressionHint(proposed.progression, lang);
    const lastText = last
      ? lastTimeText(last.sets, proposed.conventions.load_basis, lang)
      : undefined;
    const lo = item.rep_min ?? item.rep_max,
      hi = item.rep_max ?? item.rep_min;
    return {
      id: item.plan_item_id,
      c: main[i]!,
      r: item.rest_seconds ?? DEFAULT_REST_S,
      rr: lo !== null && hi !== null ? ([lo, hi] as [number, number]) : null,
      ...(proposed.missing.length ? { x: proposed.missing } : {}),
      ...(proposed.target_seconds !== undefined
        ? { hs: proposed.target_seconds }
        : {}),
      ...(item.superset_group !== undefined ? { sg: item.superset_group } : {}),
      ...(proposed.warmup?.length
        ? {
            w: proposed.warmup.map((step): [number, number] => [
              step.reps,
              grams(step.load_kg),
            ]),
          }
        : {}),
      ...(hint ? { h: hint } : {}),
      ...(lastText ? { l: lastText } : {}),
      ...(item.notes?.trim() ? { n: item.notes.trim() } : {}),
      ...(alternatives.length ? { a: alternatives } : {}),
    };
  });
  return WatchPlanSessionSchema.parse({
    ...watchEnvelope(),
    p: proposal.plan_version_id,
    id: proposal.session_id,
    n: proposal.session_name,
    cat,
    items: sessionItems,
  });
}

/** One day of the active plan. */
export function buildSession(
  dataset: WatchPlanData,
  sessionId: string,
  lang: WatchLanguage,
): WatchPlanSession {
  const { proposals } = activePlan(dataset);
  const proposal = proposals.find((p) => p.session_id === sessionId);
  // A day that is no longer in the plan: the watch reloads the directory.
  if (!proposal) throw new WatchApiError("VALIDATION_ERROR", 404);
  return sessionBody(dataset, proposal, lang);
}

/** A strong ETag over the exact response bytes. */
export function etagOf(body: unknown): string {
  return `"${createHash("sha256").update(JSON.stringify(body)).digest("hex")}"`;
}

const ALL = {
  from: null,
  to: null,
  exercise_ids: null,
  plan_version_ids: null,
  session_ids: null,
  workout_ids: null,
  set_types: null,
  workout_statuses: null,
} as const;

/** Planned exercise of the time model, from a catalog row (traits, F63). */
function plannerExercise(exercise: ArnoldExercise) {
  return {
    exercise_id: exercise.exercise_id,
    name_de: exercise.name_de,
    status: exercise.status,
    family_key: exercise.family_key,
    muscle_group: exercise.primary_muscle,
    primary_muscles: [...(exercise.primary_muscles ?? [])],
    secondary_muscles: [...(exercise.secondary_muscles ?? [])],
    mechanic: exercise.mechanic ?? null,
    kind: exercise.kind ?? null,
    level: exercise.level ?? null,
    // Only the barbell matters for the time model (changeover); the label is
    // free text, so it is read the way the plan editor words it.
    needs: /langhantel|barbell/i.test(exercise.equipment) ? ["barbell"] : [],
    default_execution_mode: exercise.default_execution_mode,
  };
}

/**
 * Way v2: the minutes of one day from the single time model (OR-22, whole
 * minutes rounded up). The watch knows no budget, no combined run and no
 * mobility, so those stay out; the finisher is the longest one the plan names.
 * null when a position is unknown (never a guess). A session of a running
 * adjustment reads like on its card: against the minutes it was cut to.
 */
function sessionMinutesV2(
  dataset: ArnoldDataset,
  proposal: SessionProposal,
): number | null {
  const exercises = new Map(dataset.exercises.map((e) => [e.exercise_id, e]));
  const items = new Map(dataset.planItems.map((i) => [i.plan_item_id, i]));
  const rows: SessionTimeInput["items"] = [];
  const finishers: number[] = [];
  for (const proposed of proposal.exercises) {
    const exercise = exercises.get(proposed.exercise_id);
    const item = proposed.plan_item_id
      ? items.get(proposed.plan_item_id)
      : undefined;
    if (!item) continue;
    if (item.cardio_finisher_min !== undefined)
      finishers.push(item.cardio_finisher_min);
    const traits = exercise ? traitsOf(plannerExercise(exercise)) : null;
    rows.push({
      plan_item_id: item.plan_item_id,
      // A plan item with a hold time is a hold, also for an own exercise.
      traits:
        traits && item.target_seconds !== undefined
          ? { ...traits, measure: "seconds" as const }
          : traits,
      role: item.exercise_role ?? null,
      // A one-sided exercise lists both sides; the model doubles the work.
      sets: proposed.missing.includes("sets")
        ? null
        : proposed.sets.filter((s) => s.side !== "right").length,
      reps_min: item.rep_min,
      reps_max: item.rep_max,
      target_seconds: item.target_seconds ?? null,
      rest_seconds: item.rest_seconds,
      superset_group: item.superset_group ?? null,
      exercise_order: item.exercise_order,
    });
  }
  const adjustment = dataset.planAdjustments.find((a) =>
    proposal.exercises.some(
      (e) =>
        items.get(e.plan_item_id ?? "")?.plan_version_id === a.plan_version_id,
    ),
  );
  return minutesWithin(
    {
      items: rows,
      warmup_sets_main: null,
      general_warmup_min: WARMUP_BASE_MIN,
      cardio_finisher_min: finishers.length ? Math.max(...finishers) : null,
      mobility_after_min: null,
      combine_run_min: null,
      budget_min: null,
    },
    adjustment ? adjustmentBudget(adjustment) : null,
  );
}

/** What the plan routes read: the data and, per cardio session, when it was last done. */
export type WatchPlanData = ArnoldDataset & {
  readonly cardioDone?: ReadonlyMap<string, string>;
  /** The areas spared today; absent = those the plan was built with. */
  readonly spared?: readonly BodyArea[];
};

/** The own cardio sessions of the active plan (at most seven). */
function cardioOf(dataset: WatchPlanData, planVersionId: string) {
  return (dataset.planCardioSessions ?? [])
    .filter((c) => c.plan_version_id === planVersionId && c.status === "active")
    .sort((a, b) => a.session_order - b.session_order)
    .slice(0, 7)
    .map((c) => ({
      ...(c.preferred_weekday !== undefined ? { wd: c.preferred_weekday } : {}),
      m: c.minutes,
      int: c.intensity,
      mod: c.modality,
      o: c.session_order,
      ...(dataset.cardioDone?.has(c.session_id)
        ? { ld: dataset.cardioDone.get(c.session_id)! }
        : {}),
    }));
}

/** Minutes of easy cardio after a strength day (the longest one the plan names). */
function finisherOf(dataset: ArnoldDataset, proposal: SessionProposal) {
  const minutes = dataset.planItems.flatMap((i) =>
    i.plan_version_id === proposal.plan_version_id &&
    i.session_id === proposal.session_id &&
    i.status === "active" &&
    i.cardio_finisher_min !== undefined
      ? [i.cardio_finisher_min]
      : [],
  );
  return minutes.length ? { cf: Math.max(...minutes) } : {};
}

/** The usual weekday of a strength day and, for the next one, when it was last done. */
function weekdayOf(
  dataset: ArnoldDataset,
  proposal: SessionProposal,
  isNext: boolean,
) {
  const wd = dataset.planItems.find(
    (i) =>
      i.plan_version_id === proposal.plan_version_id &&
      i.session_id === proposal.session_id &&
      i.status === "active" &&
      i.preferred_weekday !== undefined,
  )?.preferred_weekday;
  if (wd === undefined) return {};
  const done = isNext
    ? dataset.workouts
        .filter(
          (w) =>
            w.status === "completed" && w.session_id === proposal.session_id,
        )
        .map((w) => w.workout_date_local)
        .sort()
        .at(-1)
    : undefined;
  return { wd, ...(done ? { ld: done } : {}) };
}

/**
 * The directory without envelope and mark, in one language. `cardio` appears
 * only when the plan has cardio sessions, so a plan without them hashes and
 * reads exactly as before.
 */
function directoryCore(
  dataset: WatchPlanData,
  lang: WatchLanguage,
  today: string | null,
  zone: string | null,
) {
  const { plan, proposals } = activePlan(dataset);
  const next = nextSession(prepareAnalyticsInput(dataset, ALL), today, zone);
  const nextId =
    next && proposals.some((p) => p.session_id === next.session_id)
      ? next.session_id
      : proposals[0]!.session_id;
  const days = proposals.map((proposal) => ({
    id: proposal.session_id,
    n: proposal.session_name,
    c: proposal.exercises.length,
    // 07 D-27; unknown set counts make it null, never a guess. Way v2 asks the
    // single time model instead (W5-03).
    m: sessionMinutesV2(dataset, proposal),
    tag: etagOf(sessionBody(dataset, proposal, lang)),
    ...finisherOf(dataset, proposal),
    ...weekdayOf(dataset, proposal, proposal.session_id === nextId),
  }));
  const head = {
    p: plan.plan_version_id,
    next: nextId,
    days,
  };
  // The cardio list is display only: it gives way before the strength days
  // when the directory would leave its byte budget (D-22).
  const cardio = cardioOf(dataset, plan.plan_version_id);
  const size = (list: unknown[]) =>
    Buffer.byteLength(
      JSON.stringify({
        ...watchEnvelope(),
        ...head,
        v: "0".repeat(16),
        cr: 1,
        ...(list.length ? { cardio: list } : {}),
      }),
      "utf8",
    );
  while (cardio.length && size(cardio) > WATCH_PLAN_BUDGET_BYTES.directory)
    cardio.pop();
  return { ...head, ...(cardio.length ? { cardio } : {}) };
}

/**
 * UX-007: the plan mark over exactly what the watch loads: the directory,
 * whose per-day tags cover every day's content (exercises, proposals, "last
 * time"). Always computed in German, so a watch in English confirms the same
 * mark. Throws `NO_ACTIVE_PLAN` like the directory. Pure: no clock, no I/O: the day
 * comes in, and the mark moves with it only when another session is next.
 */
export function planMark(
  dataset: WatchPlanData,
  /** The watch's local day; only `next` can change with it. */
  today: string | null = null,
  /** The zone that day was read in. */
  zone: string | null = null,
): string {
  return createHash("sha256")
    .update(JSON.stringify(directoryCore(dataset, "de", today, zone)))
    .digest("hex")
    .slice(0, 16);
}

/** The directory: every day with its own ETag, the next day and the mark. */
export function buildDirectory(
  dataset: WatchPlanData,
  lang: WatchLanguage,
  today: string | null = null,
  zone: string | null = null,
): WatchPlanDirectory {
  const core = directoryCore(dataset, lang, today, zone);
  return WatchPlanDirectorySchema.parse({
    ...watchEnvelope(),
    p: core.p,
    next: core.next,
    v: planMark(dataset, today, zone),
    // Not part of the mark: it says what this server can do, not what the plan is.
    cr: 1,
    days: core.days,
    ...(core.cardio ? { cardio: core.cardio } : {}),
  });
}

/** Up to ten recently trained exercises with last time's sets. */
export function buildRecent(dataset: ArnoldDataset, lang: WatchLanguage) {
  const exercises = new Map(dataset.exercises.map((e) => [e.exercise_id, e]));
  const workouts = dataset.workouts
    .filter((w) => w.status === "completed")
    .sort(
      (a, b) =>
        b.workout_date_local.localeCompare(a.workout_date_local) ||
        b.created_at_utc.localeCompare(a.created_at_utc),
    );
  const ids: string[] = [];
  for (const workout of workouts) {
    for (const set of dataset.sets
      .filter(
        (s) =>
          s.workout_id === workout.workout_id &&
          s.status === "active" &&
          s.set_type === "working",
      )
      .sort((a, b) => a.exercise_order - b.exercise_order))
      if (
        !ids.includes(set.exercise_id) &&
        exercises.get(set.exercise_id)?.status === "active"
      )
        ids.push(set.exercise_id);
    if (ids.length >= MAX_RECENT) break;
  }
  const goals = exerciseGoalMarks(dataset);
  return WatchPlanRecentSchema.parse({
    ...watchEnvelope(),
    cat: ids.slice(0, MAX_RECENT).map((id) => {
      const exercise = exercises.get(id)!;
      return catalogEntry(
        exercise,
        proposeExercise(dataset, exercise, undefined),
        lang,
        goals.get(id),
      );
    }),
  });
}

/**
 * What the watch plan routes read: the strength view of the data, plus the
 * plan's own cardio sessions and when each was last done. A plan without
 * cardio gives exactly the plain strength view.
 */
export function watchPlanView(
  dataset: ArnoldDataset,
  spared: readonly BodyArea[] | null = null,
): WatchPlanData {
  const view = strengthTrainingView(dataset);
  const strength: WatchPlanData = spared ? { ...view, spared } : view;
  const cardio = dataset.planCardioSessions;
  if (!cardio?.length) return strength;
  const done = new Map<string, string>();
  for (const w of dataset.workouts)
    if (
      isCardioWorkout(w) &&
      w.status === "completed" &&
      w.session_id !== null &&
      w.workout_date_local > (done.get(w.session_id) ?? "")
    )
      done.set(w.session_id, w.workout_date_local);
  return Object.freeze({
    ...strength,
    planCardioSessions: cardio,
    ...(done.size ? { cardioDone: done } : {}),
  });
}

/** The user's data, after the same setup gate the tools use. */
export async function dataFor(runtime: DatabaseArnoldRuntime, call: WatchCall) {
  const context = call.principal!.context;
  const user = await runtime.forUser(context);
  if (await user.onboarding.setupRequired(context))
    throw new WatchApiError("SETUP_REQUIRED", 409);
  // The strength routes never see runs or planned workouts (RUN-003). A
  // running adjustment for a while stands in for the plan (UX-008), so its
  // sessions reach the watch and the plan mark moves with it.
  const now = runtime.options.now
    ? new Date(runtime.options.now())
    : new Date();
  const dataset = await user.store.read();
  const spared = await user.onboarding.sparedToday(dataset, context);
  return trainingView(watchPlanView(dataset, spared), now);
}

/** Calendar day and zone of the paired watch; null when the zone is not known. */
async function watchToday(
  runtime: DatabaseArnoldRuntime,
  call: WatchCall,
): Promise<[day: string | null, zone: string | null]> {
  const { context, deviceId } = call.principal!;
  const zone = await runtime.options.db.asUser(
    context.userId,
    async (c) =>
      (
        await c.query<{ timezone: string | null }>(
          "select timezone from arnold.watch_devices where user_id = $1 and device_id = $2 and status = 'active'",
          [context.userId, deviceId],
        )
      ).rows[0]?.timezone,
  );
  const now = runtime.options.now
    ? new Date(runtime.options.now())
    : new Date();
  const day = localDayOrNull(now, zone);
  return [day, day === null ? null : zone!];
}

/** 304 when the watch already has exactly this body. */
function withETag(call: WatchCall, body: unknown): WatchReply {
  const tag = etagOf(body);
  const headers = { ETag: tag, Vary: "Accept-Language" };
  const sent = call.headers["if-none-match"];
  return sent === tag ? { status: 304, headers } : { body, headers };
}

/**
 * UX-007: the watch confirms the mark of a plan it has completely loaded.
 * Stored per device (both ids from the token) with the time; any well-formed
 * mark is kept as sent, so a mark that is no longer current stays "pending".
 * MOB-006: the optional mobility mark `mv` is stored with it; without `mv` (an
 * older app) the stored one stays as it was.
 */
async function acknowledge(
  runtime: DatabaseArnoldRuntime,
  call: WatchCall,
): Promise<WatchReply> {
  const parsed = WatchPlanAckRequestSchema.safeParse(call.body);
  if (!parsed.success)
    throw new WatchApiError("VALIDATION_ERROR", 422, false, {}, "schema");
  const { userId } = call.principal!.context;
  const deviceId = call.principal!.deviceId;
  await runtime.options.db.asUser(userId, (c) =>
    c.query(
      `insert into arnold.watch_plan_receipts (user_id, device_id, plan_mark, mobility_mark, confirmed_at)
       values ($1, $2, $3, $4, now())
       on conflict (user_id, device_id)
       do update set plan_mark = excluded.plan_mark,
                     mobility_mark = coalesce(excluded.mobility_mark, watch_plan_receipts.mobility_mark),
                     confirmed_at = excluded.confirmed_at`,
      [userId, deviceId, parsed.data.v, parsed.data.mv ?? null],
    ),
  );
  return {
    body: WatchPlanAckResponseSchema.parse({
      ...watchEnvelope(),
      v: parsed.data.v,
    }),
  };
}

export function planRoutes(runtime: DatabaseArnoldRuntime): WatchRoute[] {
  return [
    {
      method: "GET",
      path: "/plan",
      handler: async (call) =>
        withETag(
          call,
          buildDirectory(
            await dataFor(runtime, call),
            call.lang,
            ...(await watchToday(runtime, call)),
          ),
        ),
    },
    {
      method: "GET",
      path: "/plan/sessions/:session_id",
      handler: async (call) =>
        withETag(
          call,
          buildSession(
            await dataFor(runtime, call),
            call.params.session_id ?? "",
            call.lang,
          ),
        ),
    },
    {
      method: "GET",
      path: "/plan/recent",
      handler: async (call) =>
        withETag(call, buildRecent(await dataFor(runtime, call), call.lang)),
    },
    {
      method: "POST",
      path: "/plan/ack",
      handler: (call) => acknowledge(runtime, call),
    },
  ];
}
