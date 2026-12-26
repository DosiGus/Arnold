/**
 * The concrete week of a template (ARN-WP, W2-07; Handbuch 4.3, 4.5, 5.4 4.4,
 * 4.6, 4.8, 4.9; F13, F24, F40, F41, F44, F46, F47, F71, F96, F102, F103,
 * F109, R-F74-04, R-F102-01; E6 2.11, 2.13, G-8, G-13, G-19, G-22, U-a-38,
 * U-b-40; AB-26 to AB-29, AB-60, OR-28, OR-40).
 *
 * `planTemplate` gives the structural maximum (OR-40). `planWeek` lowers it
 * for one calendar week: the partial first week, the beginner ramp, the run
 * deload (3:1), the lighter week (strength or overload), the taper, the race
 * and the locks after it, the re-entry after a pause, the first 28 days of a
 * run beginner, the first weeks of a strength beginner and of the inactive.
 * It adds the weekly `max_hard_runs`, `max_hard_units_week`, the weekly set
 * target `T` per group (G-22) and `planned_load_au` (F82, OR-28). The shape
 * stays: every unit keeps its weekday and kind; only `L-h → L-e`, `K-h → K-l`
 * and hard cardio → easy are allowed (P25). Factors are never multiplied: per
 * quantity the strongest one of the week applies (E6 2.13, AB-29).
 *
 * The template does not carry the profile facts the week needs (race
 * distance, age, inactivity, job, last training). They come from the stored
 * profile (`StoredScaffold.profile`) as the required third argument; without
 * it planWeek throws (B-08, fail closed), as it does for a race in reach
 * without a race distance.
 *
 * Pure and deterministic: no I/O, no clock, no randomness. Dates are local
 * calendar days (`YYYY-MM-DD`), counted as day numbers; no UTC conversion.
 */
import {
  BEGINNER_FIRST_WEEKS_DAYS,
  BUILD_WEEKS,
  COMBINE_TRANSITION_MIN,
  FIRST_WEEK_COUNTS_SHARE,
  INACTIVE_NO_HARD_WEEKS,
  LAST_HEAVY_LEGS_BEFORE_RACE_DAYS,
  LEG_BLOCK_EARLY_WEEKS,
  LEG_DAY_CAP_LIGHT,
  LEG_SETS_MIN_MODIFIED_WEEK,
  LIGHT_LEG_RIR_MIN,
  LIGHT_LEG_SETS_MAX,
  LIGHTER_RIR_ADD,
  LIGHTER_SETS_FACTOR,
  MAX_HARD_RUNS_BASE_PHASE,
  PLANNER_TARGET_RIR_MAX,
  PLYO_BLOCK_WEEKS,
  POST_RACE_EASED_DAYS,
  POST_RACE_FIRST_RUN_MAX_MIN,
  POST_RACE_NO_HARD_DAYS,
  POST_RACE_VOLUME_FACTOR,
  RACE_EVE_RUN_MIN,
  RACE_LAST_DAYS_RUN_MAX_MIN,
  RAMP_SETS_PER_EXERCISE,
  RAMP_WEEKS,
  READINESS_LIGHTER_SETS_FACTOR,
  REENTRY,
  REENTRY_NO_HARD_ABOVE_DAYS,
  RIR_BONUS_NO_HISTORY,
  RIR_BONUS_NO_HISTORY_WEEKS,
  RUN_DELOAD_FACTOR,
  RUN_DELOAD_LEG_SETS_FACTOR,
  RUN_WALK_SESSIONS_PER_WEEK,
  SINGLE_RUN_GROWTH,
  SINGLE_RUN_GROWTH_MAX_ADD,
  SINGLE_RUN_GROWTH_MIN_ADD,
  STRENGTH_GAP_STAGES,
  TAPER,
  TAPER_LAST_HARD_DAYS_BEFORE,
  TAPER_LEG_SETS,
  TAPER_MIN_RUN_SHARE,
  TAPER_STRENGTH_SETS,
  TAPER_WEEK_MIN_DAYS,
  VOLUME_GROWTH_LOW_BASE_BELOW_MIN,
  VOLUME_GROWTH_LOW_BASE_MAX_ADD,
  VOLUME_GROWTH_LOW_BASE_SHARE,
  VOLUME_GROWTH_MAX,
  WEEKLY_SET_RANGES,
  roundHalfUp,
  FOCUS_GROUPS_AUTO_MAX,
  FOCUS_MARGIN_SETS,
  HARD_SHARE_HINT,
  RUN_WORK_SHARE,
} from "./constants.js";
import { CONTINUOUS_MINUTES } from "../running/catalog.js";
import { PlannerInputError } from "./template.js";
import {
  type RaceDistance,
  raceSlot,
  racePhaseOf,
  lastLongDaysBefore,
  runLengthLevelOf,
  runWalkMinutes,
} from "./template-runs.js";
import { isShinPlace } from "./template-runner.js";
import { LEG_SET_PATTERNS } from "./template-slots.js";
import { focusGroupsOf } from "./template-volume.js";
import { plannedRpeOf, strengthLoadMinutes } from "./week-load.js";
import type {
  DayPlan,
  IsoWeekday,
  LegLoadLevel,
  Level,
  Pattern,
  PlannerProfile,
  PlannerState,
  RunSlot,
  SessionSlot,
  SessionTemplate,
  SessionTimeEstimate,
  VolumeGroup,
  WeekScaffold,
  WeekTemplate,
} from "./types.js";
import { PLANNER_VERSION } from "./version.js";

type Modifier = WeekScaffold["modifiers"][number];
type DayRun = DayPlan["runs"][number];
type DayCardio = DayPlan["cardio"][number];
type DaySlot = NonNullable<DayPlan["strength"]>["slots"][number];

/** Order of `modifiers` in the output (AB-29). */
const MODIFIER_ORDER: readonly Modifier[] = [
  "partial_week",
  "ramp",
  "run_deload",
  "lighter_strength",
  "lighter_overload",
  "taper",
  "reentry_strength",
  "reentry_run",
  "post_race",
  "run_walk",
  "first_28_days",
  "inactive_start",
  "start_low_volume",
];

const LEG_GROUPS: readonly VolumeGroup[] = ["legs", "legs_front", "legs_back"];

/** Race distance classes by kilometres, as in planTemplate. */
const raceDistanceOf = (km: number | null): RaceDistance | null =>
  km === null ? null : km <= 5 ? "5k" : km <= 10 ? "10k" : "half_marathon";

/* ------------------------------------------------------------ calendar days */

/** Day number of a local date `YYYY-MM-DD` (days since 1970-01-01, proleptic Gregorian). */
function dayNumber(date: string, field: string): number {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(date);
  if (!m) throw new PlannerInputError(`${field} is not a local date`);
  const y0 = Number(m[1]);
  const mo = Number(m[2]);
  const d = Number(m[3]);
  const leap = (y0 % 4 === 0 && y0 % 100 !== 0) || y0 % 400 === 0;
  const lengths = [31, leap ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];
  if (mo < 1 || mo > 12 || d < 1 || d > lengths[mo - 1]!)
    throw new PlannerInputError(`${field} is not a local date`);
  // Days from civil (H. Hinnant), pure integer arithmetic.
  const y = mo <= 2 ? y0 - 1 : y0;
  const era = Math.floor(y / 400);
  const yoe = y - era * 400;
  const doy = Math.floor((153 * (mo + (mo > 2 ? -3 : 9)) + 2) / 5) + d - 1;
  const doe = yoe * 365 + Math.floor(yoe / 4) - Math.floor(yoe / 100) + doy;
  return era * 146097 + doe - 719468;
}

/** Local date of a day number. */
function dateOf(day: number): string {
  const z = day + 719468;
  const era = Math.floor(z / 146097);
  const doe = z - era * 146097;
  const yoe = Math.floor(
    (doe -
      Math.floor(doe / 1460) +
      Math.floor(doe / 36524) -
      Math.floor(doe / 146096)) /
      365,
  );
  const doy = doe - (365 * yoe + Math.floor(yoe / 4) - Math.floor(yoe / 100));
  const mp = Math.floor((5 * doy + 2) / 153);
  const d = doy - Math.floor((153 * mp + 2) / 5) + 1;
  const mo = mp < 10 ? mp + 3 : mp - 9;
  const y = yoe + era * 400 + (mo <= 2 ? 1 : 0);
  const pad = (n: number, w: number) => String(n).padStart(w, "0");
  return `${pad(y, 4)}-${pad(mo, 2)}-${pad(d, 2)}`;
}

/** ISO weekday of a day number (1970-01-01 was a Thursday). */
const weekdayOf = (day: number): IsoWeekday =>
  (((((day + 3) % 7) + 7) % 7) + 1) as IsoWeekday;

const mondayOf = (day: number): number => day - (weekdayOf(day) - 1);

/* ------------------------------------------------------------ standard state */

