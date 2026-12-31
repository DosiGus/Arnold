/**
 * The consent to body data: the voluntary answers about the user's body, as
 * opposed to the watch's values (`health-consent.ts`). Without it Arnold
 * stores none of them and plans without. Given only by the user's click under
 * this text; revoking deletes the answers. Change text and version together.
 *
 * The legal review is still open and required before the public launch.
 */
import type { Person } from "./onboarding-contract.js";

export const BODY_CONSENT_TEXT_VERSION = "bd-1";

export const BODY_CONSENT_TEXT = [
  "Wenn du einwilligst, speichert Arnold die Körperangaben, die du machst: Alter, Geschlecht, Größe, Gewicht mit späteren Einträgen und Gewichtszielen sowie Bereiche, die du schonen willst. Daraus kann man auf deine Gesundheit schließen.",
  "Arnold nutzt sie nur für deinen Plan, deine Startgewichte und deine Auswertungen. Sie liegen in deinem Arnold-Konto in einer Datenbank in Frankfurt. Weil Arnold in ChatGPT läuft, gehen sie auch an OpenAI und können dort auch in den USA verarbeitet werden.",
  "Die Einwilligung ist freiwillig, Arnold plant auch ohne sie. Du kannst sie jederzeit in den Einstellungen oder im Chat mit „Lösch meine Körperangaben“ widerrufen. Arnold löscht die Angaben dann sofort, Kopien in internen Protokollen nach 30 Tagen. Der Widerruf gilt für die Zukunft.",
].join("\n\n");

/** The answers that need the consent. */
export const BODY_DATA_FIELDS = [
  "age_years",
  "sex",
  "height_cm",
  "body_weight_kg",
  "protect_areas",
  "protect_areas_temp",
] as const satisfies readonly (keyof Person)[];

/** Only a value needs the consent; removing one never does. */
export const statesBodyData = (person: object | undefined): boolean =>
  BODY_DATA_FIELDS.some((field) => {
    const value = (person as Record<string, unknown> | undefined)?.[field];
    return (
      value !== undefined &&
      value !== null &&
      !(Array.isArray(value) && value.length === 0)
    );
  });

/** An earlier text's consent stays valid until it is revoked. */
export const hasBodyConsent = (person: Person | undefined): boolean =>
  person?.body_consent !== undefined;

/** The person without body data and without the consent. */
export function withoutBodyData(person: Person): Person {
  const kept: Person = { ...person };
  for (const field of BODY_DATA_FIELDS) delete kept[field];
  delete kept.body_consent;
  return kept;
}

export const BODY_CONSENT_REQUIRED_DE =
  "Für Körperangaben braucht Arnold zuerst deine Einwilligung. Du gibst sie in der Arnold-Karte: in der Einrichtung unter „Genauer machen“, danach in den Einstellungen.";
