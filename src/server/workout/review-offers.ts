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
  isStrengthWorkout,
  type ArnoldDataset,
} from "../../shared/arnold-schema-v1.js";
import { starterExercise } from "../../shared/exercise-starter-catalog.js";
import type { ReviewOfferView } from "../../shared/recap-contract.js";
import type { ArnoldDataSource } from "../arnold-source.js";
import { restHintFor } from "./rest-review.js";

/** Most offers one view carries. */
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
  source: Pick<ArnoldDataSource, "watchRecordings"> | undefined,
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
  source: Pick<ArnoldDataSource, "watchRecordings"> | undefined,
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
  if (workouts.length === 0) return [];
  const zone = workouts[0].timezone;
  const activated = localDay(plan.activated_at_utc, zone);
  const firstDate = workouts[workouts.length - 1].workout_date_local;
  const weeksSinceFirst = Math.floor(daysBetween(firstDate, today) / 7);
  const beginner = weeksSinceFirst < BEGINNER_WEEKS;
  const week = weekStart(today);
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
  const allowed = (id: string) =>
    activeIds.has(id) &&
    (starterExercise(id)?.needs ?? ["?"]).every((n) => have.has(n));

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
      lighter: false,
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
        lighter: false,
      })),
      last_reduction_local: null,
      verdict: null,
      rest_finding: rest?.exercise_id === item.exercise_id ? rest.kind : null,
      favourite: false,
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
    reentry_active: false,
    beginner,
    weeks_since_start: weeksSinceFirst,
    fatigue: { judged: 0, strained: 0 },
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
    declared_vs_actual: null,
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
  for (const o of cadenceOffers({ ...base, offers: receipts }))
    offers.push({
      kind: o.kind,
      offer_id: o.offer_id,
      weeks_since: o.weeks_since,
      message_de: o.message_de,
    });
  return offers.slice(0, MAX_REVIEW_OFFERS);
}
