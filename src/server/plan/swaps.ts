/**
 * What a position of a plan can be swapped for, from the stored data: the
 * same answer for the plan card (six) and the watch (its first three). The
 * ranking itself is `alternativesFor`; this module only says where the
 * position stands: its place in the week scaffold, the profile the plan was
 * built with, the day's training place, and what the session already has.
 *
 * The training on the watch has no conversation, so the plan's own limits
 * decide there: nothing that loads a spared area highly, nothing ruled out,
 * nothing the equipment of that day does not allow. A plan without a scaffold
 * (own, imported, older) names no limits; its own exercises then say which
 * equipment is there.
 */
import type {
  ArnoldDataset,
  ArnoldExercise,
  ArnoldPlanItem,
} from "../../shared/arnold-schema-v1.js";
import {
  alternativesFor,
  type AlternativesInput,
} from "../../analytics/planner/alternatives.js";
import { placeOfWeekday } from "../../analytics/planner/candidates.js";
import { sparingToday } from "../../analytics/planner/protect-temp.js";
import { traitsOf } from "../../analytics/planner/exercise-traits.js";
import type {
  IsoWeekday,
  PlannerExercise,
  SessionSlot,
  StoredScaffold,
} from "../../analytics/planner/types.js";
import { FREE_PULL_UPS } from "../../analytics/start-load.js";
import { catalogForPlanner } from "./planner-profile.js";
import { shownPullUps } from "./shown-pull-ups.js";

type Data = Pick<
  ArnoldDataset,
  "plans" | "planItems" | "exercises" | "sets" | "workouts"
>;

/** The planner's view of an account's exercises, once per dataset read. */
const CATALOGS = new WeakMap<
  readonly ArnoldExercise[],
  readonly PlannerExercise[]
>();
function catalogOf(data: Pick<Data, "exercises">): readonly PlannerExercise[] {
  let found = CATALOGS.get(data.exercises);
  if (!found) {
    found = catalogForPlanner(data);
    CATALOGS.set(data.exercises, found);
  }
  return found;
}

/**
 * The place a position stands on: the one it was built for, else (after a
 * swap, or added by hand) the first free place of its session for the same
 * movement. As the plan check assigns them (`matchSlots`).
 */
function slotOf(
  scaffold: Extract<StoredScaffold, { kind: "planned" }>,
  session: readonly ArnoldPlanItem[],
  item: ArnoldPlanItem,
  catalog: readonly PlannerExercise[],
): SessionSlot | null {
  const all = (scaffold.template?.sessions ?? []).flatMap((s) => s.slots);
  const stored = all.find((s) => s.slot_id === item.slot_id);
  if (stored) return stored;
  const bound = Object.entries(scaffold.bindings ?? {}).find(
    ([key, id]) => key.startsWith("s:") && id === item.session_id,
  )?.[0];
  const template = scaffold.template?.sessions.find(
    (s) => `s:${s.session_key}` === bound,
  );
  const exercise = catalog.find((e) => e.exercise_id === item.exercise_id);
  if (!template || !exercise) return null;
  const { pattern } = traitsOf(exercise);
  const used = new Set(session.map((i) => i.slot_id));
  const free = template.slots.filter((s) => !used.has(s.slot_id));
  return (
    free.find(
      (s) => s.pattern === pattern && s.role === (item.exercise_role ?? null),
    ) ??
    free.find((s) => s.filter.patterns.includes(pattern)) ??
    null
  );
}

/**
 * Pull-ups are no suggestion for a beginner nobody has seen doing them: not
 * trained, not in this plan, not asked for.
 */
function openPullUps(
  data: Data,
  planIds: ReadonlySet<string>,
  beginner: boolean,
  wished: readonly string[],
): string[] {
  const ids = [...FREE_PULL_UPS];
  if (!beginner || ids.some((id) => planIds.has(id)) || shownPullUps(data))
    return [];
  return ids.filter((id) => !wished.includes(id));
}

/** The exercises a position can be swapped for, best first. */
export function planAlternatives(
  data: Data,
  item: ArnoldPlanItem,
  options: {
    limit: number;
    /** More to leave out than the plan itself says (current answers). */
    exclude?: Iterable<string>;
    /** The areas spared today; absent = those the plan was built with. */
    spared?: AlternativesInput["spared"];
    /** Equipment where the plan has no scaffold but the setup names it. */
    possible?: AlternativesInput["possible"];
    /** The watch keeps one unit per position: repetitions or seconds. */
    sameMeasure?: boolean;
    /** The user's own number is known; the caller has judged it already. */
    pullUpsKnown?: boolean;
  },
): ArnoldExercise[] {
  const catalog = catalogOf(data);
  const active = data.planItems.filter(
    (i) => i.plan_version_id === item.plan_version_id && i.status === "active",
  );
  const session = active.filter((i) => i.session_id === item.session_id);
  const planIds = new Set(active.map((i) => i.exercise_id));
  const stored = data.plans.find(
    (p) => p.plan_version_id === item.plan_version_id,
  )?.week_scaffold;
  const scaffold = stored?.kind === "planned" ? stored : null;
  // What is spared today counts, not what was when the plan was built.
  const profile = scaffold
    ? sparingToday(scaffold.profile, options.spared)
    : null;
  const level =
    scaffold?.template?.levels.strength ?? profile?.strength_level ?? null;
  const found = alternativesFor(
    {
      catalog,
      exerciseId: item.exercise_id,
      ...(item.target_seconds !== undefined
        ? { measure: "seconds" as const }
        : {}),
      exclude: new Set([
        ...session.map((i) => i.exercise_id),
        ...(options.exclude ?? []),
        ...(options.pullUpsKnown
          ? []
          : openPullUps(
              data,
              planIds,
              profile !== null && (level ?? "beginner") === "beginner",
              profile?.preferred_exercise_ids ?? [],
            )),
      ]),
      slot: scaffold ? slotOf(scaffold, session, item, catalog) : null,
      profile,
      place: profile
        ? placeOfWeekday(
            profile,
            (item.preferred_weekday ?? null) as IsoWeekday | null,
          )
        : null,
      planIds,
      ...(options.spared ? { spared: options.spared } : {}),
      ...(options.sameMeasure ? { sameMeasure: true } : {}),
      ...(options.possible ? { possible: options.possible } : {}),
    },
    options.limit,
  );
  const rows = new Map(data.exercises.map((e) => [e.exercise_id, e]));
  return found.flatMap((e) => rows.get(e.exercise_id) ?? []);
}
