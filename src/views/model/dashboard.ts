/**
 * Arnold's dashboard contract → what the overview card shows. Pure and
 * without arithmetic on training figures: every number comes from the server
 * (src/analytics via the presenter); this file only picks, labels and formats.
 * Unknown stays unknown: a missing value is null and shown as "–", never 0.
 */
import type { ArnoldDashboardView } from "../../shared/arnold-view.js";
import type { DashboardData, DashboardToday } from "../demo/dashboard.js";
import {
  adjustmentHint,
  planRulesOfferNote,
  readinessOfferNote,
  recapModel,
  restHintNote,
  reviewOfferNotes,
  shortenedNotes,
  weekLoadNote,
  type HintNote,
  type OfferNote,
  type ShortenedNote,
} from "./recap.js";
import { cardioDayOf, cardioKind } from "./training.js";

const WEEKDAYS = ["Mo", "Di", "Mi", "Do", "Fr", "Sa", "So"];
const WEEKDAY_LONG = [
  "Montag",
  "Dienstag",
  "Mittwoch",
  "Donnerstag",
  "Freitag",
  "Samstag",
  "Sonntag",
];
const MONTHS = [
  "Jan.",
  "Feb.",
  "März",
  "Apr.",
  "Mai",
  "Juni",
  "Juli",
  "Aug.",
  "Sep.",
  "Okt.",
  "Nov.",
  "Dez.",
];

/** "2026-11-12" → "12. Nov." (calendar text, never via a time zone). */
export function shortDate(iso: string): string {
  const [, m, d] = iso.split("-").map(Number);
  return `${d}. ${MONTHS[(m ?? 1) - 1]}`;
}

/** Ends a sentence; a shortened month ("22. Dez.") brings its own dot. */
export const sentence = (text: string): string =>
  text.endsWith(".") ? text : `${text}.`;

/** German number: 62.5 → "62,5". */
export const num = (n: number) =>
  String(Math.round(n * 10) / 10).replace(".", ",");

/** Timer seconds as a clock: 1470 → "24:30", 3725 → "1:02:05". */
export function clock(seconds: number): string {
  const total = Math.round(seconds);
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = String(total % 60).padStart(2, "0");
  return h ? `${h}:${String(m).padStart(2, "0")}:${s}` : `${m}:${s}`;
}

/** Kilometres with up to two decimals: 21.0975 → "21,1", 5.03 → "5,03". */
export const kmText = (km: number) =>
  String(Math.round(km * 100) / 100).replace(".", ",");

type GoalValueUnit = ArnoldDashboardView["home"]["goals"][number]["unit"];

/** A goal value with its unit, as the goal card and screen show it. */
export function goalValueText(value: number, unit: GoalValueUnit): string {
  switch (unit) {
    case "kg":
      return `${num(value)} kg`;
    case "reps":
      return `${num(value)} Wdh.`;
    case "km":
      return `${kmText(value)} km`;
    case "min":
      return `${num(value)} Min.`;
    case "s":
      return clock(value);
  }
}

type HomeRunRecord = ArnoldDashboardView["home"]["run_records"][number];

export const RUN_RECORD_LABEL: Record<HomeRunRecord["key"], string> = {
  longest_distance: "Längster Lauf",
  longest_duration: "Längste Laufdauer",
  fastest_1k: "Schnellster Kilometer",
  best_5k: "Beste 5 km",
  best_10k: "Beste 10 km",
};

/** A running record's value: kilometres for the distance, a clock otherwise. */
export function runRecordValue(r: HomeRunRecord): string {
  if (r.value === null) return "–";
  return r.unit === "m" ? `${kmText(r.value / 1000)} km` : clock(r.value);
}

/** The seven calendar days of the week that starts on `monday` (ISO text). */
export function weekDates(monday: string): string[] {
  const [y, m, d] = monday.split("-").map(Number);
  return Array.from({ length: 7 }, (_, i) =>
    new Date(Date.UTC(y!, m! - 1, d! + i)).toISOString().slice(0, 10),
  );
}

