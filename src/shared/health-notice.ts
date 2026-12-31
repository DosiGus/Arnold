/**
 * What the user confirms before Arnold makes or takes over a plan (planner
 * v2, D-162, D-170): the health notice, the minimum age and the terms of use.
 *
 * It asks no health question and makes no medical claim: it points to a doctor
 * where one belongs. Only the text version and the time of the confirmation
 * are stored, never a health detail. The version stands for all three
 * statements together: a changed text, a new edition of the terms or another
 * minimum age asks for a new confirmation.
 *
 * The consent to body data is separate and voluntary (`body-consent.ts`).
 *
 * The legal review of this text is still open (D-171) and is required before
 * the public launch.
 */
import { MIN_AGE_YEARS } from "./min-age.js";

export const HEALTH_NOTICE_TEXT_DE =
  "Bei bekannter Herz-, Stoffwechsel- oder Nierenerkrankung oder bei Beschwerden beim Sport bitte vorher ärztlich abklären.";

export const HEALTH_NOTICE_ADULT_DE = `Ich bin mindestens ${MIN_AGE_YEARS} Jahre alt.`;

export const TERMS_ACCEPTED_DE = "Ich stimme den Nutzungsbedingungen zu.";

/** Pages of Arnold's own address (`LEGAL_PAGES` in http.ts). */
export const TERMS_PATH = "/bedingungen";
export const PRIVACY_PATH = "/datenschutz";

/**
 * Raise it with every change of the texts above or of the terms themselves.
 * 1 was the notice and the age alone, 2 added the terms.
 */
const EDITION = 2;

/** Edition and minimum age, "hn-218"; the database allows digits only. */
export const HEALTH_NOTICE_TEXT_VERSION = `hn-${EDITION}${MIN_AGE_YEARS}`;
