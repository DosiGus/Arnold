/**
 * The consent texts for the watch's health values and their versions. Shown
 * before the user grants, so the click refers to this text; the server
 * accepts only the version that is current for the account. Change text and
 * version together. The English text is on the privacy page
 * (/datenschutz#garmin-watch).
 *
 * There are two texts, because not every account has the same data: values
 * the watch app sends exist for everybody, daily values from Garmin Connect
 * only for the account the server fetches them for. The text for everybody
 * must not promise the latter, and a consent to it does not cover fetching
 * them (`coversDailyValues`). The switch for training offers
 * (`readiness_hints`) reads daily values, so it belongs to the second text.
 *
 * Both say that values shown or fetched in ChatGPT reach OpenAI.
 *
 * An earlier consent stays valid for what it covered until the user renews
 * it; offers need the current version and the switch.
 */

/** For everybody: values of recorded trainings and runs. */
export const HEALTH_CONSENT_TEXT_VERSION = "2026-12-22";
/** For the account with daily values from Garmin Connect. */
export const HEALTH_CONSENT_DAILY_TEXT_VERSION = "2026-12-22-tageswerte";

const WATCH_VALUES =
  "Wenn du einwilligst, speichert Arnold zu jedem Training und Lauf, den du mit der Arnold-App auf deiner Garmin-Uhr aufzeichnest, deine Messwerte: Puls (Verlauf, Durchschnitt, Höchstwert, Zeit in deinen Pulszonen und Zeit im Pulsziel eines Laufs), die Grenzen deiner Pulszonen, Kalorien, Body Battery, Stress und Ruhepuls vor und nach dem Training sowie Trainingseffekt und Erholungszeit, soweit deine Uhr sie liefert.";
const DAILY_VALUES =
  "Dazu holt Arnold deine Tageswerte aus Garmin Connect, wenn du die Übersicht öffnest: Ruhepuls, Stress, Body Battery, Herzfrequenzvariabilität, Schlaf, Atmung, Blutsauerstoff, Hauttemperatur, Schritte und Aktivität, Kalorien sowie Fitnesswerte wie VO2max und Trainingsbereitschaft, soweit Garmin sie bereitstellt.";
const HEALTH_DATA = "Das sind Gesundheitsdaten.";
const PURPOSE =
  "Arnold nutzt sie, um sie dir zu deinen Trainings zu zeigen und deine Anzeige für Belastung und Erholung zu berechnen. Die Werte liegen in deinem Arnold-Konto in einer Datenbank in Frankfurt. Weil Arnold in ChatGPT läuft, gehen Werte, die Arnold dir dort zeigt oder die ChatGPT für eine Antwort abruft, auch an OpenAI und können dort auch in den USA verarbeitet werden.";
const HINTS =
  "Wenn du zusätzlich Hinweise zum Training einschaltest, vergleicht Arnold deine Tageswerte mit deinem eigenen Normalbereich und bietet dir an einem harten Trainingstag eine leichtere Einheit, einen Tausch oder eine Verschiebung an. Das ist nur ein Angebot: Arnold ändert nichts ohne dein Ja, und ein Nein merkt er sich für diese Einheit. Die Hinweise sind keine medizinische Bewertung. Du kannst sie jederzeit wieder ausschalten.";
const VOLUNTARY =
  "Die Einwilligung ist freiwillig. Arnold funktioniert auch ohne sie; dann speichert Arnold dein Training ohne Messwerte. Du kannst sie jederzeit hier oder im Chat mit „Speichere keine Messwerte mehr“ widerrufen. Arnold löscht dann sofort alle gespeicherten Messwerte. Der Widerruf gilt für die Zukunft.";

/** Paragraphs are separated by an empty line. */
export const HEALTH_CONSENT_TEXT = [
  `${WATCH_VALUES} ${HEALTH_DATA}`,
  PURPOSE,
  VOLUNTARY,
].join("\n\n");
export const HEALTH_CONSENT_DAILY_TEXT = [
  `${WATCH_VALUES} ${DAILY_VALUES} ${HEALTH_DATA}`,
  PURPOSE,
  HINTS,
  VOLUNTARY,
].join("\n\n");

/** The version an account must agree to now. */
export const currentConsentVersion = (dailyValues: boolean): string =>
  dailyValues ? HEALTH_CONSENT_DAILY_TEXT_VERSION : HEALTH_CONSENT_TEXT_VERSION;

/** The text of a version this build can show; null for any other. */
export function healthConsentText(version: string): string | null {
  if (version === HEALTH_CONSENT_TEXT_VERSION) return HEALTH_CONSENT_TEXT;
  if (version === HEALTH_CONSENT_DAILY_TEXT_VERSION)
    return HEALTH_CONSENT_DAILY_TEXT;
  return null;
}

/**
 * Whether a stored consent covers daily values from Garmin Connect. Every
 * text before 2026-12-22 named them; since then only the second one does.
 */
export const coversDailyValues = (version: string): boolean =>
  version !== HEALTH_CONSENT_TEXT_VERSION;