type Score = DashboardData["scores"][number];

function scores(view: ArnoldDashboardView): Score[] {
  const s = view.scores;
  if (!s) return [];
  const c = s.consistency;
  const p = s.progress;
  const r = s.recovery;
  const PART: Record<string, string> = {
    sleep: "Schlaf",
    resting_hr: "Ruhepuls",
    hrv: "HRV",
    body_battery: "Body Battery",
  };
  return [
    {
      name: "Konstanz",
      value: c.value,
      note: "Wie oft du dein Wochenziel in den letzten Wochen erreicht hast.",
      parts:
        c.value === null
          ? [["Stand", "noch zu wenige Wochen"]]
          : [
              [
                "Wochen mit erreichtem Ziel",
                `${c.weeks_goal_met} von ${c.weeks_counted}`,
              ],
              ...(c.weekly_goal
                ? ([["Wochenziel", `${c.weekly_goal} Tage`]] as [
                    string,
                    string,
                  ][])
                : []),
            ],
    },
    {
      name: "Fortschritt",
      value: p.value,
      note: "Wie viele deiner Übungen und Läufe besser geworden sind.",
      parts:
        p.value === null
          ? [["Stand", "noch zu wenige Vergleiche"]]
          : [
              ["Gesteigerte Werte", `${p.improved} von ${p.compared}`],
              ["Gehalten", String(p.held)],
            ],
    },
    {
      name: "Erholung",
      value: r.value,
      note: "Wie gut dein Körper die Belastung gerade wegsteckt.",
      parts: [
        ...(r.training_part !== null
          ? ([["Training", String(r.training_part)]] as [string, string][])
          : []),
        ...r.parts.map(
          (x) => [PART[x.kind] ?? x.kind, String(x.value)] as [string, string],
        ),
        ...(r.watch === "no_consent"
          ? ([["Uhrwerte", "ohne Einwilligung nicht genutzt"]] as [
              string,
              string,
            ][])
          : []),
      ],
    },
  ];
}

type HomeGoal = ArnoldDashboardView["home"]["goals"][number];

/**
 * A goal's two figures. Without a measured value the start value stands
 * there, or that there is none yet; a dash would not say which.
 */
export function goalFigures(g: HomeGoal) {
  const target = goalValueText(g.target_value, g.unit);
  return g.current_value === null
    ? {
        current:
          g.start_value === null
            ? "noch kein Wert"
            : `Start ${goalValueText(g.start_value, g.unit)}`,
        separator: " · ",
        target: `Ziel ${target}`,
      }
    : { current: goalValueText(g.current_value, g.unit), target };
}

function goals(view: ArnoldDashboardView): DashboardData["goals"] {
  return view.home.goals.map((g) => ({
    name: g.name,
    ...goalFigures(g),
    progress: g.progress,
  }));
}

type HomeRecord = ArnoldDashboardView["home"]["records"][number];

export function recordValue(r: HomeRecord): string {
  if (r.metric === "max_load")
    return r.reps ? `${num(r.value)} kg × ${r.reps}` : `${num(r.value)} kg`;
  if (r.metric === "max_reps_at_load" && r.load_kg !== null)
    return `${num(r.load_kg)} kg × ${num(r.value)}`;
  return `${num(r.value)} Wdh.`;
}

export function records(list: readonly HomeRecord[]): DashboardData["records"] {
  return list.map((r) => ({
    exercise: r.exercise_name,
    value: recordValue(r),
    when: shortDate(r.achieved_on),
  }));
}

/** The running records that are known, in the engine's order. */
export function runRecords(
  list: readonly HomeRunRecord[],
): DashboardData["records"] {
  return list
    .filter((r) => r.value !== null && r.achieved_on !== null)
    .map((r) => ({
      exercise: RUN_RECORD_LABEL[r.key],
      value: runRecordValue(r),
      when: shortDate(r.achieved_on!),
    }));
}

