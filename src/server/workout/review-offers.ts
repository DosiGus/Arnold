/**
 * Review offers for the overview and the recap (ARN-WP, W6-07; Handbuch
 * 4.5a). Only gathers and maps: the decisions come from `ladderStep`,
 * `detectPlateaus` and `cadenceOffers` (src/analytics/planner). Everything is
 * an offer; nothing here writes, and a "yes" goes through an existing plan
 * edit (`replace_plan_exercise`), for which the offer carries the data.
 *
 * Read only and fail quiet: any error gives an empty list, never an error
 * outwards. Calendar days come from the time zone of the training records
 * (`workout_date_local`, the zone of the newest workout), never from UTC.
 * What the dataset does not know stays unknown: no pain report, no "lighter"
 * flag per session, no profile (equipment is taken from what the plan and the
 * history already use). Declines come from the receipts
 * `offer-declined:<offer_id>`; ladder and plateau offers are keyed by the
 * week of the reference date, cadence offers by their cycle (cadence.ts).
 */
import {
  healthValuesCurrent,
  newestHeartDay,
} from "../../analytics/health-freshness.js";
import { adjustedDaysOf } from "../../analytics/adjusted-days.js";
import {
  addDays,
  compareDate,
  daysBetween,
  localDateOf as localDay,
  weekStart,
} from "../../analytics/period.js";
import {
  HOLD_MAX_CARRY_S,
  HOLD_MAX_CORE_S,
} from "../../analytics/planner/constants.js";
import {
  equipmentOk,
  protectedAreasOf,
} from "../../analytics/planner/candidates.js";
import { traitsOf } from "../../analytics/planner/exercise-traits.js";
import {
  overloadSignals,
  runEfficiency,
  type OverloadRun,
} from "../../analytics/planner/overload.js";
import { stepTarget, type StepDay } from "../../analytics/planner/steps.js";
import { planWeek } from "../../analytics/planner/week.js";
import { sparingToday } from "../../analytics/planner/protect-temp.js";
import type {
  BodyArea,
  PlannerProfile,
  StoredScaffold,
  WeekScaffold,
} from "../../analytics/planner/types.js";
import { EASY_CHECK_TYPES } from "../../analytics/running/easy-effort.js";
import { strengthAdviceFor } from "./advice.js";
import { missedUnitsIn14 } from "./missed-units.js";
import { proposeActivePlan, setsForPosition } from "./proposal.js";
import { withTrainingRuns } from "./training-runs.js";
import { asStored, checkTimezone } from "../plan/plan-under-check.js";
import { catalogForPlanner, plannerStateFor } from "../plan/planner-profile.js";
import {
  harderThanAvoided,
  LADDERS,
  ladderStep,
  type LadderSession,
} from "../../analytics/planner/ladder.js";
import {
  detectPlateaus,
  type PlateauExerciseInput,
  type PlateauFinding,
} from "../../analytics/planner/plateau.js";
import {
  cadenceCycles,
  cadenceOffers,
  cadencePlan,
  cycleEndLocal,
  fullWeekTrainingDays,
  type CadenceInput,
} from "../../analytics/planner/cadence.js";
import {
  isRunWorkout,
  isStrengthWorkout,
  type ArnoldDataset,
  type ArnoldPlanItem,
} from "../../shared/arnold-schema-v1.js";
import { starterExercise } from "../../shared/exercise-starter-catalog.js";
import type { ReviewOfferView } from "../../shared/recap-contract.js";
import type { ArnoldDataSource } from "../arnold-source.js";
import { restHintFor } from "./rest-review.js";

/** What the offers read from the source; every part is optional. */
export type OfferSourcePart = Partial<
  Pick<ArnoldDataSource, "watchRecordings" | "healthDays" | "readinessData">
>;

/**
 * Most offers one view carries. Order of priority when there are more:
 * fatigue and safety first (lighter week, advice to see a doctor), then a
 * missed unit, then ladder and plateau answers, the cadence conversation, and
 * the step target last.
 */
export const MAX_REVIEW_OFFERS = 5;
/** Weeks of history a user counts as a beginner for (R-F97-07, F102). */
const BEGINNER_WEEKS = 12;

export type SparedToday = () => Promise<readonly BodyArea[] | null>;

