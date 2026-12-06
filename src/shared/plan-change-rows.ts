import { PLAN_RULES } from "../analytics/plan-rules/codes.js";
import type { PlanChange } from "./plan-contract.js";
import { rowLabels } from "./plan-item-fields.js";

/**
 * Turns the server's plan comparison into the rows of the change card.
 *
 * Pure and free of I/O: the comparison (`compare_plan_versions`) already says
 * what changed, this only decides how one change reads as "label: before →
 * after". The card shows the rows and does no arithmetic of its own.
 */
export type PlanChangeRow = {
  key: string;
  label: string;
  before: string;
  after: string;
};

const NOT_THERE = "nicht dabei";
const GONE = "entfällt";
const UNSET = "nicht gesetzt";

const FIELD_LABEL: Record<string, string> = {
  split_key: "Split",
  goal_key: "Trainingsziel",
  days_per_week: "Trainingstage pro Woche",
  // The position fields come from the register.
  ...rowLabels(),
  // Mobility sessions (ARN-MOB).
  minutes: "Dauer",
  placement: "Platz",
  exercise_ids: "Übungen",
};

/**
 * Mobility sessions arrive as session changes; only their label says so, and
 * it always starts with the noun. Reading it here keeps the contract's change
 * kinds as they are.
 */
const mobilityNoun = (change: PlanChange) =>
  change.label.startsWith("Morgenroutine")
    ? "Morgenroutine"
    : change.label.startsWith("Mobility-Einheit")
      ? "Mobility-Einheit"
      : null;

const position = (value: string | null) =>
  value === null ? UNSET : `Position ${value}`;

/**
 * An exception by the rule it lifts. The comparison carries the rule's code
 * and the scope with its ids; neither belongs on a card.
 */
function exceptionRule(change: PlanChange): string {
  const rule =
    PLAN_RULES.find((r) => r.code === change.field)?.text_de ??
    "Auf deinen Wunsch";
  return change.session_name ? `${change.session_name}: ${rule}` : rule;
}

function row(change: PlanChange, index: number): PlanChangeRow {
  const key = `${index}-${change.kind}`;
  const session = change.session_name ?? "Plan";
  const fallbackLabel = change.exercise_name
    ? `${session} · ${change.exercise_name}`
    : session;
  const field = change.field ? (FIELD_LABEL[change.field] ?? change.field) : "";
  switch (change.kind) {
    case "plan_renamed":
      return {
        key,
        label: "Planname",
        before: change.before ?? UNSET,
        after: change.after ?? UNSET,
      };
    case "plan_metadata_changed":
      return {
        key,
        label: field || "Plan",
        before: change.before ?? UNSET,
        after: change.after ?? UNSET,
      };
    case "session_added":
      return {
        key,
        label: mobilityNoun(change)
          ? `Neue ${mobilityNoun(change)}`
          : "Neuer Trainingstag",
        before: NOT_THERE,
        after: change.after ?? session,
      };
    case "session_removed":
      return {
        key,
        label: mobilityNoun(change) ?? "Trainingstag",
        before: change.before ?? session,
        after: GONE,
      };
    case "session_renamed":
      return {
        key,
        label: mobilityNoun(change)
          ? `${mobilityNoun(change)} umbenannt`
          : "Trainingstag umbenannt",
        before: change.before ?? UNSET,
        after: change.after ?? UNSET,
      };
    case "session_reordered":
      return {
        key,
        label: `${session} verschoben`,
        before: position(change.before),
        after: position(change.after),
      };
    case "exercise_added":
      return {
        key,
        label: session,
        before: NOT_THERE,
        after: change.after ?? change.exercise_name ?? UNSET,
      };
    case "exercise_removed":
      return {
        key,
        label: session,
        before: change.before ?? change.exercise_name ?? UNSET,
        after: GONE,
      };
    case "exercise_replaced":
      return {
        key,
        label: session,
        before: change.before ?? UNSET,
        after: change.after ?? UNSET,
      };
    case "exercise_reordered":
      return {
        key,
        label: fallbackLabel,
        before: position(change.before),
        after: position(change.after),
      };
    case "override_recorded":
      return {
        key,
        label: "Ausnahme gespeichert",
        before: NOT_THERE,
        after: exceptionRule(change),
      };
    case "override_removed":
      return {
        key,
        label: "Ausnahme entfernt",
        before: exceptionRule(change),
        after: GONE,
      };
    case "superset_changed":
      return {
        key,
        label: `${fallbackLabel} · Supersatz geändert`,
        before: change.before ?? UNSET,
        after: change.after ?? UNSET,
      };
    case "targets_changed":
    case "execution_changed":
      return {
        key,
        label: field ? `${fallbackLabel} · ${field}` : fallbackLabel,
        before: change.before ?? UNSET,
        after: change.after ?? UNSET,
      };
  }
}

export function planChangeRows(
  changes: readonly PlanChange[],
): PlanChangeRow[] {
  return changes.map(row);
}
