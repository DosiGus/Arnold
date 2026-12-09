/**
 * MCP tools for training plan management.
 *
 * Deliberately thin. Every tool parses its input with a Zod schema, calls one
 * `TrainingPlanService` method and returns `structuredContent`; none of them
 * contains a plan rule, because a rule that lived here could be bypassed by the
 * editor and vice versa.
 *
 * The write surface follows Task 005 §15: rather than one tool per small edit,
 * `update_plan_draft` takes a typed list of change operations. That keeps the
 * tool list legible for a model, makes a multi-step edit one atomic revision,
 * and means the UI and a chat turn exercise the exact same code path.
 *
 * Read tools are registered always. Write tools appear only when a plan service
 * with an enabled write mode is wired in, so a read-only deployment advertises
 * no plan mutation at all.
 */
import { failureText, recoveryFor } from "../shared/write-recovery.js";
import { z } from "zod";
import type { McpServer } from "@modelcontextprotocol/server";
import {
  PlanContextSchema,
  PlanHistorySchema,
  PlanReadInputs,
  PlanValidationResultSchema,
  PlanVersionComparisonSchema,
  PlanWriteInputs,
  PlanWriteResponseSchema,
  TrainingPlanListSchema,
  TrainingPlanVersionSchema,
  type PlanWriteOperation,
} from "../shared/plan-contract.js";
import { toPlanError } from "./plan/errors.js";
import {
  GetPlanAdjustmentsInputSchema,
  PlanAdjustmentInputs,
  PlanAdjustmentListSchema,
  PlanAdjustmentWriteResponseSchema,
  type PlanAdjustmentWriteOperation,
  type PlanAdjustmentWriteResponse,
} from "../shared/plan-adjustment-contract.js";
import { dayLabel } from "./plan/adjustments.js";
import { mobilityCatalogText } from "./plan/mobility-sessions.js";
import type { TrainingPlanService } from "./plan/service.js";
import type { WatchDelivery } from "../shared/watch-contract.js";

const readOnly = {
  readOnlyHint: true,
  destructiveHint: false,
  idempotentHint: true,
  openWorldHint: true,
};

/** A failure is an MCP error with its code, never an empty-looking success. */
function failure(error: unknown) {
  const failed = toPlanError(error);
  return {
    isError: true as const,
    content: [
      {
        type: "text" as const,
        text: failureText(
          failed.code,
          failed.message,
          recoveryFor(failed.code, failed.retryable),
        ),
      },
    ],
    _meta: {
      arnold: {
        code: failed.code,
        retryable: failed.retryable,
        details: failed.details,
        recovery: recoveryFor(failed.code, failed.retryable),
      },
    },
  };
}

const ok = (data: Record<string, unknown>, text: string) => ({
  content: [{ type: "text" as const, text }],
  structuredContent: data,
});

