/**
 * Arnold's onboarding state → the setup card's model, and the card's taps →
 * an `update_onboarding_profile` patch.
 *
 * Formatting and mapping only: progress ("x von y"), completeness, the plan's
 * weekly sets and the example week all come from the server. The card never
 * counts or derives a figure itself; unknown stays unknown (a missing weight
 * is "Gewicht offen", a missing set count "?").
 */
import { suggestionsForSetup } from "../../shared/setup-goals.js";
import {
  BEGINNER_MAX_RUNS,
  BEGINNER_MAX_RUNS_NO_RECENT,
  BEGINNER_MAX_STRENGTH_DAYS_DEFAULT,
  MIN_AGE_YEARS,
} from "../../analytics/planner/constants.js";
import { canEstimateStartLoad } from "../../analytics/start-load.js";
import { RUN_CARD_TEXT, runCardName } from "../../shared/run-card-text.js";
import { cardWords } from "../../shared/card-words.js";
import { holdSchemeOf, supersetLabelsOf } from "./plan-v2.js";
import { addDays, daysBetween } from "../../analytics/period.js";
import {
  RUN_TYPE_HINTS,
  RUN_TYPE_NAMES,
  RUN_TYPE_RPE,
} from "../../analytics/running/catalog.js";
import {
  formatPace,
  REFERENCE_MAX_AGE_DAYS,
  referenceTempoZones,
} from "../../analytics/running/vdot.js";
import { MOBILITY_CATALOG } from "../../shared/mobility-catalog.js";
import {
  EQUIPMENT_LABEL,
  exercisesFor,
  MUSCLE_GROUP_LABEL,
  MUSCLE_GROUPS,
  starterExercise,
  STARTER_EXERCISES,
  type Equipment,
  type MuscleGroup,
} from "../../shared/exercise-starter-catalog.js";
import {
  AgeInputSchema,
  type AddedGoal,
  BODY_AREA_LABEL,
  SPARED_AREA_DE,
  BodyWeightSchema,
  environmentOfPlaces,
  experienceOf,
  FOCUS_AREA_LABEL,
  HeightSchema,
  KNOWN_LOAD_INPUT_MAX_KG,
  type KnownLoadLift,
  modulesOf,
  normalizeKnownLoads,
  SPLIT_LABEL,
  type OnboardingProfile,
  type OnboardingProfilePatch,
  type OnboardingState,
  type BodyArea,
  type PlanInsights,
  type RequiredProfileField,
  type RunBackground,
  type StrengthBackground,
  type Split,
  type TrainingPlace,
} from "../../shared/onboarding-contract.js";
import {
  buildProgress,
  isProfileComplete,
  mergeProfile,
  requiredFieldsOf,
  trainingDayBudget,
} from "../../shared/onboarding-profile.js";
import { HEALTH_NOTICE_TEXT_VERSION } from "../../shared/health-notice.js";
import { hasBodyConsent } from "../../shared/body-consent.js";
import {
  dayBudgetBlocks,
  DAYS_BESIDES_DE,
  dayBudgetLabel,
  daySummary,
  type DayBudget,
} from "../../shared/day-budget.js";
import { WEEKDAYS, type Weekday } from "../../shared/weekdays.js";
import type { TrainingPlanVersion } from "../../shared/plan-contract.js";
import {
  CARD_LIFTS,
  GOAL_LABEL,
  GOALS,
  JOB_LABEL,
  MOB_FOCUS_LABEL,
  PLACE_LABEL,
  PLACEMENTS,
  RUN_GOAL_LABEL,
  RUN_REF_DISTANCES,
  RUN_REF_WHEN,
  STAND_NEVER,
  STAND_PAUSE,
  STAND_RECENT,
  STAND_RECENT_RUN,
  STAND_YEARS,
  standNeedsPause,
  standNever,
  type CardGoal,
  type CardLift,
  type Goal,
  type LiftFigure,
  type RunRefWhen,
  type OnboardingView,
  type Phase,
  type Plan,
  type PlanDay,
  type PlanExercise,
  type Place,
  type Profile,
  type RequiredRow,
  type Wearable,
} from "../demo/model.js";

/* ------------------------------------------------------------ profile */

const PLACES_OF_ENVIRONMENT: Record<string, TrainingPlace[]> = {
  gym: ["gym"],
  home: ["home"],
  outdoor: ["outdoor"],
  // "Gemischt" is defined as "mal Studio, mal zuhause".
  mixed: ["gym", "home"],
};

/** Whether any of the four areas is ticked. */
export const hasArea = (
  p: Pick<Profile, "strength" | "run" | "mobility" | "morning">,
) => p.strength || p.run || p.mobility || p.morning;

/**
 * Whether anything was said about the training yet. A new setup reads as
 * "strength only" for stored records, but the card must not tick it for the
 * user: nothing is chosen until they choose it. The days in total say nothing
 * about an area: the card asks them first, for strength and running together.
 * Counted here, strength would tick itself once they are stored, and the
 * user's own tap on it would untick it.
 */
const trainingSaid = (t: OnboardingProfile["training"]) =>
  t.modules !== undefined ||
  t.primary_goal !== null ||
  t.experience !== null ||
  t.strength_background !== undefined ||
  (t.training_days?.length ?? 0) > 0 ||
  t.session_minutes !== null ||
  t.environment !== null ||
  (t.places?.length ?? 0) > 0 ||
  t.run !== undefined ||
  t.mobility?.wants === true;

/**
 * The card's profile plus the answers about the strength and running days
 * and the liked and avoided exercises.
 *
 * The days (Kevin, 09.12.2026): `days` is the total per week, strength and
 * running together. Per area either weekdays (`trainingDays`, `runDays`) or,
 * with `daysChange`, only a count (`strengthDays`, `runsPerWeek`). A run on a
 * strength weekday comes after the strength session; the server derives how
 * the two share the week from the days, the card sends no placement.
 */
export type CardProfile = Profile & {
  /** Runs per week with changing weekdays (`training.run.runs_per_week`). */
  runsPerWeek?: number;
  /** Strength days per week with changing weekdays. */
  strengthDays?: number;
  /** Fixed strength weekdays (`training.training_days`). */
  trainingDays?: Weekday[];
  /** Fixed running weekdays (`training.run.weekdays`, 05.12.2026). */
  runDays?: Weekday[];
  /** The health notice of the current text version is confirmed. */
  healthNotice?: boolean;
  /** The stored consent to body data; changed only by its own call. */
  bodyConsent?: boolean;
  /** Training days change from week to week (no fixed weekdays). */
  daysChange?: boolean;
  /** Where on which training day, when places are mixed. */
  placeByDay?: Partial<Record<Weekday, Place>>;
  /** Endurance minutes per week so far; 0 is an answer, empty is unknown. */
  cardioMinutes?: number;
  /** Longest single run in minutes, and whether it is a hard limit. */
  longRunMax?: number;
  longRunFirm?: boolean;
  /** Longest single run of the last four weeks in minutes. */
  longestRun?: number;
  /** Body areas to spare. */
  protectAreas?: BodyArea[];
  /**
   * Equipment at home (`training.equipment`); an empty list is the answer
   * "keine Geräte", absent is not answered yet.
   */
  equipment?: Equipment[];
  likedExercises?: string[];
  avoidedExercises?: string[];
  /** What comes first with strength and running (`training.priority_override`). */
  priority?: DayPriority;
};

export const DAY_PRIORITIES = ["strength", "running", "balanced"] as const;
export type DayPriority = (typeof DAY_PRIORITIES)[number];
export const DAY_PRIORITY_LABEL: Record<DayPriority, string> = {
  strength: "Kraft",
  running: "Laufen",
  balanced: "Beides gleich",
};

/** "Halbmarathon am 21.03.2027"; null without a named race. */
function raceText(run: OnboardingProfile["training"]["run"]): string | null {
  const name =
    run?.goal === "half_marathon"
      ? "Halbmarathon"
      : run?.race_date !== undefined && run.goal && run.goal !== "fitness"
        ? { "5k": "5 km", "10k": "10 km" }[run.goal]
        : null;
  if (!name) return null;
  return run?.race_date
    ? `${name} am ${run.race_date.split("-").reverse().join(".")}`
    : name;
}

/** The card's profile from the stored one. */
export function cardProfileOf(p: OnboardingProfile): CardProfile {
  const t = p.training;
  const modules = modulesOf(t);
  const goals = [t.primary_goal, ...(t.secondary_goals ?? [])].filter(
    (g): g is Goal => g !== null && (GOALS as readonly string[]).includes(g),
  );
  const places =
    t.places ?? (t.environment ? PLACES_OF_ENVIRONMENT[t.environment] : []);
  const mobilityWanted = t.mobility?.wants === true ? t.mobility : undefined;
  const runsPerWeek = t.run?.runs_per_week ?? null;
  return {
    path: p.path,
    ...(p.person.age_years !== undefined ? { age: p.person.age_years } : {}),
    ...(p.person.height_cm !== undefined ? { height: p.person.height_cm } : {}),
    ...(p.person.body_weight_kg !== undefined
      ? { weight: p.person.body_weight_kg }
      : {}),
    ...(p.person.sex !== undefined ? { sex: p.person.sex } : {}),
    ...(p.person.health_notice?.text_version === HEALTH_NOTICE_TEXT_VERSION
      ? { healthNotice: true }
      : {}),
    ...(hasBodyConsent(p.person) ? { bodyConsent: true } : {}),
    ...(p.person.protect_areas?.length
      ? { protectAreas: p.person.protect_areas }
      : {}),
    ...(t.days_change_weekly !== undefined
      ? { daysChange: t.days_change_weekly }
      : {}),
    ...(t.priority_override ? { priority: t.priority_override } : {}),
    ...(t.focus_region ? { focusRegion: t.focus_region } : {}),
    ...(t.focus_areas ? { focusAreas: [...t.focus_areas] } : {}),
    ...(t.place_by_weekday && Object.keys(t.place_by_weekday).length
      ? { placeByDay: t.place_by_weekday }
      : {}),
    ...(t.current_cardio_minutes_week !== undefined
      ? { cardioMinutes: t.current_cardio_minutes_week }
      : {}),
    ...(t.run?.long_run_minutes_max !== undefined
      ? { longRunMax: t.run.long_run_minutes_max }
      : {}),
    ...(t.run?.long_run_minutes_firm !== undefined
      ? { longRunFirm: t.run.long_run_minutes_firm }
      : {}),
    ...(t.run?.longest_run_4w_min !== undefined
      ? { longestRun: t.run.longest_run_4w_min }
      : {}),
    ...(goals.length ? { goals } : {}),
    ...(raceText(t.run) && modules.running ? { race: raceText(t.run)! } : {}),
    ...(t.strength_background ? { strengthStand: t.strength_background } : {}),
    ...(t.days_per_week !== null ? { days: t.days_per_week } : {}),
    ...(t.strength_days_per_week !== undefined
      ? { strengthDays: t.strength_days_per_week }
      : {}),
    ...(t.training_days?.length ? { trainingDays: t.training_days } : {}),
    ...(t.session_minutes !== null ? { minutes: t.session_minutes } : {}),
    ...(places.length ? { places } : {}),
    ...(t.equipment !== undefined ? { equipment: t.equipment } : {}),
    ...(t.preferred_exercise_ids?.length
      ? { likedExercises: t.preferred_exercise_ids }
      : {}),
    ...(t.avoided_exercise_ids?.length
      ? { avoidedExercises: t.avoided_exercise_ids }
      : {}),
    strength: trainingSaid(t) && modules.strength !== false,
    run: modules.running,
    mobility:
      modules.mobility_sessions ??
      (modules.mobility && !modules.morning_routine),
    morning: modules.morning_routine,
    ...(t.run?.aims?.length ? { runGoals: t.run.aims } : {}),
    ...(t.run?.background ? { runStand: t.run.background } : {}),
    ...(runsPerWeek !== null ? { runsPerWeek } : {}),
    ...(t.run?.weekdays?.length ? { runDays: [...t.run.weekdays] } : {}),
    ...(t.mobility_focus?.length ? { mobilityFocus: t.mobility_focus } : {}),
    ...(t.mobility_placement ? { placement: t.mobility_placement } : {}),
    ...(t.morning_minutes
      ? { morningMinutes: t.morning_minutes }
      : mobilityWanted?.morning
        ? { morningMinutes: mobilityWanted.morning.minutes }
        : {}),
    ...(t.job ? { job: t.job } : {}),
    ...(t.notes ? { notes: t.notes } : {}),
    ...cardLiftsOf(t),
    ...(t.known_pull_up
      ? { pullUp: { kg: t.known_pull_up.added_kg, reps: t.known_pull_up.reps } }
      : {}),
    ...(t.goal_opt_out?.length ? { goalOptOut: t.goal_opt_out } : {}),
    ...(t.added_goals?.length ? { addedGoals: t.added_goals } : {}),
    ...(t.skipped_questions?.length ? { skipped: t.skipped_questions } : {}),
    ...(t.run?.reference
      ? {
          runRef: {
            distance_m: t.run.reference.distance_m,
            time_s: t.run.reference.time_s,
            date: t.run.reference.date,
          },
        }
      : {}),
  };
}

