/**
 * The two cards that wait for the user's yes: the plan change (open draft
 * against the active plan, `compare_plan_versions`) and the adjustment for a
 * while (`get_plan_adjustments`). Mapping only; what changed is decided by
 * the server.
 */
import { formatShortDay } from "../../shared/arnold-format.js";
import {
  isRebuild,
  planChangeCount,
  planChangeGroups,
  planWeekRows,
  type PlanChangeGroup,
} from "../../shared/plan-change-rows.js";
import type {
  PlanAdjustmentList,
  PlanAdjustmentView,
} from "../../shared/plan-adjustment-contract.js";
import type {
  PlanAdjustmentEffect,
  PlanContext,
  PlanValidationResult,
  PlanVersionComparison,
  TrainingPlanVersionSummary,
} from "../../shared/plan-contract.js";
import type { WatchDelivery } from "../../shared/watch-contract.js";
import { confirmBlockersOf, findingsAndWishes } from "./plan-v2.js";

export type PlanChangeCandidate =
  | { kind: "none"; reason: "no_active" | "no_draft" }
  | {
      kind: "compare";
      from: string;
      draft: TrainingPlanVersionSummary;
    };

/** The newest open draft against the active plan, or why there is none. */
export function planChangeCandidate(context: PlanContext): PlanChangeCandidate {
  const active = context.active_plan_version_id;
  if (!active) return { kind: "none", reason: "no_active" };
  const draft = context.drafts[0];
  if (!draft) return { kind: "none", reason: "no_draft" };
  return { kind: "compare", from: active, draft };
}

export type PlanChangeModel = {
  name: string;
  versionNo: number;
  planVersionId: string;
  rowRevision: number;
  openDrafts: number;
  groups: PlanChangeGroup[];
  /** The new week in short, after a rebuild; else empty. */
  week: ReturnType<typeof planWeekRows>;
  /** Which of the user's days a rebuild kept and which not. */
  keptDays: string[];
  /** What taking it over does to an adjustment for a while. */
  adjustments: PlanAdjustmentEffect[];
  /** Why the draft cannot be taken over as it is; empty when it can. */
  blockers: string[];
  /** What the check points out without blocking. */
  hints: string[];
  canWrite: boolean;
};

/** True while the plan taken over does not count yet: an adjustment goes on. */
export const waitsForAdjustment = (effects: readonly PlanAdjustmentEffect[]) =>
  effects.some((e) => e.outcome === "unchanged" && e.running);

const effectsNote = (effects: readonly PlanAdjustmentEffect[] = []) =>
  effects.map((e) => ` ${e.message}`).join("");

const BLOCKED =
  "Dieser Entwurf lässt sich so nicht übernehmen. Lass ihn dir von Arnold im Chat anpassen.";

/** The server's own check of the draft, in the words it uses. */
export function checkOf(validation: PlanValidationResult | null | undefined) {
  if (!validation) return { blockers: [], hints: [] };
  const reasons = validation.activatable ? [] : confirmBlockersOf(validation);
  const found = findingsAndWishes(
    (validation.findings ?? []).filter((f) => f.class === "hint"),
    [],
  ).findings.map((f) => f.message);
  const other = [
    ...validation.warnings,
    ...validation.recommendations.filter((r) => r.code !== "PLAN_RULE_HINT"),
  ].map((i) => i.message);
  return {
    blockers: validation.activatable || reasons.length ? reasons : [BLOCKED],
    hints: [...new Set([...found, ...other])],
  };
}

/** Null when the draft does not differ from the active plan. */
export function planChangeModel(
  context: PlanContext,
  comparison: PlanVersionComparison,
  validation?: PlanValidationResult,
): PlanChangeModel | null {
  if (comparison.changes.length === 0) return null;
  const to = comparison.to;
  return {
    name: to.name,
    versionNo: to.version_no,
    planVersionId: to.plan_version_id,
    rowRevision: to.row_revision,
    openDrafts: context.drafts.length,
    groups: planChangeGroups(comparison.changes),
    week: isRebuild(comparison.changes)
      ? planWeekRows(comparison.week ?? [])
      : [],
    keptDays: comparison.kept_days ?? [],
    adjustments: comparison.adjustments ?? [],
    ...checkOf(validation),
    canWrite: context.can_write,
  };
}

