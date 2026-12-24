/**
 * The recap after a workout (UX-006) and the hint about a running adjustment
 * for a while (UX-008), as the overview shows them. Wording only: every value
 * comes from the server, and a part it does not deliver is not shown.
 */
import { formatShortDay } from "../../shared/arnold-format.js";
import type { ArnoldDashboardView } from "../../shared/arnold-view.js";
import type {
  ArnoldRecap,
  ReadinessOfferView,
  RestHintView,
  ReviewOfferView,
  ShortenedView,
  WeekLoadView,
} from "../../shared/recap-contract.js";
import { clock, kmText, num } from "./dashboard.js";

export type RecapModel = {
  workoutId: string;
  kind: "strength" | "run";
  title: string;
  /** "3 Übungen · 9 Arbeitssätze" or "7 km · 45:00"; null when unknown. */
  detail: string | null;
  /** Records and the weekly goal, only those reached. */
  lines: string[];
  /** "Nächstes Mal: …"; null without a suggestion from the server. */
  suggestion: string | null;
  /**
   * The week's load against the plan in plain words; null while it says
   * nothing (unknown, or not every unit known).
   */
  weekLoad?: string | null;
  /** At most one hint (OR-77): the week's load first, else the rest times. */
  hint?: HintNote | null;
};

/** A hint of the server as text; the card shows it and computes nothing. */
export type HintNote = {
  kind: "week_load" | "rest";
  title: string;
  text: string | null;
  /** Small print under the text. */
  footnote: string | null;
};

/** The server's ratio of the week against the plan, as "45 %". */
const shareText = (ratio: number) => `${Math.round(ratio * 100)} %`;

/**
 * "Belastung bisher" of the recap. A share of the plan says something; a bare
 * figure would not. With units of unknown load the share would be too low, so
 * the line is left out.
 */
export function weekLoadText(w: WeekLoadView | undefined): string | null {
  return !w || w.ratio === null || w.week_load_au === null || w.known_share < 1
    ? null
    : `${shareText(w.ratio)} deiner Planwoche`;
}

/** The week-load hint; only when the server found the week above its reference. */
export function weekLoadNote(w: WeekLoadView | undefined): HintNote | null {
  if (!w || w.finding === null) return null;
  return {
    kind: "week_load",
    title: "Diese Woche ist deutlich voller als dein Plan.",
    text:
      w.ratio === null
        ? "Gönn dir einen ruhigen Tag."
        : `Bisher etwa ${shareText(w.ratio)} von dem, was dein Plan vorsah. Gönn dir einen ruhigen Tag.`,
    footnote:
      w.known_share < 1
        ? "Gemessen an Anstrengung und Dauer. Nicht für alle Einheiten gibt es Angaben."
        : "Gemessen an Anstrengung und Dauer.",
  };
}

/** The rest-time hint: the server's own sentence, nothing else. */
export function restHintNote(r: RestHintView | undefined): HintNote | null {
  return r
    ? {
        kind: "rest",
        title:
          r.kind === "short_rests"
            ? "Deine Pausen sind meist kürzer als geplant."
            : "Deine Pausen sind meist länger als geplant.",
        text: r.message_de,
        footnote: null,
      }
    : null;
}

/** What a readiness offer shows and what "Ja" and "Nein" send. */
export type OfferNote = {
  /** Sent back with "Nein" (`decline_training_offer`). */
  offerId: string;
  tag: string;
  title: string;
  text: string;
  basis: string | null;
  yes: { label: string; input: Record<string, unknown> } | null;
  /** "Move" has no button of its own: it is talked through in the chat. */
  talk: { label: string; sentence: string } | null;
  noLabel: string;
  /** The advice to see a doctor: comes before every other offer. */
  urgent?: true;
  /** Only a note (no question): shown with "Verstanden", nothing is sent. */
  notice?: boolean;
};

/**
 * The offer the overview shows: the first of this visit (`first`), but the
 * advice to see a doctor as soon as it is there.
 */
export const offerToShow = (
  offers: readonly OfferNote[],
  first: string | undefined,
): OfferNote | undefined =>
  offers.find((o) => o.urgent) ?? offers.find((o) => o.offerId === first);

/** Offer id of the one-time offer for old plans (`plan_rules_offer`). */
export const PLAN_RULES_OFFER_ID = "plan-rules-offer";

const GROUP_LABEL = {
  heart: "Herzwerte",
  sleep: "Schlaf",
  self: "dein Gefühl",
} as const;

