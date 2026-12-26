import type {
  RunEnvironment,
  RunSessionTemplate,
  RunType,
} from "../../shared/run-contract.js";
import { addDays, compareDate, daysBetween, weekStart } from "../period.js";
import {
  adaptRunLevel,
  firstContinuousMinutes,
  type AdaptationRun,
} from "./adaptation.js";
import {
  CONTINUOUS_MINUTES,
  COOLDOWN_S,
  RUN_TYPE_NAMES,
  TEMPO_MINUTES,
  WARMUP_S,
} from "./catalog.js";
import {
  legsEntry,
  pairRules,
  runEntry,
  type SpacingEntry,
} from "../planner/spacing.js";
import { isHardRun, legLoadOn, type StrengthDay } from "./interference.js";
import {
  buildRunPrescription,
  runWalkShortestMinutes,
  runWalkStartMinutes,
  type RunPlan,
} from "./prescription.js";
import {
  POST_RACE_FIRST_RUN_MAX_MIN,
  TAPER_HARD_REPS_SHARE,
  FIRST_CONTINUOUS_RUN_MIN,
} from "../planner/constants.js";
import { lastLongDaysBefore } from "../planner/template-runs.js";
import type { TempoZones } from "./vdot.js";
import type { HrZones } from "./zones.js";
import {
  checkRunWeek,
  intenseMinutes,
  weekPlanRun,
  type WeekCheck,
  type WeekPlanRun,
} from "./week-check.js";
import {
  day,
  dayLabel,
  EASY_SHARE_MIN,
  floor5,
  inRecovery,
  LONG_GROWTH_MAX_MIN,
  longShareMax,
  minutesBetween,
  raceEveMinutes,
  weekContext,
  weekdayOf,
  type WeekContext,
  type WeekContextInput,
  type WeekNote,
} from "./week-context.js";
import { RUN_RULES_VERSION } from "./version.js";

/**
 * Week planner for `schedule_run_week` (ARN-RUN, spec S3 "Woche planen"):
 * the run sessions of the active plan onto the seven days from today, after
 * the week rules, the strength days and the adaptation of each session's
 * level. Pure: profile, sessions, history, strength days and today in; days,
 * prescriptions and hints with reasons out. What it plans never violates a
 * week rule (`checkRunWeek`): sessions that do not fit are shortened, set a
 * level lower, turned into an easy run or left out — each with a hint.
 */

/** A run session of the plan version (`plan_run_sessions`). */
export interface WeekSessionInput {
  readonly session_id: string;
  readonly session_order: number;
  readonly session_name: string;
  readonly run_type: RunType;
  readonly template: RunSessionTemplate;
  /** 1 = Monday … 7 = Sunday. */
  readonly preferred_weekday: number | null;
  /** Current level when the server knows a newer one than the template. */
  readonly level?: number | null;
  /**
   * Planner v2: the stored minutes are the start of a planner slot, and the
   * week may lengthen the run beyond them with its level, up to the slot's
   * time budget (`budget_min`: the user's long run limit or `session_minutes`).
   * Absent or null: the stored minutes are a fixed range (v1, own plans, a
   * range the user changed).
   */
  readonly growth?: { readonly budget_min: number } | null;
}

/** A run already planned in the window (e.g. "heute Zone 2"); it stays. */
export interface FixedRunInput {
  readonly workout_id: string;
  readonly date: string;
  readonly run_type: RunType;
  /** Planned minutes; null = the standard length of the run type. */
  readonly minutes: number | null;
}

export interface ScheduleRunWeekInput extends WeekContextInput {
  readonly sessions: readonly WeekSessionInput[];
  readonly history: readonly AdaptationRun[];
  readonly strength_days?: readonly StrengthDay[];
  readonly fixed_runs?: readonly FixedRunInput[];
  readonly paces?: TempoZones | null;
  readonly hr_zones?: HrZones | null;
  /**
   * Answer to "Schmerz am Tag danach?" after run-walk units (W6-09). Volatile:
   * given by the user in the call, never stored; absent = no step up.
   */
  readonly pain_next_day?: boolean | null;
}

export interface ScheduledRun {
  readonly date: string;
  readonly session_id: string;
  readonly session_name: string;
  /** Run type as planned (may differ from the session's after a conversion). */
  readonly run_type: RunType;
  readonly session_run_type: RunType;
  readonly level: number;
  readonly environment: RunEnvironment;
  /** Planned minutes; for a run without a target duration the reserved time. */
  readonly minutes: number;
  /** True when `minutes` is a reserve because the run has no duration (free run). */
  readonly minutes_reserved: boolean;
  readonly intense_minutes: number | null;
  readonly plan: Extract<RunPlan, { ok: true }>;
}

export interface ScheduledDay {
  readonly date: string;
  readonly weekday: number;
  readonly runs: readonly ScheduledRun[];
  readonly fixed: readonly FixedRunInput[];
  readonly strength: { readonly heavy_legs: boolean | null } | null;
}

export interface RunWeekSchedule {
  readonly rules_version: string;
  readonly context: WeekContext;
  readonly days: readonly ScheduledDay[];
  readonly runs: readonly ScheduledRun[];
  readonly dropped: readonly {
    readonly session_id: string;
    readonly reason: string;
  }[];
  readonly notes: readonly WeekNote[];
  readonly check: WeekCheck;
}

/* ------------------------------------------------------------- items */

/** Shares of the repetitions a hard run may come down to for the easy share. */
const FEWER_REPS_SHARES = [0.75, TAPER_HARD_REPS_SHARE];

const CONTINUOUS: readonly RunType[] = [
  "recovery",
  "base",
  "long",
  "progression",
  "free",
];

interface Item {
  readonly session: WeekSessionInput;
  type: RunType;
  level: number;
  minutes: number | null;
  environment: RunEnvironment;
  date: string | null;
  plan: Extract<RunPlan, { ok: true }> | null;
  /** Longest the run may be this week from its stored minutes; absent = no range. */
  upper?: number;
  /** Longest at all this week (first run after a race, days right before one); absent = no such limit. */
  most?: number;
  /** Same intensity with this share of the repetitions (taper, deload week). */
  workShare?: number;
  /** Run-walk is done (R-F96-06): an easy run without walking breaks. */
  readonly continuous?: boolean;
  /** Level before this week, and whether the adaptation raised it now. */
  readonly before: number;
  readonly raised: boolean;
}

const spanOf = (type: RunType, exp: WeekContext["experience"]) =>
  CONTINUOUS.includes(type)
    ? CONTINUOUS_MINUTES[type as keyof typeof CONTINUOUS_MINUTES].span[exp]
    : null;

/**
 * Upper end of a continuous run's stored minutes in this week (tester round 2,
 * 09.12.2026). Planner v2 stores the start of each run (e.g. a long run of
 * 45–45); without growth the week would cut every higher level back to it, so
 * runs only got longer with a rebuild. With `growth` each level the adaptation
 * granted (two well done runs of the type, a long run with a decoupling of at
 * most 5 %) adds the type's step (long run 10, easy and progression runs 5
 * minutes) on top of the start, never beyond:
 * - the slot's time budget (the user's long run limit or `session_minutes`),
 * - the largest duration of the run type for the experience,
 * - the longest run of the last four weeks plus 15 minutes, and for the long
 *   run `long_cap_min` (that rule and the user's upper limit),
 * rounded down to 5 minutes. The weekly volume (+10 %) and the long run's
 * share stay with the week rules below. Unknown longest run, a beginner's
 * first four weeks and run types without a step keep the start.
 */
