/**
 * Profile completeness, validation and the brief ChatGPT builds a plan from.
 *
 * Pure functions only: a profile in, findings or a brief out. The service
 * applies them; nothing here reads a clock or storage except through the
 * arguments it is given.
 *
 * The distinction that matters most is between an *error* and a *recommendation*.
 * A missing goal blocks a plan proposal. Six training days at 30 minutes is a
 * perfectly legitimate choice and only earns a note. Arnold does not refuse to
 * help because it would have planned differently, and it does not silently
 * rewrite an answer it finds unusual — an implausible number is refused at the
 * schema boundary and everything inside the band is the user's call.
 *
 * Nothing in this module makes a health claim. Body areas a user wants to go
 * easy on are passed on as a training preference ("load carefully"), never as
 * a diagnosis, an assessment or a training clearance.
 */
import type { ArnoldExercise } from "./arnold-schema-v1.js";
import type { IsoWeekday } from "../analytics/planner/types.js";
import { HEALTH_NOTICE_TEXT_VERSION } from "./health-notice.js";
import { MIN_AGE_YEARS } from "./min-age.js";
import {
  BODY_AREA_LABEL,
  ENVIRONMENT_LABEL,
  EXPERIENCE_LABEL,
  FIELD_STEP,
  GOAL_LABEL,
  MISSING_FIELD_CODE,
  MUSCLE_GROUP_LABEL,
  ONBOARDING_CONTRACT,
  PERSON_BASICS,
  REQUIRED_FIELD_LABEL,
  SESSION_MINUTES_MAX,
  SESSION_MINUTES_MIN,
  SPLIT_LABEL,
  KNOWN_LOAD_ANCHORS,
  KNOWN_LOAD_GROUPS,
  modulesOf,
  cardMobility,
  environmentOfPlaces,
  experienceOf,
  isBackgroundComplete,
  RUN_REQUIRED_FIELDS,
  requiredFieldsFor,
  splitsForDays,
  type KnownLoadGroup,
  type KnownLoadLift,
  type ExerciseChoice,
  type OnboardingBrief,
  type OnboardingProfile,
  type OnboardingProfilePatch,
  WEEKDAYS,
  type OnboardingProgress,
  type OnboardingStep,
  type OpenQuestion,
  type OnboardingValidationIssue,
  type OnboardingValidationResult,
  type RequiredProfileField,
  type TempProtectArea,
  type TrainingSessionInputLike,
  trainsAtHome,
} from "./onboarding-contract.js";
import {
  LATER_CATALOG_IDS,
  exercisesFor,
  starterExercise,
} from "./exercise-starter-catalog.js";
import { MOBILITY_CATALOG, MOBILITY_INTENSE_IDS } from "./mobility-catalog.js";
import {
  runsPerWeekOf,
  weekSessionSplit,
  type WeekSessionSplit,
} from "./run-start.js";
import { dayBudgetBlocks, dayBudgetOf, type DayBudget } from "./day-budget.js";
import { type MobilityPreference } from "./mobility-contract.js";

/**
 * Whether the setup includes running: the running module, or for older
 * setups "Ausdauer und Laufen" as a main or further goal (`modulesOf`).
 */
/** Strength is part of the setup unless the user deselected it. */
export function wantsStrength(
  training: OnboardingProfile["training"],
): boolean {
  return modulesOf(training).strength !== false;
}

export function wantsRunning(training: OnboardingProfile["training"]): boolean {
  return modulesOf(training).running;
}

/**
 * Whether stored answers keep the old meaning of the days (no migration).
 *
 * Until 09.12.2026 a setup with strength and running stored `run_placement`
 * (the card set it from the days since 03.12.2026, "extra" when a run was not
 * on a strength day and always with changing days), and `days_per_week`
 * then counted the strength days only: "extra" added the runs on days of
 * their own, "combine" put them after strength, "split" shared the days.
 * Since 09.12.2026 `days_per_week` is the total of strength and running
 * days (`dayBudgetOf`), and the card no longer sends `run_placement`.
 *
 * A stored `run_placement` without `strength_days_per_week` is therefore read
 * as before (`weekSessionSplit`, the planner's own placement), so no stored
 * plan gets worse: Kevin's 4 days with "extra" stay 4 strength days plus the
 * runs. Once the user answers the days again, `mergeProfile` drops the old
 * `run_placement` and the new reading applies. Answers without strength or
 * without running never had another meaning.
 */
export function readsLegacyDays(
  training: OnboardingProfile["training"],
): boolean {
  return (
    wantsStrength(training) &&
    wantsRunning(training) &&
    training.run_placement !== undefined &&
    training.strength_days_per_week === undefined
  );
}

/** Runs a week as named for changing weekdays: the number, else the days. */
function runCountOf(run: OnboardingProfile["training"]["run"]) {
  return run?.runs_per_week ?? (run?.weekdays?.length || null);
}

/**
 * The day budget of the answers (`dayBudgetOf`, Kevin 09.12.2026): the days
 * in total, the strength weekdays (or with changing days how many), the run
 * weekdays (or how many). With changing days only the numbers count.
 */
export function trainingDayBudget(
  training: OnboardingProfile["training"],
): DayBudget {
  const changing = training.days_change_weekly === true;
  return dayBudgetOf({
    total: training.days_per_week,
    strength: wantsStrength(training),
    running: wantsRunning(training),
    strengthDays: changing ? [] : (training.training_days ?? []),
    strengthCount: training.strength_days_per_week ?? null,
    runDays: changing ? [] : (training.run?.weekdays ?? []),
    runCount: changing
      ? runCountOf(training.run)
      : (training.run?.runs_per_week ?? null),
  });
}

/**
 * How the week's days split between strength and running (Kevin 09.12.2026).
 *
 * - `legacy`: stored answers with the old meaning (`readsLegacyDays`).
 * - `open`: strength and running, but neither the strength days nor the runs
 *   are named: Arnold shares the `total` days between both.
 * - `set`: strength sessions, runs, and how many runs come after a strength
 *   session on its day (no day of their own). When one side is not named it
 *   takes the days the other leaves; a side that finds no day left gets one
 *   session, with the run after strength. Never more days than `total`.
 * - `single`: strength alone or running alone.
 */
export type WeekDaySplit =
  | { mode: "legacy" | "single" | "open"; total: number | null }
  | {
      mode: "set";
      total: number;
      strength: number;
      runs: number;
      runsWithStrength: number;
    };

/** Whether the strength days and the runs are named, as weekdays or a count. */
export function daysNamed(training: OnboardingProfile["training"]): {
  strength: boolean;
  runs: boolean;
} {
  const changing = training.days_change_weekly === true;
  return {
    strength:
      (!changing && (training.training_days?.length ?? 0) > 0) ||
      training.strength_days_per_week !== undefined,
    runs:
      (!changing && (training.run?.weekdays?.length ?? 0) > 0) ||
      (changing ? runCountOf(training.run) : training.run?.runs_per_week) !=
        null,
  };
}

