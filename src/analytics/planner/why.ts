/**
 * The plan in two sentences (Kevin, 05.12.2026: "Jeder Plan erklärt sich in
 * zwei Sätzen"). Sentence one says how the week is built and which guard
 * rail shapes it, sentence two how much there is and how it grows. Only
 * Arnold's own figures from the template (and, when given, the counted sets
 * of the plan), never a claim of the model. Pure, no I/O.
 */
import type { RunnerNeed } from "./template-runner.js";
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

/** The finer parts of a focus group, in the words of the setup. */
const DETAIL_DE: Record<string, { group: string; name: string }> = {
  back_width: { group: "back", name: "Rücken Breite" },
  back_thickness: { group: "back", name: "Rücken Dicke" },
  shoulders_side: { group: "shoulders", name: "Schulter seitlich" },
  shoulders_rear: { group: "shoulders", name: "Schulter hinten" },
  biceps: { group: "arms", name: "Bizeps" },
  triceps: { group: "arms", name: "Trizeps" },
};

/**
 * The focus by name. A group the user chose by a part of it ("Bizeps") is
 * named by that part, as they said it, not by the whole group ("Arme").
 */
const namesOf = (focus: readonly string[], detail: readonly string[] = []) =>
  focus
    .flatMap((g) => {
      const parts = detail
        .map((d) => DETAIL_DE[d])
        .filter((d) => d?.group === g)
        .map((d) => d!.name);
      return parts.length ? parts : [FOCUS_DE[g]];
    })
    .filter((n): n is string => !!n);

/** "Dein Schwerpunkt Brust bekommt" / "Deine Schwerpunkte Bizeps und Brust bekommen". */
const focusSubject = (names: readonly string[]) =>
  names.length === 1
    ? `Dein Schwerpunkt ${names[0]} bekommt`
    : `Deine Schwerpunkte ${joinDe([...names])} bekommen`;

/**
 * The sentence on the focus, "" without one. `gained` names the groups the
 * plan really gives more sets (`focus-gain.ts`); without it nothing is
 * promised.
 */