/**
 * State of the standard week (Festlegungen zu 4.3 Nr. 2): the Monday of the
 * plan start week, today the same Monday, a full week, nothing completed, all
 * locks `null`, no lighter week, no taper, no race in reach,
 * `run_build_week = 1`, `leg_block_week = 3`, the first 28 days over. The
 * plan start is set 28 days before that Monday: that is how the state says
 * "full week" and "first 28 days over", so the standard week never depends
 * on the day the plan starts.
 */
export function standardStateFor(
  template: WeekTemplate,
  plan_start_local: string,
): PlannerState {
  if (template.status !== "ok")
    throw new PlannerInputError(
      `standardStateFor needs a template with status ok, got ${template.status}`,
    );
  const monday = mondayOf(dayNumber(plan_start_local, "plan_start_local"));
  return {
    week_start_local: dateOf(monday),
    today_local: dateOf(monday),
    plan_start_date: dateOf(monday - BEGINNER_FIRST_WEEKS_DAYS),
    completed: { strength: 0, runs: 0, mobility: 0 },
    days_to_race: null,
    days_since_race: null,
    last_race_distance: null,
    longest_30d_min: null,
    last_week_run_minutes: null,
    strength_gap_days: null,
    run_gap_days: null,
    run_block_start_date: null,
    run_build_week: 1,
    weeks_since_lighter_week: null,
    days_since_lighter_week: null,
    leg_block_week: 3,
    plyo_block_week: null,
    lighter_week: null,
  };
}

/* ------------------------------------------------------------ strength gap */

/** F71 stage of a pause in days (STRENGTH_GAP_STAGES): ≤ 7 → 0 … > 180 → 5. */
function stageOfGap(days: number): number {
  if (days <= STRENGTH_GAP_STAGES.stage_1_max) return 0;
  if (days <= STRENGTH_GAP_STAGES.stage_2_max) return 1;
  if (days <= STRENGTH_GAP_STAGES.stage_3_max) return 2;
  if (days <= STRENGTH_GAP_STAGES.stage_4_max) return 3;
  if (days <= STRENGTH_GAP_STAGES.stage_6_over) return 4;
  return 5;
}

/**
 * The F71 stage active in this week (U-b-37, R-F71-02). Only a measured gap
 * the caller passes (`strength_gap_days`, from the logged history) sets a
 * stage. Kevin 05.12.2026 ("Leitplanken statt Rezept"): the setup answer on
 * the last training and the age never lower a plan; experienced is
 * experienced.
 */
function activeStage(state: PlannerState): number {
  return state.strength_gap_days !== null
    ? stageOfGap(state.strength_gap_days)
    : 0;
}

/* ------------------------------------------------------------ planWeek */

/** Estimate without detail: load minutes fall back to half the session minutes (F82). */
const NO_DETAIL: SessionTimeEstimate = {
  minutes: null,
  strength_minutes: null,
  extra_minutes: 0,
  parts: {
    warmup: 0,
    work: null,
    rest: null,
    changeover: 0,
    cardio: 0,
    mobility_after: 0,
    combine_run: 0,
  },
  unknown_items: [],
  budget_ratio: null,
  band: null,
  model_version: "",
};

type WeekNotice = NonNullable<WeekScaffold["notices"]>[number];

interface DayDraft {
  day: number;
  weekday: IsoWeekday;
  skipped: boolean;
  /** The template's session of the day (also on skipped and dropped days). */
  planned: SessionTemplate | null;
  session: SessionTemplate | null;
  leg_load: LegLoadLevel;
  runs: Array<DayRun & { slot: RunSlot | null }>;
  cardio: DayCardio[];
  mobility: string[];
  /** A unit of the template fell away (race day, X−1, taper, X+1, run-walk cap). */
  changed: boolean;
  /** Slot sets and RIR of the day's session (filled after the runs). */
  slots: DaySlot[];
}

/** Float guard when comparing fractional set sums (multiples of 0.5); no training value. */
const SUM_EPSILON = 1e-9;
/** Half a set: a fractional sum at or above `T − 0.5` rounds half up to T (G-16). */
const HALF_SET = 0.5;
const isHardRun = (r: DayRun) => r.counts_as_hard && !r.is_race;
/** The place for the shin has a leg pattern but counts no leg sets. */
const isLegSetSlot = (slot: SessionSlot) =>
  LEG_SET_PATTERNS.includes(slot.pattern) && !isShinPlace(slot);

/** Minimum minutes of a continuous run type (CONTINUOUS_MINUTES); interval types have none (0). */
function typeMinimum(runType: string, level: Level | null): number {
  if (!(runType in CONTINUOUS_MINUTES)) return 0;
  const type = runType as keyof typeof CONTINUOUS_MINUTES;
  return CONTINUOUS_MINUTES[type].span[level ?? "beginner"].min;
}

function easyOf(run: DayRun, minutes = run.minutes): DayRun {
  return {
    ...run,
    run_type: "base",
    minutes,
    counts_as_hard: false,
    long: false,
    downgraded: true,
  };
}

/** R-F46-01: the longest single run from the longest run of the last 30 days. */
function singleRunCapOf(longest: number): number {
  return Math.floor(
    Math.min(
      Math.max(
        longest * (1 + SINGLE_RUN_GROWTH),
        longest + SINGLE_RUN_GROWTH_MIN_ADD,
      ),
      longest + SINGLE_RUN_GROWTH_MAX_ADD,
    ),
  );
}

/** R-F46-03 / U32: the week's run minutes from last week's run minutes. */
function weekRunCapOf(lastWeek: number): number {
  return Math.floor(
    lastWeek < VOLUME_GROWTH_LOW_BASE_BELOW_MIN
      ? Math.min(
          lastWeek * (1 + VOLUME_GROWTH_LOW_BASE_SHARE),
          lastWeek + VOLUME_GROWTH_LOW_BASE_MAX_ADD,
        )
      : lastWeek * (1 + VOLUME_GROWTH_MAX),
  );
}

/**
 * Whole parts of `total` in proportion to `weights` (largest remainder,
 * earliest first on a tie); never above a weight.
 */
function shareOut(total: number, weights: readonly number[]): number[] {
  const sum = weights.reduce((a, b) => a + b, 0);
  if (sum <= 0) return weights.map(() => 0);
  if (total >= sum) return [...weights];
  const raw = weights.map((w) => (total * w) / sum);
  const out = raw.map((x) => Math.floor(x));
  let left = total - out.reduce((a, b) => a + b, 0);
  const order = raw
    .map((x, i) => ({ i, frac: x - Math.floor(x) }))
    .sort((a, b) => b.frac - a.frac || a.i - b.i);
  for (const { i } of order) {
    if (left <= 0) break;
    if (out[i]! < weights[i]!) {
      out[i]! += 1;
      left -= 1;
    }
  }
  return out;
}

/**
 * The concrete week (R-F13-02, R-F102-01/-02). Throws `PlannerInputError`
 * when the template is not `ok`, when the stored profile is missing, when
 * `week_start_local` is no Monday, when a date is not a local date, or when a
 * race is in reach without a known distance (fail closed; Festlegungen zu 4.3
 * Nr. 1, B-08).
 */