const CARD_LIFT_IDS: readonly string[] = CARD_LIFTS.map(([id]) => id);

/** The card's lifts from the stored weights; others (from chat) stay out. */
function cardLiftsOf(t: OnboardingProfile["training"]): Pick<Profile, "lifts"> {
  const lifts: Partial<Record<CardLift, LiftFigure>> = {};
  for (const [lift, entry] of Object.entries(
    normalizeKnownLoads(t.known_loads),
  ))
    if (CARD_LIFT_IDS.includes(lift)) lifts[lift as CardLift] = entry;
  return Object.keys(lifts).length ? { lifts } : {};
}

/* ------------------------------------------------- current performance */

/** The stored day for a "wann" bucket, from the user's local today. */
export const runRefDate = (when: RunRefWhen, today: string) =>
  addDays(today, -RUN_REF_WHEN.find((w) => w.value === when)!.daysAgo);

/** The bucket a stored reference day falls in. */
export function runRefWhenOf(date: string, today: string): RunRefWhen {
  const days = daysBetween(date, today);
  return days <= 28
    ? "month"
    : days <= REFERENCE_MAX_AGE_DAYS
      ? "quarter"
      : "older";
}

/**
 * The pace bands a run time gives, in words ("Locker 6:05–6:50 /km · …"),
 * or null when Arnold reads no paces from it (too old, out of range).
 * The numbers come from `src/analytics/running/vdot.ts`.
 */
export function runPacesText(
  ref: { distance_m: number; time_s: number; date: string },
  today: string,
): string | null {
  const zones = referenceTempoZones({ ...ref, source: "user" }, today).value;
  if (!zones) return null;
  const band = (b: { fast_s_per_km: number; slow_s_per_km: number }) =>
    `${formatPace(b.fast_s_per_km)}–${formatPace(b.slow_s_per_km)}`;
  return `Locker ${band(zones.e)} /km · Schwelle ${band(zones.t)} /km · Intervall ${band(zones.i)} /km`;
}

/** "52:30" or "1:52:30" for seconds; "mm:ss" or "h:mm:ss" back. */
export const formatRunTime = (s: number) => {
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const sec = String(s % 60).padStart(2, "0");
  return h ? `${h}:${String(m).padStart(2, "0")}:${sec}` : `${m}:${sec}`;
};
export function parseRunTime(text: string): number | null {
  const parts = text.trim().split(":");
  if (parts.length < 2 || parts.length > 3) return null;
  if (!parts.every((p) => /^\d{1,2}$/.test(p))) return null;
  const [a, b, c] = parts.map(Number);
  const s = parts.length === 3 ? a! * 3600 + b! * 60 + c! : a! * 60 + b!;
  const last = parts.length === 3 ? c! : b!;
  return last < 60 && s > 0 ? s : null;
}

/* ------------------------------------------------------ typed numbers */

export type PersonNumberKey = "age" | "height" | "weight";

/**
 * A typed age, height or weight, checked before it is sent: the server's
 * schema would answer with an English validation error. The bounds are the
 * contract's; the age starts at Arnold's minimum age.
 * Empty clears the answer.
 */
export function personNumber(
  key: PersonNumberKey,
  text: string,
): { value: number | undefined } | { error: string } {
  if (text.trim() === "") return { value: undefined };
  const value = Number(text.trim().replace(",", "."));
  const schema =
    key === "age"
      ? AgeInputSchema
      : key === "height"
        ? HeightSchema
        : BodyWeightSchema;
  const min = key === "age" ? MIN_AGE_YEARS : (schema.minValue as number);
  if (schema.safeParse(value).success && value >= min) return { value };
  const max = schema.maxValue as number;
  if (key === "age")
    return {
      error:
        value > 0 && value < min
          ? `Arnold plant erst ab ${min} Jahren.`
          : `Alter: bitte ${min} bis ${max} Jahre in ganzen Zahlen.`,
    };
  return {
    error:
      key === "height"
        ? `Größe: bitte ${min} bis ${max} cm in ganzen Zahlen.`
        : `Gewicht: bitte ${min} bis ${max} kg.`,
  };
}

const has = (o: object, key: string) =>
  Object.prototype.hasOwnProperty.call(o, key);

/**
 * Whether the taps' patch carries over parts of a stored object (the running
 * answer, the known weights). It replaces that object, so it must be built on
 * a fresh read: the chat may have added to it since the card last looked.
 */
export const buildsOnStored = (change: Partial<Profile>) =>
  [
    "runGoals",
    "runStand",
    "runsPerWeek",
    "runDays",
    "longRunMax",
    "longRunFirm",
    "longestRun",
    "runRef",
    "lifts",
    "placeByDay",
    "daysChange",
  ].some((key) => has(change, key));

/**
 * The patch for a burst of card taps. `current` is the stored profile the
 * taps apply to; the card can also explicitly clear a run answer.
 */
export function patchOf(
  current: OnboardingProfile,
  change: Partial<CardProfile>,
): OnboardingProfilePatch | null {
  const before = cardProfileOf(current);
  const next = { ...before, ...change };
  const person: NonNullable<OnboardingProfilePatch["person"]> = {};
  const training: NonNullable<OnboardingProfilePatch["training"]> = {};
  const patch: OnboardingProfilePatch = {};

  if (change.path !== undefined && change.path !== null)
    patch.path = change.path;
  if (has(change, "age")) person.age_years = change.age ?? null;
  if (has(change, "height")) person.height_cm = change.height ?? null;
  if (has(change, "weight")) person.body_weight_kg = change.weight ?? null;
  if (has(change, "sex")) person.sex = change.sex ?? null;
  // Only a confirmation is sent; the server sets the time (and refuses an
  // old text version). Taking it back is not offered.
  if (change.healthNotice)
    person.health_notice = {
      acknowledge: true,
      text_version: HEALTH_NOTICE_TEXT_VERSION,
      adult_confirmed: true,
    };
  if (has(change, "protectAreas"))
    person.protect_areas = change.protectAreas ?? [];

  if (has(change, "goals")) {
    const goals = change.goals ?? [];
    training.primary_goal = goals[0] ?? null;
    training.secondary_goals = goals.slice(1);
  }
  if (has(change, "strengthStand"))
    training.strength_background =
      (change.strengthStand as StrengthBackground | undefined) ?? null;
  if (change.days !== undefined) training.days_per_week = change.days;
  // Weekdays decide the count: the service derives days_per_week from them.
  if (change.trainingDays?.length) training.training_days = change.trainingDays;
  if (change.minutes !== undefined) training.session_minutes = change.minutes;
  if (change.daysChange !== undefined)
    training.days_change_weekly = change.daysChange;
  if (change.strengthDays !== undefined)
    training.strength_days_per_week = change.strengthDays;
  if (change.priority !== undefined)
    training.priority_override = change.priority;
  if (change.focusRegion !== undefined)
    training.focus_region = change.focusRegion;
  if (change.focusAreas !== undefined)
    training.focus_areas = [...change.focusAreas];
  // The record replaces the stored one: days named in chat stay.
  if (change.placeByDay)
    training.place_by_weekday = {
      ...current.training.place_by_weekday,
      ...change.placeByDay,
    };
  if (change.cardioMinutes !== undefined)
    training.current_cardio_minutes_week = change.cardioMinutes;
  if (has(change, "places")) training.places = change.places ?? [];
  if (change.equipment !== undefined)
    training.equipment = [...change.equipment];
  // Both lists together: they exclude each other, and [] clears one.
  if (has(change, "likedExercises") || has(change, "avoidedExercises")) {
    training.preferred_exercise_ids = next.likedExercises ?? [];
    training.avoided_exercise_ids = next.avoidedExercises ?? [];
  }
  // No area at all is not stored (one is needed); the card keeps those taps
  // until another area is ticked.
  if (
    (has(change, "strength") ||
      has(change, "run") ||
      has(change, "mobility") ||
      has(change, "morning")) &&
    hasArea(next)
  )
    training.modules = {
      // Always said: an omitted value would keep an earlier "no strength".
      strength: next.strength,
      running: next.run,
      mobility: next.mobility || next.morning,
      morning_routine: next.morning,
      mobility_sessions: next.mobility,
    };
  if (
    // Changing days: stored run weekdays would still count as the runs (a
    // weekday is one run), so they go with the switch.
    (change.daysChange === true &&
      (current.training.run?.weekdays?.length ?? 0) > 0) ||
    has(change, "runGoals") ||
    has(change, "runStand") ||
    change.runsPerWeek !== undefined ||
    change.runDays !== undefined ||
    change.longRunMax !== undefined ||
    change.longRunFirm !== undefined ||
    change.longestRun !== undefined
  ) {
    const run = { ...(current.training.run ?? {}) };
    if (has(change, "runGoals")) run.aims = change.runGoals ?? [];
    if (has(change, "runStand"))
      run.background = (change.runStand as RunBackground | undefined) ?? {};
    if (change.runsPerWeek !== undefined)
      run.runs_per_week = change.runsPerWeek;
    if (change.daysChange === true) run.weekdays = [];
    if (change.runDays?.length)
      run.weekdays = WEEKDAYS.filter((d) => change.runDays!.includes(d));
    if (change.longRunMax !== undefined)
      run.long_run_minutes_max = change.longRunMax;
    if (change.longRunFirm !== undefined)
      run.long_run_minutes_firm = change.longRunFirm;
    if (change.longestRun !== undefined)
      run.longest_run_4w_min = change.longestRun;
    training.run = run;
  }
  if (has(change, "mobilityFocus"))
    training.mobility_focus = change.mobilityFocus ?? [];
  if (has(change, "placement"))
    training.mobility_placement = change.placement ?? null;
  if (has(change, "morningMinutes"))
    training.morning_minutes = (change.morningMinutes ?? null) as never;
  if (has(change, "job")) training.job = change.job ?? null;
  if (has(change, "notes")) training.notes = change.notes?.trim() || null;
  if (has(change, "lifts")) {
    // Weights named in chat for other lifts stay; the card's four replace theirs.
    const loads: Record<string, LiftFigure> = Object.fromEntries(
      Object.entries(normalizeKnownLoads(current.training.known_loads)).filter(
        ([lift]) => !CARD_LIFT_IDS.includes(lift),
      ),
    );
    for (const [lift, figure] of Object.entries(change.lifts ?? {}))
      if (figure) loads[lift] = figure;
    // A stored figure from before the entry bounds is sent back at the bound:
    // the server would refuse the whole patch, and it must not vanish.
    for (const [lift, figure] of Object.entries(loads)) {
      const max = KNOWN_LOAD_INPUT_MAX_KG[lift as KnownLoadLift];
      if (figure.kg > max) loads[lift] = { ...figure, kg: max };
    }
    training.known_loads = Object.keys(loads).length ? loads : null;
  }
  if (has(change, "goalOptOut"))
    training.goal_opt_out = change.goalOptOut?.length
      ? change.goalOptOut
      : null;
  if (has(change, "addedGoals")) training.added_goals = change.addedGoals ?? [];
  if (has(change, "skipped")) training.skipped_questions = change.skipped ?? [];
  if (has(change, "pullUp"))
    training.known_pull_up = change.pullUp
      ? { added_kg: change.pullUp.kg, reps: change.pullUp.reps }
      : null;
  if (has(change, "runRef")) {
    const run = { ...(training.run ?? current.training.run ?? {}) };
    run.reference = change.runRef
      ? { ...change.runRef, source: "user" as const }
      : null;
    training.run = run;
  }

  // The days in total follow from the answers wherever they can (23.12.2026:
  // asked once, never twice). A tap on the total itself always wins.
  // Only taps on the days move it: an answer given in the chat stays until
  // the user touches the days in the card.
  const dayTap = [
    "trainingDays",
    "runDays",
    "runsPerWeek",
    "daysChange",
    "strength",
    "run",
  ].some((key) => has(change, key));
  const total =
    dayTap && change.days === undefined ? derivedDaysOf(next) : null;
  if (total !== null && total !== current.training.days_per_week)
    training.days_per_week = total;

  if (Object.keys(person).length) patch.person = person;
  if (Object.keys(training).length) patch.training = training;
  return Object.keys(patch).length ? patch : null;
}

