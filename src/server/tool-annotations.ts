/**
 * Title and safety hints of every tool, in one table.
 *
 * The hints tell the client whether a call only reads, whether it can
 * overwrite or remove something, whether repeating it changes anything and
 * whether it reaches beyond the user's own Arnold account. They were set
 * tool by tool in eight files and drifted (thirteen read tools claimed to
 * reach the open world, forty tools had no title). The registration patch in
 * `mcp-model-output.ts` now takes both from here and refuses a tool without
 * an entry, so a new tool cannot be published without the decision.
 *
 * The kinds, by the wording of MCP and of OpenAI's review rules:
 * - `read`: changes nothing.
 * - `add`: only adds (a new set, a new draft, a first value) or moves a
 *   workflow one step forward; nothing stored before is lost.
 * - `draft`: rewrites only a working draft (the open setup, a plan draft)
 *   that the user has not confirmed yet and that applies to nothing. The
 *   client asks before every destructive call, so marking these would put a
 *   dialog in front of each answer of the setup; the confirmation comes when
 *   the draft takes effect.
 * - `change`: overwrites or removes something stored, cancels or revokes.
 *   That an entry stays in the history or can be undone does not make it
 *   harmless: OpenAI counts overwriting and cancelling as destructive.
 *
 * `openWorldHint` is false for every tool: Arnold reads and writes only the
 * signed-in user's own account. `once` marks the tools whose repetition
 * does have an effect (a new pairing code, the second stage of a deletion).
 */
export type ToolKind = "read" | "add" | "draft" | "change";

export interface ToolPresentation {
  title: string;
  kind: ToolKind;
  /** A repeated call with the same arguments has a further effect. */
  once?: true;
}

const read = (title: string): ToolPresentation => ({ title, kind: "read" });
const add = (title: string): ToolPresentation => ({ title, kind: "add" });
const draft = (title: string): ToolPresentation => ({ title, kind: "draft" });
const change = (title: string): ToolPresentation => ({ title, kind: "change" });

