/**
 * What the planner left out of the week the user asked for, in everyday
 * words for the proposal card (stress test round 2, N4): fewer runs or
 * sessions, capped days, movements no exercise covers, wishes without a
 * place. Read from the planner's own notices and the wishes of the profile;
 * a line goes away once the plan itself has what it names. Pure, no I/O.
 */
import {
  BEGINNER_FIRST_WEEKS_DAYS,
  BEGINNER_MAX_RUNS,
  BEGINNER_MAX_RUNS_NO_RECENT,
  BEGINNER_MAX_STRENGTH_DAYS_DEFAULT,
  TAPER,
} from "./constants.js";
import { isLongBreak } from "./jump-rules.js";
import { jumpBlockOf, type JumpBlock } from "./template-runner.js";
import type {
  IsoWeekday,
  Pattern,
  PlannerNoticeCode,
  PlannerProfile,
  WeekTemplate,
} from "./types.js";
import { joinDe, WEEKDAY_DE } from "./why.js";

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
  /**
   * Minutes of the first run week after a break, set only when they stay
   * clearly below the runs of the plan (`returnWeekMinutes`).
   */
  return_week_min?: number;
  /** Runs of the plan that count as hard (fartlek and progression included). */
  hard_runs?: number;
  /**
   * Minutes of an average strength session, set only when they stay clearly
   * below the asked ones (`strengthMinutesWanted`, Kevin 22.12.2026).
   */
  short_strength_min?: number;
  /** Strength sessions clearly shorter than asked, while the mean is not. */
  /**
   * Movement patterns the plan check found without any exercise at the
   * user's places (`pattern_uncovered`): equipment is the reason, not room.
   */
  uncovered_patterns?: ReadonlySet<string>;
  /** Every group reaches its weekly range; false: time or the day stops it. */
  weekly_sets_reached?: boolean;
  /** A race still ahead. */
  race_ahead?: boolean;
  short_sessions?: ReadonlyArray<{ weekday: IsoWeekday; minutes: number }>;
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
  const mean = facts.short_strength_min;
  const single = facts.short_sessions ?? [];
  if (facts.strength_sessions === 0) return null;
  if (mean === undefined && single.length === 0) return null;
  const lead =
    mean !== undefined
      ? `Deine Krafteinheiten dauern im Schnitt ${mean} statt ${profile.session_minutes} Minuten.`
      : `Dein Krafttraining dauert ${joinDe(
          single.map(
            (s) => `am ${WEEKDAY_DE[s.weekday - 1]!} etwa ${s.minutes}`,
          ),
        )} statt ${profile.session_minutes} Minuten.`;
  const noExercise = template.notices.some(
    (n) => n.code === "slot_dropped_no_candidate",
  );
  if (template.levels.strength === "beginner")
    return `${lead} Zum Einstieg reichen deinen Muskeln weniger Sätze, mehr würde nur die Erholung kosten.`;
  if (noExercise && profile.environment !== "gym")
    return `${lead} Mit deinen Geräten gibt es dafür nicht genug passende Übungen, im Studio wäre mehr möglich.`;
  if (facts.weekly_sets_reached === false)
    return `${lead} Ein weiterer Satz oder eine weitere Übung würde deine Zeit oder die Erholung deiner Muskeln überziehen.`;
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
      ? `Dein langer Lauf startet mit ${start} Minuten und wächst Schritt für Schritt. ${max} Minuten bleiben deine Obergrenze.`
      : null;
  if (template.runs.some((r) => r.run_type === "run_walk"))
    return "Einen langen Lauf gibt es noch nicht: Zum Einstieg läufst du mit Gehpausen.";
  if (profile.run_placement === "combine")
    return "Einen langen Lauf gibt es nicht: Deine Läufe nach dem Krafttraining bleiben kurz.";
  return "Einen langen Lauf gibt es erst mit drei Läufen an eigenen Tagen. Läufe nach dem Krafttraining bleiben kurz.";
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

/** Why the week holds fewer runs than asked: only days that cannot carry them. */
const runReason = (profile: PlannerProfile): string =>
  profile.run_placement === "combine"
    ? "Nach dem Krafttraining gibt es höchstens so viele Läufe wie Krafttage."
    : "Mehr passen nicht auf deine Tage.";

/**
 * More days than advised for a start (owner, 22.12.2026): the user's numbers
 * stay in the plan, the line only says what Arnold advises and where the plan
 * is careful instead (F14, R-F14-03, R-F14-05).
 */
function beginnerLines(template: WeekTemplate, facts: PlanLimitFacts) {
  const out: string[] = [];
  const strength = facts.strength_sessions;
  if (
    template.levels.strength === "beginner" &&
    strength > BEGINNER_MAX_STRENGTH_DAYS_DEFAULT
  )
    out.push(
      `Zum Einstieg reichen meist ${BEGINNER_MAX_STRENGTH_DAYS_DEFAULT} Krafttage. Deine ${strength} bleiben im Plan, die Sätze pro Woche passen zu Einsteigern. Wird es dir zu viel, nimm einen Tag heraus.`,
    );
  if (template.levels.run !== "beginner") return out;
  const runs = template.runs.filter((r) => !r.is_race);
  const walk = runs.some((r) => r.run_type === "run_walk");
  const advised = walk ? BEGINNER_MAX_RUNS_NO_RECENT : BEGINNER_MAX_RUNS;
  const days = new Set(runs.map((r) => r.weekday));
  const inRow = [...days].some(
    (d) => d !== null && days.has(((d % 7) + 1) as IsoWeekday),
  );
  const pause = "Zwischen den Läufen liegt nicht immer ein Tag Pause.";
  if (facts.runs > advised)
    out.push(
      `Zum Einstieg empfiehlt Arnold höchstens ${advised} Läufe pro Woche. Deine ${facts.runs} bleiben im Plan, dafür kurz und ${walk ? "mit Gehpausen" : "locker"}.${walk && inRow ? ` ${pause}` : ""}`,
    );
  else if (walk && inRow) out.push(pause);
  return out;
}

