/**
 * Storage for onboarding sessions.
 *
 * Onboarding state never touches the six Arnold tables. `CONFIG` says so
 * itself — `onboarding_storage: BACKEND_ONLY` — and the reason is structural:
 * setup answers are not training data, and they belong to a setup conversation
 * that may be abandoned.
 *
 * Two implementations:
 *
 *   - `InMemoryOnboardingRepository` for the fixture profile and tests.
 *   - `PostgresOnboardingRepository` (src/server/db/onboarding.ts) for real
 *     accounts.
 *
 * Both enforce the same two retention rules, because an abandoned setup must
 * not accumulate forever:
 *
 *   1. An expired session is returned as expired exactly once so the user can
 *      be told, and is then collectable.
 *   2. `purge` removes sessions whose grace period after expiry has passed.
 *      There is no path that keeps an orphaned draft indefinitely.
 *
 * The stored record carries a *hash* of the session secret, never the secret.
 * See `access.ts` for why.
 */
import { z } from "zod";
import {
  OnboardingProfileSchema,
  OnboardingSessionRecordSchema,
  type OnboardingSessionRecord,
} from "../../shared/onboarding-contract.js";
import {
  InProcessWriteCoordinator,
  type AuditEvent,
} from "../workout/infrastructure.js";

/**
 * A session plus the fields that must never leave the server.
 *
 * Keeping them in a separate wrapper rather than on `OnboardingSession` means
 * the public contract cannot accidentally serialise a token hash or an owner
 * subject into a tool result.
 */
export const OnboardingRecordSchema = z.strictObject({
  session: OnboardingSessionRecordSchema,
  /** SHA-256 of the session secret. The secret itself is never stored. */
  token_fingerprint: z.string().length(64),
  /**
   * Secrets handed out later for the same setup (a second card or chat), newest
   * last. Each one opens the setup just like the first; the first one stays
   * the setup's identity (see `setupBinding`).
   */
  extra_token_fingerprints: z.array(z.string().length(64)).max(16).optional(),
  /** The principal that created the session. A fixture subject before Task 007. */
  owner_subject: z.string().min(1),
  /** Request ids already applied, with the revision they produced. Idempotency. */
  applied: z.record(z.string(), z.number().int().positive()),
  /**
   * The answers the active plan was built from, kept when a finished setup is
   * changed, so the user can take the change back. Never leaves the server.
   */
  previous_answers: z
    .strictObject({
      /** The plan that was active then; another one makes this obsolete. */
      active_plan_version_id: z.string().nullable(),
      profile: OnboardingProfileSchema,
    })
    .optional(),
});
export type OnboardingRecord = z.infer<typeof OnboardingRecordSchema>;

/** How many extra secrets one setup keeps. The oldest is dropped beyond this. */
export const MAX_EXTRA_TOKENS = 8;

/** The record with one more secret, keeping only the newest few. */
export const withExtraToken = (
  record: OnboardingRecord,
  fingerprint: string,
): OnboardingRecord => ({
  ...record,
  extra_token_fingerprints: [
    ...(record.extra_token_fingerprints ?? []),
    fingerprint,
  ].slice(-MAX_EXTRA_TOKENS),
});

/**
 * The record a write may store: identity fields as they stand in storage.
 * Secrets are added only by `addToken`, so a write built on an older read can
 * neither drop a secret another card just received nor swap one in.
 */
export const keepStoredSecrets = (
  current: OnboardingRecord,
  next: OnboardingRecord,
): OnboardingRecord => {
  const { extra_token_fingerprints: _dropped, ...rest } = next;
  return current.extra_token_fingerprints
    ? { ...rest, extra_token_fingerprints: current.extra_token_fingerprints }
    : rest;
};

/** How long after expiry a record is kept before it is collectable. */
export const ONBOARDING_RETENTION_MS = 7 * 24 * 60 * 60 * 1000;

/**
 * What the health notice leaves behind (D-170, R-F109-04): the text version,
 * the time and that the user confirmed being an adult. Nothing else.
 */
export interface HealthNoticeRow {
  readonly text_version: string;
  readonly acknowledged_at_utc: string;
  readonly adult_confirmed: true;
}

