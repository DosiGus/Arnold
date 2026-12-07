/**
 * The brief in planner v2 (ARN-WP W4-02, Handbuch 4.8, 4.14).
 *
 * Instead of the whole exercise catalog and rules as prose, the model gets
 * the week the planner built: days, strength sessions with their places
 * (slots) and up to eight candidates per place (`candidatesFor`, best first;
 * the first is the exercise the planner counted), runs, cardio for
 * information only, assumptions, feasibility and, on a conflict, the options
 * to ask about (G-6). Decisions of priority 1 (F99, at most five) are named
 * for the model to explain. `week_plan.inputs_hash` lets the proposal
 * notice a profile that changed since the brief.
 *
 * Nothing is computed here that the planner computes: the template, the
 * standard week and the hash come from `buildStoredScaffold`, the same way
 * the proposal (W4-03) builds them, and the candidates from `candidatesFor`
 * with the runner types used earlier in the week, in session order, as
 * `buildPlanFromPicks` counts them. No number of the planner's constants is
 * written as prose (A1 1.1 Nr. 3): the text names the fields that carry them.
 *
 * Own plan: the brief stays as in route v1 (the catalog to transcribe into),
 * only `planner_route` is set. Pure: the caller reads the data and the
 * planner profile and hands them in.
 */
import { FOCUS_AREA_LABEL } from "../../shared/onboarding-contract.js";
import { planWhyOf } from "../../analytics/planner/why.js";
import {
  ABOVE_LEVEL_WHY,
  candidatesFor,
  rankedCandidates,
} from "../../analytics/planner/candidates.js";
import type {
  Candidate,
  Pattern,
  PlannerExercise,
  StrengthRunnerSlotType,
  WeekTemplate,
} from "../../analytics/planner/types.js";
import type { ArnoldDataset } from "../../shared/arnold-schema-v1.js";
import { GOAL_LIFTS, PULL_UP_ID } from "../../analytics/goal-suggestions.js";
import {
  BODY_AREA_LABEL,
  normalizeKnownLoads,
  type OnboardingBrief,
  type OnboardingProfile,
} from "../../shared/onboarding-contract.js";
import { buildBrief } from "../../shared/onboarding-profile.js";
import { RUN_CARD_TEXT } from "../../shared/run-card-text.js";
import type { RunType } from "../../shared/run-contract.js";
import { checkTimezone } from "../plan/plan-under-check.js";
import {
  catalogForPlanner,
  type PlannerProfileResult,
} from "../plan/planner-profile.js";
import { buildStoredScaffold, inputsHash } from "../plan/scaffold.js";
import { localDay } from "../run/views.js";

type BriefWeek = NonNullable<OnboardingBrief["week_plan"]>;
type BriefSession = BriefWeek["sessions"][number];

/** Required planner answers are missing: no week can be planned (R-F1-02). */
export class BriefInputMissingError extends Error {
  constructor(readonly missing: string[]) {
    super(`Fehlende Angaben: ${missing.join(", ")}`);
    this.name = "BriefInputMissingError";
  }
}

export interface BriefV2Input {
  /** The setup's answers (complete for route v2). */
  profile: OnboardingProfile;
  /** The caller's data, read once: catalog and time zone. */
  dataset: Pick<ArnoldDataset, "exercises" | "workouts"> &
    Partial<Pick<ArnoldDataset, "planAdjustments">>;
  /** The planner profile of these answers (`plannerProfileFor`). */
  planner: PlannerProfileResult;
  now: Date;
}

/** Training days count as calendar days (G-3); mobility only is a rest day. */
const TRAINING_KINDS = new Set<WeekTemplate["days"][number]["kind"]>([
  "strength",
  "run",
  "strength_run",
  "cardio",
]);

/** Candidates shown for an optional place (sets 0): it is an extra. */
const OPTIONAL_CANDIDATES = 3;

/**
 * Candidates shown per place; every further fitting exercise is in
 * `more_exercises` (05.12.2026), so five keep the brief short.
 */
const PLACE_CANDIDATES = 5;

/** How many of a place's best candidates may lead it (variety). */
const VARIETY_TOP = 4;

/**
 * Moves one of the first `VARIETY_TOP` candidates to the front: the one the
 * seed points at, else the next that leads no other place of the week yet.
 * The others keep their order. Changes `candidates` and `leads`.
 */
