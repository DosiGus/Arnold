/**
 * What the planner left out of the week the user asked for, in everyday
 * words for the proposal card (stress test round 2, N4): fewer runs or
 * sessions, capped days, movements no exercise covers, wishes without a
 * place. Read from the planner's own notices and the wishes of the profile;
 * a line goes away once the plan itself has what it names. Pure, no I/O.
 */
import {
  BEGINNER_FIRST_WEEKS_DAYS,
  COMBINE_SESSION_MIN_MIN,
} from "./constants.js";
import type {
  IsoWeekday,
  Pattern,
  PlannerNoticeCode,
  PlannerProfile,
  WeekTemplate,
} from "./types.js";
import { joinDe, WEEKDAY_DE } from "./why.js";
import { CONTINUOUS_MINUTES } from "../running/catalog.js";
import { LONG_GROWTH_MAX_MIN } from "../running/week-context.js";

/** Minutes a long run grows per level (`grownMinutesMax`). */
const LONG_STEP_MIN = CONTINUOUS_MINUTES.long.step;

export interface PlanLimitFacts {
  /** Runs of the plan, the race not counted. */
  runs: number;
  run_weekdays: ReadonlySet<IsoWeekday>;
  /** Strength sessions of the plan. */
  strength_sessions: number;
  /** Movement patterns the plan trains with repetitions. */
  patterns: ReadonlySet<Pattern>;
  exercise_ids: ReadonlySet<string>;
  /**
   * Planned minutes of the long run of the plan (the shorter end of its
   * range); null without a long run, absent = not known to the caller.
   */
  long_run_min?: number | null;
  /** Runs of the plan that count as hard (fartlek and progression included). */
  hard_runs?: number;
  /**
   * Stresstest r3: the plan's calendar, not its units. Weekdays with
   * strength, a run or cardio, and weekdays with strength; absent while a
   * unit of the plan has no weekday. Then the heavy leg days of the check.
   */
  training_weekdays?: ReadonlySet<IsoWeekday>;
  strength_weekdays?: ReadonlySet<IsoWeekday>;
  heavy_leg_days?: number;
  /**
   * Minutes of an average strength session, set only when they stay clearly
   * below the asked ones (`strengthMinutesWanted`, Kevin 22.12.2026).
   */
  short_strength_min?: number;
}

/**
 * Why the strength sessions stay below the asked time (22.12.2026): the
 * planner fills them as far as the limits allow (template-fill.ts), what is
 * left is said, never silent.
 */
function shortStrengthLine(
  template: WeekTemplate,
  profile: PlannerProfile,
  facts: PlanLimitFacts,
): string | null {
  const minutes = facts.short_strength_min;
  if (minutes === undefined || facts.strength_sessions === 0) return null;
  const lead = `Deine Krafteinheiten dauern im Schnitt ${minutes} statt ${profile.session_minutes} Minuten.`;
  const noExercise = template.notices.some(
    (n) => n.code === "slot_dropped_no_candidate",
  );
  if (template.levels.strength === "beginner")
    return `${lead} Zum Einstieg reichen deinen Muskeln weniger Sätze, mehr würde nur die Erholung kosten.`;
  if (noExercise && profile.environment !== "gym")
    return `${lead} Mit deinen Geräten gibt es dafür nicht genug passende Übungen, im Studio wäre mehr möglich.`;
  return `${lead} Deine Muskeln bekommen damit schon so viele Sätze pro Woche, wie Arnold sinnvoll findet.${
    facts.strength_sessions >= 4
      ? " Mit weniger Krafttagen werden die einzelnen Einheiten länger."
      : ""
  }`;
}

/**
 * Tester round 2 (09.12.2026): the user's limit of the long run is an upper
 * limit ("Wie lang darf dein langer Lauf höchstens sein?"), not the start.
 * The line says where the long run starts and how it grows (tester round 2:
 * the run week lengthens it with its level, `grownMinutesMax`); null when the
 * plan needs no word on it.
 */
function longRunLine(
  template: WeekTemplate,
  profile: PlannerProfile,
  facts: PlanLimitFacts,
): string | null {
  const max = profile.run?.long_run_minutes_max ?? null;
  if (max === null || facts.long_run_min === undefined || facts.runs === 0)
    return null;
  const start = facts.long_run_min;
  if (start !== null)
    return start < max
      ? `Dein langer Lauf startet mit ${start} statt ${max} Minuten, damit sich Sehnen und Gelenke an die Dauer gewöhnen. Sobald zwei lange Läufe gut geklappt haben, wird er ${LONG_STEP_MIN} Minuten länger, nie mehr als ${LONG_GROWTH_MAX_MIN} Minuten über deinem längsten Lauf der letzten vier Wochen. ${max} Minuten bleiben deine Obergrenze.`
      : null;
  if (template.runs.some((r) => r.run_type === "run_walk"))
    return "Einen langen Lauf gibt es noch nicht: Zum Einstieg läufst du mit Gehpausen.";
  if (profile.run_placement === "combine")
    return "Einen langen Lauf gibt es nicht: Deine Läufe nach dem Krafttraining bleiben kurz.";
  return "Einen langen Lauf plant Arnold erst ab drei Läufen pro Woche an eigenen Tagen.";
}

