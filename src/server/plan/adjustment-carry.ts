/**
 * A plan change while an adjustment for a while runs or waits (UX-008).
 *
 * An adjustment is a frozen copy made from one plan version. When another
 * version becomes active, each confirmed adjustment that is not over yet is
 * worked out again from it, by the same rules the user confirmed, and takes
 * the place of the old one in the same transaction. Three outcomes:
 *
 *   - carried:   the change counts in the adjustment, too;
 *   - ended:     none of its sessions lies on its days any more;
 *   - unchanged: it cannot be worked out again safely. It stays as it is,
 *                and the user is told until when it goes before the change.
 *
 * Swaps and removals are not stored with an adjustment, only their result.
 * They are read off the copy and count only when they give exactly this copy
 * again from its own plan. What the shorter time alone explains counts as cut
 * for time, not as left out by the user: it may come back where the changed
 * plan puts it anew, and the user is told. Pure: no clock, no I/O.
 */
import {
  ArnoldPlanAdjustmentSchema,
  ArnoldPlanVersionSchema,
  type ArnoldDataset,
  type ArnoldPlanAdjustment,
  type ArnoldPlanItem,
  type ArnoldPlanVersion,
} from "../../shared/arnold-schema-v1.js";
import { formatShortDay } from "../../shared/arnold-format.js";
import type { PlanAdjustmentEffect } from "../../shared/plan-contract.js";
import { prepareAnalyticsInput } from "../../analytics/eligibility.js";
import { nextSession } from "../../analytics/home.js";
import { addDays, daysBetween, weekStart } from "../../analytics/period.js";
import { sparingToday } from "../../analytics/planner/protect-temp.js";
import type { BodyArea } from "../../analytics/planner/types.js";
import type { EntityChange } from "../workout/infrastructure.js";
import { localDayOf } from "../reference-day.js";
import {
  adjustedSessionsV2,
  appliesAt,
  currentAdjustments,
  sessionsOfVersion,
  trainedInWeek,
  type AdjustedSession,
  type AdjustmentRequest,
} from "./adjustment-rules.js";
import { REPLACED_NOTE, temporaryPlan } from "./adjustments.js";
import { catalogForPlanner } from "./planner-profile.js";
import { highLoadSentences, sparedAreaLoads } from "./spared-areas.js";

export interface CarriedAdjustment {
  before: ArnoldPlanAdjustment;
  /** Takes its place; only with the outcome `carried`. */
  after: ArnoldPlanAdjustment | null;
  effect: PlanAdjustmentEffect;
  changes: EntityChange[];
}

type Request = AdjustmentRequest & { period: { start: string; end: string } };
type Outcome = ReturnType<typeof adjustedSessionsV2>;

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

const exercisesOf = (sessions: readonly AdjustedSession[]) =>
  new Set(sessions.flatMap((s) => s.items.map((i) => i.exercise_id)));

const weekdayOf = (session: AdjustedSession | undefined) =>
  session?.items.find((i) => i.source.preferred_weekday != null)?.source
    .preferred_weekday ?? null;

/** What makes two copies the same training, whatever their row ids. */
const contentOf = (items: readonly ArnoldPlanItem[]) =>
  items
    .map((i) =>
      JSON.stringify([
        i.session_id,
        i.exercise_order,
        i.exercise_id,
        i.target_sets,
        i.rep_min,
        i.rep_max,
        i.target_seconds ?? null,
        i.rest_seconds,
        i.target_rir ?? null,
        i.superset_group ?? null,
        i.notes === REPLACED_NOTE,
      ]),
    )
    .sort()
    .join("\n");

interface WorkedOut {
  sessions: AdjustedSession[];
  /** Exercises the copy lacked and that are in it now. */
  back: string[];
}

