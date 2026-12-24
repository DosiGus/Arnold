/**
 * The plan screen's run days with what Arnold's run week says about them
 * (`get_run_week`): the next planned run, else Arnold's unsaved proposal.
 * The line stands once, on the duration row, and the day's head names the same
 * minutes. Only values the server gives; without them the day stays as it was.
 */
import { RUN_CARD_TEXT } from "../../shared/run-card-text.js";
import type { RunType, RunWeekResponse } from "../../shared/run-contract.js";
import type { Plan } from "../demo/model.js";
import { kmText, weekdayDate } from "./dashboard.js";

type Run = RunWeekResponse["suggestions"][number];

const minutes = (run: Run) =>
  run.minutes === null || run.minutes_reserved
    ? null
    : `${Math.round(run.minutes)} Min.`;

type Line = { line: string; minutes: string | null; run: Run };

function runsBySession(week: RunWeekResponse): Map<string, Line> {
  const lines = new Map<string, Line>();
  const planned = week.days
    .flatMap((d) => d.runs.map((run) => ({ ...run, date: d.date })))
    .filter((r) => r.status === "planned" && r.date >= week.today);
  const add = (run: Run, label: string) => {
    if (run.session_id === null || lines.has(run.session_id)) return;
    lines.set(run.session_id, {
      line: [
        `${label} ${weekdayDate(run.date)}`,
        minutes(run),
        run.distance_m === null ? null : `${kmText(run.distance_m / 1000)} km`,
      ]
        .filter((p) => p !== null)
        .join(" · "),
      minutes: minutes(run),
      run,
    });
  };
  for (const run of planned) add(run, "Geplant:");
  for (const run of week.suggestions)
    add(run, "Vorschlag (noch nicht gespeichert):");
  return lines;
}

/** One line per run session that Arnold has something to say about. */
export function runLines(week: RunWeekResponse): Map<string, string> {
  return new Map([...runsBySession(week)].map(([id, x]) => [id, x.line]));
}

/** The sessions Arnold's proposal leaves out. */
export const leftOutOf = (week: RunWeekResponse): Set<string> =>
  new Set(
    (week.notes ?? []).flatMap((n) =>
      n.code === "session_dropped" && n.session_id ? [n.session_id] : [],
    ),
  );

/**
 * The plan's run days as they count this week. What the plan itself holds
 * stands behind it, once, so the two never read as two answers.
 */
export function withRunWeek(plan: Plan, week: RunWeekResponse): Plan {
  const lines = runsBySession(week);
  const leftOut = leftOutOf(week);
  return {
    ...plan,
    days: plan.days.map((day) => {
      if (day.kind !== "run" || !day.exercises.length) return day;
      const found = lines.get(day.id);
      if (!found && !leftOut.has(day.id)) return day;
      const at = Math.max(
        0,
        day.exercises.findIndex((e) => e.name === "Dauer"),
      );
      const planned =
        (day.planDuration ?? day.exercises[at]!.detail)?.replace(/\.$/, "") ??
        null;
      const type = day.runType as RunType | undefined;
      // This week's run may be of another kind (e.g. easy after little running).
      const other =
        found && type && found.run.run_type !== type
          ? RUN_CARD_TEXT[found.run.run_type].title
          : null;
      const inPlan = [
        other && type ? RUN_CARD_TEXT[type].title : null,
        planned === found?.minutes?.replace(/\.$/, "") ? null : planned,
      ].filter((p) => p !== null);
      const note = [
        other ? `Diese Woche: ${other}.` : null,
        inPlan.length ? `Im Plan: ${inPlan.join(", ")}.` : null,
      ]
        .filter((p) => p !== null)
        .join(" ");
      const out = "Diese Woche nicht eingeplant";
      return {
        ...day,
        ...(other ? { focus: `Diese Woche: ${other}` } : {}),
        ...(found ? {} : { focus: out }),
        summary: found?.minutes ?? day.planDuration ?? day.summary,
        exercises: day.exercises.map((e, i) =>
          i === at
            ? { ...e, detail: found?.line ?? out, note: note || e.note }
            : e,
        ),
      };
    }),
  };
}
