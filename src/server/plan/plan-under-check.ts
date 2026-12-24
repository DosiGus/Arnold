/**
 * What the plan check sees of a plan version (ARN-WP W3-07a, Handbuch 4.4
 * `PlanUnderCheck`, 4.6 "Prüfen", OR-55 F16).
 *
 * `planUnderCheck` projects a `TrainingPlanVersion` onto the input of
 * `evaluatePlan`. Pure: version, check inputs and the account's exercises
 * in, check input out; no clock, no storage. Only active positions and
 * sessions count. Unknown stays unknown: an exercise outside the account's
 * catalog has no traits (`catalog.known = false`, the check reports
 * `unknown_exercise`), a run without a stored minute range has `minutes:
 * null`.
 *
 * `slot_id` is a server field the projection does not carry (plan-contract),
 * so it comes from `rules.slot_ids`: in the write path from the model that
 * is not stored yet, in the read path from the stored rows (Handbuch 4.6).
 *
 * The warm-up of the runs is not stored: with the scaffold of a plan that has
 * it (`run/routine.ts`), each run brings its mobility and drills as an entry
 * of kind `warmup`, so the check sees the real exercises.
 *
 * Known gap (OR-58, contract change pending): the ground contacts of jump
 * drills in a mobility warm-up are not part of `PlanUnderCheck.mobility`, so
 * they do not reach the leg load.
 */
import { traitsOf } from "../../analytics/planner/exercise-traits.js";
import type {
  BodyArea,
  CheckContext,
  IsoWeekday,
  Override,
  PlannerExercise,
  PlannerProfile,
  PlannerState,
  PlanUnderCheck,
  StoredScaffold,
} from "../../analytics/planner/types.js";
import type {
  ArnoldDataset,
  ArnoldExercise,
  ArnoldPlanVersion,
} from "../../shared/arnold-schema-v1.js";
import { mobilityExercise } from "../../shared/mobility-catalog.js";
import type {
  PlanEdit,
  TrainingPlanVersion,
} from "../../shared/plan-contract.js";
import { planRunRoutines } from "../run/routine.js";
import { catalogForPlanner } from "./planner-profile.js";

/**
 * The fifth parameter of `checked` (Handbuch 4.6). `null` there means route
 * v1. The planner profile is resolved before the synchronous `checked`
 * (OR-55 F16): in planned mode the scaffold's own profile counts (with the
 * areas spared today), in analysis mode this one (null without a completed
 * setup).
 */
export interface CheckRules {
  scaffold: StoredScaffold | null;
  overrides: Override[];
  /** plan_item_id → slot_id of the positions that carry one. */
  slot_ids: ReadonlyMap<string, string>;
  context: CheckContext;
  /** The account's planner profile for analysis mode; null = none. */
  profile: PlannerProfile | null;
  /** The areas spared today; null = unknown, then the plan's own count. */
  spared: readonly BodyArea[] | null;
}

/** What the check takes from the setup: the profile, and what is spared today. */
export interface CheckAnswers {
  profile: PlannerProfile | null;
  spared: readonly BodyArea[] | null;
}

type Item = PlanUnderCheck["sessions"][number]["items"][number];

/** True for a name `Intl` knows as an IANA zone. */
function isZone(value: string | null | undefined): value is string {
  if (!value) return false;
  try {
    new Intl.DateTimeFormat("en", { timeZone: value });
    return true;
  } catch {
    return false;
  }
}

/**
 * The dataset's time zone for "today" of the check (Handbuch 4.6). The
 * dataset has no zone of its own (`config` carries none), so it is the zone
 * of the newest workout (`workout_date_local` first), else of the newest
 * adjustment for a while, and only then UTC. B-13 (W3-09a): a zone the
 * caller states does not count, so writing, reading, validating and
 * activating see the same "today" for the same data (one zone, all paths).
 */
export function checkTimezone(
  dataset: Pick<ArnoldDataset, "workouts"> &
    Partial<Pick<ArnoldDataset, "planAdjustments">>,
): string {
  const newest = [...dataset.workouts]
    .filter((w) => isZone(w.timezone))
    .sort(
      (a, b) =>
        b.workout_date_local.localeCompare(a.workout_date_local) ||
        (b.started_at_utc ?? "").localeCompare(a.started_at_utc ?? ""),
    )[0];
  if (newest) return newest.timezone;
  const adjustment = [...(dataset.planAdjustments ?? [])]
    .filter((a) => isZone(a.timezone))
    .sort((a, b) => b.created_at_utc.localeCompare(a.created_at_utc))[0];
  return adjustment ? adjustment.timezone : "UTC";
}

