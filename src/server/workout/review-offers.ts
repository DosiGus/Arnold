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
  addDays,
  compareDate,
  daysBetween,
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
  rescheduleMissed,
  type MissedUnit,
  type PlacedUnit,
} from "../../analytics/planner/missed.js";
import {
  overloadSignals,
  runEfficiency,
  type OverloadRun,
} from "../../analytics/planner/overload.js";
import { stepTarget, type StepDay } from "../../analytics/planner/steps.js";
import { legsEntry, runEntry } from "../../analytics/planner/spacing.js";
import { planWeek } from "../../analytics/planner/week.js";
import type {
  PlannerProfile,
  PlannerState,
  StoredScaffold,
  WeekScaffold,
} from "../../analytics/planner/types.js";
import { EASY_CHECK_TYPES } from "../../analytics/running/easy-effort.js";
import { strengthAdviceFor } from "./advice.js";
import { proposeActivePlan } from "./proposal.js";
import { asStored, checkTimezone } from "../plan/plan-under-check.js";
import { catalogForPlanner, plannerStateFor } from "../plan/planner-profile.js";
import {
  LADDERS,
  ladderStep,
  type LadderSession,
} from "../../analytics/planner/ladder.js";
import {
  detectPlateaus,
  type PlateauExerciseInput,
} from "../../analytics/planner/plateau.js";
import {
  cadenceCycles,
  cadenceOffers,
  cadencePlan,
  cycleEndLocal,
  type CadenceInput,
} from "../../analytics/planner/cadence.js";
import {
  isRunWorkout,
  isStrengthWorkout,
  type ArnoldDataset,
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

type Declined = ((offerId: string) => Promise<boolean>) | null | undefined;

/** `YYYY-MM-DD` of an instant in a time zone (never a UTC calculation). */
function localDay(utc: string, timeZone: string): string {
  return new Intl.DateTimeFormat("en-CA", {
    timeZone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(new Date(utc));
}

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
): Promise<ReviewOfferView[]> {
  try {
    return await build(dataset, referenceDate, source, declined);
  } catch {
    return [];
  }
}

async function build(
  dataset: ArnoldDataset,
  today: string,
  source: OfferSourcePart | undefined,
  declined: Declined,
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
  const missed = missedOf(dataset, profileCtx, today);
  const overload = overloadSignals({
    today_local: today,
    l1: advice?.lighter_week.suggested ?? false,
    // No question on "tired for a long time" exists yet: unknown, not false.
    self_tired: false,
    runs: easyRunsOf(dataset),
    days: await watchDays(source, today),
    missed_in_14: missed.in_14,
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
  const moves = rescheduleMissed({
    today_local: today,
    missed: missed.units,
    placed: missed.placed,
    weekdays_allowed: profile?.training_days ?? null,
    ctx: {
      priority: profile?.priority_override ?? "balanced",
      beginner_or_early_block: profile?.strength_level === "beginner",
    },
  }).moves;
  for (const m of moves.slice(0, 2)) {
    const unit = missed.units.find((u) => u.id === m.unit_id);
    if (!unit || m.reason === "before_this_week") continue;
    const id = `${week}:missed-${m.unit_id}:move`;
    if (!(await stillOpenId(id))) continue;
    lead.push({
      kind: "missed_move",
      offer_id: id,
      message_de: missedMessage(unit, m.move_to_local),
      move: {
        unit_id: m.unit_id,
        from_local: unit.date_local,
        to_local: m.move_to_local,
      },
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
  const planner = profile
    ? new Map(catalogForPlanner(dataset).map((e) => [e.exercise_id, e]))
    : null;
  const protectedAreas = profile ? protectedAreasOf(profile) : [];
  const allowed = (id: string) => {
    if (!activeIds.has(id)) return false;
    if (!profile || !planner)
      return (starterExercise(id)?.needs ?? ["?"]).every((n) => have.has(n));
    // With a profile: its equipment and its protected areas (also the
    // temporary ones) decide, as for the planner.
    const exercise = planner.get(id);
    if (!exercise || !equipmentOk(exercise, null, profile)) return false;
    const load = traitsOf(exercise).area_load;
    return !protectedAreas.some((area) => load[area] !== undefined);
  };

  const rest = await restHintFor(dataset, source, today);
  const offers: ReviewOfferView[] = [];
  const plateauInputs: PlateauExerciseInput[] = [];
  const itemOf = new Map<string, (typeof items)[number]>();

  for (const item of items) {
    const onLadder = Object.values(LADDERS).some((l) =>
      l.includes(item.exercise_id),
    );
    if (!onLadder) continue;
    itemOf.set(item.exercise_id, item);
    const isHold = item.target_seconds !== undefined;
    const bodyweight =
      dataset.exercises.find((e) => e.exercise_id === item.exercise_id)
        ?.default_load_basis === "bodyweight_only";
    const rows = workouts
      .map((w) => ({
        w,
        sets: dataset.sets.filter(
          (s) =>
            s.workout_id === w.workout_id &&
            s.exercise_id === item.exercise_id &&
            s.status === "active" &&
            s.set_type !== "warmup",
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
      if (await stillOpen(id))
        offers.push({
          kind: "ladder_step",
          offer_id: id,
          exercise_id: step.from_id,
          message_de:
            "Du hast diese Übung zweimal an der Obergrenze geschafft. Möchtest du auf die nächste Stufe wechseln?",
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
      verdict: verdicts.get(item.exercise_id) ?? null,
      rest_finding: rest?.exercise_id === item.exercise_id ? rest.kind : null,
      favourite: favourites.has(item.exercise_id),
      swap_candidate: isHold ? null : swap_candidate,
      rep_range: rangeOf(item.rep_min, item.rep_max),
    });
  }

  const since = addDays(today, -27);
  const sessionsPerWeek = new Set(items.map((i) => i.session_id)).size;
  const plateau = detectPlateaus({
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
    exercises: plateauInputs,
  });
  for (const f of plateau.findings) {
    const suffix = f.kind === "lighter_week" ? "lighter" : "swap";
    const id = `${week}:plateau-${f.exercise_id}-${f.kind}:${suffix}`;
    if (!(await stillOpen(id))) continue;
    const item = itemOf.get(f.exercise_id);
    const to = plateauInputs.find(
      (p) => p.exercise_id === f.exercise_id,
    )?.swap_candidate;
    offers.push({
      kind: "plateau",
      offer_id: id,
      exercise_id: f.exercise_id,
      finding: f.kind,
      message_de: f.message_de,
      ...(f.kind === "swap_variant" && item && to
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

  const base: Omit<CadenceInput, "offers"> = {
    today_local: today,
    plan_activated_local: activated,
    beginner,
    beginner_limits_ended: false,
    suggest_rebuild_from_plateaus: plateau.suggest_rebuild,
    declared_vs_actual: profile
      ? {
          declared_per_week: profile.days_per_week,
          actual_per_week: trainingDaysPerWeek(dataset, today),
        }
      : null,
  };
  const receipts: CadenceInput["offers"] = [];
  for (const { kind, dueDays } of cadencePlan(base))
    for (const cycle of cadenceCycles(kind, activated, today, dueDays))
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

/* ------------------------------------------------------------- W6-10 */

type Planned = Extract<StoredScaffold, { kind: "planned" }>;

interface PlanContext {
  profile: PlannerProfile;
  planned: Planned;
  state: PlannerState;
  /** The planned week that contains today. */
  week: WeekScaffold | null;
  weekOn(day: string): WeekScaffold | null;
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
 * reads them). Null for a plan without one (route v1, old accounts): then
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
    const state = plannerStateFor({
      template: scaffold.template,
      profile: scaffold.profile,
      dataset: { workouts: dataset.workouts, runs: dataset.runs ?? [] },
      timezone: zone,
      now: instantOf(today, zone),
      plan_start_local: localDay(plan.activated_at_utc ?? "", zone),
    });
    const weekOn = (day: string): WeekScaffold | null => {
      try {
        return planWeek(
          scaffold.template,
          { ...state, today_local: day },
          scaffold.profile,
        );
      } catch {
        return null;
      }
    };
    return {
      profile: scaffold.profile,
      planned: scaffold,
      state,
      week: weekOn(today),
      weekOn,
    };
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
function verdictsOf(dataset: ArnoldDataset) {
  const out = new Map<string, NonNullable<PlateauExerciseInput["verdict"]>>();
  try {
    for (const session of proposeActivePlan(dataset))
      for (const e of session.exercises)
        if (e.progression)
          out.set(e.exercise_id, {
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

/** Watch days of the last 14 days for L3; null without consent, data or source. */
async function watchDays(source: OfferSourcePart | undefined, today: string) {
  try {
    if (!source?.readinessData) return null;
    const read = await source.readinessData(addDays(today, -13), today);
    return read.enabled && read.days.length ? read.days : null;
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

/** Training days (strength or run) in each of the last four 7-day blocks, newest first. */
function trainingDaysPerWeek(dataset: ArnoldDataset, today: string): number[] {
  const done = dataset.workouts.filter(
    (w) =>
      w.status === "completed" &&
      (isStrengthWorkout(w) || isRunWorkout(w)) &&
      compareDate(w.workout_date_local, today) <= 0,
  );
  return [0, 1, 2, 3].map((i) => {
    const to = addDays(today, -7 * i);
    const from = addDays(to, -6);
    return new Set(
      done
        .map((w) => w.workout_date_local)
        .filter((d) => compareDate(d, from) >= 0 && compareDate(d, to) <= 0),
    ).size;
  });
}

interface MissedState {
  in_14: number | null;
  units: MissedUnit[];
  placed: PlacedUnit[];
}

type RunTypeOf = Parameters<typeof runEntry>[0]["run_type"];

/**
 * Missed units: planned strength and run units of past days that the week's
 * completed training does not cover (counted per kind and week, so a unit done
 * a day late is not missed). Over 14 days for L4 (R-F86-06), and the missed
 * units of this week for the move offer. Unknown/empty without a stored plan.
 */
function missedOf(
  dataset: ArnoldDataset,
  ctx: PlanContext | null,
  today: string,
): MissedState {
  const unknown: MissedState = { in_14: null, units: [], placed: [] };
  if (!ctx) return unknown;
  const done = dataset.workouts.filter(
    (w) =>
      w.status === "completed" && compareDate(w.workout_date_local, today) <= 0,
  );
  const doneIn = (
    from: string,
    to: string,
    pick: (w: (typeof done)[0]) => boolean,
  ) =>
    done.filter(
      (w) =>
        pick(w) &&
        compareDate(w.workout_date_local, from) >= 0 &&
        compareDate(w.workout_date_local, to) <= 0,
    ).length;
  try {
    const windowFrom = addDays(today, -13);
    let in14 = 0;
    const mondays = new Set(
      [-13, -7, -1, 0].map((d) => weekStart(addDays(today, d))),
    );
    for (const monday of mondays) {
      const week = monday === weekStart(today) ? ctx.week : ctx.weekOn(monday);
      if (!week) return unknown;
      const from = compareDate(monday, windowFrom) < 0 ? windowFrom : monday;
      const to =
        compareDate(addDays(monday, 6), today) < 0 ? addDays(monday, 6) : today;
      const days = week.days.filter(
        (d) =>
          !d.skipped &&
          compareDate(d.date_local, from) >= 0 &&
          compareDate(d.date_local, today) < 0,
      );
      const plannedS = days.filter((d) => d.strength).length;
      const plannedR = days.reduce((n, d) => n + d.runs.length, 0);
      in14 +=
        Math.max(0, plannedS - doneIn(from, to, isStrengthWorkout)) +
        Math.max(0, plannedR - doneIn(from, to, isRunWorkout));
    }

    const week = ctx.week;
    if (!week) return { in_14: in14, units: [], placed: [] };
    const monday = weekStart(today);
    const past = week.days.filter(
      (d) => !d.skipped && compareDate(d.date_local, today) < 0,
    );
    const bindings = ctx.planned.bindings;
    const strengthMain = ctx.profile.primary_goal !== "endurance_running";
    const units: MissedUnit[] = [];
    const strengthDays = past.filter((d) => d.strength);
    for (const d of strengthDays.slice(
      doneIn(monday, today, isStrengthWorkout),
    ))
      units.push({
        id: bindings[`s:${d.strength!.session_key}`] ?? d.strength!.session_key,
        date_local: d.date_local,
        kind: "strength",
        entry: legsEntry(d.leg_load),
        main_goal: strengthMain,
      });
    const runs = past.flatMap((d) =>
      d.runs.map((r) => ({ day: d.date_local, run: r })),
    );
    for (const { day, run } of runs.slice(doneIn(monday, today, isRunWorkout)))
      units.push({
        id: bindings[`r:${run.run_slot_id}`] ?? run.run_slot_id,
        date_local: day,
        kind: run.long
          ? "long_run"
          : run.counts_as_hard
            ? "hard_run"
            : "easy_run",
        entry: runEntry({
          run_type: run.run_type as RunTypeOf,
          is_race: run.is_race,
          minutes: run.minutes,
        }),
        main_goal: !strengthMain,
      });
    const placed: PlacedUnit[] = [];
    for (const d of week.days) {
      if (d.skipped || compareDate(d.date_local, today) < 0) continue;
      if (d.strength)
        placed.push({ date_local: d.date_local, entry: legsEntry(d.leg_load) });
      for (const r of d.runs)
        placed.push({
          date_local: d.date_local,
          entry: runEntry({
            run_type: r.run_type as RunTypeOf,
            is_race: r.is_race,
            minutes: r.minutes,
          }),
        });
      if (d.cardio.length)
        placed.push({ date_local: d.date_local, entry: null });
    }
    for (const w of done)
      if (compareDate(w.workout_date_local, monday) >= 0)
        placed.push({ date_local: w.workout_date_local, entry: null });
    return { in_14: in14, units, placed };
  } catch {
    return unknown;
  }
}

const WEEKDAY_DE = [
  "Sonntag",
  "Montag",
  "Dienstag",
  "Mittwoch",
  "Donnerstag",
  "Freitag",
  "Samstag",
] as const;
const weekdayDe = (date: string) =>
  WEEKDAY_DE[new Date(`${date}T00:00:00Z`).getUTCDay()];
const KIND_DE: Readonly<Record<MissedUnit["kind"], string>> = {
  long_run: "Der lange Lauf",
  hard_run: "Der harte Lauf",
  strength: "Das Krafttraining",
  cardio: "Das Cardio",
  easy_run: "Der lockere Lauf",
};

function missedMessage(unit: MissedUnit, to: string | null): string {
  const what = `${KIND_DE[unit.kind]} vom ${weekdayDe(unit.date_local)}`;
  return to === null
    ? `${what} ist ausgefallen, und diese Woche passt kein freier Tag mehr. Ich lasse die Einheit ausfallen und hänge nichts an die nächste Woche an.`
    : `${what} ist ausgefallen. Du könntest die Einheit am ${weekdayDe(to)} nachholen. Soll ich sie dorthin legen?`;
}