/**
 * The overview's records box: strength and running records together, the
 * newest first, at most four. A known running record always keeps one place:
 * when the four newest are all strength records, the newest running record
 * takes the fourth.
 */
export function latestRecords(
  home: ArnoldDashboardView["home"],
): DashboardData["records"] {
  const dated = [
    ...home.records.slice(0, 4).map((r) => ({
      date: r.achieved_on,
      row: records([r])[0]!,
      run: false,
    })),
    ...home.run_records
      .filter((r) => r.value !== null && r.achieved_on !== null)
      .map((r) => ({
        date: r.achieved_on!,
        row: runRecords([r])[0]!,
        run: true,
      })),
  ];
  const sorted = dated.sort((a, b) => b.date.localeCompare(a.date));
  const top = sorted.slice(0, 4);
  const firstRun = sorted.find((d) => d.run);
  if (firstRun && !top.includes(firstRun)) top.splice(3, 1, firstRun);
  return top.map((d) => d.row);
}

type DoneSession = NonNullable<
  ArnoldDashboardView["home"]["week_sessions"]
>[number];

/** What is known about a done training, e.g. "5,2 km · 31:00". */
export function doneDetail(s: DoneSession): string {
  const parts =
    s.kind === "run"
      ? [
          s.distance_m === null ? null : `${kmText(s.distance_m / 1000)} km`,
          s.timer_s === null ? null : clock(s.timer_s),
        ]
      : [
          s.working_sets === null
            ? null
            : `${s.working_sets} ${s.working_sets === 1 ? "Arbeitssatz" : "Arbeitssätze"}`,
        ];
  return parts.filter((p) => p !== null).join(" · ") || "erledigt";
}

type RunDay = NonNullable<
  ArnoldDashboardView["home"]["today"]
>["planned_runs"][number];

/** The planned totals of a run, only those the plan really gives. */
export function plannedDetail(r: RunDay): string {
  const parts = [
    r.planned_distance_m === null
      ? null
      : `${kmText(r.planned_distance_m / 1000)} km`,
    r.planned_seconds === null
      ? null
      : `${Math.round(r.planned_seconds / 60)} Min.`,
  ];
  return parts.filter((p) => p !== null).join(" · ");
}

/** "2026-11-27" → "Fr, 27. Nov." */
export function weekdayDate(iso: string): string {
  const [y, m, d] = iso.split("-").map(Number);
  const day = new Date(Date.UTC(y!, m! - 1, d!)).getUTCDay();
  return `${WEEKDAYS[(day + 6) % 7]}, ${shortDate(iso)}`;
}

function week(view: ArnoldDashboardView): DashboardData["week"] {
  const current = view.weeks.find((w) => w.is_current_week);
  const today =
    view.reference?.source === "timezone" ? view.reference.date : null;
  const monday =
    current?.week_start ??
    view.home.streak.weeks.find((w) => w.is_current_week)?.week_start;
  const trained = new Set(current?.trained_dates ?? []);
  const dates = monday ? weekDates(monday) : [];
  return {
    goal: view.home.streak.weekly_goal,
    done: view.home.streak.current_week_training_days,
    days: WEEKDAYS.map((label, i) => {
      const date = dates[i];
      const done = date !== undefined && trained.has(date);
      const sessions = (view.home.week_sessions ?? []).filter(
        (s) => s.date === date,
      );
      return {
        label,
        trained: done,
        today: date !== undefined && date === today,
        session:
          done && sessions.length
            ? {
                title: sessions.map((s) => s.name).join(", "),
                sub: sessions.map(doneDetail).join(", "),
                when: WEEKDAY_LONG[i]!,
              }
            : undefined,
      };
    }),
  };
}

/**
 * "Heute", per kind: what the server says was done today (with the real name),
 * the runs planned for today, the next strength session of the plan, own
 * cardio and the mobility routines of the day. Without the user's time zone nothing counts as
 * today's.
 */