export function weekDaySplitOf(
  training: OnboardingProfile["training"],
): WeekDaySplit {
  const total = training.days_per_week ?? null;
  if (!wantsStrength(training) || !wantsRunning(training))
    return { mode: "single", total };
  if (readsLegacyDays(training)) return { mode: "legacy", total };
  if (total === null) return { mode: "open", total };
  const { strength: strengthNamed, runs: runsNamed } = daysNamed(training);
  if (!strengthNamed && !runsNamed) return { mode: "open", total };
  const budget = trainingDayBudget(training);
  if (strengthNamed && runsNamed)
    return {
      mode: "set",
      total,
      strength: budget.strengthSessions,
      runs: budget.runSessions,
      runsWithStrength: budget.runsWithStrength,
    };
  if (strengthNamed) {
    // The runs take the days strength leaves; none left: one after strength.
    const own = Math.max(0, total - budget.strengthSessions);
    return {
      mode: "set",
      total,
      strength: budget.strengthSessions,
      runs: Math.max(own, 1),
      runsWithStrength: own > 0 ? 0 : 1,
    };
  }
  // Runs named, strength takes the rest; at least one strength session.
  const runs = budget.runSessions;
  const own = Math.min(budget.runsOwnDay, Math.max(0, total - 1));
  return {
    mode: "set",
    total,
    strength: Math.max(1, total - own),
    runs,
    runsWithStrength: runs - own,
  };
}

/**
 * Why the days do not fit, in plain German (the words of `dayBudgetOf`);
 * null when they fit or when stored answers keep the old meaning.
 */
export function dayBudgetProblem(
  training: OnboardingProfile["training"],
): string | null {
  if (readsLegacyDays(training)) return null;
  const budget = trainingDayBudget(training);
  return dayBudgetBlocks(budget) ? budget.message_de : null;
}

/**
 * How many strength and run sessions the answers ask for a week
 * (`weekSessionSplit`, OBP-001). Since 09.12.2026 the days are the total of
 * strength and running (`weekDaySplitOf`); stored answers with the old
 * meaning keep `run_placement` (`readsLegacyDays`).
 */
export function weekOf(
  training: OnboardingProfile["training"],
): WeekSessionSplit {
  const split = weekDaySplitOf(training);
  if (split.mode === "set")
    return {
      placement:
        split.runs > 0 && split.runsWithStrength === split.runs
          ? "combine"
          : "split",
      strength_sessions: split.strength,
      run_sessions: split.runs,
      training_days: split.strength + split.runs - split.runsWithStrength,
    };
  return weekSessionSplit({
    strength: wantsStrength(training),
    running: wantsRunning(training),
    days_per_week: training.days_per_week,
    run_placement:
      split.mode === "open" ? "split" : (training.run_placement ?? null),
    runs_per_week: runsPerWeekOf(training.run),
  });
}

/** Cardio minutes after each strength session when nothing else is said. */
export const DEFAULT_CARDIO_FINISHER_MIN = 15;

/** Whether fat loss is the main or a further goal. */
export function wantsFatLoss(training: OnboardingProfile["training"]): boolean {
  return (
    training.primary_goal === "fat_loss" ||
    (training.secondary_goals ?? []).includes("fat_loss")
  );
}

/**
 * The cardio minutes a proposed session carries: what the model stated
 * (null = none), else 15 with fat loss as a goal, else none.
 */
export function cardioOf(
  training: OnboardingProfile["training"],
  stated: number | null | undefined,
): number | null {
  if (stated !== undefined) return stated;
  return wantsFatLoss(training) ? DEFAULT_CARDIO_FINISHER_MIN : null;
}

/**
 * The run details the running module needs before a plan can be asked for.
 * They are required answers (`requiredFieldsFor`); unknown is unknown,
 * never 0.
 */
export function runSetupState(training: OnboardingProfile["training"]): {
  required: boolean;
  ready: boolean;
} {
  const required = wantsRunning(training);
  const run = training.run;
  const ready =
    run !== undefined &&
    ((run.aims?.length ?? 0) > 0 ||
      run.goal !== undefined ||
      hasRunNumbers(run)) &&
    isBackgroundComplete(run.background);
  return { required, ready: !required || ready };
}

/** Runs, minutes, longest run and place, as a chat answer names them. */
const hasRunNumbers = (run: OnboardingProfile["training"]["run"]) =>
  run?.runs_per_week !== undefined &&
  run.base_minutes_per_week !== undefined &&
  run.longest_run_4w_min !== undefined &&
  run.preferred_environment !== undefined;

/**
 * Whether the days of strength and running are settled (route v2, both
 * areas): they fit the total, and with changing weekdays both numbers are
 * named. Without a total the days question asks first.
 */
function daySplitAnswered(training: OnboardingProfile["training"]): boolean {
  if (readsLegacyDays(training)) return true;
  if (dayBudgetProblem(training) !== null) return false;
  if (training.days_per_week == null) return true;
  // Owner, 22.12.2026: the user names the strength days and the runs, Arnold
  // never shares the days between them on its own.
  const { strength, runs } = daysNamed(training);
  return strength && runs;
}

/** Whether a required field holds an answer. Unknown is unanswered, never 0. */
function isAnswered(
  profile: OnboardingProfile,
  field: RequiredProfileField,
): boolean {
  const training = profile.training;
  const mobility =
    training.mobility?.wants === true ? training.mobility : undefined;
  switch (field) {
    case "path":
      return profile.path !== null;
    case "training.primary_goal":
    case "training.experience":
    case "training.days_per_week":
    case "training.session_minutes":
    case "training.environment":
      return training[field.slice("training.".length) as "experience"] != null;
    // Running: the card's goals and status. A run profile named in full
    // (runs, minutes, longest run, place) answers the goals. The status is
    // asked in any case: no plan can be built without it (22.12.2026).
    case "training.run.aims":
      return (
        (training.run?.aims?.length ?? 0) > 0 ||
        training.run?.goal !== undefined ||
        hasRunNumbers(training.run)
      );
    case "training.run.background":
      return isBackgroundComplete(training.run?.background);
    case "training.job":
      return training.job !== undefined;
    case "training.mobility_focus":
      return (training.mobility_focus?.length ?? 0) > 0;
    case "training.morning_minutes":
      return training.morning_minutes !== undefined;
    case "training.mobility.stiff_areas":
      return mobility !== undefined;
    case "training.mobility.sessions":
      return mobility?.sessions != null;
    case "training.mobility.morning.minutes":
    case "training.mobility.morning.weekdays":
      return mobility?.morning != null;
    // Route v2 only: how strength and running share the days. Since
    // 09.12.2026 the days are the total (`dayBudgetOf`): answered when the
    // split fits it and, with changing weekdays, both numbers are named.
    // Stored answers with the old meaning count as answered.
    case "training.run_placement":
      return daySplitAnswered(training);
    // A changed text asks for a new confirmation (R-F109-04, I-24): only
    // the current text version counts.
    // Stresstest 3: answered once strength or running is chosen.
    case "training.modules": {
      const modules = modulesOf(training);
      return modules.strength !== false || modules.running;
    }
    // An empty list is an answer ("keine Geräte"); only absent is open.
    case "training.equipment":
      return training.equipment !== undefined;
    case "person.health_notice":
      return (
        profile.person.health_notice?.adult_confirmed === true &&
        profile.person.health_notice.text_version === HEALTH_NOTICE_TEXT_VERSION
      );
  }
}

