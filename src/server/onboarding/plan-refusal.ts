/**
 * What the card says when no plan fits the answers (Kevin 22.12.2026): which
 * answer stands in the way and how to change it, never only "check your
 * answers". The findings of the plan check arrive as lines "code: message";
 * a conflict of the planner as its code and its ways out.
 */
import { MIN_AGE_YEARS } from "../../shared/min-age.js";

/** Per finding the answer to change; the first match in this order is said. */
const REFUSAL_DE: readonly (readonly [readonly string[], string])[] = [
  [
    ["warning_sign_active"],
    "Du hast Beschwerden angegeben, die zuerst ärztlich geklärt werden sollten. Bestätige danach die Freigabe in der Einrichtung.",
  ],
  [["age_below_minimum"], `Arnold plant erst ab ${MIN_AGE_YEARS} Jahren.`],
  [
    ["race_beyond_half_marathon"],
    "Arnold plant Wettkämpfe bis zum Halbmarathon. Wähle als Laufziel höchstens einen Halbmarathon.",
  ],
  [
    ["no_rest_day"],
    "Deine Tage lassen keinen Ruhetag übrig. Nimm einen Trainingstag heraus oder lege einen Lauf auf einen Krafttag.",
  ],
  [
    ["days_total_exceeded"],
    "Krafttage und Läufe zusammen ergeben mehr Tage, als du insgesamt angegeben hast. Erhöhe die Tage pro Woche oder nimm einen Krafttag oder einen Lauf heraus.",
  ],
  [
    ["fixed_day_violated"],
    "Nicht alle Einheiten passen auf deine gewählten Wochentage. Wähle einen Wochentag dazu, nimm eine Einheit heraus oder stelle auf wechselnde Tage um.",
  ],
  [
    [
      "strength_sessions_mismatch",
      "run_sessions_mismatch",
      "fewer_days_than_skeleton",
    ],
    "Deine Zahl an Krafttagen und Läufen lässt sich so nicht auf die Woche verteilen. Ändere die Wochentage oder die Zahl der Krafttage und Läufe.",
  ],
  [
    ["equipment_impossible", "main_slot_unfilled"],
    "Für dein Training fehlen passende Geräte. Ergänze deine Geräte zuhause oder wähle zusätzlich das Studio.",
  ],
  [
    ["protect_area_high_load", "avoided_exercise"],
    "Ohne die Übungen, die du meiden oder schonen willst, bleibt nicht genug übrig. Nimm eine gemiedene Übung oder einen geschonten Bereich heraus oder ergänze Geräte.",
  ],
  [
    ["time_budget_exceeded"],
    "Das Training passt nicht in deine Zeit. Wähle eine längere Dauer je Einheit oder einen Krafttag mehr.",
  ],
  [
    [
      "hard_run_after_heavy_legs",
      "hard_run_before_heavy_legs",
      "hard_run_same_day_heavy_legs",
      "run_inside_heavy_leg_session",
      "long_run_next_to_heavy_legs",
      "long_run_before_heavy_legs",
      "leg_load_above_skeleton",
    ],
    "Läufe und Beintraining liegen an deinen Tagen zu dicht beieinander. Verschiebe einen Lauf, wähle einen Lauf weniger oder stelle auf wechselnde Tage um.",
  ],
];

/** Without a known cause it is not the user's answers: say so, offer a way. */
const UNKNOWN_DE =
  "Arnold hat für diese Angaben keinen Plan gefunden. Das liegt an Arnold, nicht an dir. Ändere die Zahl der Tage oder die Dauer und versuche es noch einmal.";

export function planRefusalText(details: readonly string[]): string {
  const codes = new Set(details.map((line) => line.split(":")[0]!.trim()));
  return (
    REFUSAL_DE.find(([known]) => known.some((code) => codes.has(code)))?.[1] ??
    UNKNOWN_DE
  );
}

/** What is still open, by name: "Es fehlt noch: Geräte zuhause." */
export function missingAnswersText(labels: readonly string[]): string {
  return labels.length
    ? `Für deinen Plan fehlt noch: ${labels.join(", ")}. Ergänze das in der Einrichtungskarte.`
    : "Für deinen Plan fehlen noch Angaben. Ergänze sie in der Einrichtungskarte.";
}
