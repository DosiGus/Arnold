/**
 * A runner week by week from the finished plan on: the plan as the planner
 * builds it, then every seven days the run week Arnold proposes, each run
 * done as planned, up to and beyond the race. The same path as the server
 * (`plannerInput`, `runGrowthOf`, `levelChanges`) without a database. Not a
 * test file; all values are invented.
 */
import { addDays, daysBetween } from "../../src/analytics/period";
import { planTemplate } from "../../src/analytics/planner/template";
import type { PlannerProfile } from "../../src/analytics/planner/types";
import {
  planStartMinutes,
  RUN_TYPE_RPE,
  runExperience,
  scheduleRunWeek,
  type AdaptationRun,
  type RunWeekSchedule,
  type WeekRunProfile,
  type WeekSessionInput,
} from "../../src/analytics/running/index";
import type { RunType } from "../../src/shared/run-contract";
import { CATALOG } from "../analytics-week-planner-fixtures";

/** A Monday. */
export const BLOCK_START = "2026-03-02";

export interface BlockInput {
  readonly profile: PlannerProfile;
  /** Months of running as the run profile has them (setup: 12, 36 or null). */
  readonly months: number | null;
  readonly weeks: number;
  readonly start?: string;
  /** Which planned runs the user does; default all of them. */
  readonly does?: (week: number, date: string) => boolean;
  /** Effort of a done run; default as expected. */
  readonly rpe?: (week: number, run_type: string) => number;
  /** Runs before the plan starts. */
  readonly before?: readonly AdaptationRun[];
}

export interface BlockWeek {
  readonly week: number;
  readonly today: string;
  readonly days_to_race: number | null;
  readonly schedule: RunWeekSchedule;
  readonly total: number;
}

const RACE_M = { "5k": 5000, "10k": 10_000, half_marathon: 21_097 } as const;
const RACE_MIN = { "5k": 30, "10k": 60, half_marathon: 130 } as const;

/** The plan of the profile and its run sessions as the server stores them. */
export function planOf(profile: PlannerProfile) {
  const template = planTemplate(profile, "onboarding", CATALOG);
  const sessions: WeekSessionInput[] = template.runs.map((slot, i) => ({
    session_id: slot.run_slot_id,
    session_order: i + 1,
    session_name: slot.run_slot_id,
    run_type: slot.run_type as RunType,
    template: { level: 0, minutes: [slot.minutes_min, slot.minutes_max] },
    preferred_weekday: slot.weekday,
    level: 0,
    growth:
      slot.placement === "own_day" && slot.budget_min > slot.minutes_max
        ? { budget_min: slot.budget_min }
        : null,
  }));
  return { template, sessions };
}

export function runBlock(input: BlockInput) {
  const run = input.profile.run!;
  const { template, sessions } = planOf(input.profile);
  const goal = run.goal;
  const weekProfile: WeekRunProfile = {
    goal,
    race_date: run.race_date,
    running_experience_months:
      input.months ?? (run.run_level === "beginner" ? null : 12),
    runs_per_week: run.runs_per_week ?? sessions.length,
    long_run_weekday: run.long_run_weekday,
    preferred_environment: "outdoor",
    base_minutes_per_week: run.base_minutes_per_week,
    longest_run_4w_min: run.longest_run_4w_min,
    long_run_minutes_max: run.long_run_minutes_max,
  };
  const start = input.start ?? BLOCK_START;
  let history: AdaptationRun[] = [...(input.before ?? [])];
  const levels = new Map(sessions.map((s) => [s.session_id, 0]));
  const weeks: BlockWeek[] = [];
  for (let week = 1; week <= input.weeks; week += 1) {
    const today = addDays(start, 7 * (week - 1));
    const schedule = scheduleRunWeek({
      today,
      profile: weekProfile,
      history,
      block_start: start,
      plan_minutes: planStartMinutes(sessions, runExperience(weekProfile)),
      focus:
        template.priority !== "balanced"
          ? template.priority
          : template.max_hard_runs > 1
            ? "running"
            : "strength",
      has_strength: input.profile.modules.strength,
      sessions: sessions.map((s) => ({
        ...s,
        level: levels.get(s.session_id)!,
      })),
      returning: ["3to12m", "gt12m"].includes(run.run_gap ?? ""),
      pain_next_day: false,
    });
    weeks.push({
      week,
      today,
      days_to_race:
        run.race_date === null ? null : daysBetween(today, run.race_date),
      schedule,
      total: Math.round(schedule.runs.reduce((s, r) => s + r.minutes, 0)),
    });
    for (const r of schedule.runs) {
      if (r.run_type === r.session_run_type) levels.set(r.session_id, r.level);
      if (input.does && !input.does(week, r.date)) continue;
      history.push({
        workout_date_local: r.date,
        run_type: r.run_type,
        status: "completed",
        timer_s: r.minutes * 60,
        planned_minutes: r.minutes,
        rpe:
          input.rpe?.(week, r.run_type) ??
          RUN_TYPE_RPE[r.run_type].expected ??
          3,
      });
    }
    if (
      run.race_date !== null &&
      goal !== "fitness" &&
      daysBetween(today, run.race_date) >= 0 &&
      daysBetween(today, run.race_date) < 7
    )
      history.push({
        workout_date_local: run.race_date,
        run_type: "test",
        status: "completed",
        timer_s: RACE_MIN[goal] * 60,
        distance_m: RACE_M[goal],
        rpe: 10,
      });
    history = [...history];
  }
  return { template, sessions, weeks };
}

/** One line per week, for reading a block while working on the rules. */
export const lineOf = (w: BlockWeek) =>
  `W${w.week} D-${w.days_to_race ?? "–"} ${w.schedule.context.phase}${w.schedule.context.deload ? " E" : ""}${w.schedule.context.after_race ? " nach" : ""} cap ${w.schedule.context.volume.minutes} (${w.schedule.context.volume.basis}) = ${w.total}: ${w.schedule.runs
    .map(
      (r) =>
        `${["", "Mo", "Di", "Mi", "Do", "Fr", "Sa", "So"][(((daysBetween("2026-03-02", r.date) % 7) + 7) % 7) + 1]} ${r.session_id}:${r.run_type}${r.run_type === r.session_run_type ? "" : `<${r.session_run_type}`} ${Math.round(r.minutes)} L${r.level}`,
    )
    .join(" | ")}`;
