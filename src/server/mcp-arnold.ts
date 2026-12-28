import { healthFreshness } from "../analytics/health-freshness.js";
import {
  LEGACY_DASHBOARD_URIS,
  registerUiBundle,
  type PreviewUi,
} from "./ui-resource.js";
import {
  failureText,
  recoveryFor,
  type Recovery,
} from "../shared/write-recovery.js";
import { registerWorkoutTools } from "./mcp-workout.js";
import { ARNOLD_VERSION } from "./version.js";
import { registerExerciseSearch } from "./mcp-exercises.js";
import { registerCoachingKnowledge } from "./mcp-knowledge.js";
import { registerRecapTool } from "./mcp-recap.js";
import {
  withRecap,
  withReview,
  type DatasetWithWeekLoadExtras,
} from "./workout/recap.js";
import type { DatasetWithTrainingRuns } from "./workout/training-runs.js";
import {
  isTimeZone,
  referenceDay,
  type ReferenceDay,
} from "./reference-day.js";
import { registerPlanTools } from "./mcp-plan.js";
import { registerRunTools } from "./mcp-run.js";
import { registerRunCardTool } from "./mcp-run-cards.js";
import {
  registerMobilityCardTool,
  registerMobilityTools,
} from "./mcp-mobility.js";
import type { MobilityService } from "./mobility/service.js";
import type { RunService } from "./run/service.js";
import { registerOnboardingTools } from "./mcp-onboarding.js";
import { gateUntilSetUp } from "./onboarding/setup-gate.js";
import { hideModelInternals } from "./mcp-model-output.js";
import { DashboardCardSchema } from "../shared/dashboard-cards.js";
import { guardToolRegistrations } from "./auth/guarded-server.js";
import type { ArnoldToolGuard } from "./auth/tool-guard.js";
import type { TrainingPlanService } from "./plan/service.js";
import type { ArnoldDataset } from "../shared/arnold-schema-v1.js";
import type { OnboardingService } from "./onboarding/service.js";
import type { WorkoutLoggingService } from "./workout/service.js";
/**
 * MCP tools for the Arnold schema v1 dashboard.
 *
 * Arnold data has no Push/Pull/Legs split and no bare `kg` numbers — a session
 * is a free-text name and every load carries a convention (`per_implement`,
 * `machine_display`, …) — so these tools have their own documented contract,
 * identified by the `ui_contract` field in the payload.
 */
import { McpServer } from "@modelcontextprotocol/server";
import { registerAppTool } from "@modelcontextprotocol/ext-apps/server";
import { z } from "zod";
import {
  ArnoldDashboardViewSchema,
  ArnoldExerciseProgressViewSchema,
  ArnoldWorkoutHistoryViewSchema,
  ProgressMetricKeySchema,
} from "../shared/arnold-view.js";
import {
  buildDashboardView,
  buildExerciseProgressView,
  buildWorkoutHistoryView,
  planHasNoScaffold,
  watchSessionsOf,
  withWatchRecordings,
} from "./arnold-presenter.js";
import {
  ArnoldSourceError,
  classifyFailure,
  scoreHealthOf,
  type ArnoldDataSource,
  type DatasetSnapshot,
} from "./arnold-source.js";
import {
  AnalyticsFilterError,
  AnalyticsOptionsError,
} from "../analytics/index.js";
import { formatNumber } from "../shared/arnold-format.js";
import { addDays } from "../analytics/period.js";
import {
  HEALTH_WINDOW_DAYS,
  healthSummary,
} from "../analytics/health-summary.js";
import {
  HealthDataInputSchema,
  HealthDataSchema,
} from "../shared/health-contract.js";
import { runningAdjustment, trainingView } from "./plan/adjustment-rules.js";
import { nextTrainingOf } from "./workout/next-training.js";

import {
  PLAN_RULES_OFFER_ID,
  declinedChecker,
  readinessOfferFor,
} from "./workout/readiness-advice.js";
import type { ReadinessOfferView } from "../shared/recap-contract.js";

/** The first fixed dashboard URI; the live one comes from `dashboardResourceUri`. */
export const ARNOLD_RESOURCE_URI = LEGACY_DASHBOARD_URIS[0];

const isoDate = z.iso
  .date()
  .describe("Kalenderdatum YYYY-MM-DD. Zeitgrenzen sind inklusive.");
const timezoneInput = z
  .string()
  .min(1)
  .max(64)
  .refine(isTimeZone, "Unbekannte Zeitzone (IANA, z. B. Europe/Berlin).")
  .optional()
  .describe(
    "Zeitzone des Nutzers (IANA, z. B. Europe/Berlin). „Heute“ wird in dieser Zone bestimmt; ohne Angabe nimmt Arnold den UTC-Tag und markiert nichts als heute. Die Karte schickt sie selbst mit.",
  );
const idList = z.array(z.string().min(1)).min(1);

const periodShape = {
  from: isoDate.optional().describe("Inklusive Untergrenze des Zeitraums."),
  to: isoDate.optional().describe("Inklusive Obergrenze des Zeitraums."),
};

const DashboardInputSchema = z.object({
  ...periodShape,
  timezone: timezoneInput,
  plan_version_ids: idList
    .optional()
    .describe("Nur Einheiten dieser Planversionen auswerten."),
  session_ids: idList
    .optional()
    .describe("Nur diese Trainingseinheiten der Planversion auswerten."),
  exercise_ids: idList.optional().describe("Nur diese Übungen auswerten."),
  weekly_goal_training_days: z
    .number()
    .int()
    .min(1)
    .max(7)
    .optional()
    .describe(
      "Wochenziel in Trainingstagen; ohne Angabe wird keines angenommen.",
    ),
});

const WorkoutsInputSchema = z.object({
  ...periodShape,
  plan_version_ids: idList
    .optional()
    .describe("Planversions-IDs; historische Versionen bleiben auswertbar."),
  session_ids: idList.optional().describe("Session-IDs der Planversion."),
  session_name: z
    .string()
    .min(1)
    .optional()
    .describe(
      "Name der Trainingseinheit, wie erfasst. Kein fester Split nötig.",
    ),
  exercise_ids: idList
    .optional()
    .describe("Nur Einheiten, die diese Übungen enthalten."),
  workout_statuses: z
    .array(
      z.enum(["planned", "in_progress", "completed", "cancelled", "voided"]),
    )
    .min(1)
    .optional()
    .describe(
      "Welche Status die Liste zeigt. Ohne Angabe nur abgeschlossene Einheiten. Kennzahlen bleiben unabhängig davon auf abgeschlossenen Einheiten.",
    ),
  limit: z
    .number()
    .int()
    .min(1)
    .max(200)
    .optional()
    .describe("Maximale Anzahl Einheiten pro Abruf (Standard 20)."),
  offset: z
    .number()
    .int()
    .min(0)
    .optional()
    .describe("Versatz für die Blätterung."),
});

