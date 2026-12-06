/**
 * How a run type is called on the card, as runners and coaches name it, and
 * what it is for. The catalog's own names stay for the engine and the watch;
 * the chat is told the card's names, so both say the same.
 */
import { RUN_TYPE_NAMES } from "../analytics/running/catalog.js";

export const RUN_CARD_TEXT: Record<
  keyof typeof RUN_TYPE_NAMES,
  { title: string; purpose: string }
> = {
  recovery: { title: "Regenerationslauf", purpose: "Zone 1, sehr locker" },
  base: { title: "Lockerer Dauerlauf", purpose: "Grundlagenausdauer, Zone 2" },
  long: { title: "Langer Dauerlauf", purpose: "Ausdauer, Zone 2" },
  progression: {
    title: "Progressiver Dauerlauf",
    purpose: "Locker starten, zum Ende schneller",
  },
  tempo: { title: "Tempodauerlauf", purpose: "Schwelle, Zone 4" },
  threshold_intervals: {
    title: "Schwellenintervalle",
    purpose: "Schwelle in Blöcken, Zone 4",
  },
  intervals: { title: "Intervalltraining", purpose: "VO₂max, Zone 5" },
  repetitions: {
    title: "Wiederholungsläufe",
    purpose: "Schnelligkeit, lange Pausen",
  },
  strides: {
    title: "Lauf mit Steigerungen",
    purpose: "Locker, am Ende kurze Steigerungen",
  },
  hills: { title: "Bergläufe", purpose: "Kraftausdauer bergauf" },
  fartlek: {
    title: "Tempowechsellauf",
    purpose: "Zügig und locker im Wechsel, Zone 2 bis 4",
  },
  run_walk: { title: "Lauf-Geh-Intervalle", purpose: "Einstieg, Zone 1 bis 2" },
  test: { title: "Testlauf", purpose: "Maximale Leistung über eine Distanz" },
  free: { title: "Freier Lauf", purpose: "Ohne Vorgabe" },
};

/**
 * A run's name on the card. The generic name (also with a weekday, "Grundlage
 * (Mittwoch)") becomes the card's title; a chosen name stays.
 */
export function runCardName(
  sessionName: string,
  runType: keyof typeof RUN_TYPE_NAMES,
): string {
  const generic = RUN_TYPE_NAMES[runType];
  const rest = sessionName.startsWith(generic)
    ? sessionName.slice(generic.length)
    : null;
  return rest !== null &&
    /^( \([A-Z][a-z]+\)|, zweite am [A-Z][a-z]+)?$/.test(rest)
    ? `${RUN_CARD_TEXT[runType].title}${rest}`
    : sessionName;
}