export function grownMinutesMax(input: {
  readonly run_type: RunType;
  readonly range: readonly [number, number];
  readonly level: number;
  readonly growth: { readonly budget_min: number } | null | undefined;
  readonly context: Pick<
    WeekContext,
    "experience" | "beginner_first_weeks" | "longest_4w_min" | "long_cap_min"
  >;
}): number {
  const start = input.range[1];
  const ctx = input.context;
  if (
    !input.growth ||
    !CONTINUOUS.includes(input.run_type) ||
    ctx.beginner_first_weeks ||
    ctx.longest_4w_min === null ||
    !(input.level > 0)
  )
    return start;
  const table =
    CONTINUOUS_MINUTES[input.run_type as keyof typeof CONTINUOUS_MINUTES];
  if (table.step <= 0) return start;
  const ceiling = Math.min(
    input.growth.budget_min,
    table.span[ctx.experience].max,
    ctx.longest_4w_min + LONG_GROWTH_MAX_MIN,
    input.run_type === "long" ? ctx.long_cap_min : Number.POSITIVE_INFINITY,
  );
  const grown = start + Math.floor(input.level) * table.step;
  return Math.max(start, floor5(Math.min(grown, ceiling)));
}

/* ---------------------------------------------------------- planner */

/**
 * Minutes of the plan's own week as it starts: every session at its standard
 * length inside its stored minutes, as the plan card shows it. The first week
 * takes this volume when nobody named a weekly one, so card and week agree.
 * Null when a session has no stored minutes (own or imported plans).
 */
export function planStartMinutes(
  sessions: readonly {
    readonly run_type: RunType;
    readonly template: RunSessionTemplate;
  }[],
  experience: WeekContext["experience"],
): number | null {
  let total = 0;
  for (const { run_type, template } of sessions) {
    if (!template.minutes) return null;
    const plan = buildRunPrescription({
      run_type,
      environment: "outdoor",
      experience,
      level: 0,
    });
    const usual = plan.ok ? plan.summary.total_s : null;
    if (usual == null) return null;
    const [min, max] = template.minutes;
    total += CONTINUOUS.includes(run_type)
      ? Math.min(max, Math.max(min, usual / 60))
      : usual / 60;
  }
  return sessions.length ? Math.ceil(total) : null;
}

