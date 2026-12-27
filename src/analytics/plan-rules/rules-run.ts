/**
 * Check rules: Laufanteile, Einzellauf, Laufumfang bei Vorrang Kraft,
 * Läufer-Plätze, Mobility, Aufwärmen und Cardio (ARN-WP W3-04; Handbuch 5.3,
 * E6 2.7, 2.9, U-a-30, U-a-42, U-b-12, U-b-20, G-13; OR-55 F3/F4, OR-58 Nr. 3).
 *
 * Shares (R-F45-02/-03, R-F94-03): hard minutes are the work parts of hard
 * and moderate runs (`work_s`, else `RUN_WORK_SHARE`, U-a-30) and of hard
 * cardio units; an unknown run type counts hard as a whole (OR-58 Nr. 3).
 * The race counts in neither share, neither in the numerator nor in the
 * denominator: the 80/20 rule is for the training runs (OR-64 Nr. 1, replaces
 * OR-55 F4 for these two codes); it never counts in `hard_runs` and stays
 * hard for spacing (G-13). Unknown minutes of a training run leave a share
 * unknown, so no finding (unknown is not 0).
 *
 * The register (`codes.ts`) owns class, rule id, texts and status; a rule
 * only returns its raw findings with numbers in `data.value`. Pure.
 */
import { RUN_TYPES, type RunType } from "../../shared/run-contract.js";
import {
  CARDIO_HARD_MINUTES_WEIGHT,
  EASY_SHARE_MIN,
  HARD_SHARE_HINT,
  LEG_MUSCLES,
  PRE_TRAINING_STATIC_HINT_S,
  MOBILITY_AREA_SECONDS_WEEK_HINT,
  RUN_WORK_SHARE,
  STRENGTH_PRIORITY_RUN_MIN_WEEK_HINT,
} from "../planner/constants.js";
import { countsAsHard } from "../planner/run-classes.js";
import { priorityOf } from "../planner/template.js";
import { singleRunCap } from "../planner/template-runs.js";
import { effectiveRuns } from "./rules-week.js";
import type { PlanRule, PlanUnderCheck } from "../planner/types.js";
import {
  boundTemplates,
  finding,
  hasNotice,
  musclesOf,
  strengthSessionsOf,
} from "./rules-volume.js";

/** R-F56-02 (muscle gain with strength priority): more than 3 runs or 2 hard runs. */
export const HYPERTROPHY_RUNS_MAX = 3;
export const HYPERTROPHY_HARD_RUNS_MAX = 1;
/** The mobility area of the foot exercises (O3, U-b-20). */
export const FEET_AREA = "feet";

type Raw = ReturnType<PlanRule["check"]>[number];
type Run = PlanUnderCheck["runs"][number];

const isKnownRunType = (value: string): value is RunType =>
  (RUN_TYPES as readonly string[]).includes(value);

/** Does a run count as hard (OR-58 Nr. 3: an unknown type is not easy; a race never, G-13)? */
const isHardRun = (run: Run): boolean =>
  isKnownRunType(run.run_type)
    ? countsAsHard({ run_type: run.run_type, is_race: run.is_race })
    : run.is_race !== true;

/** Hard minutes of a run: its work parts (U-a-30); null when the minutes are unknown. */
function hardMinutesOf(run: Run): number | null {
  if (run.minutes === null) return null;
  const known = isKnownRunType(run.run_type);
  if (!run.is_race && !(known ? isHardRun(run) : true)) return 0;
  if (!known) return run.minutes;
  if (run.work_s !== null) return Math.min(run.minutes, run.work_s / 60);
  const share = (RUN_WORK_SHARE as Partial<Record<string, number>>)[
    run.run_type
  ];
  return share === undefined ? run.minutes : run.minutes * share;
}

/**
 * Hard and easy share of the run week including cardio (R-F45-02, R-F45-03,
 * R-F94-03): finishers and easy or moderate cardio count easy, hard cardio
 * as a whole hard.
 */
const shareRule: PlanRule = {
  codes: ["hard_share_high", "easy_share_min"],
  check(input) {
    const out: Raw[] = [];
    const { plan } = input;
    if (plan.runs.length === 0) return out;
    // OR-64 Nr. 1: the race is in neither the numerator nor the denominator.
    const runs = plan.runs.filter((r) => !r.is_race);
    if (runs.length === 0 && plan.cardio.length === 0) return out;
    if (runs.some((r) => r.minutes === null)) return out;
    if (plan.cardio.some((c) => c.minutes === null)) return out;
    const runMin = runs.reduce((s, r) => s + (r.minutes as number), 0);
    const runHard = runs.reduce((s, r) => s + (hardMinutesOf(r) as number), 0);
    const finishers = plan.sessions.reduce(
      (s, x) => s + (x.cardio_finisher_min ?? 0),
      0,
    );
    const cardioMin = plan.cardio.reduce(
      (s, c) => s + (c.minutes as number),
      0,
    );
    const cardioHard = plan.cardio
      .filter((c) => c.intensity === "hard")
      .reduce((s, c) => s + (c.minutes as number), 0);
    const total = runMin + finishers + cardioMin;
    if (total <= 0) return out;
    const hardShare = (runHard + cardioHard) / total;
    const easyShare = 1 - hardShare;
    if (hardShare > HARD_SHARE_HINT)
      out.push(
        finding(
          "hard_share_high",
          {},
          {
            hard_minutes: runHard + cardioHard,
            total_minutes: total,
            value: hardShare,
          },
        ),
      );
    if (easyShare < EASY_SHARE_MIN)
      out.push(
        finding(
          "easy_share_min",
          {},
          {
            total_minutes: total,
            value: easyShare,
          },
        ),
      );
    return out;
  },
};