export function planWeek(
  template: WeekTemplate,
  state: PlannerState,
  // OR-61 Nr. 6: the type is `profile: PlannerProfile` as in types.ts; the
  // run-time check below stays for callers outside the type system (B-08).
  profile: PlannerProfile,
): WeekScaffold {
  if (template.status !== "ok")
    throw new PlannerInputError(
      `planWeek needs a template with status ok, got ${template.status}`,
    );
  // B-08 (W2-09b): without the stored profile the rules on age, inactivity,
  // job and last training would stay off, so the week fails closed.
  if ((profile as PlannerProfile | null | undefined) == null)
    throw new PlannerInputError("planWeek needs the stored profile");
  const weekStart = dayNumber(state.week_start_local, "week_start_local");
  if (weekdayOf(weekStart) !== 1)
    throw new PlannerInputError("week_start_local is not a Monday");
  const today = dayNumber(state.today_local, "today_local");
  const planStart = dayNumber(state.plan_start_date, "plan_start_date");
  const sunday = weekStart + 6;
  const days = Array.from({ length: 7 }, (_, i) => weekStart + i);

  const strengthLevel = template.levels.strength;
  const runLevel = template.levels.run;
  const runLengths =
    runLevel === null ? null : runLengthLevelOf(profile?.run, runLevel);
  const unitsOn = (weekday: number) => {
    const td = template.days[weekday - 1]!;
    return (
      (td.session_key !== null ? 1 : 0) +
      td.run_slot_ids.length +
      td.cardio_slot_ids.length
    );
  };
  const notices: WeekNotice[] = [];

  // ---------------------------------------------- week number (F102-03, G-19)
  const planStartMonday = mondayOf(planStart);
  const weeksSince = Math.round((weekStart - planStartMonday) / 7);
  let planned = 0;
  let possible = 0;
  for (let i = 0; i < 7; i++) {
    planned += unitsOn(i + 1);
    if (planStartMonday + i >= planStart) possible += unitsOn(i + 1);
  }
  const firstCounts = possible >= FIRST_WEEK_COUNTS_SHARE * planned;
  const week = Math.max(1, weeksSince + (firstCounts ? 1 : 0));
  const firstFourWeeks = week <= BEGINNER_FIRST_WEEKS_DAYS / 7;

  // ---------------------------------------------- race and taper (F47, G-13)
  const raceDist =
    state.days_to_race === null
      ? null
      : raceDistanceOf(profile.run?.race_distance_km ?? null);
  if (state.days_to_race !== null && raceDist === null)
    throw new PlannerInputError(
      "days_to_race needs the profile with a race distance",
    );
  const raceDay =
    state.days_to_race === null ? null : today + state.days_to_race;
  const raceAhead: number | null =
    raceDay !== null && raceDay >= weekStart ? raceDay : null;
  const usualRunMin = template.runs.reduce((s, r) => s + r.minutes_max, 0);
  const lowVolume = usualRunMin < TAPER.low_volume.below_min_per_week;
  const taperDays =
    raceDist === null
      ? 0
      : lowVolume
        ? TAPER.low_volume.days
        : TAPER[raceDist].days;
  // B-05 (W2-09b): the taper window is day by day, [X − days, X]. A week
  // tapers when the race lies in it or the window covers at least
  // TAPER_WEEK_MIN_DAYS of its days; the run factor acts only on window days.
  const inTaperWindow = (d: number) =>
    raceAhead !== null && d <= raceAhead && raceAhead - d <= taperDays;
  let taperFactor: number | null = null;
  if (
    raceAhead !== null &&
    raceDist !== null &&
    (raceAhead <= sunday ||
      days.filter(inTaperWindow).length >= TAPER_WEEK_MIN_DAYS)
  )
    taperFactor = lowVolume
      ? TAPER.low_volume.factor
      : raceDist === "half_marathon"
        ? raceAhead <= sunday
          ? TAPER.half_marathon.factor_last_week
          : TAPER.half_marathon.factor
        : TAPER[raceDist].factor;
  const taper = taperFactor !== null;
  const phase = taper
    ? "taper"
    : raceAhead !== null
      ? racePhaseOf(raceDist, raceAhead - sunday)
      : "none";

  // ---------------------------------------------- after the race (F103, G-8)
  // B-07 (W2-09b): a known race day before this week locks it as well.
  const postRace: { day: number; n: number; eased: number } | null =
    raceDay !== null && raceDist !== null && raceDay <= sunday
      ? {
          day: raceDay,
          n: POST_RACE_NO_HARD_DAYS[raceDist],
          eased: POST_RACE_EASED_DAYS[raceDist],
        }
      : state.days_since_race !== null
        ? {
            day: today - state.days_since_race,
            // Unknown distance: the longest lock (cautious).
            n: POST_RACE_NO_HARD_DAYS[
              state.last_race_distance ?? "half_marathon"
            ],
            eased:
              POST_RACE_EASED_DAYS[state.last_race_distance ?? "half_marathon"],
          }
        : null;
  const postRaceLocked = (d: number) =>
    postRace !== null && d > postRace.day && d <= postRace.day + postRace.n;
  const postRaceWeek = days.some(postRaceLocked);
  // The week behind the locked days is not a full one yet (R-F103-04).
  const postRaceEased =
    !postRaceWeek &&
    postRace !== null &&
    days.some((d) => d > postRace.day && d <= postRace.day + postRace.eased);

  // ---------------------------------------------- other week states
  const hasRuns = template.runs.length > 0;
  const runDeload = hasRuns && state.run_build_week === BUILD_WEEKS + 1;
  // In the taper no lighter week is offered (E6 2.13).
  const lighter = taper ? null : state.lighter_week;
  const runGap = hasRuns ? state.run_gap_days : null;
  const runWalkReentry =
    runGap !== null &&
    (runGap > REENTRY.run_walk_over_days ||
      (runGap > REENTRY.restart_over_days && runLevel === "beginner"));
  const reentryRunFactor =
    runGap === null || runWalkReentry
      ? null
      : runGap > REENTRY_NO_HARD_ABOVE_DAYS
        ? REENTRY.over_14_days_factor
        : runGap > 7
          ? REENTRY.over_7_days_factor
          : null;
  const noHardReentry = runGap !== null && runGap > REENTRY_NO_HARD_ABOVE_DAYS;
  const runWalkTemplate = template.runs.some((r) => r.run_type === "run_walk");
  const hasSessions = template.sessions.length > 0;
  const stage = hasSessions ? activeStage(state) : 0;
  // B-08 (W2-09b, G-8): without a known block start the plan start is the
  // block start (fail closed: never an open hard run for a run beginner).
  const blockStart =
    runLevel === "beginner"
      ? dayNumber(
          state.run_block_start_date ?? state.plan_start_date,
          "run_block_start_date",
        )
      : null;
  const first28 = (d: number) =>
    blockStart !== null && d < blockStart + BEGINNER_FIRST_WEEKS_DAYS;
  const inactive =
    profile.inactive_3m === true && week <= INACTIVE_NO_HARD_WEEKS;
  const beginnerAny = strengthLevel === "beginner" || runLevel === "beginner";
  const strengthBeginnerLight =
    strengthLevel === "beginner" && runLevel !== null && firstFourWeeks;
  // Stage 5 is "like a beginner" for the weeks the caller passes the gap
  // (F71); from `last_training` activeStage keeps it to weeks 1–2.
  const ramp =
    hasSessions &&
    ((strengthLevel === "beginner" && week <= RAMP_WEEKS) || stage === 5);
  const physicalEarly = profile.job === "physical" && firstFourWeeks;
  // R-F6-02: a run beginner with strength from intermediate keeps the leg
  // sets at the lower end of the range in the first 4 weeks.
  const runBeginnerLegsLow =
    runLevel === "beginner" &&
    strengthLevel !== null &&
    strengthLevel !== "beginner" &&
    firstFourWeeks;

  // ---------------------------------------------- factors (not multiplied, E6 2.13)
  const minOf = (...values: Array<number | null | false>) =>
    Math.min(1, ...values.filter((v): v is number => typeof v === "number"));
  const strengthFactor = minOf(
    lighter !== null && LIGHTER_SETS_FACTOR,
    taper && TAPER_STRENGTH_SETS,
    // F71 stage 2: sets × 0.67 (OR-53 Nr. 7: the one constant of F67/F71).
    stage === 2 && READINESS_LIGHTER_SETS_FACTOR,
  );
  const legFactor = minOf(
    runDeload && RUN_DELOAD_LEG_SETS_FACTOR,
    lighter !== null && LIGHTER_SETS_FACTOR,
    taper && TAPER_LEG_SETS,
    stage === 2 && READINESS_LIGHTER_SETS_FACTOR,
  );
  const runFactorOn = (d: number) =>
    minOf(
      runDeload && RUN_DELOAD_FACTOR,
      lighter === "overload" && RUN_DELOAD_FACTOR,
      inTaperWindow(d) && (taperFactor ?? false),
      reentryRunFactor ?? false,
      postRaceWeek && POST_RACE_VOLUME_FACTOR,
      postRaceEased && POST_RACE_VOLUME_FACTOR * (1 + VOLUME_GROWTH_MAX),
    );

  // ---------------------------------------------- max hard runs and units (F44, F83)
  let maxHardRuns = template.max_hard_runs;
  if (phase === "base")
    maxHardRuns = Math.min(maxHardRuns, MAX_HARD_RUNS_BASE_PHASE);
  if (phase === "taper" || postRaceEased)
    maxHardRuns = Math.min(maxHardRuns, 1);
  if (physicalEarly) maxHardRuns = Math.min(maxHardRuns, 1);
  if (
    lighter === "overload" ||
    inactive ||
    noHardReentry ||
    runWalkReentry ||
    runWalkTemplate ||
    first28(sunday)
  )
    maxHardRuns = 0;
  let maxHardUnits = template.max_hard_units_week;
  if (
    runDeload ||
    lighter === "strength" ||
    taper ||
    stage >= 2 ||
    (runGap !== null && runGap > 7)
  )
    maxHardUnits = Math.max(1, maxHardUnits - 1);
  if (lighter === "overload") maxHardUnits = 0;

  // ---------------------------------------------- days: loads, runs, cardio
  const nearRace = (d: number) =>
    raceDay !== null &&
    d < raceDay &&
    raceDay - d < TAPER_LAST_HARD_DAYS_BEFORE;
  const longLockedOn = (d: number) =>
    raceDay !== null &&
    raceDist !== null &&
    d < raceDay &&
    raceDay - d < lastLongDaysBefore(raceDist);
  const hardLockedOn = (d: number) =>
    maxHardRuns === 0 || first28(d) || postRaceLocked(d) || nearRace(d);
  const heavyLockedOn = (d: number) =>
    strengthBeginnerLight ||
    lighter === "overload" ||
    postRaceLocked(d) ||
    (raceDay !== null &&
      d <= raceDay &&
      raceDay - d < LAST_HEAVY_LEGS_BEFORE_RACE_DAYS);
  const cardioHardLockedOn = (d: number) =>
    inactive ||
    (beginnerAny && firstFourWeeks) ||
    lighter === "overload" ||
    noHardReentry ||
    postRaceLocked(d) ||
    (raceDay !== null &&
      d <= raceDay &&
      raceDay - d < TAPER_LAST_HARD_DAYS_BEFORE);
  // OR-65 W2-09e (e), U-a-31: the longest run of the last 30 days, else the
  // profile's longest run of the last four weeks (as the check reads it);
  // unknown or 0 → no formula.
  const longestKnown =
    state.longest_30d_min ?? profile.run?.longest_run_4w_min ?? null;
  const singleCap =
    hasRuns && longestKnown !== null && longestKnown > 0
      ? singleRunCapOf(longestKnown)
      : null;
  const reentryOrTaper = (d: number) =>
    reentryRunFactor !== null || inTaperWindow(d);
  const note = (code: WeekNotice["code"], d: number, extra = {}) =>
    notices.push({ code, data: { date_local: dateOf(d), ...extra } });

  const drafts: DayDraft[] = days.map((d, i) => {
    const td = template.days[i]!;
    const weekday = (i + 1) as IsoWeekday;
    const skipped = d < planStart || d < today;
    const planned =
      td.session_key === null
        ? null
        : (template.sessions.find((s) => s.session_key === td.session_key) ??
          null);
    if (skipped)
      return {
        day: d,
        weekday,
        skipped,
        planned,
        session: null,
        leg_load: "none",
        runs: [],
        cardio: [],
        mobility: [],
        changed: false,
        slots: [],
      };
    let legLoad = td.leg_load;
    if (legLoad === "heavy" && heavyLockedOn(d)) legLoad = "light";
    const runFactor = runFactorOn(d);

    let runs: DayDraft["runs"] = td.run_slot_ids
      .map((id) => template.runs.find((r) => r.run_slot_id === id))
      .filter((r): r is RunSlot => r !== undefined)
      .map((slot) => {
        let run: DayRun = {
          run_slot_id: slot.run_slot_id,
          run_type: slot.run_type,
          minutes: slot.minutes_max,
          counts_as_hard: slot.counts_as_hard,
          long: slot.long,
          is_race: false,
          downgraded: false,
        };
        if (runWalkReentry && slot.run_type !== "run_walk") {
          // OR-67 W2-09f: a run combined after strength has the minutes the
          // session leaves for it as its budget, so the run-walk session
          // never makes the combined session longer (was 28 min for a 20 min
          // combined run, the session over its time budget).
          const budget =
            slot.placement === "after_strength"
              ? Math.min(slot.budget_min, slot.minutes_max)
              : slot.budget_min;
          run = {
            ...run,
            run_type: "run_walk",
            // Owner 22.12.2026: the user's number of runs stays (was: at most
            // three, R-F96-02). More of them share the minutes of three.
            minutes: runWalkMinutes(
              template.runs.length > RUN_WALK_SESSIONS_PER_WEEK
                ? (runWalkMinutes(budget) * RUN_WALK_SESSIONS_PER_WEEK) /
                    template.runs.length
                : budget,
            ),
            counts_as_hard: false,
            long: false,
            downgraded: true,
          };
        }
        if (run.counts_as_hard && hardLockedOn(d)) run = easyOf(run);
        // Last 2 days before the race only easy (R-F47-04); after it easy (R-F103-03).
        // The last long run lies ten days or more before the race (R-F47-06).
        if (run.long && (longLockedOn(d) || postRaceLocked(d)))
          run = easyOf(run);
        if (!runWalkReentry && runFactor < 1) {
          // K2 / B-09 (OR-51): in the taper and the re-entry a long run that
          // the factor pushes under its minimum becomes `base`.
          if (
            run.long &&
            reentryOrTaper(d) &&
            Math.floor(run.minutes * runFactor) <
              typeMinimum(run.run_type, runLengths)
          )
            run = easyOf(run);
          // Volume factor (F46, F47, F103); never under the minimum of the run type (R-F47-03, U-a-42).
          run.minutes = Math.min(
            run.minutes,
            Math.max(
              typeMinimum(run.run_type, runLengths),
              Math.floor(run.minutes * runFactor),
            ),
          );
        }
        // B-09 (W2-09b, R-F46-01, R-F46-09): never longer than the single-run
        // cap of the last 30 days; the safety cap goes before the minimum.
        // OR-65 W2-09e (e): run-walk sessions of the re-entry too.
        // OR-71 (W3-09c): a run the cap shortens is `downgraded`, so the
        // check counts it with the week's minutes (effectiveRuns), not with
        // the stored template length.
        // Two days before the race a short easy run at most (R-F47-04).
        if (nearRace(d) && run.minutes > RACE_LAST_DAYS_RUN_MAX_MIN)
          run = easyOf(run, RACE_LAST_DAYS_RUN_MAX_MIN);
        if (singleCap !== null && !run.is_race && run.minutes > singleCap) {
          if (run.long && singleCap < typeMinimum(run.run_type, runLengths))
            run = easyOf(run);
          run = { ...run, minutes: singleCap, downgraded: true };
        }
        return { ...run, slot };
      });
    let session = planned;
    let cardio: DayCardio[] = td.cardio_slot_ids
      .map((id) => template.cardio.find((c) => c.cardio_slot_id === id))
      .filter((c): c is NonNullable<typeof c> => c !== undefined)
      .map((c): DayCardio => {
        const down = c.intensity === "hard" && cardioHardLockedOn(d);
        return {
          cardio_slot_id: c.cardio_slot_id,
          minutes: c.minutes,
          intensity: down ? "easy" : c.intensity,
          modality: c.modality,
          downgraded: down,
        };
      });
    let mobility = [...td.mobility_slot_ids];
    let changed = false;

    if (raceDay === d && raceDist !== null) {
      // B-01 (W2-09b, G-13, R-F103-01, O1): the race day holds the race only.
      if (session !== null || cardio.length > 0 || mobility.length > 0) {
        note("race_day_units_dropped", d);
        changed = true;
      }
      session = null;
      cardio = [];
      mobility = [];
      const race = raceSlot(raceDist, runLevel ?? "beginner", weekday);
      runs = [
        {
          run_slot_id: race.run_slot_id,
          run_type: race.run_type,
          minutes: race.minutes_max,
          counts_as_hard: race.counts_as_hard,
          long: false,
          is_race: true,
          downgraded: false,
          slot: null,
        },
      ];
    } else if (raceDay !== null && d === raceDay - 1) {
      // B-03 / K1 (W2-09b, R-F103-02, OR-51): X−1 rest or 15–20 min easy,
      // no strength and no cardio; the short run is the named exception to
      // the minimum duration (U-a-33).
      if (session !== null || cardio.length > 0) {
        note("race_eve_strength_dropped", d);
        changed = true;
      }
      session = null;
      cardio = [];
      if (runs.length > 1) changed = true;
      runs = runs.slice(0, 1).map((r) => ({
        ...easyOf(
          r,
          Math.min(
            RACE_EVE_RUN_MIN[1],
            Math.max(RACE_EVE_RUN_MIN[0], r.minutes),
          ),
        ),
        slot: r.slot,
      }));
    } else if (postRace !== null && d === postRace.day + 1 && runs.length > 0) {
      // B-06 (W2-09b, R-F103-03): the first run comes at X+2 at the earliest.
      // W2-09c (OR-54 Nr. 3): a run combined after strength falls away too,
      // said as the combined run without its day (K3 code).
      if (runs.some((r) => r.slot?.placement !== "after_strength"))
        note("post_race_run_dropped", d);
      if (runs.some((r) => r.slot?.placement === "after_strength"))
        note("run_dropped_no_light_day", d, { reason: "post_race_day_after" });
      runs = [];
      changed = true;
    }
    return {
      day: d,
      weekday,
      skipped,
      planned,
      session,
      leg_load: session === null ? "none" : legLoad,
      runs,
      cardio,
      mobility,
      changed,
      slots: [],
    };
  });
  const live = drafts.filter((x) => !x.skipped);

  // First run after the race: easy, at most 30 min (R-F103-03).
  if (postRace !== null) {
    // Only while the recovery lasts: later no run is the first one after it.
    const first = live.find((x) => postRaceLocked(x.day) && x.runs.length > 0);
    if (first)
      first.runs = first.runs.map((r) =>
        r.minutes > POST_RACE_FIRST_RUN_MAX_MIN || r.counts_as_hard || r.long
          ? {
              ...easyOf(r, Math.min(r.minutes, POST_RACE_FIRST_RUN_MAX_MIN)),
              slot: r.slot,
            }
          : r,
      );
  }

  // B-09 (W2-09b, R-F46-03): the week's run minutes from last week's. A
  // return after the deload (build week 1) is no increase.
  if (
    hasRuns &&
    !runWalkReentry &&
    state.last_week_run_minutes !== null &&
    state.run_build_week !== 1
  ) {
    const cap = weekRunCapOf(state.last_week_run_minutes);
    const plain = live.flatMap((x) => x.runs.filter((r) => !r.is_race));
    const total = plain.reduce((s, r) => s + r.minutes, 0);
    if (total > cap && total > 0) {
      const f = cap / total;
      const easyMin = typeMinimum("base", runLengths);
      for (const r of plain) {
        const scaled = Math.floor(r.minutes * f);
        const min = typeMinimum(r.run_type, runLengths);
        // Click test 23.12.2026: a run with intervals has no minimum and
        // was cut to a few minutes, while the long run kept its own and so
        // all of its length. After a week with little running both are an
        // easy run of a usual length instead (as in taper and re-entry).
        if ((min === 0 || r.long) && scaled < Math.max(min, easyMin))
          Object.assign(
            r,
            easyOf(r, Math.min(r.minutes, Math.max(easyMin, scaled))),
          );
        else r.minutes = Math.min(r.minutes, Math.max(min, scaled));
      }
      const after = plain.reduce((s, r) => s + r.minutes, 0);
      if (after > cap)
        notices.push({
          code: "runs_over_week_limit",
          data: { reason: "last_week", cap, minutes: after },
        });
    }
  }

  // K2 (W2-09b, OR-51): if the taper misses its factor with the runs at their
  // minimum, one easy run falls away while the runs stay at 80 % or more of
  // the usual ones (race counted); otherwise a notice.
  if (taper && taperFactor !== null) {
    const windowDays = live.filter((x) => inTaperWindow(x.day));
    const usual = windowDays.reduce(
      (s, x) =>
        s +
        template.days[x.weekday - 1]!.run_slot_ids.reduce(
          (a, id) =>
            a +
            (template.runs.find((r) => r.run_slot_id === id)?.minutes_max ?? 0),
          0,
        ),
      0,
    );
    const target = roundHalfUp(usual * taperFactor);
    const minutesNow = () =>
      windowDays.reduce(
        (s, x) =>
          s +
          x.runs.filter((r) => !r.is_race).reduce((a, r) => a + r.minutes, 0),
        0,
      );
    if (minutesNow() > target) {
      const runCount = live.reduce((s, x) => s + x.runs.length, 0);
      const keepAtLeast = Math.ceil(TAPER_MIN_RUN_SHARE * template.runs.length);
      const easy = windowDays
        .flatMap((x) =>
          x.runs
            .map((r, k) => ({ x, k, r }))
            .filter(
              ({ r, x: y }) =>
                !r.is_race &&
                !r.counts_as_hard &&
                !(raceDay !== null && y.day === raceDay - 1),
            ),
        )
        .sort((a, b) => b.r.minutes - a.r.minutes || a.x.day - b.x.day);
      const pick = easy[0];
      if (pick && runCount - 1 >= keepAtLeast) {
        pick.x.runs.splice(pick.k, 1);
        pick.x.changed = true;
        note("taper_run_dropped", pick.x.day);
      }
      if (minutesNow() > target)
        notices.push({
          code: "runs_over_week_limit",
          data: { reason: "taper", target, minutes: minutesNow() },
        });
    }
  }

  // B-04 (W2-09b, R-F40-03): with running priority one strength unit per
  // taper week, the earliest one before the race; X−1 and the race day are
  // already free (B-01, B-03), so it lies at least 2 days before. W2-09c
  // (OR-54 Nr. 6): units after the race are no taper and stay.
  if (taper && template.priority === "running") {
    const withSession = live.filter(
      (x) => x.session !== null && (raceDay === null || x.day < raceDay),
    );
    const keep = withSession[0] ?? null;
    for (const x of withSession) {
      if (x === keep) continue;
      x.session = null;
      x.leg_load = "none";
      x.changed = true;
      note("taper_strength_dropped", x.day);
    }
  }

  // OR-67 W2-09f (j), R-F45-02, OR-64 Nr. 1: in the race week the 80/20 rule
  // counts the training runs only (the race in neither part, finishers and
  // cardio as the check counts them). While a hard training run puts the
  // hard share above the hint, the one nearest the race becomes easy (same
  // minutes); the week says so on its day.
  if (live.some((x) => x.runs.some((r) => r.is_race))) {
    const hardShare = () => {
      let total = 0;
      let hard = 0;
      for (const x of live) {
        for (const r of x.runs) {
          if (r.is_race) continue;
          total += r.minutes;
          if (isHardRun(r))
            hard +=
              r.minutes *
              ((RUN_WORK_SHARE as Partial<Record<string, number>>)[
                r.run_type
              ] ?? 1);
        }
        for (const c of x.cardio) {
          total += c.minutes;
          if (c.intensity === "hard") hard += c.minutes;
        }
        total += x.session?.cardio_finisher_min ?? 0;
      }
      return total > 0 ? hard / total : 0;
    };
    const race = live.find((x) => x.runs.some((r) => r.is_race))!.day;
    while (hardShare() > HARD_SHARE_HINT) {
      const pick = live
        .flatMap((x) => x.runs.map((r, k) => ({ x, k, r })))
        .filter(({ r }) => isHardRun(r))
        .sort(
          (a, b) =>
            Math.abs(race - a.x.day) - Math.abs(race - b.x.day) ||
            b.x.day - a.x.day,
        )[0];
      if (pick === undefined) break;
      pick.x.runs[pick.k] = { ...easyOf(pick.r), slot: pick.r.slot };
      pick.x.changed = true;
      note("downgraded_for_spacing", pick.x.day, { step: "race_week" });
    }
  }

  // ---------------------------------------------- strength slots (F24, F35, F41, F71)
  const rirAddWeek =
    (lighter !== null ? LIGHTER_RIR_ADD : 0) +
    (week <= RIR_BONUS_NO_HISTORY_WEEKS ? RIR_BONUS_NO_HISTORY : 0) +
    (stage >= 4 ? RIR_BONUS_NO_HISTORY : 0);
  const plyoPause =
    state.plyo_block_week !== null && state.plyo_block_week > PLYO_BLOCK_WEEKS;
  const earlyLegBlock =
    strengthLevel === "beginner" ||
    (state.leg_block_week !== null &&
      state.leg_block_week <= LEG_BLOCK_EARLY_WEEKS);

  // Upper groups (B-02, B-11, B-16; R-F24-01, F71 stages 3–5, R-F7-02): the
  // ramp gives 2 sets per exercise (the slots), and the week's T follows them
  // and may fall below range_min (OR-61 Nr. 3, notice ramp_below_range; the
  // rule value in `lowered` keeps the lower bound as its floor); stage 3, stage 4
  // and the physical job lower T to the lower bound (stage 4: the beginner
  // start, stage 5 in the ramp: the beginner minimum) and the slots of a
  // group by the same share. A focus group keeps its distance to the median
  // of the other groups (U-a-10), so the focus stays visible.
  const beginnerRow = WEEKLY_SET_RANGES[profile.primary_goal].beginner;
  const upperGroups = (
    Object.entries(template.weekly_sets) as Array<
      [VolumeGroup, NonNullable<WeekTemplate["weekly_sets"][VolumeGroup]>]
    >
  ).filter(([g]) => !LEG_GROUPS.includes(g));
  const lowWeek = !ramp && (stage === 3 || stage === 4 || physicalEarly);
  const floorOf = (entry: { target: number; range_min: number }) =>
    Math.min(
      entry.target,
      ramp
        ? stage === 5
          ? Math.min(entry.range_min, beginnerRow.min)
          : entry.range_min
        : stage === 4
          ? beginnerRow.start
          : entry.range_min,
    );
  const focus = new Set<VolumeGroup>(
    (profile.focus_muscle_groups ?? []) as VolumeGroup[],
  );
  const PATTERN_GROUP: Partial<Record<Pattern, VolumeGroup>> = {
    push_horizontal: "chest",
    pull_horizontal: "back",
    pull_vertical: "back",
    push_vertical: "shoulders",
    core: "core",
    calves: "calves",
  };
  // W2-09c (OR-54 Nr. 1, OR-53 Nr. 1): with the credits the template keeps
  // per slot (group_credits, F22) the week counts a group as the template
  // does, isolation_upper included; a template without them keeps the
  // pattern map (older stored versions).
  const counted = template.sessions.every((s) =>
    s.slots.every((x) => x.group_credits !== undefined),
  );
  const creditOf = (slot: SessionSlot, g: VolumeGroup): number =>
    counted
      ? (slot.group_credits![g] ?? 0)
      : PATTERN_GROUP[slot.pattern] === g
        ? 1
        : 0;
  /**
   * Fractional sets of a group over days: `planned` the template's session
   * with its sets (skipped and dropped days too), `kept` the week's session
   * with the template's sets, `week` the week's session with its slots.
   */
  const groupSum = (
    xs: readonly DayDraft[],
    g: VolumeGroup,
    mode: "planned" | "kept" | "week",
  ) =>
    xs.reduce((sum, x) => {
      const session = mode === "planned" ? x.planned : x.session;
      if (session === null) return sum;
      return (
        sum +
        session.slots.reduce(
          (a, slot, i) =>
            a +
            creditOf(slot, g) *
              (mode === "week" ? x.slots[i]!.sets_target : slot.sets_target),
          0,
        )
      );
    }, 0);
  // Ramp (R-F24-01): the rule value follows the 2 sets per exercise of the
  // slots of its patterns, floored at the lower bound and never above the
  // template. The week's T below follows the slots themselves (OR-61 Nr. 3):
  // with 2 sets per exercise it may lie below range_min.
  const rampShareOf = (g: VolumeGroup): number => {
    let before = 0;
    let after = 0;
    for (const session of template.sessions)
      for (const slot of session.slots) {
        if (counted) {
          const c = creditOf(slot, g);
          before += c * slot.sets_target;
          after += c * Math.min(slot.sets_target, RAMP_SETS_PER_EXERCISE);
          continue;
        }
        if (isLegSetSlot(slot) || slot.pattern === "plyo") continue;
        const own = PATTERN_GROUP[slot.pattern];
        if (own !== undefined && own !== g && template.weekly_sets[own])
          continue;
        before += slot.sets_target;
        after += Math.min(slot.sets_target, RAMP_SETS_PER_EXERCISE);
      }
    return before > 0 ? after / before : 1;
  };
  const lowered: Partial<Record<VolumeGroup, number>> = {};
  if (ramp) {
    for (const [g, e] of upperGroups)
      lowered[g] = Math.min(
        e.target,
        Math.max(floorOf(e), roundHalfUp(e.target * rampShareOf(g))),
      );
  } else if (lowWeek) {
    const median = (xs: number[]) => {
      const v = [...xs].sort((a, b) => a - b);
      const m = Math.floor(v.length / 2);
      return v.length === 0
        ? 0
        : v.length % 2 === 1
          ? v[m]!
          : (v[m - 1]! + v[m]!) / 2;
    };
    const plain = upperGroups.filter(([g]) => !focus.has(g));
    for (const [g, e] of plain) lowered[g] = floorOf(e);
    const before = median(plain.map(([, e]) => e.target));
    const after = median(plain.map(([g]) => lowered[g]!));
    for (const [g, e] of upperGroups)
      if (focus.has(g))
        lowered[g] = Math.min(
          e.target,
          Math.max(floorOf(e), roundHalfUp(after + (e.target - before))),
        );
  }
  const groupShare = (g: VolumeGroup) => {
    const e = template.weekly_sets[g];
    return e && e.target > 0 && lowered[g] !== undefined
      ? lowered[g]! / e.target
      : 1;
  };
  const upperOld = upperGroups.reduce((s, [, e]) => s + e.target, 0);
  const upperNew = upperGroups.reduce(
    (s, [g, e]) => s + (lowered[g] ?? e.target),
    0,
  );
  const overallShare = upperOld > 0 ? upperNew / upperOld : 1;
  // A slot comes down with the upper group it credits most (isolation_upper
  // with its group, F71/B-16); a slot without one with the overall share.
  const slotShare = (slot: SessionSlot) => {
    let g: VolumeGroup | undefined = PATTERN_GROUP[slot.pattern];
    if (counted) {
      g = undefined;
      let best = 0;
      for (const [group] of upperGroups) {
        const c = creditOf(slot, group);
        if (c > best) {
          best = c;
          g = group;
        }
      }
    }
    return g !== undefined && template.weekly_sets[g] !== undefined
      ? groupShare(g)
      : overallShare;
  };

  // Legs (B-12, U-a-7, R-F6-02): the week's leg target as E6 2.13, then
  // shared over the days in proportion to the template and over the leg
  // slots of each day, so leg_sets_week is the sum of the slots.
  const legEntries = (
    Object.entries(template.weekly_sets) as Array<
      [VolumeGroup, NonNullable<WeekTemplate["weekly_sets"][VolumeGroup]>]
    >
  ).filter(([g]) => LEG_GROUPS.includes(g));
  const legRangeMin = legEntries.reduce((s, [, e]) => s + e.range_min, 0);
  const legsLow = lowWeek || runBeginnerLegsLow;

  const setsOf = (x: DayDraft): DaySlot[] =>
    (x.session?.slots ?? []).map((slot: SessionSlot) => {
      let sets = slot.sets_target;
      const legSet = isLegSetSlot(slot);
      if (slot.pattern === "plyo") {
        if (legFactor < 1) sets = Math.max(1, roundHalfUp(sets * legFactor));
        if (ramp) sets = Math.min(sets, RAMP_SETS_PER_EXERCISE);
        if (plyoPause) sets = 0;
      } else if (legSet) {
        if (ramp) sets = Math.min(sets, RAMP_SETS_PER_EXERCISE);
      } else {
        if (ramp) sets = Math.min(sets, RAMP_SETS_PER_EXERCISE);
        const f = Math.min(strengthFactor, lowWeek ? slotShare(slot) : 1);
        if (f < 1)
          sets = Math.min(sets, Math.max(1, roundHalfUp(slot.sets_target * f)));
      }
      return {
        slot_id: slot.slot_id,
        sets_target: sets,
        target_rir: slot.target_rir,
        rest_s: slot.rest_s,
        target_seconds: slot.target_seconds,
        set_scheme: slot.set_scheme,
      };
    });
  for (const x of live) x.slots = setsOf(x);

  // W2-09c (OR-54 Nr. 1): where the rule lowers a group's T (F71, B-16,
  // lighter week, taper), the slots meet it, scaled to the units the week
  // keeps. After the even share, set by set: above the value the upper slot
  // of the group with the most sets gives one (ties: the day with more of the
  // group), below it the slot with the fewest sets gets one back (never above
  // the template). Never below 1 set, never a leg slot or a slot of another
  // focus group; the ramp keeps its 2 sets per exercise (R-F24-01).
  const ruleTarget = (entry: { target: number }, g: VolumeGroup): number => {
    let t = lowered[g] ?? entry.target;
    if (strengthFactor < 1 && t > 0)
      t = Math.min(t, Math.max(1, roundHalfUp(entry.target * strengthFactor)));
    return t;
  };
  const pickSlot = (g: VolumeGroup, down: boolean) => {
    let best: { x: DayDraft; i: number; key: number[] } | null = null;
    for (const x of live) {
      if (x.session === null) continue;
      x.session.slots.forEach((slot, i) => {
        if (isLegSetSlot(slot) || slot.pattern === "plyo") return;
        const n = x.slots[i]!.sets_target;
        if (creditOf(slot, g) < 1) return;
        if (down ? n <= 1 : n >= slot.sets_target) return;
        if ([...focus].some((f) => f !== g && creditOf(slot, f) >= 1)) return;
        const day = groupSum([x], g, "week");
        const key = down ? [n, day] : [-n, -day];
        if (
          best === null ||
          key[0]! > best.key[0]! ||
          (key[0] === best.key[0] && key[1]! >= best.key[1]!)
        )
          best = { x, i, key };
      });
    }
    return best as { x: DayDraft; i: number; key: number[] } | null;
  };
  if (counted && !ramp)
    for (const [g, e] of upperGroups) {
      const rule = ruleTarget(e, g);
      const all = groupSum(drafts, g, "planned");
      if (rule >= e.target || all <= 0) continue;
      const goal = (rule * groupSum(live, g, "kept")) / all;
      const step = (down: boolean): boolean => {
        const hit = pickSlot(g, down);
        if (hit === null) return false;
        const c = creditOf(hit.x.session!.slots[hit.i]!, g);
        const now = groupSum(live, g, "week");
        // Down while the group stays at or above the value (rounded half up);
        // up only while that brings it closer.
        if (down ? now - c < goal - HALF_SET : now >= goal - HALF_SET)
          return false;
        if (!down && Math.abs(now + c - goal) >= Math.abs(now - goal))
          return false;
        const n = hit.x.slots[hit.i]!.sets_target;
        hit.x.slots[hit.i] = {
          ...hit.x.slots[hit.i]!,
          sets_target: n + (down ? -1 : 1),
        };
        return true;
      };
      while (step(true));
      while (step(false));
    }

  const legIdxOf = (s: SessionTemplate | null) =>
    (s?.slots ?? [])
      .map((slot, i) => (isLegSetSlot(slot) ? i : -1))
      .filter((i) => i >= 0);
  const legSetsOfDraft = (x: DayDraft) =>
    legIdxOf(x.session).reduce((s, i) => s + x.slots[i]!.sets_target, 0);
  const tplLegs = template.leg_sets_per_week;
  if (tplLegs !== null) {
    let target = tplLegs;
    if (legFactor < 1)
      target = Math.min(
        target,
        Math.max(roundHalfUp(tplLegs * legFactor), LEG_SETS_MIN_MODIFIED_WEEK),
      );
    if (legsLow && legRangeMin > 0) target = Math.min(target, legRangeMin);
    // Shares over all strength days of the template: a skipped day takes
    // its share with it; the share of a day the week dropped (race, X−1,
    // taper) goes to the remaining days, never above their own sets.
    const weights = drafts.map((x) =>
      legIdxOf(x.planned).reduce(
        (s, i) => s + x.planned!.slots[i]!.sets_target,
        0,
      ),
    );
    const shares = shareOut(target, weights);
    const liveTarget = drafts.reduce(
      (s, x, k) => (x.skipped ? s : s + shares[k]!),
      0,
    );
    const liveShares = shareOut(
      liveTarget,
      drafts.map((x) =>
        x.skipped || x.session === null ? 0 : legSetsOfDraft(x),
      ),
    );
    drafts.forEach((x, k) => {
      if (x.skipped || x.session === null) return;
      lowerLegSets(x.session.slots, x.slots, liveShares[k]!);
    });
  }

  // RIR (F35, F41, F71, U-b-37) and the heavy → light cap.
  let firstSession = true;
  const rirOf = (x: DayDraft, legBeforeHard: boolean) => {
    const extraRir = rirAddWeek + (stage === 1 && firstSession ? 1 : 0);
    const downgradedToLight =
      x.planned !== null &&
      x.planned.leg_load === "heavy" &&
      x.leg_load !== "heavy";
    x.slots = x.slots.map((s, i) => {
      const slot = x.session!.slots[i]!;
      const leg = isLegSetSlot(slot) || slot.pattern === "plyo";
      let rir = slot.target_rir;
      if (rir !== null) {
        rir += extraRir + (leg && legBeforeHard ? 1 : 0);
        if (stage === 3) rir = Math.max(rir, 3);
        if (leg && downgradedToLight) rir = Math.max(rir, LIGHT_LEG_RIR_MIN);
        rir = Math.min(rir, PLANNER_TARGET_RIR_MAX);
      }
      return { ...s, target_rir: rir };
    });
    if (downgradedToLight) capLegSets(x.session!.slots, x.slots);
  };
  for (const x of live) {
    if (x.session === null) continue;
    rirOf(x, false);
    firstSession = false;
  }

  // B-12 (W2-09b, F27): the leg load follows the sets and RIR of the slots,
  // only downwards: ≤ 5 leg sets with every leg RIR ≥ 3 and no jumps is light,
  // no leg work is none.
  const recount = (x: DayDraft) => {
    if (x.session === null) return;
    // Only where the week changed sets or RIR; the standard week stays the
    // template (Festlegungen zu 4.3 Nr. 2, OR-40).
    const same = x.session.slots.every(
      (slot, i) =>
        slot.sets_target === x.slots[i]!.sets_target &&
        slot.target_rir === x.slots[i]!.target_rir,
    );
    if (same) return;
    const legs = legSetsOfDraft(x);
    const slots = x.session.slots;
    const jumps = x.slots.some(
      (s, i) => slots[i]!.pattern === "plyo" && s.sets_target > 0,
    );
    const legRirOk = legIdxOf(x.session).every(
      (i) =>
        x.slots[i]!.sets_target === 0 ||
        (x.slots[i]!.target_rir !== null &&
          x.slots[i]!.target_rir! >= LIGHT_LEG_RIR_MIN),
    );
    if (legs === 0 && !jumps) x.leg_load = "none";
    else if (
      x.leg_load === "heavy" &&
      legs <= LIGHT_LEG_SETS_MAX &&
      legRirOk &&
      !jumps
    )
      x.leg_load = "light";
  };
  for (const x of live) recount(x);

  // ---------------------------------------------- weekly limits (F44, F83, AB-60)
  const hardRunRefs = () =>
    live.flatMap((x) =>
      x.runs.flatMap((r, k) => (isHardRun(r) ? [{ x, k }] : [])),
    );
  for (const { x, k } of hardRunRefs().slice(maxHardRuns)) {
    const r = x.runs[k]!;
    x.runs[k] = { ...easyOf(r), slot: r.slot };
  }
  const hardCardioRefs = () =>
    live.flatMap((x) =>
      x.cardio
        .map((c, k) => ({ x, k, c }))
        .filter(({ c }) => c.intensity === "hard"),
    );
  const heavyRefs = () =>
    live.filter((x) => x.session !== null && x.leg_load === "heavy");
  const hardUnits = () =>
    hardRunRefs().length + hardCardioRefs().length + heavyRefs().length;
  const runsFirst = template.priority !== "running";
  while (hardUnits() > maxHardUnits) {
    const cardio = hardCardioRefs().at(-1);
    if (cardio !== undefined) {
      cardio.x.cardio[cardio.k] = {
        ...cardio.c,
        intensity: "easy",
        downgraded: true,
      };
      continue;
    }
    const run = hardRunRefs().at(-1);
    const heavy = heavyRefs().at(-1);
    if (run !== undefined && (runsFirst || heavy === undefined)) {
      const r = run.x.runs[run.k]!;
      run.x.runs[run.k] = { ...easyOf(r), slot: r.slot };
    } else if (heavy !== undefined) {
      heavy.leg_load = "light";
      // A K-h day lowered here keeps the light caps (R-F6-03, F83).
      heavy.slots = heavy.slots.map((s, i) => {
        const slot = heavy.session!.slots[i]!;
        const leg = isLegSetSlot(slot) || slot.pattern === "plyo";
        return leg && s.target_rir !== null
          ? { ...s, target_rir: Math.max(s.target_rir, LIGHT_LEG_RIR_MIN) }
          : s;
      });
      capLegSets(heavy.session!.slots, heavy.slots);
      recount(heavy);
    } else break;
  }
  // F50: a heavy leg day in the early leg block two days before a hard run: leg RIR +1.
  const hardRunOn = (d: number) =>
    live.some((x) => x.day === d && x.runs.some(isHardRun));
  for (const x of live) {
    if (x.session === null || x.leg_load !== "heavy") continue;
    if (!(earlyLegBlock && hardRunOn(x.day + 2))) continue;
    x.slots = x.slots.map((s, i) => {
      const slot = x.session!.slots[i]!;
      const leg = isLegSetSlot(slot) || slot.pattern === "plyo";
      return leg && s.target_rir !== null
        ? {
            ...s,
            target_rir: Math.min(s.target_rir + 1, PLANNER_TARGET_RIR_MAX),
          }
        : s;
    });
  }

  // W2-09c (OR-54 Nr. 3): the combined run is the day's after-strength run;
  // where the week shortened (taper, deload) or dropped it (X+1, K2), the
  // strength unit says so and its planned minutes follow.
  const strengthOf = (
    x: DayDraft,
    session: SessionTemplate,
  ): NonNullable<DayPlan["strength"]> => {
    const base = {
      session_key: session.session_key,
      slots: x.slots,
      planned_min: session.planned_min,
    };
    if (session.combine_run_min === null) return base;
    const run = x.runs.find((r) => r.slot?.placement === "after_strength");
    const now = run?.minutes ?? null;
    if (now === session.combine_run_min) return base;
    const before = session.combine_run_min + COMBINE_TRANSITION_MIN;
    const after = now === null ? 0 : now + COMBINE_TRANSITION_MIN;
    return {
      ...base,
      planned_min:
        session.planned_min === null
          ? null
          : Math.max(0, session.planned_min - before + after),
      combine_run_min: now,
    };
  };
  const dayPlans: DayPlan[] = drafts.map((x, i) => {
    const td = template.days[i]!;
    let kind = td.kind;
    if (!x.skipped && (x.changed || x.runs.some((r) => r.is_race))) {
      const s = x.session !== null;
      const r = x.runs.length > 0;
      kind =
        s && r
          ? "strength_run"
          : s
            ? "strength"
            : r
              ? "run"
              : x.cardio.length > 0
                ? "cardio"
                : x.mobility.length > 0
                  ? "mobility_only"
                  : "rest";
    }
    return {
      date_local: dateOf(x.day),
      weekday: x.weekday,
      kind,
      leg_load: x.skipped ? "none" : x.leg_load,
      strength: x.session === null ? null : strengthOf(x, x.session),
      runs: x.runs.map(({ slot: _slot, ...r }) => r),
      cardio: x.cardio,
      mobility_slot_ids: x.skipped ? [] : x.mobility,
      skipped: x.skipped,
    };
  });

  // OR-65 W2-09e (k), U-a-10: a lowered week (re-entry, deload, ramp,
  // lighter week) keeps the focus distance. While a focus group lies below
  // the median of the other groups plus its margin, its slots get a set back
  // (never above the template, never a leg slot); where that is not enough,
  // the week says so (`focus_margin_unreachable`).
  if (counted) {
    const names = [...new Set(profile.focus_muscle_groups ?? [])];
    const legSplit = template.weekly_sets.legs_front !== undefined;
    const tracked = Object.keys(template.weekly_sets) as VolumeGroup[];
    const focusWeek = new Set(
      names
        .flatMap((n) => focusGroupsOf(n, legSplit) ?? [])
        .filter((g) => tracked.includes(g)),
    );
    const others = tracked.filter((g) => !focusWeek.has(g));
    // The halved bonus of more than two focus groups is at least 1 (U-a-10).
    const margin = names.length > FOCUS_GROUPS_AUTO_MAX ? 1 : FOCUS_MARGIN_SETS;
    const medianNow = () => {
      const v = others
        .map((g) => groupSum(live, g, "week"))
        .sort((a, b) => a - b);
      const m = Math.floor(v.length / 2);
      return v.length % 2 === 1 ? v[m]! : (v[m - 1]! + v[m]!) / 2;
    };
    const lowered = (g: VolumeGroup) =>
      groupSum(live, g, "week") < groupSum(live, g, "kept") - SUM_EPSILON;
    const weekLowered = tracked.some(lowered);
    if (others.length > 0 && weekLowered)
      for (const g of [...focusWeek].sort()) {
        const short = () =>
          groupSum(live, g, "week") < medianNow() + margin - SUM_EPSILON;
        while (short()) {
          const hit = pickSlot(g, false);
          if (hit === null) break;
          hit.x.slots[hit.i] = {
            ...hit.x.slots[hit.i]!,
            sets_target: hit.x.slots[hit.i]!.sets_target + 1,
          };
        }
        if (short())
          notices.push({
            code: "focus_margin_unreachable",
            data: {
              group: g,
              sets: roundHalfUp(groupSum(live, g, "week")),
              median: medianNow(),
              margin,
            },
          });
      }
  }

  // ---------------------------------------------- weekly T (G-22, U-a-7)
  // W2-09c (OR-54 Nr. 1): with the credits T is what the week's slots give
  // (fractional count, as the template sets it, U-b-7), so dropped units
  // (race day, X−1, B-04 taper, skipped days) and the lowered slots (ramp,
  // F71, lighter week, taper) carry T with them and the own plan never
  // leaves its tolerance. Unchanged slots keep the template's T.
  const weekly: WeekScaffold["weekly_sets_target"] = {};
  for (const [group, entry] of upperGroups) {
    let t = ruleTarget(entry, group);
    if (counted) {
      const now = groupSum(live, group, "week");
      const before = groupSum(drafts, group, "planned");
      t =
        Math.abs(now - before) < SUM_EPSILON ? entry.target : roundHalfUp(now);
    }
    weekly[group] = t;
    // OR-61 Nr. 3 (R-F24-01): 2 sets per exercise may leave T below the
    // lower bound; the week says so instead of the check reading a shortfall.
    if (ramp && t < entry.range_min)
      notices.push({
        code: "ramp_below_range",
        data: { group, sets: t, range_min: entry.range_min },
      });
  }
  const liveDays = dayPlans.filter((d) => !d.skipped);
  const legSetsWeek =
    tplLegs === null ? null : live.reduce((s, x) => s + legSetsOfDraft(x), 0);
  for (const [group, entry] of legEntries) {
    // OR-67 W2-09f (d): with the credits the leg T is what the week's slots
    // give, as for the upper groups: the leg slots and the secondary leg
    // credits of other slots (core, hinge), so a lowered week (ramp,
    // re-entry, dropped unit) counts the legs as the check does (was the
    // raw leg-pattern sets: T 4, counted 7).
    if (counted) {
      const now = groupSum(live, group, "week");
      const before = groupSum(drafts, group, "planned");
      weekly[group] =
        Math.abs(now - before) < SUM_EPSILON ? entry.target : roundHalfUp(now);
      continue;
    }
    // Legs follow the slots (B-12, B-18): the chains keep their share.
    weekly[group] =
      legSetsWeek === null ||
      tplLegs === null ||
      tplLegs === 0 ||
      legSetsWeek === tplLegs
        ? entry.target
        : group === "legs"
          ? legSetsWeek
          : roundHalfUp((entry.target * legSetsWeek) / tplLegs);
  }

  // ---------------------------------------------- counts and load (G-13, F82)
  const hardUnitsPlanned = liveDays.reduce(
    (s, d) =>
      s +
      d.runs.filter(isHardRun).length +
      d.cardio.filter((c) => c.intensity === "hard").length +
      (d.strength !== null && d.leg_load === "heavy" ? 1 : 0),
    0,
  );

  const modifiers = new Set<Modifier>();
  if (drafts.some((x) => x.skipped)) modifiers.add("partial_week");
  if (ramp) modifiers.add("ramp");
  if (runDeload) modifiers.add("run_deload");
  if (lighter === "strength") modifiers.add("lighter_strength");
  if (lighter === "overload") modifiers.add("lighter_overload");
  if (taper) modifiers.add("taper");
  if (stage >= 1) modifiers.add("reentry_strength");
  if (runGap !== null && runGap > 7) modifiers.add("reentry_run");
  if (postRaceWeek) modifiers.add("post_race");
  if (runWalkTemplate || runWalkReentry) modifiers.add("run_walk");
  if (days.some((d) => !(d < planStart || d < today) && first28(d)))
    modifiers.add("first_28_days");
  if (inactive) modifiers.add("inactive_start");
  if (physicalEarly || runBeginnerLegsLow) modifiers.add("start_low_volume");

  return {
    planner_version: PLANNER_VERSION,
    week_start_local: dateOf(weekStart),
    modifiers: MODIFIER_ORDER.filter((m) => modifiers.has(m)),
    days: dayPlans,
    max_hard_runs: maxHardRuns,
    max_hard_units_week: maxHardUnits,
    hard_units_planned: hardUnitsPlanned,
    weekly_sets_target: weekly,
    leg_sets_week: legSetsWeek,
    planned_load_au: plannedLoadOf(liveDays, template),
    notices,
  };
}

