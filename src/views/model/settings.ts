/**
 * The settings screen's watch and account parts on Arnold's account tools:
 * `list_garmin_watches`, `pair_garmin_watch` / `unpair_garmin_watch` and
 * `delete_arnold_account`.
 *
 * Pairing and deleting are two steps. The first call shows what would
 * happen; its confirmation token travels only in `_meta.arnold`, never to
 * the model. The card sends it back only after the user's click. Mapping
 * only, nothing is computed.
 */
import {
  DataExportLinkSchema,
  DeleteAccountConfirmSchema,
  type DataExportLink,
  type DeleteAccountResponse,
} from "../../shared/account-contract.js";
import type { ArnoldDashboardView } from "../../shared/arnold-view.js";
import {
  coversDailyValues,
  healthConsentText,
} from "../../shared/health-consent.js";
import {
  PairGarminWatchConfirmMetaSchema,
  type ListGarminWatches,
  type PairGarminWatchConfirmMeta,
} from "../../shared/watch-contract.js";

type WatchDelivery = ArnoldDashboardView["watch_delivery"];

export type WatchStatus = {
  connected: boolean;
  /** "Forerunner 265", or several joined; null without a watch. */
  label: string | null;
  /** The watch to disconnect; the newest one when there are several. */
  deviceId: string | null;
};

export function watchStatus(list: ListGarminWatches): WatchStatus {
  const newest = list.watches[list.watches.length - 1];
  return {
    connected: list.watches.length > 0,
    label: list.watches.length
      ? list.watches.map((w) => w.label).join(", ")
      : null,
    deviceId: newest?.device_id ?? null,
  };
}

export type ConsentStatus = {
  granted: boolean;
  /**
   * The text the server asks this account for; null when this card does not
   * know it: then no consent is offered (revoking always is).
   */
  text: string | null;
  /** The version of that text; a yes names it. */
  version: string;
  /** The stored consent refers to an earlier text. */
  outdated: boolean;
  /** Offers from daily values exist only for accounts that have them. */
  offersPossible: boolean;
};

export function consentStatus(list: ListGarminWatches): ConsentStatus {
  const { granted, text_version, current_text_version } = list.health_consent;
  return {
    granted,
    text: healthConsentText(current_text_version),
    version: current_text_version,
    outdated: granted && text_version !== current_text_version,
    offersPossible: coversDailyValues(current_text_version),
  };
}

/** The yes refers to the text on screen; a revocation needs no version. */
export const consentInput = (
  granted: boolean,
  status: Pick<ConsentStatus, "version">,
) => (granted ? { granted, text_version: status.version } : { granted });

export const consentDoneText = (granted: boolean, deleted: number) =>
  granted
    ? "Einwilligung erteilt: Arnold speichert ab jetzt Messwerte deiner Uhr."
    : deleted > 0
      ? `Einwilligung widerrufen. Gelöschte Messwert-Datensätze: ${deleted}.`
      : "Einwilligung widerrufen. Arnold speichert keine Messwerte mehr.";

/** The watch line for the plan; nothing unless Arnold knows it. */
export function planOnWatchText(
  delivery: WatchDelivery | undefined,
): string | null {
  if (delivery === "delivered") return "Dein Plan ist auf der Uhr.";
  if (delivery === "pending")
    return "Dein Plan ist noch nicht auf der Uhr. Öffne Arnold auf der Uhr.";
  return null;
}

/** The code as the watch shows it, cleaned; null when it cannot be one. */
export function watchCode(text: string): string | null {
  const t = text.trim().toUpperCase().replace(/\s+/g, "");
  return t.length >= 8 && t.length <= 12 ? t : null;
}

/** The first step's confirmation, read from `_meta.arnold`. */
export function pairConfirmation(
  arnold: Record<string, unknown>,
): PairGarminWatchConfirmMeta | null {
  const parsed = PairGarminWatchConfirmMetaSchema.safeParse(
    arnold.pair_garmin_watch,
  );
  return parsed.success ? parsed.data : null;
}

/** Second step: the same code and time zone, with the card's token. */
export const pairConfirmInput = (c: PairGarminWatchConfirmMeta) => ({
  user_code: c.user_code,
  timezone: c.timezone,
  confirmation_token: c.confirmation_token,
});

export type DeleteConfirmation = Extract<
  DeleteAccountResponse,
  { stage: "confirm" }
>;

/** The first step's confirmation, read from `_meta.arnold`. */
export function deleteConfirmation(
  arnold: Record<string, unknown>,
): DeleteConfirmation | null {
  const parsed = DeleteAccountConfirmSchema.safeParse(arnold.delete_account);
  return parsed.success ? parsed.data : null;
}

/** What a deletion cannot reach, under the list of what goes. */
export const DELETE_ELSEWHERE =
  "Nicht bei Arnold gespeichert und deshalb nicht dabei: deine Chats in ChatGPT und deine Aktivitäten in Garmin Connect.";
export const LOGIN_REMAINS =
  "Dein Login mit deiner E-Mail-Adresse bleibt beim Login-Dienst WorkOS bestehen. Schreib uns über „Hilfe und Kontakt“, dann löschen wir ihn.";

/** The download link of `export_arnold_data`, read from `_meta.arnold`. */
export function dataExportLink(
  arnold: Record<string, unknown>,
): DataExportLink | null {
  const parsed = DataExportLinkSchema.safeParse(arnold.data_export);
  return parsed.success ? parsed.data : null;
}

/** Plain words for the errors of the account tools. */
export function accountErrorText(code: string, fallback: string): string {
  switch (code) {
    case "VALIDATION_ERROR":
      return "Der Code passt nicht oder ist abgelaufen. Öffne Arnold auf der Uhr für einen neuen Code.";
    case "RATE_LIMITED":
      return "Zu viele falsche Codes. Bitte versuch es in einer Stunde noch einmal.";
    case "CONFIRMATION_INVALID":
      return "Die Bestätigung ist abgelaufen. Bitte noch einmal von vorn.";
    default:
      return fallback;
  }
}
