/**
 * The stored week scaffold (ARN-WP W3-06, Handbuch 4.3 `StoredScaffold`).
 *
 * `buildStoredScaffold` plans the template from a planner profile, the
 * standard week from the template (`standardStateFor`: no lighter week, no
 * taper, no re-entry, independent of today) and the reference load, with a
 * hash over the profile (R-F77-01). `bindSessions` ties the template's
 * sessions, runs, cardio and mobility to the session ids of a plan version.
 * `scaffoldSummary` is what an answer may show. Pure up to `now`, which is
 * passed in; no tool calls this yet (W3-07a connects it).
 *
 * Profile content never throws: a template with `needs_input` or `conflict`
 * is returned as it is. A broken invariant (`PlannerInputError`) is thrown on
 * and becomes PLANNER_FAILED at the service; there is no fallback to v1.
 */
import { createHash } from "node:crypto";
import { candidatesFor } from "../../analytics/planner/candidates.js";
import {
  planTemplate,
  normalizedProfile,
} from "../../analytics/planner/template.js";
import {
  PLANNER_VERSION,
  PLAN_RULES_VERSION,
  SESSION_TIME_VERSION,
} from "../../analytics/planner/version.js";
import { planWeek, standardStateFor } from "../../analytics/planner/week.js";
import type {
  PlannerExercise,
  PlannerMode,
  PlannerProfile,
  PlannerState,
  StoredScaffold,
  StrengthRunnerSlotType,
  WeekTemplate,
} from "../../analytics/planner/types.js";
import type { ScaffoldSummary } from "../../shared/plan-contract.js";

export type PlannedScaffold = Extract<StoredScaffold, { kind: "planned" }>;
export type AnalysisScaffold = Extract<StoredScaffold, { kind: "analysis" }>;

