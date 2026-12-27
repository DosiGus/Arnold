/**
 * The setup card's model and its labels. Content follows Arnold's real onboarding (goal, experience, days, minutes,
 * place are required; person data, modules and wishes are optional).
 * Rule kept from Arnold: an unknown load is unknown, never 0 or a guess.
 */
import type { AddedGoal } from "../../shared/onboarding-contract.js";
import type { RunRoutine } from "../../shared/run-contract.js";

export const GOALS = [
  "muscle_gain",
  "strength",
  "fat_loss",
  "general_fitness",
] as const;
export const LEVELS = ["beginner", "intermediate", "advanced"] as const;
export const PLACES = ["gym", "home", "outdoor"] as const;
export const RUN_GOALS = ["fitness", "faster", "longer"] as const;
export const MOB_FOCUS = [
  "neck",
  "lower_back",
  "hips",
  "knees",
  "ankles",
  "general",
] as const;
export const MORNING_MINUTES = [5, 10, 15] as const;
export const JOBS = ["sitting", "moving", "physical", "mixed"] as const;
export const SEXES = ["female", "male", "diverse"] as const;

export type RunGoal = (typeof RUN_GOALS)[number];
export const PLACEMENTS = [
  { value: "own_days", label: "An eigenen Tagen" },
  { value: "after_strength", label: "An Trainingstagen mit einplanen" },
] as const;
export type Placement = (typeof PLACEMENTS)[number]["value"];
export type MobFocus = (typeof MOB_FOCUS)[number];
export type Job = (typeof JOBS)[number];
export type Stand = {
  recent?: "regular" | "irregular" | "none" | "gt10" | "lt10";
  years?: "lt1" | "1to3" | "gt3";
  pause?: "none" | "lt3m" | "3to12m" | "gt12m" | "never";
};
export const STAND_RECENT = [
  { value: "regular", label: "Regelmäßig" },
  { value: "irregular", label: "Unregelmäßig" },
  { value: "none", label: "Gar nicht" },
] as const;
export const STAND_RECENT_RUN = [
  { value: "gt10", label: "Mehr als 10 Läufe" },
  { value: "lt10", label: "Bis zu 10 Läufe" },
  { value: "none", label: "Gar nicht" },
] as const;
export const STAND_YEARS = [
  { value: "lt1", label: "Unter 1 Jahr" },
  { value: "1to3", label: "1 bis 3 Jahre" },
  { value: "gt3", label: "Über 3 Jahre" },
] as const;
/** Only after "Gar nicht": it answers the years and the break in one. */
export const STAND_NEVER = { value: "never", label: "Noch nie" } as const;
export const STAND_PAUSE = [
  { value: "none", label: "Keine" },
  { value: "lt3m", label: "Unter 3 Monate" },
  { value: "3to12m", label: "3 bis 12 Monate" },
  { value: "gt12m", label: "Über 1 Jahr" },
] as const;
export const standNever = (st?: Stand) =>
  st?.recent === "none" && st.pause === "never";
/** The pause question only matters when training was not regular lately. */
export const standNeedsPause = (st?: Stand) =>
  !!st?.recent &&
  st.recent !== "regular" &&
  st.recent !== "gt10" &&
  !standNever(st);
export const standDone = (st?: Stand) =>
  standNever(st) ||
  (!!st?.recent && !!st.years && (!standNeedsPause(st) || !!st.pause));
const label = <T extends string>(
  list: readonly { value: T; label: string }[],
  v?: T,
) => list.find((o) => o.value === v)?.label;
export const standText = (st?: Stand) =>
  standNever(st)
    ? STAND_NEVER.label
    : standDone(st)
      ? [
          label(STAND_RECENT, st!.recent) ??
            label(STAND_RECENT_RUN, st!.recent),
          label(STAND_YEARS, st!.years),
          standNeedsPause(st)
            ? `Pause: ${label(STAND_PAUSE, st!.pause)}`
            : null,
        ]
          .filter(Boolean)
          .join(", ")
      : null;
export type Goal = (typeof GOALS)[number];
export type Level = (typeof LEVELS)[number];
export type Place = (typeof PLACES)[number];
export type Sex = (typeof SEXES)[number];