type Declined = ((offerId: string) => Promise<boolean>) | null | undefined;

const bestOf = (
  sets: ArnoldDataset["sets"],
  isHold: boolean,
  bodyweight: boolean,
): number | null => {
  const values = sets.map((s) =>
    isHold
      ? (s.duration_s ?? null)
      : s.load_kg !== null
        ? s.load_kg * s.reps
        : bodyweight
          ? s.reps
          : null,
  );
  const known = values.filter((v): v is number => v !== null);
  return known.length ? Math.max(...known) : null;
};

const minRir = (sets: ArnoldDataset["sets"]): number | null => {
  const rirs = sets.flatMap((s) => (s.rir === null ? [] : [s.rir]));
  return rirs.length ? Math.min(...rirs) : null;
};

const effortOf = (sets: ArnoldDataset["sets"]) => {
  const rirs = sets.flatMap((s) => (s.rir === null ? [] : [s.rir]));
  if (!rirs.length) return null;
  const min = Math.min(...rirs);
  return min >= 3
    ? ("easy" as const)
    : min <= 0
      ? ("limit" as const)
      : ("on_target" as const);
};

export async function reviewOffersFor(
  dataset: ArnoldDataset,
  referenceDate: string,
  source: OfferSourcePart | undefined,
  declined?: Declined,
  /** The areas spared today; null: not known, then those of the plan. */
  sparedToday?: SparedToday,
): Promise<ReviewOfferView[]> {
  try {
    return await build(
      withTrainingRuns(dataset),
      referenceDate,
      source,
      declined,
      sparedToday,
    );
  } catch {
    return [];
  }
}

