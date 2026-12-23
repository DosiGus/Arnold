/**
 * A new build keeps the days the user gave single strength sessions (owner,
 * 23.12.2026: "Tage bestimmt der Nutzer"). The planner lays the week out from
 * the answers, which know the training days but not which session goes on
 * which one. The version before knows it: a session that lies on another day
 * than its scaffold planned was moved by the user. Pure.
 */
import type { SessionTemplate } from "../../analytics/planner/types.js";
import {
  ArnoldPlanRunSessionSchema,
  type ArnoldPlanVersion,
} from "../../shared/arnold-schema-v1.js";
import type { TrainingPlanVersion } from "../../shared/plan-contract.js";
import { applyEdit, type DraftModel, type EditContext } from "./versioning.js";

export interface DayMove {
  session_id: string;
  weekday: number;
  /** The user's day; false for the session that makes room. */
  wished: boolean;
}

/**
 * What a session is recognised by in both plans: its place in the week when
 * the two weeks have the same sessions in the same order, else its kind where
 * that occurs once.
 */
function recognised(
  sessions: readonly SessionTemplate[],
  sameWeek: boolean,
): Map<string, SessionTemplate> {
  const once = sessions.filter(
    (s) =>
      sameWeek ||
      sessions.filter((o) => o.template === s.template).length === 1,
  );
  return new Map(once.map((s) => [sameWeek ? s.session_key : s.template, s]));
}

const sequence = (sessions: readonly SessionTemplate[]) =>
  sessions.map((s) => `${s.session_key}:${s.template}`).join();

/**
 * The moves that bring the new build (`model`, bound to its scaffold) to the
 * user's days. A session trades places with the one on its day, so the
 * training days stay those of the answers. Left out, so the build stays as planned:
 * a day without strength in the new week, a session that is not
 * clearly the same in both plans, two wishes for one day, and a day at
 * another place (the exercises were chosen for the equipment there).
 */
export function keptDayMoves(
  model: DraftModel,
  previous: ArnoldPlanVersion,
  version: Pick<TrainingPlanVersion, "sessions">,
): DayMove[] {
  const old = previous.week_scaffold;
  const next = model.plan.week_scaffold;
  if (old?.kind !== "planned" || next?.kind !== "planned") return [];
  const sameWeek =
    sequence(old.template.sessions) === sequence(next.template.sessions);
  const known = recognised(old.template.sessions, sameWeek);
  const wishes = [...recognised(next.template.sessions, sameWeek)].flatMap(
    ([key, planned]) => {
      const before = known.get(key);
      const session = version.sessions.find(
        (s) =>
          before !== undefined &&
          s.session_id === old.bindings[`s:${before.session_key}`] &&
          s.exercises.some((e) => e.status === "active"),
      );
      const weekday = session?.preferred_weekday ?? null;
      const session_id = next.bindings[`s:${planned.session_key}`];
      return weekday !== null &&
        weekday !== before!.weekday &&
        session_id !== undefined
        ? [{ session_id, weekday }]
        : [];
    },
  );

  const day = new Map(
    model.sessionOrder.map((id) => [
      id,
      model.sessionSettings.get(id)?.preferred_weekday ?? null,
    ]),
  );
  const placeOf = (weekday: number) =>
    next.template.days.find((d) => d.weekday === weekday)?.place ?? null;
  const wished = new Set<string>();
  const start = new Map(day);
  for (const { session_id, weekday } of wishes) {
    if (wishes.filter((w) => w.weekday === weekday).length > 1) continue;
    const from = day.get(session_id) ?? null;
    if (from === null) continue;
    if (from === weekday) {
      wished.add(session_id);
      continue;
    }
    const there = [...day].filter(([, d]) => d === weekday).map(([id]) => id);
    if (there.length !== 1 || placeOf(from) !== placeOf(weekday)) continue;
    day.set(there[0]!, from);
    day.set(session_id, weekday);
    wished.add(session_id);
  }
  return [...day].flatMap(([session_id, weekday]) =>
    weekday !== null && weekday !== start.get(session_id)
      ? [{ session_id, weekday, wished: wished.has(session_id) }]
      : [],
  );
}

/**
 * Applies the moves. A run after strength goes along with its session, as
 * with any move, unless the user named the days for running: then it stays
 * and follows the session that is there now.
 */
export function moveUnits(
  model: DraftModel,
  moves: readonly DayMove[],
  ctx: EditContext,
): void {
  for (const { session_id, weekday } of moves)
    applyEdit(
      model,
      {
        type: "set_session_weekday",
        session_id,
        preferred_weekday: weekday,
      },
      ctx,
    );
  const scaffold = model.plan.week_scaffold;
  if (
    scaffold?.kind !== "planned" ||
    !scaffold.profile.run?.run_weekdays?.length
  )
    return;
  for (const state of model.runSessions.values()) {
    const run = state.current;
    if (run.placement !== "after_strength") continue;
    const here = model.sessionOrder.filter(
      (id) =>
        model.sessionSettings.get(id)?.preferred_weekday ===
        run.preferred_weekday,
    );
    if (here.length === 1)
      state.current = ArnoldPlanRunSessionSchema.parse({
        ...run,
        after_session_id: here[0],
      });
  }
}