function today(view: ArnoldDashboardView): DashboardToday[] {
  const known = view.reference?.source === "timezone";
  const day = known ? view.home.today : null;
  const out: DashboardToday[] = [];
  const strengthDone = day?.done.filter((s) => s.kind === "strength") ?? [];
  for (const s of strengthDone)
    out.push({
      id: s.workout_id,
      kind: "strength",
      title: s.name,
      sub: doneDetail(s),
      state: "done",
    });
  const next = view.home.next_session;
  // A unit planned for another day is not today's (see `upcoming`). After a
  // training only a second one of the same day still is, and an open training
  // of the unit stands for it (see `openTrainings`).
  if (
    next &&
    !upcomingOf(view) &&
    !openToday(view).some((o) => o.session_id === next.session_id) &&
    (!strengthDone.length || (day && next.date === day.date))
  )
    out.push({
      id: next.session_id,
      kind: "strength",
      title: next.session_name,
      sub: `Nächste Einheit · ${next.exercise_count} ${next.exercise_count === 1 ? "Übung" : "Übungen"}`,
      state: "open",
    });
  for (const s of day?.done.filter((x) => x.kind === "run") ?? [])
    out.push({
      id: s.workout_id,
      kind: "run",
      title: s.name,
      sub: doneDetail(s),
      state: "done",
    });
  for (const r of day?.planned_runs ?? [])
    out.push({
      id: r.workout_id,
      kind: "run",
      title: r.name,
      sub: plannedDetail(r) || "für heute geplant",
      state: "open",
      ask: "Zeig mir meinen heutigen Lauf.",
    });
  const cardio = cardioDayOf(view);
  for (const c of cardio.done)
    out.push({
      id: c.id,
      kind: "cardio",
      title: c.name,
      sub: c.minutes === null ? "erledigt" : `${c.minutes} Min.`,
      state: "done",
    });
  for (const c of cardio.units)
    out.push({
      id: c.sessionId,
      kind: "cardio",
      title: c.name,
      sub: `${cardioKind(c)} · ${c.minutes} Min.`,
      state: "open",
    });
  for (const m of (known ? view.home.mobility?.today : undefined) ?? [])
    out.push({
      id: m.session_id ?? `${m.kind}-${m.name}`,
      kind: m.kind === "morning" ? "morning" : "mobility",
      title: m.name,
      sub:
        m.minutes === null
          ? m.done
            ? "erledigt"
            : "offen"
          : `${m.minutes} Min.`,
      state: m.done ? "done" : "open",
    });
  // One main button: an open training or a missed one has it, else the first
  // thing still to do.
  if (!view.home.open_trainings?.length && !upcomingOf(view)?.missed) {
    const first = out.find((t) => t.state === "open");
    if (first) first.state = "next";
  }
  return out;
}

/** Open trainings of today; without the user's zone none counts as today's. */
function openToday(view: ArnoldDashboardView) {
  return view.reference?.source === "timezone"
    ? (view.home.open_trainings ?? []).filter(
        (o) => o.date === view.reference!.date,
      )
    : [];
}

function openTrainings(
  view: ArnoldDashboardView,
): DashboardData["openTrainings"] {
  const today = openToday(view);
  return view.home.open_trainings?.map((o) => ({
    workoutId: o.workout_id,
    sessionId: o.session_id,
    title: o.name ?? "Training",
    sub: [
      `${o.sets} ${o.sets === 1 ? "Satz" : "Sätze"} gespeichert`,
      today.includes(o) ? null : `vom ${weekdayDate(o.date)}`,
      "noch nicht beendet",
    ]
      .filter(Boolean)
      .join(" · "),
  }));
}

const longWeekday = (iso: string): string =>
  WEEKDAY_LONG[(new Date(`${iso}T00:00:00Z`).getUTCDay() + 6) % 7]!;