async function build(
  dataset: ArnoldDataset,
  today: string,
  source: OfferSourcePart | undefined,
  declined: Declined,
  sparedToday: SparedToday | undefined,
): Promise<ReviewOfferView[]> {
  const plan = dataset.plans.find((p) => p.status === "active");
  if (!plan || plan.activated_at_utc === null) return [];
  const workouts = dataset.workouts
    .filter(
      (w) =>
        w.status === "completed" &&
        isStrengthWorkout(w) &&
        compareDate(w.workout_date_local, today) <= 0,
    )
    .sort((a, b) => compareDate(b.workout_date_local, a.workout_date_local));
  const zone = workouts[0]?.timezone ?? checkTimezone(dataset);
  const activated = localDay(plan.activated_at_utc, zone);
  const week = weekStart(today);
  const profileCtx = planContext(dataset, plan, today, zone);
  const profile = profileCtx?.profile ?? null;
  const advice = adviceOf(dataset, today, zone);
  const lighterWeeks = (dataset.planAdjustments ?? []).filter(
    (a) => a.lighter === true && a.status !== "cancelled",
  );
  const lead: ReviewOfferView[] = [];
  const tail: ReviewOfferView[] = [];
  const stillOpenId = async (id: string) => {
    if (!declined) return true;
    return !(await declined(id));
  };

  // W6-10: fatigue signals (L1 to L4) and a missed unit of this week.
  const lastLighter = [...lighterWeeks].sort((a, b) =>
    compareDate(b.end_date_local, a.end_date_local),
  )[0];
  const missedIn14 = profileCtx
    ? missedUnitsIn14(dataset, plan, today, zone, (version, monday, began) =>
        weekOfVersion(dataset, version, monday, zone, began),
      )
    : null;
  const overload = overloadSignals({
    today_local: today,
    l1: advice?.lighter_week.suggested ?? false,
    // No question on "tired for a long time" exists yet: unknown, not false.
    self_tired: false,
    runs: easyRunsOf(dataset),
    days: await watchDays(source, today),
    missed_in_14: missedIn14,
    lighter_week: lastLighter
      ? {
          end_local: lastLighter.end_date_local,
          confirmed: lastLighter.status === "confirmed",
        }
      : null,
    last_note_local: null,
  });
  const checkUp = overload.offer === "check_up";
  if (overload.offer && overload.message_de) {
    const id = `${week}:overload-${overload.offer}${overload.variant ? `-${overload.variant}` : ""}:lighter`;
    if (await stillOpenId(id))
      lead.push({
        kind: "lighter_week",
        offer_id: id,
        message_de: overload.message_de,
        signal: overload.offer,
        ...(overload.variant ? { variant: overload.variant } : {}),
      });
  }
  const step = await stepOffer(source, today, profile?.age_years ?? null);
  if (step && (await stillOpenId(`${week}:step-goal:move`)))
    tail.push({
      kind: "step_goal",
      offer_id: `${week}:step-goal:move`,
      message_de: step.message_de,
      step_target: step.target,
    });
  if (workouts.length === 0)
    return [...lead, ...tail].slice(0, MAX_REVIEW_OFFERS);

  const firstDate = workouts[workouts.length - 1].workout_date_local;
  const weeksSinceFirst = Math.floor(daysBetween(firstDate, today) / 7);
  // The planner profile knows the level; without one, the history decides.
  const beginner =
    profile?.strength_level != null
      ? profile.strength_level === "beginner"
      : weeksSinceFirst < BEGINNER_WEEKS;
  const favourites = new Set(profile?.preferred_exercise_ids ?? []);
  const reentry = (profileCtx?.week?.modifiers ?? []).some((m) =>
    m.startsWith("reentry"),
  );
  const lighterOn = (date: string) =>
    lighterWeeks.some(
      (a) =>
        compareDate(a.start_date_local, date) <= 0 &&
        compareDate(date, a.end_date_local) <= 0,
    );
  const lastReduction =
    [...lighterWeeks]
      .filter(
        (a) =>
          a.status === "confirmed" && compareDate(a.end_date_local, today) <= 0,
      )
      .map((a) => a.end_date_local)
      .sort(compareDate)
      .at(-1) ?? null;
  const verdicts = verdictsOf(dataset);
  const items = dataset.planItems.filter(
    (i) => i.plan_version_id === plan.plan_version_id && i.status === "active",
  );
  const names = new Map(
    dataset.exercises.map((e) => [e.exercise_id, e.name_de]),
  );
  const named = (id: string | null | undefined) =>
    (id && names.get(id) && `„${names.get(id)}“`) || null;
  const stillOpen = async (id: string) => {
    if (!declined) return true;
    return !(await declined(id));
  };

  // Equipment the user demonstrably has: what the plan and the history use.
  const usedIds = new Set([
    ...items.map((i) => i.exercise_id),
    ...dataset.sets.map((s) => s.exercise_id),
  ]);
  const have = new Set<string>();
  for (const id of usedIds)
    for (const need of starterExercise(id)?.needs ?? []) have.add(need);
  const activeIds = new Set(
    dataset.exercises
      .filter((e) => e.status === "active")
      .map((e) => e.exercise_id),
  );
  const planner = new Map(
    catalogForPlanner(dataset).map((e) => [e.exercise_id, e]),
  );
  // What is spared today, not on the day the plan was built. Unreadable: no
  // other exercise is offered at all.
  let areas: readonly BodyArea[] | null;
  try {
    const spared = (await sparedToday?.()) ?? null;
    areas = profile
      ? protectedAreasOf(sparingToday(profile, spared))
      : (spared ?? []);
  } catch {
    areas = null;
  }
  // What the user avoids is no next step, and nothing harder of its kind.
  const avoided = new Set(profile?.avoided_exercise_ids ?? []);
  for (const id of harderThanAvoided(
    [...avoided],
    beginner ? "beginner" : "advanced",
  ))
    if (!favourites.has(id)) avoided.add(id);
  const allowed = (id: string) => {
    if (avoided.has(id)) return false;
    const exercise = planner.get(id);
    if (!activeIds.has(id) || !exercise || areas === null) return false;
    const load = areas.length ? traitsOf(exercise).area_load : {};
    if (areas.some((area) => load[area] !== undefined)) return false;
    // With a profile its equipment decides, as for the planner.
    return profile
      ? equipmentOk(exercise, null, profile)
      : (starterExercise(id)?.needs ?? ["?"]).every((n) => have.has(n));
  };

  const rest = await restHintFor(dataset, source, today);
  const offers: ReviewOfferView[] = [];
  const plateauInputs: PlateauExerciseInput[] = [];
  /** The position of each plateau input, in the same order. */
  const positions: (typeof items)[number][] = [];
  /** At the top of the range: such an exercise is no plateau as well. */
  const steppingUp = new Set<string>();

  for (const item of items) {
    const onLadder = Object.values(LADDERS).some((l) =>
      l.includes(item.exercise_id),
    );
    if (!onLadder) continue;
    const isHold = item.target_seconds !== undefined;
    const bodyweight =
      dataset.exercises.find((e) => e.exercise_id === item.exercise_id)
        ?.default_load_basis === "bodyweight_only";
    // A heavy and a light day of one exercise have each their own history.
    const counting = setsForPosition(dataset, item);
    const rows = workouts
      .map((w) => ({
        w,
        // Not only working sets: a best done to failure is a best, too.
        sets: counting(
          dataset.sets.filter(
            (s) =>
              s.workout_id === w.workout_id &&
              s.exercise_id === item.exercise_id &&
              s.status === "active" &&
              s.set_type !== "warmup",
          ),
        ),
      }))
      .filter((r) => r.sets.length > 0);
    const sessions: LadderSession[] = rows.map(({ w, sets }) => ({
      date_local: w.workout_date_local,
      lighter: lighterOn(w.workout_date_local),
      sets: sets.map((s) => ({
        reps: isHold ? null : s.reps,
        hold_s: isHold ? (s.duration_s ?? null) : null,
        reps_clean: null,
      })),
      effort_rir: minRir(sets),
    }));
    const muscle = starterExercise(item.exercise_id)?.muscle_group;
    const step = ladderStep({
      exercise_id: item.exercise_id,
      sessions,
      rep_max: item.rep_max,
      hold_max_s: isHold
        ? starterExercise(item.exercise_id)?.family_key.includes("carry")
          ? HOLD_MAX_CARRY_S
          : HOLD_MAX_CORE_S
        : null,
      is_leg: muscle === "legs" || muscle === "glutes",
      allowed,
      pain_reported: false,
      rep_min: item.rep_min,
      hold_min_s: item.target_seconds ?? null,
    });
    if (step.status === "step_up" && step.to_id) {
      const id = `${week}:ladder-${step.from_id}-${step.to_id}:swap`;
      // An exercise of several training days is one offer, not one per day.
      const known = steppingUp.has(item.exercise_id);
      steppingUp.add(item.exercise_id);
      const [from, to] = [named(step.from_id), named(step.to_id)];
      if (!known && (await stillOpen(id)))
        offers.push({
          kind: "ladder_step",
          offer_id: id,
          exercise_id: step.from_id,
          message_de: `Du hast ${from ?? "diese Übung"}${rangeNote(item, items)} zweimal an der Obergrenze geschafft. Möchtest du auf ${to ?? "die nächste Stufe"} wechseln?`,
          swap: {
            plan_item_id: item.plan_item_id,
            from_exercise_id: step.from_id,
            to_exercise_id: step.to_id,
          },
        });
    }
    const ladder = Object.values(LADDERS).find((l) =>
      l.includes(item.exercise_id),
    )!;
    const idx = ladder.indexOf(item.exercise_id);
    const swap_candidate =
      [...ladder.slice(idx + 1), ...ladder.slice(0, idx).reverse()].find(
        allowed,
      ) ?? null;
    const rangeOf = (min: number | null, max: number | null) =>
      min !== null && max !== null && min >= 6 && max <= 8
        ? ("6-8" as const)
        : min !== null && max !== null && min >= 10 && max <= 15
          ? ("10-15" as const)
          : null;
    const first = rows[rows.length - 1]?.w.workout_date_local ?? today;
    positions.push(item);
    plateauInputs.push({
      exercise_id: item.exercise_id,
      weeks_in_plan: Math.floor(daysBetween(first, today) / 7),
      sessions: rows.map(({ w, sets }) => ({
        date_local: w.workout_date_local,
        best: bestOf(sets, isHold, bodyweight),
        effort: effortOf(sets),
        lighter: lighterOn(w.workout_date_local),
      })),
      last_reduction_local: lastReduction,
      verdict: verdicts.get(item.plan_item_id) ?? null,
      rest_finding: rest?.exercise_id === item.exercise_id ? rest.kind : null,
      favourite: favourites.has(item.exercise_id),
      swap_candidate: isHold ? null : swap_candidate,
      rep_range: rangeOf(item.rep_min, item.rep_max),
    });
  }

  const since = addDays(today, -27);
  const sessionsPerWeek = new Set(items.map((i) => i.session_id)).size;
  const judge = (exercises: PlateauExerciseInput[]) =>
    detectPlateaus({
      today_local: today,
      planned_last_4_weeks: sessionsPerWeek * 4,
      done_last_4_weeks: workouts.filter(
        (w) => compareDate(w.workout_date_local, since) >= 0,
      ).length,
      reentry_active: reentry,
      beginner,
      weeks_since_start: weeksSinceFirst,
      fatigue: {
        judged: advice?.lighter_week.judged ?? 0,
        strained: advice?.lighter_week.strained ?? 0,
      },
      volume_room: {},
      exercises,
    });
  // One position speaks for its exercise: the first that is stuck, else the
  // first. So an exercise counts once, however many days it has.
  const speaking = new Map<string, number>();
  plateauInputs.forEach((p, i) => {
    if (steppingUp.has(p.exercise_id)) return;
    const known = speaking.get(p.exercise_id);
    const stuck = (at: number) =>
      judge([plateauInputs[at]!]).findings.length > 0;
    if (known === undefined || (!stuck(known) && stuck(i)))
      speaking.set(p.exercise_id, i);
  });
  const plateau = judge([...speaking.values()].map((i) => plateauInputs[i]!));
  for (const f of plateau.findings) {
    const suffix = f.kind === "lighter_week" ? "lighter" : "swap";
    const id = `${week}:plateau-${f.exercise_id}-${f.kind}:${suffix}`;
    if (!(await stillOpen(id))) continue;
    const at = speaking.get(f.exercise_id)!;
    const item = positions[at]!;
    const to = plateauInputs[at]!.swap_candidate;
    offers.push({
      kind: "plateau",
      offer_id: id,
      exercise_id: f.exercise_id,
      finding: f.kind,
      message_de: plateauText(
        f,
        named(f.exercise_id),
        named(to),
        rangeNote(item, items),
      ),
      ...(f.kind === "swap_variant" && to
        ? {
            swap: {
              plan_item_id: item.plan_item_id,
              from_exercise_id: f.exercise_id,
              to_exercise_id: to,
            },
          }
        : {}),
    });
  }

  const declared = declaredDaysOf(plan);
  const declaredSince =
    declared === null
      ? activated
      : declarationSince(dataset, plan, declared, zone);
  // Fewer days agreed on for a while are no deviation: count from after them.
  const countedSince = adjustedDaysOf(dataset).reduce((since, a) => {
    if (compareDate(a.from, today) > 0) return since;
    const after = addDays(a.to, 1);
    return compareDate(after, since) > 0 ? after : since;
  }, declaredSince);
  const base: Omit<CadenceInput, "offers"> = {
    today_local: today,
    plan_activated_local: activated,
    beginner,
    beginner_limits_ended: false,
    suggest_rebuild_from_plateaus: plateau.suggest_rebuild,
    declared_vs_actual:
      declared !== null
        ? {
            declared_per_week: declared,
            actual_per_week: fullWeekTrainingDays(
              trainingDates(dataset, today),
              countedSince,
              today,
            ),
            since_local: declaredSince,
          }
        : null,
  };
  const receipts: CadenceInput["offers"] = [];
  for (const { kind, dueDays, from_local } of cadencePlan(base))
    for (const cycle of cadenceCycles(kind, from_local, today, dueDays))
      if (declined && (await declined(cycle.offer_id)))
        receipts.push({
          kind,
          offered_local: cycle.cycle_start_local,
          // The receipt has no date: the last day of the cycle is the latest
          // day the decline can have happened, so the pause is never shorter.
          declined_local: cycleEndLocal(cycle.cycle_start_local),
        });
  const cadence: ReviewOfferView[] = [];
  for (const o of cadenceOffers({ ...base, offers: receipts }))
    cadence.push({
      kind: o.kind,
      offer_id: o.offer_id,
      weeks_since: o.weeks_since,
      message_de: o.message_de,
    });
  // No increase while the advice to see a doctor stands (R-F69-04); a lighter
  // week is offered once, not again as a plateau answer.
  const own = checkUp
    ? []
    : offers.filter(
        (o) =>
          !(
            o.kind === "plateau" &&
            o.finding === "lighter_week" &&
            lead.some((l) => l.kind === "lighter_week")
          ),
      );
  return [...lead, ...own, ...cadence, ...tail].slice(0, MAX_REVIEW_OFFERS);
}