/**
 * The training days per week as the answers already say them: with fixed
 * weekdays the days that carry strength or a run (a run on a strength day
 * takes no day of its own), with running alone and changing days the runs.
 * Null where the total is an answer of its own (changing days with strength)
 * or nothing is said yet.
 */
export function derivedDaysOf(p: CardProfile): number | null {
  if (!p.strength && !p.run) return null;
  if (p.daysChange === true)
    return !p.strength && p.runsPerWeek !== undefined ? p.runsPerWeek : null;
  // Every chosen area needs its weekdays first: a count on one side (from the
  // chat) or an open question leaves the total as it is.
  if (p.strength && !p.trainingDays?.length) return null;
  if (p.run && !p.runDays?.length) return null;
  const days = new Set<Weekday>([
    ...(p.strength ? (p.trainingDays ?? []) : []),
    ...(p.run ? (p.runDays ?? []) : []),
  ]);
  // Seven days are stored too: the day budget then says a rest day is missing.
  return days.size > 0 ? days.size : null;
}

/* ----------------------------------------------- liked / avoided lifts */

/** The most exercises either list takes (the profile contract's limit). */
export const EXERCISE_CHOICES_MAX = 40;

export type ExerciseList = "liked" | "avoided";

/**
 * The patch for one tap on "Mag ich" or "Meide ich": tapping again takes the
 * choice back, the other list loses the exercise. Null when the list is full.
 */
export function toggleExercise(
  p: Pick<CardProfile, "likedExercises" | "avoidedExercises">,
  id: string,
  list: ExerciseList,
): Pick<CardProfile, "likedExercises" | "avoidedExercises"> | null {
  const liked = p.likedExercises ?? [];
  const avoided = p.avoidedExercises ?? [];
  const mine = list === "liked" ? liked : avoided;
  const on = mine.includes(id);
  if (!on && mine.length >= EXERCISE_CHOICES_MAX) return null;
  const without = (ids: string[]) => ids.filter((x) => x !== id);
  return {
    likedExercises: !on && list === "liked" ? [...liked, id] : without(liked),
    avoidedExercises:
      !on && list === "avoided" ? [...avoided, id] : without(avoided),
  };
}

export type ExerciseOption = {
  id: string;
  name: string;
  equipment: string;
};

export type ExerciseGroup = {
  group: MuscleGroup;
  label: string;
  options: ExerciseOption[];
  /** The choices in this group in words; null without one. */
  chosen: string | null;
  /** Whether "Mehr anzeigen" has something to add or to take away. */
  expandable: boolean;
};

const searchable = (text: string) =>
  text.toLocaleLowerCase("de").replace(/[\s-]+/g, "");

/**
 * The strength exercises to choose from, by muscle group: those possible
 * where the user trains (`exercisesFor`, as the plan brief reads it) and
 * those already chosen. Without "Mehr anzeigen" a group lists its basic lifts
 * and the `kept` ones; a search looks through all of them.
 */
export function exerciseGroups(
  p: Pick<
    CardProfile,
    "places" | "equipment" | "likedExercises" | "avoidedExercises"
  >,
  {
    search = "",
    expanded = new Set<MuscleGroup>(),
    kept = new Set<string>(),
  }: {
    search?: string;
    expanded?: ReadonlySet<MuscleGroup>;
    kept?: ReadonlySet<string>;
  } = {},
): ExerciseGroup[] {
  const possible = new Set(
    exercisesFor(environmentOfPlaces(p.places ?? []), p.equipment ?? []).map(
      (e) => e.exercise_id,
    ),
  );
  const chosen = new Set([
    ...(p.likedExercises ?? []),
    ...(p.avoidedExercises ?? []),
    ...kept,
  ]);
  const wanted = searchable(search);
  const offered = STARTER_EXERCISES.filter(
    (e) =>
      e.kind === "strength" &&
      (possible.has(e.exercise_id) || chosen.has(e.exercise_id)),
  );
  return MUSCLE_GROUPS.flatMap((group) => {
    const all = offered.filter((e) => e.muscle_group === group);
    // The basic lifts stand first, the rest follows in catalog order.
    const ordered = [
      ...all.filter((e) => e.featured),
      ...all.filter((e) => !e.featured),
    ];
    const shown = wanted
      ? ordered.filter((e) => searchable(e.name_de).includes(wanted))
      : expanded.has(group)
        ? ordered
        : ordered.filter((e) => e.featured || chosen.has(e.exercise_id));
    const expandable =
      !wanted && all.some((e) => !e.featured && !chosen.has(e.exercise_id));
    return shown.length || expandable
      ? [
          {
            group,
            label: MUSCLE_GROUP_LABEL[group],
            chosen: countLine(
              all.filter((e) => p.likedExercises?.includes(e.exercise_id))
                .length,
              all.filter((e) => p.avoidedExercises?.includes(e.exercise_id))
                .length,
              " · ",
            ),
            options: shown.map((e) => ({
              id: e.exercise_id,
              name: e.name_de,
              equipment: e.equipment_label,
            })),
            expandable,
          },
        ]
      : [];
  });
}

function countLine(
  liked: number,
  avoided: number,
  separator: string,
): string | null {
  const parts = [
    ...(liked ? [`${liked} mag ich`] : []),
    ...(avoided ? [`${avoided} meide ich`] : []),
  ];
  return parts.length ? parts.join(separator) : null;
}

/** Names shown per list before the rest is only counted. */
const NAMES_SHOWN = 3;

/** "Mag ich: Bankdrücken, Kniebeugen · Meide ich: Kreuzheben", or null. */
export function exerciseChoiceLine(
  p: Pick<CardProfile, "likedExercises" | "avoidedExercises">,
): string | null {
  const parts = (
    [
      ["Mag ich", p.likedExercises ?? []],
      ["Meide ich", p.avoidedExercises ?? []],
    ] as const
  ).flatMap(([label, ids]) => {
    if (!ids.length) return [];
    const names = ids
      .slice(0, NAMES_SHOWN)
      .map((id) => starterExercise(id)?.name_de ?? id)
      .join(", ");
    const more = ids.length - NAMES_SHOWN;
    return [`${label}: ${names}${more > 0 ? ` +${more}` : ""}`];
  });
  return parts.length ? parts.join(" · ") : null;
}

/* ----------------------------------------------------------- questions */

export const AREA_IDS = ["strength", "run", "mobility", "morning"] as const;
export type AreaId = (typeof AREA_IDS)[number];

export type CardQuestion = {
  id: string;
  title: string;
  /** Short name for the answered line. */
  short: string;
  /** The answer in words; null while the question is open. */
  answer: string | null;
  optional?: boolean;
  /** Several answers are possible; the card says so under the title. */
  several?: true;
  /** One answer, but it moves on only with "Weiter" (the day counts). */
  confirm?: true;
  /**
   * Asked under "Genauer machen" (23.12.2026): the plan is built without it
   * and gets better with it. Always voluntary.
   */
  extra?: true;
  /**
   * The answer is there but does not fit the week (no rest day left, more
   * runs than days): the question stays open and "Weiter" does not move on.
   */
  blocked?: true;
};

/** Which questions of an area: the short main run, or the voluntary rest. */
export type QuestionPart = "main" | "extra";

const labelOf = (
  list: readonly { value: string; label: string }[],
  value: string | undefined,
) => list.find((o) => o.value === value)?.label ?? null;

const listOf = <T extends string>(
  values: readonly T[] | undefined,
  labels: Record<T, string>,
) => (values?.length ? values.map((v) => labels[v]).join(", ") : null);

const standQuestions = (
  area: "strength" | "run",
  stand: Profile["strengthStand"],
): CardQuestion[] => [
  {
    id: "recent",
    title:
      area === "run"
        ? "Wie oft bist du in den letzten 3 Monaten gelaufen?"
        : "Wie hast du in den letzten 3 Monaten trainiert?",
    short: "Letzte 3 Monate",
    answer: labelOf(
      area === "run" ? STAND_RECENT_RUN : STAND_RECENT,
      stand?.recent,
    ),
  },
  {
    id: "years",
    title:
      area === "run"
        ? "Wie lange läufst du schon?"
        : "Wie lange trainierst du schon?",
    short: "Erfahrung",
    answer: standNever(stand)
      ? STAND_NEVER.label
      : labelOf(STAND_YEARS, stand?.years),
  },
  ...(standNeedsPause(stand)
    ? [
        {
          id: "pause",
          title:
            stand?.recent === "none"
              ? "Wie lange pausierst du schon?"
              : "Wie lang war deine letzte längere Pause?",
          short: "Pause",
          answer: labelOf(STAND_PAUSE, stand?.pause),
        },
      ]
    : []),
];

const performance = (answer: string | null): CardQuestion => ({
  id: "performance",
  title: "Aktuelle Leistung",
  short: "Leistung",
  answer,
  optional: true,
  extra: true,
});

const kgShown = (kg: number) => String(kg).replace(".", ",");

function liftsSummary(p: Profile): string | null {
  const parts = CARD_LIFTS.flatMap(([id, label]) => {
    const f = p.lifts?.[id];
    return f ? [`${label} ${kgShown(f.kg)} × ${f.reps}`] : [];
  });
  if (p.pullUp)
    parts.push(
      `Klimmzug ${p.pullUp.kg ? `+${kgShown(p.pullUp.kg)} kg ` : ""}× ${p.pullUp.reps}`,
    );
  return parts.length ? parts.join(" · ") : null;
}

function runRefSummary(ref: Profile["runRef"]): string | null {
  if (!ref) return null;
  const distance =
    labelOf(RUN_REF_DISTANCES, String(ref.distance_m)) ??
    `${ref.distance_m / 1000} km`;
  return `${distance} in ${formatRunTime(ref.time_s)}`;
}

export const FOCUS_REGION_LABEL = {
  balanced: "Ausgewogen",
  upper: "Oberkörper",
  lower: "Unterkörper",
} as const;

/** The equipment at home is asked once "Zuhause" is among the places. */
export const equipmentAsked = (p: CardProfile) =>
  p.places?.includes("home") === true;

/** The answered line of the equipment question; null while open. */
function equipmentText(p: CardProfile): string | null {
  if (p.equipment === undefined) return null;
  return p.equipment.length
    ? p.equipment.map((e) => EQUIPMENT_LABEL[e]).join(", ")
    : "Keine Geräte";
}

/** Where the places are mixed and the training days fixed, a place per day. */
export const placeByDayAsked = (p: CardProfile) =>
  (p.places?.length ?? 0) > 1 && !!p.trainingDays?.length && !p.daysChange;

function placeByDayText(p: CardProfile): string | null {
  const days = (p.trainingDays ?? []).filter((d) => p.placeByDay?.[d]);
  return days.length
    ? days
        .map(
          (d) =>
            `${WEEKDAY_SHORT[WEEKDAYS.indexOf(d)]} ${PLACE_LABEL[p.placeByDay![d]!]}`,
        )
        .join(", ")
    : null;
}

/** Body areas to spare: asked once, in the first area the user chose. */
function protectQuestion(p: CardProfile, area: AreaId): CardQuestion[] {
  const first = p.strength ? "strength" : "run";
  if (area !== first) return [];
  return [
    {
      id: "protect",
      title: "Gibt es Bereiche, die du schonen willst?",
      short: "Schonen",
      answer: listOf(p.protectAreas, BODY_AREA_LABEL),
      optional: true,
      several: true,
    },
  ];
}

/**
 * The strength days as the answered line says them; null while open. With
 * changing days the question holds the counts as well: the days in total and,
 * with running, how many of them are strength.
 */
function strengthDaysAnswer(p: CardProfile): string | null {
  if (p.daysChange === true) {
    if (p.days === undefined) return null;
    const total = `${p.days} ${p.days === 1 ? "Tag" : "Tage"}`;
    if (!p.run) return `Wechselnd, ${total}`;
    return p.strengthDays === undefined
      ? null
      : `Wechselnd, ${total}, ${p.strengthDays}× Kraft`;
  }
  return p.trainingDays?.length ? weekdaysText(p.trainingDays) : null;
}

/** The running days as the answered line says them; null while open. */
function runsAnswer(p: CardProfile): string | null {
  if (p.daysChange !== true && p.runDays?.length)
    return weekdaysText(p.runDays);
  return p.runsPerWeek === undefined ? null : `${p.runsPerWeek}× pro Woche`;
}

/**
 * Every question of one area in asking order, with what is answered. The main
 * run first (23.12.2026: short, what the plan cannot do without, and the
 * focus muscles, which Kevin wants up front), then the voluntary ones
 * (`extra`) that only sharpen the plan.
 */
