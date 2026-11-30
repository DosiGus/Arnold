/**
 * The goal line of an exercise in the plan: "Ziel 130 kg · 40 % geschafft".
 * The numbers are Arnold's (dashboard `home.goals`); unknown progress is left
 * out, never shown as 0 %.
 */
import type {
  ArnoldDashboardView,
  HomeGoal,
} from "../../shared/arnold-view.js";

const line = (g: HomeGoal): string => {
  const target = `Ziel ${g.target_value.toLocaleString("de-DE")} ${g.unit === "reps" ? "Wdh." : "kg"}`;
  return g.progress === null
    ? target
    : `${target} · ${Math.round(g.progress * 100)} % geschafft`;
};

/**
 * Exercise id → goal line. With a load and a repetition goal the load goal is
 * shown, as on the watch.
 */
export function planGoalLines(
  home: Pick<ArnoldDashboardView["home"], "goals">,
): Map<string, string> {
  const lines = new Map<string, string>();
  for (const kind of ["exercise_load", "exercise_reps"] as const)
    for (const g of home.goals)
      if (g.kind === kind && g.exercise_id && !lines.has(g.exercise_id))
        lines.set(g.exercise_id, line(g));
  return lines;
}