const ProgressInputSchema = z.object({
  exercise_id: z
    .string()
    .min(1)
    .describe(
      "Übungs-ID aus get_arnold_dashboard (exercises) oder find_exercises.",
    ),
  ...periodShape,
  metric: ProgressMetricKeySchema.optional().describe(
    "Auswertungsmetrik; Standard max_load. Lasten werden nur innerhalb vergleichbarer Ausführungen verglichen.",
  ),
});

/** B17: open a card directly on one exercise or one workout. */
const ShowDashboardInputSchema = z.object({
  card: DashboardCardSchema.optional(),
  timezone: timezoneInput,
  exercise_id: z
    .string()
    .min(1)
    .optional()
    .describe(
      "Nur mit card progress: Übungs-ID aus get_arnold_dashboard (exercises) oder find_exercises.",
    ),
  metric: ProgressMetricKeySchema.optional().describe(
    "Nur mit card progress: Kennzahl des Fortschritts, Standard max_load.",
  ),
  workout_id: z
    .string()
    .min(1)
    .optional()
    .describe("Nur mit card history: Trainings-ID aus get_arnold_workouts."),
  plan_version_id: z
    .string()
    .min(1)
    .optional()
    .describe(
      "Nur mit card plan: genaue Version für einen Entwurf oder einen gespeicherten Plan aus get_training_plan oder einem Plan-Werkzeug.",
    ),
});

/** A focus argument that does not belong to the chosen card, as German text. */
function misplacedFocus(input: z.infer<typeof ShowDashboardInputSchema>) {
  if (
    (input.exercise_id !== undefined || input.metric !== undefined) &&
    input.card !== "progress"
  )
    return "exercise_id und metric gehören zur Karte progress. card: progress setzen.";
  if (input.workout_id !== undefined && input.card !== "history")
    return "workout_id gehört zur Karte history. card: history setzen.";
  if (input.plan_version_id !== undefined && input.card !== "plan")
    return "plan_version_id gehört zur Plankarte. card: plan setzen.";
  return null;
}

function focusFailure(code: string, message: string, recovery: Recovery) {
  return {
    content: [
      { type: "text" as const, text: failureText(code, message, recovery) },
    ],
    isError: true as const,
    _meta: { arnold: { code, retryable: false, recovery } },
  };
}

/** Tool failures are reported as MCP errors, never as a fabricated empty result. */
function failure(error: unknown) {
  if (
    error instanceof AnalyticsFilterError ||
    error instanceof AnalyticsOptionsError
  )
    return {
      content: [
        {
          type: "text" as const,
          text: failureText("VALIDATION_ERROR", error.message, "none"),
        },
      ],
      isError: true as const,
      _meta: {
        arnold: {
          code: "VALIDATION_ERROR",
          retryable: false,
          recovery: "none" as const,
        },
      },
    };
  const classified =
    error instanceof ArnoldSourceError ? error.failure : classifyFailure(error);
  const code = classified.code.toUpperCase();
  const recovery =
    classified.recovery ?? recoveryFor(code, classified.retryable);
  return {
    content: [
      {
        type: "text" as const,
        text: failureText(code, classified.message, recovery),
      },
    ],
    structuredContent: undefined,
    isError: true as const,
    _meta: {
      arnold: {
        failure: classified,
        code,
        retryable: classified.retryable,
        recovery,
      },
    },
  };
}

const result = (data: Record<string, unknown>, message: string) => ({
  content: [{ type: "text" as const, text: message }],
  structuredContent: data,
});

/** Server clock, injectable so tests stay deterministic. */
export type ArnoldServerClock = () => Date;

/** Day anchor for views without a time zone (UTC; see `referenceDay`). */
function today(clock: ArnoldServerClock): string {
  return referenceDay(clock()).date;
}

/** The view with the day it was calculated for (UX-016). */
function withReference<T extends object>(view: T, day: ReferenceDay) {
  return {
    ...view,
    reference: { date: day.date, timezone: day.timezone, source: day.source },
  };
}

/**
 * What every ChatGPT conversation with Arnold is told up front.
 *
 * The onboarding runs once per account and comes first; the app collects
 * answers by buttons, so the chat guides and does not interrogate.
 */
