/**
 * Check rules: Zeitbudget der Einheiten (ARN-WP W3-04; Handbuch 5.3, E6 2.6,
 * 2.13 "Zeit", K-C, U-b-5, U-b-23; OR-55 F3, OR-56 Nr. 3, OR-60 c, OR-61 Nr. 4).
 *
 * One time model: the strength (and combined) sessions come from
 * `RuleInput.session_minutes` (estimateSessionTime); own runs from
 * `plan.runs[].minutes` (upper bound of the stored range). `r = needed /
 * budget`: up to 1.20 nothing, above 1.20 `time_budget_long`, above 1.35
 * `time_budget_exceeded`; a session with a budget up to
 * `SHORT_SESSION_MAX_MIN` only above `SHORT_SESSION_MAX_RATIO` 1.40. Long run
 * against `long_run_budget`; with a firm limit every minute above it blocks
 * (R-F101-05, E5 1.5). The race is exempt (R-F101-06).
 *
 * The register (`codes.ts`) owns class, rule id, texts and status; a rule
 * only returns its raw findings with numbers in `data.value`. Pure.
 */
import {
  COMBINE_TRANSITION_MIN,
  SHORT_SESSION_MAX_MIN,
  SHORT_SESSION_MAX_RATIO,
  TIME_HINT_ABOVE,
  TIME_OVERRIDABLE_ABOVE,
} from "../planner/constants.js";
import { longRunBudget, ownRunBudget } from "../planner/template-runs.js";
import type { PlanRule, RuleInput, RunSlot } from "../planner/types.js";
import { boundTemplates, finding, hasNotice } from "./rules-volume.js";

/** Short sessions and few days (R-F74-02: `session_minutes ≤ 30 ∧ days_per_week ≤ 2`). */
export const LOW_TIME_SESSION_MAX_MIN = 30;
export const LOW_TIME_DAYS_MAX = 2;

type Raw = ReturnType<PlanRule["check"]>[number];

/** Guards against float noise at the band limits (as estimateSessionTime). */
const settle = (v: number): number => Math.round(v * 1e9) / 1e9;

/**
 * Minutes back from the estimate's ratio (OR-71): the ratio is settled to
 * 1e-9, so ratio × budget carries up to budget × 5e-10 of noise (38 min at a
 * 21-minute budget gives 38.00000001, and `ceil` made 39 of it). Minutes are
 * settled to 1e-6 before they are rounded up; a real fraction of a minute is
 * far above that.
 */
const settleMinutes = (v: number): number => Math.round(v * 1e6) / 1e6;

/** The block limit of a budget (OR-56 Nr. 3, OR-61 Nr. 4). */
export const blockRatioOf = (budgetMin: number): number =>
  budgetMin <= SHORT_SESSION_MAX_MIN
    ? SHORT_SESSION_MAX_RATIO
    : TIME_OVERRIDABLE_ABOVE;

/** Run slot bound to each plan run ("r:<run_slot_id>" → session_id). */
function boundRunSlots(input: RuleInput): Map<string, RunSlot> {
  const out = new Map<string, RunSlot>();
  if (input.scaffold === null) return out;
  const { bindings, template } = input.scaffold;
  for (const [key, sessionId] of Object.entries(bindings)) {
    if (!key.startsWith("r:") || out.has(sessionId)) continue;
    const slot = template.runs.find((r) => r.run_slot_id === key.slice(2));
    if (slot !== undefined) out.set(sessionId, slot);
  }
  return out;
}

/** The planner's own time of the strength block (planned_min minus the optional extras, OR-108). */
function plannedStrength(t: {
  planned_min: number | null;
  cardio_finisher_min: number | null;
  mobility_after_min: number | null;
  combine_run_min: number | null;
}): number {
  return Math.max(
    0,
    (t.planned_min ?? 0) -
      (t.cardio_finisher_min ?? 0) -
      (t.mobility_after_min ?? 0) -
      (t.combine_run_min === null
        ? 0
        : t.combine_run_min + COMBINE_TRANSITION_MIN),
  );
}

/**
 * Time budget of strength and combined sessions and of own runs (R-F63-03,
 * R-F63-04, R-F80-09, R-F101-04). A session the planner itself built tight
 * (`session_time_tight` with its planned time above 1.20) does not report
 * `time_budget_long` a second time, as long as the estimate is not above the
 * planned time (OR-55 F3, G-11, OR-64 Nr. 4).
 */
