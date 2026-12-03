/**
 * The health notice of the setup (planner v2, D-162, D-170).
 *
 * It asks no health question and makes no medical claim: it points to a doctor
 * where one belongs and confirms adulthood. Only the text version and the time
 * of the confirmation are stored, never a health detail. Text and version
 * change together: a changed text asks for a new confirmation.
 *
 * The legal review of this text is still open (D-171) and is required before
 * the public launch.
 */
export const HEALTH_NOTICE_TEXT_DE =
  "Bei bekannter Herz-, Stoffwechsel- oder Nierenerkrankung oder bei Beschwerden beim Sport bitte vorher ärztlich abklären.";

export const HEALTH_NOTICE_ADULT_DE = "Ich bin mindestens 18 Jahre alt.";

export const HEALTH_NOTICE_TEXT_VERSION = "hn-1";