export function scheduleRunWeek(input: ScheduleRunWeekInput): RunWeekSchedule {
  const today = day(input.today);
  const context = weekContext({
    ...input,
    has_strength: input.has_strength ?? (input.strength_days ?? []).length > 0,
    plan_runs:
      input.plan_runs ??
      input.sessions.map((s) => ({
        run_type: s.run_type,
        level: s.level ?? s.template.level,
      })),
  });
  const exp = context.length_experience;
  /** Run-walk keeps its rhythm in a deload week, the other runs get shorter. */
  const expOf = (type: RunType) =>
    type === "run_walk" ? context.walk_experience : exp;
  /** The first runs without walking breaks have a beginner's lengths. */
  const lengthsOf = (item: Item) =>
    item.continuous || item.most !== undefined ? "beginner" : expOf(item.type);
  const strength = input.strength_days ?? [];
  const notes: WeekNote[] = [...context.notes];
  const dropped: { session_id: string; reason: string }[] = [];
  const window = context.window;
  const inWindow = new Set(window);

  /* fixed runs and occupied days */
  const fixed = (input.fixed_runs ?? []).filter((run) =>
    inWindow.has(day(run.date)),
  );
  const fixedPlan: WeekPlanRun[] = fixed.map((run) => {
    const standard = buildRunPrescription({
      run_type: run.run_type,
      environment: "outdoor",
      experience: exp,
      minutes: run.minutes,
    });
    const minutes =
      run.minutes ??
      (standard.ok && standard.summary.total_s !== null
        ? standard.summary.total_s / 60
        : null);
    return {
      date: run.date,
      run_type: run.run_type,
      minutes,
      intense_minutes: standard.ok
        ? intenseMinutes({
            ...standard.summary,
            total_s: minutes === null ? null : minutes * 60,
          })
        : null,
      session_id: null,
      fixed: true,
    };
  });
  const history = input.history.filter((run) => run.status === "completed");
  const occupied = new Set<string>([
    ...fixed.map((run) => run.date),
    ...history
      .filter((run) => run.workout_date_local === today)
      .map(() => today),
  ]);
  if (context.race_date !== null && inWindow.has(context.race_date)) {
    occupied.add(context.race_date);
    notes.push({
      code: "race_day",
      date: context.race_date,
      text: `${dayLabel(context.race_date)}: Wettkampftag. Arnold plant an diesem Tag nichts anderes und am Vortag keine harte Einheit.`,
    });
  }
  // The day after a race is free of running (F103), as in the planner's week.
  for (const r of context.recoveries) occupied.add(addDays(r.date, 1));
  const freeDays = window.filter((date) => !occupied.has(date));
  for (const run of fixed)
    notes.push({
      code: "fixed_run",
      date: run.date,
      text: `${dayLabel(run.date)}: ${RUN_TYPE_NAMES[run.run_type]} ist schon geplant und zählt in dieser Woche mit.`,
    });

  /* sessions to plan */
  // The race is one of the week's runs: the long run makes room for it first,
  // then an easy run, the short hard one stays (F47).
  const raceInWeek =
    context.race_date !== null && inWindow.has(context.race_date);
  const capacity = Math.max(
    0,
    Math.min(
      input.profile.runs_per_week - fixed.length - Number(raceInWeek),
      freeDays.length,
    ),
  );
  const stays = (s: WeekSessionInput) =>
    s.run_type === "long" ? 2 : isHardRun(s.run_type) ? 0 : 1;
  const sessions = [...input.sessions].sort(
    (a, b) =>
      (raceInWeek ? stays(a) - stays(b) : 0) ||
      a.session_order - b.session_order,
  );
  const drop = (session: WeekSessionInput, reason: string) => {
    dropped.push({ session_id: session.session_id, reason });
    notes.push({
      code: "session_dropped",
      session_id: session.session_id,
      text: `${session.session_name}: ${reason}`,
    });
  };
  for (const session of sessions.slice(capacity))
    drop(
      session,
      raceInWeek
        ? "Der Wettkampf ist in diesen sieben Tagen einer deiner Läufe, deshalb fällt diese Einheit weg."
        : "In den sieben Tagen ist kein Platz mehr (Läufe pro Woche laut Profil oder freie Tage).",
    );

  const items: Item[] = sessions.slice(0, capacity).map((session) => {
    let environment =
      session.template.environment ?? input.profile.preferred_environment;
    if (session.run_type === "hills" && environment === "track") {
      environment = "outdoor";
      notes.push({
        code: "environment_changed",
        session_id: session.session_id,
        text: `${session.session_name}: Bergläufe brauchen eine Steigung, deshalb draußen statt auf der Bahn.`,
      });
    }
    const decision = adaptRunLevel({
      run_type: session.run_type,
      level: session.level ?? session.template.level,
      experience: expOf(session.run_type),
      environment,
      has_paces: (input.paces ?? null) !== null,
      pain_next_day: input.pain_next_day ?? null,
      zone_source: input.hr_zones?.source,
      history,
    });
    const continuousAlready =
      decision.runs_continuously &&
      firstContinuousMinutes(history, today) !== FIRST_CONTINUOUS_RUN_MIN[1];
    // A deload week keeps the run-walk level and takes repetitions away; the
    // step up comes with the week after.
    const wait =
      context.deload &&
      session.run_type === "run_walk" &&
      (decision.decision === "next" ||
        decision.ask_pain_next_day ||
        (decision.runs_continuously && !continuousAlready));
    if (wait)
      notes.push({
        code: "adaptation",
        session_id: session.session_id,
        text: `${session.session_name}: In der Entlastungswoche bleibt deine Stufe gleich, nur mit weniger Wiederholungen.`,
      });
    else if (
      decision.decision !== "hold" ||
      decision.ask_pain_next_day ||
      decision.runs_continuously ||
      decision.easy_too_hard ||
      decision.decoupling_percent !== null
    )
      notes.push({
        code: decision.easy_too_hard ? "slow_down" : "adaptation",
        session_id: session.session_id,
        text: `${session.session_name}: ${decision.reasons.join(" ")}`,
      });
    // After more than eight weeks off, run-walk again first.
    if (decision.runs_continuously && !wait && context.reentry !== "restart") {
      const minutes = firstContinuousMinutes(history, today);
      return {
        session,
        type: "base",
        level: 0,
        before: decision.previous_level,
        raised: false,
        minutes,
        ...(minutes !== null ? { most: minutes } : {}),
        continuous: true,
        environment,
        date: null,
        plan: null,
      };
    }
    return {
      session,
      type: session.run_type,
      level: wait ? decision.previous_level : decision.level,
      before: decision.previous_level,
      raised: !wait && decision.decision === "next",
      minutes: null,
      environment,
      date: null,
      plan: null,
    };
  });

  /*
   * Kevin 22./23.12.2026: how many runs there are is the user's decision, and
   * after little running a week holds usual easy runs, not runs of a few
   * minutes and none fewer. When even that many shortest easy runs are above
   * the week's volume, interval and long runs are easy runs of usual length
   * and the volume cap no longer cuts. A deload week shortens step by step
   * below, and the taper keeps its own rules.
   */
  // The shortest easy run of this week: shorter while coming back.
  const shortest =
    context.short_run_minutes ?? CONTINUOUS_MINUTES.base.span[exp].min;
  const fixedTotal = fixedPlan.reduce(
    (sum, run) => sum + (run.minutes ?? 0),
    0,
  );
  const little =
    context.phase !== "taper" &&
    !context.deload &&
    items.length > 0 &&
    fixedTotal + items.length * shortest > context.volume.minutes;
  if (little) {
    for (const item of items) {
      if (isHardRun(item.type) || item.type === "long") {
        for (let i = notes.length - 1; i >= 0; i--)
          if (notes[i].session_id === item.session.session_id)
            notes.splice(i, 1);
        notes.push({
          code: "session_converted",
          session_id: item.session.session_id,
          text: `${item.session.session_name}: diese Woche ein lockerer Lauf.`,
        });
        item.type = "base";
        item.level = 0;
      }
      // The shortest easy run (run-walk has its own steps).
      if (item.type !== "run_walk")
        item.minutes = item.continuous
          ? CONTINUOUS_MINUTES.base.span.beginner.min
          : item.type === "recovery"
            ? CONTINUOUS_MINUTES.recovery.span[exp].min
            : shortest;
    }
  }

  /* too many hard sessions for this week: easy instead */
  const fixedHard = fixedPlan.filter((run) => isHardRun(run.run_type)).length;
  /** The note of a level the run does not have this week after all. */
  const dropRaise = (item: Item) => {
    if (!item.raised) return;
    for (let i = notes.length - 1; i >= 0; i--)
      if (
        notes[i]!.code === "adaptation" &&
        notes[i]!.session_id === item.session.session_id
      )
        notes.splice(i, 1);
  };
  const convert = (item: Item, why: string) => {
    const to: RunType = context.beginner_first_weeks ? "strides" : "base";
    dropRaise(item);
    notes.push({
      code: "session_converted",
      session_id: item.session.session_id,
      text: `${item.session.session_name}: diese Woche ${RUN_TYPE_NAMES[to]} statt ${RUN_TYPE_NAMES[item.type]}. ${why}`,
    });
    item.type = to;
    item.level = 0;
    item.minutes = null;
  };
  let allowedHard = Math.max(0, context.max_hard - fixedHard);
  for (const item of items)
    if (isHardRun(item.type)) {
      if (allowedHard > 0) allowedHard -= 1;
      else
        convert(
          item,
          context.max_hard_reasons.join(" ") ||
            `Höchstens ${context.max_hard} harte Einheiten pro Woche.`,
        );
    }

  /* the taper (F47): one hard run with half the repetitions, no long run at the end */
  if (context.phase === "taper")
    for (const item of items) {
      if (isHardRun(item.type)) {
        item.workShare = TAPER_HARD_REPS_SHARE;
        notes.push({
          code: "session_shortened",
          session_id: item.session.session_id,
          text: `${item.session.session_name}: so schnell wie sonst, aber nur etwa die Hälfte des schnellen Teils.`,
        });
      }
    }
  const BEFORE_RACE =
    "So kurz vor dem Wettkampf bringt ein langer Lauf nichts mehr und kostet Erholung.";
  const longLocked = (date: string) => longTooLate(context, date);
  for (const item of items) {
    if (item.type !== "long") continue;
    const weekday =
      input.profile.long_run_weekday ?? item.session.preferred_weekday;
    const usualDays = freeDays.filter((d) => weekdayOf(d) === weekday);
    if (
      usualDays.length
        ? usualDays.every(longLocked)
        : freeDays.every(longLocked)
    )
      convert(item, BEFORE_RACE);
  }

  /* placement */
  const AFTER_RACE = "Nach dem Wettkampf erholst du dich erst.";
  // A hard run whose usual day falls into the recovery waits for its next
  // week, else it would sit two days before that week's one.
  for (const item of items) {
    const usual = window.filter(
      (d) => weekdayOf(d) === item.session.preferred_weekday,
    );
    if (
      isHardRun(item.type) &&
      usual.length > 0 &&
      usual.every((d) => inRecovery(context.recoveries, d))
    )
      convert(item, AFTER_RACE);
  }
  const recovering = (dates: readonly string[]) =>
    dates.some((date) => inRecovery(context.recoveries, date));
  for (;;) {
    if (place(items, freeDays, context, input, history, fixedPlan, strength))
      break;
    const hard = [...items].reverse().find((item) => isHardRun(item.type));
    const long = items.find((item) => item.type === "long");
    if (long && freeDays.some(longLocked)) convert(long, BEFORE_RACE);
    else if (hard)
      convert(
        hard,
        recovering(freeDays)
          ? AFTER_RACE
          : "Kein Tag erfüllt die Abstandsregeln (48 Stunden zwischen harten Einheiten, nicht nach dem langen Lauf oder einem schweren Beintag).",
      );
    else if (long && recovering(freeDays)) convert(long, AFTER_RACE);
    else {
      const last = items.pop()!;
      drop(last.session, "Kein passender Tag frei.");
    }
  }

  /* the first run after a race: easy and short (F103) */
  for (const race of context.recoveries) {
    const after = (date: string) => compareDate(date, race.date) > 0;
    const first = items
      .filter((item) => after(item.date!))
      .sort((a, b) => compareDate(a.date!, b.date!))[0];
    const earlier = [
      ...history.map((run) => run.workout_date_local),
      ...fixed.map((run) => run.date),
    ].some((date) => after(date) && compareDate(date, first?.date ?? date) < 0);
    if (!first || earlier) continue;
    if (!["base", "recovery", "run_walk"].includes(first.type))
      convert(first, AFTER_RACE);
    first.most = POST_RACE_FIRST_RUN_MAX_MIN;
  }

  /* the last two days before a race: short and easy (F47, F103) */
  for (const item of items) {
    const most = raceEveMinutes(context.race_date, item.date!);
    if (most === null) continue;
    if (!["base", "recovery", "run_walk"].includes(item.type))
      convert(item, "Kurz vor dem Wettkampf nur noch locker.");
    item.most = Math.min(item.most ?? most, most);
  }

  /* minutes: volume, long run, 80/20 */
  const build = (item: Item) => {
    buildPlain(item);
    const long = () => (item.plan?.summary.total_s ?? 0) > item.most! * 60;
    if (item.most === undefined || !long()) return;
    // Whole repetitions can end a little over the wanted minutes.
    for (let minutes = item.most; minutes > item.most - 5; minutes--) {
      item.minutes = minutes;
      buildPlain(item);
      if (!long()) return;
    }
  };
  const buildPlain = (item: Item) => {
    const planOf = (environment: RunEnvironment) =>
      buildRunPrescription({
        run_type: item.type,
        environment,
        experience: lengthsOf(item),
        experience_known:
          lengthsOf(item) === context.experience &&
          input.profile.running_experience_months !== null,
        level: item.level,
        minutes: item.minutes,
        work_share: item.workShare ?? null,
        paces: input.paces ?? null,
        hr_zones: input.hr_zones ?? null,
      });
    const plan = planOf(item.environment);
    item.plan = plan.ok ? plan : null;
    if (!plan.ok) {
      const outdoor = planOf("outdoor");
      if (outdoor.ok) {
        item.environment = "outdoor";
        item.plan = outdoor;
      }
    }
  };
  // An easy run stays an easy run: it never grows beyond the long one, and in
  // the week after a race not beyond its usual length.
  const longStart = items
    .filter((item) => item.type === "long")
    .map((item) => {
      build(item);
      const range = item.session.template.minutes;
      const total = (item.plan?.summary.total_s ?? 0) / 60;
      const upper = range
        ? grownMinutesMax({
            run_type: "long",
            range,
            level: item.level,
            growth: item.session.growth,
            context,
          })
        : total;
      return Math.min(upper, context.long_cap_min);
    })[0];
  const easyCap = (item: Item) =>
    item.type !== "base" || !item.session.growth
      ? Number.POSITIVE_INFINITY
      : Math.max(
          item.session.template.minutes?.[1] ?? 0,
          Math.min(
            longStart ?? Number.POSITIVE_INFINITY,
            context.after_race
              ? CONTINUOUS_MINUTES.base.span[exp].def
              : Number.POSITIVE_INFINITY,
          ),
        );
  for (const item of items) {
    const range = item.session.template.minutes;
    if (
      !little &&
      range &&
      CONTINUOUS.includes(item.type) &&
      item.type === item.session.run_type
    ) {
      build(item);
      const total = (item.plan?.summary.total_s ?? 0) / 60;
      const upper = Math.min(
        grownMinutesMax({
          run_type: item.type,
          range,
          level: item.level,
          growth: item.session.growth,
          context,
        }),
        item.most ?? Number.POSITIVE_INFINITY,
        easyCap(item),
      );
      item.upper = upper;
      if (total > upper) item.minutes = upper;
      else if (total < range[0]) item.minutes = Math.min(range[0], upper);
    }
  }
  // A run without a duration (a free run without a target) is unknown, not 0
  // minutes: the week reserves the base run default for it.
  const reserve = CONTINUOUS_MINUTES.base.span[exp].def;
  const minutesOf = (item: Item) => {
    if (item.plan === null) return 0;
    const seconds = item.plan.summary.total_s;
    return seconds === null ? reserve : seconds / 60;
  };
  const fixedMinutes = fixedPlan.reduce(
    (sum, run) => sum + (run.minutes ?? 0),
    0,
  );
  const fixedIntense = fixedPlan.reduce(
    (sum, run) => sum + (run.intense_minutes ?? 0),
    0,
  );
  /**
   * Shortest a run-walk unit gets, its level kept: the length the units start
   * with in a new plan or where the user ran as much lately (a missed run
   * takes nothing away), else and in a deload week or taper the fewest
   * repetitions.
   */
  const walkExp = context.walk_experience;
  const usedTo = Math.max(
    ...[0, 7, 14, 21].map(
      (ago) =>
        minutesBetween(
          history,
          addDays(today, -ago - 7),
          addDays(today, -ago - 1),
        ).minutes,
    ),
  );
  const startFits =
    context.reentry === "new" ||
    fixedMinutes + items.length * runWalkStartMinutes(walkExp) <= usedTo;
  const leastRepeats = (item: Item) => {
    const least = runWalkShortestMinutes(walkExp, item.level);
    return context.deload || context.phase === "taper" || !startFits
      ? least
      : Math.max(
          least,
          Math.min(
            runWalkStartMinutes(walkExp),
            item.session.template.minutes?.[0] ?? Number.POSITIVE_INFINITY,
          ),
        );
  };
  /** Its minutes with one repetition less; null at the shortest. */
  const fewerRepeats = (item: Item): number | null => {
    const from = minutesOf(item);
    const least = leastRepeats(item);
    const probe: Item = { ...item };
    for (let m = Math.ceil(from) - 1; m >= Math.floor(least); m--) {
      probe.minutes = m;
      build(probe);
      const minutes = minutesOf(probe);
      if (minutes < least - 1e-6) return null;
      if (minutes < from - 1e-6) return minutes;
    }
    return null;
  };
  const removeItem = (item: Item, reason: string) => {
    items.splice(items.indexOf(item), 1);
    drop(item.session, reason);
  };

  /* Easy runs that are longer than their own length, for the week's volume. */
  const filled = new Set<Item>();
  const totalMinutes = () =>
    fixedMinutes + items.reduce((sum, item) => sum + minutesOf(item), 0);
  /** One minute more for an easy run, never beyond `most` or `room`. */
  const lengthen = (item: Item, most: number, room: number) => {
    const before = { minutes: item.minutes, plan: item.plan };
    const from = minutesOf(item);
    item.minutes = Math.floor(from + 1e-6) + 1;
    build(item);
    const gained = minutesOf(item) - from;
    if (
      (item.most === undefined || minutesOf(item) <= item.most + 1e-6) &&
      gained > 1e-6 &&
      gained <= room + 1e-6 &&
      minutesOf(item) <= most + 1e-6
    ) {
      filled.add(item);
      return true;
    }
    Object.assign(item, before);
    return false;
  };
  /** The longest an easy run may get: its span and the user's time for it. */
  const easyMost = (item: Item) =>
    Math.min(
      CONTINUOUS_MINUTES.base.span[exp].max,
      item.session.growth?.budget_min ?? Number.POSITIVE_INFINITY,
    );
  /** `need` minutes more for these runs, the shortest first; all or nothing. */
  const lengthenBy = (runs: readonly Item[], need: number) => {
    const before = runs.map((item) => ({
      item,
      minutes: item.minutes,
      plan: item.plan,
    }));
    let open = need;
    while (open > 0) {
      const next = [...runs]
        .sort((a, b) => minutesOf(a) - minutesOf(b))
        .find((item) => lengthen(item, easyMost(item), 1));
      if (!next) break;
      open -= 1;
    }
    if (open <= 0) return true;
    for (const { item, ...was } of before) {
      Object.assign(item, was);
      filled.delete(item);
    }
    return false;
  };

  // Little running: the other runs are at their shortest length already,
  // run-walk units give repetitions until the volume fits.
  if (little) {
    items.forEach(build);
    for (;;) {
      if (totalMinutes() <= context.volume.minutes + 1e-6) break;
      const longest = items
        .filter((i) => i.type === "run_walk" && fewerRepeats(i) !== null)
        .sort((a, b) => minutesOf(b) - minutesOf(a))[0];
      if (!longest) break;
      longest.minutes = fewerRepeats(longest);
      build(longest);
    }
  }
  // Little running: the runs are already at their usual shortest length.
  let keepsRuns = little;
  const shortestOf = (item: Item) =>
    item.continuous || item.most !== undefined
      ? CONTINUOUS_MINUTES.base.span.beginner.min
      : shortest;
  /** An easier week (deload, taper) takes length away, the intensity last. */
  const eased = context.deload || context.phase === "taper";
  for (let guard = 0; guard < 1000; guard++) {
    items.forEach(build);
    for (const item of [...items])
      if (!item.plan)
        removeItem(
          item,
          "Für diese Laufart gibt es hier keine gültige Vorgabe.",
        );
    const total =
      fixedMinutes + items.reduce((sum, item) => sum + minutesOf(item), 0);
    const longs = items.filter((item) => item.type === "long");
    const others =
      total - longs.reduce((sum, item) => sum + minutesOf(item), 0);
    const longSpan = CONTINUOUS_MINUTES.long.span[exp];
    const baseSpan = {
      ...CONTINUOUS_MINUTES.base.span[exp],
      min: shortest,
    };
    // Shortest duration of a run type when the week is capped: the minimum of
    // its span; for the tempo run warm-up and cool-down plus the shortest
    // tempo part. Free runs (no duration) and structured sessions (their
    // minimum is level 0, see `levelOf`) have no minutes to cut.
    const minimumOf = (item: Item): number | null => {
      if (item.type === "free") return null;
      if (item.type === "tempo")
        return (WARMUP_S[exp] + COOLDOWN_S) / 60 + TEMPO_MINUTES[exp].min;
      if (item.type === "base") return shortestOf(item);
      return spanOf(item.type, exp)?.min ?? null;
    };
    const slackOf = (item: Item) => {
      if (item.type === "run_walk")
        return fewerRepeats(item) === null
          ? 0
          : minutesOf(item) - leastRepeats(item);
      const minimum = minimumOf(item);
      return minimum === null ? 0 : Math.max(0, minutesOf(item) - minimum);
    };
    // Level as built (the prescription caps it at the run type's ceiling);
    // continuous runs are shortened by minutes, not by level.
    const levelOf = (item: Item) =>
      spanOf(item.type, exp) !== null ||
      item.type === "tempo" ||
      item.type === "run_walk"
        ? 0
        : item.plan!.summary.level;
    const shortenLong = (item: Item, limit: number, why: string) => {
      const minutes = floor5(limit);
      if (minutes >= longSpan.min) {
        item.minutes = minutes;
        notes.push({
          code: "session_shortened",
          session_id: item.session.session_id,
          text: `${item.session.session_name}: ${minutes} Minuten. ${why}`,
        });
      } else {
        notes.push({
          code: "session_converted",
          session_id: item.session.session_id,
          text: `${item.session.session_name}: diese Woche ein Grundlagenlauf statt des langen Laufs. ${why}`,
        });
        item.type = "base";
        item.level = 0;
        item.minutes = Math.max(baseSpan.min, Math.min(baseSpan.max, minutes));
      }
    };

    // (a) long run growth
    const tooLong = longs.find(
      (item) => minutesOf(item) > context.long_cap_min + 1e-6,
    );
    if (tooLong) {
      shortenLong(
        tooLong,
        context.long_cap_min,
        context.long_cap_by_user
          ? `Deine Obergrenze für den langen Lauf sind ${context.long_cap_min} Minuten.`
          : "Höchstens 15 Minuten länger als der längste Lauf der letzten vier Wochen.",
      );
      continue;
    }
    // (b) long run share: the limit depends on the number of runs of the
    // week (planned ones plus fixed ones), see `longShareMax`
    const shareMax = longShareMax(
      items.length + fixedPlan.length,
      context.experience,
    );
    const tooBig = longs.find(
      (item) => minutesOf(item) > shareMax * total + 1e-6,
    );
    // Planner v2 (as its template does, F48): first lengthen the easy runs
    // within their minutes and the week's volume, only then shorten the long
    // run — else a plan's long run would turn into an easy run most weeks.
    if (tooBig) {
      let need = Math.ceil(
        (minutesOf(tooBig) * (1 - shareMax)) / shareMax - others - 1e-6,
      );
      let room = Math.floor(context.volume.minutes - total + 1e-6);
      let raised = false;
      for (const item of items) {
        if (need <= 0 || room <= 0) break;
        if (
          item.type !== "base" ||
          item.session.run_type !== "base" ||
          !item.session.growth ||
          item.upper === undefined
        )
          continue;
        const add = Math.floor(
          Math.min(need, room, item.upper - minutesOf(item)),
        );
        if (add <= 0) continue;
        item.minutes = minutesOf(item) + add;
        need -= add;
        room -= add;
        raised = true;
      }
      if (raised) continue;
    }
    // The long run comes back as soon as it fits: where shortening it would
    // turn it into an easy run, the easy runs get longer within the volume.
    if (
      tooBig &&
      context.phase !== "taper" &&
      !context.deload &&
      context.long_cap_min >= longSpan.min &&
      floor5((shareMax / (1 - shareMax)) * others) < longSpan.min
    ) {
      const need = Math.ceil(
        (longSpan.min * (1 - shareMax)) / shareMax - others - 1e-6,
      );
      const room = Math.floor(
        context.volume.minutes -
          total +
          minutesOf(tooBig) -
          longSpan.min +
          1e-6,
      );
      if (
        need <= room &&
        lengthenBy(
          items.filter((item) => item.type === "base"),
          need,
        )
      )
        continue;
    }
    if (tooBig) {
      shortenLong(
        tooBig,
        (shareMax / (1 - shareMax)) * others,
        `Der lange Lauf ist höchstens ${Math.round(shareMax * 100)} % der Wochenlaufzeit (bei ${items.length + fixedPlan.length} Läufen).`,
      );
      continue;
    }
    // (c) volume (RUN-013): first shorten the sessions towards the minimum
    // of their run type — hard ones first — and keep the frequency; only when
    // every session is at its minimum, a session goes, a hard one first.
    const over = total - context.volume.minutes;
    if (over > 1e-6 && !keepsRuns) {
      // The long run comes down to its share of the week that fits first:
      // else the easy runs shrink for it and the share cuts it all the same.
      const longMost = floor5(shareMax * context.volume.minutes);
      const overShare = longs.find((item) => minutesOf(item) > longMost + 1e-6);
      if (overShare && longMost >= longSpan.min) {
        overShare.minutes = longMost;
        continue;
      }
      // Then easy runs back to their usual length before a hard run loses a
      // step: otherwise the hard runs of a plan would never get further.
      const grown = items
        .filter(
          (item) =>
            item.type === "base" &&
            item.session.run_type === "base" &&
            item.session.growth &&
            minutesOf(item) > (item.session.template.minutes?.[1] ?? 0) + 1e-6,
        )
        .sort((a, b) => minutesOf(b) - minutesOf(a))[0];
      if (grown && items.some((i) => isHardRun(i.type) && levelOf(i) > 0)) {
        grown.minutes = Math.max(
          grown.session.template.minutes![1],
          minutesOf(grown) - Math.ceil(over / 5) * 5,
        );
        continue;
      }
      const byPriority = [...items].sort(
        (a, b) =>
          (Number(isHardRun(b.type)) - Number(isHardRun(a.type))) *
            (eased ? -1 : 1) ||
          // The long run is the last one to lose minutes.
          Number(a.type === "long") - Number(b.type === "long") ||
          slackOf(b) - slackOf(a),
      );
      // (c1/c2) the first session in this order that can still get shorter:
      // minutes down to the minimum (continuous runs, tempo run) or, for the
      // structured sessions, one level lower (level 0 is their minimum)
      const shrinkable = byPriority.find(
        (item) => slackOf(item) > 0 || levelOf(item) > 0,
      );
      if (shrinkable) {
        if (shrinkable.type === "run_walk")
          shrinkable.minutes = fewerRepeats(shrinkable);
        else if (slackOf(shrinkable) > 0) {
          const cut = Math.min(slackOf(shrinkable), Math.ceil(over / 5) * 5);
          shrinkable.minutes = minutesOf(shrinkable) - cut;
        } else {
          shrinkable.level = levelOf(shrinkable) - 1;
          notes.push({
            code: "level_lowered",
            session_id: shrinkable.session.session_id,
            text: `${shrinkable.session.session_name}: eine Stufe leichter, damit der Wochenumfang passt.`,
          });
        }
        continue;
      }
      // An easier week keeps the intensity: half the repetitions first.
      const halved = eased
        ? [...items]
            .reverse()
            .find(
              (item) => isHardRun(item.type) && item.workShare === undefined,
            )
        : undefined;
      if (halved) {
        halved.workShare = TAPER_HARD_REPS_SHARE;
        notes.push({
          code: "session_shortened",
          session_id: halved.session.session_id,
          text: `${halved.session.session_name}: so schnell wie sonst, aber nur etwa die Hälfte des schnellen Teils.`,
        });
        continue;
      }
      // (c3) a long run becomes an easy run before a session is dropped
      const longRun = items.find((item) => item.type === "long");
      if (longRun) {
        notes.push({
          code: "session_converted",
          session_id: longRun.session.session_id,
          text: `${longRun.session.session_name}: diese Woche ein Grundlagenlauf statt des langen Laufs, die Woche hat weniger Umfang.`,
        });
        longRun.type = "base";
        longRun.level = 0;
        longRun.minutes = baseSpan.min;
        continue;
      }
      // (c4) everything is at its minimum. The user's number of runs stays
      // (owner, 22.12.2026): hard runs turn easy, nothing falls away. The
      // taper keeps its one short hard run (F47).
      if (items.length > 0) {
        const victim =
          [...items].reverse().find((item) => isHardRun(item.type)) ??
          [...items]
            .reverse()
            .find((item) => (intenseMinutes(item.plan!.summary) ?? 0) > 0) ??
          items[items.length - 1]!;
        if (
          context.phase !== "taper" &&
          (isHardRun(victim.type) ||
            (intenseMinutes(victim.plan!.summary) ?? 0) > 0)
        ) {
          notes.push({
            code: "session_converted",
            session_id: victim.session.session_id,
            text: `${victim.session.session_name}: diese Woche ein lockerer Lauf.`,
          });
          victim.type = "base";
          victim.level = 0;
          victim.minutes = shortest;
        } else {
          // Strides have no span of their own: down to the shortest easy
          // run before the week counts as smallest.
          const strides = items.find(
            (item) =>
              item.type === "strides" &&
              (item.minutes === null || item.minutes > shortest),
          );
          if (strides) strides.minutes = shortest;
          else keepsRuns = true;
        }
        continue;
      }
    }
    // (d) 80/20
    const intense =
      fixedIntense +
      items.reduce(
        (sum, item) => sum + (intenseMinutes(item.plan!.summary) ?? 0),
        0,
      );
    const rated =
      fixedMinutes +
      items
        .filter((item) => item.type !== "free")
        .reduce((sum, item) => sum + minutesOf(item), 0);
    if (intense > (1 - EASY_SHARE_MIN) * rated + 1e-6) {
      const quality = items.filter(
        (item) => (intenseMinutes(item.plan!.summary) ?? 0) > 0,
      );
      const leveled = quality
        .filter((item) => item.level > 0)
        .sort((a, b) => b.level - a.level)[0];
      if (leveled) {
        leveled.level -= 1;
        notes.push({
          code: "level_lowered",
          session_id: leveled.session.session_id,
          text: `${leveled.session.session_name}: eine Stufe leichter, damit mindestens ${Math.round(EASY_SHARE_MIN * 100)} % der Laufzeit locker bleiben.`,
        });
        continue;
      }
      const last = quality[quality.length - 1];
      // Fewer repetitions before the session is lost for the week.
      const fewer = FEWER_REPS_SHARES.find(
        (share) => share < (last?.workShare ?? 1) - 1e-6,
      );
      if (last && fewer !== undefined && isHardRun(last.type)) {
        if (last.workShare === undefined)
          notes.push({
            code: "session_shortened",
            session_id: last.session.session_id,
            text: `${last.session.session_name}: diese Woche mit weniger Wiederholungen, damit mindestens ${Math.round(EASY_SHARE_MIN * 100)} % der Laufzeit locker bleiben.`,
          });
        last.workShare = fewer;
        continue;
      }
      if (last) {
        const minutes = minutesOf(last);
        convert(
          last,
          `Mindestens ${Math.round(EASY_SHARE_MIN * 100)} % der Laufzeit sollen locker sein.`,
        );
        if (last.type === "base")
          last.minutes =
            keepsRuns ||
            // The volume goes to the run that waits to be the long one again.
            items.some(
              (item) =>
                item.type === "base" && item.session.run_type === "long",
            )
              ? baseSpan.min
              : Math.max(baseSpan.min, Math.min(baseSpan.max, floor5(minutes)));
        continue;
      }
    }
    break;
  }

  /*
   * Owner 23.12.2026: a plan's interval or long run that is an easy run for
   * now must come back. So the easy runs — the converted ones first — take
   * the week's volume up to its cap (10 % more a week) instead of staying at
   * their shortest length for good. They end at their usual standard length,
   * or at what the long run needs beside it. A deload week stays eased, the
   * taper keeps its own rules.
   */
  const waiting = items.some(
    (item) =>
      item.type !== item.session.run_type &&
      (isHardRun(item.session.run_type) ||
        item.session.run_type === "long" ||
        item.continuous),
  );
  if (
    waiting &&
    context.phase !== "taper" &&
    !context.deload &&
    !context.after_race
  ) {
    const easy = items.filter(
      (item) => item.type === "base" || item.type === "strides",
    );
    let usual: number = CONTINUOUS_MINUTES.base.span[exp].def;
    const long = items.find((item) => item.session.run_type === "long");
    if (long) {
      const share = longShareMax(
        items.length + fixedPlan.length,
        context.experience,
      );
      const beside = easy.filter((item) => item !== long);
      const need =
        (CONTINUOUS_MINUTES.long.span[exp].min * (1 - share)) / share -
        (totalMinutes() -
          [long, ...beside].reduce((sum, item) => sum + minutesOf(item), 0));
      if (beside.length)
        usual = Math.max(usual, Math.ceil(need / beside.length - 1e-6));
    }
    // The converted runs first, the shortest of them before the others.
    const stands = (item: Item) => Number(item.type === item.session.run_type);
    // The run that waits to be the long one again stays the longest: first it
    // grows to the shortest long run, as far as its share of the week allows.
    const waits = long && easy.includes(long) ? long : null;
    const growLong = () => {
      if (!waits) return;
      const share = longShareMax(
        items.length + fixedPlan.length,
        context.experience,
      );
      const target = Math.min(
        CONTINUOUS_MINUTES.long.span[exp].min,
        context.long_cap_min,
        easyMost(waits),
      );
      for (let guard = 0; guard < 1000; guard++) {
        const room = context.volume.minutes - totalMinutes();
        if (minutesOf(waits) + 1 > share * (totalMinutes() + 1)) break;
        if (!lengthen(waits, target, room)) break;
      }
    };
    growLong();
    for (let guard = 0; guard < 1000; guard++) {
      const room = context.volume.minutes - totalMinutes();
      const next = [...easy]
        .sort((a, b) => stands(a) - stands(b) || minutesOf(a) - minutesOf(b))
        .find((item) =>
          lengthen(
            item,
            item.continuous ? easyMost(item) : Math.min(usual, easyMost(item)),
            room,
          ),
        );
      if (!next) break;
    }
    // The longer others leave it a larger share.
    growLong();
  }
  if (filled.size)
    notes.push({
      code: "adaptation",
      text: "Deine lockeren Läufe sind etwas länger, damit dein Wochenumfang schrittweise wächst.",
    });

  // The user's runs all stay: say what that adds up to and why it is more
  // than the volume alone would give.
  if (items.length > 0) {
    const total = Math.round(
      fixedMinutes + items.reduce((sum, item) => sum + minutesOf(item), 0),
    );
    if (little || total > context.volume.minutes + 1e-6)
      keptNotes(context, {
        runs: items.length,
        fixed: fixedPlan.length,
        total,
        converted: items.some(
          (item) =>
            item.type !== item.session.run_type &&
            (isHardRun(item.session.run_type) ||
              item.session.run_type === "long"),
        ),
        notes,
      });
  }

  // A level the volume or the easy share took back at once: neither the step
  // up nor more than one note, and none when the level is that of last week.
  for (const item of items) {
    const own = (n: WeekNote) =>
      n.code === "level_lowered" && n.session_id === item.session.session_id;
    if (!notes.some(own)) continue;
    dropRaise(item);
    let keep =
      item.type !== item.session.run_type ||
      item.plan === null ||
      item.plan.summary.level < item.before;
    for (let i = notes.length - 1; i >= 0; i--) {
      if (!own(notes[i]!)) continue;
      if (!keep) notes.splice(i, 1);
      keep = false;
    }
  }

  // Runs longer than their stored start: say so, with the reason.
  for (const item of items) {
    const range = item.session.template.minutes;
    if (
      little ||
      filled.has(item) ||
      !range ||
      !item.session.growth ||
      item.type !== item.session.run_type ||
      item.plan === null
    )
      continue;
    const minutes = minutesOf(item);
    if (minutes > range[1] + 1e-6)
      notes.push({
        code: "adaptation",
        session_id: item.session.session_id,
        text: `${item.session.session_name}: ${Math.round(minutes)} statt ${range[1]} Minuten wie zum Planstart. Arnold verlängert die Läufe schrittweise, sobald sie gut klappen, in kleinen Schritten mit dem Wochenumfang.`,
      });
  }

  /* result */
  const runs: ScheduledRun[] = items
    .filter((item) => item.date !== null && item.plan !== null)
    .map((item) => ({
      date: item.date!,
      session_id: item.session.session_id,
      session_name: item.session.session_name,
      run_type: item.type,
      session_run_type: item.session.run_type,
      // A continuous run set by minutes keeps its adapted level (the
      // prescription reports 0 then): else the level written back would fall
      // to 0 every week and a run could only ever step up once.
      level:
        item.type === item.session.run_type && spanOf(item.type, exp) !== null
          ? item.level
          : item.continuous
            ? item.before
            : item.plan!.summary.level,
      environment: item.environment,
      minutes: minutesOf(item),
      minutes_reserved: item.plan!.summary.total_s === null,
      intense_minutes: intenseMinutes(item.plan!.summary),
      plan: item.plan!,
    }))
    .sort((a, b) => compareDate(a.date, b.date));
  const check = checkRunWeek(
    {
      ...input,
      runs: [
        ...fixedPlan,
        ...runs.map((run) =>
          weekPlanRun(
            run.date,
            { ...run.plan.summary, total_s: run.minutes * 60 },
            run.session_id,
          ),
        ),
      ],
      strength_days: strength,
    },
    context,
  );
  const days: ScheduledDay[] = window.map((date) => {
    const load = legLoadOn(strength, date);
    return {
      date,
      weekday: weekdayOf(date),
      runs: runs.filter((run) => run.date === date),
      fixed: fixed.filter((run) => run.date === date),
      strength: load.strength ? { heavy_legs: load.heavy } : null,
    };
  });
  // A session that is left out has no replacement: only why it is left out.
  const out = new Set(dropped.map((d) => d.session_id));
  const said = notes.filter(
    (n) =>
      n.code === "session_dropped" || !n.session_id || !out.has(n.session_id),
  );
  return {
    rules_version: RUN_RULES_VERSION,
    context,
    days,
    runs,
    dropped,
    notes: [...said, ...check.notes],
    check,
  };
}