/**
 * Did the user change this plan since Arnold built it? Then the plan check
 * takes the days, distances and exercises as the user's choice
 * (`USER_CHANGE_HINTS`), except what was built in (`builtInFindings`). True
 * for a new build that took over the user's days, for a version written again
 * after it was created (every edit raises `row_revision`), and for a copy of an earlier
 * version: it shares the ids of its units, while each build from a scaffold
 * gets new ones.
 */
export function changedSinceBuilt(
  plan: ArnoldPlanVersion,
  plans: readonly ArnoldPlanVersion[],
): boolean {
  if (
    plan.row_revision > 1 ||
    (plan.week_scaffold?.kind === "planned" &&
      plan.week_scaffold.kept_days?.taken === true)
  )
    return true;
  const unitsOf = (p: ArnoldPlanVersion) =>
    p.week_scaffold?.kind === "planned"
      ? Object.values(p.week_scaffold.bindings)
      : [];
  const own = new Set(unitsOf(plan));
  return plans.some(
    (p) =>
      p.plan_family_id === plan.plan_family_id &&
      p.version_no < plan.version_no &&
      unitsOf(p).some((id) => own.has(id)),
  );
}

/** The hard findings that came with the build; undefined = none recorded. */
export const builtInFindings = (
  plan: ArnoldPlanVersion,
): readonly string[] | undefined =>
  plan.week_scaffold?.kind === "planned"
    ? plan.week_scaffold.built_in_findings
    : undefined;

/** What the user is told about their days in this new build; nothing once it is edited or active. */
export const keptDayNotes = (plan: ArnoldPlanVersion): readonly string[] =>
  plan.status === "draft" && plan.week_scaffold?.kind === "planned"
    ? (plan.week_scaffold.kept_days?.notes ?? [])
    : [];

/**
 * The version with these built-in findings, off when there are none, and
 * with what is known of the user's days: only a new build passes them.
 */
export function withBuildRecord(
  plan: ArnoldPlanVersion,
  findings: readonly string[],
  keptDays?: { taken: boolean; notes: string[] },
): ArnoldPlanVersion {
  if (plan.week_scaffold?.kind !== "planned") return plan;
  const {
    built_in_findings: _findings,
    kept_days: _days,
    ...scaffold
  } = plan.week_scaffold;
  return {
    ...plan,
    week_scaffold: {
      ...scaffold,
      ...(findings.length ? { built_in_findings: [...findings] } : {}),
      ...(keptDays?.notes.length ? { kept_days: keptDays } : {}),
    },
  };
}

/** Edits that say nothing about the days, distances and exercises the user wants. */
const NO_CHOICE: ReadonlySet<PlanEdit["type"]> = new Set<PlanEdit["type"]>([
  "rename_session",
  "update_plan_metadata",
  "estimate_plan_loads",
  "add_mobility_session",
  "update_mobility_session",
  "remove_mobility_session",
  "set_plan_override",
  "remove_plan_override",
]);

/**
 * What of the hard findings is still built in after a batch of edits: the
 * ones recorded, as long as they are there, and what a batch brought that is
 * no choice of the user's (`replace_draft_sessions` is a new build by the
 * model). `before` and `after` are the hard findings of the plan as Arnold's
 * own (`findingKey`), `recorded` those built in so far. A deviation the user
 * made earlier stays theirs when the new build gives it another session id.
 */
export function builtInAfter(
  recorded: readonly string[],
  before: readonly string[],
  after: readonly string[],
  edits: readonly Pick<PlanEdit, "type">[],
): string[] {
  const byModel =
    edits.some((e) => e.type === "replace_draft_sessions") ||
    edits.every((e) => NO_CHOICE.has(e.type));
  const codeOf = (key: string) => key.slice(0, key.indexOf("|"));
  if (!byModel) {
    // Moved to another place is not fixed.
    const gone = recorded.filter((key) => !after.includes(key)).map(codeOf);
    return after.filter(
      (key) =>
        recorded.includes(key) ||
        (!before.includes(key) && gone.includes(codeOf(key))),
    );
  }
  const users = new Set(
    before.filter((key) => !recorded.includes(key)).map(codeOf),
  );
  return after.filter(
    (key) => recorded.includes(key) || !users.has(codeOf(key)),
  );
}

const DAY_MS = 24 * 60 * 60 * 1000;
const dayNo = (date: string) =>
  Math.round(Date.parse(`${date}T00:00:00Z`) / DAY_MS);