export type Profile = {
  path: "arnold_plan" | "own_plan" | null;
  /** Strength focus (05.12.2026): a direction, then at most two areas. */
  focusRegion?: "balanced" | "upper" | "lower";
  focusAreas?: (
    | "chest"
    | "back"
    | "back_width"
    | "back_thickness"
    | "shoulders"
    | "shoulders_side"
    | "shoulders_rear"
    | "arms"
    | "biceps"
    | "triceps"
    | "core"
    | "legs_front"
    | "legs_back"
    | "glutes"
    | "calves"
  )[];
  age?: number;
  height?: number;
  weight?: number;
  sex?: Sex;
  goals?: Goal[];
  /** The race named in the chat, "Halbmarathon am 21.03.2027". */
  race?: string;
  strengthStand?: Stand;
  days?: number;
  minutes?: number;
  places?: Place[];
  run: boolean;
  mobility: boolean;
  strength: boolean;
  morning: boolean;
  runGoals?: RunGoal[];
  runStand?: Stand;
  mobilityFocus?: MobFocus[];
  /** "An eigenen Tagen" or "An Trainingstagen mit einplanen". */
  placement?: Placement;
  morningMinutes?: number;
  job?: Job;
  notes?: string;
  /** Current weights the user can lift (optional, card "Aktuelle Leistung"). */
  lifts?: Partial<Record<CardLift, LiftFigure>>;
  /** Pull-ups: extra kilograms (0 = bodyweight) and repetitions. */
  pullUp?: LiftFigure;
  /** A recent run time; the date stands for the chosen "wann" bucket. */
  runRef?: { distance_m: number; time_s: number; date: string };
  /** Keys of suggested goals the user deselected. */
  goalOptOut?: string[];
  /** Goals the user named; created when the setup is finished. */
  addedGoals?: AddedGoal[];
  /** Voluntary questions passed over, "strength:protect". */
  skipped?: string[];
};

/** A weight and its clean repetitions, as the card asks it. */
export type LiftFigure = { kg: number; reps: number };

/** The lifts the card asks for, with their catalog ids, in card order. */
export const CARD_LIFTS = [
  ["squat", "Kniebeuge"],
  ["deadlift", "Kreuzheben"],
  ["bench-press", "Bankdrücken"],
  ["overhead-press", "Schulterdrücken"],
] as const;
export type CardLift = (typeof CARD_LIFTS)[number][0];
/** Repetitions a named weight may be for (the contract's bounds). */
export const LIFT_REPS_MAX = 12;
export const PULL_UP_REPS_MAX = 50;

/**
 * Distances a run reference may have: Arnold reads paces from 3 to 21.1 km
 * (`referenceVdot`), so no marathon.
 */
export const RUN_REF_DISTANCES = [
  { value: "5000", label: "5 km" },
  { value: "10000", label: "10 km" },
  { value: "21097", label: "Halbmarathon" },
] as const;

/**
 * When the time was run. A reference counts for twelve weeks
 * (`REFERENCE_MAX_AGE_DAYS`); each bucket stores a day near its old end, so
 * the paces never rest on a fresher run than the user said. "Länger her" is
 * stored too (the plan may use it), but gives no paces.
 */
export const RUN_REF_WHEN = [
  { value: "month", label: "Letzte 4 Wochen", daysAgo: 28 },
  { value: "quarter", label: "Vor 1–3 Monaten", daysAgo: 77 },
  { value: "older", label: "Länger her", daysAgo: 180 },
] as const;
export type RunRefWhen = (typeof RUN_REF_WHEN)[number]["value"];