function allAreaQuestions(area: AreaId, p: CardProfile): CardQuestion[] {
  const number = (n: number | undefined, unit = "") =>
    n === undefined ? null : `${n}${unit}`;
  switch (area) {
    case "strength":
      return [
        {
          id: "goals",
          title: "Was ist dein Ziel?",
          short: "Ziel",
          answer: listOf(p.goals, GOAL_LABEL),
          several: true,
        },
        {
          id: "focusAreas",
          title: "Welche Muskeln sind dir besonders wichtig?",
          short: "Fokus",
          answer:
            p.focusAreas === undefined
              ? null
              : p.focusAreas.length
                ? p.focusAreas.map((a) => FOCUS_AREA_LABEL[a]).join(", ")
                : "Ausgewogen",
          optional: true,
        },
        ...standQuestions("strength", p.strengthStand),
        {
          id: "days",
          title: "An welchen Tagen trainierst du?",
          short: "Tage",
          answer: strengthDaysAnswer(p),
          several: true,
        },
        {
          id: "minutes",
          title: "Wie lang darf ein Training dauern?",
          short: "Dauer",
          answer: number(p.minutes, " Min."),
        },
        {
          id: "places",
          title: "Wo trainierst du?",
          short: "Ort",
          answer: listOf(p.places, PLACE_LABEL),
          several: true,
        },
        // 22.12.2026: never plan a home without a word on its equipment.
        ...(equipmentAsked(p)
          ? [
              {
                id: "equipment",
                title: "Welche Geräte hast du zuhause?",
                short: "Geräte zuhause",
                answer: equipmentText(p),
                several: true as const,
              },
            ]
          : []),
        ...protectQuestion(p, "strength"),
        performance(liftsSummary(p)),
        {
          id: "exercises",
          title: "Übungen, die du magst oder meidest",
          short: "Übungen",
          answer: countLine(
            p.likedExercises?.length ?? 0,
            p.avoidedExercises?.length ?? 0,
            ", ",
          ),
          optional: true,
          extra: true,
        },
        ...(placeByDayAsked(p)
          ? [
              {
                id: "placeByDay",
                title: "Wo trainierst du an welchem Tag?",
                short: "Ort je Tag",
                answer: placeByDayText(p),
                optional: true,
                extra: true as const,
              },
            ]
          : []),
        ...(!p.mobility && !p.morning
          ? [
              {
                id: "job",
                title: "Wie sieht dein Alltag aus?",
                short: "Alltag",
                answer: p.job ? JOB_LABEL[p.job] : null,
                optional: true,
                extra: true as const,
              },
            ]
          : []),
      ];
    case "run":
      return [
        {
          id: "runGoals",
          title: "Was ist dein Ziel?",
          short: "Ziel",
          answer: listOf(p.runGoals, RUN_GOAL_LABEL),
          several: true,
        },
        ...standQuestions("run", p.runStand),
        {
          id: "runDays",
          title: p.daysChange
            ? "Wie oft läufst du pro Woche?"
            : "An welchen Tagen läufst du?",
          short: "Lauftage",
          answer: runsAnswer(p),
          ...(p.daysChange
            ? { confirm: true as const }
            : { several: true as const }),
        },
        // Owner, 22.12.2026: what comes first is the user's call as well.
        ...(p.strength
          ? [
              {
                id: "priority",
                title: "Was ist dir wichtiger?",
                short: "Wichtiger",
                answer: p.priority ? DAY_PRIORITY_LABEL[p.priority] : null,
              },
            ]
          : []),
        ...protectQuestion(p, "run"),
        // Who has not run lately has no answer here and starts from the bottom.
        ...(p.runStand?.recent !== undefined && p.runStand.recent !== "none"
          ? [
              {
                id: "longestRun",
                title: "Dein längster Lauf in den letzten 4 Wochen",
                short: "Längster Lauf",
                answer: number(p.longestRun, " Min."),
                optional: true as const,
                extra: true as const,
              },
              {
                id: "longRun",
                title: "Wie lang darf dein langer Lauf höchstens sein?",
                short: "Langer Lauf",
                answer:
                  p.longRunMax === undefined
                    ? null
                    : `${p.longRunMax} Min.${p.longRunFirm ? ", fest" : ""}`,
                optional: true as const,
                extra: true as const,
              },
            ]
          : []),
        performance(runRefSummary(p.runRef)),
      ];
    case "mobility":
      return [
        {
          id: "mobilityFocus",
          title: "Wo willst du beweglicher werden?",
          short: "Bereiche",
          answer: listOf(p.mobilityFocus, MOB_FOCUS_LABEL),
          several: true,
        },
        ...(p.strength
          ? [
              {
                id: "placement",
                title: "Wann soll Mobility stattfinden?",
                short: "Wann",
                answer: labelOf(PLACEMENTS, p.placement),
                optional: true,
              },
            ]
          : []),
        {
          id: "job",
          title: "Wie sieht dein Alltag aus?",
          short: "Alltag",
          answer: p.job ? JOB_LABEL[p.job] : null,
        },
      ];
    case "morning":
      return [
        {
          id: "morningMinutes",
          title: "Wie lang darf sie sein?",
          short: "Dauer",
          answer: number(p.morningMinutes, " Min."),
        },
      ];
  }
}

/** The day questions: an answer that does not fit the week keeps them open. */
const DAY_QUESTIONS: Partial<Record<AreaId, string>> = {
  strength: "days",
  run: "runDays",
};

/** The questions of one area: the main run, or the voluntary rest. */
export function areaQuestions(
  area: AreaId,
  p: CardProfile,
  part: QuestionPart = "main",
): CardQuestion[] {
  const blocked = dayBudgetBlocks(dayBudgetOfCard(p));
  return allAreaQuestions(area, p)
    .filter((q) => (q.extra === true) === (part === "extra"))
    .map((q) =>
      blocked && q.id === DAY_QUESTIONS[area] && q.answer !== null
        ? { ...q, blocked: true as const }
        : q,
    );
}

/** Whether "Genauer machen" has anything to ask for the chosen areas. */
export const extraAreasOf = (p: CardProfile): AreaId[] =>
  AREA_IDS.filter((a) => p[a] && areaQuestions(a, p, "extra").length > 0);

export type EditorProgress = { done: number; total: number };

/**
 * The badge above the editor: the answers the plan cannot do without, over
 * all chosen areas. Voluntary questions do not count, so the badge is full
 * exactly when the plan can be asked for.
 */
export function editorProgress(p: CardProfile): EditorProgress {
  let done = 0;
  let total = 0;
  for (const area of AREA_IDS) {
    if (!p[area]) continue;
    for (const q of areaQuestions(area, p)) {
      if (q.optional) continue;
      total += 1;
      if (q.answer !== null && !q.blocked) done += 1;
    }
  }
  return { done, total };
}

/** Every question that is not voluntary has an answer. */
export const areaComplete = (area: AreaId, p: CardProfile) =>
  areaQuestions(area, p).every(
    (q) => q.optional || (q.answer !== null && !q.blocked),
  );

/** The next chosen area after `done` that still lacks an answer. */
export function nextArea(done: AreaId, p: CardProfile): AreaId | null {
  const at = AREA_IDS.indexOf(done);
  const order = [...AREA_IDS.slice(at + 1), ...AREA_IDS.slice(0, at)];
  return order.find((a) => p[a] && !areaComplete(a, p)) ?? null;
}

/* ------------------------------------------------------- required rows */

/** The card's key and label for a required field. */
const ROW: Partial<Record<RequiredProfileField, [string, string]>> = {
  path: ["path", "Wie du starten möchtest"],
  "training.primary_goal": ["goal", "Hauptziel Kraft"],
  "training.experience": ["strengthStand", "Trainingsstand Kraft"],
  "training.run.aims": ["runGoal", "Hauptziel Laufen"],
  "training.run.background": ["runStand", "Trainingsstand Laufen"],
  "training.mobility_focus": ["mobilityFocus", "Mobility-Bereiche"],
  "training.job": ["job", "Alltag"],
  "training.morning_minutes": ["morningMinutes", "Dauer der Morgenroutine"],
  "training.days_per_week": ["days", "Trainingstage"],
  "training.session_minutes": ["minutes", "Minuten pro Training"],
  "training.environment": ["places", "Ort"],
  "person.health_notice": ["healthNotice", "Bestätigungen"],
  "training.modules": ["modules", "Kraft oder Laufen dazu"],
  "training.equipment": ["equipment", "Geräte zuhause"],
};

/**
 * What only the card insists on, besides the server's required answers (a
 * field the server already requires is not listed twice): the total days
 * for running alone, and with running the days of each area (weekdays, or
 * with changing days a count). Strength alone needs no more than the total.
 */
function cardRows(state: OnboardingState): RequiredRow[] {
  const profile = state.session.profile;
  const p = cardProfileOf(profile);
  if (profile.path !== "arnold_plan" || !p.run) return [];
  const server: readonly string[] = requiredFieldsOf(profile);
  const fixed = p.daysChange !== true;
  type Row = [field: string, key: string, label: string, answered: boolean];
  const priority: Row[] = p.strength
    ? [
        [
          "card.priority",
          "priority",
          "Kraft oder Laufen wichtiger",
          p.priority !== undefined,
        ],
      ]
    : [];
  const rows: Row[] = [
    p.strength
      ? [
          "card.strength_days",
          "strengthDays",
          "Krafttage",
          (fixed && !!p.trainingDays?.length) || p.strengthDays !== undefined,
        ]
      : [
          "training.days_per_week",
          "days",
          "Trainingstage",
          p.days !== undefined,
        ],
    [
      "card.run_days",
      "runDays",
      "Lauftage",
      (fixed && !!p.runDays?.length) || p.runsPerWeek !== undefined,
    ],
    ...priority,
  ];
  return rows
    .filter(([field]) => !server.includes(field))
    .map(([, key, label, answered]) => ({
      key,
      label,
      value: answered ? "ok" : null,
    }));
}

/** The server's "the split of strength and running fits" (day questions). */
const DAY_SPLIT_FIELD = "training.run_placement";

function requiredRows(state: OnboardingState): RequiredRow[] {
  const missing = new Set(state.progress.missing_fields);
  return (
    requiredFieldsOf(state.session.profile)
      // The day questions of the areas answer the server's split field.
      .filter((field) => field !== "path" && field !== DAY_SPLIT_FIELD)
      .map((field) => {
        const [key, label] = ROW[field] ?? [field, field];
        return { key, label, value: missing.has(field) ? null : "ok" };
      })
  );
}

/**
 * Where "Zurück" leads from a step: from the wait for the proposal to the
 * answers it was asked with, not to the start page.
 */
export const stepBackOf = (index: number, waiting: boolean) =>
  waiting ? 1 : index - 1;

/**
 * The days as the setup counts them: the server's own count
 * (`trainingDayBudget`, `dayBudgetOf`, Kevin 09.12.2026), fed with what the
 * card shows. Strength alone has the total for its count.
 */
export function dayBudgetOfCard(p: CardProfile): DayBudget {
  return trainingDayBudget({
    modules: {
      strength: p.strength,
      running: p.run,
      mobility: false,
      morning_routine: false,
    },
    days_per_week: p.days ?? null,
    days_change_weekly: p.daysChange,
    training_days: p.trainingDays,
    strength_days_per_week: p.run ? p.strengthDays : p.days,
    run: { weekdays: p.runDays, runs_per_week: p.runsPerWeek },
  } as Parameters<typeof trainingDayBudget>[0]);
}

/**
 * Advice for a start with many days: the days stay as chosen, the plan eases
 * sets, minutes and pace instead (R-F14-01, R-F14-05, R-F96-02).
 */
export function dayAdviceOf(p: CardProfile): string | null {
  const { strengthSessions: k, runSessions: l } = dayBudgetOfCard(p);
  const lines: string[] = [];
  if (
    p.strength &&
    experienceOf(p.strengthStand) === "beginner" &&
    k > BEGINNER_MAX_STRENGTH_DAYS_DEFAULT
  )
    lines.push(
      `Zum Einstieg reichen meist ${BEGINNER_MAX_STRENGTH_DAYS_DEFAULT} Krafttage. Bei ${k} plant Arnold weniger Sätze pro Tag.`,
    );
  const most =
    p.runStand?.recent === "none"
      ? BEGINNER_MAX_RUNS_NO_RECENT
      : BEGINNER_MAX_RUNS;
  if (p.run && experienceOf(p.runStand) === "beginner" && l > most)
    lines.push(
      `Zum Einstieg reichen meist ${most} Läufe. Bei ${l} plant Arnold sie kurz und locker.`,
    );
  return lines.length ? lines.join(" ") : null;
}

/**
 * What the card says about the days under the questions and at the button:
 * "x von y Tagen vergeben", once the days fit the week in one line
 * (`daySummary`), why the answers do not fit, and whether that blocks the
 * plan. The words come from `day-budget.ts`.
 */