/**
 * Single run (R-F46-02): a run above `singleRunCap(longest)` is a hint with
 * the number; the race is exempt (OR-55 F4). Longest run from the week's
 * state, else from the profile; unknown or 0 → no formula (U-a-31).
 */
const singleRunRule: PlanRule = {
  codes: ["single_run_growth"],
  check(input) {
    const out: Raw[] = [];
    const longest =
      input.context.week_state?.longest_30d_min ??
      input.profile?.run?.longest_run_4w_min ??
      null;
    const cap = singleRunCap(longest);
    if (cap === null) return out;
    // W3-09c2 (OR-71, OR-79): a template run the week shortens to the cap
    // (`downgraded`) counts with the week's minutes (effectiveRuns).
    for (const run of effectiveRuns(input))
      if (!run.is_race && run.minutes !== null && run.minutes > cap)
        out.push(
          finding(
            "single_run_growth",
            { run_session_id: run.session_id },
            {
              minutes: run.minutes,
              cap,
              value: run.minutes,
            },
          ),
        );
    return out;
  },
};

/**
 * Strength priority (R-F54-02, R-F56-02, U-a-42): more than 150 run minutes a
 * week (121–150 without a finding); with muscle gain also more than 3 runs or
 * 2 hard runs. Races do not count.
 */
const strengthPriorityRule: PlanRule = {
  codes: ["strength_priority_run_volume_high"],
  check(input) {
    const out: Raw[] = [];
    const priority =
      input.scaffold?.template.priority ??
      (input.profile !== null ? priorityOf(input.profile).priority : null);
    if (priority !== "strength") return out;
    const runs = input.plan.runs.filter((r) => !r.is_race);
    if (runs.length === 0) return out;
    // Known minutes are a lower bound: above the limit even with unknown runs.
    const minutes = runs.reduce((s, r) => s + (r.minutes ?? 0), 0);
    const hard = runs.filter(isHardRun).length;
    const gain = input.profile?.primary_goal === "muscle_gain";
    if (
      minutes > STRENGTH_PRIORITY_RUN_MIN_WEEK_HINT ||
      (gain &&
        (runs.length > HYPERTROPHY_RUNS_MAX ||
          hard > HYPERTROPHY_HARD_RUNS_MAX))
    )
      out.push(
        finding(
          "strength_priority_run_volume_high",
          {},
          {
            run_minutes: minutes,
            runs: runs.length,
            hard_runs: hard,
            value: minutes,
          },
        ),
      );
    return out;
  },
};

/**
 * Runner slots (F55, F111): a running goal without any leg or calf exercise
 * (R-F55-08); a runner slot of the skeleton without a position (R-F111-06),
 * unless the planner dropped `runner_strength` for time (OR-55 F3).
 */
const runnerRule: PlanRule = {
  codes: ["runner_no_leg_or_calf", "runner_slot_unfilled"],
  check(input) {
    const out: Raw[] = [];
    const profile = input.profile;
    const runGoal =
      profile !== null &&
      (profile.modules.running ||
        profile.primary_goal === "endurance_running" ||
        profile.secondary_goals.includes("endurance_running"));
    const strength = strengthSessionsOf(input);
    if (runGoal && strength.length > 0) {
      const legOrCalf = [...LEG_MUSCLES, "calves"] as readonly string[];
      const any = input.plan.sessions.some((s) =>
        s.items.some(
          (i) =>
            (i.sets === null || i.sets > 0) &&
            musclesOf(i).primary.some((m) => legOrCalf.includes(m)),
        ),
      );
      if (!any) out.push(finding("runner_no_leg_or_calf", {}, {}));
    }

    if (
      input.scaffold !== null &&
      !hasNotice(input, "runner_strength_dropped_time")
    ) {
      const filled = new Set(
        input.matches.flatMap((m) => (m.slot_id === null ? [] : [m.slot_id])),
      );
      const present = new Set(input.plan.sessions.map((s) => s.session_id));
      for (const [sessionId, template] of boundTemplates(input)) {
        if (!present.has(sessionId)) continue;
        for (const slot of template.slots)
          if (slot.runner_slot_type !== null && !filled.has(slot.slot_id))
            out.push(
              finding(
                "runner_slot_unfilled",
                { session_id: sessionId },
                {
                  slot_id: slot.slot_id,
                  value: slot.runner_slot_type,
                },
              ),
            );
      }
    }
    return out;
  },
};