/**
 * What the chat is told about the plan change card (DataLLM): the card's taps
 * reach the model only this way.
 */
export function planChangeNote(model: PlanChangeModel): string {
  const count = planChangeCount(model.groups);
  return `Plan-Änderungskarte: Der Entwurf „${model.name}“ mit ${count} ${count === 1 ? "Änderung" : "Änderungen"} ist noch nicht übernommen. ${
    model.blockers.length
      ? `Er lässt sich so nicht übernehmen: ${model.blockers.join(" ")}`
      : "Nur der Klick des Nutzers auf „Übernehmen“ oder ein ausdrückliches Ja im Chat aktiviert ihn."
  }${effectsNote(model.adjustments)}`;
}

export const planDecisionNote = (
  decision: "applied" | "declined",
  model: Pick<PlanChangeModel, "name"> & {
    adjustments?: readonly PlanAdjustmentEffect[];
  },
) =>
  decision === "applied"
    ? `Plan-Änderungskarte: Der Nutzer hat soeben in der Karte „Übernehmen“ getippt. „${model.name}“ ist gespeichert und ${waitsForAdjustment(model.adjustments ?? []) ? "übernommen" : "gilt jetzt als aktiver Plan"}. Nicht noch einmal bestätigen oder aktivieren.${effectsNote(model.adjustments)}`
    : `Plan-Änderungskarte: Der Nutzer hat soeben in der Karte „Nicht übernehmen“ getippt. Der Entwurf „${model.name}“ ist verworfen, der bisherige Plan gilt weiter.`;

/**
 * Exactly the version and revision on screen: the server refuses a draft that
 * was edited in the meantime.
 */
export function applyPlanInput(model: PlanChangeModel, requestId: string) {
  return {
    request_id: requestId,
    plan_version_id: model.planVersionId,
    expected_row_revision: model.rowRevision,
    confirmation: {
      plan_version_id: model.planVersionId,
      row_revision: model.rowRevision,
      confirmed: true,
    },
  };
}

export function declinePlanInput(model: PlanChangeModel, requestId: string) {
  return {
    request_id: requestId,
    plan_version_id: model.planVersionId,
    expected_row_revision: model.rowRevision,
  };
}

export const STALE_CODES = ["REVISION_CONFLICT", "STALE_CONFIRMATION"];

/** Whether the saved plan is on the watch; null says nothing about it. */
export function watchLine(watch: WatchDelivery | undefined): string | null {
  if (watch === "delivered") return "Der Plan ist auf deiner Uhr.";
  if (watch === "pending")
    return "Die Uhr bekommt den Plan beim nächsten Verbinden.";
  return null;
}

/* ------------------------------------------------- adjustment for a while */

/** Newest draft first, then the running one, then the next confirmed. */
export function pickAdjustment(
  list: PlanAdjustmentList,
): PlanAdjustmentView | null {
  const views = list.adjustments;
  const drafts = views
    .filter((v) => v.adjustment.status === "draft")
    .sort((a, b) =>
      b.adjustment.created_at_utc.localeCompare(a.adjustment.created_at_utc),
    );
  return (
    drafts[0] ??
    views.find((v) => v.running) ??
    views.find((v) => v.adjustment.status === "confirmed") ??
    null
  );
}

export type AdjustmentModel = {
  id: string;
  rowRevision: number;
  status: PlanAdjustmentView["adjustment"]["status"];
  title: string;
  period: string;
  sessions: { key: string; label: string; value: string }[];
  groups: PlanChangeGroup[];
  /** Sessions that stay longer than the minutes asked for. */
  tooLong: string[];
  hints: string[];
  back: string;
  /** "Gilt jetzt" or "Gilt ab Mo. 24.11." once confirmed. */
  confirmedText: string;
};

