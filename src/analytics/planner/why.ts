/**
 * The plan in two sentences (Kevin, 05.12.2026: "Jeder Plan erklärt sich in
 * zwei Sätzen"). Sentence one says how the week is built and which guard
 * rail shapes it, sentence two how much there is and how it grows. Only
 * Arnold's own figures from the template (and, when given, the counted sets
 * of the plan), never a claim of the model. Pure, no I/O.
 */
import type { Level, VolumeGroup, WeekTemplate } from "./types.js";

const LEG_GROUPS: readonly VolumeGroup[] = ["legs", "legs_front", "legs_back"];

export const WEEKDAY_DE = [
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
  legs_front: "Beine vorn",
  legs_back: "Beine hinten",
  // The words of the card's volume chart.
  glutes: "Po",
  core: "Bauch",
  calves: "Waden",
};

const namesOf = (focus: readonly string[]) =>
  focus.map((g) => FOCUS_DE[g]).filter((n): n is string => !!n);

/**
 * The sentence on the focus, "" without one. `gained` names the groups the
 * plan really gives more sets (`focus-gain.ts`); without it nothing is
 * promised.
 */
function focusClause(
  focus: readonly string[],
  gained: readonly string[] | null,
): string {
  const names = namesOf(focus);
  if (names.length === 0) return "";
  if (gained === null)
    return ` Schwerpunkt ${joinDe(names)}: mehr Sätze dort, soweit sie in deine Woche passen.`;
  const more = namesOf(focus.filter((g) => gained.includes(g)));
  const same = namesOf(focus.filter((g) => !gained.includes(g)));
  return [
    more.length ? ` Schwerpunkt ${joinDe(more)}: dort mehr Sätze.` : "",
    same.length
      ? ` Für ${joinDe(same)} ist kaum mehr Platz als ohne Schwerpunkt.`
      : "",
  ].join("");
}

const count = (n: number, one: string, many: string) =>
  `${n} ${n === 1 ? one : many}`;

/**
 * The week of the stored plan as the card shows it. With these the first
 * sentence follows the plan after an edit; without them it states the
 * template's week.
 */
export interface PlanWeekFacts {
  /** Strength sessions and the days they take (two on a day: fewer days). */
  strength_sessions: number;
  strength_days: number;
  runs: number;
  /** Runs that count as hard; absent = not known to the caller. */
  hard_runs?: number;
  /** Weekdays without strength, run or cardio. */
  rest_days: number;
  /** Weekdays (1–7) the card marks with heavy legs. */
  heavy_leg_days: readonly number[];
  /** Mean planned minutes of a strength session; null = say none. */
  minutes: number | null;
  /** False once the check finds heavy legs next to a hard or long run. */
  leg_spacing_kept: boolean;
  /** Whether every muscle group the card judges is inside its range. */
  sets_in_range: boolean;
  /** Focus groups the plan gives more sets than without; null = unproven. */
  focus_gained?: readonly string[] | null;
}

/** The facts of a template's own week, before any edit. */
function templateFacts(t: WeekTemplate, minutes: number | null): PlanWeekFacts {
  const strength = t.sessions.filter((s) => !s.supplementary).length;
  return {
    strength_sessions: strength,
    strength_days: strength,
    runs: t.runs.filter((r) => !r.is_race).length,
    rest_days: 7 - t.days.filter((d) => d.kind !== "rest").length,
    heavy_leg_days: t.days
      .filter((d) => d.leg_load === "heavy")
      .map((d) => d.weekday),
    minutes,
    leg_spacing_kept: true,
    sets_in_range: true,
  };
}

function buildSentence(f: PlanWeekFacts, planned: boolean): string {
  const strength = f.strength_sessions;
  const runs = f.runs;
  const heavy = f.heavy_leg_days.map((d) => WEEKDAY_DE[d - 1]!);
  const units =
    f.strength_days === strength
      ? count(strength, "Krafttag", "Krafttage")
      : count(strength, "Krafteinheit", "Krafteinheiten");
  const perSession =
    f.minutes === null ? "" : ` à ${planned ? "" : "ca. "}${f.minutes} Minuten`;
  if (strength > 0 && runs > 0) {
    const legs =
      heavy.length > 0
        ? `schwere Beine am ${joinDe(heavy)}${f.leg_spacing_kept ? ", nie am Tag vor, nach oder mit einem harten oder langen Lauf" : ""}`
        : "ohne schweren Beintag, damit die Läufe frisch bleiben";
    return `${units}${perSession} und ${count(runs, "Lauf", "Läufe")} pro Woche: ${legs}.`;
  }
  if (strength > 0)
    return `${units}${perSession} pro Woche mit ${count(f.rest_days, "Ruhetag", "Ruhetagen")}${heavy.length > 0 ? `, schwere Beine am ${joinDe(heavy)}` : ""}.`;
  // Stresstest r3: hard runs are named only where the plan has some.
  const base = `${count(runs, "Lauf", "Läufe")} pro Woche`;
  if (f.hard_runs === 0)
    return `${base}, ${runs === 1 ? "" : runs === 2 ? "beide " : "alle "}locker.`;
  if (runs === 1) return `${base}.`;
  return f.hard_runs !== undefined && f.hard_runs < runs
    ? `${base}, harte und lockere Läufe mit Abstand zueinander.`
    : `${base} mit Abstand zueinander.`;
}

function growSentence(
  t: WeekTemplate,
  sets: Partial<Record<VolumeGroup, number>> | null,
  focus: readonly string[],
  inRange: boolean,
  gained: readonly string[] | null,
): string {
  const level: Level | null = t.levels.strength;
  if (t.sessions.length === 0)
    return "Der Großteil ist locker. Sobald zwei Läufe einer Art gut geklappt haben, verlängert Arnold sie in kleinen Schritten.";
  const values = (Object.keys(t.weekly_sets) as VolumeGroup[])
    .filter((g) => !LEG_GROUPS.includes(g))
    .map((g) => Math.round(sets?.[g] ?? t.weekly_sets[g]!.target))
    .filter((v) => v > 0);
  const lo = values.length ? Math.min(...values) : null;
  const hi = values.length ? Math.max(...values) : null;
  const span =
    lo === null ? "" : lo === hi ? `${lo} Sätzen` : `${lo} bis ${hi} Sätzen`;
  if (level === "beginner")
    return `Als Neuer startest du${span ? ` mit ${span} je Muskelgruppe im Oberkörper pro Woche` : " mit wenigen Sätzen"}, Arnold steigert langsam, sobald die Technik sitzt.${focusClause(focus, gained)}`;
  return `Du startest${span ? ` mit ${span} je Muskelgruppe im Oberkörper pro Woche` : ""}${span && inRange ? " im passenden Rahmen" : ""}, Arnold steigert das Gewicht, sobald du das obere Ende der Wiederholungen schaffst.${focusClause(focus, gained)}`;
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
  facts: PlanWeekFacts | null = null,
): [string, string] | null {
  if (template.status !== "ok") return null;
  return [
    facts
      ? buildSentence(facts, false)
      : buildSentence(templateFacts(template, sessionMinutes), true),
    growSentence(
      template,
      sets,
      focus,
      facts?.sets_in_range ?? true,
      facts?.focus_gained ?? null,
    ),
  ];
}
