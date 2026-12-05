/**
 * The plan in two sentences (Kevin, 05.12.2026: "Jeder Plan erklärt sich in
 * zwei Sätzen"). Sentence one says how the week is built and which guard
 * rail shapes it, sentence two how much there is and how it grows. Only
 * Arnold's own figures from the template (and, when given, the counted sets
 * of the plan), never a claim of the model. Pure, no I/O.
 */
import type { Level, VolumeGroup, WeekTemplate } from "./types.js";

const LEG_GROUPS: readonly VolumeGroup[] = ["legs", "legs_front", "legs_back"];

const WEEKDAY_DE = [
  "Montag",
  "Dienstag",
  "Mittwoch",
  "Donnerstag",
  "Freitag",
  "Samstag",
  "Sonntag",
] as const;

/** "Montag", "Montag und Freitag", "Montag, Mittwoch und Freitag". */
export function joinDe(items: readonly string[]): string {
  if (items.length <= 1) return items[0] ?? "";
  return `${items.slice(0, -1).join(", ")} und ${items.at(-1)}`;
}

const FOCUS_DE: Record<string, string> = {
  chest: "Brust",
  back: "Rücken",
  shoulders: "Schultern",
  arms: "Arme",
  legs: "Beine",
  glutes: "Gesäß",
  core: "Rumpf",
};

/** " Schwerpunkt Rücken und Schultern: mehr Sätze dort." or "". */
function focusClause(focus: readonly string[]): string {
  const names = focus.map((g) => FOCUS_DE[g]).filter((n): n is string => !!n);
  return names.length > 0
    ? ` Schwerpunkt ${joinDe(names)}: dort bekommst du mehr Sätze.`
    : "";
}

const count = (n: number, one: string, many: string) =>
  `${n} ${n === 1 ? one : many}`;

function buildSentence(t: WeekTemplate, minutes: number | null): string {
  const strength = t.sessions.filter((s) => !s.supplementary).length;
  const runs = t.runs.filter((r) => !r.is_race).length;
  const heavy = t.days
    .filter((d) => d.leg_load === "heavy")
    .map((d) => WEEKDAY_DE[d.weekday - 1]!);
  const perSession = minutes === null ? "" : ` à ${minutes} Minuten`;
  if (strength > 0 && runs > 0) {
    const legs =
      heavy.length > 0
        ? `schwere Beine am ${joinDe(heavy)}, nie am Tag vor, nach oder mit einem harten oder langen Lauf`
        : "ohne schweren Beintag, damit die Läufe frisch bleiben";
    return `${count(strength, "Krafttag", "Krafttage")}${perSession} und ${count(runs, "Lauf", "Läufe")} pro Woche: ${legs}.`;
  }
  if (strength > 0) {
    const rest = 7 - t.days.filter((d) => d.kind !== "rest").length;
    return `${count(strength, "Krafttag", "Krafttage")}${perSession} pro Woche mit ${count(rest, "Ruhetag", "Ruhetagen")}${heavy.length > 0 ? `, schwere Beine am ${joinDe(heavy)}` : ""}.`;
  }
  return `${count(runs, "Lauf", "Läufe")} pro Woche, harte und lockere Läufe mit Abstand zueinander.`;
}

function growSentence(
  t: WeekTemplate,
  sets: Partial<Record<VolumeGroup, number>> | null,
  focus: readonly string[],
): string {
  const level: Level | null = t.levels.strength;
  if (t.sessions.length === 0)
    return "Der Großteil ist locker, Arnold steigert die Laufzeit Woche für Woche in kleinen Schritten.";
  const values = (Object.keys(t.weekly_sets) as VolumeGroup[])
    .filter((g) => !LEG_GROUPS.includes(g))
    .map((g) => Math.round(sets?.[g] ?? t.weekly_sets[g]!.target))
    .filter((v) => v > 0);
  const lo = values.length ? Math.min(...values) : null;
  const hi = values.length ? Math.max(...values) : null;
  const span =
    lo === null ? "" : lo === hi ? `${lo} Sätzen` : `${lo} bis ${hi} Sätzen`;
  if (level === "beginner")
    return `Als Neuer startest du${span ? ` mit ${span} je Muskelgruppe pro Woche` : " mit wenigen Sätzen"}, Arnold steigert langsam, sobald die Technik sitzt.${focusClause(focus)}`;
  return `Du startest${span ? ` mit ${span} je Muskelgruppe pro Woche` : ""} mitten in der guten Spanne, Arnold steigert das Gewicht, sobald du das obere Ende der Wiederholungen schaffst.${focusClause(focus)}`;
}

/**
 * Two sentences for a template with status ok; null otherwise. `sets` are
 * the counted weekly sets of the plan (the card's numbers), else the
 * template's targets.
 */
export function planWhyOf(
  template: WeekTemplate,
  sessionMinutes: number | null,
  sets: Partial<Record<VolumeGroup, number>> | null = null,
  focus: readonly string[] = [],
): [string, string] | null {
  if (template.status !== "ok") return null;
  return [
    buildSentence(template, sessionMinutes),
    growSentence(template, sets, focus),
  ];
}