/**
 * The week a draft is checked against (B-12, W3-09a): the whole week of
 * its start, not the rest of it from today. A draft is not in force yet, so
 * none of its days lie behind it; checked from today on, the days already
 * passed fell out of the count, and the same draft had other findings on a
 * Monday than on a Friday (a hard lock turned overridable). The locks stay
 * what the account's state says (pause, re-entry, race, run block, first
 * weeks): only "today" moves to the Monday of the week, the plan starts on
 * that Monday, nothing of it is completed, and race days count from that
 * Monday, so a race earlier this week is still a race of this week. Gaps
 * since the last training stay as of today (they say how long the pause
 * is). Pure. An active version keeps the state of the current week.
 *
 * OR-75 Nr. 3: a race earlier this week becomes a race ahead of that
 * Monday only when its distance is known (the week plans a race ahead only
 * with one). Without the distance it stays a race behind, at most on the
 * Monday itself (`days_since_race` 0), with its distance as stated, so the
 * lock after the race stays on (the longest one for an unknown distance)
 * and nothing fails.
 */
export function draftWeekState(
  state: PlannerState,
  profile: Pick<PlannerProfile, "run"> | null,
): PlannerState {
  const shift = dayNo(state.today_local) - dayNo(state.week_start_local);
  let days_to_race = state.days_to_race;
  let days_since_race = state.days_since_race;
  let last_race_distance = state.last_race_distance;
  const distanceKnown = (profile?.run?.race_distance_km ?? null) !== null;
  if (days_to_race !== null) days_to_race += shift;
  else if (days_since_race !== null) {
    const fromMonday = days_since_race - shift;
    if (fromMonday > 0) days_since_race = fromMonday;
    else if (distanceKnown) {
      days_to_race = -fromMonday;
      days_since_race = null;
      last_race_distance = null;
    } else days_since_race = 0;
  }
  return {
    ...state,
    today_local: state.week_start_local,
    plan_start_date: state.week_start_local,
    completed: { strength: 0, runs: 0, mobility: 0 },
    days_to_race,
    days_since_race,
    last_race_distance,
  };
}

/** Postgres `jsonb` key order: shorter keys first, then by bytes. */
const byStoredOrder = (a: string, b: string) =>
  Buffer.byteLength(a) - Buffer.byteLength(b) ||
  Buffer.compare(Buffer.from(a), Buffer.from(b));

/**
 * A JSON value with its object keys in the order the database returns them
 * (Handbuch 4.6). The rules read key order (the week's groups follow
 * `template.weekly_sets`, the findings follow the groups), so scaffold,
 * exceptions and profile pass through this in the write path and the read
 * path alike; otherwise a plan checked before saving reports its findings in
 * another order than the same plan read back. Pure; returns a copy.
 */
export function asStored<T>(value: T): T {
  if (Array.isArray(value)) return value.map((v: unknown) => asStored(v)) as T;
  if (value === null || typeof value !== "object") return value;
  const out: Record<string, unknown> = {};
  for (const key of Object.keys(value).sort(byStoredOrder))
    out[key] = asStored((value as Record<string, unknown>)[key]);
  return out as T;
}

const isoDay = (value: number | null | undefined): IsoWeekday | null =>
  value !== null &&
  value !== undefined &&
  Number.isInteger(value) &&
  value >= 1 &&
  value <= 7
    ? (value as IsoWeekday)
    : null;