export function dayNoteOf(p: CardProfile): {
  label: string | null;
  /** What is no training day, under the week; null while the week is open. */
  extra: string | null;
  message: string | null;
  advice: string | null;
  blocked: boolean;
} {
  if (!(p.strength || p.run))
    return {
      label: null,
      extra: null,
      message: null,
      advice: null,
      blocked: false,
    };
  const budget = dayBudgetOfCard(p);
  const settled =
    budget.total !== null &&
    !dayBudgetBlocks(budget) &&
    !budget.free &&
    (!p.strength || budget.strengthSessions > 0) &&
    (!p.run || budget.runSessions > 0);
  // Both areas, a day of the total still free: it stays a rest day.
  const open =
    !dayBudgetBlocks(budget) &&
    budget.free &&
    p.strength &&
    p.run &&
    // Not while one of the two is still to be answered: its days come yet.
    budget.strengthSessions > 0 &&
    budget.runSessions > 0
      ? budget.free === 1
        ? "Noch 1 Tag frei. Arnold lässt ihn als Ruhetag."
        : `Noch ${budget.free} Tage frei. Arnold lässt sie als Ruhetage.`
      : null;
  return {
    label: settled ? daySummary(budget) : dayBudgetLabel(budget),
    // Only said where it applies: with mobility or the morning routine.
    extra: settled && (p.mobility || p.morning) ? DAYS_BESIDES_DE : null,
    message: budget.message_de ?? open,
    advice: dayAdviceOf(p),
    blocked: dayBudgetBlocks(budget),
  };
}

/** From this many strength days on, long sessions are not filled. */
const MANY_STRENGTH_DAYS = 5;

/**
 * Said at the question for the minutes: on many strength days Arnold plans
 * shorter sessions (the week's sets are shared out), so who wants long ones
 * is better off with fewer days. A hint, nothing is changed.
 */
export function minutesNoteOf(p: CardProfile): string | null {
  const strengthDays = dayBudgetOfCard(p).strengthSessions;
  return p.strength && strengthDays >= MANY_STRENGTH_DAYS
    ? `Bei ${strengthDays} Krafttagen plant Arnold eher kürzere Einheiten, damit du dich erholst. Willst du 90 Minuten oder länger trainieren, passen weniger Krafttage besser.`
    : null;
}

/** Without a ticked area the only open question is which one. */
export function askForArea<
  V extends {
    profile: Profile;
    required: RequiredRow[];
    answered: number;
    total: number;
    canCreatePlan: boolean;
  },
>(view: V): V {
  if (hasArea(view.profile)) return view;
  return {
    ...view,
    required: [{ key: "area", label: "mindestens ein Bereich", value: null }],
    answered: 0,
    total: 1,
    canCreatePlan: false,
  };
}

/* ---------------------------------------------------------------- plan */

const reps = (min: number | null, max: number | null) =>
  min === null && max === null
    ? "?"
    : min === max || max === null
      ? `${min}`
      : min === null
        ? `${max}`
        : `${min}–${max}`;

/** Short keys older plans carry for the same splits. */
const SPLIT_ALIAS: Record<string, Split> = {
  ppl: "push_pull_legs",
  fullbody: "full_body",
  full_body_3x: "full_body",
  upper_lower_4x: "upper_lower",
};
const splitLabel = (raw: string | null) => {
  const key = raw ? (SPLIT_ALIAS[raw.toLowerCase()] ?? raw) : null;
  return key && key in SPLIT_LABEL
    ? SPLIT_LABEL[key as Split]
    : key && key !== "auto"
      ? key
      : "Dein Aufbau";
};

const mobilityName = new Map(MOBILITY_CATALOG.map((e) => [e.id, e.name_de]));

/**
 * The muscle groups a session is for, by planned sets: a group with less than
 * half the sets of the biggest one is a side dish ("Unterkörper" with one arm
 * exercise is not named after the arms).
 */
function focusOf(
  items: readonly {
    exercise_primary_muscle: string;
    target_sets: number | null;
  }[],
): string {
  const sets = new Map<string, number>();
  for (const { exercise_primary_muscle: muscle, target_sets } of items)
    if (muscle && muscle !== "nicht angegeben")
      sets.set(muscle, (sets.get(muscle) ?? 0) + (target_sets ?? 1));
  const most = Math.max(0, ...sets.values());
  return [...sets]
    .filter(([, n]) => n * 2 >= most)
    .sort((a, b) => b[1] - a[1])
    .slice(0, 3)
    .map(([muscle]) => muscle)
    .join(", ");
}

/** The card's plan from the stored draft plus Arnold's figures. */
export const cardPlanOf = (state: OnboardingState): Plan | null =>
  cardPlanFrom(state.plan, state.plan_insights, state.load_estimates);

/** The card's plan from a stored version, Arnold's figures and estimates. */
export function cardPlanFrom(
  plan: TrainingPlanVersion | null,
  insights: PlanInsights | null,
  loadEstimates: OnboardingState["load_estimates"],
): Plan | null {
  if (!plan) return null;
  const estimates = new Map(loadEstimates.map((e) => [e.plan_item_id, e]));
  const strength: PlanDay[] = plan.sessions
    .map((session) => {
      const items = session.exercises.filter((e) => e.status === "active");
      const exercises: PlanExercise[] = items.map((item) => {
        const est = estimates.get(item.plan_item_id);
        const kg = item.target_load_kg;
        return {
          id: item.plan_item_id,
          exerciseId: item.exercise_id,
          name: item.exercise_name,
          sets: item.target_sets,
          reps: reps(item.rep_min, item.rep_max),
          kg,
          estimated: kg !== null && est?.normal === kg,
          // Added weight is optional: without one it is the body alone.
          ...(kg === null &&
          (item.target_load_basis === "bodyweight_only" ||
            item.target_load_basis === "added")
            ? {
                noWeight: noWeightText(
                  starterExercise(item.exercise_id)?.equipment_label,
                ),
              }
            : {}),
          muscle: item.exercise_primary_muscle,
        };
      });
      const focus = focusOf(items);
      return {
        id: session.session_id,
        kind: "strength" as const,
        name: session.session_name,
        focus,
        weekday: session.preferred_weekday ?? null,
        exercises,
      };
    })
    .filter((day) => day.exercises.length > 0);
  const activeRuns = (plan.run_sessions ?? []).filter(
    (r) => r.status === "active",
  );
  // This week's minutes of a run on a day of its own, when the week starts
  // it shorter than the plan holds it (after little running last week). The
  // card then says both, so its minutes match the ones above the plan.
  const thisWeekOf = (r: (typeof activeRuns)[number]): number | null => {
    const day = r.preferred_weekday;
    const planned = r.template.minutes?.[0];
    if (!insights || day == null || planned == null) return null;
    const entry = insights.week[day - 1];
    if (
      !entry ||
      entry.kinds.includes("strength") ||
      activeRuns.filter((o) => o.preferred_weekday === day).length !== 1
    )
      return null;
    const minutes = entry.minutes;
    return typeof minutes === "number" && minutes > 0 && minutes < planned
      ? minutes
      : null;
  };
  const routineOf = (sessionId: string) =>
    insights?.run_routines?.find((g) => g.session_ids.includes(sessionId))
      ?.routine;
  const runs: PlanDay[] = activeRuns.map((r) => {
    const routine = routineOf(r.session_id);
    const rows = runRowsOf(r);
    const planDuration = rows.items.find((i) => i.name === "Dauer")?.detail;
    const now = thisWeekOf(r);
    if (now !== null) {
      rows.items = rows.items.map((item) =>
        item.name === "Dauer"
          ? {
              ...item,
              detail: `Diese Woche ${now} Min., später ${item.detail}`,
              note: "Diese Woche kürzer, damit der Lauf zu deinen letzten Wochen passt.",
            }
          : item,
      );
      rows.summary = `${now} Min.`;
    }
    const steps =
      now === null
        ? insights?.run_steps?.find((s) => s.session_id === r.session_id)?.steps
        : undefined;
    // Straight after the duration: what the minutes are made of.
    if (steps?.length)
      rows.items.splice(1, 0, { name: "Ablauf", detail: "", steps });
    return {
      id: r.session_id,
      kind: "run" as const,
      // A name the user or ChatGPT chose stays; the generic one is replaced.
      name: runCardName(r.session_name, r.run_type),
      focus: RUN_CARD_TEXT[r.run_type].purpose,
      weekday: r.preferred_weekday ?? null,
      runType: r.run_type,
      ...(rows.summary ? { summary: rows.summary } : {}),
      ...(routine ? { routine } : {}),
      ...(planDuration ? { planDuration } : {}),
      exercises: rows.items.map((item, i) => ({
        id: `${r.plan_run_session_id}-${i}`,
        name: item.name,
        sets: null,
        reps: "",
        kg: null,
        estimated: false,
        detail: item.detail,
        ...(item.note ? { note: item.note } : {}),
        ...(item.steps ? { steps: item.steps } : {}),
      })),
    };
  });
  const afterStrengthDay = (m: { after_session_id?: string | null }) => {
    const day = plan.sessions.find(
      (s) => s.session_id === m.after_session_id,
    )?.preferred_weekday;
    return m.after_session_id && day != null ? [day] : null;
  };
  const mobility: PlanDay[] = (plan.mobility_sessions ?? [])
    .filter((m) => m.status === "active")
    .map((m) => ({
      id: m.session_id,
      kind: m.kind === "morning" ? ("morning" as const) : ("mobility" as const),
      name: m.session_name,
      focus: `${m.minutes} Min.`,
      // After strength it lies on that session's day; the stored weekdays
      // are only the days it could follow one.
      weekdays: afterStrengthDay(m) ?? [...m.weekdays],
      exercises: m.template.items.map((item, i) => ({
        id: `${m.session_id}-${i}`,
        name: mobilityName.get(item.exercise_id) ?? item.exercise_id,
        sets: null,
        reps: "",
        kg: null,
        estimated: false,
        detail:
          item.reps !== null
            ? `${item.reps} Wdh.${item.sides === 2 ? " je Seite" : ""}`
            : `${item.seconds_per_side} s${item.sides === 2 ? " je Seite" : ""}`,
      })),
    }));
  const x = plan.explanation;
  // Where each position stands, for the exercises behind the weekly sets.
  const itemPlaces = new Map(
    plan.sessions.flatMap((session) =>
      session.exercises
        .filter((e) => e.status === "active")
        .map(
          (e) =>
            [
              e.plan_item_id,
              {
                name: e.exercise_name,
                day:
                  session.preferred_weekday != null
                    ? WEEKDAY_SHORT[session.preferred_weekday - 1]!
                    : session.session_name,
              },
            ] as const,
        ),
    ),
  );
  return {
    split: splitLabel(plan.split_key),
    ...(insights?.why_de?.length ? { why: [...insights.why_de] } : {}),
    ...(insights?.limits_de?.length ? { limits: [...insights.limits_de] } : {}),
    days: [...strength, ...runs, ...mobility],
    ...(insights
      ? {
          weeklySets: insights.weekly_sets.map((row) => ({
            muscle: row.label,
            sets: row.sets,
            min: row.min,
            max: row.max,
            note: row.note && cardWords(row.note),
            ...(row.exercises
              ? {
                  exercises: row.exercises.flatMap((x) => {
                    const at = itemPlaces.get(x.plan_item_id);
                    return at
                      ? [
                          {
                            id: x.plan_item_id,
                            name: at.name,
                            day: at.day,
                            sets: x.sets,
                            full: x.counted >= x.sets - 0.01,
                          },
                        ]
                      : [];
                  }),
                }
              : {}),
          })),
          week: insights.week.map((d) => d.kinds),
          morningDays: insights.morning_weekdays,
          ...(insights.summary
            ? {
                summary: {
                  strengthDays: insights.summary.strength_days,
                  runDays: insights.summary.run_days,
                  minutesPerSession: insights.summary.minutes_per_session,
                  strengthMinutes:
                    insights.summary.strength_minutes_per_session ?? null,
                  runMinutes: insights.summary.run_minutes_per_session ?? null,
                  strengthMinutesWanted:
                    insights.summary.strength_minutes_wanted ?? null,
                  firstWeekday: insights.summary.first_weekday,
                  firstKind: insights.summary.first_kind,
                  firstMinutes: insights.summary.first_minutes,
                  restWeekdays: [...insights.summary.rest_weekdays],
                },
              }
            : {}),
        }
      : {}),
    ...(x
      ? {
          // ChatGPT wrote these; the card says them in everyday words.
          explanation: {
            summary: cardWords(x.summary),
            split: cardWords(x.split),
            volume: (insights?.weekly_sets ?? [])
              .filter((row) => row.min !== null && row.max !== null)
              .map((row) => ({
                muscle: row.label,
                min: row.min!,
                max: row.max!,
                ...(row.note ? { note: cardWords(row.note) } : {}),
              })),
            exercises: x.exercises.map((e) => ({
              name: e.name,
              reason: cardWords(e.reason),
            })),
            progression: cardWords(x.progression),
            adjust: x.adjust.map(cardWords),
            unknowns: x.unknowns.map(cardWords),
          },
        }
      : {}),
  };
}

