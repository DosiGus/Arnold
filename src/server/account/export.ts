/**
 * The copy of a user's own data ("Datenkopie"): everything Arnold stores
 * about one account, as one JSON file.
 *
 * Which tables belong to it comes from STORED_DATA_TABLES, the same table as
 * behind "Was speichert ihr über mich?", so a new table with user data is in
 * the copy as soon as it is in that answer (a test compares both with the
 * database). Rows are read as the user, so row level security applies here
 * too, and are written as the database holds them: unknown stays null, dates
 * stay the stored local dates.
 */
import { createHash, randomBytes } from "node:crypto";
import { once } from "node:events";
import { createGzip } from "node:zlib";
import {
  STORED_DATA_TABLES,
  type StoredDataItem,
} from "../../shared/account-contract.js";
import type { Database, Queryable } from "../db/database.js";

export const EXPORT_FORMAT = "arnold-datenkopie/1";
export const EXPORT_LINK_TTL_MS = 10 * 60 * 1000;
/** A phone may fetch a file more than once until it is saved. */
export const EXPORT_LINK_USES = 5;

/**
 * Tables the server role cannot read: open watch pairings, which hold
 * hashed codes, the watch model and the time zone until they expire and are
 * pruned. The file says so.
 */
export const EXPORT_UNREADABLE_TABLES: readonly string[] = ["watch_pairings"];

/**
 * Check values of credentials, as paths into the row. They say nothing about
 * the user, and a copy that gets lost must not carry them.
 */
export const EXPORT_SECRET_PATHS: Readonly<
  Record<string, readonly (readonly string[])[]>
> = {
  watch_devices: [["token_hash"]],
  onboarding_sessions: [
    ["record", "token_fingerprint"],
    ["record", "extra_token_fingerprints"],
  ],
};

/** Internal columns: the owner is named once, `seq` is only a sort key. */
const INTERNAL_PATHS: readonly (readonly string[])[] = [["user_id"], ["seq"]];

/** What orders the rows of a table; the first column it has. */
const ORDER_COLUMNS = [
  "seq",
  "local_date",
  "recorded_at",
  "started_at_utc",
  "created_at",
  "updated_at",
];

const BATCH_ROWS = 200;

const digest = (token: string) =>
  createHash("sha256").update(token).digest("base64url");

/**
 * Short-lived links to the download. The browser that opens one has no login,
 * so the link is the proof: 256 random bits, issued only for the user of a
 * verified request, handed only to the card. Kept as hashes in memory; a
 * restart forgets them and the user asks again.
 */
export class ExportLinks {
  private readonly links = new Map<
    string,
    { userId: string; expiresAtMs: number; uses: number }
  >();
  constructor(private readonly now: () => number = Date.now) {}

  /** A new link code for this user; an earlier one stops working. */
  issue(userId: string): { code: string; expiresAt: string } {
    this.forget(userId);
    const code = randomBytes(32).toString("base64url");
    const expiresAtMs = this.now() + EXPORT_LINK_TTL_MS;
    this.links.set(digest(code), { userId, expiresAtMs, uses: 0 });
    return { code, expiresAt: new Date(expiresAtMs).toISOString() };
  }

  /** Whether the code still works. Does not count as a use. */
  valid(code: string): boolean {
    return this.live(code) !== undefined;
  }

  /** The user the code was issued for, or undefined. Counts one use. */
  redeem(code: string): string | undefined {
    const link = this.live(code);
    if (!link) return undefined;
    link.uses += 1;
    return link.userId;
  }

  /** Ends the user's link and drops expired ones. */
  forget(userId: string): void {
    for (const [key, link] of this.links)
      if (link.userId === userId || link.expiresAtMs <= this.now())
        this.links.delete(key);
  }

  private live(code: string) {
    const link = this.links.get(digest(code));
    return link && link.expiresAtMs > this.now() && link.uses < EXPORT_LINK_USES
      ? link
      : undefined;
  }
}

/** `to_jsonb` of a row without internal columns and check values. */
function rowExpression(table: string): string {
  const paths = [...INTERNAL_PATHS, ...(EXPORT_SECRET_PATHS[table] ?? [])];
  return paths.reduce(
    (sql, path) => `${sql} #- '{${path.join(",")}}'`,
    "to_jsonb(t)",
  );
}