/** JSON with sorted object keys, so equal content gives equal text. */
export function canonical(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonical).join(",")}]`;
  if (value !== null && typeof value === "object")
    return `{${Object.keys(value)
      .filter((k) => (value as Record<string, unknown>)[k] !== undefined)
      .sort()
      .map(
        (k) =>
          `${JSON.stringify(k)}:${canonical((value as Record<string, unknown>)[k])}`,
      )
      .join(",")}}`;
  return JSON.stringify(value);
}

/** `experience_months` only repeats an answer: a draft from before it stays valid. */
function answersOf(profile: PlannerProfile): PlannerProfile {
  if (!profile.run) return profile;
  const { experience_months: _months, ...run } = profile.run;
  return { ...profile, run };
}

/**
 * R-F77-01: sha256 over the canonical JSON of the profile, with the set
 * fields sorted first (Festlegungen zu 4.3 Nr. 4), so the order in which
 * answers arrived never changes the hash.
 */
export function inputsHash(profile: PlannerProfile): string {
  return createHash("sha256")
    .update(canonical(answersOf(normalizedProfile(profile))))
    .digest("hex");
}

/** The state of the standard week (Festlegungen zu 4.3 Nr. 2). */
export function standardState(
  template: WeekTemplate,
  plan_start_local: string,
): PlannerState {
  return standardStateFor(template, plan_start_local);
}

/** A plan without a planned scaffold (own plan, import): analysis mode. */
export function analysisScaffold(
  reason: AnalysisScaffold["reason"],
  now: Date,
): AnalysisScaffold {
  return {
    format: 1,
    kind: "analysis",
    reason,
    planner_version: PLANNER_VERSION,
    created_at_utc: now.toISOString(),
  };
}

export type ScaffoldBuild =
  | { status: "ok"; scaffold: PlannedScaffold; template: WeekTemplate }
  | { status: "needs_input" | "conflict"; template: WeekTemplate }
  | { status: "analysis"; scaffold: AnalysisScaffold };

/**
 * The stored scaffold of a profile: template, standard week, reference load
 * and hash; `bindings` stay empty until `bindSessions` knows the session ids.
 * `own_plan` and mode `analysis` give the analysis scaffold (F78).
 */
export function buildStoredScaffold(input: {
  profile: PlannerProfile;
  mode: PlannerMode;
  catalog: readonly PlannerExercise[];
  /** First local day of the plan; only its week counts. */
  plan_start_local: string;
  now: Date;
}): ScaffoldBuild {
  if (input.profile.path === "own_plan" || input.mode === "analysis")
    return {
      status: "analysis",
      scaffold: analysisScaffold("own_plan", input.now),
    };
  const profile = normalizedProfile(input.profile);
  const template = planTemplate(profile, input.mode, input.catalog);
  if (template.status !== "ok") return { status: template.status, template };
  const standard_week = planWeek(
    template,
    standardState(template, input.plan_start_local),
    profile,
  );
  return {
    status: "ok",
    template,
    scaffold: {
      format: 1,
      kind: "planned",
      planner_version: PLANNER_VERSION,
      rules_version: PLAN_RULES_VERSION,
      session_time_version: SESSION_TIME_VERSION,
      inputs_hash: inputsHash(profile),
      profile,
      template,
      standard_week,
      // Independent of lighter weeks, taper and exceptions; mobility 0 AU.
      reference_load_au: standard_week.planned_load_au,
      bindings: {},
      created_at_utc: input.now.toISOString(),
    },
  };
}

/** Session ids of a plan version per scaffold key. */
export interface SessionIds {
  /** session_key → session_id */
  strength?: Readonly<Record<string, string>>;
  /** run_slot_id → session_id */
  runs?: Readonly<Record<string, string>>;
  /** cardio_slot_id → session_id */
  cardio?: Readonly<Record<string, string>>;
  /** mobility_slot_id → session_id */
  mobility?: Readonly<Record<string, string>>;
}

/** A binding that does not fit the scaffold. Never stored. */
export class ScaffoldBindingError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ScaffoldBindingError";
  }
}

/**
 * The scaffold with its bindings: prefixes keep the four key spaces apart
 * ("s:", "r:", "c:", "m:", Handbuch 4.3). Fails closed: an unknown key or a
 * session id bound twice throws instead of storing a wrong binding.
 */
export function bindSessions(
  scaffold: PlannedScaffold,
  ids: SessionIds,
): PlannedScaffold {
  const t = scaffold.template;
  const spaces: Array<
    [string, Readonly<Record<string, string>> | undefined, Set<string>]
  > = [
    ["s", ids.strength, new Set(t.sessions.map((s) => s.session_key))],
    ["r", ids.runs, new Set(t.runs.map((r) => r.run_slot_id))],
    ["c", ids.cardio, new Set(t.cardio.map((c) => c.cardio_slot_id))],
    ["m", ids.mobility, new Set(t.mobility.map((m) => m.mobility_slot_id))],
  ];
  const bindings: Record<string, string> = {};
  const used = new Set<string>();
  for (const [prefix, map, known] of spaces)
    for (const [key, sessionId] of Object.entries(map ?? {})) {
      if (!known.has(key))
        throw new ScaffoldBindingError(
          `Unbekannter Schlüssel ${prefix}:${key} im Gerüst.`,
        );
      if (used.has(sessionId))
        throw new ScaffoldBindingError(
          `Einheit ${sessionId} ist doppelt gebunden.`,
        );
      used.add(sessionId);
      bindings[`${prefix}:${key}`] = sessionId;
    }
  return { ...scaffold, bindings };
}

/**
 * Places of the template that have no candidate in this catalog. Runner
 * types already used earlier in the week are passed on in session order,
 * the way the template and the brief count them.
 */
export function slotsWithoutCandidates(
  scaffold: PlannedScaffold,
  catalog: readonly PlannerExercise[],
): string[] {
  const used: StrengthRunnerSlotType[] = [];
  const empty: string[] = [];
  for (const session of scaffold.template.sessions) {
    for (const slot of session.slots)
      if (!candidatesFor(slot, scaffold.profile, catalog, used).length)
        empty.push(slot.slot_id);
    for (const slot of session.slots)
      if (slot.runner_slot_type !== null) used.push(slot.runner_slot_type);
  }
  return empty;
}

/** What an answer shows of a scaffold: days and leg load, never the profile. */
export function scaffoldSummary(
  stored: StoredScaffold,
  catalog?: readonly PlannerExercise[],
): ScaffoldSummary {
  if (stored.kind === "analysis")
    return { kind: "analysis", planner_version: stored.planner_version };
  return {
    kind: "planned",
    planner_version: stored.planner_version,
    days: stored.template.days.map((d) => ({
      weekday: d.weekday,
      leg_load: d.leg_load,
      session_key: d.session_key,
    })),
    ...(catalog
      ? { slots_without_candidates: slotsWithoutCandidates(stored, catalog) }
      : {}),
  };
}