/** The check input of one version (Handbuch 4.4, 4.6). */
export function planUnderCheck(
  version: TrainingPlanVersion,
  rules: Pick<CheckRules, "slot_ids"> & Partial<Pick<CheckRules, "scaffold">>,
  exercises: readonly ArnoldExercise[],
): PlanUnderCheck {
  const planner = new Map<string, PlannerExercise>(
    catalogForPlanner({ exercises: [...exercises] }).map((e) => [
      e.exercise_id,
      e,
    ]),
  );

  const sessions: PlanUnderCheck["sessions"] = [];
  for (const session of version.sessions) {
    const items: Item[] = session.exercises
      .filter((e) => e.status === "active")
      .sort((a, b) => a.exercise_order - b.exercise_order)
      .map((e) => {
        const known = planner.get(e.exercise_id);
        return {
          plan_item_id: e.plan_item_id,
          slot_id: rules.slot_ids.get(e.plan_item_id) ?? null,
          exercise_id: e.exercise_id,
          traits: known ? traitsOf(known) : null,
          catalog: known
            ? {
                known: true,
                kind: known.kind,
                level: known.level,
                needs: [...known.needs],
                execution_mode: known.default_execution_mode,
              }
            : {
                known: false,
                kind: null,
                level: null,
                needs: [],
                execution_mode: null,
              },
          primary_muscles: known ? [...known.primary_muscles] : [],
          secondary_muscles: known ? [...known.secondary_muscles] : [],
          role: e.exercise_role,
          sets: e.target_sets,
          reps_min: e.rep_min,
          reps_max: e.rep_max,
          target_seconds: e.target_seconds ?? null,
          target_rir: e.target_rir,
          rest_seconds: e.rest_seconds,
          set_scheme: e.set_scheme,
          superset_group: e.superset_group ?? null,
          exercise_order: e.exercise_order,
        };
      });
    if (!items.length) continue;
    sessions.push({
      session_id: session.session_id,
      session_name: session.session_name,
      weekday: isoDay(session.preferred_weekday),
      cardio_finisher_min: session.cardio_finisher_min ?? null,
      items,
    });
  }

  const strengthDays = new Map<IsoWeekday, string>();
  for (const session of sessions)
    if (session.weekday !== null && !strengthDays.has(session.weekday))
      strengthDays.set(session.weekday, session.session_id);

  const activeRuns = (version.run_sessions ?? []).filter(
    (r) => r.status === "active",
  );
  const runs: PlanUnderCheck["runs"] = activeRuns.map((r) => {
    const weekday = isoDay(r.preferred_weekday);
    const placement = r.placement ?? null;
    return {
      session_id: r.session_id,
      run_type: r.run_type,
      weekday,
      // The upper bound of the stored range (conservative, Handbuch 4.4).
      minutes: r.template.minutes?.[1] ?? null,
      // No prescription is parsed here; null → RUN_WORK_SHARE (U-a-30).
      work_s: null,
      placement,
      after_session_id:
        placement === "after_strength" ? (r.after_session_id ?? null) : null,
      same_day_split:
        placement !== "after_strength" &&
        weekday !== null &&
        strengthDays.has(weekday),
      is_race: r.is_race ?? false,
    };
  });

  const cardio: PlanUnderCheck["cardio"] = (version.cardio_sessions ?? [])
    .filter((c) => c.status === "active")
    .map((c) => ({
      session_id: c.session_id,
      weekday: isoDay(c.preferred_weekday),
      minutes: c.minutes,
      intensity: c.intensity,
      modality: c.modality,
    }));

  // An own-day mobility session on a day with strength or a run counts as
  // "before" it (U-b-12); strength first, then runs, by weekday order.
  const runDays = new Map<IsoWeekday, string>();
  for (const r of runs)
    if (r.weekday !== null && !runDays.has(r.weekday))
      runDays.set(r.weekday, r.session_id);
  const mobility: PlanUnderCheck["mobility"] = (version.mobility_sessions ?? [])
    .filter((m) => m.status === "active")
    .map((m) => {
      const weekdays = m.weekdays
        .map(isoDay)
        .filter((d): d is IsoWeekday => d !== null)
        .sort((a, b) => a - b);
      const before =
        m.placement === "own_day"
          ? (weekdays
              .map((d) => strengthDays.get(d) ?? runDays.get(d))
              .find((id) => id !== undefined) ?? null)
          : null;
      const seconds = new Map(
        m.template.items.map((i) => [i.exercise_id, i.seconds_per_side]),
      );
      return {
        session_id: m.session_id,
        kind: m.kind,
        weekdays,
        minutes: m.minutes,
        after_session_id: m.after_session_id,
        before_session_id: before,
        exercises: m.template.exercise_ids.flatMap((id) => {
          const entry = mobilityExercise(id);
          return entry === null
            ? []
            : [
                {
                  exercise_id: id,
                  areas: [...entry.areas],
                  mode: entry.mode,
                  seconds: seconds.get(id) ?? null,
                  timing_use: entry.timing_use,
                },
              ];
        }),
      };
    });

  for (const { session, routine } of planRunRoutines(
    rules.scaffold,
    activeRuns,
  )) {
    const parts = [routine.before, routine.drills].filter((p) => p !== null);
    if (!parts.length) continue;
    const run = runs.find((r) => r.session_id === session.session_id)!;
    mobility.push({
      session_id: session.session_id,
      kind: "warmup",
      weekdays: run.weekday === null ? [] : [run.weekday],
      minutes: parts.reduce((sum, p) => sum + p.minutes, 0),
      after_session_id: null,
      before_session_id: session.session_id,
      exercises: parts.flatMap((p) =>
        p.items.map((item) => {
          const entry = mobilityExercise(item.exercise_id)!;
          return {
            exercise_id: item.exercise_id,
            areas: [...entry.areas],
            mode: entry.mode,
            seconds: item.seconds,
            timing_use: entry.timing_use,
          };
        }),
      ),
    });
  }

  return {
    plan_version_id: version.plan_version_id,
    days_per_week: version.days_per_week,
    sessions,
    runs,
    cardio,
    mobility,
  };
}