/** The required answers for this profile's path and modules. */
export function requiredFieldsOf(
  profile: OnboardingProfile,
): RequiredProfileField[] {
  const modules = modulesOf(profile.training);
  const fields = requiredFieldsFor(profile.path, modules);
  // 22.12.2026: strength at home without a word on the equipment gave a
  // short bodyweight plan without any pull, in silence. The equipment there
  // is asked before the plan ("keine" is an answer); right after the place.
  if (
    profile.path === "arnold_plan" &&
    modules.strength !== false &&
    trainsAtHome(profile.training)
  ) {
    const at = fields.indexOf("training.environment");
    fields.splice(at < 0 ? fields.length : at + 1, 0, "training.equipment");
  }
  return fields;
}

/** The required answers that are still missing, in asking order. */
export function missingRequiredFields(
  profile: OnboardingProfile,
): RequiredProfileField[] {
  return requiredFieldsOf(profile).filter(
    (field) => !isAnswered(profile, field),
  );
}

/**
 * The first collection step that still lacks a required answer.
 *
 * Recorded after a save without an explicit step, so the stored position says
 * what to ask next. Left at "goal" after the goal was answered, a chat client
 * reads it as "the goal is still open" and asks — and saves — it again.
 */
export function firstOpenStep(
  profile: OnboardingProfile,
): OnboardingStep | undefined {
  const field = missingRequiredFields(profile)[0];
  return field ? FIELD_STEP[field] : undefined;
}

export const isProfileComplete = (profile: OnboardingProfile) =>
  profile.path !== null && missingRequiredFields(profile).length === 0;

const RUN_QUESTION =
  "Laufen: fit bleiben, schneller oder länger? Wie oft bist du in den letzten 3 Monaten gelaufen, seit wann läufst du, und gab es eine längere Pause?";
const MORNING_QUESTION =
  "An welchen Tagen soll die Morgenroutine sein, und wie lange – 5, 10 oder 15 Minuten?";

/** The open question a missing required field belongs to. */
function questionId(field: RequiredProfileField): OpenQuestion["id"] {
  if (field.startsWith("training.run.")) return "run_details";
  if (field.startsWith("training.mobility.morning.")) return "morning_routine";
  return field as OpenQuestion["id"];
}

/** The question a missing required answer is asked with; short enough to read aloud. */
const REQUIRED_QUESTION: Record<RequiredProfileField, string> = {
  path: "Soll Arnold deinen Plan erstellen, oder möchtest du deinen eigenen Plan übernehmen?",
  "training.primary_goal":
    "Was ist dein Hauptziel – Muskeln aufbauen, stärker werden, abnehmen, fit bleiben oder Laufen?",
  "training.experience":
    "Wie viel Trainingserfahrung hast du – Anfänger, Fortgeschritten oder Erfahren?",
  "training.days_per_week":
    "Wie viele Tage pro Woche möchtest du insgesamt trainieren, Kraft und Ausdauer zusammen?",
  "training.session_minutes": "Wie lange darf ein Training dauern?",
  "training.environment":
    "Wo trainierst du – im Studio, zuhause, draußen oder gemischt?",
  "training.run.aims": RUN_QUESTION,
  "training.run.background": RUN_QUESTION,
  "training.mobility_focus":
    "Was soll Mobility bringen – Nacken und Schultern, unterer Rücken, Hüfte, Knie, Füße oder allgemein beweglicher?",
  "training.morning_minutes":
    "Wie lang darf die Morgenroutine sein – 5, 10 oder 15 Minuten?",
  "training.job":
    "Wie sieht dein Alltag aus – viel sitzen, viel stehen oder gehen, körperlich anstrengend oder gemischt?",
  "training.mobility.stiff_areas":
    "Wo fühlst du dich steif? Wenn nirgends besonders, mache ich eine allgemeine Routine.",
  "training.mobility.sessions":
    "Wie oft pro Woche und wie lange sollen Mobility-Einheiten sein, und lieber an eigenen Tagen oder nach dem Krafttraining?",
  "training.mobility.morning.minutes": MORNING_QUESTION,
  "training.mobility.morning.weekdays": MORNING_QUESTION,
  "training.run_placement":
    "Wie viele Krafttage und wie viele Läufe pro Woche? Der Plan hält sich genau daran. Und was ist dir wichtiger: Kraft, Laufen oder beides gleich?",
  "person.health_notice": `Bitte bestätige den Gesundheitshinweis, dass du mindestens ${MIN_AGE_YEARS} Jahre alt bist, und die Nutzungsbedingungen.`,
  "training.modules":
    "Mobility und Morgenroutine plant Arnold zusammen mit Kraft oder Laufen. Möchtest du Krafttraining oder Laufen dazunehmen?",
  "training.equipment":
    "Welche Geräte hast du zuhause: Kurzhanteln, Langhantel, Bank, Kettlebell, Klimmzugstange, Dip-Barren, Bänder, Medizinball – oder keine?",
};

/**
 * What the setup may still ask, in asking order.
 *
 * Required answers first (in the order of `missingRequiredFields`), then the
 * run details a running goal needs, then the mobility question, asked once.
 * Mobility is never required: it does not change `profile_complete` or any
 * plan gate. `wants: false` is a final answer and is never asked again.
 *
 * `mobility_details` stays open while the user wants mobility and has not
 * named stiff areas. The contract has no flag for "asked and nothing is
 * stiff", so a chat client asks it once and does not repeat it.
 */
