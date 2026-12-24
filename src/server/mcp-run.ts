/**
 * The run tools of ChatGPT (RUN-007): profile, plan, change, log and rate
 * single runs. ChatGPT never decides paces, zones, durations or intensity:
 * it passes on what the user said, and Arnold prescribes.
 */
import type { McpServer } from "@modelcontextprotocol/server";
import {
  GetRunWeekInputSchema,
  RUN_WRITE_OPERATIONS,
  RunAnalysisResponseSchema,
  RunProfileResponseSchema,
  RunReadInputs,
  RunWriteInputs,
  RunWeekResponseSchema,
  RunWriteResponseSchema,
  ScheduleRunWeekInputSchema,
  ScheduleRunWeekResponseSchema,
  type RunWriteOperation,
  type RunWriteResponse,
} from "../shared/run-contract.js";
import { failureText } from "../shared/write-recovery.js";
import { localDay, profileResponse } from "./run/views.js";
import { RunNotFoundError, analyseRuns } from "./run/analysis.js";
import type { RunService } from "./run/service.js";
import { RunWeekService } from "./run/week-service.js";
import { effectiveRunProfile, runSetupOf } from "./run/week.js";

const NEVER =
  "ChatGPT legt NIE selbst Tempi, Pulszonen, Umfänge oder Intensität fest und rechnet nichts aus: nur weitergeben, was der Nutzer gesagt hat; Arnold berechnet die Vorgabe. Fehlt eine Angabe, den Nutzer fragen.";

const descriptions: Record<RunWriteOperation, string> = {
  update_run_profile: `Legt das Laufprofil an oder ändert es (Ziel, Wettkampfdatum, Referenzleistung, Erfahrung, Läufe pro Woche, Umgebung, Alarme). Nur Angaben des Nutzers, nie schätzen. Beim Ändern expected_row_revision aus get_run_profile. ${NEVER}`,
  plan_run: `Plant einen Lauf, z. B. „heute 45 Minuten Zone 2“ (run_type base, minutes 45). Standardtag ist heute in der Zeitzone des Nutzers (timezone angeben). Arnold berechnet die Vorgabe (Abschnitte, Tempi, Pulsbereiche, Alarme) aus dem Laufprofil; die Uhr-App lädt sie. Nur run_type, environment und Dauer (minutes) oder Distanz (meters) übergeben. Gibt es am Tag schon einen geplanten Lauf dieser Art, den Nutzer fragen. ${NEVER}`,
  update_planned_run: `Ändert einen geplanten, noch nicht gelaufenen Lauf (Tag, Art, Umgebung, Dauer oder Distanz); Arnold berechnet die Vorgabe neu; bei gleicher Art und neuer Dauer oder Umgebung bleiben Stufe und Rhythmus. Jede Laufart hat eine Mindestdauer: dem Nutzer die Dauer und die Hinweise aus der Antwort nennen, nicht den Wunsch. Anhand workout_id und expected_row_revision aus get_run_analysis oder plan_run. ${NEVER}`,
  cancel_planned_run:
    "Sagt einen geplanten Lauf ab (Status abgesagt, nichts wird gelöscht). Vorher beim Nutzer nachfragen. workout_id und expected_row_revision erforderlich.",
  log_run:
    "Trägt einen gelaufenen Lauf nach, den der Nutzer in Text oder per Screenshot nennt: Datum (lokales Kalenderdatum, „gestern“ ist der gestrige Tag, ein Datum in der Zukunft wird abgelehnt), Zeit (timer_s) und Distanz (distance_m) sind Pflicht, environment nur wenn kein geplanter Lauf gemeint ist. Optional Runden, Anstrengung (rpe 1–10), Puls. Puls wird nur mit Einwilligung für Gesundheitsdaten gespeichert, sonst verworfen und gemeldet (hr_discarded). Mit planned_workout_id wird ein geplanter Lauf abgeschlossen; replaces_workout_id (mit expected_row_revision) ersetzt einen gespeicherten. Werte aus dem Screenshot nur übernehmen, die klar lesbar sind; nie ergänzen oder schätzen. Gleicher Lauf schon gespeichert: den Nutzer fragen.",
  rate_run:
    "Speichert die Anstrengung (rpe 1–10, 10 = maximal) eines gelaufenen Laufs, z. B. wenn der Nutzer sie nachreicht. Nur den Wert des Nutzers übernehmen.",
};