/**
 * " (5–6 Wiederholungen)" where the exercise stands in the week a second time
 * with another range, so it is clear which day is meant; else empty.
 */
function rangeNote(item: ArnoldPlanItem, items: readonly ArnoldPlanItem[]) {
  const { rep_min: lo, rep_max: hi, target_seconds } = item;
  if (target_seconds !== undefined || lo === null || hi === null) return "";
  const other = items.some(
    (i) =>
      i.exercise_id === item.exercise_id &&
      (i.rep_min !== lo || i.rep_max !== hi),
  );
  if (!other) return "";
  return ` (${lo === hi ? lo : `${lo}–${hi}`} Wiederholungen)`;
}

/** The finding's sentence with the exercise it is about, as far as known. */
function plateauText(
  f: PlateauFinding,
  exercise: string | null,
  variant: string | null,
  range: string,
): string {
  // The lighter week is about many exercises, not about one.
  if (!exercise || f.kind === "lighter_week") return f.message_de;
  return f.kind === "swap_variant" && variant
    ? `Bei ${exercise}${range} gibt es seit einigen Wochen kein neues Bestes. Möchtest du stattdessen ${variant} ausprobieren?`
    : `${exercise}${range}: ${f.message_de}`;
}

/* ------------------------------------------------------------- W6-10 */

