/**
 * One user's setup sessions in Postgres.
 *
 * Each session is one JSON document with an optimistic revision: an update
 * built on an older revision is refused instead of overwriting. The session
 * and its audit events are written in one transaction, so an interruption
 * leaves either both or neither.
 */
import {
  ONBOARDING_RETENTION_MS,
  OnboardingRecordSchema,
  RepositoryConflictError,
  keepStoredSecrets,
  withExtraToken,
  type HealthNoticeRow,
  type OnboardingRecord,
  type OnboardingStateRepository,
} from "../onboarding/repository.js";
import type { AuditEvent } from "../workout/infrastructure.js";
import type { Database, Queryable } from "./database.js";
import { forgetRequestReads, readOncePerRequest } from "./request-reads.js";
import { appendAudit } from "./store.js";

const parse = (raw: unknown) => OnboardingRecordSchema.parse(raw);

export class PostgresOnboardingRepository implements OnboardingStateRepository {
  readonly durability = "distributed" as const;
  readonly auditInTransaction = true;

  constructor(
    private readonly db: Database,
    private readonly userId: string,
  ) {}

  private run<T>(work: (client: Queryable) => Promise<T>) {
    return this.db.asUser(this.userId, work);
  }

  /**
   * A change of a session. What this request read before is dropped first
   * and again afterwards, so no reader gets a record older than the write.
   */
  private async change<T>(work: (client: Queryable) => Promise<T>) {
    forgetRequestReads(this);
    try {
      return await this.run(work);
    } finally {
      forgetRequestReads(this);
    }
  }

  /** A stored record, fetched once per request and parsed for every reader. */
  private async once(
    key: string,
    fetch: (client: Queryable) => Promise<unknown>,
  ) {
    const raw = await readOncePerRequest(this, key, () => this.run(fetch));
    return raw === undefined ? undefined : parse(raw);
  }

  private async raw(client: Queryable, text: string, values: unknown[]) {
    return (await client.query<{ record: unknown }>(text, values)).rows[0]
      ?.record;
  }

  private async load(client: Queryable, sessionId: string, lock = false) {
    const row = (
      await client.query<{ record: unknown }>(
        `select record from arnold.onboarding_sessions
          where user_id = $1 and onboarding_session_id = $2${lock ? " for update" : ""}`,
        [this.userId, sessionId],
      )
    ).rows[0];
    return row ? parse(row.record) : undefined;
  }

  private async store(
    client: Queryable,
    record: OnboardingRecord,
    insert: boolean,
  ) {
    const values = [
      this.userId,
      record.session.onboarding_session_id,
      record.owner_subject,
      record.session.status,
      record.session.revision,
      record.session.expires_at_utc,
      record.session.updated_at_utc,
      JSON.stringify(record),
    ];
    await client.query(
      insert
        ? `insert into arnold.onboarding_sessions
             (user_id, onboarding_session_id, owner_subject, status, revision, expires_at, updated_at, record)
           values ($1, $2, $3, $4, $5, $6, $7, $8)`
        : `update arnold.onboarding_sessions
              set owner_subject = $3, status = $4, revision = $5,
                  expires_at = $6, updated_at = $7, record = $8
            where user_id = $1 and onboarding_session_id = $2`,
      values,
    );
  }

  createSession(record: OnboardingRecord, audit: readonly AuditEvent[] = []) {
    const parsed = parse(record);
    return this.change(async (client) => {
      if (await this.load(client, parsed.session.onboarding_session_id))
        throw new RepositoryConflictError(
          "Diese Einrichtungssitzung existiert bereits.",
        );
      await this.store(client, parsed, true);
      await appendAudit(client, this.userId, audit);
      return structuredClone(parsed);
    });
  }

  getSession(sessionId: string) {
    return this.once(`session:${sessionId}`, (client) =>
      this.raw(
        client,
        `select record from arnold.onboarding_sessions
          where user_id = $1 and onboarding_session_id = $2`,
        [this.userId, sessionId],
      ),
    );
  }

