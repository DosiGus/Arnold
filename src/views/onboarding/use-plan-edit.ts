import { useCallback, useMemo, useRef, useState } from "react";
import {
  OnboardingStateSchema,
  type OnboardingState,
} from "../../shared/onboarding-contract.js";
import {
  PlanWriteResponseSchema,
  type PlanEdit as ContractPlanEdit,
  type PlanValidationResult,
  type PlanWriteResponse,
  type TrainingPlanVersion,
} from "../../shared/plan-contract.js";
import {
  PLAN_RULE_CODES_HARD,
  PLAN_RULE_CODES_OVERRIDABLE,
} from "../../analytics/planner/constants.js";
import { cardWords } from "../../shared/card-words.js";
import { broughtHints, ruleFromDetails } from "../model/plan-v2.js";
import {
  ArnoldCallError,
  HostCallError,
  newRequestId,
  useArnoldTool,
} from "../arnold-client.js";

/** One operation of `update_plan_draft`. */
export type PlanEdit = ContractPlanEdit;

/**
 * The draft a write goes against: version, the revision it expects and the
 * plan as it stood then (to tell whether a conflict touched the same place).
 */
export type DraftRef = {
  plan_version_id: string;
  row_revision: number;
  plan?: TrainingPlanVersion;
  /** The server's check of exactly this state, where it is known. */
  validation?: PlanValidationResult | null;
};

/** What the server's check says after the last change. */
export type Checked = {
  validation: PlanValidationResult | null;
  /** Hints the change brought (`broughtHints`). */
  brought: string[];
};
export const UNCHECKED: Checked = { validation: null, brought: [] };

/**
 * The server's own reason for a refusal, when it reads as a sentence for the
 * user: German, and without tool names, codes or revision numbers.
 */
export function serverReason(e: unknown): string | null {
  if (!(e instanceof ArnoldCallError)) return null;
  // Looked at as sent: cleaning would hide the very words that rule it out.
  if (/[a-z]+_[a-z_]+|\bRevision\b|\bMCP\b/.test(e.message)) return null;
  const text = cardWords(e.message).trim();
  if (text.length < 8) return null;
  return /[.!?]$/.test(text) ? text : `${text}.`;
}

const NOT_EDITABLE = "Dieser Plan lässt sich hier nicht mehr ändern.";
const DOES_NOT_FIT = "Diese Änderung passt so nicht in den Plan.";

/** The way on for the two refusals that do not name one themselves. */
export const nextStepOf = (error: string): string | undefined =>
  error === DOES_NOT_FIT
    ? "Wähle etwas anderes oder sag mir im Chat, was du vorhast."
    : error === NOT_EDITABLE
      ? "Öffne die Karte im Chat neu."
      : undefined;