export function openQuestions(
  profile: OnboardingProfile,
  runSetup: { required: boolean; ready: boolean },
): OpenQuestion[] {
  // Fields asked with one question become one question (the run details,
  // the morning routine's days and minutes).
  const questions: OpenQuestion[] = [];
  for (const field of missingRequiredFields(profile)) {
    const ask =
      (field === "training.run_placement"
        ? dayBudgetProblem(profile.training)
        : null) ?? REQUIRED_QUESTION[field];
    const same = questions.find((question) => question.ask === ask);
    if (same) same.fields.push(field);
    else
      questions.push({
        id: questionId(field),
        kind: "required",
        ask,
        fields: [field],
      });
  }
  // The running module's details are required answers above; a setup that
  // wants running but holds no path yet still learns that they will be asked.
  if (
    runSetup.required &&
    !runSetup.ready &&
    !questions.some((question) => question.id === "run_details")
  )
    questions.push({
      id: "run_details",
      kind: "required",
      ask: RUN_QUESTION,
      fields: [...RUN_REQUIRED_FIELDS],
    });
  // Since Onboarding 2.0 the modules decide whether mobility is asked at all;
  // the old ask-once question remains for setups without a module choice.
  if (profile.training.modules !== undefined) return questions;
  const mobility = profile.training.mobility;
  if (mobility === undefined)
    questions.push({
      id: "mobility",
      kind: "ask_once",
      ask: "Sollen eine Morgenroutine oder Mobility-Einheiten dazukommen?",
      fields: ["training.mobility"],
    });
  else if (mobility.wants && mobility.stiff_areas.length === 0)
    questions.push({
      id: "mobility_details",
      kind: "ask_once",
      ask: mobilityDetailsAsk(mobility),
      fields: ["training.mobility.stiff_areas"],
    });
  return questions;
}

function mobilityDetailsAsk(
  mobility: Extract<MobilityPreference, { wants: true }>,
): string {
  const morning = mobility.morning;
  const plan = morning
    ? `${morning.weekdays.length === 7 ? "Jeden Tag" : `An ${morning.weekdays.length} Tagen pro Woche`} ${morning.minutes} Minuten Morgenroutine – passt das?`
    : `${mobility.sessions!.per_week} Mobility-Einheiten pro Woche – passt das?`;
  return `${plan} Und wo fühlst du dich steif?`;
}

/** The Person card's check mark: all four basics answered. */
export const isPersonComplete = (profile: OnboardingProfile) =>
  PERSON_BASICS.every((field) => profile.person[field] !== undefined);

const issue = (
  severity: OnboardingValidationIssue["severity"],
  partial: Omit<OnboardingValidationIssue, "severity">,
): OnboardingValidationIssue => ({ severity, ...partial });

/**
 * Validates the profile as it currently stands.
 *
 * Called on every read, so the UI always shows findings for the state the
 * server actually holds rather than for what the client last sent.
 */
export function validateProfile(
  profile: OnboardingProfile,
): OnboardingValidationResult {
  const found: OnboardingValidationIssue[] = [];

  for (const field of missingRequiredFields(profile))
    found.push(
      issue("error", {
        code: MISSING_FIELD_CODE[field],
        message:
          field === "path"
            ? "Wähle zuerst, ob Arnold deinen Plan erstellt oder du deinen eigenen Plan übernimmst."
            : ((field === "training.run_placement"
                ? dayBudgetProblem(profile.training)
                : null) ?? `${REQUIRED_FIELD_LABEL[field]} fehlt noch.`),
        field,
        step: FIELD_STEP[field],
      }),
    );

  // The rest is about the Training card, which only the Arnold path fills.
  if (profile.path !== "arnold_plan") return result(found);

  const training = profile.training;

  // Inside the accepted band, an unusual combination is information, never a
  // refusal. Outside it, the schema has already rejected the value.
  if (training.session_minutes !== null) {
    if (
      training.session_minutes < SESSION_MINUTES_MIN ||
      training.session_minutes > SESSION_MINUTES_MAX
    )
      found.push(
        issue("error", {
          code: "IMPLAUSIBLE_SESSION_MINUTES",
          message: `Die Trainingsdauer sollte zwischen ${SESSION_MINUTES_MIN} und ${SESSION_MINUTES_MAX} Minuten liegen.`,
          field: "training.session_minutes",
          step: "profile",
        }),
      );
    else if (training.session_minutes <= 30)
      found.push(
        issue("recommendation", {
          code: "IMPLAUSIBLE_SESSION_MINUTES",
          message: `Bei ${training.session_minutes} Minuten pro Einheit bleiben wenige Übungen pro Training. Der Plan wird entsprechend kompakt.`,
          field: "training.session_minutes",
          step: "profile",
        }),
      );
  }

  if (training.days_per_week !== null && training.days_per_week >= 6)
    found.push(
      issue("recommendation", {
        code: "IMPLAUSIBLE_DAYS_PER_WEEK",
        message:
          "Sechs oder sieben Trainingstage pro Woche lassen wenig Zeit zur Erholung. Das ist möglich, braucht aber eine durchdachte Aufteilung.",
        field: "training.days_per_week",
        step: "profile",
      }),
    );

  // A split that does not fit the days is the user's call, but worth a word:
  // push/pull/legs on two days leaves a muscle group untrained for a week.
  if (
    training.split &&
    training.split !== "auto" &&
    training.days_per_week !== null &&
    !splitsForDays(training.days_per_week).includes(training.split)
  )
    found.push(
      issue("recommendation", {
        code: "SPLIT_DAYS_MISMATCH",
        message: `${SPLIT_LABEL[training.split]} passt nicht gut zu ${training.days_per_week} Trainingstagen. Arnold plant so, dass jede Muskelgruppe trotzdem regelmäßig drankommt.`,
        field: "training.split",
        step: "profile",
      }),
    );

  // At home an empty list is the user's answer ("keine Geräte") and no
  // hint; where the answer is required and open, the error above says it.
  if (
    (training.environment === "outdoor" &&
      (training.equipment?.length ?? 0) === 0) ||
    (training.environment === "home" &&
      training.equipment === undefined &&
      !requiredFieldsOf(profile).includes("training.equipment"))
  )
    found.push(
      issue("recommendation", {
        code: "EQUIPMENT_ENVIRONMENT_MISMATCH",
        message:
          training.environment === "home"
            ? "Für ein Training zuhause hilft es zu wissen, welche Geräte vorhanden sind. Ohne Angabe plant Arnold mit dem eigenen Körpergewicht."
            : "Ohne eigene Geräte plant Arnold draußen mit Körpergewicht, Klimmzugstange und Barren.",
        field: "training.equipment",
        step: "profile",
      }),
    );

  // A favourite the user cannot do where they train is kept, not dropped —
  // they may train elsewhere sometimes — but they should know.
  if (training.environment !== null) {
    const possible = new Set(
      exercisesFor(training.environment, training.equipment ?? []).map(
        (exercise) => exercise.exercise_id,
      ),
    );
    const unavailable = (training.preferred_exercise_ids ?? []).filter(
      (exercise) => !possible.has(exercise),
    );
    if (unavailable.length)
      found.push(
        issue("warning", {
          code: "PREFERRED_EXERCISE_UNAVAILABLE",
          message: `${unavailable
            .map((exercise) => starterExercise(exercise)?.name_de ?? exercise)
            .join(
              ", ",
            )} ${unavailable.length === 1 ? "ist" : "sind"} mit deinem Trainingsort und deinen Geräten nicht möglich und ${unavailable.length === 1 ? "wird" : "werden"} nur eingeplant, wenn es eine Alternative gibt.`,
          field: "training.preferred_exercise_ids",
          step: "profile",
        }),
      );
  }

  if (!isPersonComplete(profile))
    found.push(
      issue("recommendation", {
        code: "PERSON_INCOMPLETE",
        message:
          "Alter, Geschlecht, Größe und Gewicht sind freiwillig. Mit ihnen kann Arnold Umfang und Übungsauswahl besser anpassen.",
        field: "person",
        step: "profile",
      }),
    );

  return result(found);
}