const WRITE_DESCRIPTIONS: Record<PlanWriteOperation, string> = {
  create_training_plan:
    "Legt einen neuen Trainingsplan als Entwurf an. Beliebige Trainingssplits mit beliebig vielen Trainingseinheiten und frei benannten Einheiten; jede Einheit braucht mindestens eine Übung. Der Plan wird NICHT aktiviert – dafür ist activate_training_plan mit ausdrücklicher Bestätigung zuständig. Mit plan_family_id wird eine bestehende Routine fortgeführt, ohne Angabe eine neue Planfamilie begonnen. Übungen außerhalb des Katalogs in custom_exercises beschreiben und in der Einheit über ihren key (custom:…) verwenden; sie werden im selben Vorgang als eigene Übungen angelegt.",
  create_plan_version:
    "Erstellt aus einer beliebigen vorhandenen Planversion eine neue, bearbeitbare Draft-Version. Das ist der Weg, um einen aktiven Plan zu ändern und um zu einem früheren Plan zurückzukehren: die Quellversion bleibt unverändert, alle Planpositionen erhalten neue IDs. Fortgeführte Trainingseinheiten behalten innerhalb derselben Planfamilie ihre session_id; mit as_new_family entsteht eine eigenständige Routine mit neuen Session-IDs.",
  update_plan_draft:
    "Das Wochenziel ist days_per_week des aktiven Plans (update_plan_metadata); um es zu ändern, mit create_plan_version einen Entwurf anlegen, hier ändern und erst nach Rückfrage aktivieren. Wird die letzte Übung einer Trainingseinheit entfernt, verschwindet auch die Einheit; vorher beim Nutzer nachfragen. Wendet typisierte Änderungen auf einen Entwurf an: Trainingseinheiten hinzufügen, umbenennen, umsortieren, duplizieren, entfernen; Übungen hinzufügen, austauschen, entfernen, umsortieren; Zielsätze, Wiederholungsbereiche, Zielgewichte, Pausen, Notizen und Ausführungen ändern. Wochentag einer Kraft- oder Laufeinheit: set_session_weekday (session_id, preferred_weekday 1–7 oder null). Cardio nach jeder Krafteinheit (etwa beim Ziel Abnehmen): set_cardio_finisher mit cardio_finisher_min 5–30 für alle Krafteinheiten, null wählt es ab. Zielgewicht einer Übung setzen oder auf offen stellen: update_plan_exercise_targets mit targets.target_load_kg (Zahl oder null; unbekannt ist null, nie 0). Im Planentwurf der Einrichtung bekommt eine neue oder getauschte Übung ohne Gewicht Arnolds Startgewicht; estimate_plan_loads füllt alle Übungen ohne Gewicht mit Arnolds Schätzung. Laufeinheiten (add_run_session, update_run_session, remove_run_session): Laufart, Wunschwochentag und Vorgaben (Startstufe, Minuten, Strecke, Wiederholungen, Umgebung) – ein Plan darf Kraft- und Laufeinheiten mischen oder nur aus Läufen bestehen. Mobility (add_mobility_session, update_mobility_session, remove_mobility_session): Du wählst die Übungen (exercise_ids aus dem Mobility-Katalog von get_plan_editor_context) und die Länge, Arnold rechnet die Sekunden selbst; Sekunden nie angeben. Morgens (kind morning, 5/10/15 Minuten, weekdays 1–7, höchstens eine Morgenroutine) sind alle Übungen erlaubt, auch Bodenübungen; nicht nach einer Matte fragen. Eine Einheit (kind session, 15/20/30 Minuten) liegt auf genau einem eigenen Wochentag oder folgt mit placement after_strength und after_session_id einer Krafteinheit des Entwurfs; höchstens vier Mobility-Einheiten je Plan. Ein Timing-Fehler steht als Code (MOBILITY_…) am Anfang von details. Erfordert expected_row_revision des Entwurfs und erkennt damit parallele Änderungen. Aktive und archivierte Versionen werden nie verändert.",
  activate_training_plan:
    "Gibt es mehrere Entwürfe, zuerst fragen, welcher aktiviert werden soll. Aktiviert einen geprüften Entwurf und archiviert die bisher aktive Version im selben Vorgang, sodass nie zwei Pläne gleichzeitig aktiv sind. Erfordert expected_row_revision UND eine confirmation, die genau diese Planversion und Revision nennt – eine erfolgreiche Validierung allein ist keine Bestätigung. Abgeschlossene und laufende Trainings behalten ihre bisherige Planversion.",
  archive_plan_draft:
    "Verwirft einen nicht mehr benötigten Entwurf. Der Datensatz bleibt lesbar erhalten; nichts wird gelöscht. Ein verworfener Entwurf gilt nie als aktiv gewesen und beeinflusst keine Auswertung.",
};

/**
 * Route v2 only (W3-07b, Handbuch 4.14 "Ausnahme speichern"): the exception
 * edits of `update_plan_draft`. Route v1 refuses them and keeps its text.
 */
const OVERRIDE_EDITS_V2 =
  "Ausnahme von einer Planregel (nur bei einem abänderbaren Befund aus findings, Klasse overridable): set_plan_override mit code und scope genau wie im Befund und user_wording in den eigenen Worten des Nutzers (5–200 Zeichen, nie selbst formulieren); vorher den Nachteil nennen und fragen. Arnold setzt den Nachteil-Satz selbst. Höchstens 5 je Version; harte Befunde und eigene Pläne nehmen keine Ausnahme. Gibt es an der Stelle keinen offenen Befund, wird nichts gespeichert (Hinweis override_unused). Die Ausnahme hebt den Befund im Entwurf auf und gilt erst mit der Aktivierung; remove_plan_override mit code und scope nimmt sie zurück.";

