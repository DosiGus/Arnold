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
 * profile (`StoredScaffold.profile`) as an optional third argument; without
 * it these rules stay off, and a race in reach throws (fail closed).
 *
 * Pure and deterministic: no I/O, no clock, no randomness. Dates are local
 * calendar days (`YYYY-MM-DD`), counted as day numbers; no UTC conversion.
 */
import {
  BEGINNER_FIRST_WEEKS_DAYS,
  BUILD_WEEKS,
  FIRST_WEEK_COUNTS_SHARE,
  INACTIVE_NO_HARD_WEEKS,
  LAST_HEAVY_LEGS_BEFORE_RACE_DAYS,
  LAST_TRAINING_TO_STAGE,
  LEG_BLOCK_EARLY_WEEKS,
  LEG_DAY_CAP_LIGHT,
  LEG_SETS_MIN_MODIFIED_WEEK,
  LIGHT_LEG_RIR_MIN,
  LIGHTER_RIR_ADD,
  LIGHTER_SETS_FACTOR,
  MAX_HARD_RUNS_BASE_PHASE,
  OLDER_AGE_YEARS,
  PLANNER_TARGET_RIR_MAX,
  PLYO_BLOCK_WEEKS,
  POST_RACE_FIRST_RUN_MAX_MIN,
  POST_RACE_NO_HARD_DAYS,
  POST_RACE_VOLUME_FACTOR,
  RAMP_WEEKS,
  READINESS_LIGHTER_SETS_FACTOR,
  REENTRY,
  REENTRY_NO_HARD_ABOVE_DAYS,
  RIR_BONUS_NO_HISTORY,
  RIR_BONUS_NO_HISTORY_WEEKS,
  RUN_DELOAD_FACTOR,
  RUN_DELOAD_LEG_SETS_FACTOR,
  STRENGTH_GAP_STAGES,
  TAPER,
  TAPER_LAST_HARD_DAYS_BEFORE,
  TAPER_LEG_SETS,
  TAPER_STRENGTH_SETS,
  roundHalfUp,
} from "./constants.js";
import { CONTINUOUS_MINUTES } from "../running/catalog.js";
import { PlannerInputError } from "./template.js";
import {
  type RaceDistance,
  raceSlot,
  racePhaseOf,
  runWalkMinutes,
} from "./template-runs.js";
import { rampTargetOf } from "./template-volume.js";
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
];