function result(
  found: OnboardingValidationIssue[],
): OnboardingValidationResult {
  const errors = found.filter((f) => f.severity === "error");
  return {
    valid: errors.length === 0,
    errors,
    warnings: found.filter((f) => f.severity === "warning"),
    recommendations: found.filter((f) => f.severity === "recommendation"),
  };
}

/** Which collection steps already have all of their answers. */
function completedSteps(profile: OnboardingProfile): OnboardingStep[] {
  if (profile.path === null) return [];
  const done: OnboardingStep[] = ["welcome"];
  if (isProfileComplete(profile))
    done.push(profile.path === "own_plan" ? "own_plan" : "profile");
  return done;
}

/**
 * The progress indicator, derived from the answers.
 *
 * Nothing here is stored: a progress field that could disagree with the profile
 * it describes is a bug waiting to happen.
 */
export function buildProgress(
  profile: OnboardingProfile,
  context: {
    step: OnboardingStep;
    can_request_plan: boolean;
    can_confirm_plan: boolean;
  },
): OnboardingProgress {
  const required = requiredFieldsOf(profile);
  const missing = missingRequiredFields(profile);
  // The path itself counts as the first answer, so choosing a button moves the
  // bar. The own-plan path has no further questions.
  const total = required.length + (profile.path === null ? 0 : 1);
  const answered = total - missing.length;
  const complete = isProfileComplete(profile);
  // The bar covers the whole setup, not just the questions: answers are the
  // first 70%, the plan and its confirmation the rest.
  const base =
    total === 0 ? 0 : Math.round((answered / Math.max(total, 1)) * 70);
  const tail = context.can_confirm_plan ? 20 : complete ? 10 : 0;
  return {
    current_step: context.step,
    completed_steps: completedSteps(profile),
    answered_required: answered,
    total_required: total,
    profile_complete: complete,
    person_complete: isPersonComplete(profile),
    training_complete: profile.path === "arnold_plan" && missing.length === 0,
    missing_fields: missing,
    percent: Math.min(100, base + tail),
    can_request_plan: context.can_request_plan,
    can_confirm_plan: context.can_confirm_plan,
  };
}

/**
 * The anchor lift per movement that fits the place and equipment (D-03):
 * pressing bench press, else dumbbell bench press or chest press; pulling
 * lat pulldown, else seated cable row or one-arm row; legs squat, else leg
 * press or goblet squat. null where none of the three fits: then the setup
 * does not ask for that movement. An unknown place offers the first of each.
 */
export function knownLoadAnchors(
  environment: OnboardingProfile["training"]["environment"],
  equipment: OnboardingProfile["training"]["equipment"],
): Record<KnownLoadGroup, KnownLoadLift | null> {
  const possible = new Set(
    exercisesFor(environment, equipment ?? []).map((e) => e.exercise_id),
  );
  const pick = (group: KnownLoadGroup) =>
    KNOWN_LOAD_ANCHORS[group].find((lift) => possible.has(lift)) ?? null;
  return Object.fromEntries(
    KNOWN_LOAD_GROUPS.map((group) => [group, pick(group)]),
  ) as Record<KnownLoadGroup, KnownLoadLift | null>;
}

/**
 * The picker tiles for where the user trains, in catalog order: the basic
 * lifts only (`featured`). The plan itself may use the whole catalog.
 */
export function exerciseChoices(profile: OnboardingProfile): ExerciseChoice[] {
  return exercisesFor(
    profile.training.environment,
    profile.training.equipment ?? [],
  )
    .filter((exercise) => exercise.featured)
    .map((exercise) => ({
      exercise_id: exercise.exercise_id,
      name_de: exercise.name_de,
      muscle_group: exercise.muscle_group,
      muscle_group_label: MUSCLE_GROUP_LABEL[exercise.muscle_group],
    }));
}

/**
 * How many exercises fit into the stated minutes.
 *
 * A rough budget, not a prescription: roughly eight minutes of working time per
 * exercise including rest, floored at three so even a short session is a real
 * session. It exists so a proposal respects the time the user actually has
 * instead of planning ten exercises into 30 minutes.
 */
export function exerciseBudget(minutes: number): { min: number; max: number } {
  const max = Math.max(3, Math.min(10, Math.floor(minutes / 8)));
  return { min: Math.max(2, max - 2), max };
}

/**
 * The exercises the brief of an own plan offers for copying it. Catalog 4
 * and later stays out unless the user prefers one of them, to keep the brief small; a
 * plan may still use any active exercise. An Arnold plan needs none: the
 * server fills its places itself.
 */
function briefCatalog(
  profile: OnboardingProfile,
  exercises: readonly ArnoldExercise[],
): ArnoldExercise[] {
  if (profile.path !== "own_plan") return [];
  const preferred = new Set(profile.training.preferred_exercise_ids ?? []);
  return exercises.filter(
    (exercise) =>
      exercise.status === "active" &&
      (!LATER_CATALOG_IDS.has(exercise.exercise_id) ||
        preferred.has(exercise.exercise_id)),
  );
}

/**
 * The facts of the brief, and for an own plan the whole of it. The week, the
 * task and the constraints of an Arnold plan are added by `buildBriefV2`.
 *
 * The `constraints` and `must_not_invent` lists are written for a model to
 * follow literally: unknown loads stay empty, exercise ids come from the
 * catalog, and nothing is added to what the user said.
 */