export function varied(
  candidates: Candidate[],
  seed: number,
  leads: Set<string>,
  anchors: ReadonlySet<string> = new Set(),
): void {
  // An exercise the user stated a weight or a maximum for leads its place:
  // goals and start weights hang on it, so variety must not turn it away.
  const anchor = candidates.findIndex(
    (c) => anchors.has(c.exercise_id) && !leads.has(c.exercise_id),
  );
  if (anchor >= 0) {
    const [first] = candidates.splice(anchor, 1);
    candidates.unshift(first!);
    leads.add(first!.exercise_id);
    return;
  }
  // Stresstest 22: variety never leads with an exercise for the advanced
  // when an easier one is there (a second pike push-up before a handstand
  // push-up).
  const easier = candidates
    .slice(0, VARIETY_TOP)
    .map((c, i) => (c.why.includes(ABOVE_LEVEL_WHY) ? -1 : i))
    .filter((i) => i >= 0);
  const pool =
    easier.length > 0
      ? easier
      : candidates.slice(0, VARIETY_TOP).map((_, i) => i);
  const top = pool.length;
  if (top === 0) return;
  const start = Math.abs(Math.trunc(seed)) % top;
  let pick = pool[start]!;
  for (let k = 0; k < top; k += 1) {
    const i = pool[(start + k) % top]!;
    if (!leads.has(candidates[i]!.exercise_id)) {
      pick = i;
      break;
    }
  }
  const [lead] = candidates.splice(pick, 1);
  candidates.unshift(lead!);
  leads.add(lead!.exercise_id);
}

/** Days of the week that carry training: the calendar days of "X Tage". */
export const trainingDaysOf = (week: Pick<BriefWeek, "days">) =>
  week.days.filter((d) => TRAINING_KINDS.has(d.kind));

/**
 * The week of the brief from the template and its standard week. Places the
 * standard week gives no sets stay in with `sets` 0: an optional extra the
 * model may add with `target_sets` when the time allows (05.12.2026).
 */