export type PlanExercise = {
  id: string;
  /** Catalog id (strength), to mark a goal's exercise. */
  exerciseId?: string;
  name: string;
  /** null = unknown, shown as "?". Never 0. */
  sets: number | null;
  reps: string;
  /** null = unknown. Never shown as 0. */
  kg: number | null;
  estimated: boolean;
  /** Trained with bodyweight: there is no weight to type. */
  bodyweight?: boolean;
  /** Plan: what stands instead of a weight ("Körpergewicht", "Band"). */
  noWeight?: string;
  /** Small explanatory line under the row (a run's "so läuft es"). */
  note?: string;
  /** The plan's effort target in words, e.g. "2 in Reserve"; absent without one. */
  effort?: string;
  /** Warm-up sets in words, e.g. "40 kg × 5 · 55 kg × 3"; absent without any. */
  warmup?: string;
  /**
   * Shown while the lighter sets are not worked out yet (weight unknown or
   * still the same in every set): what the scheme asks for, in words.
   */
  schemeHint?: string;
  /** The effort question belongs to the first set (heavy first set). */
  effortAfterFirst?: boolean;
  /** Primary muscle group (strength only), for the weekly volume overview. */
  muscle?: string;
  /** Free text for runs, mobility and morning routine (instead of sets × reps). */
  detail?: string;
  /** What a run is made of, one line each; shown instead of `detail`. */
  steps?: string[];
  /** How it is done, in a few words (mobility and morning routine). */
  hint?: string;
};
export type PlanKind = "strength" | "run" | "mobility" | "morning";
export type PlanDay = {
  id: string;
  kind: PlanKind;
  name: string;
  focus: string;
  /** Usual weekday (1 = Monday) the plan stores; none = not fixed. */
  weekday?: number | null;
  /** Weekdays of a mobility routine or the morning routine. */
  weekdays?: number[];
  exercises: PlanExercise[];
  /** The run type of a run session (catalog key); absent otherwise. */
  runType?: string;
  /** Replaces the exercise count on the card (a run's duration). */
  summary?: string;
  /** What belongs around a run, as the server gives it; absent without. */
  routine?: RunRoutine;
  /** A run's duration as the plan holds it, whatever this week makes of it. */
  planDuration?: string;
};
/**
 * Why the plan looks the way it does. Written by the model from the saved
 * answers (the demo writes a stand-in). The set counts are NOT in here: the
 * card counts them from the plan itself, the model only supplies the range
 * that fits the goal and a short note.
 */
export type PlanExplanation = {
  summary: string;
  split: string;
  volume: { muscle: string; min: number; max: number; note?: string }[];
  exercises: { name: string; reason: string }[];
  progression: string;
  /** Sentences the user can say to change the plan. */
  adjust: string[];
  /** What is estimated or unknown. */
  unknowns: string[];
};
export type Plan = {
  split: string;
  /** Arnold's two sentences on the plan (planner v2). */
  why?: string[];
  /** What of the asked week is missing, shown open on the proposal. */
  limits?: string[];
  days: PlanDay[];
  explanation?: PlanExplanation;
  /** Arnold's weekly direct sets per muscle group (the card never counts). */
  weeklySets?: {
    muscle: string;
    sets: number;
    min: number | null;
    max: number | null;
    note: string | null;
    /** The exercises behind the figure, in plan order. */
    exercises?: {
      id: string;
      name: string;
      day: string;
      sets: number;
      /** False: a helping muscle, its sets count in part. */
      full: boolean;
    }[];
  }[];
  /** Arnold's example week: seven days, Monday first. */
  week?: ("strength" | "run" | "mobility")[][];
  /** Weekdays (1 = Monday) of the morning routine. */
  morningDays?: number[];
  /** Strength and run days and minutes per session (planner v2). */
  summary?: {
    strengthDays: number;
    runDays: number;
    minutesPerSession: number | null;
    /** Mean minutes of one strength session and of one run, apart (M6). */
    strengthMinutes?: number | null;
    runMinutes?: number | null;
    /** The minutes the user gave; only set when strength stays well below. */
    strengthMinutesWanted?: number | null;
    firstWeekday: number | null;
    firstKind: "strength" | "run" | null;
    firstMinutes: number | null;
    restWeekdays: number[];
  };
};

/** The watch step: not decided, entering the code, skipped or paired. */
export type Wearable = "open" | "connect" | "later" | "paired";
export type Phase = "welcome" | "profile" | "plan" | "wearable" | "done";

export type RequiredRow = { key: string; label: string; value: string | null };

export type OnboardingView = {
  phase: Phase;
  profile: Profile;
  required: RequiredRow[];
  answered: number;
  total: number;
  canCreatePlan: boolean;
  plan: Plan | null;
  confirmed: boolean;
  wearable: Wearable;
  /** Goals Arnold suggests for the proposed plan (empty without figures). */
  goals: CardGoal[];
};

/** A suggested goal as the plan proposal shows it. */
export type CardGoal = {
  key: string;
  label: string;
  /** "100 kg", "8 Wdh.", "52:30" */
  from: string;
  to: string;
  /** The exercise it belongs to; absent for a run goal. */
  exerciseId?: string;
};