/**
 * Route v2 only (W3-07c, AB-60): the cardio edits of `update_plan_draft`.
 * Route v1 refuses them and keeps its text.
 */
const CARDIO_EDITS_V2 =
  "Eigene Cardio-Einheiten (add_cardio_session, update_cardio_session, remove_cardio_session): minutes 10–90, intensity easy/moderate/hard, modality bike/cross_trainer/rowing/walking/other, preferred_weekday 1–7 (null = kein fester Tag, nur in eigenen Plänen). Eine Cardio-Einheit liegt auf einem freien Tag; ein Tag mit Kraft-, Lauf- oder anderer Cardio-Einheit wird mit CARDIO_EDIT_INVALID abgelehnt, ebenso ungültige Minuten, Intensität oder Art. Ohne session_name benennt Arnold die Einheit selbst. Entfernen lässt die Zeile als entfernt stehen. Harte Cardio zählt wie ein harter Lauf; die Prüfung meldet das in findings.";

/**
 * Route v2 only (W3-09a, A-1): weekdays in a plan from the week scaffold.
 * Route v1 refuses the new fields and keeps its text.
 */
const WEEKDAY_EDITS_V2 =
  "Plan nach dem Wochengerüst (scaffold vorhanden): Jede Kraft-, Lauf- und Cardio-Einheit braucht einen Wochentag 1–7; preferred_weekday null und neue Einheiten ohne Tag werden mit VALIDATION_ERROR abgelehnt. add_session und duplicate_session nehmen dafür preferred_weekday (eine Kopie nie am Tag des Originals). Eine Krafteinheit, der ein Lauf folgt (placement after_strength), lässt sich erst entfernen, wenn der Lauf entfernt ist.";

/**
 * Route v2 only (W4-04, Handbuch 4.10 Nr. 10): `create_training_plan` builds
 * from the week scaffold. Route v1 keeps its text character for character.
 */
const CREATE_TRAINING_PLAN_V2 =
  "Legt einen neuen Trainingsplan als Entwurf an. Der Plan wird NICHT aktiviert – dafür ist activate_training_plan mit ausdrücklicher Bestätigung zuständig. Arnold baut den Plan aus dem Wochengerüst des aktuellen Profils: erst get_plan_editor_context lesen, dort nennt slots je Platz bis zu 8 Kandidaten (bester zuerst). Dann mit picks aufrufen (je Platz slot_id und exercise_id; target_sets, rep_min/rep_max oder target_seconds nur auf Wunsch des Nutzers) und sessions leer lassen. Ein Platz ohne pick bekommt Arnolds erste Wahl; eine Übung außerhalb der Kandidaten geht, wenn sie das Muster des Platzes hat. Arnold legt Krafteinheiten, Läufe und Cardio-Einheiten aus dem Gerüst selbst an und setzt Wochentage und Plätze; Mobility kommt danach mit update_plan_draft. profile_changes nur auf Wunsch des Nutzers und nur für days_per_week (Trainingstage insgesamt, Kraft und Laufen zusammen), training_days, session_minutes, run_placement, priority_override, split, place_by_weekday, supersets_allowed und run (runs_per_week, long_run_weekday, long_run_minutes_max, long_run_minutes_firm); alles andere ändert die Einrichtung. overrides (höchstens 5): Ausnahme von einer abänderbaren Planregel mit code, scope (eine Einheit über ihren session_key, run_slot_id oder cardio_slot_id) und user_wording in den Worten des Nutzers; vorher den Nachteil nennen und fragen. Der Entwurf wird auch mit Befunden gespeichert; sie stehen in validation.findings und blockieren erst die Aktivierung. Neubau einer bestehenden Routine, auch nach dem einmaligen Angebot der Übersicht: mit plan_family_id der bisherigen Routine anlegen und danach mit compare_plan_versions zeigen. Ohne picks nur einen Plan, den der Nutzer mitbringt: origin imported, sessions wie gewohnt, Übungen außerhalb des Katalogs in custom_exercises (key custom:…); er wird nur auf Hinweise geprüft. Ein eigener Plan aus der Einrichtung („eigener Plan“) entsteht ebenfalls ohne picks.";