/**
 * The head's counts: units, so two sessions on one day stay two. `unitsDiffer`
 * says the days no longer tell the same number.
 */
export function headCountsOf(plan: Plan): {
  strength: number;
  runs: number;
  unitsDiffer: boolean;
} | null {
  if (!plan.summary) return null;
  const strength = plan.days.filter((d) => d.kind === "strength").length;
  const runs = plan.days.filter((d) => d.kind === "run").length;
  return {
    strength,
    runs,
    unitsDiffer:
      strength !== plan.summary.strengthDays || runs !== plan.summary.runDays,
  };
}

/**
 * The head tile "Pro Einheit" (M6): strength and running time apart, only
 * what is planned; the mean over both is the fallback for an older answer.
 * `note` says why strength stays below the minutes the user gave. Figures
 * come from the server; nothing is computed here.
 */
export function sessionMinutesOf(plan: Plan): {
  value: string;
  note: string | null;
} | null {
  const sum = plan.summary;
  if (!sum) return null;
  const parts = [
    sum.strengthMinutes != null && `Kraft ca. ${sum.strengthMinutes} Min.`,
    sum.runMinutes != null && `Lauf ca. ${sum.runMinutes} Min.`,
  ].filter(Boolean) as string[];
  const value = parts.length
    ? parts.join(" · ")
    : sum.minutesPerSession != null
      ? `ca. ${sum.minutesPerSession} Min.`
      : null;
  if (!value) return null;
  const note =
    sum.strengthMinutes != null && sum.strengthMinutesWanted != null
      ? `Du hast ${sum.strengthMinutesWanted} Min. angegeben. Für dein Ziel reichen ca. ${sum.strengthMinutes} Min. Krafttraining, mehr Sätze bringen hier keinen Zusatznutzen.`
      : null;
  return { value, note };
}

/** The name of the week's first unit: the earliest day, not the first row. */
export function firstUnitNameOf(plan: Plan): string | null {
  const sum = plan.summary;
  if (!sum?.firstWeekday || !sum.firstKind) return null;
  if (sum.firstKind !== "strength") return "Lauf";
  const strength = plan.days.filter((d) => d.kind === "strength");
  return (
    (strength.find((d) => d.weekday === sum.firstWeekday) ?? strength[0])
      ?.name ?? null
  );
}

/** Weekdays (1–7) that carry two or more strength sessions. */
export const doubleStrengthDaysOf = (plan: Plan) =>
  doubleDaysOf(plan, "strength");

/** Weekdays (1–7) that carry two or more runs. */
export const doubleRunDaysOf = (plan: Plan) => doubleDaysOf(plan, "run");

function doubleDaysOf(plan: Plan, kind: "strength" | "run"): number[] {
  const count = new Map<number, number>();
  for (const d of plan.days)
    if (d.kind === kind && d.weekday)
      count.set(d.weekday, (count.get(d.weekday) ?? 0) + 1);
  return [...count]
    .filter(([, n]) => n > 1)
    .map(([day]) => day)
    .sort((a, b) => a - b);
}

/**
 * Whether the draft was changed since the proposal (own edits, chat): a
 * rebuild loses that, also when the answers have changed meanwhile.
 */
export function editedSinceProposal(state: OnboardingState): boolean {
  const reference = state.session.plan_draft_reference;
  return (
    // An outdated draft is replaced anyway: its own notice says so, and a
    // second warning about lost edits would only repeat it.
    state.plan_outdated !== true &&
    state.plan !== null &&
    reference !== null &&
    state.plan.row_revision !== reference.row_revision
  );
}

/**
 * How `next` stands to `shown`: 1 newer, 0 the same point, -1 older. Every
 * accepted write bumps the session's revision; edits of the draft bump the
 * draft's own revision, and a rebuilt draft is a newer version. A late answer
 * (poll, tool result, a toolOutput the host hands over again) must never
 * replace what is newer.
 */
export function freshnessOf(
  shown: OnboardingState,
  next: OnboardingState,
): -1 | 0 | 1 {
  const sign = (n: number) => (n > 0 ? 1 : n < 0 ? -1 : 0);
  const bySession = sign(next.session.revision - shown.session.revision);
  if (bySession !== 0) return bySession;
  const a = shown.plan;
  const b = next.plan;
  if (!a || !b) return a ? -1 : b ? 1 : 0;
  if (a.plan_version_id === b.plan_version_id)
    return sign(b.row_revision - a.row_revision);
  return sign(Date.parse(b.created_at_utc) - Date.parse(a.created_at_utc));
}

/** True when `next` may replace `shown`: it is not older. */
export const mayReplace = (shown: OnboardingState, next: OnboardingState) =>
  freshnessOf(shown, next) >= 0;

/* ---------------------------------------------------------------- view */

/** Where the card is, from the server's status. */
export function phaseOf(state: OnboardingState, wearable: Wearable): Phase {
  const s = state.session;
  switch (s.status) {
    case "COMPLETED":
      // Finished: only a pairing the user is in the middle of stays open. A
      // card opened again never returns to the step that is long done.
      return wearable === "connect" ? "wearable" : "done";
    case "PLAN_CONFIRMED":
    case "READY_TO_FINISH":
      return "wearable";
    case "REVIEWING_PLAN":
      return state.plan ? "plan" : "profile";
    case "WAITING_FOR_PLAN_PROPOSAL":
      return "profile";
    default:
      return s.profile.path ? "profile" : "welcome";
  }
}

/**
 * The stored state with changes that are not saved yet: what is still missing
 * is read from the changed answers with the server's own rules.
 */
export function editedStateOf(
  state: OnboardingState,
  patch: OnboardingProfilePatch | null,
): OnboardingState {
  const before = state.session.profile;
  const profile: OnboardingProfile = patch
    ? { ...before, ...mergeProfile(before, patch) }
    : before;
  // A tap on the health notice is stored with the server's time.
  if (patch?.person?.health_notice)
    profile.person = {
      ...profile.person,
      health_notice: {
        text_version: HEALTH_NOTICE_TEXT_VERSION,
        acknowledged_at_utc: before.updated_at_utc ?? "",
        adult_confirmed: true,
      },
    };
  return {
    ...state,
    session: { ...state.session, profile },
    progress: buildProgress(profile, {
      step: state.progress.current_step,
      can_request_plan: isProfileComplete(profile),
      can_confirm_plan: false,
    }),
  };
}

/** The whole card model. `wearable` is the card's own step after the plan. */
export function cardViewOf(
  state: OnboardingState,
  wearable: Wearable,
  /** The user's local day; without it no goals are suggested. */
  today?: string,
): OnboardingView {
  const plan = cardPlanOf(state);
  const own = cardRows(state);
  const answeredOwn = own.filter((r) => r.value !== null).length;
  // The server counts its split field; the card shows no row for it, the
  // day questions of the areas stand in for it.
  const split = requiredFieldsOf(state.session.profile).includes(
    DAY_SPLIT_FIELD,
  )
    ? {
        total: 1,
        answered: state.progress.missing_fields.includes(DAY_SPLIT_FIELD)
          ? 0
          : 1,
      }
    : { total: 0, answered: 0 };
  return {
    phase: phaseOf(state, wearable),
    profile: cardProfileOf(state.session.profile),
    required: [...requiredRows(state), ...own],
    answered: state.progress.answered_required - split.answered + answeredOwn,
    total: state.progress.total_required - split.total + own.length,
    canCreatePlan:
      state.progress.can_request_plan && answeredOwn === own.length,
    plan,
    goals: today ? cardGoalsOf(state, plan, today) : [],
    confirmed:
      state.session.status === "PLAN_CONFIRMED" ||
      state.session.status === "READY_TO_FINISH" ||
      state.session.status === "COMPLETED",
    wearable,
  };
}

const GOAL_LABEL_OF: Record<string, string> = {
  squat: "Kniebeuge",
  deadlift: "Kreuzheben",
  "bench-press": "Bankdrücken",
  "overhead-press": "Schulterdrücken",
  "pull-up": "Klimmzug",
};
const RUN_DISTANCE_LABEL: Record<number, string> = {
  5000: "5 km",
  10000: "10 km",
  21097: "Halbmarathon",
};
/** 21.1 km as a goal is the half marathon's 21,097 m. */
const raceName = (metres: number) =>
  RUN_DISTANCE_LABEL[metres === 21_100 ? 21_097 : Math.round(metres)] ??
  `${String(metres / 1000).replace(".", ",")} km`;
const kgText = (kg: number) => `${String(kg).replace(".", ",")} kg`;

/**
 * Lifts the user gave a figure for whose exercise is not in the plan, so they
 * get no goal (swapped away or never chosen). The figure stays stored.
 */
export function goalsWithoutExerciseOf(
  state: OnboardingState,
  plan: Plan | null,
  today: string,
): string[] {
  if (!plan?.days.some((d) => d.kind === "strength")) return [];
  const inPlan = new Set(
    plan.days.flatMap((d) => d.exercises.map((e) => e.exerciseId)),
  );
  return (
    Object.entries(GOAL_LABEL_OF)
      .filter(
        ([id]) =>
          !inPlan.has(id) &&
          suggestionsForSetup(state.session.profile.training, [id], today).some(
            (g) => g.exercise_id === id,
          ),
      )
      // The catalog's full name: a dumbbell press in the plan does not make
      // "Schulterdrücken" missing, the barbell one is.
      .map(([id, label]) => starterExercise(id)?.name_de ?? label)
  );
}

/**
 * One sentence on why the proposal has no suggested goals (the box "Deine
 * Ziele" stays and says it): lifts without their exercise in the plan, no
 * figure of the user's current performance, or no goal that fits. Null when
 * there are goals, or the plan has neither strength nor runs, where goals do
 * not apply.
 */
export function noGoalsReasonOf(
  state: OnboardingState,
  plan: Plan | null,
  today: string,
): string | null {
  if (!plan?.days.some((d) => d.kind === "strength" || d.kind === "run"))
    return null;
  if (cardGoalsOf(state, plan, today).length) return null;
  const missing = goalsWithoutExerciseOf(state, plan, today);
  if (missing.length)
    return `Ohne Ziel, weil die Übung nicht im Plan steht: ${missing.join(", ")}.`;
  const t = state.session.profile.training;
  const figures =
    Object.keys(normalizeKnownLoads(t.known_loads)).length > 0 ||
    !!t.known_pull_up ||
    !!t.run?.reference;
  return figures
    ? "Gerade gibt es keine Ziele, die zu den Übungen in diesem Plan und deinen Angaben passen."
    : "Für Zielvorschläge fehlt deine aktuelle Leistung. Trage sie unter „Angaben ändern“ nach.";
}

/** The suggested goals for the proposed plan, in words. */
export function cardGoalsOf(
  state: OnboardingState,
  plan: Plan | null,
  today: string,
): CardGoal[] {
  if (!plan) return [];
  const ids = plan.days.flatMap((d) =>
    d.exercises.flatMap((e) => (e.exerciseId ? [e.exerciseId] : [])),
  );
  return suggestionsForSetup(state.session.profile.training, ids, today).map(
    (g) =>
      g.kind === "exercise_load"
        ? {
            key: g.key,
            label: GOAL_LABEL_OF[g.exercise_id!] ?? g.exercise_id!,
            from: kgText(g.from!),
            to: kgText(g.target_value),
            exerciseId: g.exercise_id!,
          }
        : g.kind === "exercise_reps"
          ? {
              key: g.key,
              label: GOAL_LABEL_OF[g.exercise_id!] ?? g.exercise_id!,
              from: `${g.from} Wdh.`,
              to: `${g.target_value} Wdh.`,
              exerciseId: g.exercise_id!,
            }
          : g.kind === "run_distance"
            ? {
                key: g.key,
                label: raceName(g.target_value * 1000),
                from: "",
                to: `${String(g.target_value).replace(".", ",")} km`,
              }
            : {
                key: g.key,
                label: raceName(g.run_distance_m!),
                from: g.from === null ? "" : formatRunTime(g.from),
                to: formatRunTime(g.target_value),
              },
  );
}

/** The goal line at its exercise: "Ziel 100 kg", like a suggested one. */
export const addedGoalLine = (goal: AddedGoal) =>
  `Ziel ${goal.kind === "exercise_load" ? kgText(goal.target_value) : `${goal.target_value} Wdh.`}`;

