/**
 * The exercises around the runs of a plan as cards, tools and the plan check
 * read them. `src/analytics/running/run-routine.ts` decides them; this module
 * only finds the plan a run belongs to and words the answer for the chat.
 * Pure, nothing is stored.
 */
import {
  runRoutine,
  runRoutineContext,
} from "../../analytics/running/run-routine.js";
import { weekdayOf } from "../../analytics/running/index.js";
import type {
  ArnoldDataset,
  ArnoldPlanVersion,
  ArnoldRun,
  ArnoldWorkout,
} from "../../shared/arnold-schema-v1.js";
import type { PlanRunSession } from "../../shared/plan-contract.js";
import type { RunRoutine, RunRoutinePart } from "../../shared/run-contract.js";
import { runCardName } from "../../shared/run-card-text.js";
import { activeRunPlan } from "./week.js";

type Scaffold = ArnoldPlanVersion["week_scaffold"] | null;
type Session = Pick<
  PlanRunSession,
  "session_id" | "session_name" | "run_type" | "status"
> &
  Partial<Pick<PlanRunSession, "placement" | "is_race">>;

/** The routine of each active run of a plan; empty for a plan without. */
export function planRunRoutines(
  scaffold: Scaffold | undefined,
  sessions: readonly Session[] | undefined,
): { session: Session; routine: RunRoutine }[] {
  const context = runRoutineContext(scaffold);
  if (context === null) return [];
  return (sessions ?? [])
    .filter((s) => s.status === "active")
    .map((session) => ({
      session,
      routine: runRoutine(
        {
          run_type: session.run_type,
          is_race: session.is_race ?? false,
          after_strength: session.placement === "after_strength",
        },
        context,
      ),
    }));
}

/** Runs with the same routine share an entry, so an answer says it once. */
export function groupedRunRoutines(
  scaffold: Scaffold | undefined,
  sessions: readonly Session[] | undefined,
): { sessions: Session[]; routine: RunRoutine }[] {
  const groups = new Map<
    string,
    { sessions: Session[]; routine: RunRoutine }
  >();
  for (const { session, routine } of planRunRoutines(scaffold, sessions)) {
    const key = JSON.stringify(routine);
    const group = groups.get(key);
    if (group) group.sessions.push(session);
    else groups.set(key, { sessions: [session], routine });
  }
  return [...groups.values()];
}

/**
 * The routine of one planned run. It belongs to the plan the run came from; a
 * single run planned in the chat takes the person from the active run plan.
 * Null for a run that is not planned any more and for a plan without routine.
 */
export function routineOfPlannedRun(
  data: ArnoldDataset,
  workout: ArnoldWorkout,
  run: ArnoldRun,
): RunRoutine | null {
  if (workout.status !== "planned") return null;
  const plan =
    workout.plan_version_id === null
      ? activeRunPlan(data)?.plan
      : data.plans.find((p) => p.plan_version_id === workout.plan_version_id);
  const context = runRoutineContext(plan?.week_scaffold);
  if (context === null) return null;
  const session = data.planRunSessions.find(
    (s) =>
      s.plan_version_id === workout.plan_version_id &&
      s.session_id === workout.session_id,
  );
  return runRoutine(
    {
      run_type: run.run_type,
      is_race: session?.is_race ?? false,
      // Moved to another day it no longer follows the strength training.
      after_strength:
        session?.placement === "after_strength" &&
        (session.preferred_weekday === null ||
          session.preferred_weekday === weekdayOf(workout.workout_date_local)),
    },
    context,
  );
}

/** The routine of a run session of a plan, before it is a planned run. */
export const routineOfSession = (
  data: ArnoldDataset,
  session: Session & { plan_version_id: string },
): RunRoutine | null =>
  planRunRoutines(
    data.plans.find((p) => p.plan_version_id === session.plan_version_id)
      ?.week_scaffold,
    [session],
  )[0]?.routine ?? null;

const listed = (part: RunRoutinePart) =>
  `${part.minutes} Min. (${part.items
    .map((i) => `${i.name} ${i.seconds} s${i.sides === 2 ? " je Seite" : ""}`)
    .join(", ")})`;

const WHEN = {
  run_in: "nach dem Einlaufen",
  easy_start: "nach den ersten lockeren Minuten",
  strides: "vor den Steigerungen",
} as const;

/** One routine in words: the chat only reads it out. */
export function runRoutineText(routine: RunRoutine): string {
  return [
    routine.before
      ? `vorher ${listed(routine.before)}`
      : "vorher nichts, vom Krafttraining schon warm",
    ...(routine.drills
      ? [`${WHEN[routine.drills.when]} Lauf-ABC ${listed(routine.drills)}`]
      : []),
    `danach freiwillig ${listed(routine.after)}`,
  ].join("; ");
}

/** The routines of a plan's runs for the text of an answer; "" without. */
export function planRunRoutineText(
  scaffold: Scaffold | undefined,
  sessions: readonly Session[] | undefined,
): string {
  const groups = groupedRunRoutines(scaffold, sessions);
  if (!groups.length) return "";
  const lines = groups.map(
    (g) =>
      `${g.sessions.map((s) => runCardName(s.session_name, s.run_type)).join(", ")}: ${runRoutineText(g.routine)}.`,
  );
  return `\nRund um die Läufe (kommt zur Laufzeit dazu): ${lines.join(" ")}`;
}