export const TOOL_PRESENTATION: Readonly<Record<string, ToolPresentation>> = {
  // Overview and analysis
  show_arnold_dashboard: read("Arnold öffnen"),
  get_arnold_dashboard: read("Trainingsüberblick laden"),
  get_arnold_workouts: read("Trainingshistorie laden"),
  get_arnold_exercise_progress: read("Übungsverlauf laden"),
  get_health_data: read("Gesundheitsdaten laden"),
  find_exercises: read("Übung im Katalog suchen"),
  get_coaching_knowledge: read("Trainingswissen nachschlagen"),

  // Training
  get_next_workout: read("Nächstes Training laden"),
  // Earlier name, for cards opened before the rename; hidden from the model.
  get_workout: read("Nächstes Training laden (frühere Karten)"),
  decline_training_offer: add("Trainingsangebot ablehnen"),
  start_workout: add("Training starten"),
  log_workout_sets: add("Sätze eintragen"),
  update_set: change("Satz korrigieren"),
  void_set: change("Satz stornieren"),
  complete_workout: add("Training abschließen"),
  cancel_workout: change("Training abbrechen"),
  log_workout: add("Training nachtragen"),
  // A second, different value replaces the first one.
  rate_workout: change("Anstrengung des Trainings eintragen"),
  void_workout: change("Training verwerfen"),
  create_exercise: add("Eigene Übung anlegen"),
  create_training_goal: add("Ziel anlegen"),
  update_training_goal: change("Ziel ändern"),
  archive_training_goal: change("Ziel archivieren"),
  // A second entry on the same day replaces the first.
  log_body_weight: change("Körpergewicht eintragen"),
  void_body_weight: change("Körpergewicht-Eintrag stornieren"),
  mark_recap_seen: add("Rückblick als gesehen merken"),

  // Plan
  get_training_plan: read("Trainingsplan laden"),
  list_training_plans: read("Trainingspläne auflisten"),
  validate_training_plan: read("Trainingsplan prüfen"),
  compare_plan_versions: read("Planversionen vergleichen"),
  get_plan_editor_context: read("Planbearbeitung vorbereiten"),
  get_plan_adjustments: read("Anpassungen auf Zeit laden"),
  create_training_plan: add("Trainingsplan als Entwurf anlegen"),
  create_plan_version: add("Neue Planversion als Entwurf anlegen"),
  update_plan_draft: draft("Planentwurf ändern"),
  // Replaces the plan that was active until now.
  activate_training_plan: change("Trainingsplan aktivieren"),
  archive_plan_draft: change("Planentwurf verwerfen"),
  create_plan_adjustment: add("Anpassung auf Zeit vorbereiten"),
  // Puts the adjustment over the plan for its days.
  confirm_plan_adjustment: change("Anpassung auf Zeit bestätigen"),
  cancel_plan_adjustment: change("Anpassung auf Zeit absagen"),

  // Running
  get_run_profile: read("Laufprofil laden"),
  get_run_analysis: read("Laufauswertung laden"),
  get_run_week: read("Laufwoche laden"),
  // Replaces the open planned runs of the week.
  schedule_run_week: change("Laufwoche einplanen"),
  update_run_profile: change("Laufprofil ändern"),
  plan_run: add("Lauf einplanen"),
  update_planned_run: change("Geplanten Lauf ändern"),
  cancel_planned_run: change("Geplanten Lauf absagen"),
  log_run: add("Lauf eintragen"),
  rate_run: change("Anstrengung des Laufs eintragen"),
  show_arnold_run: read("Laufkarte zeigen"),

  // Mobility
  get_mobility_overview: read("Mobility-Überblick laden"),
  update_mobility_profile: change("Mobility-Einstellungen ändern"),
  log_mobility: add("Mobility-Einheit eintragen"),
  show_arnold_mobility: read("Mobility-Karte zeigen"),

  // Setup
  show_arnold_onboarding: add("Arnold einrichten"),
  get_plan_card: read("Plankarte laden"),
  get_exercise_alternatives: read("Übungsalternativen laden"),
  get_onboarding_state: read("Einrichtungsstand laden"),
  update_onboarding_profile: draft("Trainingsprofil speichern oder ändern"),
  get_onboarding_brief: read("Angaben für den Planvorschlag laden"),
  request_onboarding_plan: add("Planvorschlag beginnen"),
  build_onboarding_plan: draft("Arnold-Trainingsplan erstellen"),
  submit_onboarding_plan_proposal: draft("Planvorschlag übergeben"),
  get_onboarding_plan: read("Planentwurf der Einrichtung laden"),
  confirm_onboarding_plan: add("Trainingsplan bestätigen"),
  finish_arnold_setup: add("Einrichtung abschließen"),
  // Ends the confirmation the user gave.
  revise_onboarding_plan: change("Plan erneut bearbeiten"),
  cancel_onboarding: change("Einrichtung abbrechen"),
  // Ending the consent deletes the body data.
  set_body_data_consent: change("Einwilligung für Körperangaben ändern"),
  revoke_body_data_consent: change("Körperangaben löschen"),

  // Account and watch
  get_arnold_stored_data: read("Gespeicherte Daten anzeigen"),
  // Each call issues a new link and ends the one before.
  export_arnold_data: { ...read("Eigene Daten herunterladen"), once: true },
  delete_arnold_account: { ...change("Arnold-Konto löschen"), once: true },
  pair_garmin_watch: { ...add("Garmin-Uhr verbinden"), once: true },
  list_garmin_watches: read("Verbundene Garmin-Uhren anzeigen"),
  unpair_garmin_watch: change("Garmin-Uhr trennen"),
  // A revocation deletes the stored values.
  revoke_garmin_health_consent: change(
    "Einwilligung für Messwerte der Uhr widerrufen",
  ),
  set_garmin_health_consent: change("Einwilligung für Messwerte der Uhr"),
};

export interface ToolHints {
  readOnlyHint: boolean;
  destructiveHint: boolean;
  idempotentHint: boolean;
  openWorldHint: boolean;
}

export function hintsFor(entry: ToolPresentation): ToolHints {
  return {
    readOnlyHint: entry.kind === "read",
    destructiveHint: entry.kind === "change",
    idempotentHint: !entry.once,
    openWorldHint: false,
  };
}

/**
 * The registration config with title and hints from the table. Throws for a
 * tool without an entry, which stops the server at start.
 */
export function presentTool<T extends object>(
  name: string,
  config: T,
): T & { title: string; annotations: ToolHints } {
  const entry = TOOL_PRESENTATION[name];
  if (!entry)
    throw new Error(
      `Tool "${name}" has no entry in TOOL_PRESENTATION (src/server/tool-annotations.ts).`,
    );
  return { ...config, title: entry.title, annotations: hintsFor(entry) };
}