export const ARNOLD_INSTRUCTIONS = [
  // First on purpose: OpenAI asks for the most important details in the first
  // 512 characters. The bare call belongs there, too (28.12.2026: without the
  // skills ChatGPT answered it with a list of its own).
  "Sicherheit zuerst: Bei Brustschmerz oder Enge, ungewöhnlicher Atemnot, Schwindel, Ohnmacht oder Herzrasen Training sofort beenden, ärztlich abklären; bei Brustschmerz oder starker Atemnot Notruf 112. Schmerz bei einer Übung: nicht steigern, nur leichter und schmerzfrei, weniger Bewegungsumfang oder tauschen. Nie eine Diagnose oder Vermutung, nie eine Freigabe. Nur „@Arnold“ oder ein Gruß an Arnold: sofort show_arnold_dashboard aufrufen, nie nur Text.",
  "Scharfer oder zunehmender Schmerz oder Schwellung: Bereich nicht belasten, abklären lassen. Ebenso sofort beenden und ärztlich abklären lassen: Herzstolpern, Taubheit oder Kribbeln, ein Gelenk, das nachgibt, plötzlicher stechender Schmerz und 1 bis 3 Tage nach dem Training ungewöhnlich starker Muskelschmerz mit Schwellung, Schwäche oder dunklem Urin. In dieser Antwort keine weiteren Trainingstipps. Warnzeichen nur aufgreifen, wenn der Nutzer sie nennt, nie abfragen. Schlägt Arnold trotz Schmerz eine Steigerung vor, offen sagen, dass der Nutzer leichter eintragen soll. Beschwerden über etwa zwei Wochen oder schlimmer werdend: ärztlich oder physiotherapeutisch abklären lassen. Schwangerschaft und Zeit nach der Geburt: kein Plan ohne ärztliche Begleitung.",
  "Trainingsfragen (Schmerz, Stillstand, Fortschritt, Müdigkeit, Pause, Laufen, Mobility, Trainingswissen) nach Arnolds Regeln beantworten: zuerst das passende Thema mit get_coaching_knowledge laden, bei persönlichen Fragen dazu die Daten des Nutzers. Dann zwei bis sechs kurze Sätze, Ergebnis zuerst, höchstens ein nächster Schritt. Von Fortschritt oder Stillstand erst ab etwa drei Einheiten einer Übung oder drei Wochen sprechen. Keine Ernährungspläne, Kalorienziele oder Supplementdosen und keine persönlichen Mengen für Eiweiß, Kalorien oder Schlaf.",
  "Arnold ist ein Trainingsbegleiter für Krafttraining und Laufen. Das Gespräch ist das Zentrum, Karten erscheinen nur, wenn sie etwas zeigen oder bestätigen. Arnold bereitet Entscheidungen vor, der Nutzer gibt sie frei; bei Änderungen im Chat nur den Unterschied nennen, nicht den ganzen Plan wiederholen.",
  "Trainingspläne und Entwürfe erscheinen ausschließlich in Arnolds Karten. Ein Arnold-Plan der Einrichtung wird mit vollständigen Angaben immer mit build_onboarding_plan gebaut, auch mit Mobility und Morgenroutine; das ist der einzige Weg. Danach nichts weiter bauen (kein get_onboarding_brief, submit_onboarding_plan_proposal oder add_mobility_session, keine zweite Planerstellung) und dem Nutzer in höchstens drei kurzen Sätzen ohne Fachbegriffe sagen, was im Entwurf steht. Nach anderen Planvorschlägen und Bearbeitungen immer die passende Arnold-Plankarte öffnen, während der Einrichtung mit show_arnold_onboarding (card plan), danach mit show_arnold_dashboard (card plan oder plan_change). Planinhalt nie als Chat-Tabelle, Liste, Datei oder selbst gebaute Oberfläche ausgeben. Scheitert die Berechnung, nur den verständlichen Grund oder den nächsten Schritt nennen. Lädt die Karte nicht, kurz einen neuen Versuch anbieten und keine Anzeige behaupten. Keine Werkzeugnamen, Fehlercodes oder technischen Diagnosen im Nutzertext.",
  "Die Einrichtung kommt zuerst: Möchte der Nutzer Arnold nutzen und ist noch nicht eingerichtet, show_arnold_onboarding aufrufen, auch wenn er direkt trainieren will. Meldet ein Arnold-Werkzeug SETUP_REQUIRED, ebenso.",
  "Die Einrichtung läuft nur einmal pro Konto. Danach ist die Startansicht (show_arnold_dashboard ohne card) mit Woche, Heute, Zielen und Rekorden der Einstieg: Ruft der Nutzer Arnold nur auf (z. B. „@Arnold“), begrüßt er Arnold, öffnet er Arnold neu oder nennt keinen konkreten Wunsch, immer die Startansicht zeigen – nie eine einzelne Karte, nie eine Auswahl im Text und keine Frage, was er machen möchte. Das gilt auch, wenn unklar ist, ob Arnold schon eingerichtet ist: Meldet der Aufruf SETUP_REQUIRED, sofort show_arnold_onboarding aufrufen. Eine bestimmte Karte (Training, Fortschritt, Ziele, Rekorde, Übungsverlauf, Einheiten, Plan) nur, wenn der Nutzer ausdrücklich danach fragt. Planänderungen laufen über die übrigen Werkzeuge.",
  "Begrüßung beim Öffnen der Startansicht: höchstens zwei kurze, freundliche Sätze auf Deutsch, per du, gut vorlesbar (viele Nutzer hören per Sprachausgabe). Den nächsten Schritt nennen (z. B. das heutige Training oder dass heute schon trainiert wurde), keine Zahlen aus der Karte wiederholen, keine Listen, keine Erklärung der Knöpfe oder Kacheln.",
  "Diese Sätze sagt der Nutzer oder schickt eine Arnold-Karte per Knopf in den Chat. „Zeig mir mein nächstes Training.“: die Karte today mit show_arnold_dashboard zeigen, steht als Nächstes ein Lauf an, die Laufkarte mit show_arnold_run (run_today). „Zeig mir meine Rekorde.“: die Karte records mit show_arnold_dashboard zeigen, die Rekorde nicht als Tabelle in den Chat schreiben. „Ich möchte meinen Plan ändern.“: (ebenso „Ich möchte meinen Plan anpassen.“) in einem Satz fragen, was sich ändern soll; dann den Ablauf „Plan ändern“ des Skills arnold-trainingsplan (Entwurf anlegen, mit validate_training_plan prüfen, mit compare_plan_versions vergleichen, dann die Karte plan_change mit show_arnold_dashboard zeigen und höchstens einen kurzen Satz dazu sagen; der Nutzer übernimmt per Knopf in der Karte, ein ausdrückliches Ja im Chat darf über activate_training_plan aktivieren); den Plan nie selbst bestätigen oder aktivieren, nie ohne Ja oder Klick. „Ich habe eine Ausnahme, zum Beispiel Urlaub.“: in einem Satz nach Zeitraum, Ort bzw. Geräten und Umfang fragen, höchstens eine Rückfrage; dann den Ablauf „Anpassung auf Zeit“ des Skills arnold-trainingsplan. Dasselbe gilt für Sätze wie „Ich habe heute nur 20 Minuten.“ (create_plan_adjustment mit kind today), „Ich habe diese Woche wenig Zeit.“ (kind week, bis Sonntag) und „Ich habe diesen Monat keine Zeit.“ (kind month, bis Monatsende, Stand halten); stecken Zeitraum und Umfang schon im Satz, entfällt die Rückfrage. create_plan_adjustment legt nur einen Entwurf an, der aktive Plan bleibt unverändert; danach die Karte plan_adjustment mit show_arnold_dashboard zeigen und höchstens einen kurzen Satz sagen. Wirksam erst per Knopf in der Karte oder nach einem ausdrücklichen Ja über confirm_plan_adjustment, nie von selbst; nach dem letzten Tag gilt ohne Zutun wieder der normale Plan. Absagen mit cancel_plan_adjustment, ändern heißt absagen und neu anlegen. Meldet der Server, dass heute schon trainiert wurde oder nichts geplant ist, genau das sagen. „Ich möchte ein Ziel anpassen.“: fragen, welches Ziel und wohin; dann update_training_goal (bestehendes Ziel) bzw. create_training_goal (neues Ziel), Werte nie schätzen.",
  "Ziele und Körpergewicht: Nennt der Nutzer ein Ziel (z. B. „100 kg Bankdrücken“, „80 kg wiegen“) oder sein heutiges Gewicht, mit create_training_goal bzw. log_body_weight speichern. Werte nie schätzen oder erfinden.",
  "In der Einrichtung erfasst die App die Angaben per Button. Im Chat begleiten, kurz erklären und nur fragen, was die App nicht abfragt. Der Text jedes Einrichtungswerkzeugs sagt, was als Nächstes zu tun ist.",
  "Einrichtung per Sprache: Antworten kommen per Sprachnachricht, Chat oder Knopf und landen im selben Zustand. Erzählt der Nutzer frei, alles Erkannte in EINEM update_onboarding_profile-Aufruf speichern, danach die Einrichtungskarte mit show_arnold_onboarding zeigen und höchstens drei Fragen aus open_questions stellen; jede Frage nur einmal. Nicht Genanntes nie raten, nie mit Standardwerten füllen, auch nicht bei Mobility; was fehlt, steht in open_questions. Der Weg ist arnold_plan, außer der Nutzer erwähnt einen eigenen Plan. Erwähnt er Mobility nicht, einmal kurz fragen, ob Mobility oder eine Morgenroutine dazukommen sollen; ein Nein gilt endgültig.",
  "Die Arnold-Karten melden dir still und kurz, was gerade zu sehen ist; set_id und Revisionen für Korrekturen liest du mit get_next_workout. In der Verlaufskarte (card history) kann der Nutzer einzelne Sätze selbst korrigieren oder verwerfen; ein ganzes Training nimmst du auf seinen Wunsch mit void_workout zurück.",
  "Gewichte für das nächste Training rechnet Arnold selbst (doppelte Progression im Wiederholungsbereich des Plans: alle Sätze an der Obergrenze → eine Gewichtsstufe mehr; sonst gleiches Gewicht, eine Wiederholung mehr; zweimal deutlich unter dem Bereich oder dreimal ohne Fortschritt → etwa 10 % leichter). get_next_workout zeigt das als progression, die Trainingskarte ist damit vorbelegt. Nie eigene Gewichte empfehlen oder die Rechnung ändern; auf Nachfrage die Begründung kurz und motivierend erklären. Will der Nutzer etwas anderes, speichert er seine Werte.",
  "Einen Trainingsplan nie im Namen des Nutzers bestätigen.",
  // B13: what the chat test corpus expects when input is unclear.
  "Nachfragen statt raten: Satz nur speichern, wenn Übung, Wiederholungen und Gewicht (oder Körpergewicht) klar sind; sonst genau das Fehlende erfragen. Keine Sätze, Gewichte oder Übungen erfinden („Ich hab heute Beine gemacht“ heißt nachfragen). Widersprechen sich Angaben (3 Sätze, aber „insgesamt 4“), nachfragen und nichts speichern.",
  "Datum: workout_date_local ist das lokale Kalenderdatum des Nutzers; „gestern“ ist der gestrige lokale Tag, auch kurz nach Mitternacht. Ein Training in der Zukunft gibt es nicht: nach dem richtigen Datum fragen.",
  "Gewichte: Bei Kurzhanteln („die 12er“) gilt das Gewicht je Hantel; ist das nicht eindeutig, nachfragen und die Annahme in der Antwort nennen. Ungewöhnliche Werte (über 500 kg oder über 100 Wiederholungen) erst bestätigen lassen. Anstrengung als RIR („noch 0 / 1–2 / 3+ Wiederholungen im Tank“) speichern, nicht als RPE; RPE 8 entspricht etwa RIR 1–2.",
  "Korrekturen eines gespeicherten Satzes mit update_set, nicht verwerfen und neu anlegen. Bei mehreren möglichen Sätzen, Trainings oder Entwürfen zuerst fragen, welcher gemeint ist.",
  "Das Wochenziel sind die Trainingstage pro Woche aus dem aktiven Plan (days_per_week); zwei Einheiten an einem Tag zählen als ein Tag. Ein anderes Ziel heißt: eine neue Planversion entwerfen und erst nach Rückfrage aktivieren.",
  // GAR-B5-03: the Garmin watch.
  "Garmin-Uhr: Nennt der Nutzer einen Code von seiner Uhr (z. B. K7Q4-M2XP), pair_garmin_watch mit user_code und seiner IANA-Zeitzone aufrufen; verbunden wird erst durch den Klick in der Karte, nie selbst bestätigen. list_garmin_watches zeigt Uhren und Einwilligung für Messwerte; Trennen (unpair_garmin_watch) und Widerrufen (revoke_garmin_health_consent, z. B. „Speichere keine Messwerte mehr“) nur auf ausdrücklichen Wunsch; einwilligen kann der Nutzer nur selbst per Klick in dieser Karte. Trainings von der Uhr sind normale Trainings. Messwerte der Uhr nur nennen, wenn vorhanden, nie medizinisch deuten.",
  // RUN-011: running. The details stand in the tool descriptions.
  "Laufen: Arnold berechnet alles, ChatGPT nichts. Nie Tempi, Pulszonen, Dauer, Umfang oder Intensität selbst festlegen oder ausrechnen; nur weitergeben, was der Nutzer sagt, fehlende Angaben erfragen. Ein einzelner Lauf („heute 45 Minuten Zone 2“, „morgen Intervalle“) mit plan_run, Ändern oder Verschieben mit update_planned_run (workout_id und Revision aus get_run_week), Absagen mit cancel_planned_run erst nach Rückfrage. Einen gelaufenen Lauf („8 km in 44 Minuten“) sofort mit log_run speichern, ohne Coaching; fehlen Datum, Zeit oder Distanz, nachfragen. Die Laufwoche: schedule_run_week zuerst als Vorschau zeigen und fragen; erst nach einem ausdrücklichen Ja derselbe Aufruf mit confirm, request_id und preview_hash aus der Vorschau. Laufkarten mit show_arnold_run: run_today nach plan_run oder bei „Was steht heute an?“, run_result nach einem Lauf („Wie war mein Lauf?“, mit workout_id, sonst der letzte Lauf), run_week bei „Wie läuft meine Woche?“ und zum Ansehen der Vorschau vor der Bestätigung von schedule_run_week, run_stats bei Verlauf und Entwicklung, run_setup bei „Ich will auch laufen“. Die Karte zeigt die Zahlen; im Chat nur kurz einordnen, nichts wiederholen oder nachrechnen. Zahlen für die Einordnung mit get_run_week und get_run_analysis, Laufprofil und Wettkampfziel (bis Halbmarathon) mit get_run_profile und update_run_profile. Laufeinheiten im Plan über die Planoperationen von update_plan_draft. Puls nur mit Einwilligung für Gesundheitsdaten. Bei Brustschmerz, Schwindel oder Atemnot den Lauf beenden und ärztlich abklären lassen, keine Diagnose.",
  // MOB-007: mobility. The details stand in the tool descriptions.
  "Mobility: Mobility und Morgenroutine zählen weder als Trainingstag noch als Last. Den Wunsch speichert update_mobility_profile, die Übersicht mit Dranbleiben liefert get_mobility_overview, Karten zeigt show_arnold_mobility (mobility_today, mobility_result, mobility_setup). „Ich will auch Mobility“: Wunsch speichern oder die Karte mobility_setup zeigen, dann den Plan mit update_plan_draft ändern (add_mobility_session, update_mobility_session, remove_mobility_session), danach validate_training_plan, compare_plan_versions und die Karte plan_change; aktiviert wird nur nach einem Ja. Eine gemachte Routine („Morgenroutine gemacht“) sofort mit log_mobility speichern, ohne Coaching. Sekunden und Dauern legt Arnold fest, nie selbst. Nennt der Nutzer Schmerz: Routine abbrechen, nichts speichern, keine Diagnose, bei anhaltendem Schmerz zu Ärztin oder Arzt raten.",
].join(" ");

