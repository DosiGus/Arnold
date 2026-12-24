/**
 * Words ChatGPT wrote that a card shows as they are (the plan explanation).
 * Terms of the trade and of the server are put into everyday language: "RIR 2"
 * says repetitions in reserve, a rule code says the rule, a revision number
 * says nothing and goes.
 */
import { PLAN_RULES } from "../analytics/plan-rules/codes.js";
import { targetRirLabel } from "./arnold-format.js";

const RULE_TEXT = new Map<string, string>(
  PLAN_RULES.map((r) => [r.code, r.text_de.replace(/\.$/, "")]),
);

const IN_RESERVE = "Wiederholungen in Reserve";

export function cardWords(text: string): string {
  return (
    text
      .replace(
        /\bRIR\s*(\d)\s*(?:-|–|bis)\s*(\d)\b/g,
        `$1 bis $2 ${IN_RESERVE}`,
      )
      .replace(/\b(\d)\s*RIR\b/g, (_, n) => targetRirLabel(Number(n)))
      .replace(/\bRIR\s*(\d)\b/g, (_, n) => targetRirLabel(Number(n)))
      .replace(/\bRIR\b/g, IN_RESERVE)
      // "(no_rest_day)" and "(Revision 2 -> 12)" are for the server alone.
      .replace(/\s*\(\s*`?[a-z]+(?:_[a-z]+)+`?\s*\)/g, "")
      .replace(/\s*\([^()]*\bRevision\s*\d[^()]*\)/g, "")
      .replace(/\s*\bRevision\s*\d+(?:\s*(?:->|→)\s*\d+)?/g, "")
      .replace(/`?\b([a-z]+(?:_[a-z]+)+)\b`?/g, (found, code) => {
        const rule = RULE_TEXT.get(code);
        return rule ? `„${rule}“` : found;
      })
  );
}

/** Words only the chat can act on: tool and field names, revisions, "den Nutzer". */
const FOR_THE_CHAT =
  /[a-z]+_[a-z_]+|\bRevision\b|\bMCP\b|\b(?:[Dd]en|[Dd]er|[Dd]em) Nutzer\b/;

/**
 * A refusal of the server as a card shows it. Server texts also tell ChatGPT
 * what to do next ("Den Nutzer fragen …"); those sentences stay out.
 */
export function cardRefusal(
  message: string,
  otherwise = "Das hat gerade nicht geklappt.",
): string {
  return (
    cardWords(message)
      .replace(/\s*\([^()]*\b[a-z]+(?:_[a-z]+)+\b[^()]*\)/g, "")
      .split(/(?<=[.!?])\s+/)
      .filter((sentence) => !FOR_THE_CHAT.test(sentence))
      .join(" ")
      .trim() || otherwise
  );
}