/** What the user reads when a change could not be stored. */
export function editErrorText(e: unknown): string {
  if (e instanceof HostCallError) return e.message;
  const code = e instanceof ArnoldCallError ? e.code : "UNKNOWN";
  if (e instanceof ArnoldCallError && code === "PLAN_INVALID") {
    // Planner v2: the refusal names the rule and says if an exception goes.
    const rule = ruleFromDetails(e.details);
    if (rule) {
      const ending = (
        PLAN_RULE_CODES_OVERRIDABLE as readonly string[]
      ).includes(rule.code)
        ? "Wenn du es trotzdem willst, sag im Chat, warum: Dann speichere ich es als Ausnahme."
        : (PLAN_RULE_CODES_HARD as readonly string[]).includes(rule.code)
          ? "Dafür gibt es keine Ausnahme."
          : "";
      return `Das geht so nicht: ${rule.text} ${ending}`.trim();
    }
  }
  switch (code) {
    case "OVERRIDE_NOT_ALLOWED":
      return "Für diese Regel gibt es keine Ausnahme.";
    case "OVERRIDE_REASON_MISSING":
      return "Für eine Ausnahme brauche ich deinen Grund in eigenen Worten. Sag ihn im Chat.";
    case "OVERRIDE_LIMIT_EXCEEDED":
      return "Du hast schon fünf Ausnahmen gespeichert. Nimm zuerst eine zurück.";
    case "INVALID_HOLD":
      return "Eine Halteübung zählt in Sekunden, nicht in Wiederholungen. So passt das nicht.";
    case "INVALID_SUPERSET":
      return "Diese Übungen lassen sich nicht als Supersatz verbinden.";
    case "CARDIO_EDIT_INVALID":
      return e instanceof Error && e.message.includes("liegt schon die Cardio")
        ? "An diesem Tag liegt schon dein Cardio. Wähle einen anderen Tag."
        : "So passt die Cardio-Einheit nicht in den Plan.";
    case "REVISION_CONFLICT":
    case "STALE_CONFIRMATION":
      return "Der Plan wurde gerade an anderer Stelle geändert. Du siehst jetzt den aktuellen Stand, bitte versuch es noch einmal.";
    case "PLAN_NOT_EDITABLE":
    case "INVALID_STATUS_TRANSITION":
      return NOT_EDITABLE;
    case "PLAN_ITEM_NOT_FOUND":
    case "SESSION_NOT_FOUND":
    case "PLAN_VERSION_NOT_FOUND":
    case "PLAN_NOT_FOUND":
      return "Diese Übung gibt es im Plan nicht mehr. Du siehst jetzt den aktuellen Stand.";
    case "VALIDATION_ERROR":
    case "PLAN_INVALID":
    case "EXERCISE_NOT_FOUND":
    case "EXERCISE_AMBIGUOUS":
      // The server says what does not fit; that is what the user needs.
      return serverReason(e) ?? DOES_NOT_FIT;
    case "AUTH_REQUIRED":
    case "PERMISSION_DENIED":
      return "Du bist nicht mehr angemeldet. Bitte öffne Arnold neu.";
    default:
      if (!(e instanceof ArnoldCallError))
        return "In der Karte ist etwas schiefgegangen. Versuch es noch einmal. Hilft das nicht, öffne die Karte im Chat neu.";
      return (
        serverReason(e) ??
        "Das hat nicht geklappt. Bitte versuch es noch einmal."
      );
  }
}

const isConflict = (e: unknown) =>
  e instanceof ArnoldCallError && e.code === "REVISION_CONFLICT";

/** What one edit writes over, as it stands in a plan; null: unknown. */
function touchedBy(plan: TrainingPlanVersion, edit: PlanEdit): unknown {
  const items = plan.sessions.flatMap((s) => s.exercises);
  switch (edit.type) {
    case "update_plan_exercise_targets":
    case "update_plan_exercise_execution":
    case "replace_plan_exercise":
    case "remove_plan_exercise":
      return items.find((i) => i.plan_item_id === edit.plan_item_id) ?? null;
    case "reorder_plan_exercises":
      return (
        plan.sessions
          .find((s) => s.session_id === edit.session_id)
          ?.exercises.map((i) => i.plan_item_id) ?? null
      );
    // A move depends on what lies on every day.
    case "set_session_weekday":
      return [
        ...plan.sessions,
        ...(plan.run_sessions ?? []),
        ...(plan.cardio_sessions ?? []),
      ].map((s) => [s.session_id, s.preferred_weekday ?? null]);
    case "set_cardio_finisher":
      return plan.sessions.map((s) => [
        s.session_id,
        s.cardio_finisher_min ?? null,
      ]);
    case "update_cardio_session":
      return (
        plan.cardio_sessions?.find((s) => s.session_id === edit.session_id) ??
        null
      );
    default:
      return null;
  }
}

/**
 * Whether the edits may be sent again on the newer draft: only when what they
 * write over is as the user saw it. Estimating fills empty weights only.
 */
export function stillApplies(
  seen: DraftRef,
  fresh: DraftRef,
  edits: PlanEdit[],
): boolean {
  if (seen.plan_version_id !== fresh.plan_version_id) return false;
  return edits.every((edit) => {
    if (edit.type === "estimate_plan_loads") return true;
    if (!seen.plan || !fresh.plan) return false;
    const before = touchedBy(seen.plan, edit);
    return (
      before !== null &&
      JSON.stringify(before) === JSON.stringify(touchedBy(fresh.plan, edit))
    );
  });
}

/**
 * The edit queue without React, so it can be tested on its own: calls run
 * one after another; one call is one revision; a revision conflict reads the
 * current draft and retries once, if what the edit writes over is unchanged
 * (otherwise it says so); after every call the card reloads.
 */
