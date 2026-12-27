/**
 * The copy of the user's own data (`export_arnold_data`): a card cannot save
 * a file, so the button opens Arnold's download page in the browser. The link
 * comes only in `_meta.arnold`, never to the model, and works for minutes;
 * an expired one is replaced on the click.
 */
import { Alert } from "@openai/apps-sdk-ui/components/Alert";
import { Button } from "@openai/apps-sdk-ui/components/Button";
import { useState } from "react";
import { DataLLM, useOpenExternal } from "skybridge/web";
import {
  DataExportPublicSchema,
  type DataExportLink,
} from "../../shared/account-contract.js";
import { ArnoldCallError, useArnoldTool } from "../arnold-client.js";
import { accountErrorText, dataExportLink } from "../model/settings.js";
import { expired } from "../model/watches.js";
import { Box, Card, Note } from "./card-kit.js";

export function DataCopyButton({
  initial = null,
  color = "secondary",
}: {
  initial?: DataExportLink | null;
  color?: "primary" | "secondary";
}) {
  const request = useArnoldTool("export_arnold_data", DataExportPublicSchema);
  const openExternal = useOpenExternal();
  const [link, setLink] = useState(initial);
  const [opened, setOpened] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const open = async () => {
    setError(null);
    try {
      let usable = link && !expired(link.expires_at, Date.now()) ? link : null;
      if (!usable) {
        const { arnold } = await request.callWithMeta();
        usable = dataExportLink(arnold);
        setLink(usable);
      }
      if (!usable) {
        setError("Das Herunterladen ist gerade nicht möglich.");
        return;
      }
      openExternal(usable.url, { redirectUrl: false });
      setOpened(true);
    } catch (e) {
      setError(
        e instanceof ArnoldCallError
          ? accountErrorText(e.code, e.message)
          : "Das Herunterladen ist hier gerade nicht möglich.",
      );
    }
  };
  return (
    <>
      {error && <Alert color="danger" variant="soft" title={error} />}
      <Button
        color={color}
        variant={color === "primary" ? "solid" : "soft"}
        block
        loading={request.pending}
        onClick={() => void open()}
      >
        Meine Daten herunterladen
      </Button>
      {opened && !error && (
        <Note>
          Weiter geht es im Browser. Hat sich nichts geöffnet, tippe noch
          einmal.
        </Note>
      )}
    </>
  );
}

/** The chat card behind "Ich möchte eine Kopie meiner Daten". */
export function DataCopyCard({
  link,
  onBack,
}: {
  link: DataExportLink | null;
  onBack: () => void;
}) {
  return (
    <DataLLM content="Datenkopie-Karte: Knopf zum Herunterladen der eigenen Daten. Die Inhalte stehen nicht in der Karte.">
      <Card title="Deine Datenkopie" onBack={onBack}>
        <Box>
          <p className="m-0">
            Du bekommst alles, was Arnold über dich speichert, als eine Datei:
            Pläne, Trainings, Läufe, deine Angaben und Messwerte.
          </p>
          <p className="m-0 text-sm text-secondary">
            Der Download öffnet sich in deinem Browser. Die Datei enthält auch
            Gesundheitsdaten, lade sie nur auf ein eigenes Gerät.
          </p>
          <DataCopyButton initial={link} color="primary" />
        </Box>
      </Card>
    </DataLLM>
  );
}
