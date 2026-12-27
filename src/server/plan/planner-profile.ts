/**
 * Planner inputs from the stored answers (ARN-WP W3-06, Handbuch 4.3, 4.6).
 *
 * The one place that turns setup answers, the run profile and the mobility
 * profile into a `PlannerProfile`, the account's history into a
 * `PlannerState`, and catalog rows into `PlannerExercise`s. Pure: it reads
 * nothing itself. What it translates is handed in by a supplier
 * (`PlannerProfileSource`, src/server/onboarding/planner-source.ts), so the
 * plan service never reads the setup (service.ts, "never reads the setup
 * itself") and this module imports nothing from src/server/onboarding.
 *
 * The profile never comes from tool arguments (I-12): the supplier takes the
 * identity from the verified context only.
 */
import {
  BODY_AREAS,
  REENTRY,
  RUN_MINUTES_ASSUMED_PER_RUN,
} from "../../analytics/planner/constants.js";
import { dayBudgetBlocks, dayBudgetOf } from "../../shared/day-budget.js";
import { WEEKDAYS } from "../../shared/weekdays.js";
import { traitRowOf } from "../../analytics/planner/exercise-traits.js";
import { activeTempAreas } from "../../analytics/planner/protect-temp.js";
import { startLoadReach, type KnownLoads } from "../../analytics/start-load.js";
import {
  explicitRunsPerWeekOf,
  runningMonthsOf,
} from "../../shared/run-start.js";
import type {
  BodyArea,
  IsoWeekday,
  Level,
  PlannerExercise,
  PlannerProfile,
  PlannerProfilePatch,
  PlannerState,
  PrimaryGoal,
  WeekTemplate,
} from "../../analytics/planner/types.js";
import {
  STARTER_EXERCISES,
  EQUIPMENT,
  EQUIPMENT_LABEL,
  exercisesFor,
  MUSCLE_GROUP_OF,
  type Equipment,
} from "../../shared/exercise-starter-catalog.js";
import {
  isMobilityWorkout,
  isRunWorkout,
  isStrengthWorkout,
  type ArnoldDataset,
  type ArnoldExercise,
  type ArnoldMobilityProfile,
  type ArnoldRunProfile,
} from "../../shared/arnold-schema-v1.js";
import {
  weekDaySplitOf,
  type WeekDaySplit,
} from "../../shared/onboarding-profile.js";
import {
  TRAINING_GOALS,
  environmentOfPlaces,
  experienceOf,
  modulesOf,
  runOnlyMinutesOf,
  type OnboardingProfile,
  type RunBackground,
  type TrainingBackground,
  type StrengthBackground,
  type Weekday,
} from "../../shared/onboarding-contract.js";
import { localDay } from "../run/views.js";

/* ------------------------------------------------------------ the supplier */

/**
 * The raw answers the supplier hands over. During a setup they are the open
 * setup's answers (run and mobility profiles are only written when it
 * finishes); afterwards the newest completed setup (A1 K3) plus the stored
 * run and mobility profiles, which win over the setup's copies because the
 * user may have changed them since.
 */
export interface PlannerProfileRaw {
  setup: OnboardingProfile;
  /** Newest stored run profile; null = none (then the setup's run answers). */
  run_profile: ArnoldRunProfile | null;
  /** Newest stored mobility profile; null = none (then the setup's answer). */
  mobility_profile: ArnoldMobilityProfile | null;
  /** A confirmed health notice (D-170); null = none. */
  health_notice: { text_version: string; adult_confirmed: true } | null;
  /** The active plan version, for old accounts (A1 6.3); null = none. */
  active_plan: { days_per_week: number | null; goal_key: string | null } | null;
  /**
   * Today as a local calendar day in the dataset's time zone (W6-08), handed
   * in by the supplier, never a UTC cut. Absent or null: no temporary area
   * can be judged as active, so none is applied (fail open only for this
   * optional spare area, never for the safety state).
   */
  today_local?: string | null;
  /** Digest of the verified user for the stable spread of equal candidates. */
  variation_seed?: string;
}

/** Festlegungen zu 4.3 Nr. 3: a profile, or the required answers it lacks. */
export type PlannerProfileResult = {
  /** Areas spared today, also where the answers make no profile. */
  spared?: readonly BodyArea[];
} & (
  | {
      ok: true;
      profile: PlannerProfile;
      /** Pull-ups in a row as the user said; null: nobody asked or knows. */
      known_pull_up?: { added_kg: number; reps: number } | null;
    }
  | { ok: false; missing: string[] }
);

/**
 * Supplies the caller's planner profile to the plan service (Handbuch 4.6
 * "Profil und Gerüst", OR-55 F10). The identity comes from `context` (the
 * verified token), never from an argument; an identity failure throws.
 * `null` = the account has no setup to plan from.
 */