/** One adjustment, worked out again for `next`; null: not safely possible. */
function workOut(
  dataset: ArnoldDataset,
  a: ArnoldPlanAdjustment,
  next: ArnoldPlanVersion,
  now: Date,
  spared: readonly BodyArea[] | null,
): WorkedOut | "ended" | null {
  const exercises = new Map(dataset.exercises.map((e) => [e.exercise_id, e]));
  const catalog = new Map(
    catalogForPlanner(dataset).map((e) => [e.exercise_id, e]),
  );
  const base = dataset.plans.find(
    (p) => p.plan_version_id === a.base_plan_version_id,
  );
  if (!base) return null;
  const itemsOf = (id: string) => sessionsOfVersion(dataset.planItems, id);
  const old = itemsOf(base.plan_version_id);
  const copy = itemsOf(a.plan_version_id);
  const fresh = itemsOf(next.plan_version_id);
  if (!copy.length) return null;
  if (!fresh.length) return "ended";
  const inCopy = new Set(copy.map((s) => s.session_id));
  const month = a.kind === "month";
  const oneDay = !month && a.start_date_local === a.end_date_local;

  const trained = trainedInWeek(
    dataset.workouts,
    old,
    base.days_per_week,
    localDayOf(new Date(a.created_at_utc), a.timezone),
    a.created_at_utc,
  );
  const done = {
    week: trained.week,
    // What the copy holds was open when it was made (begun, not finished).
    session_ids: new Set(
      [...trained.session_ids].filter((id) => !inCopy.has(id)),
    ),
  };

  // Which exercises the copy speaks about, and which of them it lacks.
  const covered = month ? old : old.filter((s) => inCopy.has(s.session_id));
  const coveredIds = exercisesOf(covered);
  const copyIds = exercisesOf(copy);
  const swaps = new Map<string, string>();
  for (const session of copy)
    for (const item of session.items) {
      if (item.source.notes !== REPLACED_NOTE) continue;
      const from = covered
        .find((s) => s.session_id === session.session_id)
        ?.items.find(
          (i) => i.source.exercise_order === item.source.exercise_order,
        );
      // The month numbers its exercises anew: no telling what was swapped.
      if (month || !from) return null;
      swaps.set(from.exercise_id, item.exercise_id);
    }
  const absent = [...coveredIds].filter(
    (id) => !copyIds.has(id) && !swaps.has(id),
  );

  const run = (
    sessions: AdjustedSession[],
    plan: ArnoldPlanVersion,
    removed: readonly string[],
    due: string | null,
    only: string | null,
    unloaded: boolean,
    areas: readonly BodyArea[] | null = spared,
  ): Outcome | null => {
    const request: Request = {
      kind: a.kind,
      period: { start: a.start_date_local, end: a.end_date_local, done },
      minutes_per_session: a.minutes_per_session,
      sessions_per_week: a.sessions_per_week,
      replacements: [...swaps].map(([from_exercise_id, to_exercise_id]) => ({
        from_exercise_id,
        to_exercise_id,
      })),
      remove_exercise_ids: removed,
      lighter: a.lighter === true,
      unloaded_reps: unloaded,
    };
    try {
      return adjustedSessionsV2(
        sessions,
        exercises,
        request,
        due,
        {
          goal: plan.goal_key ?? null,
          scaffold:
            plan.week_scaffold?.kind === "planned"
              ? {
                  ...plan.week_scaffold,
                  profile: sparingToday(plan.week_scaffold.profile, areas),
                }
              : null,
          catalog,
        },
        only,
      );
    } catch {
      return null;
    }
  };

  // The copy again, from its own plan. A month does not say where it began.
  const only = oneDay && copy.length === 1 ? copy[0]!.session_id : null;
  const wanted = contentOf(
    dataset.planItems.filter(
      (i) => i.plan_version_id === a.plan_version_id && i.status === "active",
    ),
  );
  const starts = month
    ? [...old.map((s) => s.session_id), null]
    : [copy[0]!.session_id];
  const replay = (removed: string[]) => {
    // Made with the areas spared today, or before one of them was named; its
    // swaps with the plan's repetitions, or with those for no weight.
    for (const [areas, unloaded] of [
      [spared, false],
      [null, false],
      [spared, true],
      [null, true],
    ] as const)
      for (const due of starts) {
        const again = run(old, base, removed, due, only, unloaded, areas);
        if (!again || typeof again === "string") continue;
        const { items } = temporaryPlan({
          base,
          sessions: again.sessions,
          kind: a.kind,
          sessions_per_week: a.sessions_per_week,
          lighter: a.lighter === true,
          exercises,
          now: a.created_at_utc,
          id: () => "again",
        });
        if (contentOf(items) === wanted) return { removed, due, unloaded };
      }
    return null;
  };
  // Nothing left out, else exactly one exercise, else all it lacks: several
  // single ones that would do are not told apart.
  let found = replay([]);
  if (!found) {
    const single = absent.flatMap((id) => replay([id]) ?? []);
    found = single.length === 1 ? single[0]! : replay(absent);
  }
  if (!found) return null;

  // An exercise the user had left out and now puts somewhere new: nobody can
  // tell which of the two counts. One only cut for time may come back there.
  const had = new Map(old.map((s) => [s.session_id, exercisesOf([s])]));
  const placed = new Set(
    fresh.flatMap((s) =>
      s.items
        .map((i) => i.exercise_id)
        .filter((id) => absent.includes(id) && !had.get(s.session_id)?.has(id)),
    ),
  );
  if (found.removed.some((id) => placed.has(id))) return null;

  const stays = (id: string | null) =>
    id !== null && fresh.some((s) => s.session_id === id) ? id : null;
  let due =
    stays(found.due) ??
    (oneDay
      ? (nextSession(
          prepareAnalyticsInput(
            {
              ...dataset,
              plans: dataset.plans.map((p) =>
                p.plan_version_id === next.plan_version_id
                  ? next
                  : p.status === "active"
                    ? {
                        ...p,
                        status: "archived",
                        retired_at_utc: now.toISOString(),
                      }
                    : p,
              ),
            },
            ALL,
          ),
          a.start_date_local,
        )?.session_id ?? null)
      : null);
  let one = stays(only);
  if (one !== null) {
    // The session of that day moved away: another one may lie there now.
    const day =
      daysBetween(weekStart(a.start_date_local), a.start_date_local) + 1;
    const at = (list: AdjustedSession[]) =>
      weekdayOf(list.find((s) => s.session_id === one));
    const to = at(fresh);
    if (at(old) === day && to !== null && to !== day) {
      one = fresh.find((s) => weekdayOf(s) === day)?.session_id ?? null;
      if (one === null) return "ended";
      due = one;
    }
  }

  // What the adjustment lacked at a place stays out there, also when there is
  // room now.
  const removed = new Set(found.removed);
  for (;;) {
    const outcome = run(fresh, next, [...removed], due, one, found.unloaded);
    if (outcome === "NO_SESSION_IN_PERIOD" || outcome === "NO_SESSION_TODAY")
      return "ended";
    if (!outcome || typeof outcome === "string") return null;
    const shown = outcome.sessions;
    const back = [...exercisesOf(shown)].filter((id) => absent.includes(id));
    const kept = back.filter((id) => !placed.has(id));
    if (kept.length) {
      for (const id of kept) removed.add(id);
      continue;
    }
    // Swapped or left out for the place or a complaint: exercises it never
    // had to judge may be just as wrong there.
    const unjudged = exercisesOf(old);
    for (const id of coveredIds) unjudged.delete(id);
    if (
      (swaps.size || found.removed.length) &&
      [...exercisesOf(shown)].some((id) => unjudged.has(id))
    )
      return null;
    // A swap may meet an exercise the changed plan has there already.
    const twice = shown.some((s) => exercisesOf([s]).size < s.items.length);
    return twice ? null : { sessions: shown, back };
  }
}