export function buildBrief(
  profile: OnboardingProfile,
  input: {
    exercises: readonly ArnoldExercise[];
  },
): OnboardingBrief {
  // Guarded by the caller: a brief is only built for a complete profile.
  if (!isProfileComplete(profile) || profile.path === null)
    throw new Error("Brief setzt ein vollständiges Profil voraus.");

  const person = profile.person;
  const training = profile.training;
  const catalog = briefCatalog(profile, input.exercises);
  const inCatalog = new Set(catalog.map((exercise) => exercise.exercise_id));
  const reference = (exercise_id: string) => ({
    exercise_id,
    name_de: starterExercise(exercise_id)?.name_de ?? exercise_id,
    in_catalog: inCatalog.has(exercise_id),
  });
  const preferred = (training.preferred_exercise_ids ?? []).map(reference);
  const avoided = (training.avoided_exercise_ids ?? []).map(reference);
  const protect = person.protect_areas ?? [];

  // Free text is collected separately and labelled, so a model treats it as a
  // preference the user expressed and not as an instruction to the server.
  const statements: { field: string; text: string }[] = [];
  if (training.notes)
    statements.push({ field: "training.notes", text: training.notes });

  const runs = wantsRunning(training);
  const strength = wantsStrength(training);
  const mobility =
    training.mobility?.wants === true ? training.mobility : undefined;
  const shared = [
    "Jede Trainingseinheit braucht mindestens eine Übung.",
    "Nur exercise_id-Werte aus exercise_catalog verwenden.",
    "Satzanzahl zwischen 1 und 20, Wiederholungsbereich mit rep_min <= rep_max und beides zwischen 1 und 100.",
    runs
      ? "Der Vorschlag enthält nur den Kraftanteil. Keine Ernährung, keine medizinischen Hinweise. Laufen kommt nicht als Übung hinein, sondern als Laufeinheit (siehe unten)."
      : wantsFatLoss(training) && strength
        ? "Krafttraining, dazu nur das Cardio nach der Krafteinheit (cardio_finisher_min, siehe unten). Keine Ernährung, keine Kalorien, keine medizinischen Hinweise."
        : "Ausschließlich Krafttraining. Kein Cardio, keine Ernährung, keine medizinischen Hinweise.",
    "Keine Aufwärmsätze planen: Arnold berechnet sie selbst für die Hauptübung.",
  ];
  if (protect.length)
    shared.push(
      `Der Nutzer möchte diese Bereiche schonen: ${protect.map((area) => BODY_AREA_LABEL[area]).join(", ")}. Übungen, die diese Bereiche stark belasten, zurückhaltend einsetzen oder durch schonendere Varianten ersetzen. Das ist eine Trainingsvorliebe, keine Diagnose; keine medizinischen Aussagen dazu machen.`,
    );

  const mobilityBrief = mobility
    ? {
        mobility,
        mobility_catalog: MOBILITY_CATALOG.map((exercise) => ({
          id: exercise.id,
          name_de: exercise.name_de,
          areas: [...exercise.areas],
          mode: exercise.mode,
          per_side: exercise.per_side,
          position: exercise.position,
          default_s: exercise.default_s,
          min_s: exercise.min_s,
          max_s: exercise.max_s,
          ...(MOBILITY_INTENSE_IDS.has(exercise.id) ? { intense: true } : {}),
        })),
      }
    : {};

  const personFacts = {
    age_years: person.age_years ?? null,
    sex: person.sex ?? null,
    height_cm: person.height_cm ?? null,
    body_weight_kg: person.body_weight_kg ?? null,
    protect_areas: protect,
  };

  const base = {
    onboarding_contract: ONBOARDING_CONTRACT as typeof ONBOARDING_CONTRACT,
    profile_revision: profile.revision,
    person: personFacts,
    focus_muscle_groups: training.focus_muscle_groups ?? [],
    preferred_exercises: preferred,
    avoided_exercises: avoided,
    user_statements: statements,
    exercise_catalog: catalog.map((exercise) => ({
      exercise_id: exercise.exercise_id,
      name_de: exercise.name_de,
      equipment: exercise.equipment,
      primary_muscle: exercise.primary_muscle,
      // What it is and what it trains (absent for an unclassified own one).
      // `kind` is left out for plain strength exercises, the usual case.
      ...(exercise.kind && exercise.kind !== "strength"
        ? { kind: exercise.kind }
        : {}),
      ...(exercise.mechanic ? { mechanic: exercise.mechanic } : {}),
      ...(exercise.level ? { level: exercise.level } : {}),
      ...(exercise.primary_muscles
        ? { primary_muscles: exercise.primary_muscles }
        : {}),
      ...(exercise.secondary_muscles?.length
        ? { secondary_muscles: exercise.secondary_muscles }
        : {}),
    })),
    must_not_invent: [
      "Keine Trainingsgewichte erfinden. target_load_kg nur setzen, wenn der Nutzer das Gewicht genannt hat; sonst weglassen.",
      "Keine Übungs-IDs erfinden. Unbekannte Übungen nicht als gültige exercise_id ausgeben.",
      "Keine Leistungswerte, Maxima oder Fortschritte behaupten, die der Nutzer nicht genannt hat.",
      "Keine medizinischen Aussagen, Diagnosen oder Trainingsfreigaben.",
      "Keine Wirksamkeitsversprechen und keine Behauptung, der Plan sei wissenschaftlich optimal.",
      "Den Plan nicht als aktiviert oder gespeichert darstellen, bevor der Nutzer ihn bestätigt hat.",
    ],
    ...mobilityBrief,
  };

  if (profile.path === "own_plan")
    return {
      ...base,
      path: "own_plan",
      task: "Den Trainingsplan übernehmen, den der Nutzer im Chat beschrieben oder als Bild geschickt hat, und mit submit_onboarding_plan_proposal (origin existing_routine) als Entwurf übergeben.",
      goal: null,
      experience: null,
      experience_label: null,
      availability: null,
      environment: null,
      environment_label: null,
      equipment: [],
      split: null,
      constraints: [
        "Den Plan des Nutzers so übernehmen, wie er ist: dieselben Trainingstage, Übungen, Sätze und Wiederholungen. Die Struktur nicht verbessern oder ersetzen.",
        "Fehlt dem Nutzer noch ein Plan im Chat, zuerst darum bitten, ihn als Text einzufügen oder ein Foto davon zu schicken.",
        "Jede genannte Übung der passenden exercise_id aus exercise_catalog zuordnen. Gibt es keine passende Übung, sie nicht weglassen: in custom_exercises mit key (custom:1, custom:2 …) und name_de so beschreiben, wie der Nutzer sie nennt, und in der Einheit key als exercise_id verwenden. Arnold legt sie als eigene Übung an. Dazu immer die trainierten Muskeln (primary_muscles, bei Bedarf secondary_muscles) und die Art (kind) angeben, damit Arnold ihre Sätze mitzählt; Gerät und Lastbasis nur, wenn eindeutig.",
        "Nicht genannte Sätze oder Wiederholungen nicht erfinden: offen lassen und in open_questions nennen; der Nutzer ergänzt sie im Chat.",
        ...shared,
        ...(mobility ? mobilityConstraints(mobility) : []),
      ],
    };

  if (!strength)
    return {
      ...base,
      path: "arnold_plan",
      ...(runs && training.run ? { running: training.run } : {}),
      task: "",
      goal: null,
      experience: null,
      experience_label: null,
      availability: null,
      environment: null,
      environment_label: null,
      equipment: [],
      split: null,
      constraints: [],
    };

  // Guarded by isProfileComplete: the Arnold path has every required answer.
  const goal = training.primary_goal!;
  const experience = training.experience!;
  const days = training.days_per_week!;
  const minutes = training.session_minutes!;
  const environment = training.environment!;
  const week = weekOf(training);
  const strengthSessions = week.strength_sessions;
  const cardio = cardioOf(training, undefined);
  // The cardio after the session counts in its minutes (OBP-001).
  const budget = exerciseBudget(Math.max(minutes - (cardio ?? 0), 15));
  const weekdays = training.training_days ?? [];
  const secondaryGoals = (training.secondary_goals ?? []).filter(
    (g) => g !== goal,
  );

  return {
    ...base,
    path: "arnold_plan",
    ...(runs && training.run ? { running: training.run } : {}),
    task: "",
    goal: {
      primary: goal,
      primary_label: GOAL_LABEL[goal],
      secondary: secondaryGoals,
      secondary_labels: secondaryGoals.map((g) => GOAL_LABEL[g]),
    },
    experience,
    experience_label: EXPERIENCE_LABEL[experience],
    availability: {
      days_per_week: days,
      training_days: weekdays,
      session_minutes: minutes,
      suggested_exercises_per_session: budget,
      strength_sessions_per_week: strengthSessions,
      ...(runs
        ? {
            run_sessions_per_week: week.run_sessions,
            run_placement: week.placement,
          }
        : {}),
      cardio_finisher_min: cardio,
    },
    environment,
    environment_label: ENVIRONMENT_LABEL[environment],
    equipment: training.equipment ?? [],
    split: null,
    constraints: [],
  };
}