/** From this multiple of the volume on, fewer runs are offered. */
const MUCH_ABOVE_VOLUME = 1.5;

/**
 * The notes of a week whose runs all stay although they are short: the true
 * reason, the minutes they add up to, and, far above the volume, that fewer
 * runs are the user's choice. A deload week says how much it really eases.
 */
function keptNotes(
  context: WeekContext,
  week: {
    runs: number;
    fixed: number;
    total: number;
    converted: boolean;
    notes: WeekNote[];
  },
) {
  const { runs, total, notes } = week;
  const { minutes: cap, reference_minutes: before, basis } = context.volume;
  const why =
    context.phase === "taper"
      ? "Vor dem Wettkampf"
      : context.deload
        ? "Entlastungswoche"
        : context.after_race
          ? "Nach dem Wettkampf"
          : context.reentry === "new"
            ? "Zum Start"
            : context.reentry !== "none"
              ? "Nach der Pause"
              : basis === "previous_week" || basis === "before_deload"
                ? `In den sieben Tagen davor waren es ${before} Minuten`
                : "Dein Ausgangsumfang ist klein";
  const kept =
    runs === 1
      ? "Dein Lauf bleibt im Plan, kurz und locker"
      : `Deine ${runs} Läufe bleiben im Plan, alle kurz und locker`;
  const sum = week.fixed
    ? `mit den schon geplanten Läufen ${total} Minuten`
    : `zusammen ${total} Minuten`;
  const over = total > cap + 1e-6;
  const reason = !over
    ? ""
    : context.deload
      ? total < before
        ? ` Weil kein Lauf wegfällt und keiner kürzer wird, sind es ${total} statt ${before} Minuten in den sieben Tagen davor.`
        : ` Weil kein Lauf wegfällt und keiner kürzer wird, sind es nicht weniger als die ${before} Minuten davor.`
      : ` Nach dem Umfang allein wären es ${cap}, aber kein Lauf fällt weg und keiner wird noch kürzer.`;
  const back =
    !week.converted || context.phase === "taper"
      ? ""
      : context.deload
        ? " Intervalle und lange Läufe kommen nach der Entlastungswoche wieder."
        : context.after_race
          ? " Intervalle und lange Läufe kommen wieder, wenn du dich erholt hast."
          : " Intervalle und lange Läufe kommen wieder, wenn du mehr läufst.";
  // The context's note names the usual cut of a deload week: untrue here.
  if (context.deload && over) {
    const i = notes.findIndex((n) => n.code === "deload");
    if (i >= 0) notes.splice(i, 1);
  }
  notes.push({
    code: context.deload && over ? "deload" : "adaptation",
    text: `${why}: ${kept}, ${sum}.${reason}${back}`,
  });
  if (context.phase !== "taper" && runs > 1 && total >= MUCH_ABOVE_VOLUME * cap)
    notes.push({
      code: "adaptation",
      text: "Das ist deutlich mehr, als für diese Woche sonst vorgesehen wäre. Wenn es dir zu viel ist, kannst du weniger Läufe pro Woche wählen.",
    });
}