  updateSession(
    record: OnboardingRecord,
    expectedRevision: number,
    audit: readonly AuditEvent[] = [],
    recordHealthNotice?: HealthNoticeRow,
  ) {
    const parsed = parse(record);
    return this.change(async (client) => {
      const current = await this.load(
        client,
        parsed.session.onboarding_session_id,
        true,
      );
      if (!current)
        throw new RepositoryConflictError(
          "Diese Einrichtungssitzung existiert nicht mehr.",
        );
      if (current.session.revision !== expectedRevision)
        throw new RepositoryConflictError();
      // Identity and creation time are immutable; a token may never be
      // swapped on an existing session (session fixation).
      if (
        current.token_fingerprint !== parsed.token_fingerprint ||
        current.owner_subject !== parsed.owner_subject ||
        current.session.created_at_utc !== parsed.session.created_at_utc
      )
        throw new RepositoryConflictError(
          "Identität einer Einrichtungssitzung ist unveränderlich.",
        );
      const next = parse(keepStoredSecrets(current, parsed));
      await this.store(client, next, false);
      await appendAudit(client, this.userId, audit);
      if (recordHealthNotice)
        // Same transaction as the session. One row per text version; a
        // repeat of the same version keeps the first confirmation.
        await client.query(
          `insert into arnold.health_notice_acknowledgements
             (user_id, text_version, acknowledged_at_utc, adult_confirmed)
           values ($1, $2, $3, $4)
           on conflict (user_id, text_version) do nothing`,
          [
            this.userId,
            recordHealthNotice.text_version,
            recordHealthNotice.acknowledged_at_utc,
            recordHealthNotice.adult_confirmed,
          ],
        );
      return next;
    });
  }

  /** This user's confirmation of one text version (own table, RLS). */
  findHealthNotice(_owner: string, textVersion: string) {
    return this.run(async (client) => {
      const row = (
        await client.query<{
          text_version: string;
          acknowledged_at_utc: string;
          adult_confirmed: boolean;
        }>(
          `select text_version, acknowledged_at_utc, adult_confirmed
             from arnold.health_notice_acknowledgements
            where user_id = $1 and text_version = $2`,
          [this.userId, textVersion],
        )
      ).rows[0];
      return row?.adult_confirmed
        ? ({
            text_version: row.text_version,
            acknowledged_at_utc: row.acknowledged_at_utc,
            adult_confirmed: true,
          } satisfies HealthNoticeRow)
        : undefined;
    });
  }

  expireSession(sessionId: string) {
    return this.change(async (client) => {
      const current = await this.load(client, sessionId, true);
      if (!current) return undefined;
      const next = parse({
        ...current,
        session: {
          ...current.session,
          status: "EXPIRED",
          handoff_status: "not_ready",
          revision: current.session.revision + 1,
        },
      });
      await this.store(client, next, false);
      return next;
    });
  }

  findLatestByOwner(owner: string) {
    return this.once(`latest:${owner}`, (client) =>
      this.raw(
        client,
        `select record from arnold.onboarding_sessions
          where user_id = $1 and owner_subject = $2
          order by updated_at desc, revision desc limit 1`,
        [this.userId, owner],
      ),
    );
  }

  findLatestCompletedByOwner(owner: string) {
    return this.once(`completed:${owner}`, (client) =>
      this.raw(
        client,
        `select record from arnold.onboarding_sessions
          where user_id = $1 and owner_subject = $2 and status = 'COMPLETED'
          order by updated_at desc, revision desc limit 1`,
        [this.userId, owner],
      ),
    );
  }

  addToken(sessionId: string, fingerprint: string) {
    return this.change(async (client) => {
      const current = await this.load(client, sessionId, true);
      if (!current)
        throw new RepositoryConflictError(
          "Diese Einrichtungssitzung existiert nicht mehr.",
        );
      const next = parse(withExtraToken(current, fingerprint));
      await this.store(client, next, false);
      return next;
    });
  }

  /** Drops this user's expired, uncompleted sessions past their grace period. */
  purge(now: Date) {
    return this.change(async (client) => {
      const result = await client.query(
        `delete from arnold.onboarding_sessions
          where user_id = $1 and status <> 'COMPLETED'
            and expires_at <= $2`,
        [this.userId, new Date(now.getTime() - ONBOARDING_RETENTION_MS)],
      );
      return result.rowCount ?? 0;
    });
  }
}