export interface PlannerProfileSource {
  /**
   * `answers` replaces answers of the setup for this one plan (equipment at
   * home bought later): they decide the place of the training too, so they go
   * in before the profile is derived.
   */
  profileFor(
    context: unknown,
    answers?: { equipment?: Equipment[] },
  ): Promise<PlannerProfileResult | null>;
}

/* ------------------------------------------------------------ translation */

/** OR-17, OR-55 F12: the setup's weekday keys as planner weekdays. */
export const ISO_WEEKDAY: Readonly<Record<Weekday, IsoWeekday>> = {
  mon: 1,
  tue: 2,
  wed: 3,
  thu: 4,
  fri: 5,
  sat: 6,
  sun: 7,
};

const isoDays = (days: readonly Weekday[]): IsoWeekday[] =>
  [...new Set(days.map((d) => ISO_WEEKDAY[d]))].sort((a, b) => a - b);

const isoNumbers = (days: readonly number[]): IsoWeekday[] =>
  [...new Set(days)]
    .filter((d): d is IsoWeekday => Number.isInteger(d) && d >= 1 && d <= 7)
    .sort((a, b) => a - b);

const RACE_KM = { "5k": 5, "10k": 10, half_marathon: 21.0975 } as const;

/** The run goal a profile without one stands for: no race distance. */
const RUN_GOAL_WITHOUT_ANSWER = "fitness";

const isGoal = (value: string | null | undefined): value is PrimaryGoal =>
  value !== null &&
  value !== undefined &&
  (TRAINING_GOALS as readonly string[]).includes(value);

const PLANNER_AREAS: ReadonlySet<string> = new Set(BODY_AREAS);

/**
 * D-161: the answer, or from recent/pause; unknown stays null. Regular
 * training is "current"; otherwise the last break names the stage.
 */
function lastTrainingOf(
  b: StrengthBackground | undefined,
): PlannerProfile["strength_last_training"] {
  if (!b) return null;
  if (b.last_training) return b.last_training;
  if (b.recent === "regular") return "current";
  if (b.recent === undefined) return null;
  const pause = breakOf(b);
  return pause === "none" ? "current" : pause;
}

/**
 * The break as answered; nothing in the last three months is a break of at
 * least three months, also where the answer says "none" or less.
 */
function breakOf(b: TrainingBackground) {
  if (b.recent === "none" && (b.pause === "none" || b.pause === "lt3m"))
    return "3to12m";
  return b.pause ?? null;
}

/**
 * AB-25, F109-03: true only when both strength and running are known to have
 * been absent in the last three months; known activity is false; else null.
 */
function inactiveOf(
  strength: StrengthBackground | undefined,
  run: RunBackground | undefined,
): boolean | null {
  const sr = strength?.recent;
  const rr = run?.recent;
  if (sr === "regular" || sr === "irregular" || rr === "gt10" || rr === "lt10")
    return false;
  return sr === "none" && rr === "none" ? true : null;
}

/**
 * Two stages only (Kevin, 05.12.2026, "Leitplanken statt Rezept"): new
 * (beginner) or experienced. Every experienced level plans as `advanced`,
 * so 1–3 years and older stored "intermediate" answers get normal plans.
 * Unknown stays null; the planner then asks instead of guessing.
 */
export function twoStageLevel(level: Level | null | undefined): Level | null {
  if (level === null || level === undefined) return null;
  return level === "beginner" ? "beginner" : "advanced";
}

/**
 * The planner's focus names (05.12.2026): the setup's areas, a direction
 * without areas as its main groups, and older chat answers; at most three.
 */
const FOCUS_PARENT: Record<string, string> = {
  back_width: "back",
  back_thickness: "back",
  shoulders_side: "shoulders",
  shoulders_rear: "shoulders",
  biceps: "arms",
  triceps: "arms",
};
const FOCUS_PARTS = Object.keys(FOCUS_PARENT);

/** The finer parts of the chosen areas (lateral raise, row, triceps ...). */
function focusDetailOf(t: OnboardingProfile["training"]): string[] {
  return (t.focus_areas ?? []).filter((a) => FOCUS_PARTS.includes(a));
}

function focusOf(t: OnboardingProfile["training"]): string[] {
  const areas: string[] = (t.focus_areas ?? []).map(
    (a) => FOCUS_PARENT[a] ?? a,
  );
  if (areas.length === 0 && t.focus_region === "upper")
    areas.push("chest", "back", "shoulders");
  if (areas.length === 0 && t.focus_region === "lower")
    areas.push("legs_front", "legs_back", "glutes");
  return [...new Set([...areas, ...(t.focus_muscle_groups ?? [])])]
    .slice(0, 3)
    .sort();
}

/** Run break of the running status; regular running is no break. */
function runGapOf(
  b: RunBackground | undefined,
): NonNullable<PlannerProfile["run"]>["run_gap"] {
  if (!b) return null;
  if (b.recent === "gt10") return "none";
  return breakOf(b);
}