/* ----------------------------------------------------------- placement */

/** No long run in the last days before the race (R-F47-06). */
const longTooLate = (context: WeekContext, date: string) => {
  if (context.race_date === null || context.race_goal === null) return false;
  const left = daysBetween(date, context.race_date);
  return left > 0 && left < lastLongDaysBefore(context.race_goal);
};

const HARD_RUN = runEntry({ run_type: "tempo" });
const LONG_RUN = runEntry({ run_type: "long" });

/**
 * The rows of the one distance table (`planner/spacing.ts`) that this week
 * planner enforces. Its own rules before W2-02 were these three: two hard runs
 * at least two calendar days apart (the race counts as hard), no hard run the
 * day after a long run, none the day after a heavy or unknown leg day. The
 * other rows (same day, long run next to heavy legs, a hard run before a long
 * one) belong to the new planner and the new check; here they stay hints or
 * scores, so the old way (v1) changes only as listed in Handbuch 3.5.
 */
const ENFORCED_ROWS: ReadonlySet<string> = new Set([
  "hard_hard_close",
  "long_hard_next_day",
  "heavy_hard_next_day",
]);

/** Does the table forbid `second` `gap` days after `first`, as far as this planner enforces it? */
const blocked = (first: SpacingEntry, second: SpacingEntry, gap: number) =>
  pairRules({ first, second, gap }).some((row) => ENFORCED_ROWS.has(row.id));