export function readinessOfferNote(
  o: ReadinessOfferView | undefined,
): OfferNote | null {
  if (!o) return null;
  const title = {
    swap: "Andere Einheit heute?",
    lighter: "Heute leichter?",
    move: "Heute verschieben?",
  }[o.kind];
  return {
    offerId: o.offer_id,
    tag: "Angebot",
    title,
    text: o.message_de,
    basis: `Basis: ${o.groups.map((g) => GROUP_LABEL[g]).join(", ")}`,
    yes: o.apply
      ? {
          label: o.kind === "swap" ? "Ja, tauschen" : "Ja, leichter machen",
          input: o.apply.input,
        }
      : null,
    talk:
      o.kind === "move"
        ? {
            label: "Im Chat besprechen",
            sentence: "Ich möchte die heutige Einheit verschieben.",
          }
        : null,
    noLabel: "Nein, wie geplant",
  };
}

/** The one-time offer to adopt the new rules (old plan without scaffold). */
export function planRulesOfferNote(
  offer: boolean | undefined,
): OfferNote | null {
  return offer
    ? {
        offerId: PLAN_RULES_OFFER_ID,
        tag: "Angebot",
        title: "Einmalig: neuer Planer",
        text: "Dein Plan ist älter und kennt die neuen Regeln noch nicht. Arnold kann ihn dafür neu vorschlagen.",
        basis: null,
        yes: null,
        talk: {
          label: "Ja, neu vorschlagen",
          sentence:
            "Ja, bitte schlage meinen Plan mit den neuen Regeln neu vor.",
        },
        noLabel: "Nein danke",
      }
    : null;
}

const REVIEW_TITLE: Record<
  Exclude<ReviewOfferView["kind"], "ladder_step" | "plateau" | "lighter_week">,
  string
> = {
  plan_review: "Plan prüfen?",
  exercise_refresh: "Übungen auffrischen?",
  plan_rebuild: "Plan neu aufbauen?",
  declared_mismatch: "Passt dein Plan noch?",
  step_goal: "Dein Schrittziel",
};

/** The title says what the offer is about: the exercise, and never a lighter
 * week above a text that offers none. */
function reviewTitle(o: ReviewOfferView, exercise: string | null): string {
  switch (o.kind) {
    case "ladder_step":
      return exercise ? `Nächste Stufe bei „${exercise}“?` : "Nächste Stufe?";
    case "plateau":
      if (o.finding === "lighter_week") return "Leichtere Woche?";
      return exercise
        ? `Es stockt bei „${exercise}“`
        : "Es stockt bei einer Übung";
    case "lighter_week":
      return o.signal === "lighter_week"
        ? "Leichtere Woche?"
        : o.signal === "check_up"
          ? "Lass es abklären"
          : "Kurz notiert";
    default:
      return REVIEW_TITLE[o.kind];
  }
}

/**
 * A review offer (W6-07, W6-10) as a card. The server's sentence is shown
 * unchanged; "Ja" is always talked through in the chat (a swap needs a plan
 * draft, `update_plan_draft`, which the card does not open); a note or the
 * advice to see a doctor has no question. Nothing is computed here.
 */
export function reviewOfferNote(
  o: ReviewOfferView,
  names: ReadonlyMap<string, string> = new Map(),
): OfferNote {
  const notice = o.kind === "lighter_week" && o.signal !== "lighter_week";
  const name = (id: string | undefined) => (id && names.get(id)) || null;
  const swapFrom = name(o.swap?.from_exercise_id ?? o.exercise_id);
  const swapTo = name(o.swap?.to_exercise_id);
  const sentence =
    o.swap && swapFrom && swapTo
      ? `Ja, ich möchte ${swapFrom} gegen ${swapTo} tauschen.`
      : o.kind === "lighter_week" || o.finding === "lighter_week"
        ? "Ja, ich möchte eine leichtere Woche."
        : o.kind === "step_goal"
          ? "Ja, ich möchte das Schrittziel besprechen."
          : o.kind === "plateau" && swapFrom
            ? `Ja, ich möchte besprechen, wie es bei ${swapFrom} weitergeht.`
            : "Ja, ich möchte das Angebot von Arnold besprechen.";
  return {
    offerId: o.offer_id,
    tag: notice ? "Hinweis" : "Angebot",
    ...(o.signal === "check_up" ? { urgent: true as const } : {}),
    title: reviewTitle(o, swapFrom),
    text: o.message_de,
    basis: null,
    yes: null,
    talk: notice ? null : { label: "Im Chat besprechen", sentence },
    noLabel: "Nein danke",
    ...(notice ? { notice: true } : {}),
  };
}

/** The overview's review offers, in the server's order, at most those. */
export function reviewOfferNotes(view: ArnoldDashboardView): OfferNote[] {
  const list = view.review_offers ?? view.recap?.review_offers ?? [];
  const names = new Map(view.exercises.map((e) => [e.exercise_id, e.name]));
  return list.map((o) => reviewOfferNote(o, names));
}

/** One shortened session: names from the overview's own lists. */
export type ShortenedNote = {
  sessionId: string;
  name: string;
  /** Names of the exercises that dropped out; empty = none dropped. */
  dropped: string[];
  /** False: even shortened the session takes longer than asked. */
  fits: boolean;
  /** Where a session too short for strength can go (OR-89); null without one. */
  offer: { text: string; sentence: string } | null;
};