function runOf(raw: PlannerProfileRaw): PlannerProfile["run"] {
  const stored = raw.run_profile;
  const setup = raw.setup.training.run;
  const goal = stored?.goal ?? setup?.goal ?? RUN_GOAL_WITHOUT_ANSWER;
  const race_date = stored?.race_date ?? setup?.race_date ?? null;
  const weekdays = isoDays(setup?.weekdays ?? []);
  const runsPerWeek = explicitRunsPerWeekOf(setup);
  return {
    goal,
    race_date,
    // A distance only with a race date: a goal "10k" alone is no race.
    race_distance_km:
      race_date !== null && goal !== "fitness" ? RACE_KM[goal] : null,
    runs_per_week:
      weekdays.length > 0
        ? runsPerWeek
        : (stored?.runs_per_week ?? runsPerWeek),
    run_weekdays: weekdays.length > 0 ? weekdays : null,
    long_run_weekday:
      isoNumbers(
        stored?.long_run_weekday != null ? [stored.long_run_weekday] : [],
      )[0] ?? null,
    base_minutes_per_week:
      stored?.base_minutes_per_week ?? setup?.base_minutes_per_week ?? null,
    longest_run_4w_min:
      stored?.longest_run_4w_min ?? setup?.longest_run_4w_min ?? null,
    long_run_minutes_max:
      stored?.long_run_minutes_max ?? setup?.long_run_minutes_max ?? null,
    long_run_minutes_firm:
      stored?.long_run_minutes_firm ?? setup?.long_run_minutes_firm ?? null,
    run_level: twoStageLevel(experienceOf(setup?.background) as Level | null),
    run_gap: runGapOf(setup?.background),
    // Tester round 2: whether the user runs regularly now (tempo only then).
    ...(setup?.background?.recent !== undefined
      ? { runs_regularly: setup.background.recent === "gt10" }
      : {}),
    // How long the runs are, the same way the run week reads it.
    experience_months:
      stored?.running_experience_months ?? runningMonthsOf(setup) ?? null,
    // Stresstest 14: the card's running goals shape the runs.
    ...(setup?.aims?.length ? { aims: [...setup.aims] } : {}),
    // Only a yes changes the week; the inputs of all others stay as they were.
    ...(setup?.jumps === true ? { jumps: true } : {}),
  };
}

function mobilityOf(raw: PlannerProfileRaw): PlannerProfile["mobility"] {
  const stored = raw.mobility_profile;
  if (stored?.wants)
    return {
      stiff_areas: [...stored.stiff_areas],
      morning_minutes: stored.morning_minutes,
      morning_weekdays:
        stored.morning_weekdays === null
          ? null
          : isoNumbers(stored.morning_weekdays),
      sessions_per_week: stored.sessions_per_week,
      sessions_minutes: stored.sessions_minutes,
      placement: stored.sessions_placement,
    };
  const answer = raw.setup.training.mobility;
  if (answer?.wants)
    return {
      stiff_areas: [...answer.stiff_areas],
      morning_minutes: answer.morning?.minutes ?? null,
      morning_weekdays: answer.morning
        ? isoDays(answer.morning.weekdays)
        : null,
      sessions_per_week: answer.sessions?.per_week ?? null,
      sessions_minutes: answer.sessions?.minutes ?? null,
      placement: answer.sessions?.placement ?? null,
    };
  // The module is chosen but not answered yet: nothing is known.
  return {
    stiff_areas: [],
    morning_minutes: null,
    morning_weekdays: null,
    sessions_per_week: null,
    sessions_minutes: null,
    placement: null,
  };
}

/**
 * The days of a rebuild that changes them (`profile_changes`) for a profile
 * with strength and running (owner, 22.12.2026): what is not named stays, and
 * total, strength days and runs must fit each other. Nothing is shared out or
 * filled up here: a gap comes back as `problem`, to ask the user.
 */
export type DayChanges =
  | { profile: PlannerProfile; problem: null }
  | { profile: null; problem: string };