/**
 * Route v2 only (W4-04): what the editor context adds. Route v1 keeps its
 * text character for character.
 */
const EDITOR_CONTEXT_V2 =
  "Dazu slots: die Plätze des Wochengerüsts aus dem aktuellen Profil (slot_id, session_key, Muster, Rolle, Sätze, Wiederholungen oder Haltezeit) mit je bis zu 8 Kandidaten, bester zuerst; daraus wählt create_training_plan seine picks. Ohne abgeschlossene Einrichtung oder bei einem eigenen Plan bleibt slots leer. planner_route nennt den Weg.";

export function registerPlanTools(
  server: McpServer,
  plans?: TrainingPlanService,
  actorContext?: unknown,
  /** UX-007: whether the active plan is on the watch; never throws. */
  watchDelivery?: () => Promise<WatchDelivery>,
) {
  if (!plans) return;

  server.registerTool(
    "get_training_plan",
    {
      title: "Trainingsplan laden",
      description:
        "Lädt eine Planversion mit ihren Trainingseinheiten, Übungen, Zielwerten und stabilen IDs. Ohne plan_version_id wird der aktive Plan geliefert, andernfalls der neueste Entwurf. include_removed zeigt zusätzlich entfernte Planpositionen. Enthält für Entwürfe das Prüfergebnis, sodass kein zweiter Aufruf nötig ist.",
      inputSchema: PlanReadInputs.get_training_plan,
      outputSchema: z.strictObject({
        plan: TrainingPlanVersionSchema,
        validation: PlanValidationResultSchema.nullable(),
      }),
      annotations: readOnly,
    },
    async (input) => {
      try {
        const result = await plans.getPlan(input, actorContext);
        return ok(
          result,
          `${result.plan.name} (Version ${result.plan.version_no}, Status ${result.plan.status}): ${result.plan.session_count} Trainingseinheiten, ${result.plan.exercise_count} Übungen.`,
        );
      } catch (error) {
        return failure(error);
      }
    },
  );

  server.registerTool(
    "list_training_plans",
    {
      title: "Trainingspläne auflisten",
      description:
        "Listet alle Planfamilien mit ihren Versionen, Status, Aktivierungs- und Archivierungszeitpunkten sowie der Anzahl zugeordneter Trainings. Optional nach Status oder Planfamilie gefiltert. Zeigt, welche Version aktuell aktiv ist und welche Entwürfe offen sind.",
      inputSchema: PlanReadInputs.list_training_plans,
      outputSchema: TrainingPlanListSchema,
      annotations: readOnly,
    },
    async (input) => {
      try {
        const result = await plans.list(input);
        return ok(
          result,
          `${result.families.length} Planfamilien mit insgesamt ${result.total_versions} Versionen.`,
        );
      } catch (error) {
        return failure(error);
      }
    },
  );

  server.registerTool(
    "get_plan_history",
    {
      title: "Planhistorie abrufen",
      description:
        "Liefert die Planversionen chronologisch, neueste zuerst, mit Aktivierungs- und Archivierungszeitpunkt und der Anzahl der Unterschiede zur aktuell aktiven Version. Archivierte Versionen bleiben vollständig lesbar und können mit create_plan_version wieder als Grundlage dienen.",
      inputSchema: PlanReadInputs.get_plan_history,
      outputSchema: PlanHistorySchema,
      annotations: readOnly,
    },
    async (input) => {
      try {
        const result = await plans.history(input);
        return ok(
          result,
          `${result.entries.length} Planversionen in der Historie.`,
        );
      } catch (error) {
        return failure(error);
      }
    },
  );

  server.registerTool(
    "validate_training_plan",
    {
      title: "Trainingsplan prüfen",
      description:
        plans.planner === "v2"
          ? "Prüft eine Planversion vor der Aktivierung nach den Planregeln und liefert ein strukturiertes Ergebnis. findings nennt jeden Befund mit Klasse (hard, overridable, hint), Satz und Lösungshinweis; rule_mode sagt, ob voll geprüft wurde (planned) oder ein eigener bzw. alter Plan nur Hinweise bekommt (analysis). Harte und offene abänderbare Befunde stehen als PLAN_RULE_VIOLATION in errors und blockieren die Aktivierung, Hinweise stehen als PLAN_RULE_HINT in recommendations und blockieren nie. Ein Entwurf darf mit Befund gespeichert bleiben. „Heute“ kommt aus der Zeitzone der Trainingsdaten. valid=true und activatable=true bedeuten, dass für genau diese Revision eine Bestätigung ausgestellt werden darf."
          : "Prüft eine Planversion vor der Aktivierung und liefert ein strukturiertes Ergebnis. Unterscheidet blockierende Fehler, fachliche Hinweise und optionale Empfehlungen: eine niedrige oder hohe Anzahl an Trainingstagen ist eine Empfehlung, kein Fehler. Bei Laufeinheiten kommen Hinweise nach den Wochenregeln (zu viele harte Läufe, zu wenig Abstand, harter Lauf nach dem langen Lauf, Probeplanung) und zur Wechselwirkung mit dem Krafttraining (schwerer Beintag) dazu, jeweils mit Begründung und nie blockierend; timezone legt „heute“ fest (Standard UTC). valid=true und activatable=true bedeuten, dass für genau diese Revision eine Bestätigung ausgestellt werden darf.",
      inputSchema: PlanReadInputs.validate_training_plan,
      outputSchema: PlanValidationResultSchema,
      annotations: readOnly,
    },
    async (input) => {
      try {
        const result = await plans.validate(input, actorContext);
        const findings = result.findings ?? [];
        return ok(
          result,
          (result.valid
            ? `Plan ist gültig${result.warnings.length ? ` mit ${result.warnings.length} Hinweisen` : ""}. Aktivierbar: ${result.activatable ? "ja" : "nein"}.`
            : `Plan ist nicht aktivierbar: ${result.errors.length} blockierende Fehler. ${result.errors[0]?.message ?? ""}`) +
            (result.rule_mode && result.rule_mode !== "v1"
              ? ` Planregeln (${result.rule_mode}): ${findings.length} Befunde.`
              : ""),
        );
      } catch (error) {
        return failure(error);
      }
    },
  );

  server.registerTool(
    "compare_plan_versions",
    {
      title: "Planversionen vergleichen",
      description:
        "Vergleicht zwei Planversionen und benennt hinzugefügte, entfernte, ersetzte und verschobene Übungen, geänderte Zielsätze, Wiederholungsbereiche, Zielgewichte und Ausführungen sowie hinzugefügte, entfernte und umbenannte Trainingseinheiten. Das Ergebnis ist maschinenlesbar und zugleich als Änderungsübersicht anzeigbar.",
      inputSchema: PlanReadInputs.compare_plan_versions,
      outputSchema: PlanVersionComparisonSchema,
      annotations: readOnly,
    },
    async (input) => {
      try {
        const result = await plans.compare(input);
        return ok(result, result.headline.join(" · "));
      } catch (error) {
        return failure(error);
      }
    },
  );

  server.registerTool(
    "get_plan_editor_context",
    {
      title: "Planbearbeitung vorbereiten",
      description: `Lädt alles zum Ansehen und Ändern eines Plans: die angezeigte Planversion, den aktiven Plan, offene Entwürfe, die Planhistorie, den Übungskatalog für die Übungsauswahl, im Text zusätzlich den Mobility-Katalog (ohne Anleitungstexte), das Prüfergebnis und die Schreibrechte dieser Verbindung. Bestätigt keinen zuvor unklaren Schreibvorgang; dafür denselben Vorgang mit derselben request_id erneut aufrufen.${plans.planner === "v2" ? ` ${EDITOR_CONTEXT_V2}` : ""}`,
      inputSchema: z.strictObject({
        plan_version_id: z.string().min(1).optional(),
      }),
      outputSchema: PlanContextSchema,
      annotations: readOnly,
    },
    async (input) => {
      try {
        const result = await plans.context(input, actorContext);
        // The catalog is part of the text, not of the structured result: the
        // editor context contract has no field for it, and the model needs it
        // to choose mobility exercises.
        return ok(
          result,
          `${
            result.plan
              ? `${result.plan.name} · Status ${result.plan.status} · Revision ${result.plan.row_revision}`
              : "Für diesen Tracker ist noch kein Trainingsplan hinterlegt."
          }\n${mobilityCatalogText()}`,
        );
      } catch (error) {
        return failure(error);
      }
    },
  );

  // Alias for the restore path. Same service method, but a model looking for
  // "reuse my old plan" should find a tool that says so.
  server.registerTool(
    "clone_plan_version",
    {
      title: "Planversion als Entwurf übernehmen",
      description:
        "Übernimmt eine archivierte oder aktive Planversion als neuen, bearbeitbaren Entwurf, um wieder nach einem früheren Trainingsplan zu trainieren. Die historische Version bleibt unverändert; der Entwurf erhält eine neue Planversions-ID und neue Planpositions-IDs und muss anschließend ausdrücklich bestätigt und aktiviert werden. Identisch zu create_plan_version.",
      inputSchema: PlanWriteInputs.create_plan_version,
      outputSchema: PlanWriteResponseSchema,
      annotations: {
        readOnlyHint: false,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      },
    },
    async (input: unknown) => {
      const payload = await plans.createPlanVersion(input, actorContext);
      return {
        isError: !payload.ok,
        structuredContent: payload,
        content: [
          {
            type: "text" as const,
            text: payload.ok
              ? `Neuer Entwurf ${payload.result?.plan?.version.plan_version_id} (Version ${payload.result?.plan?.version.version_no}) erstellt.`
              : failureText(
                  payload.error!.code,
                  payload.error!.message,
                  payload.error!.recovery,
                ),
          },
        ],
      };
    },
  );

  // UX-008: adjustment for a while.
  server.registerTool(
    "get_plan_adjustments",
    {
      title: "Anpassungen auf Zeit laden",
      description:
        "Lädt die laufende Anpassung auf Zeit (running) und alle offenen oder bestätigten, die noch nicht vorbei sind, mit Zeitraum, Einheiten, Unterschied zum normalen Plan und dem Tag, ab dem wieder der normale Plan gilt. Mit plan_adjustment_id genau diese.",
      inputSchema: GetPlanAdjustmentsInputSchema,
      outputSchema: PlanAdjustmentListSchema,
      annotations: readOnly,
    },
    async (input) => {
      try {
        let canWrite = plans.mode !== "disabled";
        if (canWrite)
          try {
            await plans.actor(actorContext);
          } catch {
            canWrite = false;
          }
        const list = await plans.adjustments.list(input, canWrite);
        const running = list.running?.adjustment;
        return ok(
          list,
          running
            ? `Anpassung auf Zeit läuft bis ${dayLabel(running.end_date_local)}; ab ${dayLabel(list.running!.normal_from)} gilt wieder der normale Plan.`
            : list.adjustments.length
              ? `${list.adjustments.length} Anpassung(en) auf Zeit offen oder geplant.`
              : "Keine Anpassung auf Zeit. Es gilt der normale Plan.",
        );
      } catch (error) {
        return failure(error);
      }
    },
  );

  if (plans.mode === "disabled") return;

  for (const operation of Object.keys(
    PlanWriteInputs,
  ) as PlanWriteOperation[]) {
    server.registerTool(
      operation,
      {
        description: `${operation === "create_training_plan" && plans.planner === "v2" ? CREATE_TRAINING_PLAN_V2 : WRITE_DESCRIPTIONS[operation]}${operation === "update_plan_draft" && plans.planner === "v2" ? ` ${OVERRIDE_EDITS_V2} ${CARDIO_EDITS_V2} ${WEEKDAY_EDITS_V2}` : ""} Bei einem Fehler mit retry_same_request denselben Aufruf mit derselben request_id wiederholen; ein bereits gespeicherter Vorgang wird nicht doppelt ausgeführt. Erfolg wird erst gemeldet, wenn Änderung, Protokoll und Quittung gemeinsam gespeichert sind. Aktiver Modus: ${plans.mode}.`,
        inputSchema: PlanWriteInputs[operation],
        outputSchema: PlanWriteResponseSchema,
        annotations: {
          readOnlyHint: false,
          // Nothing is deleted, but activation and discarding change which plan
          // the product trains by, so they are flagged for a confirmation step.
          destructiveHint:
            operation === "activate_training_plan" ||
            operation === "archive_plan_draft",
          idempotentHint: true,
          openWorldHint: false,
        },
      },
      async (input: unknown) => {
        const executed = await plans.execute(operation, input, actorContext);
        // UX-007: answer-time status of the plan now active; not stored with
        // the operation, so a replay never shows an outdated status.
        const payload =
          executed.ok && operation === "activate_training_plan" && watchDelivery
            ? { ...executed, watch_delivery: await watchDelivery() }
            : executed;
        const version = payload.result?.plan?.version;
        return {
          isError: !payload.ok,
          structuredContent: payload,
          content: [
            {
              type: "text" as const,
              text: !payload.ok
                ? failureText(
                    payload.error!.code,
                    `${payload.error!.message}${payload.error!.details.length ? ` (${payload.error!.details.join("; ")})` : ""}`,
                    payload.error!.recovery,
                  )
                : payload.replayed
                  ? "Bereits bestätigter Vorgang; keine weitere Änderung."
                  : payload.result?.activation
                    ? `Plan "${version?.name}" ist aktiv. Vorherige Version archiviert: ${payload.result.activation.archived_plan_version_id ?? "keine"}.`
                    : `Entwurf gespeichert und verifiziert. Revision ${version?.row_revision}. ${
                        payload.result?.validation?.valid
                          ? "Der Entwurf ist aktivierbar."
                          : `Noch nicht aktivierbar: ${payload.result?.validation?.errors[0]?.message ?? ""}`
                      }`,
            },
          ],
        };
      },
    );
  }
  registerPlanAdjustmentWrites(server, plans, actorContext, watchDelivery);
}