const PATTERN_DE: Partial<Record<Pattern, string>> = {
  squat: "Kniebeugen",
  hinge: "Hüftbeugen wie Kreuzheben",
  hip_extension: "Hüftstrecken",
  push_horizontal: "Drücken nach vorn",
  push_vertical: "Drücken über Kopf",
  pull_horizontal: "Rudern",
  pull_vertical: "Ziehen von oben (Klimmzug, Latzug)",
  knee_flexion: "Beinbeugen",
  knee_extension: "Beinstrecken",
  calves: "Waden",
  core: "Bauch",
};

const NUMBER_DE: Readonly<Record<number, string>> = {
  2: "zwei",
  3: "drei",
  4: "vier",
  5: "fünf",
  6: "sechs",
};

const times = (n: number, one: string, many: string) =>
  `${n} ${n === 1 ? one : many}`;

/** Why the week holds fewer runs than asked: the first reason that applies. */
function runReason(
  template: WeekTemplate,
  profile: PlannerProfile,
  has: (code: PlannerNoticeCode) => boolean,
  heavyLegDays: number | undefined,
): string {
  const short = template.notices.some(
    (n) =>
      n.code === "run_dropped_no_light_day" &&
      n.data.reason === "combine_below_40_min",
  );
  if (short)
    return `Unter ${COMBINE_SESSION_MIN_MIN} Minuten passt kein Lauf an dein Krafttraining.`;
  // Stresstest r3: a plan whose check finds no heavy leg day must not be
  // told it has some.
  if (has("run_dropped_no_light_day"))
    return heavyLegDays === 0
      ? "Mehr Läufe passen nicht neben deine Beinübungen, ohne dass die Beine zu wenig Erholung bekommen."
      : "An schweren Beintagen hängt Arnold keinen Lauf an.";
  const spacing =
    has("days_capped_fixed_weekdays") || has("unit_dropped_for_spacing");
  if (
    !spacing &&
    (template.levels.run === "beginner" || has("run_walk_capped"))
  )
    return "Zum Einstieg plant Arnold weniger Läufe, damit sich Sehnen und Gelenke daran gewöhnen.";
  if (profile.run_placement === "combine")
    return "Nach dem Krafttraining gibt es höchstens so viele Läufe wie Krafttage.";
  return "Mehr passen nicht in deine Tage, ohne dass die Erholung zu kurz kommt.";
}

/**
 * The beginner cap in calendar days (stresstest r3): a strength session and
 * a run on one day are one day. The days asked for are the total of the
 * answers, else the chosen weekdays, else the number of days. Where the plan
 * keeps every day but fewer of them are strength days, that is said. Null
 * when nothing was cut.
 */
function beginnerDaysLine(
  profile: PlannerProfile,
  facts: PlanLimitFacts,
): string | null {
  const planDays = facts.training_weekdays?.size;
  const strengthDays = facts.strength_weekdays?.size;
  if (planDays === undefined || strengthDays === undefined) return null;
  const say = (planned: number, asked: number, one: string, many: string) =>
    `Zum Einstieg plant Arnold ${planned} statt ${times(asked, one, many)} pro Woche, damit du dich gut erholst.`;
  const { strength, running } = profile.modules;
  const fixed = strength ? (profile.training_days ?? []) : [];
  const chosen = new Set<IsoWeekday>([
    ...fixed,
    ...(running ? (profile.run?.run_weekdays ?? []) : []),
  ]);
  // "extra": days_per_week are the strength days, the runs come on top.
  const extra = strength && running && profile.run_placement === "extra";
  const askedDays =
    profile.days_total ??
    (chosen.size > 0 ? chosen.size : extra ? null : profile.days_per_week);
  if (askedDays !== null && planDays < askedDays) {
    // Fewer strength sessions than chosen strength days: the number is said,
    // not only the total (22.12.2026).
    const sessions = facts.strength_sessions;
    const strengthLess =
      profile.days_total !== undefined &&
      strength &&
      running &&
      sessions < Math.max(fixed.length, profile.days_per_week);
    return `${say(planDays, askedDays, "Trainingstag", "Trainingstage")}${strengthLess ? ` Darin: ${times(sessions, "Krafteinheit", "Krafteinheiten")}.` : ""}`;
  }
  // Days shared by strength and runs ("split") are no strength days yet.
  const shared = running && profile.run_placement === "split";
  const askedStrength =
    !strength || shared
      ? null
      : fixed.length > 0
        ? fixed.length
        : profile.days_per_week;
  return askedStrength !== null && strengthDays < askedStrength
    ? say(strengthDays, askedStrength, "Krafttag", "Krafttage")
    : null;
}