export function withDayChanges(
  profile: PlannerProfile,
  changes: PlannerProfilePatch | undefined,
): DayChanges {
  const same: DayChanges = { profile, problem: null };
  if (!changes) return same;
  const both = profile.modules.strength && profile.modules.running;
  const named =
    changes.days_per_week !== undefined ||
    changes.strength_days_per_week !== undefined ||
    changes.training_days !== undefined ||
    changes.run?.runs_per_week != null;
  if (!both)
    return changes.strength_days_per_week === undefined
      ? same
      : {
          profile: null,
          problem:
            "strength_days_per_week gibt es nur mit Kraft und Laufen; sonst sind es die Tage pro Woche (days_per_week).",
        };
  if (!named) return same;
  // Stored answers with the old meaning of the days keep it until the
  // strength days are named.
  if (
    profile.days_total === undefined &&
    changes.strength_days_per_week === undefined
  )
    return same;
  const days = changes.training_days;
  const total =
    changes.days_per_week ?? profile.days_total ?? profile.days_per_week;
  const strength =
    changes.strength_days_per_week ??
    (days?.length ? days.length : null) ??
    profile.days_per_week;
  const runs = changes.run?.runs_per_week ?? profile.run?.runs_per_week ?? null;
  if (runs === null)
    return {
      profile: null,
      problem: "Wie viele Läufe pro Woche sollen es sein (run.runs_per_week)?",
    };
  if (days?.length && days.length !== strength)
    return {
      profile: null,
      problem: `${days.length} Wochentage und ${strength} Krafttage passen nicht zusammen.`,
    };
  // Weekdays stay where their number stays; else the new days are open.
  const keep = <T>(list: readonly T[] | null | undefined, n: number) =>
    list?.length === n ? [...list] : null;
  const training_days =
    days === undefined
      ? keep(profile.training_days, strength)
      : days === null
        ? null
        : isoNumbers(days);
  const run_weekdays = keep(profile.run?.run_weekdays, runs);
  const weekdays = (list: readonly IsoWeekday[] | null) =>
    (list ?? []).map((d) => WEEKDAYS[d - 1]!);
  const budget = dayBudgetOf({
    total,
    strength: true,
    running: true,
    strengthDays: weekdays(training_days),
    strengthCount: strength,
    runDays: weekdays(run_weekdays),
    runCount: runs,
  });
  if (dayBudgetBlocks(budget))
    return { profile: null, problem: budget.message_de! };
  if (budget.free)
    return {
      profile: null,
      problem: `${strength}× Kraft und ${runs}× Laufen ergeben ${budget.daysUsed} Trainingstage, nicht ${total}. Wie viele Krafttage und wie viele Läufe sollen es sein?`,
    };
  const { run_placement: _placement, ...rest } = profile;
  return {
    profile: {
      ...rest,
      run_placement: "extra",
      days_per_week: strength,
      days_total: total,
      runs_with_strength: budget.runsWithStrength,
      training_days,
      run: profile.run && { ...profile.run, runs_per_week: runs, run_weekdays },
    },
    problem: null,
  };
}

/**
 * The planner profile with the changes of a rebuild (`PlannerProfilePatch`,
 * A1 9.1): set fields replace, absent ones stay. The days go through
 * `withDayChanges`, which may refuse them with a question for the user.
 */
export function withProfilePatch(
  base: PlannerProfile,
  changes: PlannerProfilePatch | undefined,
): DayChanges {
  if (!changes) return { profile: base, problem: null };
  const days = withDayChanges(base, changes);
  if (days.problem !== null) return days;
  const set = <T extends object>(patch: T | undefined) =>
    Object.fromEntries(
      Object.entries(patch ?? {}).filter(([, value]) => value !== undefined),
    ) as Partial<T>;
  const { run, strength_days_per_week: _strength, ...rest } = set(changes);
  if (rest.training_days) rest.training_days = isoNumbers(rest.training_days);
  let profile = days.profile;
  const settled = profile !== base;
  if (settled) {
    // The days are in already, as the planner counts them.
    delete rest.days_per_week;
    delete rest.training_days;
    delete rest.run_placement;
  } else if (profile.days_total !== undefined && rest.run_placement) {
    // Runs moved after strength take no day of their own; any other
    // placement is what the named days already say.
    if (rest.run_placement === "combine") {
      const { days_total: _t, runs_with_strength: _w, ...open } = profile;
      profile = open;
    } else delete rest.run_placement;
  }
  const { runs_per_week, ...runRest } = set(run);
  return {
    profile: {
      ...profile,
      ...rest,
      run: profile.run && {
        ...profile.run,
        ...runRest,
        // A changed number of runs is in already with the days.
        ...(settled || runs_per_week === undefined ? {} : { runs_per_week }),
      },
    },
    problem: null,
  };
}

/**
 * The planner profile of the raw answers, or the required answers it lacks
 * (`days_per_week`, `session_minutes`, `primary_goal`, `environment`, with the
 * field paths of `requiredFieldsFor`). Pure; never throws on content.
 */
/** Goals only strength serves; a running-only plan never takes them (stresstest r2 B). */
const STRENGTH_ONLY_GOALS: ReadonlySet<string> = new Set([
  "muscle_gain",
  "strength",
]);

/**
 * Per exercise with a weight table whose start weight for this user lies
 * below the equipment's lightest at some repetition count: the most
 * repetitions that still reach it (M5). The figures are the proposal's own
 * (`server/onboarding/start-loads.ts`: same inputs, same exclusions). Without
 * any answer about the body (sex, age, weight, a named lift) nothing is
 * flagged: Arnold then only estimates for a default person, and the card says
 * so, so the choice of exercises stays as it was.
 */