/** The sentence for the card and the chat, true before and after the yes. */
function messageOf(
  outcome: PlanAdjustmentEffect["outcome"],
  a: ArnoldPlanAdjustment,
  running: boolean,
  /** Names of exercises the adjustment lacked and has now. */
  back: readonly string[],
  /** What it loads highly today, and whether the changed plan has it, too. */
  loads: { sentences: readonly string[]; onlyHere: boolean },
): string {
  const high = loads.sentences.length
    ? ` Achtung, in der Anpassung gilt: ${loads.sentences.join(" ")}`
    : "";
  const start = formatShortDay(a.start_date_local);
  const end = formatShortDay(a.end_date_local);
  const days =
    start === end
      ? `am ${start}`
      : running
        ? `bis ${end}`
        : `vom ${start} bis ${end}`;
  if (outcome === "carried")
    return `Deine Anpassung ${days} bleibt. Die Änderung gilt auch dort.${
      back.length ? ` Wieder dabei: ${back.join(", ")}.` : ""
    }${high}${high && loads.onlyHere ? " Willst du das nicht, sag die Anpassung ab." : ""}`;
  if (outcome === "ended")
    return `Deine Anpassung ${days} fällt weg, weil dann keine passende Einheit mehr im Plan steht.`;
  const from = formatShortDay(addDays(a.end_date_local, 1));
  const kept = running
    ? `Bis ${end} gilt noch deine Anpassung, und zwar ohne diese Änderung. Dein geänderter Plan gilt ab ${from} Soll er sofort gelten, sag die Anpassung ab.`
    : `${start === end ? `Am ${start}` : `Vom ${start} bis ${end}`} gilt deine Anpassung, und zwar ohne diese Änderung. Soll dein geänderter Plan auch dann gelten, sag die Anpassung ab.`;
  return `${kept}${high}`;
}