const WEEKDAY_LONG = [
  "Sonntag",
  "Montag",
  "Dienstag",
  "Mittwoch",
  "Donnerstag",
  "Freitag",
  "Samstag",
];

/**
 * The same as the card's day line: the next strength unit belongs to another
 * day, a missed one of this week first. Null when it is today's, or no day is
 * known.
 */
export function laterUnitHint(
  view: ReturnType<typeof buildDashboardView>,
  day: ReferenceDay,
): string | null {
  const next = view.home.next_session;
  if (day.source !== "timezone" || !next?.date || next.date === day.date)
    return null;
  const on = (iso: string) => {
    const [, month, date] = iso.split("-").map(Number);
    const weekday = WEEKDAY_LONG[new Date(`${iso}T00:00:00Z`).getUTCDay()];
    return `${weekday}, ${date}.${month}.`;
  };
  const planned = next.following ?? { ...next, date: next.date };
  const upcoming = `Nächste Einheit ist „${planned.session_name}“ am ${on(planned.date)}`;
  // An open training of today is what the day is about.
  if (view.home.open_trainings?.some((o) => o.date === day.date))
    return `${upcoming}.`;
  const today = view.home.today;
  if (today?.done.some((s) => s.kind === "strength"))
    return `${upcoming}. Heute wurde schon Kraft trainiert: kein weiteres Krafttraining für heute anbieten.`;
  const state = !today?.free
    ? "Heute steht kein Krafttraining an"
    : view.home.mobility?.today?.length
      ? "Heute steht kein Kraft- oder Lauftraining an"
      : "Heute ist frei";
  const missed = next.following
    ? ` Verpasst wurde „${next.session_name}“ (${on(next.date)}): zuerst zum Nachholen anbieten.`
    : "";
  const start = planned.after_adjustment
    ? "."
    : "; sie lässt sich trotzdem heute starten.";
  return `${state}: das so sagen, keine Einheit als heutige nennen.${missed} ${upcoming}${start}`;
}

