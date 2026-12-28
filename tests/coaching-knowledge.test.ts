/**
 * What the chat knows without the plugin's skills: the safety rules at the
 * start of the instructions and the coaching rules by topic.
 */
import { readFileSync } from "node:fs";
import { expect, it } from "vitest";
import {
  KNOWLEDGE_MODULE,
  knowledgeModule,
} from "../scripts/coaching-knowledge.js";
import { COACHING_KNOWLEDGE } from "../src/server/coaching-knowledge.js";
import { ARNOLD_INSTRUCTIONS } from "../src/server/mcp-arnold.js";
import { KNOWLEDGE_TOPICS } from "../src/server/mcp-knowledge.js";

it("is in step with the skills (npx tsx scripts/coaching-knowledge.ts)", async () => {
  expect(readFileSync(KNOWLEDGE_MODULE, "utf8")).toBe(await knowledgeModule());
});

it("says the safety rules within the first 512 characters", () => {
  const start = ARNOLD_INSTRUCTIONS.slice(0, 512);
  for (const rule of [
    "Brustschmerz",
    "Atemnot",
    "Notruf 112",
    "nicht steigern",
    "Nie eine Diagnose oder Vermutung, nie eine Freigabe.",
  ])
    expect(start).toContain(rule);
});

it("sends training questions to the rules and keeps the limits", () => {
  expect(ARNOLD_INSTRUCTIONS).toContain("get_coaching_knowledge");
  expect(ARNOLD_INSTRUCTIONS).toContain("Keine Ernährungspläne");
  expect(COACHING_KNOWLEDGE.pain).toContain("Notruf 112");
  expect(COACHING_KNOWLEDGE.progress).toContain("## Prüfliste bei Stillstand");
  expect(COACHING_KNOWLEDGE.running).toContain("Warum so langsam?");
});

it("offers every topic in the description of the tool", () => {
  const source = readFileSync("src/server/mcp-knowledge.ts", "utf8");
  for (const topic of KNOWLEDGE_TOPICS)
    expect(source, topic).toMatch(new RegExp(`\\b${topic}\\b`));
});