function startLoadReachOf(
  setup: PlannerProfileRaw["setup"],
  experience: Level | null,
  known: unknown,
): Record<string, number> {
  const named = Object.keys((known ?? {}) as object).length > 0;
  const { sex, body_weight_kg: weight, age_years: age } = setup.person;
  if (sex == null && weight == null && age == null && !named) return {};
  const out: Record<string, number> = {};
  for (const exercise of STARTER_EXERCISES) {
    if (
      exercise.load_basis === "bodyweight_only" ||
      exercise.load_basis === "added"
    )
      continue;
    const reach = startLoadReach({
      exercise_id: exercise.exercise_id,
      sex: setup.person.sex ?? null,
      body_weight_kg: setup.person.body_weight_kg ?? null,
      age_years: setup.person.age_years ?? null,
      experience,
      known: (known ?? {}) as KnownLoads,
      pause: setup.training.strength_background?.pause ?? null,
    });
    if (reach < 30) out[exercise.exercise_id] = reach;
  }
  return out;
}

/** The movements every strength week trains (the planner's weekly patterns). */
const WEEK_PATTERNS: readonly (readonly string[])[] = [
  ["squat"],
  ["hinge", "hip_extension"],
  ["push_horizontal"],
  ["pull_vertical"],
  ["pull_horizontal"],
];

/** Whether the equipment at home holds an exercise for every movement. */
function homeCoversWeek(equipment: readonly Equipment[]): boolean {
  const found = new Set<string>();
  for (const { exercise_id } of exercisesFor("home", equipment)) {
    const traits = traitRowOf(exercise_id);
    if (traits && traits.hold_s === null) found.add(traits.pattern);
  }
  return WEEK_PATTERNS.every((need) => need.some((p) => found.has(p)));
}