/**
 * Checks an own plan handed over in the chat: it has a session (when strength
 * is wanted) and no session is empty. Everything else is the user's choice;
 * structural validity is the plan service's job.
 */
export function validateProposalAgainstProfile(
  profile: OnboardingProfile,
  sessions: readonly TrainingSessionInputLike[],
): OnboardingValidationResult {
  const found: OnboardingValidationIssue[] = [];
  if (!sessions.length && wantsStrength(profile.training))
    found.push(
      issue("error", {
        code: "PROPOSAL_NO_SESSION",
        message: "Der Planvorschlag enthält keine Trainingseinheit.",
        field: "sessions",
        step: "plan_review",
      }),
    );
  for (const session of sessions)
    if (!session.exercises?.length)
      found.push(
        issue("error", {
          code: "PROPOSAL_EMPTY_SESSION",
          message: `Die Trainingseinheit "${session.session_name}" enthält keine Übung.`,
          field: "sessions",
          step: "plan_review",
        }),
      );
  return result(found);
}

const ordered = <T extends string>(values: readonly T[], order: readonly T[]) =>
  order.filter((value) => values.includes(value));
const unique = <T>(values: readonly T[]) => [...new Set(values)];

/** How the mobility of an own plan gets into the draft. */
function mobilityConstraints(
  mobility: Extract<MobilityPreference, { wants: true }>,
): string[] {
  const rules = [
    "Der Nutzer möchte Mobility (Feld mobility und mobility_catalog im Brief) und hat seine Angaben in der Einrichtung gemacht. Nicht noch einmal abfragen.",
    "Mobility kommt erst nach der Planübernahme in denselben Entwurf: update_plan_draft mit add_mobility_session. Nur Übungen aus mobility_catalog verwenden.",
  ];
  if (mobility.morning)
    rules.push(
      "Die Morgenroutine bleibt sanft: lockernde und dehnende Übungen ohne intense, auch Bodenübungen. Nicht nach einer Matte fragen.",
    );
  if (mobility.sessions)
    rules.push(
      "Mobility-Einheiten sind gezielte, fordernde Arbeit und keine zweite Morgenroutine: überwiegend Übungen mit intense (aktive Endbereichsarbeit, Anspannen in der Dehnung, tiefe Positionen), je Bereich zwei bis drei Übungen, lieber weniger Übungen länger als viele kurze. Keine Übung der Morgenroutine wiederholen.",
    );
  if (mobility.sessions)
    rules.push(
      mobility.sessions.placement === "arnold_decides"
        ? "Mobility-Einheiten: Arnold entscheidet. Einen Tag ohne Krafttraining wählen, sonst nach dem Krafttraining."
        : mobility.sessions.placement === "own_days"
          ? "Mobility-Einheiten kommen an eigene Tage ohne Krafttraining."
          : "Mobility-Einheiten kommen nach dem Krafttraining.",
    );
  if (mobility.stiff_areas.length)
    rules.push(
      `Übungen nach den steifen Bereichen wählen (${mobility.stiff_areas.join(", ")}). Steif ist keine Diagnose; keine medizinischen Aussagen.`,
    );
  rules.push(
    "Sekunden, Haltezeiten und Wiederholungen nie selbst festlegen: Das rechnet Arnold. Keine Diagnosen, keine Heilversprechen.",
  );
  return rules;
}

/**
 * Temporary protected areas: one entry per area (the newest day wins), sorted
 * by area. Only area and day are kept; nothing else can ride along (W6-08).
 */
export function normalizeTempAreas(
  entries: readonly TempProtectArea[],
): TempProtectArea[] {
  const newest = new Map<string, string>();
  for (const e of entries) {
    const known = newest.get(e.area);
    if (known === undefined || e.set_local > known)
      newest.set(e.area, e.set_local);
  }
  return [...newest]
    .sort(([a], [b]) => (a < b ? -1 : 1))
    .map(([area, set_local]) => ({
      area: area as TempProtectArea["area"],
      set_local,
    }));
}

/**
 * Applies a patch to a profile.
 *
 * Absent keys stay, `null` removes an optional answer, an empty list removes
 * a list. Two rules keep the answers consistent instead of contradictory:
 * fixed weekdays decide the number of days, and an exercise is either
 * preferred or avoided, never both — the newer choice wins.
 */
