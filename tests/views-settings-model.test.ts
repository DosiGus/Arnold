/**
 * The settings screen's model (src/views/model/settings.ts): watch status
 * from list_garmin_watches, the confirmation tokens read only from
 * `_meta.arnold`, the second-step inputs, and plain error words.
 */
import { describe, expect, it } from "vitest";
import { DeleteAccountInputSchema } from "../src/shared/account-contract";
import {
  HEALTH_CONSENT_DAILY_TEXT,
  HEALTH_CONSENT_DAILY_TEXT_VERSION,
  HEALTH_CONSENT_TEXT,
  HEALTH_CONSENT_TEXT_VERSION,
} from "../src/shared/health-consent";
import {
  PairGarminWatchInputSchema,
  SetGarminHealthConsentInputSchema,
} from "../src/shared/watch-contract";
import {
  accountErrorText,
  consentDoneText,
  consentInput,
  consentStatus,
  deleteConfirmation,
  pairConfirmInput,
  pairConfirmation,
  planOnWatchText,
  watchCode,
  watchStatus,
} from "../src/views/model/settings";

const consent = {
  granted: false,
  text_version: null,
  current_text_version: "v1",
};

describe("watchStatus", () => {
  it("says not connected without a watch", () => {
    expect(
      watchStatus({
        account_label: "Arnold · ab12",
        watches: [],
        health_consent: consent,
      }),
    ).toEqual({ connected: false, label: null, deviceId: null });
  });

  it("names the watches and picks the newest to disconnect", () => {
    expect(
      watchStatus({
        account_label: "Arnold · ab12",
        health_consent: consent,
        watches: [
          {
            device_id: "d1",
            label: "Forerunner 255",
            paired_at: "2026-11-01T10:00:00Z",
            last_used_at: null,
          },
          {
            device_id: "d2",
            label: "Fenix 7",
            paired_at: "2026-11-20T10:00:00Z",
            last_used_at: null,
          },
        ],
      }),
    ).toEqual({
      connected: true,
      label: "Forerunner 255, Fenix 7",
      deviceId: "d2",
    });
  });
});

describe("pairing", () => {
  it("cleans the code from the watch", () => {
    expect(watchCode(" abcd-2345 ")).toBe("ABCD-2345");
    expect(watchCode("abc")).toBeNull();
  });

  it("reads the token only from _meta and sends it back with code and zone", () => {
    const confirm = {
      stage: "confirm",
      device_label: "Forerunner 265",
      user_code: "ABCD-2345",
      requested_at: "2026-11-26T10:00:00Z",
      expires_at: "2026-11-26T10:10:00Z",
      confirmation_token: "tok-123",
      timezone: "Europe/Berlin",
    };
    const c = pairConfirmation({ pair_garmin_watch: confirm });
    expect(c?.device_label).toBe("Forerunner 265");
    const input = pairConfirmInput(c!);
    expect(input).toEqual({
      user_code: "ABCD-2345",
      timezone: "Europe/Berlin",
      confirmation_token: "tok-123",
    });
    expect(PairGarminWatchInputSchema.safeParse(input).success).toBe(true);
    expect(pairConfirmation({})).toBeNull();
    const { confirmation_token: _t, ...noToken } = confirm;
    expect(pairConfirmation({ pair_garmin_watch: noToken })).toBeNull();
  });
});

describe("account deletion", () => {
  it("reads what would be deleted and the token from _meta", () => {
    const c = deleteConfirmation({
      delete_account: {
        stage: "confirm",
        summary: { stored_items: ["Trainingspläne", "Trainings"] },
        confirmation_token: "x".repeat(32),
        expires_at: "2026-11-26T10:10:00Z",
      },
    });
    expect(c?.summary.stored_items).toEqual(["Trainingspläne", "Trainings"]);
    expect(
      DeleteAccountInputSchema.safeParse({
        confirmation_token: c!.confirmation_token,
      }).success,
    ).toBe(true);
    expect(
      deleteConfirmation({ delete_account: { stage: "deleted" } }),
    ).toBeNull();
  });

  it("explains errors in plain words", () => {
    expect(accountErrorText("VALIDATION_ERROR", "x")).toMatch(
      /Code passt nicht/,
    );
    expect(accountErrorText("CONFIRMATION_INVALID", "x")).toMatch(/abgelaufen/);
    expect(accountErrorText("OTHER", "Fallback")).toBe("Fallback");
  });
});

describe("consent for the watch's health values", () => {
  const list = (granted: boolean, current: string) => ({
    account_label: "Arnold · ab12",
    watches: [],
    health_consent: {
      granted,
      text_version: granted ? current : null,
      current_text_version: current,
    },
  });

  it("offers a yes only for the text the card shows", () => {
    expect(consentStatus(list(false, HEALTH_CONSENT_TEXT_VERSION))).toEqual({
      granted: false,
      text: HEALTH_CONSENT_TEXT,
      version: HEALTH_CONSENT_TEXT_VERSION,
      outdated: false,
      offersPossible: false,
    });
    expect(consentStatus(list(false, "2099-01-01")).text).toBeNull();
  });

  it("shows the text with daily values, and the offers, only where they exist", () => {
    expect(
      consentStatus(list(true, HEALTH_CONSENT_DAILY_TEXT_VERSION)),
    ).toMatchObject({
      text: HEALTH_CONSENT_DAILY_TEXT,
      outdated: false,
      offersPossible: true,
    });
    expect(HEALTH_CONSENT_TEXT).not.toMatch(/Garmin Connect|Schlaf/);
    expect(HEALTH_CONSENT_DAILY_TEXT).toContain("Garmin Connect");
    for (const text of [HEALTH_CONSENT_TEXT, HEALTH_CONSENT_DAILY_TEXT])
      expect(text).toMatch(/gehen Werte.*auch an OpenAI/);
  });

  it("knows a consent to an earlier text", () => {
    const old = list(true, HEALTH_CONSENT_TEXT_VERSION);
    old.health_consent.text_version = "2026-12-05";
    expect(consentStatus(old)).toMatchObject({ granted: true, outdated: true });
  });

  it("names the shown text version on a yes, none on a revocation", () => {
    const yes = consentInput(true, { version: HEALTH_CONSENT_TEXT_VERSION });
    expect(SetGarminHealthConsentInputSchema.parse(yes)).toEqual({
      granted: true,
      text_version: HEALTH_CONSENT_TEXT_VERSION,
    });
    expect(consentInput(false, { version: "x" })).toEqual({ granted: false });
  });

  it("says what a revocation deleted", () => {
    expect(consentDoneText(false, 3)).toContain("3");
    expect(consentDoneText(false, 0)).not.toContain("0");
    expect(consentDoneText(true, 0)).toContain("Einwilligung erteilt");
  });

  it("claims a plan on the watch only when Arnold knows", () => {
    expect(planOnWatchText("delivered")).toBe("Dein Plan ist auf der Uhr.");
    expect(planOnWatchText("pending")).toContain("noch nicht");
    expect(planOnWatchText("unknown")).toBeNull();
    expect(planOnWatchText(undefined)).toBeNull();
  });
});