export function plannerProfileFor(
  raw: PlannerProfileRaw,
): PlannerProfileResult {
  const { setup } = raw;
  const t = setup.training;
  const modules = modulesOf(t);
  // Stresstest 3: without strength the card asks no goal, days, minutes or
  // place. Running then plans from its own answers: the goal is running,
  // the days are the running days, a run gets the assumed run minutes and
  // runs are outdoors unless a place was named.
  const runOnly = modules.strength === false && modules.running;
  const runDays = runOnly ? explicitRunsPerWeekOf(t.run) : null;
  // Stresstest r2 (B): strength answers given before strength was
  // deselected (days, fixed days, minutes, a strength goal) stay stored but
  // never steer a running-only plan; the running days come first.
  const days =
    (runOnly ? runDays : null) ??
    t.days_per_week ??
    (t.training_days?.length ? t.training_days.length : null) ??
    raw.active_plan?.days_per_week ??
    runDays ??
    null;
  const storedGoal =
    t.primary_goal ??
    (isGoal(raw.active_plan?.goal_key) ? raw.active_plan.goal_key : null);
  const primary =
    runOnly && (storedGoal === null || STRENGTH_ONLY_GOALS.has(storedGoal))
      ? "endurance_running"
      : storedGoal;
  // Stresstest r3: minutes named for the runs count, minutes left from a
  // deselected strength do not.
  const sessionMinutes = runOnly
    ? (runOnlyMinutesOf(t) ?? RUN_MINUTES_ASSUMED_PER_RUN)
    : (t.session_minutes ?? null);
  const named =
    t.environment ??
    environmentOfPlaces(t.places ?? []) ??
    (runOnly
      ? t.run?.preferred_environment === "treadmill"
        ? "gym"
        : "outdoor"
      : null);
  // A place per day belongs to fixed strength weekdays. Answers kept from
  // earlier weekdays (the card hides the question once the days change from
  // week to week) must not decide the equipment of other days: 22.12.2026 a
  // stored "Monday and Wednesday at home" turned two of three sessions of a
  // studio user into bodyweight sessions.
  const fixedStrengthDays =
    !t.days_change_weekly && t.training_days?.length
      ? new Set<Weekday>(t.training_days)
      : null;
  const placeEntries =
    t.place_by_weekday && fixedStrengthDays
      ? Object.entries(t.place_by_weekday).filter(([day]) =>
          fixedStrengthDays.has(day as Weekday),
        )
      : [];
  // Stresstest 22: mixed places without a place per day plan what works at
  // every chosen place. Without home that is the park (bars), not a home
  // without equipment (gym and outdoor gave a plan without any pull).
  const places = t.places ?? [];
  // 22.12.2026: a studio and a home whose equipment leaves out a movement of
  // the week (no pull without a bar, bands or weights), and no place per day.
  // "What works everywhere" would drop the movement and leave the studio
  // unused, so strength is planned for the studio and the plan card says so
  // (`strength_at_gym_for_bare_home`).
  const gymForBareHome =
    named === "mixed" &&
    !placeEntries.length &&
    places.includes("gym") &&
    places.includes("home") &&
    // A setup finished before the question existed: unknown equipment is no
    // reason to plan without any while the studio is there.
    (t.equipment === undefined || !homeCoversWeek(t.equipment));
  const environment = gymForBareHome
    ? "gym"
    : named === "mixed" &&
        !placeEntries.length &&
        places.length > 0 &&
        !places.includes("home")
      ? "outdoor"
      : named;
  // Festlegungen zu 4.3 Nr. 3 (OR-59 Nr. 5): `missing` names only the four
  // required answers. Without a chosen path there is no profile either; then
  // `missing` may be empty (the setup has not decided how to plan yet).
  const missing: string[] = [];
  // Stresstest 3: mobility or a morning routine alone is no plan of its own.
  if (modules.strength === false && !modules.running)
    return { ok: false, missing: ["training.modules"] };
  if (primary === null) missing.push("training.primary_goal");
  if (days === null) missing.push("training.days_per_week");
  if (sessionMinutes === null) missing.push("training.session_minutes");
  if (environment === null) missing.push("training.environment");
  if (
    missing.length ||
    setup.path === null ||
    primary === null ||
    days === null ||
    sessionMinutes === null ||
    environment === null
  )
    return { ok: false, missing };

  const notice = raw.health_notice ?? setup.person.health_notice ?? null;
  const placeByWeekday = placeEntries.length
    ? Object.fromEntries(
        placeEntries.map(([day, place]) => [
          ISO_WEEKDAY[day as Weekday],
          place,
        ]),
      )
    : null;
  const mobilityWanted =
    raw.mobility_profile?.wants ?? t.mobility?.wants ?? false;
  const trainingDays =
    !runOnly && !t.days_change_weekly && t.training_days?.length
      ? isoDays(t.training_days)
      : null;
  const runRead = modules.running ? runOf(raw) : null;
  // Kevin 09.12.2026: `days_per_week` is the total of strength and running
  // days (`dayBudgetOf`). The split of the answers decides the planner's
  // counts: strength days, runs, and runs after strength on its day. A
  // stored run profile's number of runs counts like the setup's.
  const split: WeekDaySplit = runOnly
    ? { mode: "single", total: days }
    : weekDaySplitOf({
        ...t,
        ...(t.run && runRead && runRead.runs_per_week !== null
          ? { run: { ...t.run, runs_per_week: runRead.runs_per_week } }
          : {}),
      });
  // With changing weekdays only the numbers count, not stored run weekdays.
  const run =
    runRead && split.mode === "set"
      ? {
          ...runRead,
          runs_per_week: split.runs,
          ...(t.days_change_weekly ? { run_weekdays: null } : {}),
        }
      : runRead;
  const runDaysFixed = run?.run_weekdays;
  // Stored answers with the old meaning of the days (`readsLegacyDays`):
  // named days are more specific than an earlier "after strength" answer,
  // an explicit split treats the chosen training days as a shared pool.
  // Answers kept from a deselected running part do not count (K1).
  const runPlacement = !modules.running
    ? null
    : split.mode === "set"
      ? "extra"
      : split.mode === "open"
        ? "split"
        : t.run_placement !== "split" &&
            trainingDays?.length &&
            runDaysFixed?.length
          ? runDaysFixed.every((day) => trainingDays.includes(day))
            ? "combine"
            : "extra"
          : (t.run_placement ?? null);
  // `set`: the planner's `extra` week with the strength days as
  // `days_per_week`, the total and the runs after strength named.
  const dayFields =
    split.mode === "set"
      ? {
          days_per_week: split.strength,
          days_total: split.total,
          runs_with_strength: split.runsWithStrength,
        }
      : { days_per_week: days };
  const profile: PlannerProfile = {
    path: setup.path,
    modules: {
      strength: modules.strength !== false,
      running: modules.running,
      mobility: modules.mobility,
      morning_routine: modules.morning_routine,
      // Absent in older setups: mobility without a morning routine means
      // sessions (OnboardingModulesSchema).
      mobility_sessions:
        modules.mobility_sessions ??
        (mobilityWanted
          ? (raw.mobility_profile?.sessions_per_week ??
              (t.mobility?.wants ? t.mobility.sessions?.per_week : null) ??
              null) !== null
          : modules.mobility && !modules.morning_routine),
    },
    primary_goal: primary,
    secondary_goals: (t.secondary_goals ?? [])
      .filter((g) => g !== primary)
      .slice(0, 3),
    // OR-111: a complete training status decides before a stored level.
    strength_level: twoStageLevel(
      (experienceOf(t.strength_background) as Level | null) ??
        t.experience ??
        null,
    ),
    // One to three years: the weekly sets of the middle level (23.12.2026).
    ...(((experienceOf(t.strength_background) as Level | null) ??
      t.experience) === "intermediate"
      ? { volume_level: "intermediate" as const }
      : {}),
    strength_last_training: lastTrainingOf(t.strength_background),
    inactive_3m: inactiveOf(t.strength_background, t.run?.background),
    ...dayFields,
    training_days: trainingDays,
    days_change_weekly: t.days_change_weekly ?? null,
    session_minutes: sessionMinutes,
    run_placement: runPlacement,
    // Which of the two comes first is a question only with both.
    priority_override:
      modules.strength !== false && modules.running
        ? (t.priority_override ?? null)
        : null,
    environment,
    ...(gymForBareHome ? { strength_at_gym_for_bare_home: true as const } : {}),
    place_by_weekday: placeByWeekday,
    equipment: [...new Set(t.equipment ?? [])].sort(),
    split: t.split ?? "auto",
    focus_muscle_groups: focusOf(t),
    focus_detail: focusDetailOf(t),
    preferred_exercise_ids: [...new Set(t.preferred_exercise_ids ?? [])].sort(),
    avoided_exercise_ids: [...new Set(t.avoided_exercise_ids ?? [])].sort(),
    ...(raw.variation_seed !== undefined
      ? { variation_seed: raw.variation_seed }
      : {}),
    protect_areas: [...new Set(setup.person.protect_areas ?? [])]
      .filter((a): a is BodyArea => PLANNER_AREAS.has(a))
      .sort(),
    // F100: temporary areas lapse after 14 local days (W6-08); the safety
    // state has no source before W8-04.
    protect_areas_temp:
      raw.today_local != null
        ? activeTempAreas(
            setup.person.protect_areas_temp ?? [],
            raw.today_local,
          )
        : [],
    safety_state: "none",
    job: t.job ?? null,
    age_years: setup.person.age_years ?? null,
    start_load_reach: startLoadReachOf(
      setup,
      t.experience ?? null,
      t.known_loads,
    ),
    health_notice: notice
      ? { text_version: notice.text_version, adult_confirmed: true }
      : null,
    ...(t.machines_only ? { machines_only: true as const } : {}),
    supersets_allowed: t.supersets_allowed ?? true,
    short_rests_by_choice: t.short_rests_by_choice ?? null,
    cardio_finisher_wanted: t.cardio_finisher_wanted ?? null,
    current_cardio_minutes_week: t.current_cardio_minutes_week ?? null,
    run,
    mobility: modules.mobility ? mobilityOf(raw) : null,
  };
  return { ok: true, profile };
}