/**
 * The next strength session when the calendar puts it on another day, and a
 * missed one of this week before it.
 */
function upcomingOf(view: ArnoldDashboardView): DashboardData["upcoming"] {
  const next = view.home.next_session;
  if (view.reference?.source !== "timezone" || !next?.date) return undefined;
  if (next.date === view.reference.date) return undefined;
  const planned = next.following ?? { ...next, date: next.date };
  const day = view.home.today;
  const trained = day?.done.some((s) => s.kind === "strength") === true;
  // An open training of today is what the day is about: no "free", and no
  // second button for the same unit.
  const open = openToday(view);
  const isOpen = (id: string) => open.some((o) => o.session_id === id);
  const startable =
    !trained && !planned.after_adjustment && !isOpen(planned.session_id);
  // "Frei" next to a mobility row would contradict it.
  const mobility = (view.home.mobility?.today?.length ?? 0) > 0;
  return {
    name: planned.session_name,
    when: `${longWeekday(planned.date)}, ${shortDate(planned.date)}`,
    sessionId: planned.session_id,
    ...(trained || open.length
      ? {}
      : {
          title: !day?.free
            ? "Heute steht kein Krafttraining an"
            : mobility
              ? "Heute kein Kraft- oder Lauftraining"
              : "Heute ist frei",
        }),
    ...(startable ? { startable: true as const } : {}),
    // Begun on an earlier day and still open: "Weitermachen" stands for it.
    ...(next.following &&
    !view.home.open_trainings?.some((o) => o.session_id === next.session_id)
      ? {
          missed: {
            name: next.session_name,
            weekday: longWeekday(next.date),
            sessionId: next.session_id,
          },
        }
      : {}),
  };
}

const listOf = (names: readonly string[]): string =>
  names.length < 2
    ? names.join("")
    : `${names.slice(0, -1).join(", ")} und ${names.at(-1)}`;

function todayNote(
  view: ArnoldDashboardView,
  rows: readonly DashboardToday[],
): DashboardData["todayNote"] {
  if (!view.active_plan) return undefined;
  const day =
    view.reference?.source === "timezone" ? view.home.today : undefined;
  // An older server names the cardio without its unit: then only this line.
  const cardio =
    day?.cardio_planned && !rows.some((t) => t.kind === "cardio")
      ? "Heute steht Cardio im Plan."
      : null;
  if (day?.has_run_plan && !rows.some((t) => t.kind === "run")) {
    const run = runNote(view, day);
    // The cardio of the day is said first, never replaced by the runs.
    return cardio ? { ...run, text: `${cardio} ${run.text}` } : run;
  }
  if (cardio) return { text: cardio };
  return rows.length || upcomingOf(view) || openToday(view).length
    ? undefined
    : { text: "Heute steht nichts an." };
}

const PLAN_RUN_WEEK = {
  label: "Laufwoche planen",
  ask: "Plane meine Laufwoche.",
};

/** The running of the week on a day without a run. */
function runNote(
  view: ArnoldDashboardView,
  day: NonNullable<ArnoldDashboardView["home"]["today"]>,
): NonNullable<DashboardData["todayNote"]> {
  if (day.next_run)
    return {
      text: `Heute ist kein Lauf geplant. Nächster Lauf: ${[
        weekdayDate(day.next_run.date),
        day.next_run.name,
        plannedDetail(day.next_run),
      ]
        .filter(Boolean)
        .join(" · ")}`,
    };
  const days = day.plan_run_weekdays ?? [];
  const done = (view.home.week_sessions ?? []).filter((s) => s.kind === "run");
  // As many runs as the plan names days: nothing is missing this week.
  if (days.length && done.length >= days.length)
    return { text: "Deine Läufe für diese Woche sind geschafft." };
  if (done.length)
    return {
      text: `Diese Woche schon gelaufen: ${sentence(listOf(done.map((s) => weekdayDate(s.date))))} Weitere Läufe sind noch nicht eingetragen.`,
      action: PLAN_RUN_WEEK,
    };
  if (day.week_planned_runs?.length)
    return {
      text: "Für den Rest der Woche ist kein Lauf mehr eingetragen.",
      action: PLAN_RUN_WEEK,
    };
  return {
    text: days.length
      ? `Laut Plan läufst du ${listOf(days.map((d) => WEEKDAY_LONG[d - 1]!))}. Die Läufe dieser Woche sind noch nicht eingetragen.`
      : "Deine Läufe sind noch auf keinen Tag gelegt.",
    action: PLAN_RUN_WEEK,
  };
}