/** The true length and Arnold's warnings: the model must not name the wish. */
function plannedText({ operation, result }: RunWriteResponse): string {
  const run = result?.run;
  if (
    !run?.planned ||
    (operation !== "plan_run" && operation !== "update_planned_run")
  )
    return "";
  const { total_s, distance_m } = run.planned;
  const length =
    total_s !== null
      ? `${Math.round(total_s / 60)} Minuten`
      : distance_m !== null
        ? `${(distance_m / 1000).toLocaleString("de-DE")} km`
        : null;
  return [
    ...(length ? [` Geplant sind jetzt: ${length}.`] : []),
    ...(result!.warnings.length
      ? [`\nHinweise: ${result!.warnings.join(" ")}`]
      : []),
  ].join("");
}

const textFor = (payload: RunWriteResponse) =>
  payload.ok
    ? `${
        payload.replayed
          ? "Bereits bestätigter Vorgang; keine weitere Änderung."
          : "Änderung gespeichert und verifiziert."
      }${plannedText(payload)}`
    : [
        failureText(
          payload.error!.code,
          payload.error!.message,
          payload.error!.recovery,
        ),
        ...(payload.error!.details.length
          ? [`Details: ${payload.error!.details.join("; ")}`]
          : []),
      ].join("\n");

export function registerRunTools(
  server: McpServer,
  runs?: RunService,
  actorContext?: unknown,
) {
  // Without a run service there is no run surface at all.
  if (!runs || runs.mode === "disabled") return;
  server.registerTool(
    "get_run_profile",
    {
      description:
        "Lädt das Laufprofil mit Revision und das, was Arnold daraus ableitet (Erfahrung, Referenzleistung gültig?, VDOT, Tempozonen) sowie was noch fehlt. Nichts davon selbst berechnen oder ändern.",
      inputSchema: RunReadInputs.get_run_profile,
      outputSchema: RunProfileResponseSchema,
    },
    async ({ timezone }) => {
      try {
        const dataset = await runs.dataset(actorContext);
        const payload = RunProfileResponseSchema.parse(
          profileResponse(
            dataset.runProfiles[0] ?? null,
            localDay(new Date().toISOString(), timezone ?? "UTC"),
            effectiveRunProfile(dataset),
            runSetupOf(dataset)?.run_level ?? null,
          ),
        );
        return {
          content: [{ type: "text" as const, text: "Laufprofil." }],
          structuredContent: payload,
        };
      } catch {
        return {
          isError: true,
          content: [
            {
              type: "text" as const,
              text: failureText(
                "STORAGE_UNAVAILABLE",
                "Laufprofil konnte nicht geladen werden.",
                "retry_same_request",
              ),
            },
          ],
        };
      }
    },
  );
  server.registerTool(
    "get_run_analysis",
    {
      description:
        "Wertet Läufe aus: view run (ein Lauf, workout_id), week (Woche mit date, sonst heute) oder four_weeks (vier Wochen bis date). Alle Kennzahlen (Tempo, Kilometerzeiten, Bestzeiten, Zonen, Belastung, Wochenumfang, Erfüllung, Trend, 7:28-Verhältnis) kommen fertig von Arnold; Krafttraining steht daneben. Unbekannte Werte haben value null und einen Grund (reason), nie 0. Nichts selbst nachrechnen oder schätzen. timezone angeben.",
      inputSchema: RunReadInputs.get_run_analysis,
      outputSchema: RunAnalysisResponseSchema,
    },
    async (input) => {
      try {
        const dataset = await runs.dataset(actorContext);
        const payload = analyseRuns(dataset, input, new Date());
        return {
          content: [{ type: "text" as const, text: "Laufauswertung." }],
          structuredContent: payload,
        };
      } catch (error) {
        const notFound = error instanceof RunNotFoundError;
        return {
          isError: true,
          content: [
            {
              type: "text" as const,
              text: notFound
                ? failureText(
                    "WORKOUT_NOT_FOUND",
                    "Lauf nicht gefunden.",
                    "none",
                  )
                : failureText(
                    "STORAGE_UNAVAILABLE",
                    "Laufauswertung konnte nicht geladen werden.",
                    "retry_same_request",
                  ),
            },
          ],
        };
      }
    },
  );
  const week = new RunWeekService(runs);
  server.registerTool(
    "get_run_week",
    {
      description:
        "Zeigt die Trainingswoche (Montag bis Sonntag) mit Laufen und Kraft: geplant, erledigt, verpasst, fertiges Cardio in days[].cardio (kein Lauf), dazu in days[].planned und open_units (ohne festen Tag) die offenen Einheiten laut Plan, noch nicht eingetragen (ein Tag damit ist nicht frei), die Laufeinheiten mit aktueller Stufe und Arnolds nächste Vorschläge (nur Vorschau, nichts wird gespeichert). steps ist der Ablauf eines geplanten Laufs in Worten. Alle Zahlen kommen fertig von Arnold; unbekannte Werte sind null, nie 0. timezone angeben. Nichts selbst nachrechnen oder planen.",
      inputSchema: GetRunWeekInputSchema,
      outputSchema: RunWeekResponseSchema,
    },
    async (input) => {
      try {
        const { week: payload, run_routines } = await week.viewForChat(
          input,
          actorContext,
        );
        return {
          content: [
            { type: "text" as const, text: `Trainingswoche.${run_routines}` },
          ],
          structuredContent: payload,
        };
      } catch {
        return {
          isError: true,
          content: [
            {
              type: "text" as const,
              text: failureText(
                "STORAGE_UNAVAILABLE",
                "Trainingswoche konnte nicht geladen werden.",
                "retry_same_request",
              ),
            },
          ],
        };
      }
    },
  );
  server.registerTool(
    "schedule_run_week",
    {
      description: `Verteilt die Laufeinheiten des aktiven Plans auf die nächsten sieben Tage, in zwei Schritten. Schritt 1 (confirm weglassen): Vorschau mit Tagen, Dauer, Stufe, Begründungen und Hinweisen (z. B. harter Lauf am Beintag); es wird nichts gespeichert. Dem Nutzer die Vorschau zeigen und fragen. Schritt 2 erst nach seinem ausdrücklichen Ja: derselbe Aufruf mit confirm true, request_id und preview_hash aus der Vorschau; das speichert genau diese Woche einmal. Haben sich die Daten geändert und der Server lehnt ab, eine neue Vorschau zeigen. Steht in den Hinweisen die Rückfrage nach Schmerzen am Tag nach den Lauf-Geh-Einheiten, den Nutzer fragen und seine Antwort als pain_next_day (true/false) in beiden Schritten mitgeben; sie gilt nur für diesen Aufruf und wird nicht gespeichert. Ohne Antwort steigt die Stufe nicht. ${NEVER} Erfolg wird erst gemeldet, wenn Läufe, Protokoll und Quittung gemeinsam gespeichert sind; bei retry_same_request denselben Aufruf mit derselben request_id wiederholen.`,
      inputSchema: ScheduleRunWeekInputSchema,
      outputSchema: ScheduleRunWeekResponseSchema,
    },
    async (input: unknown) => {
      const payload = await week.schedule(input, actorContext);
      return {
        isError: !payload.ok,
        structuredContent: payload,
        content: [
          {
            type: "text" as const,
            text: !payload.ok
              ? [
                  failureText(
                    payload.error!.code,
                    payload.error!.message,
                    payload.error!.recovery,
                  ),
                  ...(payload.error!.details.length
                    ? [`Details: ${payload.error!.details.join("; ")}`]
                    : []),
                ].join("\n")
              : payload.mode === "preview"
                ? "Vorschau der Woche; nichts gespeichert."
                : payload.replayed
                  ? "Bereits bestätigte Woche; keine weitere Änderung."
                  : "Woche gespeichert und verifiziert.",
          },
        ],
      };
    },
  );
  for (const operation of RUN_WRITE_OPERATIONS) {
    server.registerTool(
      operation,
      {
        description: `${descriptions[operation]} Erfolg wird erst gemeldet, wenn Änderung, Protokoll und Quittung gemeinsam gespeichert sind. Bei einem Fehler mit retry_same_request denselben Aufruf mit derselben request_id wiederholen.`,
        inputSchema: RunWriteInputs[operation],
        outputSchema: RunWriteResponseSchema,
      },
      async (input: unknown) => {
        const payload = await runs.execute(operation, input, actorContext);
        return {
          isError: !payload.ok,
          structuredContent: payload,
          content: [{ type: "text" as const, text: textFor(payload) }],
        };
      },
    );
  }
}