const SHORTENED_OFFER = {
  mobility: {
    text: "Dafür passt eine kurze Mobility-Einheit.",
    sentence:
      "Ich möchte heute stattdessen eine kurze Mobility-Einheit machen.",
  },
  easy_run: {
    text: "Dafür passt ein lockerer Lauf.",
    sentence: "Ich möchte heute stattdessen einen lockeren Lauf machen.",
  },
  postpone: {
    text: "Besser auf einen anderen Tag verschieben.",
    sentence: "Ich möchte die heutige Einheit verschieben.",
  },
} as const;

export function shortenedNotes(view: ArnoldDashboardView): ShortenedNote[] {
  const list: ShortenedView[] = view.shortened ?? [];
  const sessions = new Map(
    (view.active_plan?.sessions ?? []).map((s) => [
      s.session_id,
      s.session_name,
    ]),
  );
  const names = new Map(view.exercises.map((e) => [e.exercise_id, e.name]));
  return list.map((s) => ({
    sessionId: s.session_id,
    name: sessions.get(s.session_id) ?? "Einheit",
    dropped: s.dropped.map((id) => names.get(id) ?? "Übung"),
    fits: s.fits,
    offer: s.offer ? SHORTENED_OFFER[s.offer] : null,
  }));
}

type Record_ = ArnoldRecap["records"][number];

function recordText(r: Record_): string {
  if (r.metric === "max_reps_bodyweight") return `${num(r.value)} Wdh.`;
  const load = r.load_kg === null ? "–" : `${num(r.load_kg)} kg`;
  const basis = r.load_basis === "per_implement" ? " pro Hantel" : "";
  return r.reps === null ? `${load}${basis}` : `${load}${basis} × ${r.reps}`;
}

/** "Nächstes Mal: …" from the server's progression; nothing is computed. */
export function suggestionText(s: NonNullable<ArnoldRecap["suggestion"]>) {
  const weighed =
    s.next_load_kg !== null &&
    s.last_load_kg !== null &&
    s.next_load_kg !== s.last_load_kg;
  // Without a change the line says nothing and is left out.
  if (!weighed && s.next_reps === s.last_reps) return null;
  const hantel = s.load_basis === "per_implement" ? " pro Hantel" : "";
  const what = s.set_number
    ? `${s.exercise_name}, Satz ${s.set_number}:`
    : s.exercise_name;
  return weighed
    ? `Nächstes Mal: ${what} ${num(s.next_load_kg!)} kg${hantel} statt ${num(s.last_load_kg!)} kg`
    : `Nächstes Mal: ${what} ${s.next_reps} statt ${s.last_reps} Wiederholungen`;
}

function detailText(recap: ArnoldRecap): string | null {
  const parts =
    recap.kind === "run"
      ? [
          recap.run?.distance_m == null
            ? null
            : `${kmText(recap.run.distance_m / 1000)} km`,
          recap.run?.duration_s == null ? null : clock(recap.run.duration_s),
          recap.run?.pace_s_per_km == null
            ? null
            : `${clock(recap.run.pace_s_per_km)} /km`,
        ]
      : [
          `${recap.exercise_count} ${recap.exercise_count === 1 ? "Übung" : "Übungen"}`,
          `${recap.working_set_count} ${recap.working_set_count === 1 ? "Arbeitssatz" : "Arbeitssätze"}`,
        ];
  if (recap.from_watch) parts.push("Von der Uhr");
  return parts.filter((p) => p !== null).join(" · ") || null;
}

export function recapModel(view: ArnoldDashboardView): RecapModel | null {
  const recap = view.recap;
  if (!recap) return null;
  const goal = recap.week_goal;
  return {
    workoutId: recap.workout_id,
    kind: recap.kind === "run" ? "run" : "strength",
    title: `Geschafft: ${recap.title}`,
    detail: detailText(recap),
    lines: [
      ...recap.records.map(
        (r) => `Neuer Rekord: ${r.exercise_name} ${recordText(r)}`,
      ),
      ...(goal
        ? [
            `Wochenziel erreicht: ${goal.training_days} von ${goal.goal} Trainingstagen`,
          ]
        : []),
    ],
    suggestion: recap.suggestion ? suggestionText(recap.suggestion) : null,
    weekLoad: weekLoadText(recap.week_load),
    hint: weekLoadNote(recap.week_load) ?? restHintNote(recap.rest_hint),
  };
}

/** The sentence under the overview's head while an adjustment applies. */
export function adjustmentHint(view: ArnoldDashboardView): string | null {
  const a = view.adjustment;
  return a
    ? `Anpassung auf Zeit bis ${formatShortDay(a.end_date_local)}. Ab ${formatShortDay(a.normal_from)} gilt wieder dein normaler Plan.`
    : null;
}