function briefWeek(
  template: WeekTemplate,
  standard: {
    days: ReadonlyArray<{
      strength: {
        session_key: string;
        slots: ReadonlyArray<{
          slot_id: string;
          sets_target: number;
          target_seconds: number | null;
        }>;
        planned_min: number | null;
      } | null;
      cardio: ReadonlyArray<{ cardio_slot_id: string; minutes: number }>;
    }>;
  } | null,
  profile: Extract<PlannerProfileResult, { ok: true }>["profile"],
  catalog: readonly PlannerExercise[],
  hash: string,
  seed: number,
  anchors: ReadonlySet<string>,
): BriefWeek {
  const weekSlots = new Map<
    string,
    { sets_target: number; target_seconds: number | null }
  >();
  const plannedMin = new Map<string, number | null>();
  const cardioMin = new Map<string, number>();
  for (const day of standard?.days ?? []) {
    if (day.strength) {
      plannedMin.set(day.strength.session_key, day.strength.planned_min);
      for (const s of day.strength.slots) weekSlots.set(s.slot_id, s);
    }
    for (const c of day.cardio) cardioMin.set(c.cardio_slot_id, c.minutes);
  }

  // A conflict (G-6) has no week yet: nothing to pick before the answer.
  const planned = standard !== null;
  const used: StrengthRunnerSlotType[] = [];
  // Kevin 05.12.2026: variety. Each brief leads every place with one of its
  // best few candidates, turned by the seed, and avoids leading two places
  // of the week with the same exercise.
  const leads = new Set<string>();
  let place = 0;
  const sessions: BriefSession[] = (planned ? template.sessions : []).map(
    (session) => {
      const slots: BriefSession["slots"] = [];
      for (const slot of session.slots) {
        const week = weekSlots.get(slot.slot_id);
        const sets = week?.sets_target ?? slot.sets_target;
        // In the planner's order. The place's own pattern is not repeated
        // per candidate (the slot names it); every other reason stays.
        const own = `pattern:${slot.pattern}`;
        const candidates: Candidate[] = candidatesFor(
          slot,
          profile,
          catalog,
          used,
        )
          // An optional place (no sets in the week) shows its first three, the
          // others their first five.
          .slice(0, sets === 0 ? OPTIONAL_CANDIDATES : PLACE_CANDIDATES)
          .map((c) => ({ ...c, why: c.why.filter((w) => w !== own) }));
        varied(candidates, seed + place * 7919, leads, anchors);
        place += 1;
        slots.push({
          slot_id: slot.slot_id,
          required: slot.required,
          pattern: slot.pattern,
          role: slot.role,
          sets,
          sets_range: [slot.sets_min, Math.max(slot.sets_max, slot.sets_min)],
          reps:
            slot.reps_min !== null && slot.reps_max !== null
              ? [slot.reps_min, slot.reps_max]
              : null,
          target_seconds: week?.target_seconds ?? slot.target_seconds,
          candidates,
        });
      }
      // The runner types of this session count for the later ones only.
      for (const slot of session.slots)
        if (slot.runner_slot_type !== null) used.push(slot.runner_slot_type);
      return {
        session_key: session.session_key,
        name_de: session.name_de,
        weekday: session.weekday,
        planned_min: plannedMin.get(session.session_key) ?? session.planned_min,
        supplementary: session.supplementary,
        slots,
      };
    },
  );

  // Kevin 05.12.2026: every exercise that fits a place of the week, once,
  // grouped by movement pattern, beyond the candidates already shown. The
  // model takes from it on the user's wish or for variety (same pattern).
  const shown = new Set(
    sessions
      .flatMap((s) => s.slots.flatMap((x) => x.candidates))
      .map((c) => c.exercise_id),
  );
  const byPattern = new Map<Pattern, Map<string, string>>();
  for (const session of planned ? template.sessions : [])
    for (const slot of session.slots)
      for (const r of rankedCandidates(slot, profile, catalog, [])) {
        const id = r.exercise.exercise_id;
        if (shown.has(id)) continue;
        const list = byPattern.get(r.traits.pattern) ?? new Map();
        list.set(id, r.exercise.name_de);
        byPattern.set(r.traits.pattern, list);
      }
  const more = [...byPattern.entries()]
    .sort(([a], [b]) => (a < b ? -1 : 1))
    .map(([pattern, list]) => ({
      pattern,
      exercises: [...list.entries()].sort(([a], [b]) => (a < b ? -1 : 1)),
    }));

  const why = planned
    ? planWhyOf(
        template,
        profile.session_minutes,
        null,
        profile.focus_muscle_groups,
      )
    : null;
  return {
    priority: template.priority,
    ...(why ? { why_de: why } : {}),
    ...(more.length ? { more_exercises: more } : {}),
    days: template.days.map((d) => ({
      weekday: d.weekday,
      kind: d.kind,
      leg_load: d.leg_load,
      session_key: d.session_key,
      runs: [...d.run_slot_ids],
    })),
    sessions,
    runs: (planned ? template.runs : []).map((r) => ({
      run_slot_id: r.run_slot_id,
      weekday: r.weekday,
      run_type: r.run_type,
      minutes: [r.minutes_min, r.minutes_max],
      placement: r.placement,
    })),
    cardio: (planned ? template.cardio : []).map((c) => ({
      cardio_slot_id: c.cardio_slot_id,
      weekday: c.weekday,
      minutes: cardioMin.get(c.cardio_slot_id) ?? c.minutes,
      intensity: c.intensity,
      modality: c.modality,
    })),
    assumptions: template.assumptions,
    notices: template.notices,
    feasibility: template.feasibility,
    conflicts: template.conflicts,
    inputs_hash: hash,
  };
}

const PICKS_TASK =
  "Für jeden Platz in week_plan.sessions eine Übung aus seinen candidates wählen (die erste hat Arnold eingerechnet) und mit submit_onboarding_plan_proposal (origin ai_proposal, sessions leer, picks mit slot_id und exercise_id je Platz) als Entwurf übergeben.";
const NO_STRENGTH_TASK =
  "Der Nutzer will kein Krafttraining. submit_onboarding_plan_proposal (origin ai_proposal) mit leeren sessions und ohne picks aufrufen; Läufe und Cardio legt Arnold aus der Woche (week_plan) an. Erst dann den Plan zeigen.";
const CONFLICT_TASK =
  "Die Angaben widersprechen sich, so lässt sich keine Woche planen (week_plan.conflicts). Den Nutzer fragen, welche der Möglichkeiten (options_de) gelten soll, die Antwort mit update_onboarding_profile speichern und den Brief neu holen. Noch keinen Vorschlag übergeben.";

/** The goal lifts the user gave a current figure for. */
export const namedLifts = (profile: OnboardingProfile) =>
  new Set<string>([
    ...Object.keys(normalizeKnownLoads(profile.training.known_loads)).filter(
      (id) => (GOAL_LIFTS as readonly string[]).includes(id),
    ),
    ...(profile.training.known_pull_up ? [PULL_UP_ID] : []),
  ]);