/**
 * Mobility (O3, U-b-20, U-b-12, F58, F59, F61): with strength and running,
 * every morning routine and mobility session holds a foot exercise, without
 * them a warm-up does (`runner_foot_missing`). Static holds above 60 s per
 * area right before a session of the same day are a hint
 * (`stretch_before_training_long`; the day before is free). A priority area
 * of the user's mobility with less than 300 s a week is said once
 * (`stretch_time_low`); exercises without seconds leave an area unknown.
 */
const mobilityRule: PlanRule = {
  codes: [
    "runner_foot_missing",
    "stretch_before_training_long",
    "stretch_time_low",
  ],
  check(input) {
    const out: Raw[] = [];
    const { plan, profile } = input;
    const hasFeet = (m: PlanUnderCheck["mobility"][number]) =>
      m.exercises.some((e) => e.areas.includes(FEET_AREA));

    const running = plan.runs.some((r) => !r.is_race);
    if (running && strengthSessionsOf(input).length > 0) {
      const routines = plan.mobility.filter(
        (m) => m.kind === "morning" || m.kind === "session",
      );
      if (routines.length > 0) {
        for (const m of routines)
          if (!hasFeet(m))
            out.push(
              finding(
                "runner_foot_missing",
                { session_id: m.session_id },
                {
                  kind: m.kind,
                },
              ),
            );
      } else if (!plan.mobility.some((m) => m.kind === "warmup" && hasFeet(m)))
        out.push(finding("runner_foot_missing", {}, { kind: "warmup" }));
    }

    for (const m of plan.mobility) {
      if (m.before_session_id === null && m.kind !== "warmup") continue;
      const holds = new Map<string, number>();
      for (const e of m.exercises) {
        if (e.mode !== "hold" || e.seconds === null) continue;
        for (const area of e.areas)
          holds.set(area, (holds.get(area) ?? 0) + e.seconds);
      }
      const long = [...holds.entries()]
        .filter(([, s]) => s > PRE_TRAINING_STATIC_HINT_S)
        .sort((a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : 1));
      const first = long[0];
      if (first !== undefined)
        out.push(
          finding(
            "stretch_before_training_long",
            { session_id: m.session_id },
            {
              area: first[0],
              before_session_id: m.before_session_id,
              value: first[1],
            },
          ),
        );
    }

    const areas = profile?.mobility?.stiff_areas ?? [];
    if (profile !== null && profile.modules.mobility && areas.length > 0) {
      const low: Array<[string, number]> = [];
      for (const area of areas) {
        let seconds = 0;
        let unknown = false;
        for (const m of plan.mobility) {
          // Loose swings before a run are no stretching time.
          if (m.kind === "warmup") continue;
          const times = Math.max(1, m.weekdays.length);
          for (const e of m.exercises) {
            if (!e.areas.includes(area)) continue;
            if (e.seconds === null) unknown = true;
            else seconds += e.seconds * times;
          }
        }
        if (!unknown && seconds < MOBILITY_AREA_SECONDS_WEEK_HINT)
          low.push([area, seconds]);
      }
      const first = low[0];
      if (first !== undefined)
        out.push(
          finding(
            "stretch_time_low",
            {},
            {
              area: first[0],
              areas: low.length,
              value: first[1],
            },
          ),
        );
    }
    return out;
  },
};

/**
 * Cardio target (R-F94-05, F94, E12): runs (hard work parts twice),
 * finishers and own cardio units (hard minutes twice) against the target of
 * the template; a gap is a hint, strength is never cut. Unknown minutes leave
 * the gap unknown.
 */
const cardioRule: PlanRule = {
  codes: ["cardio_gap"],
  check(input) {
    const out: Raw[] = [];
    const target = input.scaffold?.template.cardio_minutes_week?.target ?? null;
    if (target === null) return out;
    const { plan } = input;
    if (plan.runs.some((r) => r.minutes === null)) return out;
    if (plan.cardio.some((c) => c.minutes === null)) return out;
    const runs = plan.runs.reduce(
      (s, r) =>
        s +
        (r.minutes as number) +
        (isHardRun(r) ? (hardMinutesOf(r) as number) : 0),
      0,
    );
    const finishers = plan.sessions.reduce(
      (s, x) => s + (x.cardio_finisher_min ?? 0),
      0,
    );
    const cardio = plan.cardio.reduce(
      (s, c) =>
        s +
        (c.intensity === "hard"
          ? (c.minutes as number) * CARDIO_HARD_MINUTES_WEIGHT
          : (c.minutes as number)),
      0,
    );
    const planned = runs + finishers + cardio;
    if (planned < target)
      out.push({
        ...finding(
          "cardio_gap",
          {},
          {
            target,
            planned,
            value: target - planned,
          },
        ),
        // No run for someone who chose a plan without running.
        ...(input.scaffold?.profile.modules.running === false
          ? {
              fix_hint_de:
                "Zügiges Gehen, Radfahren oder Schwimmen an einem freien Tag schließt die Lücke.",
            }
          : {}),
      });
    return out;
  },
};

export const RUN_RULES: readonly PlanRule[] = [
  shareRule,
  singleRunRule,
  strengthPriorityRule,
  runnerRule,
  mobilityRule,
  cardioRule,
];