type Planned = Extract<StoredScaffold, { kind: "planned" }>;

interface PlanContext {
  profile: PlannerProfile;
  planned: Planned;
  /** The planned week that contains today. */
  week: WeekScaffold | null;
}

/** A moment whose local day in the zone is `day` (the zone may be far from UTC). */
function instantOf(day: string, zone: string): Date {
  for (const hour of ["12", "00", "23", "06", "18"]) {
    const at = new Date(`${day}T${hour}:00:00Z`);
    if (localDay(at.toISOString(), zone) === day) return at;
  }
  return new Date(`${day}T12:00:00Z`);
}

/**
 * Profile, state and weeks of the stored scaffold (as `readinessOfferFor`
 * reads them). Null for a plan without one (own or old plans): then
 * everything that needs the profile stays unknown.
 */
function planContext(
  dataset: ArnoldDataset,
  plan: ArnoldDataset["plans"][number],
  today: string,
  zone: string,
): PlanContext | null {
  try {
    const scaffold = asStored(plan.week_scaffold ?? null);
    if (!scaffold || scaffold.kind !== "planned") return null;
    return {
      profile: scaffold.profile,
      planned: scaffold,
      week: weekOfVersion(
        dataset,
        plan,
        today,
        zone,
        localDay(plan.activated_at_utc ?? "", zone),
      ),
    };
  } catch {
    return null;
  }
}