/** Planner v2 (W6-02), appended to the v1 text; the v1 text stays as it was. */
const CREATE_PLAN_ADJUSTMENT_V2 =
  "Planer v2: Arnold kürzt jede Einheit nach festen Regeln (Hauptübung und ihre Aufwärmsätze bleiben, Pausen bei Grundübungen nie unter 60 Sekunden, nie eine neue Übung); die Antwort nennt unter shortened je Einheit, was gestrichen wurde und ob die Zeit reicht (fits); bei fits false dem Nutzer sagen, dass es länger dauert. session_id (nur bei kind today): genau diese Einheit statt der fälligen kürzen, z. B. wenn der Nutzer eine andere Einheit tauschen will; die ID steht in get_workout bzw. im Plan. Unter 15 Minuten gibt es keine Krafteinheit (Fehler TOO_SHORT_FOR_STRENGTH): Mobility oder einen lockeren Lauf anbieten oder verschieben. Lässt sich eine Einheit wegen fehlender Angaben nicht sicher kürzen, wird nichts angelegt. Ausgelassene oder verpasste Einheiten werden nie zusammengelegt und nie in die nächste Woche geschoben; die nächste Woche beginnt wieder mit der Vorlage.";

const ADJUSTMENT_DESCRIPTIONS: Record<PlanAdjustmentWriteOperation, string> = {
  create_plan_adjustment:
    "Legt eine Anpassung auf Zeit als ENTWURF an: für einen Zeitraum gilt statt des aktiven Plans eine angepasste Fassung, danach ohne Zutun wieder der normale Plan. Der aktive Plan wird nie verändert. Beispiele: „Ich habe heute nur 20 Minuten“ → kind today, minutes_per_session 20 (Arnold kürzt die heutige Einheit selbst: Grundübungen zuerst, weniger Sätze und Pausen). „Ich habe diese Woche wenig Zeit“ → kind week (bis Sonntag), sessions_per_week und/oder minutes_per_session nur nennen, wenn der Nutzer sie sagt, sonst einmal fragen. „Ich habe diesen Monat keine Zeit“ → kind month (bis Monatsende, höchstens 56 Tage): kurze Ganzkörper-Einheiten zum Stand halten. Urlaub → kind range mit Anfang und Ende, Übungen für die Geräte vor Ort mit replacements bzw. remove_exercise_ids. „Ich brauche eine leichtere Woche“ oder ein Ja zu Arnolds Hinweis (get_workout.advice.lighter_week) → kind range von heute bis heute plus 6 Tage mit lighter true: gleiche Übungen, etwa halb so viele Sätze, nichts wird gesteigert; nie von selbst und nie nach Kalender vorschlagen. Keine Zahlen erfinden. Danach die Karte plan_adjustment mit show_arnold_dashboard zeigen; wirksam wird sie erst mit confirm_plan_adjustment nach Klick oder ausdrücklichem Ja. Überschneidet sich der Zeitraum mit einer bestätigten Anpassung, wird abgelehnt. Wurde heute schon trainiert oder ist heute nichts geplant, sagt das Ergebnis es; dann nichts anlegen.",
  confirm_plan_adjustment:
    "Macht einen Anpassungs-Entwurf wirksam. Nur nach Klick in der Karte oder einem ausdrücklichen Ja des Nutzers im Chat, nie von selbst. Braucht plan_adjustment_id und expected_row_revision aus create_plan_adjustment bzw. get_plan_adjustments.",
  cancel_plan_adjustment:
    "Sagt eine Anpassung auf Zeit ab, auch eine laufende: ab sofort gilt wieder der normale Plan. Ändern heißt absagen und neu anlegen.",
};

