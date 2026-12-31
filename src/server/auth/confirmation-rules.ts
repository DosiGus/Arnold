/**
 * When ChatGPT must ask before calling a tool (decision D10).
 *
 * - Reading and normal logging run directly.
 * - Discarding, cancelling, activating and disconnecting need a question in
 *   the chat and a clear yes.
 * - Deleting the account additionally needs a click in the card.
 *
 * Like TOOL_ACCESS, every tool must have a rule: the guard appends the rule's
 * sentence to the tool description at registration and refuses a tool
 * without one, so a new tool cannot silently skip the decision.
 */
export type ConfirmationRule = "direct" | "ask_in_chat" | "ask_and_card_click";

export interface ConfirmationEntry {
  rule: ConfirmationRule;
  /** Why, in one German sentence (documented in docs/beta/handoff-B.md). */
  reason: string;
}

const read: ConfirmationEntry = {
  rule: "direct",
  reason: "Nur lesen, nichts ändert sich.",
};
const log: ConfirmationEntry = {
  rule: "direct",
  reason: "Normales Loggen; jede Änderung ist korrigierbar.",
};
const draft: ConfirmationEntry = {
  rule: "direct",
  reason: "Ändert nur einen Entwurf, der aktive Plan bleibt unverändert.",
};
const setup: ConfirmationEntry = {
  rule: "direct",
  reason: "Schritt der Einrichtung, den der Nutzer selbst anstößt.",
};