export const GOAL_LABEL: Record<Goal, string> = {
  muscle_gain: "Muskeln aufbauen",
  strength: "Kraft steigern",
  fat_loss: "Abnehmen",
  general_fitness: "Fit bleiben",
};
export const RUN_GOAL_LABEL: Record<RunGoal, string> = {
  fitness: "Fit bleiben",
  faster: "Schneller werden",
  longer: "Länger laufen",
};
export const MOB_FOCUS_LABEL: Record<MobFocus, string> = {
  neck: "Nacken und Schultern",
  lower_back: "Unterer Rücken",
  hips: "Hüfte",
  knees: "Knie",
  ankles: "Füße und Sprunggelenke",
  general: "Allgemein beweglicher",
};
export const JOB_LABEL: Record<Job, string> = {
  sitting: "Viel sitzen",
  moving: "Viel stehen oder gehen",
  physical: "Körperlich anstrengend",
  mixed: "Gemischt",
};
export const LEVEL_LABEL: Record<Level, string> = {
  beginner: "Einsteiger",
  intermediate: "Fortgeschritten",
  advanced: "Erfahren",
};
export const PLACE_LABEL: Record<Place, string> = {
  gym: "Studio",
  home: "Zuhause",
  outdoor: "Draußen",
};

export const EMPTY: Profile = {
  path: null,
  run: false,
  mobility: false,
  strength: false,
  morning: false,
};

export type Snapshot = {
  profile: Profile;
  plan: Plan | null;
  confirmed: boolean;
  wearable: Wearable;
  done: boolean;
};

/** Pure: server and view derive the same state from the same snapshot. */
export function viewOf(s: Snapshot): OnboardingView {
  const p = s.profile;
  const required: RequiredRow[] = [
    {
      key: "areas",
      label: "Bereiche",
      value:
        p.strength || p.run || p.mobility || p.morning
          ? [
              p.strength && "Krafttraining",
              p.run && "Laufen",
              p.mobility && "Mobility",
              p.morning && "Morgenroutine",
            ]
              .filter(Boolean)
              .join(", ")
          : null,
    },
  ];
  if (p.strength)
    required.push(
      {
        key: "goal",
        label: "Hauptziel Kraft",
        value: p.goals?.length
          ? p.goals.map((g) => GOAL_LABEL[g]).join(", ")
          : null,
      },
      {
        key: "strengthStand",
        label: "Trainingsstand Kraft",
        value: standText(p.strengthStand),
      },
    );
  if (p.run)
    required.push({
      key: "runGoal",
      label: "Hauptziel Laufen",
      value: p.runGoals?.length
        ? p.runGoals.map((g) => RUN_GOAL_LABEL[g]).join(", ")
        : null,
    });
  if (p.run)
    required.push({
      key: "runStand",
      label: "Trainingsstand Laufen",
      value: standText(p.runStand),
    });
  if (p.mobility)
    required.push({
      key: "mobilityFocus",
      label: "Hauptziel Mobility",
      value: p.mobilityFocus?.length
        ? p.mobilityFocus.map((g) => MOB_FOCUS_LABEL[g]).join(", ")
        : null,
    });
  if (p.morning)
    required.push({
      key: "morningMinutes",
      label: "Dauer der Morgenroutine",
      value: p.morningMinutes ? `${p.morningMinutes} Min.` : null,
    });
  if (p.mobility)
    required.push({
      key: "job",
      label: "Alltag",
      value: p.job ? JOB_LABEL[p.job] : null,
    });
  required.push(
    {
      key: "days",
      label: "Tage pro Woche",
      value: p.days ? `${p.days}` : null,
    },
    {
      key: "minutes",
      label: "Minuten pro Training",
      value: p.minutes ? `${p.minutes}` : null,
    },
    {
      key: "places",
      label: "Ort",
      value: p.places?.length
        ? p.places.map((x) => PLACE_LABEL[x]).join(", ")
        : null,
    },
  );
  const answered = required.filter((r) => r.value !== null).length;
  const phase: Phase = s.done
    ? "done"
    : s.confirmed
      ? "wearable"
      : s.plan
        ? "plan"
        : p.path
          ? "profile"
          : "welcome";
  return {
    phase,
    profile: p,
    required,
    answered,
    total: required.length,
    canCreatePlan: answered === required.length,
    plan: s.plan,
    confirmed: s.confirmed,
    wearable: s.wearable,
    goals: [],
  };
}