const budgetRule: PlanRule = {
  codes: ["time_budget_exceeded", "time_budget_long"],
  check(input) {
    const out: Raw[] = [];
    const templates = boundTemplates(input);
    const tight =
      input.scaffold?.template.feasibility.codes.includes(
        "session_time_tight",
      ) ?? false;
    const push = (
      sessionId: string,
      ratio: number,
      budget: number,
      minutes: number,
      plannedTight: boolean,
    ) => {
      const data = { minutes, budget, ratio, value: minutes };
      if (ratio > blockRatioOf(budget))
        out.push(
          finding("time_budget_exceeded", { session_id: sessionId }, data),
        );
      else if (ratio > TIME_HINT_ABOVE && !plannedTight)
        out.push(finding("time_budget_long", { session_id: sessionId }, data));
    };

    for (const session of input.plan.sessions) {
      const estimate = input.session_minutes[session.session_id];
      if (estimate === undefined || estimate.budget_ratio === null) continue;
      const template = templates.get(session.session_id);
      const budget =
        template?.budget_min ?? input.profile?.session_minutes ?? null;
      if (budget === null || budget <= 0) continue;
      // OR-108: only the strength block counts; mobility after strength, the
      // cardio finisher and the combined run (also the week's taper factor)
      // are optional extras and never reach the budget.
      const total = settleMinutes(estimate.budget_ratio * budget);
      const ratio = settle(total / budget);
      // OR-64 Nr. 4: only while the estimate is not above the planner's own time.
      const plannedTight =
        tight &&
        template !== undefined &&
        template.planned_min !== null &&
        template.budget_min > 0 &&
        plannedStrength(template) / template.budget_min > TIME_HINT_ABOVE &&
        settleMinutes(total) <= plannedStrength(template);
      push(
        session.session_id,
        ratio,
        budget,
        Math.ceil(settleMinutes(total)),
        plannedTight,
      );
    }

    const runSlots = boundRunSlots(input);
    const profile = input.profile;
    for (const run of input.plan.runs) {
      if (run.is_race || run.placement === "after_strength") continue;
      if (run.minutes === null) continue;
      const slot = runSlots.get(run.session_id);
      const long = slot?.long ?? run.run_type === "long";
      const max = profile?.run?.long_run_minutes_max ?? null;
      if (
        long &&
        profile?.run?.long_run_minutes_firm === true &&
        max !== null
      ) {
        // R-F101-05: a firm limit allows no margin (75 ok, 76 blocks).
        if (run.minutes > max)
          out.push(
            finding(
              "time_budget_exceeded",
              { session_id: run.session_id },
              {
                minutes: run.minutes,
                budget: max,
                ratio: settle(run.minutes / max),
                value: run.minutes,
              },
            ),
          );
        continue;
      }
      const budget =
        profile !== null
          ? long
            ? longRunBudget(profile.session_minutes, max)
            : ownRunBudget(
                profile.session_minutes,
                profile.run?.run_level ?? "beginner",
              )
          : (slot?.budget_min ?? null);
      if (budget === null || budget <= 0) continue;
      push(
        run.session_id,
        settle(run.minutes / budget),
        budget,
        run.minutes,
        false,
      );
    }
    return out;
  },
};

/**
 * Little time (R-F74-02): sessions up to 30 minutes on at most two days make
 * muscle gain slow (hint). A secondary goal the planner dropped for time
 * (R-F3-07, planner notice `secondary_goal_dropped_time`) is said once.
 */
const lowTimeRule: PlanRule = {
  codes: ["low_time_slow_progress", "secondary_goal_dropped_time"],
  check(input) {
    const out: Raw[] = [];
    const profile = input.profile;
    const strength = input.plan.sessions.some((s) => s.items.length > 0);
    if (
      profile !== null &&
      profile.modules.strength &&
      strength &&
      profile.session_minutes <= LOW_TIME_SESSION_MAX_MIN &&
      profile.days_per_week <= LOW_TIME_DAYS_MAX
    )
      out.push(
        finding(
          "low_time_slow_progress",
          {},
          {
            session_minutes: profile.session_minutes,
            days_per_week: profile.days_per_week,
            value: profile.session_minutes,
          },
        ),
      );
    if (hasNotice(input, "secondary_goal_dropped_time"))
      out.push(finding("secondary_goal_dropped_time", {}, {}));
    return out;
  },
};

export const TIME_RULES: readonly PlanRule[] = [budgetRule, lowTimeRule];
