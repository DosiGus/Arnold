/**
 * `get_coaching_knowledge`: Arnold's coaching rules by topic, so the chat
 * answers from them also when the plugin's skills are missing. The texts are
 * the skills' own sections (`scripts/coaching-knowledge.ts`); no user data.
 */
import type { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import { COACHING_KNOWLEDGE } from "./coaching-knowledge.js";

type Topic = keyof typeof COACHING_KNOWLEDGE;

export const KNOWLEDGE_TOPICS = Object.keys(COACHING_KNOWLEDGE) as [
  Topic,
  ...Topic[],
];

/** The texts were written for the skills; this translates their references. */
const READING_NOTE =
  "Arnolds Regeln zu diesem Thema. Daraus in eigenen, kurzen Worten antworten, nichts vorlesen, keine Themen- oder Werkzeugnamen nennen. „arnold-trainingsplan“ und „Ablauf A bis F“ meinen das Erstellen und Ändern von Plänen mit den Arnold-Werkzeugen, „arnold-coach“ das Beantworten von Fragen, Verweise auf „references/…“ die übrigen Themen dieses Werkzeugs. Zahlen zum Nutzer kommen nur aus den anderen Arnold-Werkzeugen.";

export function registerCoachingKnowledge(server: McpServer) {
  server.registerTool(
    "get_coaching_knowledge",
    {
      description:
        "Arnolds Trainingswissen und Coaching-Regeln zum Nachschlagen. Vor der Antwort auf eine Trainingsfrage das passende Thema laden, statt aus Allgemeinwissen zu antworten oder im Internet zu suchen: pain (Schmerz, Warnzeichen, Muskelkater, Verletzung, Krankheit, Schwangerschaft), limits (Ernährung, Schlaf, Abnehmen, Gesundheitsfragen, was Arnold nicht sagt), progress (Fortschritt, Stillstand, müde, Motivation, lange Pause, warum dieses Gewicht oder dieser Plan), reading_data (was die Felder der Trainingsdaten bedeuten), offers (Angebote von Arnold wie review_offers), running (Fragen zu Läufen, Zone 2, warum so langsam, Laufwoche, Wiedereinstieg), running_rules (wie Arnold Läufe steigert, entlastet und vor einem Wettkampf plant), mobility, strength (Sätze, Wiederholungen, Pausen, Steigerung, Aufwärmen), sources (Studien, nur wenn der Nutzer nach Quellen fragt), planning (Aufteilung, Volumen und Zeit, vor allem für Pläne ohne slots), exercise_choice (Übungswahl, Schonbereiche, Namen der Einheiten). Meist genügt ein Thema. Nicht beim Eintragen von Trainings und nicht, um nur eine Karte zu öffnen. Bei akuten Warnzeichen zuerst antworten, nicht erst nachschlagen. Enthält keine Daten des Nutzers.",
      inputSchema: z.strictObject({ topic: z.enum(KNOWLEDGE_TOPICS) }),
      outputSchema: z.strictObject({
        topic: z.enum(KNOWLEDGE_TOPICS),
        rules: z.string(),
      }),
    },
    ({ topic }) => ({
      content: [{ type: "text" as const, text: READING_NOTE }],
      structuredContent: { topic, rules: COACHING_KNOWLEDGE[topic] },
    }),
  );
}