/** A goal the user named during the setup, in words. */
export function addedGoalText(goal: AddedGoal): string {
  const value = String(goal.target_value).replace(".", ",");
  switch (goal.kind) {
    case "exercise_load":
    case "exercise_reps": {
      const id = goal.exercise_id!;
      const name =
        GOAL_LABEL_OF[id] ?? starterExercise(id)?.name_de ?? "Eigene Übung";
      return `${name}: ${value} ${goal.kind === "exercise_load" ? "kg" : "Wiederholungen"}`;
    }
    case "body_weight":
      return `Körpergewicht: ${value} kg`;
    case "run_distance":
      return `Laufstrecke: ${value} km`;
    case "run_duration":
      return `Laufdauer: ${value} Minuten`;
    case "run_time_for_distance": {
      const metres = goal.run_distance_m!;
      const distance =
        RUN_DISTANCE_LABEL[metres] ??
        `${String(metres / 1000).replace(".", ",")} km`;
      return `${distance} in ${formatRunTime(goal.target_value)}`;
    }
  }
}

/** True while ChatGPT is building the plan the card asked for. */
export const isBuilding = (state: OnboardingState) =>
  state.session.status === "WAITING_FOR_PLAN_PROPOSAL";

/**
 * True when a read made while waiting is the first to say that ChatGPT has
 * started. A read that is older than what the card holds says nothing.
 */
export const signalsBuildStart = (
  shown: OnboardingState,
  next: OnboardingState,
) =>
  isBuilding(shown) &&
  isBuilding(next) &&
  !shown.plan_build_started &&
  next.plan_build_started === true &&
  next.session.revision >= shown.session.revision;

/** How long the card has waited: shortly, past the first mark, past both. */
export type BuildWaited = 0 | 1 | 2;

/**
 * The hint on the waiting card. Without a start from ChatGPT it comes at the
 * first mark; once ChatGPT has started, only at the second.
 */
export const buildHintOf = (started: boolean, waited: BuildWaited) =>
  started
    ? waited === 2
      ? ("slow" as const)
      : null
    : waited > 0
      ? ("not_started" as const)
      : null;

export type BuildHint = ReturnType<typeof buildHintOf>;

/**
 * The hint while the card's own call builds the draft (seconds, not minutes):
 * once the first mark has passed it says that this takes longer than usual.
 */
export const directHintOf = (waited: BuildWaited): BuildHint =>
  waited > 0 ? "slow" : null;

/**
 * True while the plan comes from the chat: Arnold's plan is being built, or
 * the user's own plan has not been sent yet.
 */
export const awaitsChat = (state: OnboardingState) =>
  isBuilding(state) ||
  (state.session.profile.path === "own_plan" &&
    !state.plan &&
    state.session.status !== "COMPLETED");

/* ------------------------------------------------- editable proposal (OBP-006) */

/** A weight in German notation: 27.5 → "27,5". */
export const kgNumber = (kg: number) => String(kg).replace(".", ",");

/** What the weight pill of one proposal row shows. */
export type ProposalLoad =
  | { kind: "bodyweight"; text: string }
  | {
      kind: "estimated" | "set" | "open";
      kg: number | null;
      /** "≈ 60 kg", "60 kg", "Gewicht offen". */
      text: string;
      /** "je Hantel" for per_implement, else null. */
      suffix: string | null;
    };

export type ProposalRow = {
  /** plan_item_id: for the server, never shown. */
  id: string;
  /** The exercise, to find its goal line. */
  exerciseId?: string;
  /** The session's main lift; a new exercise never copies its targets. */
  main: boolean;
  name: string;
  /** "Langhantel · 3 × 8–10" */
  detail: string;
  load: ProposalLoad;
  /** Why the weight stays open although Arnold usually estimates it. */
  loadNote: string | null;
  /** The hint under a position that loads a spared area moderately; null without one. */
  sparedNote: string | null;
  /** Arnold has no table for it: only the user can name the weight. */
  noEstimate?: true;
  basis: string | null;
  /** Sets and repetition range as stored; null when not stated. */
  sets: number | null;
  repMin: number | null;
  repMax: number | null;
  /** A hold exercise counts seconds, so it has no repetition range. */
  hold: boolean;
  /** The hold time, for a hold exercise. */
  seconds?: number;
};

export type ProposalSession = {
  sessionId: string;
  /** "Aufwärmen: 5 Min. locker, dann …"; null without a warm-up. */
  warmup: string | null;
  rows: ProposalRow[];
};

/** "8 × 27,5 kg und 3 × 40 kg" */
const andList = (parts: string[]) =>
  parts.length <= 1
    ? parts.join("")
    : `${parts.slice(0, -1).join(", ")} und ${parts[parts.length - 1]}`;

/**
 * The warm-up line of a strength session, from Arnold's figures. The ramp
 * belongs to the main exercise: where that no longer starts the session
 * (`firstItemId`), the line says "vor …" instead of "dann …".
 */
export function warmupLineOf(
  w: NonNullable<OnboardingState["proposal"]>["sessions"][number]["warmup"],
  firstItemId?: string,
): string {
  const start = `Aufwärmen: ${w.general_minutes} Min. locker`;
  if (w.sets.length && w.exercise_name) {
    const ramp = andList(
      w.sets.map((s) => `${s.reps} × ${kgNumber(s.load_kg)} kg`),
    );
    return firstItemId !== undefined && w.plan_item_id !== firstItemId
      ? `${start}. Vor ${w.exercise_name}: ${ramp}`
      : `${start}, dann ${w.exercise_name} ${ramp}`;
  }
  if (!w.note) return start;
  // The server's hint speaks of "the first exercise".
  const later =
    firstItemId !== undefined &&
    w.plan_item_id !== null &&
    w.plan_item_id !== firstItemId &&
    w.exercise_name;
  return `${start}. ${later ? w.note.replace("Vor der ersten Übung", `Vor ${w.exercise_name}`) : w.note}`;
}

/** What stands where an exercise has no weight: a band is no body weight. */
const noWeightText = (equipment: string | null | undefined) =>
  equipment === "Widerstandsband" ? "Band" : "Körpergewicht";

/** The pill of one position: estimate, set weight, open or bodyweight. */
export function proposalLoadOf(args: {
  kg: number | null;
  canHaveLoad: boolean;
  estimated: boolean;
  basis: string | null | undefined;
  /** Catalog label of the equipment: a band is not "Körpergewicht". */
  equipment?: string | null;
}): ProposalLoad {
  if (!args.canHaveLoad)
    return {
      kind: "bodyweight",
      text: noWeightText(args.equipment),
    };
  const suffix = args.basis === "per_implement" ? "je Hantel" : null;
  if (args.kg === null)
    return { kind: "open", kg: null, text: "Gewicht offen", suffix };
  const kg = `${kgNumber(args.kg)} kg`;
  return args.estimated
    ? { kind: "estimated", kg: args.kg, text: `≈ ${kg}`, suffix }
    : { kind: "set", kg: args.kg, text: kg, suffix };
}

/**
 * The editable rows of the setup's proposal, per strength session id. The
 * card shows only what the server sent: weights, estimates and warm-up sets
 * are Arnold's figures.
 */
export function proposalSessionsOf(
  state: Pick<OnboardingState, "plan" | "load_estimates"> & {
    session?: { profile: OnboardingState["session"]["profile"] } | null;
    proposal?: OnboardingState["proposal"];
  },
): Map<string, ProposalSession> {
  const out = new Map<string, ProposalSession>();
  if (!state.plan) return out;
  const estimated = new Set(state.load_estimates.map((e) => e.plan_item_id));
  // Whether the estimate rests on anything about the body or a named weight.
  const profile = state.session?.profile;
  const bodyKnown =
    !profile ||
    profile.person.sex != null ||
    profile.person.age_years != null ||
    profile.person.body_weight_kg != null ||
    Object.keys(profile.training.known_loads ?? {}).length > 0;
  const details = new Map(
    (state.proposal?.sessions ?? []).map((s) => [s.session_id, s]),
  );
  for (const session of state.plan.sessions) {
    const items = session.exercises.filter((e) => e.status === "active");
    if (!items.length) continue;
    const extra = details.get(session.session_id);
    const meta = new Map(
      (extra?.exercises ?? []).map((e) => [e.plan_item_id, e]),
    );
    const brackets = supersetLabelsOf(items);
    out.set(session.session_id, {
      sessionId: session.session_id,
      warmup: extra ? warmupLineOf(extra.warmup, items[0]!.plan_item_id) : null,
      rows: items.map((item, index) => {
        const m = meta.get(item.plan_item_id);
        // The plan screen has no proposal details: the catalog names the
        // equipment, so a band never reads "Körpergewicht".
        const equipment =
          m?.equipment_label ??
          starterExercise(item.exercise_id)?.equipment_label;
        // A hold exercise counts seconds (W7-02); a superset gets its bracket.
        const scheme =
          item.target_seconds != null
            ? holdSchemeOf(item.target_sets, item.target_seconds)
            : `${item.target_sets ?? "?"} × ${reps(item.rep_min, item.rep_max)}`;
        const bracket = brackets.get(item.plan_item_id);
        return {
          id: item.plan_item_id,
          exerciseId: item.exercise_id,
          name: item.exercise_name,
          // Without a stored role the first exercise is the main lift.
          main: item.exercise_role
            ? item.exercise_role === "main"
            : index === 0,
          detail: [bracket ? `Supersatz ${bracket}` : null, equipment, scheme]
            .filter(Boolean)
            .join(" · "),
          loadNote: loadNoteOf(
            m?.lightest_kg,
            item.target_load_basis,
            bodyKnown,
            equipment,
          ),
          sparedNote: sparedNoteOf(
            (m as WithSparedAreas | undefined)?.spared_areas,
          ),
          ...(canEstimateStartLoad(item.exercise_id) &&
          item.target_load_basis !== "added" &&
          item.target_load_basis !== "bodyweight_only"
            ? {}
            : { noEstimate: true as const }),
          basis: item.target_load_basis ?? null,
          sets: item.target_sets ?? null,
          repMin: item.rep_min ?? null,
          repMax: item.rep_max ?? null,
          hold: item.target_seconds != null,
          ...(item.target_seconds != null
            ? { seconds: item.target_seconds }
            : {}),
          load: proposalLoadOf({
            kg: item.target_load_kg,
            canHaveLoad:
              m?.can_have_load ?? item.target_load_basis !== "bodyweight_only",
            estimated: estimated.has(item.plan_item_id),
            basis: item.target_load_basis,
            equipment,
          }),
        };
      }),
    });
  }
  return out;
}

/**
 * The hint under an exercise that loads a spared area moderately (owner
 * decision 09.12.2026: only high load is excluded). The server says which
 * areas (`spared_areas`); this only words it.
 */
export const sparedNoteOf = (
  areas: readonly BodyArea[] | undefined,
): string | null => {
  if (!areas?.length) return null;
  const names = areas.map((area) => SPARED_AREA_DE[area]);
  const list =
    names.length === 1
      ? names[0]
      : `${names.slice(0, -1).join(", ")} und ${names[names.length - 1]}`;
  return `Belastet ${list} etwas. Geh langsam und hör auf, wenn es schmerzt.`;
};

/** What the server may add per position besides the contract's fields: the spared areas it loads moderately. */
type WithSparedAreas = { spared_areas?: readonly BodyArea[] };

/** Catalog labels of exercises done on a bar that weighs something empty. */
const BAR_LABELS: ReadonlySet<string> = new Set([
  "Langhantel",
  "SZ-Stange",
  "Trap Bar",
  "Landmine",
]);

/**
 * The sentence under a position whose equipment starts too heavy. A bar says
 * what it weighs and what to do instead; other equipment names the lightest
 * weight.
 */
export const loadNoteOf = (
  lightestKg: number | undefined,
  basis: string | null | undefined,
  bodyKnown = true,
  equipmentLabel?: string | null,
): string | null => {
  if (lightestKg === undefined) return null;
  if (equipmentLabel != null && BAR_LABELS.has(equipmentLabel)) {
    const swap =
      "Tausche die Übung gegen eine mit Kurzhanteln oder an der Maschine.";
    return bodyKnown
      ? `Die Stange wiegt schon ${kgNumber(lightestKg)} kg, das ist für den Anfang zu schwer. ${swap}`
      : `Ohne Angaben zu deinem Körper schätzt Arnold vorsichtig: Die Stange wiegt schon ${kgNumber(lightestKg)} kg, das könnte für den Anfang zu schwer sein. ${swap}`;
  }
  const least = `${kgNumber(lightestKg)} kg${basis === "per_implement" ? " je Hantel" : ""}`;
  return bodyKnown
    ? `Schon ${least} wären mehr, als deine Angaben hergeben. Nimm etwas Leichteres oder tausche die Übung.`
    : `Ohne Angaben zu deinem Körper schätzt Arnold vorsichtig: Schon ${least} könnten zu viel sein. Probiere es leichter oder tausche die Übung.`;
};