export interface OnboardingStateRepository {
  /**
   * `memory` is per process, `local` survives a restart on one machine,
   * `distributed` would survive a multi-instance deployment. Reported to the
   * client so resumption is never overstated.
   */
  readonly durability: "memory" | "local" | "distributed";
  /**
   * `audit` is written together with the session where the backend can do so
   * in one transaction (`auditInTransaction`); otherwise the caller writes it.
   */
  createSession(
    record: OnboardingRecord,
    audit?: readonly AuditEvent[],
  ): Promise<OnboardingRecord>;
  getSession(sessionId: string): Promise<OnboardingRecord | undefined>;
  /**
   * Refuses when `expectedRevision` no longer matches the stored one. The
   * session and its audit events are stored together or not at all where
   * `auditInTransaction` is true.
   * `recordHealthNotice` rides along like `audit`: the same transaction, so
   * the confirmation exists exactly when the session update does (OR-10).
   */
  updateSession(
    record: OnboardingRecord,
    expectedRevision: number,
    audit?: readonly AuditEvent[],
    recordHealthNotice?: HealthNoticeRow,
  ): Promise<OnboardingRecord>;
  /**
   * True when `createSession`/`updateSession` store the audit events in the
   * same transaction as the session. Then the service must not append them a
   * second time.
   */
  readonly auditInTransaction: boolean;
  /**
   * The confirmation of one health notice text version this owner gave, if
   * any (D-170, I-24). Both backends keep it: Postgres in its own table, the
   * in-memory one next to the sessions, so the preview and browser tests in
   * planner v2 can meet the notice too (OR-15).
   */
  findHealthNotice(
    owner: string,
    textVersion: string,
  ): Promise<HealthNoticeRow | undefined>;
  /** Marks a session expired. Idempotent. */
  expireSession(sessionId: string): Promise<OnboardingRecord | undefined>;
  /**
   * The owner's most recently updated session, of any status. Only meaningful
   * where the owner is a verified account; see `OnboardingAccessControl.perOwner`.
   */
  findLatestByOwner(owner: string): Promise<OnboardingRecord | undefined>;
  /**
   * The owner's most recently updated completed setup (A1 K3: completed
   * setups stay stored). The planner profile of an account starts from it
   * once the setup is over (W3-06).
   */
  findLatestCompletedByOwner(
    owner: string,
  ): Promise<OnboardingRecord | undefined>;
  /**
   * Adds a secret, so a verified owner who opens the setup again (a new chat,
   * a second card) gets one of their own. Earlier secrets keep working, up to
   * `MAX_EXTRA_TOKENS`; the revision does not change.
   */
  addToken(sessionId: string, fingerprint: string): Promise<OnboardingRecord>;
  /** Drops records whose retention window has passed. Returns how many. */
  purge(now: Date): Promise<number>;
}

export class RepositoryConflictError extends Error {
  readonly code = "REVISION_CONFLICT" as const;
  constructor(message = "Die Einrichtung wurde zwischenzeitlich geändert.") {
    super(message);
    this.name = "RepositoryConflictError";
  }
}

/** True once the expiry timestamp has passed. */
export const isExpired = (session: OnboardingSessionRecord, now: Date) =>
  Date.parse(session.expires_at_utc) <= now.getTime();

const collectable = (record: OnboardingRecord, now: Date) =>
  Date.parse(record.session.expires_at_utc) + ONBOARDING_RETENTION_MS <=
  now.getTime();

/** Shared retention and revision rules, so both backends behave identically. */
abstract class BaseOnboardingRepository implements OnboardingStateRepository {
  abstract readonly durability: "memory" | "local" | "distributed";
  protected abstract load(): Promise<OnboardingRecord[]>;
  protected abstract store(records: OnboardingRecord[]): Promise<void>;
  /** Serialises read-modify-write so two concurrent updates cannot interleave. */
  protected queue = new InProcessWriteCoordinator();
  protected lock = "onboarding";
  readonly auditInTransaction = false;
  /** Confirmations by owner and text version; the first one is kept. */
  private notices = new Map<string, HealthNoticeRow>();
  private noticeKey = (owner: string, textVersion: string) =>
    `${owner}\u0000${textVersion}`;

  async findHealthNotice(owner: string, textVersion: string) {
    return this.queue.exclusive(this.lock, async () => {
      const row = this.notices.get(this.noticeKey(owner, textVersion));
      return row && { ...row };
    });
  }

  async createSession(
    record: OnboardingRecord,
    _audit?: readonly AuditEvent[],
  ) {
    return this.queue.exclusive(this.lock, async () => {
      const parsed = OnboardingRecordSchema.parse(record);
      const records = await this.load();
      if (
        records.some(
          (r) =>
            r.session.onboarding_session_id ===
            parsed.session.onboarding_session_id,
        )
      )
        throw new RepositoryConflictError(
          "Diese Einrichtungssitzung existiert bereits.",
        );
      records.push(parsed);
      await this.store(records);
      return structuredClone(parsed);
    });
  }

