/**
 * What the user (or ChatGPT) should do after a failed tool call.
 *
 * The error code says *what* went wrong; `recovery` says *what to do next*.
 * Keeping the two apart lets the card and the chat react to the next step
 * without knowing every domain code of every service.
 */
import { z } from "zod";

export const RecoverySchema = z.enum([
  /** Nothing to do, only inform. */
  "none",
  /** Send the same request again with the same request_id. */
  "retry_same_request",
  /** Reload the current state (stale revision), then try again. */
  "reload_then_retry",
  /** Start the operation from the beginning. */
  "start_over",
  /** Finish the Arnold setup first (SETUP_REQUIRED). */
  "finish_setup",
  /** The user cannot fix this alone. */
  "contact_support",
]);
export type Recovery = z.infer<typeof RecoverySchema>;

/**
 * The error object of every write tool:
 * `{ code, message, retryable, details, recovery }`.
 */
export function toolErrorSchema<Code extends z.ZodType<string>>(code: Code) {
  return z.strictObject({
    code,
    message: z.string(),
    retryable: z.boolean(),
    details: z.array(z.string()),
    recovery: RecoverySchema,
  });
}

/**
 * The machine-readable part of a failed read tool, in `_meta.arnold`.
 * Read tools answer with `isError` and text; this tells the card what to do.
 */
export const ToolFailureMetaSchema = z.object({
  code: z.string().min(1),
  retryable: z.boolean(),
  recovery: RecoverySchema,
});
export type ToolFailureMeta = z.infer<typeof ToolFailureMetaSchema>;

/**
 * The default next step for a code.
 *
 * Services may choose a more specific recovery; this is the fallback that
 * keeps every error actionable.
 */
export function recoveryFor(code: string, retryable: boolean): Recovery {
  switch (code) {
    case "SETUP_REQUIRED":
      return "finish_setup";
    case "REVISION_CONFLICT":
    case "STALE_CONFIRMATION":
    case "VERSION_NUMBER_CONFLICT":
    case "ACTIVE_PLAN_CONFLICT":
      return "reload_then_retry";
    case "DUPLICATE_OPERATION":
      // Retryable only when two identical requests raced; then the same id
      // replays. An id reused for a different payload needs a new id instead.
      return retryable ? "retry_same_request" : "none";
    case "SESSION_EXPIRED":
    case "SESSION_CANCELLED":
    case "CONFIRMATION_INVALID":
    // The card's token is used up; the user asks for the deletion again.
    case "LOGIN_REMOVAL_FAILED":
    case "HANDOFF_SUPERSEDED":
      return "start_over";
    case "SCHEMA_MISMATCH":
    case "TEMPLATE_WRITE_FORBIDDEN":
    case "PERMISSION_DENIED":
    // Planner v2 (Handbuch 4.6 "Fehler"): the planner or the check failed;
    // the same request fails again, and there is no fallback to v1.
    case "PLANNER_FAILED":
      return "contact_support";
    // Planner v2: the request must change (CODE_HINT says how); sending it
    // again as it is fails the same way.
    case "OVERRIDE_NOT_ALLOWED":
    case "OVERRIDE_REASON_MISSING":
    case "OVERRIDE_LIMIT_EXCEEDED":
    case "CARDIO_EDIT_INVALID":
    case "HEALTH_NOTICE_REQUIRED":
    case "AGE_BELOW_MINIMUM":
    case "BODY_CONSENT_REQUIRED":
      return "none";
    default:
      return retryable ? "retry_same_request" : "none";
  }
}

/** One German sentence for ChatGPT: what to do next. Empty for "none". */
export const RECOVERY_HINT: Record<Recovery, string> = {
  none: "",
  retry_same_request:
    "Nächster Schritt: dieselbe Anfrage erneut senden; bei Schreibvorgängen mit derselben request_id, nie mit einer neuen.",
  reload_then_retry:
    "Nächster Schritt: aktuellen Stand neu laden, dem Nutzer die Änderung zeigen und dann neu versuchen.",
  start_over: "Nächster Schritt: den Vorgang neu beginnen.",
  finish_setup:
    "Nächster Schritt: zuerst die Einrichtung abschließen (show_arnold_onboarding).",
  contact_support:
    "Nächster Schritt: Das kann der Nutzer nicht selbst lösen. Nicht wiederholen, sondern auf den Support verweisen.",
};

/**
 * The next step for the codes of planner v2 (W4-03) whose recovery is
 * "none": what to change before sending again.
 */
export const CODE_HINT: Readonly<Record<string, string>> = {
  OVERRIDE_NOT_ALLOWED:
    "Nächster Schritt: Eine Ausnahme gibt es nur für einen Befund, der sie erlaubt, und nur für eine Einheit dieses Plans; sonst den Plan ändern.",
  OVERRIDE_REASON_MISSING:
    "Nächster Schritt: den Nutzer fragen und seinen eigenen Wortlaut als Begründung mitgeben, nie selbst formulieren.",
  OVERRIDE_LIMIT_EXCEEDED:
    "Nächster Schritt: Es gibt nur wenige Ausnahmen je Plan; eine bestehende entfernen oder den Plan ändern.",
  CARDIO_EDIT_INVALID:
    "Nächster Schritt: die Cardio-Einheit mit gültigen Werten erneut senden.",
  HEALTH_NOTICE_REQUIRED:
    "Nächster Schritt: den Gesundheitshinweis in der Einrichtung zeigen und vom Nutzer bestätigen lassen.",
  AGE_BELOW_MINIMUM:
    "Nächster Schritt: Arnold erstellt für diese Angabe keinen Plan; nicht wiederholen.",
  BODY_CONSENT_REQUIRED:
    "Nächster Schritt: die übrigen Angaben ohne Körperangaben speichern und dem Nutzer sagen, dass er in der Arnold-Karte einwilligen kann, wenn er möchte. Nie selbst einwilligen und nicht drängen; der Plan geht auch ohne.",
};

/** The text line of a failed tool call: code, message and next step. */
export function failureText(
  code: string,
  message: string,
  recovery: Recovery,
): string {
  const hint =
    RECOVERY_HINT[recovery] ||
    (recovery === "none" ? (CODE_HINT[code] ?? "") : "");
  return hint ? `${code}: ${message} ${hint}` : `${code}: ${message}`;
}