/**
 * What activating `next` does to every confirmed adjustment that is not over:
 * the rows to write, and what the user is told. The caller writes the rows
 * with the activation; before it, the same call says what will happen.
 */
export function carryAdjustments(
  dataset: ArnoldDataset,
  next: ArnoldPlanVersion,
  nowIso: string,
  id: () => string,
  /** The areas the user spares today; null: unknown. */
  spared: readonly BodyArea[] | null,
): CarriedAdjustment[] {
  const now = new Date(nowIso);
  const exercises = new Map(dataset.exercises.map((e) => [e.exercise_id, e]));
  const idsOf = (version: string) =>
    exercisesOf(sessionsOfVersion(dataset.planItems, version));
  const active: ArnoldPlanVersion = {
    ...next,
    status: "active",
    activated_at_utc: nowIso,
  };
  return currentAdjustments(dataset, now)
    .filter((a) => a.base_plan_version_id !== next.plan_version_id)
    .map((before): CarriedAdjustment => {
      const worked = workOut(dataset, before, active, now, spared);
      const outcome =
        worked === null
          ? "unchanged"
          : worked === "ended"
            ? "ended"
            : "carried";
      const { sessions, back } =
        worked === null || worked === "ended"
          ? { sessions: [], back: [] }
          : worked;
      const running = appliesAt(before, now);
      // The version that applies on its days from now on.
      const { high } = sparedAreaLoads(
        outcome === "unchanged"
          ? idsOf(before.plan_version_id)
          : exercisesOf(sessions),
        dataset.exercises,
        spared ?? [],
      );
      const planned = idsOf(next.plan_version_id);
      const effect: PlanAdjustmentEffect = {
        outcome,
        running,
        start_date_local: before.start_date_local,
        end_date_local: before.end_date_local,
        message: messageOf(
          outcome,
          before,
          running,
          back.map((e) => exercises.get(e)?.name_de ?? e),
          {
            sentences: highLoadSentences(high),
            onlyHere: high.some((l) => !planned.has(l.exercise_id)),
          },
        ),
      };
      if (outcome === "unchanged")
        return { before, after: null, effect, changes: [] };
      const cancelled = ArnoldPlanAdjustmentSchema.parse({
        ...before,
        status: "cancelled",
        cancelled_at_utc: nowIso,
        updated_at_utc: nowIso,
        row_revision: before.row_revision + 1,
      });
      const end: EntityChange = {
        table: "planAdjustments",
        before,
        after: cancelled,
      };
      if (outcome === "ended")
        return { before, after: null, effect, changes: [end] };
      const { version: made, items } = temporaryPlan({
        base: active,
        sessions,
        kind: before.kind,
        sessions_per_week: before.sessions_per_week,
        lighter: before.lighter === true,
        exercises,
        now: nowIso,
        id,
      });
      // The user's own words for a swap onto a spared area stay with it.
      const words = dataset.plans.find(
        (p) => p.plan_version_id === before.plan_version_id,
      )?.overrides;
      const version = words?.length
        ? ArnoldPlanVersionSchema.parse({
            ...made,
            overrides: words.map((o) => ({
              ...o,
              plan_version: made.plan_version_id,
            })),
          })
        : made;
      // The same adjustment for the user: its days and the moment it was made
      // stay (what was trained before it is counted from there, and
      // `successorOf` finds it by them).
      const after = ArnoldPlanAdjustmentSchema.parse({
        ...before,
        plan_adjustment_id: id(),
        plan_version_id: version.plan_version_id,
        base_plan_version_id: next.plan_version_id,
        confirmed_at_utc: nowIso,
        updated_at_utc: nowIso,
        row_revision: 1,
      });
      return {
        before,
        after,
        effect,
        changes: [
          { table: "plans", before: null, after: version },
          ...items.map((item): EntityChange => ({
            table: "planItems",
            before: null,
            after: item,
          })),
          end,
          { table: "planAdjustments", before: null, after },
        ],
      };
    });
}