/**
 * The week of a plan version as it stood on `day`: the state comes from what
 * was trained up to that day, so an earlier week is planned as it was then.
 * Null without a planned scaffold.
 */
function weekOfVersion(
  dataset: ArnoldDataset,
  version: ArnoldDataset["plans"][number],
  day: string,
  zone: string,
  plan_start_local: string,
): WeekScaffold | null {
  try {
    const scaffold = asStored(version.week_scaffold ?? null);
    if (scaffold?.kind !== "planned") return null;
    const state = plannerStateFor({
      template: scaffold.template,
      profile: scaffold.profile,
      dataset: { workouts: dataset.workouts, runs: dataset.runs ?? [] },
      timezone: zone,
      now: instantOf(day, zone),
      plan_start_local,
    });
    return planWeek(scaffold.template, state, scaffold.profile);
  } catch {
    return null;
  }
}

/** The advice on the stored plan (fatigue, L1); null when there is nothing to judge. */
function adviceOf(dataset: ArnoldDataset, today: string, zone: string) {
  try {
    return strengthAdviceFor(dataset, instantOf(today, zone));
  } catch {
    return null;
  }
}

/** The verdict of the progression per exercise (read only). */
/** By position. */
function verdictsOf(dataset: ArnoldDataset) {
  const out = new Map<string, NonNullable<PlateauExerciseInput["verdict"]>>();
  try {
    for (const session of proposeActivePlan(dataset))
      for (const e of session.exercises)
        if (e.progression && e.plan_item_id)
          out.set(e.plan_item_id, {
            decision: e.progression.decision,
            reason: e.progression.reason,
            stalled_sessions: e.progression.stalled_sessions,
          });
  } catch {
    /* no verdict is no verdict */
  }
  return out;
}

