import { failureText } from "../shared/write-recovery.js";
import { z } from "zod";
import type { McpServer } from "@modelcontextprotocol/server";
import {
  WorkoutContextSchema,
  WriteInputs,
  WriteResponseSchema,
  type WriteOperation,
} from "../shared/workout-contract.js";
import type { ArnoldDataSource } from "./arnold-source.js";
import type { WorkoutLoggingService } from "./workout/service.js";
import { proposeActivePlan } from "./workout/proposal.js";
import { strengthAdviceFor } from "./workout/advice.js";
import { trainingView } from "./plan/adjustment-rules.js";
import { restHintFor } from "./workout/rest-review.js";
import {
  DeclineTrainingOfferOutputSchema,
  declineTrainingOffer,
  readinessOfferFor,
} from "./workout/readiness-advice.js";
import { DeclineTrainingOfferInputSchema } from "../shared/workout-contract.js";

const descriptions: Record<WriteOperation, string> = {
  start_workout:
    "Nur für das Eintragen Satz für Satz während des Trainings; nach dem Training log_workout verwenden. Startet eine Trainingseinheit, optional mit einer unveränderten Planversion. workout_date_local ist das lokale Kalenderdatum des Nutzers (für „gestern“ der gestrige Tag); ein Datum in der Zukunft wird abgelehnt. Läuft die Einheit für den Tag schon, sagt Arnold das: mit der genannten workout_id weitermachen. Gleiche request_id für Retries verwenden.",
  log_workout_sets:
    "Speichert einen oder mehrere tatsächliche Sätze als geprüften Batch. Nur aufrufen, wenn Übung, Wiederholungen und Gewicht (oder Körpergewicht) genannt sind; fehlt etwas oder widersprechen sich die Angaben, zuerst nachfragen. Lastbasis, Wiederholungsbasis, Geräteanzahl, Ausführung und Seite sind ausdrücklich erforderlich; nichts wird verdoppelt oder geraten (Kurzhanteln: load_basis per_implement, implement_count 2). Nennt der Nutzer kein Gewicht, danach fragen; ein unbekanntes Gewicht nie als load_kg 0 senden. 0 kg speichert Arnold bei Hantel, Stange oder Gerät nur nach ausdrücklicher Bestätigung; bei Körpergewicht ist kein Gewicht nötig. Anstrengung als rir, nicht als rpe. Über 500 kg oder über 100 Wiederholungen verlangt Arnold eine Bestätigung: dann beim Nutzer nachfragen und nur nach ausdrücklichem Ja mit confirm_unusual_values: true erneut senden.",
  update_set:
    "Korrigiert einen gespeicherten Satz anhand stabiler set_id und expected_row_revision, z. B. „10 statt 8 Wiederholungen“; nicht verwerfen und neu anlegen. Vorher das Zieltraining eindeutig bestimmen: Datum (workout_date_local) und Übung müssen zu dem passen, was der Nutzer nennt („heute“ ist das lokale Datum von heute). Passt kein oder mehr als ein Training, nachfragen statt ein ähnliches zu ändern. Abgeschlossene Workouts benötigen correct_completed, correction_reason und besondere Berechtigung. Für ungewöhnliche Werte gilt dieselbe Bestätigung wie bei log_workout_sets.",
  void_set:
    "Storniert einen Satz anhand set_id und expected_row_revision; er zählt danach nicht mehr, bleibt aber im Verlauf. Bei mehreren möglichen Sätzen zuerst fragen, welcher gemeint ist. Bei Retry dieselbe request_id verwenden.",
  complete_workout:
    "Schließt ein laufendes Training mit mindestens einem aktiven Satz ab. expected_row_revision ist erforderlich; Endzeit nur angeben, wenn bekannt. Ist dieselbe Einheit für den Tag schon gespeichert, sagt Arnold das: den Nutzer fragen, ob zusätzlich speichern, das frühere danach zurücknehmen oder abbrechen.",
  cancel_workout:
    "Bricht ein geplantes oder laufendes Training ab. Sätze und historische Referenzen bleiben erhalten.",
  log_workout:
    "Trägt ein ganzes Training in einem Schritt ein und schließt es ab. Der Standardweg, wenn der Nutzer nach dem Training berichtet (z. B. „Push A gemacht, alles wie letztes Mal“): session_id des Trainingstags aus get_next_workout (proposals) angeben; ohne exercises werden genau die Sätze des Vorschlags gespeichert (Arnolds Empfehlung aus dem zuletzt gespeicherten Training mit der Übung, auch beim Nachtragen eines früheren Tages; ohne Wiederholungsbereich im Plan die Werte vom letzten Mal; sonst Planziel). Sagt der Nutzer ausdrücklich „alles wie letztes Mal“, same_as_last_time: true senden: dann die Sätze vom letzten Mal statt der Empfehlung. Eine geänderte Satzanzahl behält Wiederholungen und Gewicht des Vorschlags. Zusatzgewicht bei Körpergewichtsübungen mit load_basis added und load_kg. In exercises nur Abweichungen nennen: Tausch (plan_item_id und neue exercise_id), Weglassen (plan_item_id und skip), andere Werte (set_count, reps, load_kg oder sets einzeln) oder eine zusätzliche Übung (nur exercise_id). Sagt der Nutzer klar, was er gemacht hat, sofort speichern und nicht vorher um Bestätigung bitten; nur nachfragen, wenn Werte fehlen (die Antwort nennt sie) oder die Übung unklar ist. Für getauschte oder zusätzliche Übungen das Gewicht so angeben, wie der Nutzer es nennt; nennt er keines, fragt Arnold nach – dann den Nutzer fragen, nie aus dem Verlauf oder Plan ergänzen und nie load_kg 0 für ein unbekanntes Gewicht senden. Ist derselbe Trainingstag für dieses Datum schon gespeichert, sagt Arnold das: den Nutzer fragen, ob ersetzen (replaces_workout_id), zusätzlich speichern (confirm_duplicate: true) oder nichts. Ist er mit Sätzen noch offen: fragen, ob das offene weitergeht. Danach show_arnold_dashboard mit card history und der workout_id des gespeicherten Trainings aufrufen: Die Karte zeigt es, dort kann der Nutzer einzelne Sätze korrigieren oder verwerfen. Einzelne Werte im Chat korrigiert update_set; das ganze Training nimmt void_workout nach dem Ja des Nutzers zurück. Sagt der Nutzer, wie schwer eine Übung war („zwei wären noch gegangen“, „ging nichts mehr“), effort_rir bei dieser Übung mitsenden (Wiederholungen in Reserve nach dem letzten Satz, 0 = keine mehr); nie schätzen und nicht danach fragen. Halteübungen (Plank, Wandsitzen) zählen Sekunden: der Vorschlag nennt target_seconds bzw. duration_s je Satz, Wiederholungen sind dort 0; der Nutzer sagt „45 Sekunden“ → duration_s 45 mit reps 0. Eine erledigte eigene Cardio-Einheit (Rad, Crosstrainer, Rudern, Gehen) trägt kind cardio mit minutes, intensity und modality ein (nur was der Nutzer nennt, Unbekanntes weglassen); Arnold ordnet sie der geplanten Cardio-Einheit zu. Nennt der Nutzer, wie anstrengend die ganze Einheit war, session_rpe mitsenden (0 bis 10); sonst später rate_workout.",
  rate_workout:
    "Trägt die Anstrengung der ganzen Einheit (session_rpe von 0 bis 10) für ein abgeschlossenes Kraft- oder Cardio-Training nach, z. B. „das Training war eine 7“. Nur mit der Zahl des Nutzers, nie schätzen. Das erste Setzen braucht keine Begründung; einen schon gespeicherten anderen Wert überschreibt nur ein ausdrücklich autorisierter Korrekturvorgang. Läufe bewertet rate_run. expected_row_revision ist optional; dieselbe request_id wiederholt die Quittung.",
  void_workout:
    "Nimmt ein gespeichertes oder laufendes Training vollständig zurück: Status verworfen, alle Sätze storniert, nichts wird physisch gelöscht. Nur auf ausdrücklichen Wunsch, z. B. wenn ein Training doppelt oder versehentlich eingetragen wurde. correction_reason kurz angeben. Ist dasselbe Training für den Tag noch einmal gespeichert und ersetzt es dieses, dessen Kennung als replaced_by_workout_id mitsenden: Es übernimmt die Messwerte der Uhr.",
  create_exercise:
    "Legt eine eigene Übung an, die der Katalog nicht hat; vorher immer mit find_exercises suchen. primary_muscles angeben, sonst kann die Übung nicht in einen Arnold-Plan und ihre Sätze zählen für keinen Muskel. Ist der Hauptmuskel nicht eindeutig, den Nutzer fragen, nie raten. Danach passt die exercise_id in log_workout, replace_plan_exercise und picks. Gibt es die eigene Übung unter genau diesem Namen schon ohne Muskeln, ergänzt der Aufruf sie. Verändert keinen Trainingsplan. Bei möglichen Katalogtreffern wird nichts angelegt.",
  create_training_goal:
    "Legt ein Ziel an: body_weight (Zielgewicht in kg), exercise_load (Zielgewicht einer Übung in kg, in der Lastdefinition der Übung, z. B. pro Hantel), exercise_reps (Wiederholungen in einem Satz, z. B. Klimmzüge), run_distance (Kilometer am Stück laufen), run_duration (Minuten am Stück laufen) oder run_time_for_distance (eine Strecke in einer Zeit laufen: run_distance_m in Metern, target_value in Sekunden, z. B. 5000 m unter 25 Minuten = 1500; kleiner ist besser). Laufziele haben keine Übung. Nur nach ausdrücklichem Wunsch des Nutzers; den Zielwert nie erfinden. Den Startwert ermittelt Arnold selbst aus den gespeicherten Daten (bei Läufen nur aus gemessenen Werten: Zwischenzeiten der Uhr, Kilometerrunden oder ein ganzer Lauf genau dieser Strecke; nie hochgerechnet). Pro Art und Übung (bei Zeitzielen pro Strecke) gibt es ein aktives Ziel; existiert es schon, nennt Arnold dessen goal_id, dann update_training_goal verwenden.",
  update_training_goal:
    "Ändert den Zielwert eines aktiven Ziels anhand goal_id und expected_row_revision (aus show_arnold_dashboard, card goals). Der Wert steht in der Einheit der Zielart (bei run_time_for_distance Sekunden).",
  archive_training_goal:
    "Beendet ein Ziel (z. B. erreicht oder nicht mehr gewünscht). Es bleibt im Verlauf erhalten, wird aber nicht mehr angezeigt. Vorher beim Nutzer nachfragen.",
  log_body_weight:
    "Speichert das Körpergewicht eines Tages in kg. measured_on ist das lokale Kalenderdatum; ein Datum in der Zukunft wird abgelehnt. Ein zweiter Eintrag am selben Tag ersetzt den ersten. Nur speichern, wenn der Nutzer sein Gewicht nennt; nie schätzen.",
  void_body_weight:
    "Verwirft einen falsch eingetragenen Körpergewichtseintrag anhand body_weight_id und expected_row_revision. Keine physische Löschung.",
};
export function registerWorkoutTools(
  server: McpServer,
  source: ArnoldDataSource,
  logging?: WorkoutLoggingService,
  actorContext?: unknown,
  clock: () => Date = () => new Date(),
) {
  const nextWorkout = async ({ workout_id }: { workout_id?: string }) => {
    try {
      let canWrite = false,
        canCorrect = false;
      if (logging) {
        try {
          const actor = await logging.actor(actorContext);
          canWrite = true;
          canCorrect = actor.permissions.includes("correct_completed");
        } catch {
          /* capabilities fail closed */
        }
      }
      // UX-008: a running adjustment for a while stands in for the plan.
      const stored = (await source.load()).dataset;
      const dataset = trainingView(stored, clock());
      const workout =
        dataset.workouts.find((w) => w.workout_id === workout_id) ?? null;
      if (workout_id && !workout)
        return {
          isError: true,
          content: [
            {
              type: "text" as const,
              text: failureText(
                "WORKOUT_NOT_FOUND",
                "Trainingseinheit nicht gefunden.",
                "reload_then_retry",
              ),
            },
          ],
          _meta: {
            arnold: {
              code: "WORKOUT_NOT_FOUND",
              retryable: false,
              recovery: "reload_then_retry",
            },
          },
        };
      // W6-03: the rest hint stands next to `advice`. The
      // server clock only cuts "recent" coarsely (14 days), like the advice.
      const rest_hint = await restHintFor(
        stored,
        source,
        clock().toISOString().slice(0, 10),
      );
      // W6-04b: the watch offer, recomputed on every read
      // from the stored values; reading writes nothing.
      const readiness_offer = await readinessOfferFor({
        dataset: stored,
        source,
        logging,
        now: clock(),
      });
      const payload = WorkoutContextSchema.parse({
        tracker_id: dataset.config.tracker_id,
        workout,
        sets: dataset.sets.filter((s) => s.workout_id === workout_id),
        workouts: dataset.workouts.filter((w) => w.status === "in_progress"),
        proposals: proposeActivePlan(dataset),
        // About the normal plan, also while an adjustment applies.
        advice: strengthAdviceFor(stored, clock()),
        ...(rest_hint ? { rest_hint } : {}),
        ...(readiness_offer ? { readiness_offer } : {}),
        exercises: dataset.exercises.filter((e) => e.status === "active"),
        plans: dataset.plans,
        plan_items: dataset.planItems,
        write_mode: logging?.mode ?? "disabled",
        can_write: canWrite,
        can_correct_completed: canCorrect,
      });
      return {
        content: [
          {
            type: "text" as const,
            text: "Aktueller Workout-Zustand mit Revisionen.",
          },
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
              "Workout konnte nicht geladen werden.",
              "retry_same_request",
            ),
          },
        ],
        _meta: {
          arnold: {
            code: "STORAGE_UNAVAILABLE",
            retryable: true,
            recovery: "retry_same_request",
          },
        },
      };
    }
  };
  server.registerTool(
    "get_next_workout",
    {
      description:
        "Lädt den Stand für das nächste Training: Arnolds Vorschlag je Einheit, offene Trainings und die IDs und Revisionen zum Eintragen. exercises nennt nur die Übungen des Plans und die schon trainierten; jede andere mit find_exercises suchen. Jede Übung im Vorschlag mit progression trägt Arnolds Empfehlung für das nächste Training (decision, change_kg, Wiederholungsbereich, last_sets vom letzten Mal); diese Werte nie selbst neu berechnen. warmup sind Arnolds Aufwärmsätze vor dem ersten Arbeitssatz der Hauptübung; sie werden nicht gespeichert, nie als Sätze an log_workout senden. Mit set_scheme top_backoff ist der erste Satz der schwere und die folgenden sind etwa 10 % leichter, zwei Gewichte sind dann gewollt. In einer leichteren Woche trägt die Übung lighter: true, dann steigert Arnold nichts. advice ist Arnolds Hinweis zum Kraftplan als Ganzem: lighter_week.suggested true heißt, mindestens die Hälfte der zuletzt trainierten Übungen steckt gleichzeitig fest oder war am Limit, dann eine leichtere Woche anbieten (create_plan_adjustment mit lighter true, erst nach Ja); more_sets nennt Übungen, die feststecken, obwohl noch Reserve war, und deren Muskelgruppe unter etwa 10 Wochensätzen liegt, dann einen Satz mehr als Planänderung anbieten. Beides nur anbieten, nie selbst umsetzen, und höchstens eines davon pro Gespräch. readiness_offer (nur wenn vorhanden) ist ein Angebot aus den Uhrwerten des Nutzers für die heutige harte Einheit: message_de dem Nutzer vorlesen und fragen. Bei Ja create_plan_adjustment mit genau apply.input aufrufen (ist apply null, die Verschiebung im Gespräch anbieten), bei Nein decline_training_offer mit offer_id; nie selbst umsetzen und nie nach einem Nein erneut anbieten. Bestätigt keine zuvor unklare Schreiboperation; dafür dieselbe request_id erneut aufrufen.",
      inputSchema: z.strictObject({ workout_id: z.string().min(1).optional() }),
      outputSchema: WorkoutContextSchema,
    },
    nextWorkout,
  );
  // The earlier name. Only cards opened before the rename still call it; the
  // model does not see it.
  server.registerTool(
    "get_workout",
    {
      description:
        "Nur für früher geöffnete Karten: liefert dasselbe wie get_next_workout. Im Chat get_next_workout verwenden.",
      inputSchema: z.strictObject({ workout_id: z.string().min(1).optional() }),
      outputSchema: WorkoutContextSchema,
      _meta: { ui: { visibility: ["app"] } },
    },
    nextWorkout,
  );
  // Disabled/default Arnold connections retain a read-only surface.
  if (!logging || logging.mode === "disabled") return;
  // W6-04b: a "no" to an offer (watch values, old-plan offer), in both ways.
  server.registerTool(
    "decline_training_offer",
    {
      description:
        'Merkt ein Nein des Nutzers zu einem Angebot von Arnold: offer_id aus readiness_offer (get_next_workout, get_arnold_dashboard) oder "plan-rules-offer" (plan_rules_offer der Übersicht). Das Angebot kommt danach nicht wieder. Nur nach dem ausdrücklichen Nein des Nutzers aufrufen; ändert keine Trainingsdaten. Gleiche request_id für Retries verwenden.',
      inputSchema: DeclineTrainingOfferInputSchema,
      outputSchema: DeclineTrainingOfferOutputSchema,
    },
    async (input: unknown) => {
      const payload = await declineTrainingOffer(logging, input, actorContext);
      return {
        isError: !payload.ok,
        structuredContent: payload,
        content: [
          {
            type: "text" as const,
            text: payload.ok
              ? "Gemerkt, Arnold bietet das nicht wieder an."
              : (payload.error?.message ?? "Nicht gemerkt."),
          },
        ],
      };
    },
  );
  for (const operation of Object.keys(WriteInputs) as WriteOperation[]) {
    server.registerTool(
      operation,
      {
        description: `${descriptions[operation]} Erfolg wird erst gemeldet, wenn Änderung, Protokoll und Quittung gemeinsam gespeichert sind. Bei einem Fehler mit retry_same_request denselben Aufruf mit derselben request_id wiederholen.`,
        inputSchema: WriteInputs[operation],
        outputSchema: WriteResponseSchema,
      },
      async (input: unknown) => {
        const payload = await logging.execute(operation, input, actorContext);
        return {
          isError: !payload.ok,
          structuredContent: payload,
          content: [
            {
              type: "text" as const,
              text: payload.ok
                ? payload.replayed
                  ? "Bereits bestätigter Vorgang; keine weitere Änderung."
                  : "Änderung gespeichert und verifiziert."
                : [
                    failureText(
                      payload.error!.code,
                      payload.error!.message,
                      payload.error!.recovery,
                    ),
                    ...(payload.error!.details.length
                      ? [`Details: ${payload.error!.details.join("; ")}`]
                      : []),
                  ].join("\n"),
            },
          ],
        };
      },
    );
  }
}