  async getSession(sessionId: string) {
    const record = (await this.load()).find(
      (r) => r.session.onboarding_session_id === sessionId,
    );
    return record && structuredClone(record);
  }

  async updateSession(
    record: OnboardingRecord,
    expectedRevision: number,
    _audit?: readonly AuditEvent[],
    recordHealthNotice?: HealthNoticeRow,
  ) {
    return this.queue.exclusive(this.lock, async () => {
      const parsed = OnboardingRecordSchema.parse(record);
      const records = await this.load();
      const index = records.findIndex(
        (r) =>
          r.session.onboarding_session_id ===
          parsed.session.onboarding_session_id,
      );
      if (index < 0)
        throw new RepositoryConflictError(
          "Diese Einrichtungssitzung existiert nicht mehr.",
        );
      // Optimistic locking: the caller states which revision it read, and a
      // write built on anything else is refused rather than overwriting.
      if (records[index].session.revision !== expectedRevision)
        throw new RepositoryConflictError();
      // Identity and creation time are immutable; a token may never be swapped
      // on an existing session, which would be a session-fixation path.
      const current = records[index];
      if (
        current.token_fingerprint !== parsed.token_fingerprint ||
        current.owner_subject !== parsed.owner_subject ||
        current.session.created_at_utc !== parsed.session.created_at_utc
      )
        throw new RepositoryConflictError(
          "Identität einer Einrichtungssitzung ist unveränderlich.",
        );
      records[index] = OnboardingRecordSchema.parse(
        keepStoredSecrets(current, parsed),
      );
      await this.store(records);
      if (recordHealthNotice) {
        const key = this.noticeKey(
          records[index].owner_subject,
          recordHealthNotice.text_version,
        );
        // Like the table: a repeat of the same version keeps the first time.
        if (!this.notices.has(key))
          this.notices.set(key, { ...recordHealthNotice });
      }
      return structuredClone(records[index]);
    });
  }

  async expireSession(sessionId: string) {
    return this.queue.exclusive(this.lock, async () => {
      const records = await this.load();
      const index = records.findIndex(
        (r) => r.session.onboarding_session_id === sessionId,
      );
      if (index < 0) return undefined;
      const next: OnboardingRecord = {
        ...records[index],
        session: {
          ...records[index].session,
          status: "EXPIRED",
          handoff_status: "not_ready",
          revision: records[index].session.revision + 1,
        },
      };
      records[index] = OnboardingRecordSchema.parse(next);
      await this.store(records);
      return structuredClone(records[index]);
    });
  }

  async findLatestByOwner(owner: string) {
    const mine = (await this.load()).filter(
      (record) => record.owner_subject === owner,
    );
    const latest = mine.sort(
      (a, b) =>
        Date.parse(b.session.updated_at_utc) -
          Date.parse(a.session.updated_at_utc) ||
        b.session.revision - a.session.revision,
    )[0];
    return latest && structuredClone(latest);
  }

  async findLatestCompletedByOwner(owner: string) {
    const completed = (await this.load()).filter(
      (record) =>
        record.owner_subject === owner && record.session.status === "COMPLETED",
    );
    const latest = completed.sort(
      (a, b) =>
        Date.parse(b.session.updated_at_utc) -
          Date.parse(a.session.updated_at_utc) ||
        b.session.revision - a.session.revision,
    )[0];
    return latest && structuredClone(latest);
  }

  async addToken(sessionId: string, fingerprint: string) {
    return this.queue.exclusive(this.lock, async () => {
      const records = await this.load();
      const index = records.findIndex(
        (r) => r.session.onboarding_session_id === sessionId,
      );
      if (index < 0)
        throw new RepositoryConflictError(
          "Diese Einrichtungssitzung existiert nicht mehr.",
        );
      records[index] = OnboardingRecordSchema.parse(
        withExtraToken(records[index], fingerprint),
      );
      await this.store(records);
      return structuredClone(records[index]);
    });
  }

  async purge(now: Date) {
    return this.queue.exclusive(this.lock, async () => {
      const records = await this.load();
      const keep = records.filter((record) => !collectable(record, now));
      if (keep.length === records.length) return 0;
      await this.store(keep);
      return records.length - keep.length;
    });
  }
}

export class InMemoryOnboardingRepository extends BaseOnboardingRepository {
  readonly durability = "memory" as const;
  private records: OnboardingRecord[] = [];
  protected async load() {
    return this.records.map((r) => structuredClone(r));
  }
  protected async store(records: OnboardingRecord[]) {
    this.records = records.map((r) => structuredClone(r));
  }
  /** Test helper: how many records are held. Never used in product code. */
  get size() {
    return this.records.length;
  }
}