/**
 * Lowers the leg slots of one day to `target` leg sets (B-12): one set less
 * on the slot with the most sets (the later one on a tie) while it has more
 * than one; then the last leg slots fall to 0.
 */
function lowerLegSets(
  source: readonly SessionSlot[],
  slots: DaySlot[],
  target: number,
): void {
  const legIdx = source
    .map((s, i) => (isLegSetSlot(s) ? i : -1))
    .filter((i) => i >= 0);
  const sum = () => legIdx.reduce((s, i) => s + slots[i]!.sets_target, 0);
  while (sum() > target) {
    let best: number | null = null;
    for (const i of legIdx)
      if (
        slots[i]!.sets_target > 1 &&
        (best === null || slots[i]!.sets_target >= slots[best]!.sets_target)
      )
        best = i;
    if (best === null) break;
    slots[best] = {
      ...slots[best]!,
      sets_target: slots[best]!.sets_target - 1,
    };
  }
  for (const i of [...legIdx].reverse()) {
    if (sum() <= target) break;
    slots[i] = { ...slots[i]!, sets_target: 0 };
  }
}

/**
 * A K-h day lowered to K-l (R-F6-03, F69, F103, F40) keeps at most
 * `LEG_DAY_CAP_LIGHT` leg sets: one set less on the last leg slot with more
 * than one set, round robin, until the cap holds.
 */