/** Why Arnold plans no jumps although the user wants them. */
const NO_JUMPS_DE: Record<JumpBlock, string> = {
  no_strength:
    "Sprünge plant Arnold nur an Krafttagen, deshalb stehen keine im Plan.",
  beginner:
    "Sprünge stehen noch nicht im Plan: Dafür brauchst du erst etwas Erfahrung im Krafttraining.",
  protected:
    "Sprünge stehen nicht im Plan, weil du ein Gelenk oder den unteren Rücken schonst.",
  age: "Sprünge stehen nicht im Plan: Ab 65 Jahren plant Arnold keine.",
  new_runner:
    "Sprünge stehen noch nicht im Plan: Dafür solltest du erst eine Weile regelmäßig laufen.",
  break:
    "Sprünge stehen noch nicht im Plan: Nach deiner Pause gewöhnst du dich erst wieder ans Training.",
};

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
      }. ${runReason(profile)}`,
    );

  // The long run against the user's upper limit, and the start of a run
  // beginner: the week plan runs every hard run easy in the first four
  // weeks (planWeek, BEGINNER_FIRST_WEEKS_DAYS), the card says so.
  const longLine = longRunLine(template, profile, facts);
  if (longLine !== null) out.push(longLine);
  // The card shows the runs of the plan; the first week after a break is
  // shorter (weekContext) and looked like a mistake (stress test 27.12.2026).
  if (facts.return_week_min !== undefined && facts.runs > 0)
    out.push(
      `Nach deiner Laufpause startest du kürzer: In der ersten Woche läufst du zusammen etwa ${facts.return_week_min} Minuten, also weniger als im Plan steht. Danach wird es Schritt für Schritt mehr.`,
    );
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

  if (
    facts.strength_sessions > 0 &&
    template.levels.strength !== "beginner" &&
    profile.strength_last_training === "gt12m"
  )
    out.push(
      "Nach deiner langen Pause schätzt Arnold die Startgewichte niedriger. Geht ein Satz leicht, nimm beim nächsten Mal mehr.",
    );

  // Days.
  const units = facts.strength_sessions + facts.runs;
  out.push(...beginnerLines(template, facts));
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

  // The race changes the last weeks (F47, F103): said when the plan is made.
  const goal = profile.run?.goal;
  if (
    facts.race_ahead &&
    facts.runs > 0 &&
    goal !== undefined &&
    goal !== "fitness"
  )
    out.push(
      `Für deinen Wettkampf werden die Läufe in den letzten ${TAPER[goal].days} Tagen davor kürzer, ein Lauf oder eine Krafteinheit kann entfallen. So gehst du ausgeruht an den Start. Am Tag davor und am Wettkampftag lass das Krafttraining aus.`,
    );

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
  // Click test 23.12.2026: full sessions that still stay under the usual
  // weekly sets looked like a mistake; the reason is the time.
  else if (facts.weekly_sets_reached === false && facts.strength_sessions > 0)
    out.push(
      "In deine Trainingszeit passen nicht für jede Muskelgruppe so viele Sätze wie üblich. Mit längeren oder mehr Einheiten werden es mehr.",
    );

  // Movements no exercise of the week covers.
  const uncovered = noticesOf("pattern_week_uncovered")
    .map((n) => String(n.data.patterns).split(",") as Pattern[])
    .filter((need) => !need.some((p) => facts.patterns.has(p)));
  // The bar is there, only pull-ups are too hard for this beginner so far:
  // rows take their place (`EASIER_MOVEMENT`).
  const pullUpsTooHard =
    template.levels.strength === "beginner" &&
    profile.pull_ups_known !== true &&
    (profile.environment === "outdoor" ||
      (profile.environment === "home" &&
        profile.equipment.includes("pull_up_bar"))) &&
    facts.patterns.has("pull_horizontal");
  const missing = uncovered.filter(
    (need) => !(pullUpsTooHard && need.includes("pull_vertical")),
  );
  if (missing.length < uncovered.length && facts.strength_sessions > 0)
    out.push(
      "Klimmzüge sind für den Anfang meist noch zu schwer, darum stehen Ruderübungen im Plan. Mit einem Widerstandsband geht auch Ziehen von oben.",
    );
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
      need.some(
        (p) => noExercise.has(p) || facts.uncovered_patterns?.has(p) === true,
      ),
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
          : impossible && profile.machines_only && profile.environment === "gym"
            ? "Nur mit Maschinen und deinen Angaben gibt es dafür keine passende Übung."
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

  // The user said yes to jumps and the week has none (Kevin 23.12.2026).
  if (profile.run?.jumps && facts.runs > 0 && !facts.patterns.has("plyo")) {
    const block = jumpBlockOf(profile, template.levels.strength);
    if (block !== null)
      out.push(
        // Someone who runs regularly wonders which break is meant.
        block === "break" && isLongBreak(profile.strength_last_training)
          ? "Sprünge stehen noch nicht im Plan: Nach deiner Pause beim Krafttraining gewöhnen sich Sehnen und Gelenke erst wieder daran."
          : NO_JUMPS_DE[block],
      );
    // Taken out by the user: nothing to explain.
    else if (
      !template.sessions.some((s) => s.slots.some((x) => x.pattern === "plyo"))
    )
      out.push("Für Sprünge ist in dieser Woche kein passender Platz frei.");
  }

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