/** Offered exercises the user gave a current figure for: his goals hang on them. */
function goalLiftNames(profile: OnboardingProfile, week: BriefWeek): string[] {
  const named = namedLifts(profile);
  const offered = week.sessions.flatMap((s) =>
    s.slots.flatMap((slot) => slot.candidates),
  );
  return [
    ...new Set(
      offered.filter((c) => named.has(c.exercise_id)).map((c) => c.name_de),
    ),
  ];
}

/**
 * The prose of the brief in route v2. It names fields, never the planner's
 * numbers (A1 1.1 Nr. 3); what the user said stays data.
 */
function constraintsOf(
  profile: OnboardingProfile,
  template: WeekTemplate,
  week: BriefWeek,
): string[] {
  const lines: string[] = [];
  const strength = week.sessions.length > 0;
  if (template.status === "conflict")
    lines.push(
      "Je Widerspruch in week_plan.conflicts beschreibt options_de die Möglichkeiten in der Reihenfolge von options. Nur fragen, nichts davon selbst wählen.",
    );
  if (strength)
    lines.push(
      "Einheiten und Wochentage in week_plan.sessions sind fest. Sätze und Wiederholungen je Platz sind Arnolds Vorschlag: Innerhalb von sets_range und nahe an reps darfst du sie im pick anpassen (target_sets, rep_min, rep_max), wenn das zum Ziel und Stand des Nutzers besser passt. Plätze mit sets null sind freiwillige Zusatzübungen: mit target_sets aus sets_range hinzunehmen, wenn die Zeit reicht.",
      "Übungen, für die der Nutzer ein Gewicht oder Wiederholungen genannt hat, stehen vorn in ihrem Platz: Nimm sie. Fehlt eine, setzt Arnold sie selbst ein. Will der Nutzer dort eine andere Übung, speichere sie vorher als preferred_exercise_ids; will er die genannte nicht, als avoided_exercise_ids.",
      "week_plan.more_exercises nennt alle weiteren passenden Übungen je Bewegungsmuster (exercise_id, Name). Will der Nutzer eine bestimmte Übung oder Abwechslung, darfst du für einen Platz eine Übung daraus mit demselben pattern nehmen.",
      "Je Platz genau eine exercise_id aus seinen candidates wählen; der erste ist Arnolds Vorschlag für diesen Plan, wechsle bewusst ab, wenn der Nutzer Abwechslung möchte. Eine andere Übung nur auf Wunsch des Nutzers und nur mit demselben Bewegungsmuster (pattern) und derselben Messart (Wiederholungen oder Sekunden) wie der Platz; sonst lehnt Arnold den Vorschlag ab. Keine Übung doppelt in einer Einheit.",
      "Zeitgrenze jeder Krafteinheit ist availability.session_minutes und gilt nur für den Kraftblock (Aufwärmen, Sätze, Pausen, Wechsel); Mobility nach Kraft, Cardio-Ausklang und ein angehängter Lauf kommen freiwillig obendrauf und zählen nie gegen die Zeitgrenze. planned_min je Einheit ist die Gesamtzeit samt dieser Extras, mit dem ersten Kandidaten jedes Platzes gerechnet. Übungen mit langer Satzdauer (Halteübungen, einseitige Übungen) oder mehr Sätze an mehreren Plätzen derselben Einheit überschreiten die Zeitgrenze zusammen leicht; dann den ersten Kandidaten nehmen oder dem Nutzer die längere Einheit nennen.",
      "Hart prüft Arnold nur die Leitplanken: kein schweres Beintraining am Tag vor, nach oder am Tag eines harten oder langen Laufs, ein Ruhetag pro Woche, Tage und Zeit wie angegeben. Alles andere meldet Arnold als Hinweis.",
    );
  const focus = profile.training.focus_areas ?? [];
  if (strength && focus.length)
    lines.push(
      `Der Nutzer will besonders ${focus.map((a) => FOCUS_AREA_LABEL[a]).join(" und ")} ausbauen. Arnold gibt diesen Bereichen mehr Sätze, wo Zeit und Übungen das zulassen; bei der Übungswahl dort bewährte, gut steigerbare Übungen nehmen. In der Erklärung nur zusagen, was der Plan wirklich hat.`,
    );
  if (week.why_de?.length)
    lines.push(
      "week_plan.why_de erklärt den Plan in zwei Sätzen aus Arnolds Zahlen. Nimm sie als Anfang deiner Antwort und als explanation.summary, ohne eigene Zahlen hinzuzufügen.",
    );
  lines.push(
    "Die Texte in explanation stehen wörtlich auf der Karte: Alltagssprache, keine Abkürzungen wie RIR (stattdessen „Wiederholungen in Reserve“), keine Regel-Codes, IDs oder Revisionsnummern.",
  );
  lines.push(
    "Die Wochentage legt Arnold fest (week_plan.days). Jeder Tag mit Training ist ein eigener Kalendertag; keine zusätzlichen Tage, keine Einheit verschieben. Ändern lässt sich ein Tag erst im Entwurf mit update_plan_draft (set_session_weekday).",
  );
  if (week.runs.length)
    lines.push(
      "Läufe (week_plan.runs) legt Arnold aus der Woche an: nicht als Übung und nicht mit add_run_session. Tempi und Pulszonen legt Arnold fest, nie das Modell.",
      `Gegenüber dem Nutzer die Läufe so nennen wie die Karte: ${[
        ...new Set(week.runs.map((r) => r.run_type as RunType)),
      ]
        .map((t) => `${t} = ${RUN_CARD_TEXT[t].title}`)
        .join(", ")}.`,
    );
  const finisher =
    template.status === "ok" &&
    template.sessions.some((s) => s.cardio_finisher_min !== null);
  if (week.cardio.length || finisher)
    lines.push(
      "Cardio (week_plan.cardio und das Cardio nach der Krafteinheit) legt Arnold an; es steht nur zur Information im Brief. Nur auf Wunsch des Nutzers die Art ändern, nach dem Vorschlag mit update_plan_draft (update_cardio_session). Keine Ernährungs- oder Kalorienangaben.",
    );
  if (week.assumptions.length)
    lines.push(
      "Fehlende Angaben hat Arnold vorsichtig angenommen (week_plan.assumptions). Dem Nutzer kurz sagen, was angenommen wurde; er kann es in der Einrichtung ändern.",
    );
  if (week.feasibility.level !== "ok")
    lines.push(
      "Das Ziel ist mit diesen Angaben knapp oder unrealistisch (week_plan.feasibility). Dem Nutzer die Möglichkeiten aus options_de nennen; der Vorschlag bleibt trotzdem möglich.",
    );
  const decisions = template.decisions.filter((d) => d.priority === 1);
  if (decisions.length)
    lines.push(
      `Diese Entscheidungen Arnolds dem Nutzer kurz erklären: ${decisions.map((d) => d.text_de).join(" ")}`,
    );
  const protect = profile.person.protect_areas ?? [];
  if (protect.length)
    lines.push(
      `Der Nutzer möchte diese Bereiche schonen: ${protect.map((area) => BODY_AREA_LABEL[area]).join(", ")}. Die candidates berücksichtigen das schon. Das ist eine Trainingsvorliebe, keine Diagnose; keine medizinischen Aussagen dazu machen.`,
    );
  if (strength && profile.training.preferred_exercise_ids?.length)
    lines.push(
      "Lieblingsübungen (preferred_exercises) stehen unter den candidates, wo sie fachlich passen; dort bevorzugt wählen.",
    );
  if (profile.training.avoided_exercise_ids?.length)
    lines.push("Gemiedene Übungen (avoided_exercises) nie wählen.");
  const goalLifts = strength ? goalLiftNames(profile, week) : [];
  if (goalLifts.length)
    lines.push(
      `Für diese Übungen hat der Nutzer seine aktuelle Leistung genannt, daraus entstehen seine Ziele: ${goalLifts.join(", ")}. Wo sie unter den candidates stehen, wählen, auch bei einem neuen Vorschlag, außer der Nutzer will sie nicht.`,
    );
  if (strength)
    lines.push(
      "Keine Aufwärmsätze planen: Arnold berechnet sie selbst für die Hauptübung.",
    );
  lines.push(
    "Keine Ernährung, keine medizinischen Hinweise. Laufen und Cardio kommen nie als Übung in einen Platz.",
  );
  const mobility = profile.training.mobility;
  if (mobility?.wants === true) {
    lines.push(
      "Der Nutzer möchte Mobility (Feld mobility und mobility_catalog im Brief) und hat seine Angaben in der Einrichtung gemacht. Nicht noch einmal abfragen.",
      "Mobility kommt erst nach dem Vorschlag in denselben Entwurf: update_plan_draft mit add_mobility_session. Nur Übungen aus mobility_catalog verwenden.",
      "Die Morgenroutine bleibt sanft: lockernde und dehnende Übungen ohne intense. Mobility-Einheiten sind gezielte, fordernde Arbeit und keine zweite Morgenroutine: überwiegend Übungen mit intense (aktive Endbereichsarbeit, Anspannen in der Dehnung, tiefe Positionen), je Bereich zwei bis drei Übungen, lieber weniger Übungen länger als viele kurze. Keine Übung der Morgenroutine wiederholen.",
    );
    if (mobility.stiff_areas.length)
      lines.push(
        `Mobility-Übungen nach den steifen Bereichen wählen (${mobility.stiff_areas.join(", ")}). Steif ist keine Diagnose; keine medizinischen Aussagen.`,
      );
    lines.push(
      "Sekunden, Haltezeiten und Wiederholungen der Mobility nie selbst festlegen: Das rechnet Arnold. Keine Diagnosen, keine Heilversprechen.",
    );
  }
  return lines;
}