export function createPlanEditor(io: {
  /** The draft as the card knows it now. */
  draft: () => DraftRef | null;
  /** The draft as the server has it now (for the one retry). */
  readDraft: () => Promise<DraftRef | null>;
  write: (args: {
    request_id: string;
    plan_version_id: string;
    expected_row_revision: number;
    edits: PlanEdit[];
  }) => Promise<PlanWriteResponse>;
  reload: () => Promise<void>;
  requestId?: () => string;
  onPending: (pending: boolean) => void;
  onError: (text: string | null) => void;
  onChecked?: (checked: Checked) => void;
}) {
  const id = io.requestId ?? newRequestId;
  let queue: Promise<unknown> = Promise.resolve();
  let running = 0;
  // The newest revision this editor wrote, ahead of the card's reload.
  let written: DraftRef | null = null;

  const current = (): DraftRef | null => {
    const known = io.draft();
    if (!known) return written;
    if (
      written &&
      written.plan_version_id === known.plan_version_id &&
      written.row_revision > known.row_revision
    )
      return written;
    return known;
  };

  const send = async (draft: DraftRef, edits: PlanEdit[]) => {
    const before =
      draft.validation ??
      (written?.plan_version_id === draft.plan_version_id
        ? written.validation
        : null);
    const res = await io.write({
      request_id: id(),
      plan_version_id: draft.plan_version_id,
      expected_row_revision: draft.row_revision,
      edits,
    });
    if (!res.ok)
      throw new ArnoldCallError(
        "update_plan_draft",
        res.error?.code ?? "TOOL_ERROR",
        res.error?.message ?? "",
      );
    const plan = res.result?.plan;
    const validation = res.result?.validation ?? null;
    if (plan)
      written = {
        plan_version_id: plan.version.plan_version_id,
        row_revision: plan.version.row_revision,
        plan: plan.version,
        validation,
      };
    io.onChecked?.({
      validation,
      brought: broughtHints(before, validation),
    });
  };

  const one = async (edits: PlanEdit[]): Promise<boolean> => {
    let ok = false;
    try {
      const draft = current();
      if (!draft)
        throw new ArnoldCallError("update_plan_draft", "PLAN_NOT_FOUND", "");
      try {
        await send(draft, edits);
      } catch (e) {
        if (!isConflict(e)) throw e;
        const fresh = await io.readDraft();
        if (!fresh || !stillApplies(draft, fresh, edits)) throw e;
        written = fresh;
        await send(fresh, edits);
      }
      ok = true;
      io.onError(null);
    } catch (e) {
      io.onError(editErrorText(e));
    }
    // Success or not, the card shows the server's state afterwards.
    try {
      await io.reload();
    } catch {
      // The next read repairs it; the edit's own outcome stands.
    }
    return ok;
  };

  return {
    edit(edits: PlanEdit[]): Promise<boolean> {
      running += 1;
      io.onPending(true);
      const next = queue.then(() => one(edits));
      queue = next.catch(() => undefined);
      return next.finally(() => {
        running -= 1;
        if (running === 0) io.onPending(false);
      });
    },
  };
}

const draftOf = (state: OnboardingState | null): DraftRef | null =>
  state?.plan
    ? {
        plan_version_id: state.plan.plan_version_id,
        row_revision: state.plan.row_revision,
        plan: state.plan,
        validation: state.plan_validation,
      }
    : null;

/**
 * Edits the setup's plan proposal from the card (OBP-006): one call of
 * `update_plan_draft` per `edit`, queued, with a fresh request id each; the
 * card reloads its state after every call, so the next edit and "Plan
 * bestätigen" use the new revision.
 */
export function usePlanEdit(args: {
  state: OnboardingState;
  reload: () => Promise<void>;
}) {
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [checked, setChecked] = useState<Checked>(UNCHECKED);
  const writeTool = useArnoldTool("update_plan_draft", PlanWriteResponseSchema);
  const readTool = useArnoldTool("get_onboarding_state", OnboardingStateSchema);
  const latest = useRef(args);
  latest.current = args;
  const { call: write } = writeTool;
  const { call: read } = readTool;

  const editor = useMemo(
    () =>
      createPlanEditor({
        draft: () => draftOf(latest.current.state),
        readDraft: async () => draftOf(await read()),
        write: (a) => write(a),
        reload: () => latest.current.reload(),
        onPending: setPending,
        onError: setError,
        onChecked: setChecked,
      }),
    [write, read],
  );
  return {
    edit: editor.edit,
    pending,
    error,
    brought: checked.brought,
    clearError: useCallback(() => setError(null), []),
  };
}