/**
 * Puts every item on its own free day so that no hard rule breaks: 48 hours
 * between hard runs (history, fixed runs, race), no hard run the day after a
 * long run or a heavy (or unknown) leg day, hard runs per calendar week. Of
 * all valid placements the one with the best score wins (long run on its
 * weekday, preferred weekdays, no two run days in a row, hard days on leg
 * days when running is the main goal). Returns false when none exists.
 */
function place(
  items: Item[],
  freeDays: readonly string[],
  context: WeekContext,
  input: ScheduleRunWeekInput,
  history: readonly AdaptationRun[],
  fixedPlan: readonly WeekPlanRun[],
  strength: readonly StrengthDay[],
): boolean {
  const order = [...items].sort(
    (a, b) =>
      Number(isHardRun(b.type)) - Number(isHardRun(a.type)) ||
      Number(b.type === "long") - Number(a.type === "long"),
  );
  const pastHard = history
    .filter((r) => isHardRun(r.run_type))
    .map((r) => r.workout_date_local);
  const pastLong = history
    .filter((r) => r.run_type === "long")
    .map((r) => r.workout_date_local);
  const runDays = new Set([
    ...history.map((r) => r.workout_date_local),
    ...fixedPlan.map((r) => r.date),
  ]);
  const fixedHard = fixedPlan
    .filter((r) => isHardRun(r.run_type))
    .map((r) => r.date);
  const fixedLong = fixedPlan
    .filter((r) => r.run_type === "long")
    .map((r) => r.date);
  const race = context.race_date === null ? [] : [context.race_date];
  const longDay = input.profile.long_run_weekday;

  const assigned = new Map<Item, string>();
  let best: Map<Item, string> | null = null;
  let bestScore = -Infinity;

  const hardDates = () => [
    ...pastHard,
    ...fixedHard,
    ...race,
    ...[...assigned].filter(([i]) => isHardRun(i.type)).map(([, d]) => d),
  ];
  const longDates = () => [
    ...pastLong,
    ...fixedLong,
    ...[...assigned].filter(([i]) => i.type === "long").map(([, d]) => d),
  ];
  const legsAt = (d: string) => {
    const load = legLoadOn(strength, d);
    return legsEntry(
      !load.strength ? "none" : load.heavy === false ? "light" : "heavy",
    );
  };
  const ok = (item: Item, date: string) => {
    if (item.type === "long" && longTooLate(context, date)) return false;
    if (
      isHardRun(item.type) &&
      raceEveMinutes(context.race_date, date) !== null
    )
      return false;
    if (
      (isHardRun(item.type) || item.type === "long") &&
      inRecovery(context.recoveries, date)
    )
      return false;
    if (isHardRun(item.type)) {
      if (
        hardDates().some((d) =>
          blocked(HARD_RUN, HARD_RUN, Math.abs(daysBetween(d, date))),
        )
      )
        return false;
      if (
        longDates().includes(addDays(date, -1)) &&
        blocked(LONG_RUN, HARD_RUN, 1)
      )
        return false;
      if (blocked(legsAt(addDays(date, -1)), HARD_RUN, 1)) return false;
      const start = weekStart(date);
      const inWeek = (d: string) => weekStart(d) === start;
      const count = [
        ...pastHard,
        ...fixedHard,
        ...[...assigned].filter(([i]) => isHardRun(i.type)).map(([, d]) => d),
      ].filter(inWeek).length;
      if (count + 1 > context.max_hard) return false;
    }
    if (item.type === "long") {
      const next = addDays(date, 1);
      if (
        [
          ...fixedHard,
          ...[...assigned].filter(([i]) => isHardRun(i.type)).map(([, d]) => d),
        ].includes(next) &&
        blocked(LONG_RUN, HARD_RUN, 1)
      )
        return false;
    }
    return true;
  };
  const score = () => {
    let s = 0;
    const days = new Set([...runDays, ...assigned.values()]);
    for (const [item, date] of assigned) {
      const weekday = weekdayOf(date);
      if (item.type === "long" && longDay !== null && weekday === longDay)
        s += 10;
      if (
        item.session.preferred_weekday !== null &&
        weekday === item.session.preferred_weekday
      )
        s += 5;
      if (days.has(addDays(date, -1))) s -= 2;
      // The day before a race is better free, also when it is a usual day.
      if (addDays(date, 1) === context.race_date) s -= 10;
      const legs = legLoadOn(strength, date);
      if (legs.strength && legs.heavy !== false) {
        if (isHardRun(item.type)) s += context.focus === "running" ? 3 : -3;
        else s -= 1;
      }
      if (isHardRun(item.type) && longDates().includes(addDays(date, 1)))
        s -= 2;
    }
    return s;
  };
  const search = (index: number) => {
    if (index === order.length) {
      const s = score();
      if (s > bestScore) {
        bestScore = s;
        best = new Map(assigned);
      }
      return;
    }
    const item = order[index];
    const used = new Set(assigned.values());
    for (const date of freeDays) {
      if (used.has(date) || !ok(item, date)) continue;
      assigned.set(item, date);
      search(index + 1);
      assigned.delete(item);
    }
  };
  search(0);
  if (best === null) return false;
  for (const item of items) item.date = (best as Map<Item, string>).get(item)!;
  return true;
}