export const CONFIRMATION_RULES: Readonly<Record<string, ConfirmationEntry>> = {
  // Account
  finish_arnold_setup: setup,
  delete_arnold_account: {
    rule: "ask_and_card_click",
    reason: "Nicht umkehrbar: alle Arnold-Daten des Nutzers werden gelöscht.",
  },
  get_arnold_stored_data: read,
  export_arnold_data: {
    rule: "direct",
    reason:
      "Ändert nichts; die Datei gibt es erst nach dem Klick in der Karte und auf der Seite.",
  },

  // Garmin watch (GAR-B2-03)
  pair_garmin_watch: {
    rule: "ask_and_card_click",
    reason:
      "Gibt einer Uhr Zugriff auf das Konto; erst der Klick in der Karte koppelt.",
  },
  list_garmin_watches: read,
  unpair_garmin_watch: {
    rule: "ask_in_chat",
    reason: "Trennt die Uhr; sie muss danach neu gekoppelt werden.",
  },
  revoke_garmin_health_consent: {
    rule: "ask_in_chat",
    reason: "Der Widerruf löscht alle gespeicherten Messwerte.",
  },
  set_garmin_health_consent: {
    rule: "ask_and_card_click",
    reason:
      "In Gesundheitsdaten willigt nur der Nutzer selbst ein, mit dem Klick unter dem Text.",
  },

  // Dashboard and analytics
  show_arnold_dashboard: read,
  get_arnold_dashboard: read,
  get_arnold_workouts: read,
  get_arnold_exercise_progress: read,
  find_exercises: read,
  get_coaching_knowledge: read,

  // Workout
  // Running (RUN-007)
  get_run_profile: read,
  get_run_analysis: read,
  update_run_profile: log,
  plan_run: log,
  update_planned_run: log,
  log_run: log,
  rate_run: log,
  get_run_week: read,
  // RUN-010: opens a run card, reads and writes nothing itself.
  show_arnold_run: read,
  schedule_run_week: {
    rule: "direct",
    reason:
      "Zweistufig: Die Vorschau ändert nichts; geschrieben wird erst mit confirm nach dem Ja des Nutzers auf die Vorschau.",
  },
  cancel_planned_run: {
    rule: "ask_in_chat",
    reason: "Sagt einen geplanten Lauf ab; vorher im Chat nachfragen.",
  },
  // Mobility (MOB-005): reading, opening a card and normal logging.
  get_mobility_overview: read,
  show_arnold_mobility: read,
  update_mobility_profile: log,
  log_mobility: log,
  get_next_workout: read,
  get_workout: read,
  start_workout: log,
  log_workout_sets: log,
  update_set: log,
  complete_workout: log,
  log_workout: log,
  rate_workout: log,
  // UX-006: Gesehen-Merker der Übersichtskarte; keine Trainingsdaten.
  mark_recap_seen: log,
  // W6-04b: the user said no to an offer; stores only that, never a change.
  decline_training_offer: {
    rule: "direct",
    reason:
      "Merkt das Nein des Nutzers zu einem Angebot; ändert keine Trainingsdaten.",
  },
  create_exercise: log,
  create_training_goal: {
    rule: "direct",
    reason: "Legt ein Ziel an, das der Nutzer selbst genannt hat.",
  },
  update_training_goal: {
    rule: "direct",
    reason: "Ändert den Zielwert auf den Wunsch des Nutzers.",
  },
  log_body_weight: log,
  archive_training_goal: {
    rule: "ask_in_chat",
    reason: "Beendet ein Ziel; es wird danach nicht mehr angezeigt.",
  },
  void_body_weight: {
    rule: "ask_in_chat",
    reason: "Verwirft einen gespeicherten Körpergewichtseintrag.",
  },
  void_set: {
    rule: "ask_in_chat",
    reason: "Verwirft einen gespeicherten Satz.",
  },
  cancel_workout: {
    rule: "ask_in_chat",
    reason: "Bricht ein Training ab; es zählt danach nicht mehr.",
  },
  void_workout: {
    rule: "ask_in_chat",
    reason:
      "Nimmt ein gespeichertes Training zurück; es zählt danach nicht mehr.",
  },

  // Plan
  // Reads. In one case the reads of SETUP_SETTLING_TOOLS also finish a setup
  // whose plan the user has already confirmed: no new decision, so no question.
  get_training_plan: read,
  list_training_plans: read,
  validate_training_plan: read,
  compare_plan_versions: read,
  get_plan_editor_context: read,
  create_training_plan: draft,
  create_plan_version: draft,
  update_plan_draft: draft,
  activate_training_plan: {
    rule: "ask_in_chat",
    reason: "Ersetzt den aktiven Plan; künftige Trainings richten sich danach.",
  },
  archive_plan_draft: {
    rule: "ask_in_chat",
    reason: "Verwirft einen Planentwurf.",
  },
  // UX-008 adjustment for a while.
  get_plan_adjustments: read,
  create_plan_adjustment: {
    rule: "direct",
    reason:
      "Legt nur einen Entwurf an; er gilt erst nach Klick oder ausdrücklichem Ja.",
  },
  confirm_plan_adjustment: {
    rule: "ask_in_chat",
    reason:
      "Ändert für den Zeitraum, wonach trainiert wird; danach gilt wieder der normale Plan.",
  },
  cancel_plan_adjustment: {
    rule: "ask_in_chat",
    reason: "Sagt die Anpassung ab; ab sofort gilt wieder der normale Plan.",
  },

  // Onboarding
  show_arnold_onboarding: read,
  get_onboarding_state: read,
  get_plan_card: read,
  get_exercise_alternatives: read,
  get_health_data: read,
  update_onboarding_profile: setup,
  get_onboarding_brief: read,
  request_onboarding_plan: setup,
  build_onboarding_plan: setup,
  submit_onboarding_plan_proposal: setup,
  get_onboarding_plan: read,
  confirm_onboarding_plan: {
    rule: "direct",
    reason:
      "Die Bestätigung ist selbst die Rückfrage: der Nutzer bestätigt den Plan in Karte oder Chat.",
  },
  revise_onboarding_plan: setup,
  cancel_onboarding: {
    rule: "ask_in_chat",
    reason: "Bricht die Einrichtung ab; eine Planbestätigung verfällt.",
  },
  set_body_data_consent: {
    rule: "ask_and_card_click",
    reason:
      "In Körperangaben willigt nur der Nutzer selbst ein, mit dem Klick unter dem Text.",
  },
  revoke_body_data_consent: {
    rule: "ask_in_chat",
    reason: "Der Widerruf löscht alle gespeicherten Körperangaben.",
  },
};

export const CONFIRMATION_TEXT: Readonly<Record<ConfirmationRule, string>> = {
  direct: "",
  ask_in_chat:
    "Rückfrage: Vor dem Aufruf im Chat kurz nachfragen und nur nach einem klaren Ja ausführen.",
  ask_and_card_click:
    "Rückfrage: Vor dem Aufruf im Chat nachfragen. Ausgeführt wird erst nach einem Klick des Nutzers in der Karte.",
};

export class UnconfirmedToolError extends Error {
  constructor(readonly tool: string) {
    super(
      `Das Tool "${tool}" hat keine Bestätigungsregel in CONFIRMATION_RULES (src/server/auth/confirmation-rules.ts).`,
    );
    this.name = "UnconfirmedToolError";
  }
}

/** The description with the tool's confirmation sentence appended. */
export function withConfirmationRule(
  tool: string,
  description: string | undefined,
): string {
  const entry = Object.hasOwn(CONFIRMATION_RULES, tool)
    ? CONFIRMATION_RULES[tool]
    : undefined;
  if (!entry) throw new UnconfirmedToolError(tool);
  const text = CONFIRMATION_TEXT[entry.rule];
  const base = description ?? "";
  if (!text || base.includes(text)) return base;
  return base ? `${base} ${text}` : text;
}