/* ------------------------------------------------------------ catalog */

const STARTER = new Map(STARTER_EXERCISES.map((e) => [e.exercise_id, e]));

/** Other everyday words for a piece of equipment ("Kurzhantel", "SZ-Stange"). */
const EQUIPMENT_WORDS: Partial<Record<Equipment, RegExp>> = {
  dumbbells: /kurzhantel|dumbbell/,
  barbell: /langhantel|sz-stange/,
  bench: /(flach|schräg)bank/,
  kettlebell: /kugelhantel/,
  dip_bars: /dip-?(station|ständer)|barren/,
  resistance_bands: /(widerstands|fitness|mini|loop)-?b[aä]nd|(^|\s)bänder/,
  box: /(^|[\s,])box($|[\s,])|plyobox/,
};

/**
 * Requirements of an own exercise from its free equipment text. Unknown
 * equipment is a requirement no home has, so the exercise is only offered
 * where everything is there (gym) instead of being guessed as bodyweight.
 */
function needsOf(exercise: ArnoldExercise): string[] {
  const text = exercise.equipment.toLowerCase();
  // OR-59 Nr. 4: only "ohne Geräte"/"ohne Ausrüstung" means no equipment;
  // a bare "ohne" ("Kurzhantel ohne Bank") does not.
  if (/körpergewicht|bodyweight|ohne (geräte?|ausrüstung)\b/.test(text))
    return [];
  const found = EQUIPMENT.filter(
    (key) =>
      text.includes(key.replace(/_/g, " ")) ||
      text.includes(EQUIPMENT_LABEL[key].toLowerCase()) ||
      EQUIPMENT_WORDS[key]?.test(text),
  );
  if (/maschine|machine/.test(text)) return [...found, "machine"];
  if (/kabel|cable/.test(text)) return [...found, "cable"];
  return found.length ? [...found] : ["unknown_equipment"];
}

/**
 * The account's exercises as the planner sees them. Catalog exercises keep
 * the catalog's group and requirements; own exercises get them from their
 * muscles and equipment text. Unclassified fields stay null (never a guess).
 */
export function catalogForPlanner(
  dataset: Pick<ArnoldDataset, "exercises">,
): PlannerExercise[] {
  return dataset.exercises
    .map((e): PlannerExercise => {
      const starter = STARTER.get(e.exercise_id);
      const primary = [
        ...(e.primary_muscles ?? starter?.primary_muscles ?? []),
      ];
      return {
        exercise_id: e.exercise_id,
        name_de: e.name_de,
        status: e.status,
        family_key: e.family_key,
        muscle_group:
          starter?.muscle_group ??
          (primary[0] ? MUSCLE_GROUP_OF[primary[0]] : e.primary_muscle),
        primary_muscles: primary,
        secondary_muscles: [
          ...(e.secondary_muscles ?? starter?.secondary_muscles ?? []),
        ],
        mechanic: e.mechanic ?? starter?.mechanic ?? null,
        kind: e.kind ?? starter?.kind ?? null,
        level: e.level ?? starter?.level ?? null,
        needs: starter ? [...starter.needs] : needsOf(e),
        default_execution_mode: e.default_execution_mode,
      };
    })
    .sort((a, b) => (a.exercise_id < b.exercise_id ? -1 : 1));
}