function title(view: PlanAdjustmentView): string {
  const { kind, reason, lighter, minutes_per_session } = view.adjustment;
  // One day that is not "today" is neither a week nor "for a while".
  const oneDay =
    kind === "range" &&
    view.adjustment.start_date_local === view.adjustment.end_date_local;
  if (lighter && oneDay) return "Ein leichterer Tag";
  if (lighter) return kind === "today" ? "Heute leichter" : "Leichtere Woche";
  if (kind === "today") return "Heute kürzer";
  if (kind === "week") return "Diese Woche";
  if (kind === "month") return "Diesen Monat: Stand halten";
  if (reason) return reason;
  if (oneDay)
    return minutes_per_session === null
      ? "Ein anderer Tag"
      : "Ein kürzerer Tag";
  return "Für eine Weile";
}

/** The minutes a session should fit: asked for, or the month's 30. */
function tooLong(view: PlanAdjustmentView): string[] {
  const { minutes_per_session, kind } = view.adjustment;
  const target = minutes_per_session ?? (kind === "month" ? 30 : null);
  if (target === null) return [];
  return view.sessions
    .filter((s) => s.minutes !== null && s.minutes > target)
    .map(
      (s) =>
        `${s.session_name} dauert etwa ${s.minutes} Minuten, nicht ${target}. Kürzer kann Arnold die Einheit nicht sicher machen.`,
    );
}

export function adjustmentModel(view: PlanAdjustmentView): AdjustmentModel {
  const a = view.adjustment;
  const start = a.start_date_local;
  const end = a.end_date_local;
  return {
    id: a.plan_adjustment_id,
    rowRevision: a.row_revision,
    status: a.status,
    title: title(view),
    period:
      start === end
        ? `Nur ${formatShortDay(start)}`
        : `${formatShortDay(start)} bis ${formatShortDay(end)}`,
    sessions: view.sessions.map((s) => ({
      key: s.session_id,
      label: s.session_name,
      value: [
        `${s.exercises.length} ${s.exercises.length === 1 ? "Übung" : "Übungen"}`,
        s.minutes === null ? null : `ca. ${s.minutes} Min.`,
      ]
        .filter(Boolean)
        .join(" · "),
    })),
    groups: planChangeGroups(view.changes),
    tooLong: tooLong(view),
    hints: [
      ...(view.spared_hints ?? []),
      a.lighter
        ? "Gleiche Übungen, etwa halb so viele Sätze. Arnold steigert in dieser Zeit nichts; danach geht es weiter wie davor."
        : null,
      view.runs_unchanged
        ? "Deine geplanten Läufe bleiben, wie sie sind."
        : null,
      view.capped ? "Länger als 56 Tage geht eine Anpassung nicht." : null,
    ].filter((h): h is string => h !== null),
    back: `Ab ${formatShortDay(view.normal_from)} gilt wieder dein normaler Plan.`,
    confirmedText: view.running
      ? "Gilt jetzt"
      : `Gilt ab ${formatShortDay(start)}`,
  };
}

/** What the chat is told about the adjustment card (DataLLM). */
export function adjustmentNote(model: AdjustmentModel): string {
  const which = `Anpassungskarte: „${model.title}“ (${model.period})`;
  if (model.status === "confirmed")
    return `${which} ist vom Nutzer bestätigt und gespeichert. ${model.confirmedText}. Nicht noch einmal anlegen oder bestätigen. ${model.back}`;
  if (model.status === "cancelled")
    return `${which} ist vom Nutzer abgesagt. Es gilt der normale Plan; nicht bestätigen.`;
  return [
    `${which} ist ein Entwurf und noch nicht wirksam.`,
    ...model.tooLong,
    "Nur der Klick des Nutzers oder ein ausdrückliches Ja im Chat bestätigt sie.",
  ].join(" ");
}

export const adjustmentInput = (model: AdjustmentModel, requestId: string) => ({
  request_id: requestId,
  plan_adjustment_id: model.id,
  expected_row_revision: model.rowRevision,
});
