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
import {
  applyEdit,
  nameWithoutDay,
  type DraftModel,
  type EditContext,
} from "./versioning.js";

export interface DayMove {
  session_id: string;
  weekday: number;
  /** The user's day; false for the session that makes room. */
  wished: boolean;
}

export interface KeptDays {
  /** Sessions that trade places among each other: taken over whole or not at all. */
  groups: {
    moves: DayMove[];
    /** Every session of it lay on this day before; false: a week the user never saw. */
    asBefore: boolean;
  }[];
  /** Days the user chose that have no place in the new week. */
  dropped: { name: string; weekday: number }[];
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
 * training days stay those of the answers. Dropped, so the build stays as
 * planned: a day without strength in the new week, a session that is not
 * clearly the same in both plans, two wishes for one day, and a day at
 * another place (the exercises were chosen for the equipment there).
 */
export function keptDayMoves(
  model: DraftModel,
  previous: ArnoldPlanVersion,
  version: Pick<TrainingPlanVersion, "sessions">,
): KeptDays {
  const out: KeptDays = { groups: [], dropped: [] };
  const old = previous.week_scaffold;
  const next = model.plan.week_scaffold;
  if (old?.kind !== "planned" || next?.kind !== "planned") return out;
  const sameWeek =
    sequence(old.template.sessions) === sequence(next.template.sessions);
  const known = recognised(old.template.sessions, sameWeek);
  const now = recognised(next.template.sessions, sameWeek);

  /** Where a session of the new build lay before. */
  const was = new Map<string, number>();
  const wishes: { session_id: string; name: string; weekday: number }[] = [];
  for (const planned of old.template.sessions) {
    const session = version.sessions.find(
      (s) =>
        s.session_id === old.bindings[`s:${planned.session_key}`] &&
        s.exercises.some((e) => e.status === "active"),
    );
    const weekday = session?.preferred_weekday ?? null;
    if (!session || weekday === null) continue;
    const key = sameWeek ? planned.session_key : planned.template;
    const same = known.has(key) ? now.get(key) : undefined;
    const session_id = same && next.bindings[`s:${same.session_key}`];
    if (session_id !== undefined) was.set(session_id, weekday);
    if (weekday === planned.weekday) continue;
    const name = nameWithoutDay(session.session_name);
    if (session_id === undefined) {
      // Only a kind of session the new week still has can be moved there.
      if (next.template.sessions.some((s) => s.template === planned.template))
        out.dropped.push({ name, weekday });
    } else wishes.push({ session_id, name, weekday });
  }

  const start = new Map(
    model.sessionOrder.map((id) => [
      id,
      model.sessionSettings.get(id)?.preferred_weekday ?? null,
    ]),
  );
  const day = new Map(start);
  const placeOf = (weekday: number) =>
    next.template.days.find((d) => d.weekday === weekday)?.place ?? null;
  const wished = new Set<string>();
  for (const { session_id, name, weekday } of wishes) {
    const from = day.get(session_id) ?? null;
    if (from === weekday) {
      wished.add(session_id);
      continue;
    }
    const there = [...day].filter(([, d]) => d === weekday).map(([id]) => id);
    if (
      from === null ||
      there.length !== 1 ||
      placeOf(from) !== placeOf(weekday) ||
      wishes.filter((w) => w.weekday === weekday).length > 1
    ) {
      out.dropped.push({ name, weekday });
      continue;
    }
    day.set(there[0]!, from);
    day.set(session_id, weekday);
    wished.add(session_id);
  }

  // Who takes whose day: each round of trades is one group.
  const done = new Set<string>();
  for (const [first, weekday] of day) {
    if (done.has(first) || weekday === start.get(first)) continue;
    const moves: DayMove[] = [];
    for (let id: string | undefined = first; id && !done.has(id);) {
      done.add(id);
      const to: number = day.get(id)!;
      moves.push({ session_id: id, weekday: to, wished: wished.has(id) });
      id = [...start].find(([, d]) => d === to)?.[0];
    }
    out.groups.push({
      moves,
      asBefore: moves.every((m) => was.get(m.session_id) === m.weekday),
    });
  }
  return out;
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
