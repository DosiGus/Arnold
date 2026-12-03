import { describe, expect, test } from "vitest";
import { planTemplate } from "../src/analytics/planner/template";
import type {
  PlannerExercise,
  PlannerProfile,
  Priority,
  WeekTemplate,
} from "../src/analytics/planner/types";
import { STARTER_EXERCISES } from "../src/shared/exercise-starter-catalog";

const CATALOG: PlannerExercise[] = STARTER_EXERCISES.map((e) => ({
  exercise_id: e.exercise_id,
  name_de: e.name_de,
  status: "active",
  family_key: e.family_key,
  muscle_group: e.muscle_group,
  primary_muscles: [...e.primary_muscles],
  secondary_muscles: [...e.secondary_muscles],
  mechanic: e.mechanic,
  kind: e.kind,
  level: e.level,
  needs: [...e.needs],
  default_execution_mode: e.execution_mode,
}));

type Run = NonNullable<PlannerProfile["run"]>;
const RUN: Run = {
  goal: "fitness",
  race_date: null,
  race_distance_km: null,
  runs_per_week: null,
  long_run_weekday: null,
  base_minutes_per_week: 120,
  longest_run_4w_min: 45,
  long_run_minutes_max: null,
  long_run_minutes_firm: false,
  run_level: "intermediate",
  run_gap: "none",
};

function p0(over: Partial<PlannerProfile> = {}): PlannerProfile {
  return {
    path: "arnold_plan",
    modules: { strength: true, running: false, mobility: false, morning_routine: false, mobility_sessions: false },
    primary_goal: "muscle_gain",
    secondary_goals: [],
    strength_level: "intermediate",
    strength_last_training: "current",
    inactive_3m: false,
    days_per_week: 4,
    training_days: null,
    days_change_weekly: null,
    session_minutes: 60,
    run_placement: null,
    priority_override: null,
    environment: "gym",
    place_by_weekday: null,
    equipment: [],
    split: "auto",
    focus_muscle_groups: [],
    preferred_exercise_ids: [],
    avoided_exercise_ids: [],
    protect_areas: [],
    protect_areas_temp: [],
    safety_state: "none",
    job: "moving",
    age_years: null,
    health_notice: { text_version: "v1", adult_confirmed: true },
    supersets_allowed: true,
    short_rests_by_choice: null,
    cardio_finisher_wanted: null,
    current_cardio_minutes_week: null,
    run: null,
    mobility: null,
    ...over,
  };
}
const withRun = (over: Partial<PlannerProfile> = {}, run: Partial<Run> = {}) =>
  p0({
    modules: { strength: true, running: true, mobility: false, morning_routine: false, mobility_sessions: false },
    run_placement: "split",
    ...over,
    run: { ...RUN, ...run },
  });

function codeOf(t: WeekTemplate, day: number): string {
  const d = t.days[day - 1]!;
  const parts: string[] = [];
  const s = t.sessions.find((x) => x.weekday === day && !x.supplementary);
  if (s) parts.push(s.leg_load === "heavy" ? "Kh" : s.leg_load === "light" ? "Kl" : "K0");
  for (const id of d.run_slot_ids) {
    const r = t.runs.find((x) => x.run_slot_id === id)!;
    parts.push(r.counts_as_hard ? "Lh" : r.long ? "Llang" : "Le");
  }
  if (t.sessions.some((x) => x.weekday === day && x.supplementary)) parts.push("Kr");
  return parts.length ? parts.join("+") : "R";
}
const week = (t: WeekTemplate) => [1, 2, 3, 4, 5, 6, 7].map((d) => codeOf(t, d));

const CELL_PROFILE: Record<Priority, (days: number) => PlannerProfile> = {
  strength: (days) => withRun({ days_per_week: days }),
  running: (days) => withRun({ days_per_week: days, primary_goal: "endurance_running" }, { goal: "10k", race_distance_km: 10 }),
  balanced: (days) => withRun({ days_per_week: days }, { goal: "10k", race_distance_km: 10 }),
};

describe("explore", () => {
  test("cells", () => {
    const lines: string[] = [];
    for (const days of [2, 3, 4, 5, 6])
      for (const pr of ["strength", "running", "balanced"] as Priority[]) {
        const t = planTemplate(CELL_PROFILE[pr](days), "onboarding", CATALOG);
        lines.push([days, pr, t.status, t.priority, week(t).join(" "), JSON.stringify(t.notices)].join(" "));
      }
    expect(lines).toEqual([]);
  });
});