/** Patterns that carry leg sets (as `LEG_PATTERNS` of template-slots, plus jumps and lower isolation). */
const LEG_PATTERNS: readonly Pattern[] = [
  "squat",
  "hinge",
  "hip_extension",
  "knee_flexion",
  "knee_extension",
  "isolation_lower",
  "plyo",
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
 * The F71 stage active in this week (U-b-37, R-F71-02, R-F74-04). From
 * `strength_gap_days` the caller passes it for the weeks of the return; from
 * the setup answer `last_training` it acts at the plan start only (stage 1
 * and 2 in week 1, stages 3 to 5 in weeks 1–2). From 65 years one stage
 * stricter (from stage 1 on; at most 5).
 */
function activeStage(
  state: PlannerState,
  profile: PlannerProfile | null,
  week: number,
  older: boolean,
): number {
  let stage = 0;
  if (state.strength_gap_days !== null) {
    stage = stageOfGap(state.strength_gap_days);
  } else {
    const last = profile?.strength_last_training ?? null;
    if (last !== null && last !== "never") {
      const s = LAST_TRAINING_TO_STAGE[last];
      const weeks = s >= 3 ? RAMP_WEEKS : 1;
      if (week <= weeks) stage = s;
    }
  }
  if (older && stage >= 1) stage = Math.min(5, stage + 1);
  return stage;
}

/* ------------------------------------------------------------ planWeek */

/** Estimate without detail: load minutes fall back to half the session minutes (F82). */
const NO_DETAIL: SessionTimeEstimate = {
  minutes: null,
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

interface DayDraft {
  day: number;
  weekday: IsoWeekday;
  skipped: boolean;
  session: SessionTemplate | null;
  leg_load: LegLoadLevel;
  runs: Array<DayRun & { slot: RunSlot | null }>;
  cardio: DayCardio[];
}

const isHardRun = (r: DayRun) => r.counts_as_hard && !r.is_race;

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

/**
 * The concrete week (R-F13-02, R-F102-01/-02). Throws `PlannerInputError`
 * when the template is not `ok`, when `week_start_local` is no Monday, when a
 * date is not a local date, or when a race is in reach without a known
 * distance (fail closed; Festlegungen zu 4.3 Nr. 1).
 */
export function planWeek(
  template: WeekTemplate,
  state: PlannerState,
  profile: PlannerProfile | null = null,
): WeekScaffold {
  if (template.status !== "ok")
    throw new PlannerInputError(
      `planWeek needs a template with status ok, got ${template.status}`,
    );
  const weekStart = dayNumber(state.week_start_local, "week_start_local");
  if (weekdayOf(weekStart) !== 1)
    throw new PlannerInputError("week_start_local is not a Monday");
  const today = dayNumber(state.today_local, "today_local");
  const planStart = dayNumber(state.plan_start_date, "plan_start_date");
  const sunday = weekStart + 6;
  const days = Array.from({ length: 7 }, (_, i) => weekStart + i);

  const strengthLevel = template.levels.strength;
  const runLevel = template.levels.run;
  const older =
    profile?.age_years !== null &&
    profile?.age_years !== undefined &&
    profile.age_years >= OLDER_AGE_YEARS;
  const unitsOn = (weekday: number) => {
    const td = template.days[weekday - 1]!;
    return (
      (td.session_key !== null ? 1 : 0) +
      td.run_slot_ids.length +
      td.cardio_slot_ids.length
    );
  };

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
      : raceDistanceOf(profile?.run?.race_distance_km ?? null);
  if (state.days_to_race !== null && raceDist === null)
    throw new PlannerInputError(
      "days_to_race needs the profile with a race distance",
    );
  const raceDay =
    state.days_to_race === null ? null : today + state.days_to_race;
  const raceAhead: number | null =
    raceDay !== null && raceDay >= weekStart ? raceDay : null;
  const usualRunMin = template.runs.reduce((s, r) => s + r.minutes_max, 0);
  let taperFactor: number | null = null;
  if (raceAhead !== null && raceDist !== null) {
    const low = usualRunMin < TAPER.low_volume.below_min_per_week;
    const taperDays = low ? TAPER.low_volume.days : TAPER[raceDist].days;
    if (raceAhead - sunday <= taperDays)
      taperFactor = low
        ? TAPER.low_volume.factor
        : raceDist === "half_marathon"
          ? raceAhead - weekStart <= 6
            ? TAPER.half_marathon.factor_last_week
            : TAPER.half_marathon.factor
          : TAPER[raceDist].factor;
  }
  const taper = taperFactor !== null;
  const phase = taper
    ? "taper"
    : raceAhead !== null
      ? racePhaseOf(raceDist, raceAhead - sunday)
      : "none";

  // ---------------------------------------------- after the race (F103, G-8)
  const postRace: { day: number; n: number } | null =
    raceAhead !== null && raceDist !== null && raceAhead <= sunday
      ? { day: raceAhead, n: POST_RACE_NO_HARD_DAYS[raceDist] }
      : state.days_since_race !== null
        ? {
            day: today - state.days_since_race,
            // Unknown distance: the longest lock (cautious).
            n: POST_RACE_NO_HARD_DAYS[
              state.last_race_distance ?? "half_marathon"
            ],
          }
        : null;
  const postRaceLocked = (d: number) =>
    postRace !== null && d > postRace.day && d <= postRace.day + postRace.n;
  const postRaceWeek = days.some(postRaceLocked);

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
  const stage =
    template.sessions.length > 0 ? activeStage(state, profile, week, older) : 0;
  const blockStart =
    runLevel === "beginner" && state.run_block_start_date !== null
      ? dayNumber(state.run_block_start_date, "run_block_start_date")
      : null;
  const first28 = (d: number) =>
    blockStart !== null && d < blockStart + BEGINNER_FIRST_WEEKS_DAYS;
  const inactive =
    profile?.inactive_3m === true && week <= INACTIVE_NO_HARD_WEEKS;
  const beginnerAny = strengthLevel === "beginner" || runLevel === "beginner";
  const strengthBeginnerLight =
    strengthLevel === "beginner" && runLevel !== null && firstFourWeeks;
  const ramp =
    (strengthLevel === "beginner" || older || stage === 5) &&
    template.sessions.length > 0 &&
    week <= RAMP_WEEKS;
  const physicalEarly = profile?.job === "physical" && firstFourWeeks;

  // ---------------------------------------------- factors (not multiplied, E6 2.13)
  const minOf = (...values: Array<number | null | false>) =>
    Math.min(1, ...values.filter((v): v is number => typeof v === "number"));
  const strengthFactor = minOf(
    lighter !== null && LIGHTER_SETS_FACTOR,
    taper && TAPER_STRENGTH_SETS,
    // F71 stage 2: sets × 0.67 (same value as READINESS_LIGHTER_SETS_FACTOR; no own constant).
    stage === 2 && READINESS_LIGHTER_SETS_FACTOR,
  );
  const legFactor = minOf(
    runDeload && RUN_DELOAD_LEG_SETS_FACTOR,
    lighter !== null && LIGHTER_SETS_FACTOR,
    taper && TAPER_LEG_SETS,
    stage === 2 && READINESS_LIGHTER_SETS_FACTOR,
  );
  const runFactor = minOf(
    runDeload && RUN_DELOAD_FACTOR,
    lighter === "overload" && RUN_DELOAD_FACTOR,
    taperFactor ?? false,
    reentryRunFactor ?? false,
    postRaceWeek && POST_RACE_VOLUME_FACTOR,
  );

  // ---------------------------------------------- max hard runs and units (F44, F83)
  let maxHardRuns = template.max_hard_runs;
  if (phase === "base")
    maxHardRuns = Math.min(maxHardRuns, MAX_HARD_RUNS_BASE_PHASE);
  if (phase === "taper") maxHardRuns = Math.min(maxHardRuns, 1);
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
  const hardLockedOn = (d: number) =>
    maxHardRuns === 0 ||
    first28(d) ||
    postRaceLocked(d) ||
    (raceDay !== null &&
      d < raceDay &&
      raceDay - d < TAPER_LAST_HARD_DAYS_BEFORE);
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
      d < raceDay &&
      raceDay - d < TAPER_LAST_HARD_DAYS_BEFORE);
  let firstRunAfterRace = true;

  const drafts: DayDraft[] = days.map((d, i) => {
    const td = template.days[i]!;
    const weekday = (i + 1) as IsoWeekday;
    const skipped = d < planStart || d < today;
    const session =
      td.session_key === null
        ? null
        : (template.sessions.find((s) => s.session_key === td.session_key) ??
          null);
    if (skipped)
      return {
        day: d,
        weekday,
        skipped,
        session: null,
        leg_load: "none",
        runs: [],
        cardio: [],
      };
    let legLoad = td.leg_load;
    if (legLoad === "heavy" && heavyLockedOn(d)) legLoad = "light";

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
          run = {
            ...run,
            run_type: "run_walk",
            minutes: runWalkMinutes(slot.budget_min),
            counts_as_hard: false,
            long: false,
            downgraded: true,
          };
        }
        if (run.counts_as_hard && hardLockedOn(d)) run = easyOf(run);
        // Last 2 days before the race only easy (R-F47-04); after it easy (R-F103-03).
        if (
          run.long &&
          ((raceDay !== null &&
            d < raceDay &&
            raceDay - d < TAPER_LAST_HARD_DAYS_BEFORE) ||
            postRaceLocked(d))
        )
          run = easyOf(run);
        // Volume factor (F46, F47, F103); never under the minimum of the run type (R-F47-03, U-a-42).
        if (!runWalkReentry && runFactor < 1)
          run.minutes = Math.min(
            run.minutes,
            Math.max(
              typeMinimum(run.run_type, runLevel),
              Math.floor(run.minutes * runFactor),
            ),
          );
        return { ...run, slot };
      });
    if (
      postRace !== null &&
      d > postRace.day &&
      runs.length > 0 &&
      firstRunAfterRace
    ) {
      firstRunAfterRace = false;
      runs = runs.map((r) =>
        r.minutes > POST_RACE_FIRST_RUN_MAX_MIN || r.counts_as_hard || r.long
          ? {
              ...easyOf(r, Math.min(r.minutes, POST_RACE_FIRST_RUN_MAX_MIN)),
              slot: r.slot,
            }
          : r,
      );
    }
    if (raceDay === d && raceDist !== null) {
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
    }

    const cardio: DayCardio[] = td.cardio_slot_ids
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
    return {
      day: d,
      weekday,
      skipped,
      session,
      leg_load: legLoad,
      runs,
      cardio,
    };
  });

  // ---------------------------------------------- weekly limits (F44, F83, AB-60)
  const live = drafts.filter((x) => !x.skipped);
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
    } else break;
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
  const hardRunOn = (d: number) =>
    drafts.some((x) => x.day === d && !x.skipped && x.runs.some(isHardRun));
  let firstSession = true;

  const dayPlans: DayPlan[] = drafts.map((x, i) => {
    const td = template.days[i]!;
    let kind = td.kind;
    if (x.runs.some((r) => r.is_race))
      kind =
        kind === "strength" || kind === "strength_run"
          ? "strength_run"
          : kind === "cardio"
            ? kind
            : "run";
    let strength: DayPlan["strength"] = null;
    if (x.session !== null) {
      const downgradedToLight =
        td.leg_load === "heavy" && x.leg_load !== "heavy";
      const extraRir = rirAddWeek + (stage === 1 && firstSession ? 1 : 0);
      firstSession = false;
      const legBeforeHard =
        x.leg_load === "heavy" && earlyLegBlock && hardRunOn(x.day + 2);
      const slots: DaySlot[] = x.session.slots.map((slot: SessionSlot) => {
        const leg = LEG_PATTERNS.includes(slot.pattern);
        const factor = leg ? legFactor : strengthFactor;
        let sets = slot.sets_target;
        if (factor < 1) sets = Math.max(1, roundHalfUp(sets * factor));
        if (plyoPause && slot.pattern === "plyo") sets = 0;
        let rir = slot.target_rir;
        if (rir !== null) {
          rir += extraRir + (leg && legBeforeHard ? 1 : 0);
          if (stage === 3) rir = Math.max(rir, 3);
          if (leg && downgradedToLight) rir = Math.max(rir, LIGHT_LEG_RIR_MIN);
          rir = Math.min(rir, PLANNER_TARGET_RIR_MAX);
        }
        return {
          slot_id: slot.slot_id,
          sets_target: sets,
          target_rir: rir,
          rest_s: slot.rest_s,
          target_seconds: slot.target_seconds,
          set_scheme: slot.set_scheme,
        };
      });
      if (downgradedToLight) capLegSets(x.session.slots, slots);
      strength = {
        session_key: x.session.session_key,
        slots,
        planned_min: x.session.planned_min,
      };
    }
    return {
      date_local: dateOf(x.day),
      weekday: x.weekday,
      kind,
      leg_load: x.leg_load,
      strength,
      runs: x.runs.map(({ slot: _slot, ...r }) => r),
      cardio: x.cardio,
      mobility_slot_ids: x.skipped ? [] : [...td.mobility_slot_ids],
      skipped: x.skipped,
    };
  });

  // ---------------------------------------------- weekly T (G-22, U-a-7)
  const stageLow = stage >= 3;
  const weekly: WeekScaffold["weekly_sets_target"] = {};
  for (const [group, entry] of Object.entries(template.weekly_sets) as Array<
    [VolumeGroup, NonNullable<WeekTemplate["weekly_sets"][VolumeGroup]>]
  >) {
    const leg = LEG_GROUPS.includes(group);
    // Legs follow F21 and keep their week value in the ramp (B08: 6 leg sets in weeks 1–4).
    let t =
      (ramp || stageLow) && !leg
        ? rampTargetOf(entry, "beginner", 0)
        : entry.target;
    const f = leg ? legFactor : strengthFactor;
    if (f < 1 && t > 0) t = Math.max(1, roundHalfUp(t * f));
    weekly[group] = t;
  }
  const hasStrengthDay = template.sessions.some((s) => s.weekday !== null);
  let legSetsWeek = template.leg_sets_per_week;
  if (legSetsWeek !== null && legFactor < 1)
    legSetsWeek = hasStrengthDay
      ? Math.min(
          legSetsWeek,
          Math.max(
            roundHalfUp(legSetsWeek * legFactor),
            LEG_SETS_MIN_MODIFIED_WEEK,
          ),
        )
      : 0;
  if (legSetsWeek !== null && legFactor < 1 && weekly.legs !== undefined)
    weekly.legs = legSetsWeek;

  // ---------------------------------------------- counts and load (G-13, F82)
  const liveDays = dayPlans.filter((d) => !d.skipped);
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
  };
}

/**
 * A K-h day lowered to K-l (R-F6-03, F69, F103, F40) keeps at most
 * `LEG_DAY_CAP_LIGHT` leg sets: one set less on the last leg slot with more
 * than one set, round robin, until the cap holds.
 */
function capLegSets(source: readonly SessionSlot[], slots: DaySlot[]): void {
  const legIdx = source
    .map((s, i) => (LEG_PATTERNS.includes(s.pattern) ? i : -1))
    .filter((i) => i >= 0);
  const sum = () => legIdx.reduce((s, i) => s + slots[i]!.sets_target, 0);
  while (sum() > LEG_DAY_CAP_LIGHT) {
    const i = [...legIdx].reverse().find((k) => slots[k]!.sets_target > 1);
    if (i === undefined) break;
    slots[i] = { ...slots[i]!, sets_target: slots[i]!.sets_target - 1 };
  }
}

/**
 * Planned week load in AU (F82, OR-28): strength load minutes (half the
 * session minutes without detail, scaled with the planned sets) × planned RPE,
 * the cardio finisher, runs and cardio by their minutes; mobility 0 (O5).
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
      const minutes = strengthLoadMinutes(
        NO_DETAIL,
        session.planned_min ?? session.budget_min,
      );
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