function capLegSets(source: readonly SessionSlot[], slots: DaySlot[]): void {
  const legIdx = source
    .map((s, i) => (isLegSetSlot(s) ? i : -1))
    .filter((i) => i >= 0);
  const sum = () => legIdx.reduce((s, i) => s + slots[i]!.sets_target, 0);
  while (sum() > LEG_DAY_CAP_LIGHT) {
    const i = [...legIdx].reverse().find((k) => slots[k]!.sets_target > 1);
    if (i === undefined) break;
    slots[i] = { ...slots[i]!, sets_target: slots[i]!.sets_target - 1 };
  }
}

/**
 * Planned week load in AU (F82, OR-28): strength load minutes × planned RPE,
 * the cardio finisher, runs and cardio by their minutes; mobility 0 (O5).
 * B-14 (W2-09b, E6 4.8): the strength minutes are the session without its
 * warm-up, cardio finisher, mobility and combined run (those count on their
 * own or not at all), halved without detail and scaled with the planned sets.
 * Skipped days do not count. Rounded to whole AU.
 */
function plannedLoadOf(
  days: readonly DayPlan[],
  template: WeekTemplate,
): number {
  let total = 0;
  for (const d of days) {
    if (d.strength !== null) {
      const session = template.sessions.find(
        (s) => s.session_key === d.strength!.session_key,
      )!;
      const whole = session.planned_min ?? session.budget_min;
      const strengthOnly =
        whole === null
          ? null
          : Math.max(
              0,
              whole -
                session.general_warmup_min -
                session.slots.reduce((s, x) => s + x.warmup_sets, 0) -
                (session.cardio_finisher_min ?? 0) -
                (session.mobility_after_min ?? 0) -
                (session.combine_run_min === null
                  ? 0
                  : session.combine_run_min + COMBINE_TRANSITION_MIN),
            );
      const minutes = strengthLoadMinutes(NO_DETAIL, strengthOnly);
      const base = session.slots.reduce((s, x) => s + x.sets_target, 0);
      const now = d.strength.slots.reduce((s, x) => s + x.sets_target, 0);
      const share = base > 0 ? now / base : 1;
      if (minutes !== null)
        total +=
          minutes * share * plannedRpeOf("strength", { leg_load: d.leg_load });
      if (session.cardio_finisher_min !== null)
        total += session.cardio_finisher_min * plannedRpeOf("cardio", {});
    }
    for (const r of d.runs)
      total += r.minutes * plannedRpeOf("run", { run_type: r.run_type });
    for (const c of d.cardio)
      total += c.minutes * plannedRpeOf("cardio", { intensity: c.intensity });
  }
  return Math.round(total);
}
