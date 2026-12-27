/**
 * Account tools for signed-in users: what Arnold stores, and deleting it.
 */
import { z } from "zod";
import type { McpServer } from "@modelcontextprotocol/server";
import { currentArnoldContext } from "../auth/guarded-server.js";
import { failureText, recoveryFor } from "../../shared/write-recovery.js";
import {
  DataExportLinkSchema,
  DataExportPublicSchema,
  DeleteAccountConfirmSchema,
  DeleteAccountDeletedSchema,
  DeleteAccountInputSchema,
  DeleteAccountPublicResponseSchema,
  StoredDataSchema,
} from "../../shared/account-contract.js";
import { logServerError } from "../tool-log.js";
import { DeletionConfirmationError } from "./deletion.js";
import { EXPORT_PATH } from "./export-page.js";
import { LoginRemovalError } from "./login-removal.js";
import type { DatabaseArnoldRuntime } from "../db/runtime.js";

export function registerAccountTools(
  server: McpServer,
  runtime: DatabaseArnoldRuntime,
  /** The dashboard's current resource URI, which renders the confirmation. */
  resourceUri: string,
  /** Arnold's public address, for the download link. */
  publicOrigin: string,
) {
  const context = () => {
    const caller = currentArnoldContext();
    if (!caller) throw new Error("Verifizierte Anmeldung erforderlich.");
    return caller;
  };
  server.registerTool(
    "get_arnold_stored_data",
    {
      inputSchema: z.strictObject({}),
      outputSchema: StoredDataSchema,
      description:
        "Zeigt, welche Daten Arnold über den Nutzer speichert, seit wann und wie lange. Nur Art, Anzahl und Datum, nie Inhalte. Für Fragen wie 'Was speichert ihr über mich?'.",
    },
    async () => {
      try {
        const data = StoredDataSchema.parse(
          await runtime.storedData(context()),
        );
        return {
          structuredContent: data,
          content: [
            {
              type: "text" as const,
              text: "Arnold speichert diese Arten von Daten. Dem Nutzer alle nennen und sagen, dass er alles als Datei bekommen kann (export_arnold_data); Anzahl 0 heißt, dass es dazu nichts gibt. Antworten mit seinen Daten gehen außerdem über ChatGPT an OpenAI.",
            },
          ],
        };
      } catch (error) {
        return accountToolFailure(error);
      }
    },
  );
  server.registerTool(
    "export_arnold_data",
    {
      inputSchema: z.strictObject({}),
      outputSchema: DataExportPublicSchema,
      description:
        "Wenn der Nutzer eine Kopie seiner Arnold-Daten möchte (Export, Datenauskunft als Datei). Zeigt eine Karte mit einem Knopf; der Download öffnet sich im Browser des Nutzers. Die Inhalte erscheinen nicht im Chat.",
      _meta: { ui: { resourceUri } },
    },
    async () => {
      try {
        const { code, expiresAt } = await runtime.prepareDataCopy(context());
        const url = new URL(EXPORT_PATH, publicOrigin);
        url.searchParams.set("code", code);
        const link = DataExportLinkSchema.parse({
          url: url.toString(),
          expires_at: expiresAt,
        });
        return {
          structuredContent: DataExportPublicSchema.parse({
            data_export: "ready",
            expires_at: expiresAt,
          }),
          content: [
            {
              type: "text" as const,
              text: "Die Karte zeigt den Knopf zum Herunterladen. Der Link gilt 10 Minuten; danach dieses Tool erneut aufrufen. Den Link kennt nur die Karte.",
            },
          ],
          _meta: { arnold: { data_export: link } },
        };
      } catch (error) {
        return accountToolFailure(error);
      }
    },
  );
  server.registerTool(
    "delete_arnold_account",
    {
      inputSchema: DeleteAccountInputSchema,
      outputSchema: DeleteAccountPublicResponseSchema,
      description:
        "Nur wenn der Nutzer ausdrücklich sein Arnold-Konto löschen will. Löschen entfernt alles, was Arnold speichert, auch alle Trainingspläne, Trainings und Sätze; das lässt sich nicht rückgängig machen. Ohne Token aufrufen: Das zeigt eine Karte mit allem, was gelöscht wird. Gelöscht wird erst, wenn der Nutzer in der Karte auf Löschen klickt; die Karte sendet dafür ein Bestätigungstoken. confirmation_token NIE selbst senden, raten oder aus dem Chat übernehmen. Vorher im Chat nachfragen, ob der Nutzer wirklich löschen will.",
      // The card renders the confirmation and sends the token on click.
      _meta: { ui: { resourceUri } },
    },
    async ({ confirmation_token }) => {
      try {
        const caller = context();
        if (confirmation_token === undefined) {
          const confirm = DeleteAccountConfirmSchema.parse(
            await runtime.prepareAccountDeletion(caller),
          );
          const { confirmation_token: _token, ...visible } = confirm;
          return {
            structuredContent: visible,
            content: [
              {
                type: "text" as const,
                text: `Die Karte zeigt, was gelöscht wird. Gelöscht wird erst nach dem Klick des Nutzers in der Karte. Das Bestätigungstoken nicht selbst senden.${confirm.summary.login_remains ? " Der Login bei WorkOS bleibt dabei bestehen; dem Nutzer das sagen." : ""}`,
              },
            ],
            _meta: { arnold: { delete_account: confirm } },
          };
        }
        const deleted = DeleteAccountDeletedSchema.parse(
          await runtime.deleteAccount(caller, confirmation_token),
        );
        return {
          structuredContent: deleted,
          content: [
            {
              type: "text" as const,
              text: "Arnold-Konto gelöscht. Alle bei Arnold gespeicherten Daten sind entfernt.",
            },
          ],
        };
      } catch (error) {
        return accountToolFailure(error);
      }
    },
  );
}

/** A failed account tool as an MCP error with code and recovery. */
export function accountToolFailure(error: unknown) {
  const known =
    error instanceof DeletionConfirmationError ||
    error instanceof LoginRemovalError;
  // Never silent: a wrong key would otherwise block every deletion unseen.
  if (error instanceof LoginRemovalError)
    logServerError("login removal failed", error);
  const code = known ? error.code : "STORAGE_UNAVAILABLE";
  const retryable = !known;
  const recovery = recoveryFor(code, retryable);
  const message = known
    ? error.message
    : "Die Kontodaten sind gerade nicht erreichbar. Bitte gleich noch einmal versuchen.";
  return {
    isError: true as const,
    content: [
      {
        type: "text" as const,
        text: failureText(code, message, recovery),
      },
    ],
    _meta: { arnold: { code, retryable, recovery } },
  };
}