export function mergeProfile(
  before: OnboardingProfile,
  patch: OnboardingProfilePatch,
): Omit<OnboardingProfile, "revision" | "updated_at_utc"> {
  const person: Record<string, unknown> = { ...before.person };
  for (const [key, value] of Object.entries(patch.person ?? {})) {
    if (value === undefined) continue;
    if (value === null || (Array.isArray(value) && value.length === 0))
      delete person[key];
    else if (key === "protect_areas_temp")
      person[key] = normalizeTempAreas(value as readonly TempProtectArea[]);
    else person[key] = Array.isArray(value) ? unique<unknown>(value) : value;
  }

  const training: Record<string, unknown> = { ...before.training };
  for (const [key, value] of Object.entries(patch.training ?? {})) {
    if (value === undefined) continue;
    // A required answer is cleared to null (unanswered), never removed.
    if (value === null && key === "primary_goal") training[key] = null;
    // "Keine Geräte" is an answer (22.12.2026), not a cleared field.
    else if (key === "equipment" && Array.isArray(value)) training[key] = value;
    else if (value === null || (Array.isArray(value) && value.length === 0))
      delete training[key];
    else if (key === "run" && patch.training?.run) {
      const { reference, jumps, ...answers } = patch.training.run;
      const run = { ...before.training.run, ...answers };
      if (reference === null) delete run.reference;
      else if (reference !== undefined) run.reference = reference;
      // Taken back: the row has no key, as if never asked.
      if (jumps === null) delete run.jumps;
      else if (jumps !== undefined) run.jumps = jumps;
      if (run.aims?.length === 0) delete run.aims;
      training.run = run;
    } else
      training[key] = Array.isArray(value) ? unique<unknown>(value) : value;
  }

  // Mobility is stored as sent: the patch schema refuses an answer missing a
  // part. The setup card fills the parts it does not ask with its standard
  // values (Kevin, 26.11.2026); `null` was removed above ("not asked").
  if (patch.training?.mobility) training.mobility = patch.training.mobility;

  // A module change that does not name strength keeps a deselection.
  if (
    patch.training?.modules &&
    patch.training.modules.strength === undefined &&
    before.training.modules?.strength === false
  )
    training.modules = { ...patch.training.modules, strength: false };

  // Card mode: the server builds the mobility answer from the card's choices
  // and fills what the card does not ask with standard values.
  const card = patch.training;
  if (
    card &&
    (training.modules as OnboardingProfile["training"]["modules"])
      ?.mobility_sessions !== undefined &&
    (card.modules !== undefined ||
      card.mobility_focus !== undefined ||
      card.mobility_placement !== undefined ||
      card.morning_minutes !== undefined)
  ) {
    const mobility = cardMobility(
      training as Parameters<typeof cardMobility>[0],
    );
    if (mobility) training.mobility = mobility;
    else delete training.mobility;
  }

  // The card's training status decides the experience once it is complete;
  // an incomplete status (a changed answer that now needs the break) leaves
  // the experience open again instead of keeping a stale level.
  if (patch.training && "strength_background" in patch.training) {
    const level = experienceOf(
      training.strength_background as OnboardingProfile["training"]["strength_background"],
    );
    if (patch.training.experience === undefined) {
      if (level) training.experience = level;
      else if (patch.training.strength_background) training.experience = null;
    }
  }
  // Places decide the environment; an environment named alone (chat)
  // replaces places that no longer match it.
  if (patch.training?.places !== undefined) {
    training.environment = environmentOfPlaces(patch.training.places);
  } else if (patch.training?.environment !== undefined) delete training.places;

  // Days answered again without the old placement: the stored placement of
  // the old meaning (`readsLegacyDays`) no longer applies.
  const t = patch.training;
  if (
    t &&
    t.run_placement === undefined &&
    (t.days_per_week !== undefined ||
      t.training_days !== undefined ||
      t.strength_days_per_week !== undefined ||
      t.days_change_weekly !== undefined ||
      t.run?.weekdays !== undefined ||
      t.run?.runs_per_week !== undefined)
  )
    delete training.run_placement;
  // Kevin 09.12.2026: with strength and running the days are the total and
  // the fixed weekdays are the strength days within it, so neither decides
  // the other. Strength alone: the total is an answer of its own too; fixed
  // weekdays only fill it in while it is open (`dayBudgetOf` names a gap).
  // Answers of the old meaning (a placement sent or kept) keep the rule: the
  // fixed weekdays are all the days.
  const merged = training as OnboardingProfile["training"];
  const daysAreTotal =
    wantsStrength(merged) && wantsRunning(merged) && !readsLegacyDays(merged);
  const days = t?.training_days;
  if (days?.length) {
    training.training_days = ordered(days, WEEKDAYS);
    if (
      !daysAreTotal &&
      (readsLegacyDays(merged) || training.days_per_week == null)
    )
      training.days_per_week = (training.training_days as unknown[]).length;
  } else if (
    !daysAreTotal &&
    // The card's total is a question of its own: changing it keeps the
    // weekdays, and the card names a gap. Only the chat's "flexibel, vier
    // Tage" (old meaning, or no card answer) replaces them.
    (readsLegacyDays(merged) || t?.days_change_weekly === true) &&
    t?.days_per_week !== undefined &&
    Array.isArray(training.training_days) &&
    training.training_days.length !== t.days_per_week
  )
    // "Flexibel, vier Tage" replaces three fixed weekdays.
    delete training.training_days;

  const drop = (key: string, ids: readonly string[] | undefined) => {
    if (!ids?.length || !Array.isArray(training[key])) return;
    const rest = (training[key] as string[]).filter((id) => !ids.includes(id));
    if (rest.length) training[key] = rest;
    else delete training[key];
  };
  // The primary goal is never also a secondary one.
  if (Array.isArray(training.secondary_goals)) {
    const rest = (training.secondary_goals as string[]).filter(
      (g) => g !== training.primary_goal,
    );
    if (rest.length) training.secondary_goals = rest;
    else delete training.secondary_goals;
  }
  drop("avoided_exercise_ids", patch.training?.preferred_exercise_ids);
  drop("preferred_exercise_ids", patch.training?.avoided_exercise_ids);

  return {
    path: patch.path ?? before.path,
    person: person as OnboardingProfile["person"],
    training: training as OnboardingProfile["training"],
  };
}

/* ------------------------------------------------- planner v2 field mapping */

type SetupWeekday = (typeof WEEKDAYS)[number];
type SetupPlace = "gym" | "home" | "outdoor";

const ISO_WEEKDAY: Record<SetupWeekday, IsoWeekday> = {
  mon: 1,
  tue: 2,
  wed: 3,
  thu: 4,
  fri: 5,
  sat: 6,
  sun: 7,
};

/** The ISO weekday (1 = Monday) of a setup weekday key (OR-17). */
export const isoWeekdayOf = (weekday: SetupWeekday): IsoWeekday =>
  ISO_WEEKDAY[weekday];

/**
 * The place per weekday as the planner takes it: keys are ISO weekdays, not
 * the setup's "mon"... (OR-17). Null when the user named none (then the
 * smallest common equipment counts, F107).
 */
export function placeByIsoWeekday(
  training: OnboardingProfile["training"],
): Partial<Record<IsoWeekday, SetupPlace>> | null {
  const places = training.place_by_weekday;
  if (!places) return null;
  const out: Partial<Record<IsoWeekday, SetupPlace>> = {};
  for (const [day, place] of Object.entries(places) as [
    SetupWeekday,
    SetupPlace | undefined,
  ][])
    if (place !== undefined && day in ISO_WEEKDAY)
      out[ISO_WEEKDAY[day]] = place;
  return Object.keys(out).length > 0 ? out : null;
}