/** Rows of one table as JSON texts, in batches, so memory stays small. */
async function* rowsOf(
  client: Queryable,
  table: string,
  userId: string,
  orderBy: string | undefined,
): AsyncGenerator<string> {
  // Table and column names come from the constants above, never from outside.
  await client.query(
    `declare export_rows no scroll cursor for
       select (${rowExpression(table)})::text as row
         from arnold.${table} t where t.user_id = $1
         ${orderBy ? `order by t.${orderBy}` : ""}`,
    [userId],
  );
  for (;;) {
    const { rows } = await client.query<{ row: string }>(
      `fetch ${BATCH_ROWS} from export_rows`,
    );
    for (const { row } of rows) yield row;
    if (rows.length < BATCH_ROWS) break;
  }
  await client.query("close export_rows");
}

/**
 * The whole copy as gzipped JSON. Built before anything is sent: a failure
 * is an error page, never a file that looks complete and is not.
 */
export async function buildDataCopy(
  db: Database,
  userId: string,
  items: readonly StoredDataItem[],
  createdAt: Date,
): Promise<Buffer> {
  const gzip = createGzip();
  const chunks: Buffer[] = [];
  gzip.on("data", (chunk: Buffer) => chunks.push(chunk));
  const ended = once(gzip, "end");
  // Handled where it is awaited; without this a failed read below would
  // leave a second, unhandled rejection.
  ended.catch(() => {});
  const write = async (text: string) => {
    if (!gzip.write(text)) await once(gzip, "drain");
  };
  try {
    await db.asUser(userId, async (client) => {
      const columns = await client.query<{
        table_name: string;
        column_name: string;
      }>(
        `select table_name, column_name from information_schema.columns
          where table_schema = 'arnold' and column_name = any($1::text[])`,
        [ORDER_COLUMNS],
      );
      const orderOf = (table: string) =>
        ORDER_COLUMNS.find((name) =>
          columns.rows.some(
            (c) => c.table_name === table && c.column_name === name,
          ),
        );
      const head = {
        format: EXPORT_FORMAT,
        erstellt_am: createdAt.toISOString(),
        nutzerkennung: userId,
        hinweise: [
          "Diese Datei enthält alles, was Arnold über dich gespeichert hat, auch Gesundheitsdaten. Bewahre sie sicher auf.",
          "null heißt: unbekannt oder nicht angegeben. Zeiten mit Z oder +00:00 sind Weltzeit (UTC), Felder mit local sind dein Kalendertag oder deine Ortszeit.",
          "Verworfene Einträge sind am Feld status zu erkennen.",
          "Nicht enthalten: Prüfwerte der Zugänge von Uhr und Karten, kurzlebige Kopplungsvorgänge der Uhr und deine E-Mail-Adresse. Die kennt nur der Login-Dienst WorkOS.",
          "Nicht bei Arnold gespeichert: deine Chats in ChatGPT und deine Aktivitäten in Garmin Connect.",
        ],
      };
      await write(
        `${JSON.stringify(head, null, 1).slice(0, -2)},\n "daten": {`,
      );
      let firstItem = true;
      for (const item of items) {
        const about = {
          bezeichnung: item.label,
          inhalt: item.contains,
          aufbewahrung: item.kept,
        };
        await write(
          `${firstItem ? "" : ","}\n${JSON.stringify(item.key)}: ${JSON.stringify(about).slice(0, -1)},"tabellen":{`,
        );
        firstItem = false;
        let firstTable = true;
        for (const table of STORED_DATA_TABLES[item.key]) {
          if (EXPORT_UNREADABLE_TABLES.includes(table)) continue;
          await write(`${firstTable ? "" : ","}\n${JSON.stringify(table)}:[`);
          firstTable = false;
          let firstRow = true;
          for await (const row of rowsOf(
            client,
            table,
            userId,
            orderOf(table),
          )) {
            await write(`${firstRow ? "" : ","}\n${row}`);
            firstRow = false;
          }
          await write("]");
        }
        await write("}}");
      }
      await write("\n}}\n");
    });
    gzip.end();
    await ended;
    return Buffer.concat(chunks);
  } catch (error) {
    gzip.destroy();
    throw error;
  }
}
