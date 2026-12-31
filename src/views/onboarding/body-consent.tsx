/**
 * The consent to body data in the cards: the text, then the user's click
 * (`set_body_data_consent`), and the links to the terms and the privacy page.
 */
import { Alert } from "@openai/apps-sdk-ui/components/Alert";
import { Badge } from "@openai/apps-sdk-ui/components/Badge";
import { Button } from "@openai/apps-sdk-ui/components/Button";
import { useState } from "react";
import { useOpenExternal } from "skybridge/web";
import { BODY_CONSENT_TEXT } from "../../shared/body-consent.js";
import { PRIVACY_PATH, TERMS_PATH } from "../../shared/health-notice.js";
import { arnoldOrigin } from "../exercise-motion.js";

/** The two pages open in the browser, like the copy of the own data. */
export function LegalLinks() {
  const openExternal = useOpenExternal();
  return (
    <div className="flex flex-wrap gap-x-4 gap-y-1 text-sm">
      {[
        ["Nutzungsbedingungen lesen", TERMS_PATH],
        ["Datenschutzhinweis lesen", PRIVACY_PATH],
      ].map(([label, path]) => (
        <button
          key={path}
          type="button"
          onClick={() =>
            openExternal(new URL(path!, arnoldOrigin || location.href).href, {
              redirectUrl: false,
            })
          }
          className="cursor-pointer py-1 text-left underline underline-offset-2 focus-visible:outline-2"
        >
          {label}
        </button>
      ))}
    </div>
  );
}

const ConsentText = () => (
  <p className="m-0 text-sm whitespace-pre-line text-secondary">
    {BODY_CONSENT_TEXT}
  </p>
);

export type BodyConsentAction = {
  pending: boolean;
  error: string | null;
  onGrant: () => void;
};

/** In front of the fields for body data, as long as there is no consent. */
export function BodyConsent({ pending, error, onGrant }: BodyConsentAction) {
  return (
    <>
      <ConsentText />
      {error && <Alert color="danger" variant="soft" title={error} />}
      <Button
        color="secondary"
        variant="soft"
        block
        loading={pending}
        onClick={onGrant}
      >
        Einwilligen und angeben
      </Button>
    </>
  );
}

/** The consent in the settings: its state, giving and revoking it. */
export function BodyConsentSettings({
  granted,
  stored,
  pending,
  done,
  error,
  onChange,
}: {
  granted: boolean;
  /** Body data is stored, possibly from before the consent existed. */
  stored: boolean;
  pending: boolean;
  done: string | null;
  error: string | null;
  onChange: (granted: boolean) => Promise<void>;
}) {
  const [confirm, setConfirm] = useState(false);
  return (
    <>
      <div className="flex items-center justify-between gap-3">
        <span className="text-secondary">Einwilligung</span>
        <Badge color={granted ? "success" : "secondary"} variant="soft" pill>
          {granted ? "Erteilt" : "Nicht erteilt"}
        </Badge>
      </div>
      <ConsentText />
      {done && <Alert color="success" variant="soft" title={done} />}
      {error && <Alert color="danger" variant="soft" title={error} />}
      {!granted && stored && (
        <span className="text-sm">
          Arnold hat noch Körperangaben aus der Zeit vor diesem Text. Willige
          ein oder lösche sie.
        </span>
      )}
      {!granted && !confirm && (
        <Button
          color="primary"
          block
          loading={pending}
          onClick={() => void onChange(true)}
        >
          Einwilligen
        </Button>
      )}
      {(granted || stored) &&
        (confirm ? (
          <>
            <span className="text-sm">
              Arnold löscht dann sofort Alter, Geschlecht, Größe, Gewicht mit
              allen Einträgen und Gewichtszielen sowie deine Schonbereiche. Dein
              Plan und deine Trainings bleiben.
            </span>
            <div className="grid auto-cols-fr grid-flow-col gap-2">
              <Button
                color="danger"
                variant="soft"
                block
                loading={pending}
                onClick={() =>
                  void onChange(false).then(() => setConfirm(false))
                }
              >
                Wirklich löschen
              </Button>
              <Button
                color="secondary"
                variant="ghost"
                block
                onClick={() => setConfirm(false)}
              >
                Abbrechen
              </Button>
            </div>
          </>
        ) : (
          <Button
            color="secondary"
            variant="soft"
            block
            onClick={() => setConfirm(true)}
          >
            {granted ? "Einwilligung widerrufen" : "Körperangaben löschen"}
          </Button>
        ))}
    </>
  );
}