/** The chat line after an adjustment write; the card shows the details. */
function adjustmentText(payload: PlanAdjustmentWriteResponse): string {
  if (!payload.ok)
    return failureText(
      payload.error!.code,
      payload.error!.message,
      payload.error!.recovery,
    );
  if (payload.replayed)
    return "Bereits gespeicherter Vorgang; keine weitere Änderung.";
  const view = payload.result!.plan_adjustment;
  const a = view.adjustment;
  const back = `Ab ${dayLabel(view.normal_from)} gilt wieder dein normaler Plan.`;
  if (payload.operation === "create_plan_adjustment")
    return `Entwurf angelegt: ${dayLabel(a.start_date_local)} bis ${dayLabel(a.end_date_local)}, ${view.sessions.length} Einheit(en). Noch nicht wirksam. Jetzt die Karte plan_adjustment zeigen; wirksam erst nach Klick oder ausdrücklichem Ja. ${back}`;
  if (payload.operation === "confirm_plan_adjustment")
    return `Anpassung gilt vom ${dayLabel(a.start_date_local)} bis ${dayLabel(a.end_date_local)}. ${back}`;
  return "Anpassung abgesagt. Es gilt wieder der normale Plan.";
}

export function registerPlanAdjustmentWrites(
  server: McpServer,
  plans: TrainingPlanService,
  actorContext?: unknown,
  watchDelivery?: () => Promise<WatchDelivery>,
) {
  for (const operation of Object.keys(
    PlanAdjustmentInputs,
  ) as PlanAdjustmentWriteOperation[])
    server.registerTool(
      operation,
      {
        description: `${ADJUSTMENT_DESCRIPTIONS[operation]}${operation === "create_plan_adjustment" && plans.planner === "v2" ? ` ${CREATE_PLAN_ADJUSTMENT_V2}` : ""} Bei retry_same_request denselben Aufruf mit derselben request_id wiederholen; ein gespeicherter Vorgang wird nicht doppelt ausgeführt.`,
        inputSchema: PlanAdjustmentInputs[operation],
        outputSchema: PlanAdjustmentWriteResponseSchema,
        annotations: {
          readOnlyHint: false,
          destructiveHint: operation !== "create_plan_adjustment",
          idempotentHint: true,
          openWorldHint: false,
        },
      },
      async (input: unknown) => {
        const executed = await plans.adjustments.execute(
          operation,
          input,
          actorContext,
        );
        // UX-007: answer-time status, never stored with the operation.
        const payload =
          executed.ok && operation !== "create_plan_adjustment" && watchDelivery
            ? { ...executed, watch_delivery: await watchDelivery() }
            : executed;
        return {
          isError: !payload.ok,
          structuredContent: payload,
          content: [{ type: "text" as const, text: adjustmentText(payload) }],
        };
      },
    );
}