/** Easy runs with a recorded heart rate, for L2. */
function easyRunsOf(dataset: ArnoldDataset): OverloadRun[] {
  const done = new Map(
    dataset.workouts
      .filter((w) => w.status === "completed" && isRunWorkout(w))
      .map((w) => [w.workout_id, w.workout_date_local]),
  );
  return (dataset.runs ?? []).flatMap((r) => {
    const date = done.get(r.workout_id);
    if (date === undefined || !EASY_CHECK_TYPES.includes(r.run_type)) return [];
    return [
      {
        date_local: date,
        efficiency: r.hr_status === "recorded" ? runEfficiency(r) : null,
      },
    ];
  });
}

/** Watch days of the last 14 days for L3; null without consent, current data or source. */
async function watchDays(source: OfferSourcePart | undefined, today: string) {
  try {
    if (!source?.readinessData) return null;
    const read = await source.readinessData(addDays(today, -13), today);
    return read.enabled &&
      healthValuesCurrent(newestHeartDay(read.days, today), today)
      ? read.days
      : null;
  } catch {
    return null;
  }
}

/** The first step target, from the last 7 days of steps; null without them. */
async function stepOffer(
  source: OfferSourcePart | undefined,
  today: string,
  age: number | null,
) {
  try {
    if (!source?.healthDays) return null;
    const read = await source.healthDays(
      addDays(today, -7),
      addDays(today, -1),
    );
    if (read.status !== "consented") return null;
    const days: StepDay[] = read.days.map((d) => ({
      local_date: d.local_date,
      steps: d.steps,
    }));
    // Nothing stores the last target yet: without `previous` the first target
    // from the 7-day mean applies (R-F95-03), and the 14-day rhythm cannot run.
    const result = stepTarget({
      today_local: today,
      days,
      age_years: age,
      garmin_step_goal: null,
      previous: null,
    });
    return result.status === "target" && result.target !== null
      ? { target: result.target, message_de: result.message_de }
      : null;
  } catch {
    return null;
  }
}

/** Calendar days with a completed strength training or run, up to today. */
function trainingDates(dataset: ArnoldDataset, today: string): string[] {
  return dataset.workouts
    .filter(
      (w) =>
        w.status === "completed" &&
        (isStrengthWorkout(w) || isRunWorkout(w)) &&
        compareDate(w.workout_date_local, today) <= 0,
    )
    .map((w) => w.workout_date_local);
}

/**
 * Local day since which the declared days per week have applied: the first
 * activation of the unbroken row of versions, newest first, that belong to the
 * same plan family and were built for the same number of days. A small change
 * makes a new version of the family and starts nothing anew.
 */
function declarationSince(
  dataset: ArnoldDataset,
  plan: ArnoldDataset["plans"][number],
  declared: number,
  zone: string,
): string {
  const activated = dataset.plans
    .filter((p) => p.activated_at_utc !== null)
    .sort((a, b) => (a.activated_at_utc! < b.activated_at_utc! ? 1 : -1));
  let since = plan.activated_at_utc!;
  for (const version of activated) {
    if (version.plan_version_id === plan.plan_version_id) continue;
    if (version.activated_at_utc! > plan.activated_at_utc!) continue;
    if (
      version.plan_family_id !== plan.plan_family_id ||
      declaredDaysOf(version) !== declared
    )
      break;
    since = version.activated_at_utc!;
  }
  return localDay(since, zone);
}

/**
 * Training days per week a version's scaffold was built for, strength and
 * runs together as they are counted when done; null without one.
 */
function declaredDaysOf(
  version: ArnoldDataset["plans"][number],
): number | null {
  try {
    const scaffold = asStored(version.week_scaffold ?? null);
    return scaffold?.kind === "planned"
      ? scaffold.template.days.filter(
          (d) => d.session_key !== null || d.run_slot_ids.length > 0,
        ).length
      : null;
  } catch {
    return null;
  }
}