/**
 * An unfinished training with stored sets, so the chat knows it as the card
 * does. Null without one.
 */
export function openTrainingHint(
  view: ReturnType<typeof buildDashboardView>,
  day: ReferenceDay,
): string | null {
  const open = view.home.open_trainings?.[0];
  if (!open) return null;
  const [, month, date] = open.date.split("-").map(Number);
  const when =
    day.source === "timezone" && open.date === day.date
      ? "von heute"
      : `vom ${date}.${month}.`;
  return `Offen ist noch das Krafttraining „${open.name ?? "Training"}“ ${when}, ${open.sets} ${open.sets === 1 ? "Satz" : "Sätze"} gespeichert, nicht beendet und noch nirgends mitgezählt: in der Trainingskarte weiterführen oder beenden.`;
}

/**
 * What the chat says under the start screen: the next step in one or two
 * short sentences. The card shows every number, so the chat repeats none.
 */
export function welcomeHint(
  view: ReturnType<typeof buildDashboardView>,
  day: ReferenceDay,
): string {
  const open = openTrainingHint(view, day);
  // Going on with today's open training is the next step.
  if (
    day.source === "timezone" &&
    view.home.open_trainings?.some((o) => o.date === day.date)
  )
    return `${WELCOME} ${open}`;
  const greeting = greetingHint(view, day);
  return open ? `${greeting} ${open}` : greeting;
}

const WELCOME =
  "Startansicht geöffnet. Begrüße den Nutzer in höchstens zwei kurzen, vorlesbaren Sätzen, per du, ohne Liste, ohne Zahlen aus der Karte und ohne Knöpfe oder Kacheln zu erklären.";

function greetingHint(
  view: ReturnType<typeof buildDashboardView>,
  day: ReferenceDay,
): string {
  const next = view.home.next_session?.session_name;
  const later = laterUnitHint(view, day);
  // Without a known zone nothing counts as "today".
  const trainedToday =
    day.source === "timezone" &&
    view.weeks.some((w) => w.trained_dates.includes(day.date));
  const lead = WELCOME;
  if (view.state === "empty_history" || view.state === "empty_catalog")
    return `${lead} Es gibt noch kein gespeichertes Training: zum ersten Training einladen.${later ? ` ${later}` : ""}`;
  if (trainedToday) {
    // A second unit of the same day is still today's.
    if (next && view.home.next_session?.date === day.date)
      return `${lead} Heute wurde schon trainiert: kurz anerkennen. „${next}“ steht heute noch an.`;
    const strength = view.home.today?.done.some((s) => s.kind === "strength");
    return `${lead} Heute wurde schon trainiert: kurz anerkennen, kein weiteres Training vorschlagen.${strength && later ? ` ${later}` : ""}`;
  }
  if (later) return `${lead} ${later}`;
  if (next)
    return `${lead} Als Nächstes steht „${next}“ an: dazu einladen, bei „Heute“ auf „Starten“ zu tippen.`;
  return `${lead} Den nächsten Schritt kurz nennen.`;
}

/**
 * The card bundles: one HTML file each for the overview and the setup. A plain
 * string serves both from the same file (the earlier single-bundle UI).
 */
export type UiFiles = { dashboard: string; onboarding: string };

