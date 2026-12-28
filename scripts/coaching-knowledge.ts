/**
 * Writes `src/server/coaching-knowledge.ts` from the plugin's skills, so a
 * user who connects Arnold without the plugin gets the same rules. The skills
 * stay the only place to edit. Run it after every change to them:
 *
 *   npx tsx scripts/coaching-knowledge.ts
 *
 * Every `## ` section of the source files is either part of a topic or listed
 * in `LEFT_OUT` with the reason; a new section without a decision fails.
 */
import { readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { format } from "prettier";

const root = resolve(import.meta.dirname, "..");
export const KNOWLEDGE_MODULE = resolve(
  root,
  "src/server/coaching-knowledge.ts",
);

const SOURCES = {
  coach: "arnold-coach/SKILL.md",
  data: "arnold-coach/references/daten-lesen.md",
  science: "arnold-coach/references/trainingswissenschaft.md",
  plan: "arnold-trainingsplan/SKILL.md",
  rules: "arnold-trainingsplan/references/planungsregeln.md",
  mobility: "arnold-trainingsplan/references/mobility.md",
} as const;
type Source = keyof typeof SOURCES;

/** Topic → sections, each as [source, start of the heading]. */
const TOPICS: Record<string, [Source, string][]> = {
  pain: [
    ["coach", "Sicherheit"],
    ["plan", "Gesundheit, Sicherheit und Wortwahl"],
  ],
  limits: [
    ["coach", "Nie"],
    ["coach", "Grenzen"],
    ["science", "5. Grenzen"],
    ["science", "6. Im Chat"],
  ],
  progress: [
    ["coach", "Ablauf"],
    ["coach", "Typische Anliegen"],
    ["data", "Grundregeln"],
    ["data", "Prüfliste bei Stillstand"],
  ],
  reading_data: [
    ["data", "`get_arnold_dashboard`"],
    ["data", "`get_arnold_exercise_progress`"],
    ["data", "`get_arnold_workouts`"],
    ["data", "`get_next_workout` → `progression`"],
    ["data", "Übungen: was sie sind"],
    ["data", "`get_next_workout` → `advice`"],
  ],
  offers: [["plan", "Angebote und Rückmeldungen"]],
  running: [
    ["coach", "Laufen"],
    ["data", "Läufe"],
  ],
  running_rules: [["science", "7. Laufen"]],
  mobility: [
    ["coach", "Mobility"],
    ["science", "8. Beweglichkeit"],
    ["mobility", "Was der Nutzer wollen kann"],
    ["mobility", "Ablauf nach der Einrichtung"],
    ["mobility", "Ablauf in der Einrichtung"],
    ["mobility", "Operationen von `update_plan_draft`"],
    ["mobility", "Platzierung"],
    ["mobility", "Übungswahl"],
    ["mobility", "Erledigt melden"],
    ["mobility", "Schmerz"],
  ],
  strength: [
    ["science", "2. Was Arnold daraus ableitet"],
    ["science", "3. Praktische Faustregeln"],
    ["science", "4. Produktentscheidungen von Arnold"],
    ["science", "4a. Wochensätze pro Muskelgruppe"],
  ],
  sources: [["science", "1. Quellen und was sie zeigen"]],
  planning: [
    ["plan", "Planungsregeln"],
    ["plan", "Selbstprüfung vor dem Speichern"],
    ["plan", "Erklären"],
    ["rules", "0. Zwei Wege"],
    ["rules", "1. Aufteilung"],
    ["rules", "3. Wochenvolumen"],
    ["rules", "4. Sätze, Wiederholungen"],
    ["rules", "5. Zeitbudget"],
  ],
  exercise_choice: [
    ["rules", "2. Bewegungsmuster"],
    ["rules", "4a. Rolle und Anstrengung"],
    ["rules", "4b. Schnellkraft"],
    ["rules", "6. Alltag und Studio"],
    ["rules", "7. Dranbleiben"],
    ["rules", "8. Zu schonende Bereiche"],
    ["rules", "9. Namen"],
    ["rules", "10. Beispiele"],
    ["plan", "Namen"],
  ],
};

/** Sections the server does not repeat, each with the reason. */
const LEFT_OUT: [Source, string, string][] = [
  ["coach", "Vorrang", "order between the skill and the server"],
  ["coach", "Sätze aus den Karten", "in ARNOLD_INSTRUCTIONS"],
  ["plan", "Vorrang", "order between the skill and the server"],
  ["plan", "Nie", "in ARNOLD_INSTRUCTIONS and the tool descriptions"],
  ["plan", "Welcher Ablauf?", "in the plan and setup tool descriptions"],
  ["plan", "Einrichtung per Sprache", "in the setup tools and instructions"],
  ["plan", "Laufen", "in the run tool descriptions"],
  ["plan", "Mobility und Morgenroutine", "topic mobility and its tools"],
];

function sectionsOf(source: Source): Map<string, string> {
  const text = readFileSync(
    resolve(root, "plugins/arnold/skills", SOURCES[source]),
    "utf8",
  );
  const sections = new Map<string, string>();
  for (const part of text.split(/^(?=## )/m).slice(1))
    sections.set(part.slice(3, part.indexOf("\n")), part.trim());
  return sections;
}

export function knowledgeTopics(): Record<string, string> {
  const open = new Map(
    (Object.keys(SOURCES) as Source[]).map((s) => [s, sectionsOf(s)]),
  );
  const take = (source: Source, start: string): string => {
    const sections = open.get(source)!;
    // The exact heading first: "Mobility" is also the start of another one.
    const heading = sections.has(start)
      ? start
      : [...sections.keys()].find((h) => h.startsWith(start));
    if (heading === undefined)
      throw new Error(`${SOURCES[source]}: no open section "${start}"`);
    const text = sections.get(heading)!;
    sections.delete(heading);
    return text;
  };
  const topics: Record<string, string> = {};
  for (const [topic, parts] of Object.entries(TOPICS))
    topics[topic] = parts.map(([s, h]) => take(s, h)).join("\n\n");
  for (const [source, heading] of LEFT_OUT) take(source, heading);
  const undecided = [...open].flatMap(([s, sections]) =>
    [...sections.keys()].map((h) => `${SOURCES[s]}: ${h}`),
  );
  if (undecided.length)
    throw new Error(`Sections without a topic: ${undecided.join("; ")}`);
  return topics;
}

export function knowledgeModule(): Promise<string> {
  return format(
    `// Generated by scripts/coaching-knowledge.ts from plugins/arnold/skills. Do not edit.
export const COACHING_KNOWLEDGE = ${JSON.stringify(knowledgeTopics())} as const;`,
    { parser: "typescript" },
  );
}

if (process.argv[1] === import.meta.filename) {
  writeFileSync(KNOWLEDGE_MODULE, await knowledgeModule());
  for (const [topic, text] of Object.entries(knowledgeTopics()))
    console.log(`${topic}: ${text.length} Zeichen`);
}
