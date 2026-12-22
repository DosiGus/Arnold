/**
 * Garmin watch tools for signed-in users (UMSETZUNG §5, §8; 07 D-07, D-26).
 *
 * pair_garmin_watch has two stages, like delete_arnold_account: without a
 * token it shows the card (watch model, time) and issues a short-lived
 * confirmation token that travels only in _meta, so the model cannot pair on
 * its own; the card sends it back on the user's click. A wrong or expired
 * code counts as a failed attempt: at most five per account and hour, in
 * memory (07 D-15). The user always comes from the verified context.
 */
import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import type { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import { currentArnoldContext } from "./auth/guarded-server.js";
import type { DatabaseArnoldRuntime } from "./db/runtime.js";
import { failureText, recoveryFor } from "../shared/write-recovery.js";
import {
  ListGarminWatchesSchema,
  PairGarminWatchConfirmMetaSchema,
  PairGarminWatchInputSchema,
  PairGarminWatchPairedSchema,
  PairGarminWatchResponseSchema,
  SetGarminHealthConsentInputSchema,
  SetGarminHealthConsentResponseSchema,
  UnpairGarminWatchInputSchema,
  UnpairGarminWatchResponseSchema,
  normalizeWatchUserCode,
} from "../shared/watch-contract.js";
import { HEALTH_CONSENT_TEXT_VERSION } from "../shared/health-consent.js";
import { accountLabel, formatUserCode, sha256 } from "./watch/pairing.js";
import { HEALTH_SCOPE } from "./watch/health.js";
import { HEART_RATE_TARGETS } from "./workout/body-values.js";

export const PAIRING_CONFIRMATION_TTL_MS = 5 * 60 * 1000;
/**
 * Version of the health consent text (card hint and /datenschutz, approved
 * in 03 M077). A new consent must name it; an earlier consent stays valid.
 */
export { HEALTH_CONSENT_TEXT_VERSION };

export const PAIRING_FAILURES_PER_HOUR = 5;

class WatchToolError extends Error {
  constructor(
    readonly code: string,
    message: string,
    readonly retryable = false,
  ) {
    super(message);
  }
}

const digest = (value: string) => createHash("sha256").update(value).digest();

/** Pending confirmations and failed attempts, per server process. */
class PairingState {
  private failures = new Map<string, number[]>();
  private pending = new Map<
    string,
    { digest: Buffer; code: string; timezone: string; expiresAtMs: number }
  >();
  constructor(private readonly now: () => number = Date.now) {}

  private recent(userId: string) {
    const since = this.now() - 3_600_000;
    const kept = (this.failures.get(userId) ?? []).filter((t) => t > since);
    if (kept.length) this.failures.set(userId, kept);
    else this.failures.delete(userId);
    return kept;
  }

  fail(userId: string): void {
    this.failures.set(userId, [...this.recent(userId), this.now()]);
  }

  /** Five failed attempts in the last hour lock further attempts. */
  blocked(userId: string): boolean {
    return this.recent(userId).length >= PAIRING_FAILURES_PER_HOUR;
  }

  issue(userId: string, code: string, timezone: string, expiresAtMs: number) {
    const token = randomBytes(32).toString("base64url");
    this.pending.set(userId, {
      digest: digest(token),
      code,
      timezone,
      expiresAtMs: Math.min(
        expiresAtMs,
        this.now() + PAIRING_CONFIRMATION_TTL_MS,
      ),
    });
    return token;
  }

  /** Consumes the token; only for this user, this code and this time zone. */
  redeem(userId: string, token: string, code: string, timezone: string) {
    const entry = this.pending.get(userId);
    const valid =
      entry !== undefined &&
      entry.expiresAtMs > this.now() &&
      entry.code === code &&
      entry.timezone === timezone &&
      timingSafeEqual(entry.digest, digest(token));
    if (!valid)
      throw new WatchToolError(
        "CONFIRMATION_INVALID",
        "Die Bestätigung ist ungültig oder abgelaufen. Es wurde nichts gekoppelt. Bitte den Code in der Karte erneut bestätigen.",
      );
    this.pending.delete(userId);
  }
}

const states = new WeakMap<DatabaseArnoldRuntime, PairingState>();
const stateFor = (runtime: DatabaseArnoldRuntime) => {
  let state = states.get(runtime);
  if (!state) states.set(runtime, (state = new PairingState()));
  return state;
};

const validZone = (zone: string) => {
  try {
    new Intl.DateTimeFormat("en", { timeZone: zone });
    return true;
  } catch {
    return false;
  }
};

const invalidCode = () =>
  new WatchToolError(
    "VALIDATION_ERROR",
    "Dieser Code ist ungültig oder abgelaufen. Den Nutzer bitten, den Code auf der Uhr genau abzulesen oder auf der Uhr neu zu starten.",
  );

/** A failed watch tool as an MCP error with code and recovery. */
function watchToolFailure(error: unknown) {
  const known = error instanceof WatchToolError;
  const code = known ? error.code : "STORAGE_UNAVAILABLE";
  const retryable = known ? error.retryable : true;
  const recovery = recoveryFor(code, retryable);
  const message = known
    ? error.message
    : "Die Uhr-Verbindung ist gerade nicht erreichbar. Bitte gleich noch einmal versuchen.";
  return {
    isError: true as const,
    content: [
      { type: "text" as const, text: failureText(code, message, recovery) },
    ],
    _meta: { arnold: { code, retryable, recovery } },
  };
}

export function registerWatchTools(
  server: McpServer,
  runtime: DatabaseArnoldRuntime,
  /** The dashboard's current resource URI, which renders the confirmation. */
  resourceUri: string,
) {
  const context = () => {
    const caller = currentArnoldContext();
    if (!caller) throw new Error("Verifizierte Anmeldung erforderlich.");
    return caller;
  };
  server.registerTool(
    "pair_garmin_watch",
    {
      title: "Garmin-Uhr mit Arnold verbinden",
      inputSchema: PairGarminWatchInputSchema,
      outputSchema: PairGarminWatchResponseSchema,
      description:
        "Verbindet die Arnold-App auf einer Garmin-Uhr mit dem Konto. Nur wenn der Nutzer einen Code von seiner Uhr nennt. Mit user_code und timezone (IANA, z. B. Europe/Berlin) aufrufen: Das zeigt eine Karte mit Uhrenmodell zur Bestätigung. Verbunden wird erst, wenn der Nutzer in der Karte bestätigt; die Karte sendet dafür ein Bestätigungstoken. confirmation_token NIE selbst senden, raten oder aus dem Chat übernehmen.",
      annotations: {
        readOnlyHint: false,
        destructiveHint: false,
        idempotentHint: false,
        openWorldHint: false,
      },
      _meta: { ui: { resourceUri } },
    },
    async ({ user_code, timezone, confirmation_token }) => {
      try {
        const caller = context();
        await runtime.options.auth.assertActive(caller);
        const state = stateFor(runtime);
        if (state.blocked(caller.userId))
          throw new WatchToolError(
            "RATE_LIMITED",
            "Zu viele ungültige Codes in der letzten Stunde. Bitte später erneut versuchen.",
          );
        if (!validZone(timezone))
          throw new WatchToolError(
            "VALIDATION_ERROR",
            "Unbekannte Zeitzone. Eine IANA-Zeitzone wie Europe/Berlin angeben.",
          );
        const code = normalizeWatchUserCode(user_code);
        if (!code) {
          state.fail(caller.userId);
          throw invalidCode();
        }
        const codeHash = sha256(code);
        if (confirmation_token === undefined) {
          const preview = (
            await runtime.options.db.query<{
              device_label: string;
              expires_at: Date;
            }>("select * from arnold.preview_watch_pairing($1)", [codeHash])
          ).rows[0];
          if (!preview) {
            state.fail(caller.userId);
            throw invalidCode();
          }
          const confirm = PairGarminWatchConfirmMetaSchema.parse({
            stage: "confirm",
            device_label: preview.device_label,
            user_code: formatUserCode(code),
            requested_at: new Date().toISOString().replace(/\.\d{3}Z$/, "Z"),
            expires_at: preview.expires_at
              .toISOString()
              .replace(/\.\d{3}Z$/, "Z"),
            confirmation_token: state.issue(
              caller.userId,
              code,
              timezone,
              preview.expires_at.getTime(),
            ),
            timezone,
          });
          const {
            confirmation_token: _token,
            timezone: _zone,
            ...visible
          } = confirm;
          return {
            structuredContent: visible,
            content: [
              {
                type: "text" as const,
                text: `Die Karte zeigt die Uhr (${visible.device_label}). Verbunden wird erst nach dem Klick des Nutzers in der Karte. Das Bestätigungstoken nicht selbst senden.`,
              },
            ],
            _meta: { arnold: { pair_garmin_watch: confirm } },
          };
        }
        state.redeem(caller.userId, confirmation_token, code, timezone);
        const approved = await runtime.options.db.asUser(
          caller.userId,
          async (c) =>
            (
              await c.query<{ result: string; device_label: string | null }>(
                "select * from arnold.approve_watch_pairing($1, $2)",
                [codeHash, timezone],
              )
            ).rows[0],
        );
        if (approved?.result !== "approved" || !approved.device_label) {
          state.fail(caller.userId);
          throw invalidCode();
        }
        const paired = PairGarminWatchPairedSchema.parse({
          stage: "paired",
          device_label: approved.device_label,
        });
        return {
          structuredContent: paired,
          content: [
            {
              type: "text" as const,
              text: `${paired.device_label} ist mit Arnold verbunden. Die Uhr lädt den Plan in wenigen Sekunden.`,
            },
          ],
        };
      } catch (error) {
        return watchToolFailure(error);
      }
    },
  );
  server.registerTool(
    "list_garmin_watches",
    {
      title: "Verbundene Garmin-Uhren anzeigen",
      inputSchema: z.strictObject({}),
      outputSchema: ListGarminWatchesSchema,
      description:
        "Zeigt die Karte mit den verbundenen Garmin-Uhren (Verbindungsdatum, letzter Kontakt), der Kurzkennung des Kontos und dem Stand der Einwilligung für Messwerte. In der Karte kann der Nutzer eine Uhr trennen und die Einwilligung erteilen oder widerrufen.",
      annotations: {
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      },
      _meta: { ui: { resourceUri } },
    },
    async () => {
      try {
        const caller = context();
        await runtime.options.auth.assertActive(caller);
        const { rows, consent } = await runtime.options.db.asUser(
          caller.userId,
          async (c) => ({
            rows: (
              await c.query<{
                device_id: string;
                label: string;
                created_at: Date;
                last_used_at: Date | null;
              }>(
                `select device_id, label, created_at, last_used_at from arnold.watch_devices
                where user_id = $1 and status = 'active' order by created_at`,
                [caller.userId],
              )
            ).rows,
            consent: (
              await c.query<{
                text_version: string;
                readiness_hints: boolean | null;
              }>(
                `select text_version, readiness_hints from arnold.health_consents
                  where user_id = $1 and scope = $2 and revoked_at is null`,
                [caller.userId, HEALTH_SCOPE],
              )
            ).rows[0],
          }),
        );
        const iso = (d: Date) => d.toISOString().replace(/\.\d{3}Z$/, "Z");
        const data = ListGarminWatchesSchema.parse({
          account_label: accountLabel(caller.userId),
          health_consent: {
            granted: consent !== undefined,
            text_version: consent?.text_version ?? null,
            current_text_version: HEALTH_CONSENT_TEXT_VERSION,
            ...(consent?.readiness_hints === true
              ? { readiness_hints: true }
              : {}),
          },
          watches: rows.map((r) => ({
            device_id: r.device_id,
            label: r.label,
            paired_at: iso(r.created_at),
            last_used_at: r.last_used_at ? iso(r.last_used_at) : null,
          })),
        });
        return {
          structuredContent: data,
          content: [
            {
              type: "text" as const,
              text: `${data.watches.length} Garmin-Uhr(en) verbunden; Messwerte ${data.health_consent.granted ? "mit" : "ohne"} Einwilligung. Die Karte zeigt die Uhren; Trennen und Einwilligung nur auf ausdrücklichen Wunsch des Nutzers.`,
            },
          ],
        };
      } catch (error) {
        return watchToolFailure(error);
      }
    },
  );
  server.registerTool(
    "unpair_garmin_watch",
    {
      title: "Garmin-Uhr trennen",
      inputSchema: UnpairGarminWatchInputSchema,
      outputSchema: UnpairGarminWatchResponseSchema,
      description:
        "Trennt eine Garmin-Uhr vom Arnold-Konto; ihr Zugang gilt sofort nicht mehr. Gespeicherte Trainings bleiben. Nur auf ausdrücklichen Wunsch des Nutzers.",
      annotations: {
        readOnlyHint: false,
        destructiveHint: true,
        idempotentHint: true,
        openWorldHint: false,
      },
    },
    async ({ device_id }) => {
      try {
        const caller = context();
        await runtime.options.auth.assertActive(caller);
        const count = await runtime.options.db.asUser(
          caller.userId,
          async (c) =>
            (
              await c.query(
                `update arnold.watch_devices set status = 'revoked', revoked_at = now()
                  where user_id = $1 and device_id = $2 and status = 'active'`,
                [caller.userId, device_id],
              )
            ).rowCount ?? 0,
        );
        const data = UnpairGarminWatchResponseSchema.parse({
          device_id,
          unpaired: count === 1,
        });
        return {
          structuredContent: data,
          content: [
            {
              type: "text" as const,
              text: data.unpaired
                ? "Die Uhr ist getrennt."
                : "Zu dieser Kennung gibt es keine verbundene Uhr.",
            },
          ],
        };
      } catch (error) {
        return watchToolFailure(error);
      }
    },
  );
  server.registerTool(
    "set_garmin_health_consent",
    {
      title: "Einwilligung für Messwerte der Garmin-Uhr",
      inputSchema: SetGarminHealthConsentInputSchema,
      outputSchema: SetGarminHealthConsentResponseSchema,
      description: `Erteilt oder widerruft die Einwilligung, dass Arnold Messwerte der Garmin-Uhr (Puls, Kalorien, Body Battery, Stress und Ähnliches) zu Trainings speichert. Nur auf ausdrücklichen Wunsch des Nutzers. readiness_hints (nur beim Erteilen, nur auf ausdrücklichen Wunsch) schaltet zusätzlich Trainingsangebote aus den Tageswerten ein; ohne Angabe bleibt der Schalter aus, und eine erneuerte Einwilligung setzt ihn neu. Ein Widerruf löscht alle gespeicherten Messwerte sofort, auch die täglichen Gesundheitswerte aus Garmin Connect; die Trainings selbst bleiben. Ohne Einwilligung speichert Arnold keine Messwerte. Aktuelle Textversion: ${HEALTH_CONSENT_TEXT_VERSION}.`,
      annotations: {
        readOnlyHint: false,
        destructiveHint: true,
        idempotentHint: true,
        openWorldHint: false,
      },
    },
    async ({ granted, text_version, readiness_hints }) => {
      try {
        const caller = context();
        await runtime.options.auth.assertActive(caller);
        // Consent only to the text that is current now (fail closed);
        // revoking is always possible.
        if (granted && text_version !== HEALTH_CONSENT_TEXT_VERSION)
          throw new WatchToolError(
            "VALIDATION_ERROR",
            `Der Einwilligungstext hat die Version ${HEALTH_CONSENT_TEXT_VERSION}. Bitte dem Nutzer den aktuellen Text zeigen und mit dieser Version erneut bestätigen. Es wurde nichts geändert.`,
          );
        // The switch for training offers (W6-04b) belongs to a grant to the
        // current text; a revocation switches everything off.
        if (!granted && readiness_hints === true)
          throw new WatchToolError(
            "VALIDATION_ERROR",
            "Hinweise zum Training gibt es nur mit erteilter Einwilligung. Es wurde nichts geändert.",
          );
        const deleted = await runtime.options.db.asUser(
          caller.userId,
          async (c) => {
            if (granted) {
              await c.query(
                `insert into arnold.health_consents (user_id, scope, text_version, granted_at, revoked_at, readiness_hints)
                 values ($1, $2, $3, now(), null, $4)
                 on conflict (user_id, scope) do update set
                   text_version = excluded.text_version, granted_at = now(), revoked_at = null,
                   readiness_hints = excluded.readiness_hints`,
                [
                  caller.userId,
                  HEALTH_SCOPE,
                  HEALTH_CONSENT_TEXT_VERSION,
                  readiness_hints === true ? true : null,
                ],
              );
              return 0;
            }
            // Daily health values from Garmin Connect (UX-015). Deleted
            // here to count them; the trigger on the revocation below also
            // removes any that arrive in between.
            const daily =
              (
                await c.query(
                  "delete from arnold.health_daily where user_id = $1",
                  [caller.userId],
                )
              ).rowCount ?? 0;
            // Waits for an upload holding the consent row, then nothing
            // more can be stored; the stored values go in the same step.
            await c.query(
              `update arnold.health_consents set revoked_at = now(), readiness_hints = null
                where user_id = $1 and scope = $2 and revoked_at is null`,
              [caller.userId, HEALTH_SCOPE],
            );
            const strength =
              (
                await c.query(
                  "delete from arnold.workout_health where user_id = $1",
                  [caller.userId],
                )
              ).rowCount ?? 0;
            // Heart rate of runs (zones deleted, values set to null). First: with
            // the consent gone the database refuses any update of a row that
            // still holds a heart rate.
            const runs = await c.query<{ erased: number }>(
              "select arnold.erase_run_health() as erased",
            );
            // Calories and training effect the watch measured in runs; values
            // the user typed in stay. Counted only where the heart rate above
            // did not already count the run.
            const measured = await c.query<{ hr_status: string | null }>(
              `update arnold.runs
                  set calories_kcal = null, te_aerobic = null, te_anaerobic = null,
                      row_revision = row_revision + 1,
                      updated_at_utc = greatest(updated_at_utc,
                        to_char(now() at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'))
                where user_id = $1 and result_source = 'watch'
                  and (calories_kcal is not null or te_aerobic is not null
                       or te_anaerobic is not null)
                returning hr_status`,
              [caller.userId],
            );
            const runsWithoutHr = measured.rows.filter(
              (r) => r.hr_status !== "consent_revoked",
            ).length;
            // The time in a heart rate target is a reading of it as well.
            // Its run is counted above, with its heart rate.
            await c.query(
              `update arnold.run_segments
                  set time_in_target_s = null, row_revision = row_revision + 1,
                      updated_at_utc = greatest(updated_at_utc,
                        to_char(now() at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'))
                where user_id = $1 and time_in_target_s is not null
                  and target_type = any($2)`,
              [caller.userId, HEART_RATE_TARGETS],
            );
            return (
              strength + daily + runsWithoutHr + (runs.rows[0]?.erased ?? 0)
            );
          },
        );
        // Stored: the first daily values need not wait for the next overview.
        if (granted)
          runtime.options.dailyHealth?.onConsentGranted(caller.userId);
        const data = SetGarminHealthConsentResponseSchema.parse({
          granted,
          text_version: HEALTH_CONSENT_TEXT_VERSION,
          ...(granted && readiness_hints === true
            ? { readiness_hints: true }
            : {}),
          deleted_health_records: deleted,
        });
        return {
          structuredContent: data,
          content: [
            {
              type: "text" as const,
              text: granted
                ? "Einwilligung erteilt: Arnold speichert ab jetzt Messwerte der Uhr zu den Trainings."
                : `Einwilligung widerrufen: ${deleted} gespeicherte Messwert-Datensätze sind gelöscht, neue werden nicht gespeichert.`,
            },
          ],
        };
      } catch (error) {
        return watchToolFailure(error);
      }
    },
  );
}