/* ------------------------------------------------------------ week state */

const DAY_MS = 24 * 60 * 60 * 1000;
const dayNo = (date: string) =>
  Math.round(Date.parse(`${date}T00:00:00Z`) / DAY_MS);
const dateOf = (n: number) => new Date(n * DAY_MS).toISOString().slice(0, 10);
const mondayNo = (n: number) => n - ((((n + 3) % 7) + 7) % 7);
/** Calendar days between two local dates (b − a). */
const daysBetween = (a: string, b: string) => dayNo(b) - dayNo(a);

/** The window the state field `longest_30d_min` names. */
const LONGEST_WINDOW_DAYS = 30;

export interface PlannerStateInput {
  template: WeekTemplate;
  profile: PlannerProfile;
  dataset: Pick<ArnoldDataset, "workouts" | "runs">;
  /** The dataset's time zone (Handbuch 4.6): "today" is a local day there. */
  timezone: string;
  now: Date;
  /** First local day of the plan version. */
  plan_start_local: string;
}

/**
 * The state of the week that contains today (R-F102-01: the planner knows
 * no "today" but this). Counts and gaps come only from `workout_date_local`
 * of completed workouts and the dataset's time zone, never from a UTC
 * conversion. Unknown values stay null (unknown is not 0); lighter weeks and
 * jump blocks have no record yet and stay null.
 */
export function plannerStateFor(input: PlannerStateInput): PlannerState {
  const { profile, dataset, plan_start_local } = input;
  const today = localDay(input.now.toISOString(), input.timezone);
  const todayNo = dayNo(today);
  const weekStart = mondayNo(todayNo);
  const done = dataset.workouts.filter(
    (w) => w.status === "completed" && w.workout_date_local <= today,
  );
  const since = done.filter((w) => w.workout_date_local >= plan_start_local);
  const last = (pick: (w: (typeof done)[number]) => boolean) => {
    const dates = done.filter(pick).map((w) => w.workout_date_local);
    return dates.length ? dates.sort().at(-1)! : null;
  };
  const lastStrength = last(isStrengthWorkout);
  const lastRun = last(isRunWorkout);

  const runMinutes = new Map(
    dataset.runs
      .filter((r) => r.timer_s !== null)
      .map((r) => [r.workout_id, Math.round((r.timer_s ?? 0) / 60)]),
  );
  const runsIn = (from: number, to: number) =>
    done.filter(
      (w) =>
        isRunWorkout(w) &&
        runMinutes.has(w.workout_id) &&
        dayNo(w.workout_date_local) >= from &&
        dayNo(w.workout_date_local) <= to,
    );
  const last30 = runsIn(todayNo - (LONGEST_WINDOW_DAYS - 1), todayNo);
  const lastWeek = runsIn(weekStart - 7, weekStart - 1);

  const race = profile.run?.race_date ?? null;
  const raceIn = race === null ? null : daysBetween(today, race);
  const strengthGap =
    lastStrength === null ? null : daysBetween(lastStrength, today);
  return {
    week_start_local: dateOf(weekStart),
    today_local: today,
    plan_start_date: plan_start_local,
    completed: {
      strength: since.filter(isStrengthWorkout).length,
      runs: since.filter(isRunWorkout).length,
      mobility: since.filter(isMobilityWorkout).length,
    },
    days_to_race: raceIn !== null && raceIn >= 0 ? raceIn : null,
    days_since_race: raceIn !== null && raceIn < 0 ? -raceIn : null,
    last_race_distance:
      raceIn !== null &&
      raceIn < 0 &&
      profile.run &&
      profile.run.goal !== "fitness"
        ? profile.run.goal
        : null,
    longest_30d_min: last30.length
      ? Math.max(...last30.map((w) => runMinutes.get(w.workout_id)!))
      : null,
    last_week_run_minutes: lastWeek.length
      ? lastWeek.reduce((s, w) => s + runMinutes.get(w.workout_id)!, 0)
      : null,
    strength_gap_days: strengthGap,
    run_gap_days: lastRun === null ? null : daysBetween(lastRun, today),
    // G-8: without a known block start planWeek takes the plan start.
    run_block_start_date: null,
    // OR-59 Nr. 3: no record of the block start, so the 3:1 counter is
    // unknown (null); planWeek takes null as unknown, never as week 1.
    run_build_week: null,
    weeks_since_lighter_week: null,
    days_since_lighter_week: null,
    // U-a-38: the block starts anew after a strength break over 28 days
    // (then this is week 1). Otherwise there is no record of the first leg
    // day, so the week stays unknown (null, OR-59 Nr. 3).
    leg_block_week:
      profile.modules.strength &&
      input.template.sessions.length > 0 &&
      strengthGap !== null &&
      strengthGap > REENTRY.restart_over_days
        ? 1
        : null,
    plyo_block_week: null,
    lighter_week: null,
  };
}