/**
 * Positions that could carry a weight but have none yet. Those with a note are
 * left out: Arnold has no estimate to offer for them.
 */
export const missingLoadsOf = (sessions: Map<string, ProposalSession>) =>
  [...sessions.values()].reduce(
    (n, s) =>
      n + s.rows.filter((r) => r.load.kind === "open" && !r.loadNote).length,
    0,
  );

/** Of the missing weights, those "Arnold schätzen lassen" can fill. */
export const estimableLoadsOf = (sessions: Map<string, ProposalSession>) =>
  [...sessions.values()].reduce(
    (n, s) =>
      n +
      s.rows.filter(
        (r) => r.load.kind === "open" && !r.loadNote && !r.noEstimate,
      ).length,
    0,
  );

/** "Bei 1 Übung fehlt …" / "Bei 3 Übungen fehlt …" */
export const missingLoadsText = (n: number) =>
  `Bei ${n} ${n === 1 ? "Übung" : "Übungen"} fehlt noch ein Gewicht.`;

/** One tap, one move: a second tap right after the first is a double tap. */
export const DOUBLE_TAP_MS = 600;
export function doubleTapGuard(now: () => number = Date.now) {
  let last = -Infinity;
  return () => {
    const at = now();
    if (at - last < DOUBLE_TAP_MS) return false;
    last = at;
    return true;
  };
}

/**
 * The hold times the wheel offers: 5-second steps up to 3 minutes; the
 * current time is always in.
 */
export const holdSecondsOf = (current: number): number[] =>
  [
    ...new Set([...Array.from({ length: 36 }, (_, i) => (i + 1) * 5), current]),
  ].sort((a, b) => a - b);

/**
 * The weights the wheel offers: 2,5-kg steps for a total or machine weight,
 * 1 kg (up to 10) and then 2 kg per dumbbell; around the current weight,
 * else from the smallest sensible one. The current weight is always in.
 */
export function loadWheelOf(
  kg: number | null,
  basis: string | null,
): { values: number[]; value: number } {
  const values: number[] = [];
  if (basis === "per_implement") {
    const lo = kg === null ? 1 : Math.max(1, kg - 20);
    const hi = kg === null ? 40 : kg + 20;
    for (let v = 1; v <= hi; v += v < 10 ? 1 : 2) if (v >= lo) values.push(v);
  } else {
    const lo =
      kg === null ? 2.5 : Math.max(2.5, Math.floor((kg - 50) / 2.5) * 2.5);
    const hi = kg === null ? 120 : kg + 50;
    for (let v = lo; v <= hi + 1e-9; v += 2.5)
      values.push(Math.round(v * 10) / 10);
  }
  if (kg !== null && !values.includes(kg)) {
    values.push(kg);
    values.sort((a, b) => a - b);
  }
  return { values, value: kg ?? values[0] };
}

/** The ids in a new order: the one at `from` moved to `to`. */
export function movedIds(ids: string[], from: number, to: number): string[] {
  if (from === to || from < 0 || from >= ids.length) return ids;
  const next = [...ids];
  const [id] = next.splice(from, 1);
  next.splice(Math.max(0, Math.min(next.length, to)), 0, id);
  return next;
}

/* ------------------------------------------- week of the plan proposal */

/** A strength or run session of the draft, as the week of the card lists it. */
export type WeekUnit = {
  id: string;
  name: string;
  kind: "strength" | "run";
  /** 1 = Monday; null = no fixed day. */
  day: number | null;
};

/** "Mo, Mi, Fr" for a list of weekdays. */
export const weekdaysText = (days: readonly Weekday[]) =>
  days.map((d) => WEEKDAY_SHORT[WEEKDAYS.indexOf(d)]).join(", ");

/** Two-letter weekday labels for the day picker, Monday first. */
export const WEEKDAY_SHORT = [
  "Mo",
  "Di",
  "Mi",
  "Do",
  "Fr",
  "Sa",
  "So",
] as const;

export const WEEKDAY_NAMES = [
  "Montag",
  "Dienstag",
  "Mittwoch",
  "Donnerstag",
  "Freitag",
  "Samstag",
  "Sonntag",
] as const;

const RUN_ENVIRONMENT_TEXT = {
  outdoor: "Draußen",
  treadmill: "Laufband",
  track: "Bahn",
} as const;

const range = (r: readonly [number, number], unit: string) =>
  r[0] === r[1] ? `${r[0]} ${unit}` : `${r[0]}–${r[1]} ${unit}`;

/**
 * What a planned run says on its card: duration, distance, repetitions, where,
 * how hard and how it feels. Only what the stored template holds; Arnold
 * works out the exact paces and blocks when the run starts.
 */
export function runRowsOf(r: {
  run_type: keyof typeof RUN_TYPE_NAMES;
  template: {
    minutes?: readonly [number, number] | null;
    meters?: readonly [number, number] | null;
    repetitions?: readonly [number, number] | null;
    environment?: "outdoor" | "treadmill" | "track" | null;
  };
}): {
  summary: string;
  items: { name: string; detail: string; note?: string; steps?: string[] }[];
} {
  const t = r.template;
  const items: { name: string; detail: string; note?: string }[] = [];
  const summary = t.minutes
    ? range(t.minutes, "Min.")
    : t.meters
      ? t.meters[1] >= 1000
        ? range([t.meters[0] / 1000, t.meters[1] / 1000], "km")
        : range(t.meters, "m")
      : "";
  if (t.minutes)
    items.push({ name: "Dauer", detail: range(t.minutes, "Min.") });
  if (t.meters) {
    const km = t.meters[1] >= 1000;
    items.push({
      name: "Strecke",
      detail: (km
        ? range([t.meters[0] / 1000, t.meters[1] / 1000], "km")
        : range(t.meters, "m")
      ).replace(/(\d)\.(\d)/g, "$1,$2"),
    });
  }
  if (t.repetitions)
    items.push({ name: "Wiederholungen", detail: range(t.repetitions, "×") });
  if (t.environment)
    items.push({ name: "Ort", detail: RUN_ENVIRONMENT_TEXT[t.environment] });
  const rpe = RUN_TYPE_RPE[r.run_type].range;
  items.push({
    name: "Anstrengung",
    detail: `${rpe[0]}–${rpe[1]} von 10`,
    note: RUN_TYPE_HINTS[r.run_type],
  });
  return { summary: summary.replace(/(\d)\.(\d)/g, "$1,$2"), items };
}

/**
 * Adds the pace row to every run of the plan, from the user's reference time
 * (`referenceTempoZones`, the engine's own figures). Without a usable
 * reference the plan stays as it is: no pace is invented.
 */
export function withRunPaces(
  plan: Plan,
  ref: { distance_m: number; time_s: number; date: string } | undefined,
  today: string,
): Plan {
  if (!ref || !plan.days.some((d) => d.runType)) return plan;
  const zones = referenceTempoZones({ ...ref, source: "user" }, today).value;
  if (!zones) return plan;
  const band = (b: { fast_s_per_km: number; slow_s_per_km: number }) =>
    `${formatPace(b.fast_s_per_km)}–${formatPace(b.slow_s_per_km)} /km`;
  const paceOf = (type: string): { detail: string; note?: string } | null => {
    switch (type) {
      case "recovery":
      case "base":
      case "long":
      case "strides":
      case "run_walk":
        return { detail: band(zones.e) };
      case "progression":
        return {
          detail: `${band(zones.e)} bis ${formatPace(zones.t.fast_s_per_km)}`,
          note: "Von locker bis Schwellentempo, jedes Drittel etwas schneller.",
        };
      case "fartlek":
        return {
          detail: `locker ${band(zones.e)}`,
          note: `Zügige Phasen um ${formatPace(zones.t.fast_s_per_km)}–${formatPace(zones.i.slow_s_per_km)} /km.`,
        };
      case "tempo":
      case "threshold_intervals":
        return { detail: band(zones.t) };
      case "intervals":
        return { detail: band(zones.i) };
      case "repetitions":
        return { detail: band(zones.r) };
      default:
        return null;
    }
  };
  return {
    ...plan,
    days: plan.days.map((d) => {
      const pace = d.runType ? paceOf(d.runType) : null;
      if (!pace) return d;
      const row: PlanExercise = {
        id: `${d.id}-pace`,
        name: "Tempo",
        sets: null,
        reps: "",
        kg: null,
        estimated: false,
        detail: pace.detail,
        ...(pace.note ? { note: pace.note } : {}),
      };
      // After duration and distance, before the effort row.
      const at = Math.max(0, d.exercises.length - 1);
      return {
        ...d,
        exercises: [...d.exercises.slice(0, at), row, ...d.exercises.slice(at)],
      };
    }),
  };
}

export { RUN_CARD_TEXT };

export const weekUnitsOf = (plan: TrainingPlanVersion): WeekUnit[] => [
  ...plan.sessions
    .filter((s) => s.exercises.some((e) => e.status === "active"))
    .map((s) => ({
      id: s.session_id,
      name: s.session_name,
      kind: "strength" as const,
      day: s.preferred_weekday ?? null,
    })),
  ...(plan.run_sessions ?? [])
    .filter((r) => r.status === "active")
    .map((r) => ({
      id: r.session_id,
      name: r.session_name,
      kind: "run" as const,
      day: r.preferred_weekday,
    })),
];

const weekdayEdit = (session_id: string, preferred_weekday: number | null) => ({
  type: "set_session_weekday" as const,
  session_id,
  preferred_weekday,
});

/**
 * Moves one session to a day. A session of the same kind already there takes
 * the old day in exchange; strength and running may share a day.
 */
export function moveUnitEdits(units: WeekUnit[], id: string, day: number) {
  const unit = units.find((u) => u.id === id);
  if (!unit || unit.day === day) return [];
  const other = units.find(
    (u) => u.id !== id && u.kind === unit.kind && u.day === day,
  );
  return [
    weekdayEdit(id, day),
    ...(other ? [weekdayEdit(other.id, unit.day)] : []),
  ];
}

/**
 * What a chosen day can do: move this session there alone (two on one day),
 * or, when a session of the same kind is there already (`taken`), trade days
 * with it. Without an own day there is nothing to trade.
 */
export function dayChoiceOf(units: WeekUnit[], id: string, day: number) {
  const unit = units.find((u) => u.id === id);
  if (!unit || unit.day === day)
    return { taken: null, move: [], swap: null } as const;
  const taken =
    units.find((u) => u.id !== id && u.kind === unit.kind && u.day === day) ??
    null;
  return {
    taken,
    move: [weekdayEdit(id, day)],
    swap: taken && unit.day !== null ? moveUnitEdits(units, id, day) : null,
  };
}

const SHORT_PREFIX: [RegExp, string][] = [
  [/^Ganzkörper/, "GK"],
  [/^Oberkörper/, "OK"],
  [/^Unterkörper/, "UK"],
];

/** A session name short enough for one of seven columns. */
export function shortSessionName(name: string): string {
  const head = name.split(/\s+[–—:(|-]\s*|:\s*/)[0]!.trim() || name;
  const match = SHORT_PREFIX.find(([prefix]) => prefix.test(head));
  if (match) return head.replace(match[0], match[1]);
  // Sessions are named after their content ("Beinfokus").
  const word = head.replace(/(.)-?[Ff]okus$/, "$1");
  // Five letters fit a column at 375 px.
  return /^\p{L}{6,}$/u.test(word) ? `${word.slice(0, 4)}.` : word;
}

export type WeekEntry = {
  kind: "strength" | "run" | "mobility";
  label: string;
};

// Short enough for a seventh of a phone's width.
const KIND_WORD = { strength: "Kraft", run: "Lauf", mobility: "Mobil" };

/**
 * The seven days of the week strip, Monday first. What lies on a day comes
 * from Arnold's example week; each entry names only its kind.
 */
export function weekStripOf(week: NonNullable<Plan["week"]>): WeekEntry[][] {
  return week.map((kinds) => {
    return kinds.map((kind) => {
      return {
        kind,
        // The strip only says Kraft, Lauf or Mobil; the names are in the cards.
        label: KIND_WORD[kind],
      };
    });
  });
}

/** Minutes the cardio box switches on. */
export const CARDIO_FINISHER_MIN = 15;

export const hasCardioFinisher = (plan: TrainingPlanVersion) =>
  plan.sessions.some((s) => (s.cardio_finisher_min ?? null) !== null);

export const cardioEdit = (on: boolean) => ({
  type: "set_cardio_finisher" as const,
  cardio_finisher_min: on ? CARDIO_FINISHER_MIN : null,
});