/**
 * At most six lines, the biggest cuts first. `nameOf` gives the card name of
 * an exercise. Empty for a plan that has everything that was asked for.
 */
export function planLimitsOf(
  template: WeekTemplate,
  profile: PlannerProfile,
  facts: PlanLimitFacts,
  nameOf: (exercise_id: string) => string | null,
): string[] {
  if (template.status !== "ok") return [];
  const out: string[] = [];
  const noticesOf = (code: PlannerNoticeCode) =>
    template.notices.filter((n) => n.code === code);
  const has = (code: PlannerNoticeCode) => noticesOf(code).length > 0;

  // Runs: the user's number against the week the planner built.
  const wantedRuns = profile.modules.running
    ? (profile.run?.runs_per_week ?? null)
    : null;
  const wantedDays = profile.modules.running
    ? (profile.run?.run_weekdays ?? [])
    : [];
  const missingDays = wantedDays.filter((day) => !facts.run_weekdays.has(day));
  if (missingDays.length > 0) {
    const extraDays = [...facts.run_weekdays]
      .filter((day) => !wantedDays.includes(day))
      .sort((a, b) => a - b);
    const names = (days: readonly IsoWeekday[]) =>
      joinDe(days.map((day) => WEEKDAY_DE[day - 1]!));
    out.push(
      `Am ${names(missingDays)} fehlt ${missingDays.length > 1 ? "jeweils " : ""}ein gewünschter Lauf.`,
    );
    if (extraDays.length > 0)
      out.push(
        `Außerhalb deiner Wunschtage ${extraDays.length === 1 ? "steht ein Lauf" : "stehen Läufe"} am ${names(extraDays)} im Plan.`,
      );
  }
  const templateRuns = template.runs.filter((r) => !r.is_race).length;
  const runsCut =
    wantedRuns !== null &&
    facts.runs < wantedRuns &&
    (missingDays.length > 0 || templateRuns < wantedRuns);
  if (runsCut)
    out.push(
      `Du wolltest ${times(wantedRuns, "Lauf", "Läufe")} pro Woche, im Plan ${
        facts.runs === 0
          ? "steht keiner"
          : facts.runs === 1
            ? "steht 1"
            : `stehen ${facts.runs}`
      }. ${runReason(template, profile, has, facts.heavy_leg_days)}`,
    );

  // The long run against the user's upper limit, and the start of a run
  // beginner: the week plan runs every hard run easy in the first four
  // weeks (planWeek, BEGINNER_FIRST_WEEKS_DAYS), the card says so.
  const longLine = longRunLine(template, profile, facts);
  if (longLine !== null) out.push(longLine);
  if (template.levels.run === "beginner" && (facts.hard_runs ?? 0) > 0)
    out.push(
      `Die ersten ${NUMBER_DE[BEGINNER_FIRST_WEEKS_DAYS / 7] ?? BEGINNER_FIRST_WEEKS_DAYS / 7} Wochen läufst du alle Läufe locker, damit sich Sehnen und Gelenke daran gewöhnen. Erst danach kommen schnellere Abschnitte dazu.`,
    );

  // Strength.
  const templateStrength = template.sessions.filter(
    (s) => !s.supplementary,
  ).length;
  if (profile.modules.strength && facts.strength_sessions === 0) {
    if (templateStrength === 0)
      out.push(
        "Krafttraining steht nicht im Plan: Für Laufen und Kraft zusammen reichen deine Tage nicht.",
      );
  } else {
    const dropped = noticesOf("unit_dropped_for_spacing").filter(
      (n) => n.data.unit === "strength",
    ).length;
    if (dropped > 0 && facts.strength_sessions <= templateStrength)
      out.push(
        `${times(dropped, "Krafteinheit fällt", "Krafteinheiten fallen")} weg, damit zwischen den harten Tagen genug Erholung bleibt.`,
      );
  }

  // Days.
  const units = facts.strength_sessions + facts.runs;
  // Without strength the line on the runs already says it.
  if (has("beginner_days_capped") && !(runsCut && !profile.modules.strength)) {
    const line = beginnerDaysLine(profile, facts);
    if (line !== null) out.push(line);
  }
  const capped = noticesOf("days_capped_fixed_weekdays")[0];
  if (capped && !runsCut && units < Number(capped.data.asked))
    out.push(
      `Deine Trainingstage reichen für ${times(Number(capped.data.planned), "Einheit", "Einheiten")}, nicht für ${Number(capped.data.asked)}.`,
    );
  if (
    noticesOf("unit_dropped_for_spacing").some((n) =>
      /^C\d/.test(String(n.data.unit)),
    )
  )
    out.push("Eine Cardio-Einheit passt nicht mehr in deine Woche.");
  if (has("runner_strength_dropped_time"))
    out.push("Die kurze Kraft für Läufer passt nicht in deine Zeit und fehlt.");

  // Answers with the old meaning of the days (`readsLegacyDays`) share them
  // between strength and running: said, or three chosen days with two
  // strength sessions look like a mistake (22.12.2026).
  const chosenDays = profile.training_days?.length ?? 0;
  if (
    profile.modules.strength &&
    profile.modules.running &&
    profile.run_placement === "split" &&
    profile.days_total === undefined &&
    facts.strength_sessions > 0 &&
    facts.strength_sessions < chosenDays
  )
    out.push(
      `Deine ${chosenDays} gewählten Tage teilen sich Kraft und Laufen, darum stehen ${times(facts.strength_sessions, "Krafteinheit", "Krafteinheiten")} im Plan. Für Krafttraining an allen ${chosenDays} Tagen wähle in der Einrichtung Tage, Krafttage und Läufe neu.`,
    );
  const shortLine = shortStrengthLine(template, profile, facts);
  if (shortLine !== null) out.push(shortLine);

  // Movements no exercise of the week covers.
  const missing = noticesOf("pattern_week_uncovered")
    .map((n) => String(n.data.patterns).split(",") as Pattern[])
    .filter((need) => !need.some((p) => facts.patterns.has(p)));
  if (missing.length > 0 && facts.strength_sessions > 0) {
    const names = [
      ...new Set(
        missing.flatMap((need) => need.flatMap((p) => PATTERN_DE[p] ?? [])),
      ),
    ];
    // No exercise at all, or only no room in this week: say which.
    const noExercise = new Set(
      noticesOf("slot_dropped_no_candidate").map((n) => String(n.data.pattern)),
    );
    const impossible = missing.some((need) =>
      need.some((p) => noExercise.has(p)),
    );
    // Stresstest r3: several places without a place per day plan only what
    // works everywhere; the way out is a place per day, not equipment.
    const noPlacePerDay =
      impossible &&
      profile.environment === "mixed" &&
      Object.keys(profile.place_by_weekday ?? {}).length === 0;
    const pull =
      impossible &&
      !noPlacePerDay &&
      profile.environment !== "gym" &&
      missing.some((need) => need.some((p) => p.startsWith("pull_")));
    out.push(
      `Im Plan fehlt: ${joinDe(names)}. ${
        noPlacePerDay
          ? `Ohne Ort je Trainingstag plant Arnold nur Übungen, die an all deinen Orten gehen. ${profile.training_days?.length ? "Wähle für jeden Tag den Ort" : "Lege feste Trainingstage fest und wähle für jeden den Ort"}, dann gibt es dort passende Übungen.`
          : impossible
            ? "Mit deinem Trainingsort und deinen Angaben gibt es dafür keine passende Übung."
            : "In dieser Woche ist dafür kein Platz."
      }${pull ? " Mit einem Widerstandsband oder einer Stange ginge es." : ""}`,
    );
  }

  // A home that leaves out a movement next to a studio (22.12.2026): said,
  // never assumed in silence.
  if (profile.strength_at_gym_for_bare_home && facts.strength_sessions > 0)
    out.push(
      `${
        profile.equipment.length === 0
          ? "Für zuhause sind keine Geräte angegeben"
          : "Mit deinen Geräten zuhause fehlt ein Teil der Übungen"
      }, deshalb plant Arnold dein Krafttraining fürs Studio. Trainierst du an festen Tagen zuhause, wähle den Ort je Tag.`,
    );

  // Wishes.
  if (has("split_wish_fallback"))
    out.push(
      "Dein Wunsch-Aufbau passt nicht zu deiner Zahl an Krafttagen. Arnold plant stattdessen Ganzkörper.",
    );
  const wishes = noticesOf("preferred_exercise_not_placed")
    .map((n) => String(n.data.exercise_id))
    .filter((id) => !facts.exercise_ids.has(id))
    .flatMap((id) => nameOf(id) ?? []);
  if (wishes.length > 0)
    out.push(
      `Ohne passenden Platz in dieser Woche: ${joinDe(wishes.slice(0, 4))}.`,
    );

  return out.slice(0, 6).map((line) => line.slice(0, 300));
}