/**
 * The brief of route v2. Throws `BriefInputMissingError` when the planner
 * lacks required answers and lets `PlannerInputError` through (the caller
 * makes it PLANNER_FAILED; there is no fallback to route v1).
 */
export function buildBriefV2(input: BriefV2Input): OnboardingBrief {
  const { profile, dataset } = input;
  // Facts the user stated, worded as in route v1; the catalog and the prose
  // rules are replaced below.
  const base = buildBrief(profile, { exercises: dataset.exercises });
  if (profile.path === "own_plan") return { ...base, planner_route: "v2" };

  if (!input.planner.ok)
    throw new BriefInputMissingError(input.planner.missing);
  const catalog = catalogForPlanner(dataset);
  const built = buildStoredScaffold({
    profile: input.planner.profile,
    mode: "onboarding",
    catalog,
    plan_start_local: localDay(input.now.toISOString(), checkTimezone(dataset)),
    now: input.now,
  });
  if (built.status === "analysis") throw new BriefInputMissingError(["path"]);
  if (built.status === "needs_input")
    throw new BriefInputMissingError(built.template.missing);
  const template = built.template;
  const profileUsed =
    built.status === "ok" ? built.scaffold.profile : input.planner.profile;
  const week = briefWeek(
    template,
    built.status === "ok" ? built.scaffold.standard_week : null,
    profileUsed,
    catalog,
    built.status === "ok"
      ? built.scaffold.inputs_hash
      : inputsHash(input.planner.profile),
    // A new brief, a new turn of the leads (variety per proposal).
    Math.floor(input.now.getTime() / 1000),
    namedLifts(profile),
  );

  const offered = new Set(
    week.sessions.flatMap((s) =>
      s.slots.flatMap((slot) => slot.candidates.map((c) => c.exercise_id)),
    ),
  );
  const reference = (ref: (typeof base.preferred_exercises)[number]) => ({
    ...ref,
    // Route v2 has no catalog: "may be used as is" means "offered on a place".
    in_catalog: offered.has(ref.exercise_id),
  });
  const counts = week.sessions.map((s) => s.slots.length).filter((n) => n > 0);
  const finisher =
    template.sessions.find((s) => s.cardio_finisher_min !== null)
      ?.cardio_finisher_min ?? null;
  const availability =
    base.availability && counts.length
      ? {
          ...base.availability,
          suggested_exercises_per_session: {
            min: Math.min(...counts),
            max: Math.max(...counts),
          },
          strength_sessions_per_week: week.sessions.length,
          ...(base.availability.run_sessions_per_week !== undefined
            ? { run_sessions_per_week: week.runs.length }
            : {}),
          cardio_finisher_min: finisher,
        }
      : base.availability;

  const task =
    template.status === "conflict"
      ? CONFLICT_TASK
      : week.sessions.length
        ? PICKS_TASK
        : NO_STRENGTH_TASK;

  return {
    ...base,
    task,
    availability,
    // The planner chose the split from the answers; nothing left to choose.
    split: null,
    preferred_exercises: base.preferred_exercises.map(reference),
    avoided_exercises: base.avoided_exercises.map(reference),
    exercise_catalog: [],
    week_plan: week,
    planner_route: "v2",
    constraints: constraintsOf(profile, template, week),
    must_not_invent: [
      ...base.must_not_invent,
      "Keine slot_id erfinden: nur Plätze aus week_plan.sessions verwenden.",
    ],
  };
}
