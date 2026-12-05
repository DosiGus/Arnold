/**
 * The consent text approved by the owner (GAR-B7-01, 03 M077) and its
 * version. Shown before the user grants, so the click refers to this text;
 * the server accepts only the current version. Change both together. The
 * English text is on the privacy page (/datenschutz#garmin-watch).
 *
 * W6-04b: the text now also covers training offers from the daily values
 * (switch `readiness_hints`, off unless the user turns it on). An earlier
 * consent stays valid for what it covered until the user renews it; offers
 * need the current version and the switch.
 */
export const HEALTH_CONSENT_TEXT_VERSION = "2026-12-05";

export const HEALTH_CONSENT_TEXT =
  "Mit deiner Einwilligung speichert Arnold zu jedem Training von der Uhr deine Messwerte: Puls, Kalorien, Body Battery, Stress und Ruhepuls, und von Garmin Connect deine Tageswerte wie Schlaf, Herzfrequenzvariabilität und Ruhepuls. Das sind Gesundheitsdaten. Arnold nutzt sie, um sie dir zu deinen Trainings zu zeigen. Wenn du zusätzlich Hinweise zum Training einschaltest, vergleicht Arnold deine Tageswerte mit deinem eigenen Normalbereich und bietet dir an einem harten Trainingstag eine leichtere Einheit, einen Tausch oder eine Verschiebung an. Das ist nur ein Angebot: Arnold ändert nichts ohne dein Ja, und ein Nein merkt er sich für diese Einheit. Die Einwilligung ist freiwillig, die Hinweise sind es zusätzlich, und Arnold funktioniert auch ohne beides. Du kannst sie jederzeit hier widerrufen; Arnold löscht dann sofort alle gespeicherten Messwerte.";