/** "Dranbleiben" of mobility; nothing planned stays unsaid, never 0 %. */
function mobilityNote(view: ArnoldDashboardView): string | undefined {
  const a = view.home.mobility?.adherence;
  if (!a) return undefined;
  const parts = [
    a.ratio === null
      ? null
      : `${a.done_count} von ${a.planned_count} geplanten Routinen (letzte ${a.days} Tage)`,
    a.streak_days >= 2 ? `${a.streak_days} Tage in Folge` : null,
  ].filter((p) => p !== null);
  return parts.length
    ? `Mobility-Dranbleiben: ${parts.join(" · ")}`
    : undefined;
}

/** What the planner (ARN-WP) adds to the overview; every part is optional. */
export type PlanningNotes = {
  weekLoad: HintNote | null;
  restHint: HintNote | null;
  /** The most important first; the card shows one at a time. */
  offers: OfferNote[];
  shortened: ShortenedNote[];
};

/** The overview's model plus the planner's notes (absent without any). */
export type DashboardModel = DashboardData & { planning?: PlanningNotes };

/** Only what the answer carries: an old server shows nothing new. */
export function planningNotes(view: ArnoldDashboardView): PlanningNotes | null {
  // The advice to see a doctor comes before everything; a mere note never
  // keeps back what the user can answer.
  const rank = (o: OfferNote) => (o.urgent ? 0 : o.notice ? 2 : 1);
  const notes: PlanningNotes = {
    weekLoad: weekLoadNote(view.week_load),
    restHint: restHintNote(view.rest_hint),
    offers: [
      readinessOfferNote(view.readiness_offer),
      planRulesOfferNote(view.plan_rules_offer),
    ]
      .filter((o) => o !== null)
      .concat(reviewOfferNotes(view))
      .sort((a, b) => rank(a) - rank(b)),
    shortened: shortenedNotes(view),
  };
  return notes.weekLoad ||
    notes.restHint ||
    notes.offers.length ||
    notes.shortened.length
    ? notes
    : null;
}

/** The overview card's model, from one dashboard answer. */
export function dashboardModel(view: ArnoldDashboardView): DashboardModel {
  const t = today(view);
  const next = view.home.next_session;
  const note = todayNote(view, t);
  const mobility = mobilityNote(view);
  const recap = recapModel(view);
  const adjusted = adjustmentHint(view);
  const planning = planningNotes(view);
  const upcoming = upcomingOf(view);
  const open = openTrainings(view);
  return {
    ...(open?.length ? { openTrainings: open } : {}),
    ...(upcoming ? { upcoming } : {}),
    ...(planning ? { planning } : {}),
    ...(recap ? { recap } : {}),
    ...(adjusted ? { adjustmentHint: adjusted } : {}),
    sample: false,
    hasPlan: view.active_plan !== null,
    next: next
      ? {
          name: next.session_name,
          sub: `${next.exercise_count} ${next.exercise_count === 1 ? "Übung" : "Übungen"}`,
          sessionId: next.session_id,
        }
      : null,
    today: t,
    ...(note ? { todayNote: note } : {}),
    ...(mobility ? { mobilityNote: mobility } : {}),
    week: week(view),
    scores: scores(view),
    goals: goals(view),
    records: latestRecords(view.home),
  };
}