function focusClause(
  focus: readonly string[],
  gained: readonly string[] | null,
  detail: readonly string[] = [],
): string {
  const names = namesOf(focus, detail);
  if (names.length === 0) return "";
  if (gained === null)
    return ` ${focusSubject(names)} mehr Sätze, soweit sie in deine Woche passen.`;
  const more = namesOf(
    focus.filter((g) => gained.includes(g)),
    detail,
  );
  const same = namesOf(
    focus.filter((g) => !gained.includes(g)),
    detail,
  );
  return [
    more.length
      ? ` ${focusSubject(more)} mehr Sätze als ohne Schwerpunkt.`
      : "",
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
  /** Finer parts of the focus as chosen (biceps, back_width ...). */
  focus_detail?: readonly string[];
  /** Strength for running the plan really holds; absent = say nothing. */
  runner_strength?: ReadonlySet<RunnerNeed>;
}

/** What is there for running, "" without any (Kevin 23.12.2026). */
function runnerClause(has: ReadonlySet<RunnerNeed> | undefined): string {
  const names = [
    ...(has?.has("calf") ? ["Wadenübungen"] : []),
    ...(has?.has("hip") ? ["Übungen für die seitliche Hüfte"] : []),
    ...(has?.has("shin") ? ["Schienbeinübungen"] : []),
    ...(has?.has("single") ? ["Beinübungen auf einem Bein"] : []),
    ...(has?.has("jump") ? ["kleine Sprünge"] : []),
  ];
  return names.length > 0 ? ` Fürs Laufen sind ${joinDe(names)} dabei.` : "";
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
    f.minutes === null
      ? ""
      : `, je ${planned ? "" : "etwa "}${f.minutes} Minuten`;
  // Everyday words (Kevin 23.12.2026): which days ask most of the legs,
  // and why they stand where they stand.
  const legDays = `Am ${joinDe(heavy)} sind die Beine am stärksten dran`;
  if (strength > 0 && runs > 0) {
    const legs =
      heavy.length > 0
        ? f.leg_spacing_kept
          ? `${legDays}, immer mit einem Tag Abstand zu harten und langen Läufen. So bist du für beides frisch.`
          : `${legDays}.`
        : "Auf einen schweren Beintag verzichtet Arnold, damit deine Beine für die Läufe frisch bleiben.";
    return `${units}${perSession} und ${count(runs, "Lauf", "Läufe")} pro Woche. ${legs}${runnerClause(f.runner_strength)}`;
  }
  if (strength > 0)
    return `${units} pro Woche${perSession}, dazu ${count(f.rest_days, "Ruhetag", "Ruhetage")} zur Erholung.${heavy.length > 0 ? ` ${legDays}.` : ""}`;
  // Stresstest r3: hard runs are named only where the plan has some.
  const base = `${count(runs, "Lauf", "Läufe")} pro Woche`;
  if (f.hard_runs === 0)
    return `${base}, ${runs === 1 ? "" : runs === 2 ? "beide " : "alle "}locker.`;
  if (runs === 1) return `${base}.`;
  return f.hard_runs !== undefined && f.hard_runs < runs
    ? `${base}, harte und lockere Läufe mit Abstand zueinander.`
    : `${base} mit Abstand zueinander.`;
}

/** The sentence on the weekly sets of the upper body, "" without figures. */
function setsClause(
  t: WeekTemplate,
  sets: Partial<Record<VolumeGroup, number>> | null,
  inRange: boolean,
  beginner: boolean,
): string {
  const rows = (Object.keys(t.weekly_sets) as VolumeGroup[])
    .filter((g) => !LEG_GROUPS.includes(g))
    .map((g) => ({
      name: FOCUS_DE[g],
      sets: Math.round(sets?.[g] ?? t.weekly_sets[g]!.target),
    }))
    .filter((r) => r.sets > 0);
  if (rows.length === 0) return "";
  const lo = Math.min(...rows.map((r) => r.sets));
  const hi = Math.max(...rows.map((r) => r.sets));
  const span = lo === hi ? `${lo}` : `${lo} bis ${hi}`;
  const names = rows.map((r) => r.name);
  const who =
    names.every((n) => !!n) && names.length <= 3
      ? joinDe(names as string[])
      : "Die Muskeln im Oberkörper";
  const verb = rows.length === 1 && who !== "Die Muskeln im Oberkörper";
  const fit =
    inRange && !beginner ? " Das ist ein guter Bereich für dein Ziel." : "";
  return `${beginner ? "Zum Einstieg " : ""}${beginner ? (verb ? "bekommt" : "bekommen") : ""}${beginner ? ` ${who}` : who}${beginner ? "" : verb ? " bekommt" : " bekommen"} ${rows.length > 1 ? "je " : ""}${span} Sätze pro Woche.${fit}`;
}

function growSentence(
  t: WeekTemplate,
  sets: Partial<Record<VolumeGroup, number>> | null,
  focus: readonly string[],
  inRange: boolean,
  gained: readonly string[] | null,
  allEasy: boolean,
  detail: readonly string[] = [],
): string {
  const level: Level | null = t.levels.strength;
  if (t.sessions.length === 0)
    return `${allEasy ? "Lockere Läufe bauen deine Ausdauer auf, ohne dich zu überlasten." : "Die meisten Läufe sind locker, so baust du Ausdauer auf, ohne dich zu überlasten."} Haben zwei Läufe derselben Art gut geklappt, verlängert Arnold sie in kleinen Schritten.`;
  const beginner = level === "beginner";
  const amount = setsClause(t, sets, inRange, beginner);
  const grow = beginner
    ? "Arnold steigert langsam, sobald die Technik sitzt."
    : "Sobald du bei einer Übung die höchste angegebene Wiederholungszahl schaffst, erhöht Arnold dort das Gewicht.";
  return `${amount ? `${amount} ` : ""}${grow}${focusClause(focus, gained, detail)}`;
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
      facts?.hard_runs === 0,
      facts?.focus_detail ?? [],
    ),
  ];
}
