import { useCallback, useMemo, useRef, useState } from "react";
import {
  OnboardingStateSchema,
  type OnboardingState,
} from "../../shared/onboarding-contract.js";
import {
  PlanWriteResponseSchema,
  type PlanEdit as ContractPlanEdit,
  type PlanWriteResponse,
} from "../../shared/plan-contract.js";
import {
  PLAN_RULE_CODES_HARD,
  PLAN_RULE_CODES_OVERRIDABLE,
} from "../../analytics/planner/constants.js";
import { ruleFromDetails } from "../model/plan-v2.js";
import {
  ArnoldCallError,
  newRequestId,
  useArnoldTool,
} from "../arnold-client.js";

/** One operation of `update_plan_draft`. */
export type PlanEdit = ContractPlanEdit;

/** The draft a write goes against: version and the revision it expects. */
export type DraftRef = { plan_version_id: string; row_revision: number };

/** What the user reads when a change could not be stored. */
export function editErrorText(e: unknown): string {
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
      return "Dieser Plan lässt sich hier nicht mehr ändern.";
    case "PLAN_ITEM_NOT_FOUND":
    case "SESSION_NOT_FOUND":
    case "PLAN_VERSION_NOT_FOUND":
    case "PLAN_NOT_FOUND":
      return "Diese Übung gibt es im Plan nicht mehr. Du siehst jetzt den aktuellen Stand.";
    case "VALIDATION_ERROR":
    case "PLAN_INVALID":
    case "EXERCISE_NOT_FOUND":
    case "EXERCISE_AMBIGUOUS":
      return "Diese Änderung passt so nicht in den Plan.";
    case "AUTH_REQUIRED":
    case "PERMISSION_DENIED":
      return "Du bist nicht mehr angemeldet. Bitte öffne Arnold neu.";
    default:
      return "Das hat nicht geklappt. Bitte versuch es noch einmal.";
  }
}

const isConflict = (e: unknown) =>
  e instanceof ArnoldCallError && e.code === "REVISION_CONFLICT";

/**
 * The edit queue without React, so it can be tested on its own: calls run
 * one after another; one call is one revision; a revision conflict reads the
 * current draft and retries once; after every call the card reloads.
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
    if (plan)
      written = {
        plan_version_id: plan.version.plan_version_id,
        row_revision: plan.version.row_revision,
      };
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
        if (!fresh) throw e;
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
      }),
    [write, read],
  );
  return {
    edit: editor.edit,
    pending,
    error,
    clearError: useCallback(() => setError(null), []),
  };
}