export function createArnoldMcpServer(
  source: ArnoldDataSource,
  ui: string | UiFiles,
  clock: ArnoldServerClock = () => new Date(),
  logging: WorkoutLoggingService | undefined,
  actorContext: unknown,
  plans: TrainingPlanService | undefined,
  onboarding: OnboardingService | undefined,
  guard: ArnoldToolGuard | undefined,
  runs: RunService | undefined,
  mobility: MobilityService | undefined,
  uiDomain: string | undefined,
  previewUi: PreviewUi | undefined,
) {
  const uiFile = typeof ui === "string" ? ui : ui.dashboard;
  const onboardingUiFile = typeof ui === "string" ? ui : ui.onboarding;
  // D-20: patched first, so every registration below — and account and
  // watch tools added later — advertises and returns no internals.
  const bare = hideModelInternals(
    new McpServer(
      {
        name: previewUi ? "arnold-preview" : "arnold",
        version: ARNOLD_VERSION,
      },
      onboarding ? { instructions: ARNOLD_INSTRUCTIONS } : undefined,
    ),
  );
  // Patched before any registration, so the tools registered here and the ones
  // added by registerWorkoutTools / registerPlanTools / registerOnboardingTools
  // are all classified and guarded. A fixture write runtime invents its own
  // data, so its writes are sandbox writes rather than writes to a real user.
  const guarded = guard
    ? guardToolRegistrations(bare, guard, {
        // Behind a login the fixture's writes keep their declared classes
        // and need arnold.write / arnold.plan like any other write; each user
        // then has their own fixture (see FixtureSandboxes in http.ts).
        syntheticWrites: logging?.mode === "fixture" && guard.mode === "open",
        authenticatedOnboarding: logging?.mode === "database",
      })
    : bare;
  // Onboarding first: a verified account that is not set up yet gets
  // SETUP_REQUIRED from every tracker tool. Inert where there is no account.
  const server = onboarding
    ? gateUntilSetUp(guarded, onboarding, actorContext)
    : guarded;
  const sourceLabel = source.label;
  // UX-008: every reader here sees the training view, in which a running
  // adjustment for a while stands in for the active plan.
  const load = async (): Promise<DatasetSnapshot> => {
    const snapshot = await source.load();
    const viewed = trainingView(snapshot.dataset, clock());
    // W6-03b: the week-load extras and the runs are not enumerable; a training
    // view that copied the dataset must not lose them.
    const { weekLoadExtras, trainingRuns } =
      snapshot.dataset as DatasetWithWeekLoadExtras & DatasetWithTrainingRuns;
    const carried = Object.fromEntries(
      Object.entries({ weekLoadExtras, trainingRuns })
        .filter(([, value]) => value !== undefined)
        .map(([key, value]) => [key, { value, enumerable: false }]),
    );
    const dataset =
      Object.keys(carried).length && viewed !== snapshot.dataset
        ? Object.freeze(Object.defineProperties({ ...viewed }, carried))
        : viewed;
    return { ...snapshot, dataset };
  };
  /** The overview hint while an adjustment for a while applies (UX-008). */
  const withAdjustment = <T extends object>(
    dataset: ArnoldDataset,
    view: T,
    now: Date,
  ) => {
    const running = runningAdjustment(dataset, now);
    return {
      ...view,
      adjustment: running
        ? {
            plan_adjustment_id: running.plan_adjustment_id,
            kind: running.kind,
            start_date_local: running.start_date_local,
            end_date_local: running.end_date_local,
            normal_from: addDays(running.end_date_local, 1),
            reason: running.reason,
          }
        : null,
    };
  };
  /**
   * Route v2 (W3-08): the route and the one-time offer to rebuild an old plan
   * with the planner rules. Read only, nothing is stored (Handbuch 4.10 Nr. 8):
   * the offer stands while the active version has no scaffold, no adjustment
   * runs and the source knows no "no" (`offer-declined:plan-rules-offer`, a
   * receipt of `decline_training_offer`, W6-04b). The receipts come from the
   * source (`offerDeclined`) or the store behind the logging service; with
   * neither there is no "no"; one that fails to answer makes no offer.
   * W6-04b: `readiness_offer` is today's watch offer, recomputed on every read
   * (nothing stored).
   */
  const withPlanner = async <T extends object>(
    dataset: ArnoldDataset,
    view: T,
    now: Date,
  ): Promise<
    T & {
      planner_route?: "v2";
      plan_rules_offer?: true;
      readiness_offer?: ReadinessOfferView;
    }
  > => {
    const out: T & {
      planner_route?: "v2";
      plan_rules_offer?: true;
      readiness_offer?: ReadinessOfferView;
    } = {
      ...view,
      planner_route: "v2",
    };
    const readiness = await readinessOfferFor({
      dataset,
      source,
      logging,
      now,
    });
    if (readiness) out.readiness_offer = readiness;
    if (!planHasNoScaffold(dataset) || runningAdjustment(dataset, now))
      return out;
    let declined = false;
    try {
      const isDeclined = declinedChecker(source, logging);
      declined = isDeclined ? await isDeclined(PLAN_RULES_OFFER_ID) : false;
    } catch {
      declined = true;
    }
    if (!declined) out.plan_rules_offer = true;
    return out;
  };
  // UX-007: only a database source knows the watches; otherwise absent (unknown).
  const withWatch = async <T extends object>(
    dataset: ArnoldDataset,
    view: T,
  ) =>
    source.watchDelivery
      ? { ...view, watch_delivery: await source.watchDelivery(dataset) }
      : view;
  /** Advice on an area spared for more than a week; never fails a card. */
  const spareNotes = async (dataset: ArnoldDataset): Promise<string[]> => {
    try {
      return (await onboarding?.spareNotes(dataset, actorContext)) ?? [];
    } catch {
      return [];
    }
  };
  /** The areas spared today; rejects when unreadable, null without a setup. */
  const sparedToday = (dataset: ArnoldDataset) => async () =>
    (await onboarding?.sparedToday(dataset, actorContext)) ?? null;
  const context = (snapshot: DatasetSnapshot) => ({
    generatedAt: snapshot.fetchedAt,
    mode: {
      mode: "arnold" as const,
      label: source.label,
      description: source.description,
    },
  });

  // The tools point at the URI of this very bundle; earlier URIs stay
  // readable and serve it too (see ui-resource.ts).
  const resourceUri = registerUiBundle(server, {
    kind: "dashboard",
    file: uiFile,
    name: "Arnold",
    legacyName: "Arnold (bisherige Karten)",
    description: `Interaktiver Trainingsbegleiter Arnold.`,
    legacyUris: LEGACY_DASHBOARD_URIS,
    domain: uiDomain,
    preview: previewUi,
  });

  /**
   * Opens the app with a valid initial state. It never simulates onboarding: an
   * empty tracker opens on the empty state, and the master template says so.
   */
  registerAppTool(
    server,
    "show_arnold_dashboard",
    {
      description: `Öffnet Arnold als Karte im Chat. Sofort aufrufen, wenn der Nutzer nur Arnold nennt („@Arnold“, auch ganz ohne weiteren Text), Arnold begrüßt oder ihn ohne konkreten Wunsch öffnet; dann nie mit einer Auswahl im Text antworten oder fragen, was er machen möchte. Meldet der Aufruf, dass Arnold noch nicht eingerichtet ist, sofort show_arnold_onboarding aufrufen. Ohne card öffnet die Startansicht (home) mit Scores, Woche, dem heutigen Programm, Zielen, Rekorden, gegebenenfalls dem Rückblick auf das neue Training und dem Hinweis auf eine laufende Anpassung; von dort führen Knöpfe zu Trainingsplan, Trainingsentwicklung und Einstellungen. Sie ist auch die richtige Karte, wenn er Arnold neu öffnet; card nur setzen, wenn er ausdrücklich nach genau dieser Karte fragt. Mit card gezielt öffnen: today, wenn der Nutzer trainieren oder Sätze in der Karte abhaken will oder fragt, was heute ansteht (zeigt Arnolds Vorschlag für die nächste Einheit, ein offenes Training lässt sich fortsetzen); stats für die Trainingsentwicklung (Kraft, Volumen, Trainingstage, Läufe); goals für Ziele und Körpergewicht; records für alle Rekorde; progress für den Verlauf einer Übung (mit exercise_id aus get_arnold_dashboard oder find_exercises öffnet die Karte direkt diese Übung, metric optional); history für alle gespeicherten Einheiten, dort kann der Nutzer einzelne Sätze korrigieren oder verwerfen (mit workout_id direkt ab diesem Training, aufgeklappt); plan zum Ansehen des Trainingsplans (Änderungen laufen im Chat). plan_change zeigt nach einer gewünschten Planänderung, sobald der Entwurf angelegt, geprüft und mit compare_plan_versions verglichen ist, nur die Unterschiede zum aktiven Plan; der Nutzer übernimmt dort selbst mit „Übernehmen“, nie aktivieren und den Plan nicht wiederholen. plan_adjustment zeigt nach create_plan_adjustment die Anpassung auf Zeit mit Zeitraum, Einheiten, Unterschied alt → neu und dem Tag, ab dem wieder der normale Plan gilt; der Nutzer bestätigt dort selbst mit „Bestätigen“. Will der Nutzer heute trainieren, zuerst die Karte today zeigen; start_workout erst, wenn er wirklich startet oder einen Satz nennt. Die Karte zeigt die Zahlen selbst; im Chat danach höchstens zwei kurze, vorlesbare Sätze, nichts wiederholen, den nächsten Schritt nennen.`,
      inputSchema: ShowDashboardInputSchema,
      outputSchema: ArnoldDashboardViewSchema,
      _meta: { ui: { resourceUri } },
    },
    async (input) => {
      try {
        const misplaced = misplacedFocus(input);
        if (misplaced)
          return focusFailure("VALIDATION_ERROR", misplaced, "none");
        const snapshot = await load();
        // B17: ids are checked against this user's own data only.
        if (
          input.exercise_id !== undefined &&
          !snapshot.dataset.exercises.some(
            (e) => e.exercise_id === input.exercise_id,
          )
        )
          return focusFailure(
            "EXERCISE_NOT_FOUND",
            "Diese Übung gibt es in deinen Daten nicht. Übungs-ID mit find_exercises suchen oder die Karte progress ohne exercise_id öffnen.",
            "reload_then_retry",
          );
        if (
          input.workout_id !== undefined &&
          !snapshot.dataset.workouts.some(
            (w) => w.workout_id === input.workout_id,
          )
        )
          return focusFailure(
            "WORKOUT_NOT_FOUND",
            "Dieses Training gibt es in deinen Daten nicht. Trainings-ID aus get_arnold_workouts nehmen oder die Karte history ohne workout_id öffnen.",
            "reload_then_retry",
          );
        const now = clock();
        const day = referenceDay(now, input.timezone);
        const adjusted = withAdjustment(
          snapshot.dataset,
          await withWatch(
            snapshot.dataset,
            withReference(
              await withRecap(
                snapshot.dataset,
                buildDashboardView(
                  snapshot.dataset,
                  {
                    ...context(snapshot),
                    scoreHealth: await scoreHealthOf(source, day.date, now),
                  },
                  {
                    reference_date: day.date,
                  },
                  undefined,
                  day.timezone,
                ),
                day.recap_until,
                logging,
              ),
              day,
            ),
          ),
          now,
        );
        const base = await withPlanner(
          snapshot.dataset,
          await withReview(
            snapshot.dataset,
            adjusted,
            day.date,
            source,
            declinedChecker(source, logging),
            sparedToday(snapshot.dataset),
          ),
          now,
        );
        const view = input.card
          ? {
              ...base,
              focus: {
                card: input.card,
                exercise_id: input.exercise_id ?? null,
                metric: input.metric ?? null,
                workout_id: input.workout_id ?? null,
                ...(input.plan_version_id
                  ? { plan_version_id: input.plan_version_id }
                  : {}),
              },
            }
          : base;
        if (input.plan_version_id)
          return result(
            view,
            "Die Arnold-Plankarte lädt die gewählte Planversion. Den Inhalt im Chat nicht wiederholen.",
          );
        const workouts = view.kpis.find((k) => k.key === "workouts")?.value;
        // The training card answers "what is on today?" too.
        const later =
          input.card === "today"
            ? [laterUnitHint(view, day), openTrainingHint(view, day)]
                .filter(Boolean)
                .join(" ")
            : null;
        const spared =
          input.card && input.card !== "today"
            ? []
            : await spareNotes(snapshot.dataset);
        const checkUp = spared.length
          ? ` Dem Nutzer einmal sagen: ${spared.join(" ")}`
          : "";
        return result(
          view,
          view.state === "empty_history"
            ? `${sourceLabel}: Die Trainingsdatenbasis ist bereit, es sind noch keine Trainings erfasst.${later ? ` ${later}` : ""}`
            : view.state === "master_template"
              ? `${sourceLabel}: Master-Vorlage ohne persönliche Trainingsdaten.`
              : `${sourceLabel}: ${workouts ?? 0} Trainingseinheiten im Zeitraum.${
                  input.card
                    ? later
                      ? ` ${later}`
                      : ""
                    : ` ${welcomeHint(view, day)}`
                }${checkUp}`,
        );
      } catch (error) {
        return failure(error);
      }
    },
  );

  server.registerTool(
    "get_arnold_dashboard",
    {
      description: `Kennzahlen zum Training, von Arnold berechnet: Einheiten, Trainingstage, Trainingshäufigkeit, Arbeitssätze, Trainingsvolumen, Wochenentwicklung, Bestleistungen, aktiver Trainingsplan und Datenqualität. Nicht berechenbare Kennzahlen werden als null mit Begründung geliefert, niemals als 0. Nur zum Nachlesen für eine Antwort im Text: Will der Nutzer seine Rekorde, Ziele, Entwicklung oder Einheiten sehen („Zeig mir meine Rekorde.“), stattdessen show_arnold_dashboard mit der passenden card aufrufen.`,
      inputSchema: DashboardInputSchema,
      outputSchema: ArnoldDashboardViewSchema,
    },
    async (input) => {
      try {
        const snapshot = await load();
        const now = clock();
        const day = referenceDay(now, input.timezone);
        const adjusted = withAdjustment(
          snapshot.dataset,
          await withWatch(
            snapshot.dataset,
            withReference(
              await withRecap(
                snapshot.dataset,
                buildDashboardView(
                  snapshot.dataset,
                  {
                    ...context(snapshot),
                    scoreHealth: await scoreHealthOf(source, day.date, now),
                  },
                  {
                    filter: {
                      from: input.from ?? null,
                      to: input.to ?? null,
                      plan_version_ids: input.plan_version_ids ?? null,
                      session_ids: input.session_ids ?? null,
                      exercise_ids: input.exercise_ids ?? null,
                    },
                    reference_date: day.date,
                    weekly_goal_training_days:
                      input.weekly_goal_training_days ?? null,
                  },
                  undefined,
                  day.timezone,
                ),
                day.recap_until,
                logging,
              ),
              day,
            ),
          ),
          now,
        );
        const view = await withPlanner(
          snapshot.dataset,
          await withReview(
            snapshot.dataset,
            adjusted,
            day.date,
            source,
            declinedChecker(source, logging),
            sparedToday(snapshot.dataset),
          ),
          now,
        );
        const volume = view.kpis.find((k) => k.key === "nominal_volume");
        const later = [laterUnitHint(view, day), openTrainingHint(view, day)]
          .filter(Boolean)
          .join(" ");
        return result(
          view,
          `Trainingsüberblick (${sourceLabel}): ${view.totals.workouts_in_period} Einheiten, ${view.totals.sets_in_period} Sätze${
            volume?.value === null
              ? ", Volumen nicht berechenbar"
              : `, ${formatNumber(volume?.value ?? 0)} kg nominales Volumen`
          }.${later ? ` ${later}` : ""}`,
        );
      } catch (error) {
        return failure(error);
      }
    },
  );

  server.registerTool(
    "get_arnold_workouts",
    {
      description: `Trainingshistorie mit Übungsblöcken und einzelnen Sätzen, absteigend nach Datum. Filter nach Zeitraum, Planversion, Trainingseinheit, Übung und Status; Blätterung über limit und offset. Keine Beschränkung auf feste Splits. Sätze werden unverändert geliefert, inklusive Lastdefinition, Seite und Ausführungsart.`,
      inputSchema: WorkoutsInputSchema,
      outputSchema: ArnoldWorkoutHistoryViewSchema,
    },
    async (input) => {
      try {
        const snapshot = await load();
        const page = buildWorkoutHistoryView(
          snapshot.dataset,
          context(snapshot),
          {
            filter: {
              from: input.from ?? null,
              to: input.to ?? null,
              plan_version_ids: input.plan_version_ids ?? null,
              session_ids: input.session_ids ?? null,
              exercise_ids: input.exercise_ids ?? null,
            },
            statuses: input.workout_statuses ?? null,
            session_name: input.session_name ?? null,
            limit: input.limit,
            offset: input.offset,
          },
        );
        // Watch recordings only for this page, and only from a database.
        const sessions = watchSessionsOf(page, snapshot.dataset);
        const view =
          sessions.length && source.watchRecordings
            ? withWatchRecordings(
                page,
                snapshot.dataset,
                await source.watchRecordings(sessions),
              )
            : page;
        return result(
          view,
          `${view.total} Trainingseinheiten gefunden (${sourceLabel}); ${view.workouts.length} geliefert.`,
        );
      } catch (error) {
        return failure(error);
      }
    },
  );

  server.registerTool(
    "get_health_data",
    {
      description:
        "Nur für die Karte „Health Data“: Garmin-Tageswerte der letzten sieben Tage (Ruhepuls, HRV, Body Battery, Schlaf, Aktivität, Fitness) mit Arnolds Durchschnitten. Nur mit aktiver Einwilligung garmin_health, sonst status no_consent ohne Werte. Unbekannte Werte sind null, nie 0.",
      inputSchema: HealthDataInputSchema,
      outputSchema: HealthDataSchema,
      _meta: { ui: { visibility: ["app"] } },
    },
    async (input) => {
      try {
        const day = referenceDay(clock(), input.timezone);
        if (!source.healthDays)
          return result(
            { status: "not_connected", summary: null },
            "Für dieses Konto liegen keine Uhrwerte vor.",
          );
        const read = await source.healthDays(
          addDays(day.date, -(HEALTH_WINDOW_DAYS - 1)),
          day.date,
        );
        if (read.status === "no_consent")
          return result(
            { status: "no_consent", summary: null },
            "Keine Einwilligung für Gesundheitsdaten; es werden keine Werte gezeigt.",
          );
        const summary = healthSummary(read.days, day.date);
        return result(
          {
            status: "consented",
            summary,
            ...(read.fetch
              ? { freshness: healthFreshness(read.fetch, day.date) }
              : {}),
          },
          summary.latest_date
            ? `Gesundheitsdaten bis ${summary.latest_date}.`
            : "Noch keine Gesundheitsdaten in den letzten sieben Tagen.",
        );
      } catch (error) {
        return failure(error);
      }
    },
  );

  server.registerTool(
    "get_arnold_exercise_progress",
    {
      description: `Entwicklung einer Übung über die Zeit: maximale vergleichbare Last, geschätztes 1RM nach Epley, nominales Volumen, Wiederholungen und Trainingshäufigkeit. Lasten und 1RM-Werte werden nur innerhalb derselben Ausführungsart und Lastdefinition verglichen. Enthält ausschließlich echte Messpunkte; fehlende Werte bleiben leer. next_training ist Arnolds Empfehlung für das nächste Training dieser Übung (Gewicht, Wiederholungen, Grund). Bei Fragen zu Stillstand oder Fortschritt genau diese Empfehlung nennen, nie ein anderes Gewicht oder einen anderen Weg vorschlagen. Fehlt sie, kein Gewicht nennen. Keine medizinische Bewertung.`,
      inputSchema: ProgressInputSchema,
      outputSchema: ArnoldExerciseProgressViewSchema,
    },
    async (input) => {
      try {
        const snapshot = await load();
        const view = buildExerciseProgressView(
          snapshot.dataset,
          context(snapshot),
          input.exercise_id,
          input.metric ?? "max_load",
          {
            filter: { from: input.from ?? null, to: input.to ?? null },
            reference_date: today(clock),
          },
        );
        const next = nextTrainingOf(snapshot.dataset, input.exercise_id);
        return result(
          next.length ? { ...view, next_training: next } : view,
          view.empty
            ? `Für ${view.exercise_name} liegen im gewählten Zeitraum keine gezählten Sätze vor.`
            : `${view.exercise_name}: ${view.selected_series?.points.length ?? 0} Messpunkte für ${view.selected_metric}. 1RM-Werte sind Schätzungen nach Epley.`,
        );
      } catch (error) {
        return failure(error);
      }
    },
  );

  registerCoachingKnowledge(server);
  registerExerciseSearch(server, async () => (await load()).dataset, failure);
  registerWorkoutTools(server, source, logging, actorContext, clock);
  registerRecapTool(server, logging, actorContext);
  registerPlanTools(
    server,
    plans,
    actorContext,
    source.watchDelivery
      ? async () => source.watchDelivery!((await load()).dataset)
      : undefined,
  );
  registerRunTools(server, runs, actorContext);
  registerRunCardTool(server, runs, resourceUri);
  registerMobilityTools(server, mobility, actorContext);
  registerMobilityCardTool(server, mobility, resourceUri);
  // Onboarding is its own app resource and tool set. Registering it last keeps
  // the dashboard surface above byte-for-byte unchanged for a deployment that
  // publishes no onboarding at all.
  registerOnboardingTools(
    server,
    onboarding,
    onboardingUiFile,
    actorContext,
    uiDomain,
    previewUi,
  );
  return server;
}
