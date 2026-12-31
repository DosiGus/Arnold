/**
 * Arnold for signed-in users, with Postgres as storage.
 *
 * Every user gets their own set of services (workouts, plans, setup), all
 * bound to that user's id from the verified login. The database adds a second
 * lock behind it: row level security only shows rows of the user the
 * transaction runs as (see db/migrations/001_arnold.sql).
 */
import { recordSetupGoals } from "../workout/setup-goals.js";
import {
  storeSource,
  type ArnoldDataSource,
  type HealthDaysInput,
  type WatchRecordingData,
  type WatchSnapshotData,
} from "../arnold-source.js";
import {
  BASELINE_WINDOW_DAYS,
  type DailyHealthInput,
  type ScoreHealthInput,
} from "../../analytics/index.js";
import { addDays } from "../../analytics/period.js";
import {
  currentArnoldContext,
  withArnoldContext,
} from "../auth/guarded-server.js";
import type { AuthenticatedArnoldContext } from "../auth/identity.js";
import type { AuthSurface } from "../auth/router.js";
import { catalogChanges, catalogRequestId } from "../account/catalog.js";
import { DeletionTokens, deletionSummary } from "../account/deletion.js";
import { buildDataCopy, ExportLinks } from "../account/export.js";
import { AuthenticatedOnboardingAccessControl } from "../onboarding/access.js";
import { OnboardingService } from "../onboarding/service.js";
import { createPlannerProfileSource } from "../onboarding/planner-source.js";
import { TrainingPlanService } from "../plan/service.js";
import {
  InProcessWriteCoordinator,
  WriteError,
  type Actor,
  type AuthorizationGuard,
} from "../workout/infrastructure.js";
import {
  WorkoutLoggingService,
  type LoggingOptions,
} from "../workout/service.js";
import { RunService } from "../run/service.js";
import { MobilityService } from "../mobility/service.js";
import { recordSetupMobilityProfile } from "../mobility/setup.js";
import { logStartWeight } from "../workout/start-weight.js";
import { recordSetupRunProfile } from "../onboarding/run-profile.js";
import { restoreSetupProfiles } from "../onboarding/restore-profiles.js";
import type { StoredDataItem } from "../../shared/account-contract.js";
import { MIN_AGE_YEARS } from "../../shared/min-age.js";
import type { Database } from "./database.js";
import type { PostgresIdentityRepository } from "./identity.js";
import { PostgresOnboardingRepository } from "./onboarding.js";
import { forgetRequestReads } from "./request-reads.js";
import { PostgresArnoldStore } from "./store.js";
import { selectDailyHealth, type DailyHealthSync } from "../health/sync.js";
import { readReadinessData } from "../workout/readiness-advice.js";
import { watchDelivery } from "../watch/delivery.js";

export interface DatabaseRuntimeOptions {
  db: Database;
  auth: AuthSurface;
  identities: PostgresIdentityRepository;
  /** Retention period in days, as reported to the user. */
  retentionDays: number;
  /** Clock for deletion tokens and export links; injectable for tests. */
  now?: () => number;
  /** Daily health values (UX-015); absent when the feature is off. */
  dailyHealth?: DailyHealthSync;
  /** Show the existing daily values in preview without a second Garmin sync. */
  showStoredDailyHealth?: boolean;
  /** Status label of the daily health values for /health. */
  dailyHealthStatus?: string;
}

/** How many users' services one instance keeps ready. */
const CACHED_USERS = 1000;

/** A setup is resumed across chats, so it may take days. */
const SETUP_TTL_MS = 30 * 24 * 60 * 60 * 1000;

const iso = (value: Date | null | undefined) =>
  value ? value.toISOString() : null;

export class DatabaseArnoldRuntime {
  readonly synthetic = false;
  readonly deletionTokens: DeletionTokens;
  readonly exportLinks: ExportLinks;
  private users = new Map<string, Promise<DatabaseUserRuntime>>();
  private requests = new InProcessWriteCoordinator();

  constructor(readonly options: DatabaseRuntimeOptions) {
    this.deletionTokens = new DeletionTokens(options.now);
    this.exportLinks = new ExportLinks(options.now);
    if (options.auth.summary.mode !== "oidc")
      throw new Error("Arnold mit Datenbank benötigt AUTH_MODE=oidc.");
  }

  async forUser(context: AuthenticatedArnoldContext) {
    await this.options.auth.assertActive(context);
    let runtime = this.users.get(context.userId);
    if (runtime) {
      // Re-insert so the map stays least-recently-used first.
      this.users.delete(context.userId);
    } else {
      runtime = (async () => {
        const trackerId = await this.options.identities.trackerId(
          context.userId,
        );
        if (!trackerId) throw new Error("Arnold-Konto nicht gefunden.");
        return DatabaseUserRuntime.create(
          this.options.db,
          context.userId,
          trackerId,
          this.options.auth,
          this.options.showStoredDailyHealth ||
            (this.options.dailyHealth?.covers(context.userId) ?? false),
          this.options.dailyHealth?.keyExpiresOn(context.userId) ?? null,
        );
      })();
      runtime.catch(() => this.users.delete(context.userId));
    }
    this.users.set(context.userId, runtime);
    while (this.users.size > CACHED_USERS) {
      const oldest = this.users.keys().next().value;
      if (oldest === undefined) break;
      this.users.delete(oldest);
    }
    return runtime;
  }

  /** Serialises one user's POSTs on this instance. */
  exclusive<T>(context: AuthenticatedArnoldContext, action: () => Promise<T>) {
    return this.requests.exclusive(context.userId, () =>
      withArnoldContext(context, action),
    );
  }

  /** What Arnold keeps about this user: kinds, counts and dates, never content. */
  async storedData(context: AuthenticatedArnoldContext) {
    await this.options.auth.assertActive(context);
    return {
      items: await this.storedItems(context.userId),
      retention_days: this.options.retentionDays,
    };
  }

  private async storedItems(userId: string): Promise<StoredDataItem[]> {
    const days = this.options.retentionDays;
    const account = await this.options.auth.accountDates(userId);
    const counts = await this.options.db.asUser(userId, async (c) => {
      const span = async (table: string, column: string) =>
        (
          await c.query<{
            count: number;
            oldest: Date | null;
            newest: Date | null;
          }>(
            `select count(*)::int as count, min(${column}) as oldest, max(${column}) as newest
               from arnold.${table} where user_id = $1`,
            [userId],
          )
        ).rows[0];
      return {
        setup: await span("onboarding_sessions", "updated_at"),
        operations: await span("operations", "recorded_at"),
        audit: await span("audit_events", "recorded_at"),
        workouts: await span("workouts", "(created_at_utc::timestamptz)"),
        watches: await span("watch_devices", "created_at"),
        recordings: await span(
          "workout_recordings",
          "(started_at_utc::timestamptz)",
        ),
        health: await span("workout_health", "received_at"),
        notice: await span(
          "health_notice_acknowledgements",
          "(acknowledged_at_utc::timestamptz)",
        ),
        mobility: await span(
          "mobility_results",
          "(created_at_utc::timestamptz)",
        ),
        zones: await span("run_hr_zones", "(recorded_at_utc::timestamptz)"),
        daily: await span("health_daily", "received_at"),
        consents: await span("health_consents", "granted_at"),
      };
    });
    const untilRevoked =
      "Bis du die Einwilligung widerrufst oder dein Konto löschst.";
    const items: StoredDataItem[] = [];
    if (account)
      items.push({
        key: "account",
        label: "Arnold-Anmeldung",
        contains:
          "Interne Nutzerkennung und die Kennung deines Logins (keine E-Mail-Adresse).",
        count: null,
        oldest_at: account.created_at_utc,
        newest_at: account.last_seen_at_utc ?? account.created_at_utc,
        kept: "Bis du dein Konto löschst.",
      });
    items.push(
      {
        key: "training_data",
        label: "Trainingsdaten",
        contains:
          "Deine Trainingspläne mit Anpassungen auf Zeit, deine Übungsliste mit eigenen Übungen, Trainings und Sätze mit Gewicht, Wiederholungen und Notizen, dazu deine Läufe mit Laufprofil (auch deine Grenze für den langen Lauf), Abschnitten und Pulswerten (nur mit Einwilligung), geplante Läufe, die von Arnold geplanten und deine erledigten Cardio-Einheiten (Minuten, Intensität, Gerät), Haltezeiten sowie Beginn und Ende einzelner Sätze, die Sitzungsanstrengung (0 bis 10) deiner Trainings, Ziele und Körpergewichtseinträge. Die Zahl nennt die Trainings, Kraft und Läufe zusammen.",
        count: counts.workouts.count,
        oldest_at: iso(counts.workouts.oldest),
        newest_at: iso(counts.workouts.newest),
        kept: "Bis du dein Konto löschst.",
      },
      {
        key: "setup",
        label: "Einrichtung",
        contains:
          "Deine Angaben aus der Einrichtung: Ziel, Erfahrung, Trainingstage, Ort und Geräte, dazu die freiwilligen Angaben zur Person wie Alter, Größe, Gewicht, Geschlecht und Körperstellen, die du schonen willst (nur mit deiner Einwilligung) und wann du eingewilligt hast.",
        count: counts.setup.count,
        oldest_at: iso(counts.setup.oldest),
        newest_at: iso(counts.setup.newest),
        kept: "Abgeschlossene Einrichtung: bis du dein Konto löschst. Nicht abgeschlossene: bis zu ihrem Ablauf plus Aufbewahrungsfrist.",
      },
      {
        key: "health_notice",
        label: "Bestätigungen vor dem Plan",
        contains: `Welche Fassung von Gesundheitshinweis und Nutzungsbedingungen du wann bestätigt hast und dass du mindestens ${MIN_AGE_YEARS} Jahre alt bist.`,
        count: counts.notice.count,
        oldest_at: iso(counts.notice.oldest),
        newest_at: iso(counts.notice.newest),
        kept: "Bis du dein Konto löschst.",
      },
      {
        key: "mobility",
        label: "Mobility",
        contains:
          "Deine Mobility-Einstellungen (Wochentage, Minuten, steife Bereiche, Matte), geplante und erledigte Mobility-Einheiten mit Übungen und Dauer. Die Zahl nennt die erledigten Einheiten.",
        count: counts.mobility.count,
        oldest_at: iso(counts.mobility.oldest),
        newest_at: iso(counts.mobility.newest),
        kept: "Bis du dein Konto löschst.",
      },
      {
        key: "write_journal",
        label: "Protokoll der Speichervorgänge",
        contains:
          "Quittungen deiner Speichervorgänge, damit ein wiederholter Vorgang nichts doppelt speichert.",
        count: counts.operations.count,
        oldest_at: iso(counts.operations.oldest),
        newest_at: iso(counts.operations.newest),
        kept: `${days} Tage`,
      },
      {
        key: "audit_log",
        label: "Änderungsprotokoll",
        contains: "Welche Änderung wann gespeichert wurde.",
        count: counts.audit.count,
        oldest_at: iso(counts.audit.oldest),
        newest_at: iso(counts.audit.newest),
        kept: `${days} Tage`,
      },
      {
        key: "garmin_watches",
        label: "Gekoppelte Uhren",
        contains:
          "Modell, Teilenummer, App-Version, Zeitzone, Kopplungszeitpunkt, letzter Kontakt, ein Prüfwert des Uhr-Zugangs und welcher Planstand auf der Uhr ist; kurzzeitig auch der Kopplungsvorgang. Getrennte Uhren bleiben als widerrufen vermerkt.",
        count: counts.watches.count,
        oldest_at: iso(counts.watches.oldest),
        newest_at: iso(counts.watches.newest),
        kept: "Bis du dein Konto löschst.",
      },
      {
        key: "watch_recordings",
        label: "Uhr-Aufzeichnungen",
        contains:
          "Beginn, Ende und Satzzeiten der Trainings, die von der Uhr kamen.",
        count: counts.recordings.count,
        oldest_at: iso(counts.recordings.oldest),
        newest_at: iso(counts.recordings.newest),
        kept: "Bis du dein Konto löschst.",
      },
      {
        key: "watch_health",
        label: "Messwerte von der Uhr",
        contains:
          "Pulsverlauf, Kalorien, Body Battery, Stress und Ruhepuls vor und nach dem Training, Trainingseffekt und Erholungszeit zu Trainings von der Uhr, nur mit deiner Einwilligung.",
        count: counts.health.count,
        oldest_at: iso(counts.health.oldest),
        newest_at: iso(counts.health.newest),
        kept: untilRevoked,
      },
      {
        key: "heart_rate_zones",
        label: "Pulszonen",
        contains:
          "Die Grenzen deiner Pulszonen von der Uhr, nur mit deiner Einwilligung.",
        count: counts.zones.count,
        oldest_at: iso(counts.zones.oldest),
        newest_at: iso(counts.zones.newest),
        kept: untilRevoked,
      },
      {
        key: "garmin_daily_values",
        label: "Tageswerte aus Garmin Connect",
        contains:
          "Ruhepuls, Stress, Body Battery, Herzfrequenzvariabilität, Schlaf, Atmung, Blutsauerstoff, Hauttemperatur, Schritte und Aktivität, Kalorien und Fitnesswerte je Tag, dazu Garmins bereinigte Antworten und der Stand des letzten Abrufs. Nur für Konten, für die Arnold sie abruft, und nur mit deiner Einwilligung. Die Zahl nennt die Tage.",
        count: counts.daily.count,
        oldest_at: iso(counts.daily.oldest),
        newest_at: iso(counts.daily.newest),
        kept: untilRevoked,
      },
      {
        key: "health_consent",
        label: "Einwilligung in Messwerte",
        contains:
          "Textversion und Zeitpunkt deiner Einwilligung oder ihres Widerrufs und ob Hinweise aus Uhrdaten eingeschaltet sind.",
        count: counts.consents.count,
        oldest_at: iso(counts.consents.oldest),
        newest_at: iso(counts.consents.newest),
        kept: "Bis du dein Konto löschst.",
      },
    );
    return items;
  }

  /** A short-lived link code for the copy of the user's own data. */
  async prepareDataCopy(context: AuthenticatedArnoldContext) {
    await this.options.auth.assertActive(context);
    return this.exportLinks.issue(context.userId);
  }

  /**
   * The copy behind a link code, gzipped; undefined when the code does not
   * work (any more). The user is the one the code was issued for.
   */
  async dataCopy(code: string, createdAt: Date): Promise<Buffer | undefined> {
    const userId = this.exportLinks.redeem(code);
    if (!userId) return undefined;
    // In line with the user's own requests: one copy at a time, and no
    // chat write half in it.
    return this.requests.exclusive(userId, async () => {
      if ((await this.options.identities.byId(userId))?.status !== "ACTIVE")
        return undefined;
      return buildDataCopy(
        this.options.db,
        userId,
        await this.storedItems(userId),
        createdAt,
      );
    });
  }

  /** First stage of account deletion: what goes, and a token. */
  async prepareAccountDeletion(context: AuthenticatedArnoldContext) {
    await this.options.auth.assertActive(context);
    const { token, expiresAt } = this.deletionTokens.issue(context.userId);
    return {
      stage: "confirm" as const,
      summary: deletionSummary(this.options.auth.removesLogin),
      confirmation_token: token,
      expires_at: expiresAt,
    };
  }

  /**
   * Second stage: deletes the account. Every table of the user follows by
   * cascade in the same statement, so nothing is left half-deleted. The
   * login at the provider goes with it (`AuthSurface.removeUser`): when that
   * fails, nothing is deleted.
   */
  async deleteAccount(
    context: AuthenticatedArnoldContext,
    confirmationToken: string,
  ) {
    await this.options.auth.assertActive(context);
    this.deletionTokens.redeem(context.userId, confirmationToken);
    this.users.delete(context.userId);
    await this.options.auth.removeUser(context.userId);
    this.exportLinks.forget(context.userId);
    return { stage: "deleted" as const };
  }

  /** Deletes expired receipts, audit events and abandoned setups. */
  async applyRetention(days: number) {
    const row = (
      await this.options.db.query<{
        operations: string;
        audit_events: string;
        onboarding_sessions: string;
      }>("select * from arnold.prune($1)", [days])
    ).rows[0];
    return {
      operations: Number(row?.operations ?? 0),
      audit_events: Number(row?.audit_events ?? 0),
      onboarding_sessions: Number(row?.onboarding_sessions ?? 0),
    };
  }
}

/** One user's services. Only ever acts for that user. */
export class DatabaseUserRuntime {
  readonly synthetic = false;
  readonly store: PostgresArnoldStore;
  readonly source: ArnoldDataSource;
  readonly plans: TrainingPlanService;
  readonly service: WorkoutLoggingService;
  readonly runs: RunService;
  readonly mobility: MobilityService;
  readonly onboarding: OnboardingService;

  private constructor(
    db: Database,
    private readonly userId: string,
    trackerId: string,
    private readonly auth: AuthSurface,
    /** True when daily watch values can arrive for this account. */
    dailyValues: boolean,
    /** Expiry of the personal Garmin key (YYYY-MM-DD), when it is known. */
    keyExpiresOn: string | null,
  ) {
    this.store = new PostgresArnoldStore(db, userId, trackerId);
    this.source = {
      ...storeSource(this.store, {
        synthetic: false,
        label: "Arnold · Mein Training",
        description:
          "Deine Trainingsdaten, gespeichert in deinem Arnold-Konto.",
      }),
      watchRecordings: (ids) => watchRecordings(db, userId, ids),
      // OR-41, OR-55 F9: the delivery mark follows the server's way.
      watchDelivery: (dataset) =>
        watchDelivery(db, userId, dataset, new Date(), () =>
          this.onboarding.sparedToday(dataset),
        ),
      scoreHealth: (referenceDate, now) =>
        readScoreHealth(db, userId, referenceDate, now),
      // W6-04b: values for watch offers; consent, current text and the
      // switch are checked inside, in one transaction.
      readinessData: (from: string, to: string) =>
        readReadinessData(db, userId, from, to),
      // Without a source of daily values the Health Data screen is not
      // offered at all (`get_health_data` answers not_connected).
      ...(dailyValues
        ? {
            healthDays: (from: string, to: string) =>
              readHealthDays(db, userId, from, to, keyExpiresOn),
          }
        : {}),
    };
    const authorization: AuthorizationGuard = {
      authorize: async (tracker, _permission, context): Promise<Actor> => {
        const caller = await this.caller(context);
        if (tracker !== trackerId)
          throw new WriteError("PERMISSION_DENIED", "Fremder Tracker.");
        return {
          subject: caller.userId,
          trackerId,
          verified: true,
          kind: "authenticated",
          permissions: ["write", "correct_completed"],
        };
      },
    };
    this.plans = new TrainingPlanService({
      mode: "database",
      trackerId,
      store: this.store,
      authorization,
    });
    const onboardingRepository = new PostgresOnboardingRepository(db, userId);
    const onboardingAccess = new AuthenticatedOnboardingAccessControl(userId);
    // W3-06: the plan service gets the planner profile from the setup side.
    this.plans.usePlannerProfileSource(
      createPlannerProfileSource({
        repository: onboardingRepository,
        access: onboardingAccess,
        read: () => this.store.read(),
      }),
    );
    this.onboarding = new OnboardingService({
      trackerId,
      repository: onboardingRepository,
      access: onboardingAccess,
      plans: this.plans,
      read: () => this.store.read(),
      audit: this.store.audit,
      sessionTtlMs: SETUP_TTL_MS,
      setupFinishAvailable: true,
      recordStartWeight: (weightKg, requestId, context) =>
        logStartWeight(this.service, weightKg, requestId, context),
      eraseBodyData: async () => {
        await db.asUser(userId, (c) =>
          c.query("select arnold.erase_body_data()"),
        );
        forgetRequestReads();
      },
      recordSetupGoals: (goals, sessionId, context) =>
        recordSetupGoals(this.service, goals, sessionId, context),
      recordRunProfile: (run, sessionId, context, changed) =>
        recordSetupRunProfile(this.runs, run, sessionId, context, changed),
      restoreProfiles: (from, to, context) =>
        restoreSetupProfiles(this.runs, this.mobility, from, to, context),
      recordMobilityProfile: (preference, sessionId, context, hasMat) =>
        recordSetupMobilityProfile(
          this.mobility,
          preference,
          sessionId,
          context,
          hasMat,
        ),
    });
    const loggingOptions: LoggingOptions = {
      mode: "database",
      trackerId,
      store: this.store,
      authorization: {
        // Training data belongs to a set-up account. The tools are gated
        // already (setup-gate.ts); this is the same rule at the source.
        authorize: async (tracker, permission, context) => {
          const actor = await authorization.authorize(
            tracker,
            permission,
            context,
          );
          if (await this.onboarding.setupRequired(context))
            throw new WriteError(
              "PERMISSION_DENIED",
              "Zuerst die Einrichtung in Arnold im Chat abschließen.",
            );
          return actor;
        },
      },
    };
    this.service = new WorkoutLoggingService(loggingOptions);
    this.mobility = new MobilityService(loggingOptions);
    // Heart rate of a run is stored only with the health consent (D-RUN-07).
    this.runs = new RunService({
      ...loggingOptions,
      healthConsent: async (actor) =>
        db.asUser(
          actor.subject,
          async (c) =>
            (
              await c.query(
                `select 1 from arnold.health_consents
                  where user_id = $1 and scope = 'garmin_health' and revoked_at is null`,
                [actor.subject],
              )
            ).rowCount === 1,
        ),
    });
  }

  static async create(
    db: Database,
    userId: string,
    trackerId: string,
    auth: AuthSurface,
    dailyValues: boolean,
    keyExpiresOn: string | null = null,
  ) {
    const runtime = new DatabaseUserRuntime(
      db,
      userId,
      trackerId,
      auth,
      dailyValues,
      keyExpiresOn,
    );
    await ensureStarterCatalog(runtime.store, trackerId, userId);
    return runtime;
  }

  private async caller(context: unknown = currentArnoldContext()) {
    const caller = (context ?? currentArnoldContext()) as
      AuthenticatedArnoldContext | undefined;
    if (!caller || caller.userId !== this.userId)
      throw new WriteError(
        "AUTH_REQUIRED",
        "Verifizierte Anmeldung für dieses Konto erforderlich.",
      );
    await this.auth.assertActive(caller);
    return caller;
  }
}

/**
 * Brings an account's exercises up to the catalog of this build: a new
 * account gets the whole catalog (and nothing else: no invented workouts,
 * plans or start weights), an existing one the exercises it lacks and the
 * catalog's corrections. A user's own exercises are never touched.
 *
 * Runs once per account and catalog version: the write is stored as the
 * operation "exercise-catalog-v<version>", and the write lock makes a second
 * instance find it already there. `trackerId` is kept for callers.
 */
export async function ensureStarterCatalog(
  store: PostgresArnoldStore,
  _trackerId: string,
  actor: string,
) {
  const requestId = catalogRequestId();
  if (await store.hasOperation(requestId)) return;
  await store.write(async (tx) => {
    if (await tx.operation(requestId)) return;
    const changes = catalogChanges(
      (await tx.read()).exercises,
      new Date().toISOString(),
    );
    await tx.commit({
      requestId,
      fingerprint: requestId,
      actor,
      changes: changes.map((change) => ({
        table: "exercises" as const,
        ...change,
      })),
      audit: [],
      result: { workout: null, sets: [], exercise: null, warnings: [] },
    });
  });
}

/**
 * Watch values for the recovery score (UX-009), only the caller's own and
 * only with active consent. Consent and values are read in one transaction,
 * so a revocation in between cannot leak values. Daily values reach back far
 * enough for the 28-day basis of yesterday's value; "before" snapshots of
 * watch workouts as far as their 28-day basis of the 72-hour window needs.
 */
export async function readScoreHealth(
  db: Database,
  userId: string,
  referenceDate: string,
  now: Date,
): Promise<ScoreHealthInput> {
  return db.asUser(userId, async (c) => {
    const consent = await c.query(
      `select 1 from arnold.health_consents
        where user_id = $1 and scope = 'garmin_health' and revoked_at is null`,
      [userId],
    );
    if (consent.rowCount !== 1) return { status: "no_consent" };
    const daily = await c.query<DailyHealthInput>(
      `select local_date, resting_hr_bpm, body_battery_high,
              body_battery_end_of_day, sleep_seconds, sleep_score,
              hrv_last_night_ms
         from arnold.health_daily
        where user_id = $1 and local_date >= $2 and local_date <= $3
        order by local_date`,
      [
        userId,
        addDays(referenceDate, -(BASELINE_WINDOW_DAYS + 2)),
        referenceDate,
      ],
    );
    const before = await c.query<{ before: WatchSnapshotData | null }>(
      `select before from arnold.workout_health
        where user_id = $1 and before is not null and received_at >= $2
        order by received_at`,
      [
        userId,
        new Date(
          now.getTime() - (BASELINE_WINDOW_DAYS + 4) * 86_400_000,
        ).toISOString(),
      ],
    );
    return {
      status: "consented",
      daily: daily.rows,
      before: before.rows.flatMap(({ before: b }) =>
        b && typeof b.at_utc === "string"
          ? [
              {
                at_utc: b.at_utc,
                resting_hr: b.resting_hr ?? null,
                body_battery: b.body_battery ?? null,
              },
            ]
          : [],
      ),
      now_utc: now.toISOString(),
    };
  });
}

/**
 * Daily health values for the health screen, only the caller's own and only
 * with active consent. Consent and values are read in one transaction, so a
 * revocation in between cannot leak values.
 */
export async function readHealthDays(
  db: Database,
  userId: string,
  from: string,
  to: string,
  keyExpiresOn: string | null = null,
): Promise<HealthDaysInput> {
  return db.asUser(userId, async (c) => {
    const consent = await c.query(
      `select 1 from arnold.health_consents
        where user_id = $1 and scope = 'garmin_health' and revoked_at is null`,
      [userId],
    );
    if (consent.rowCount !== 1) return { status: "no_consent" };
    const days = await selectDailyHealth(c, userId, from, to);
    const fetched = await c.query<{
      last_outcome: string | null;
      last_success_at: Date | null;
      last_value_date: string | null;
    }>(
      `select s.last_outcome, s.last_success_at,
              (select max(d.local_date) from arnold.health_daily d
                where d.user_id = $1
                  and coalesce(d.resting_hr_bpm, d.hrv_last_night_ms,
                               d.sleep_seconds, d.steps) is not null
              ) as last_value_date
         from (select 1) one
         left join arnold.health_daily_sync s on s.user_id = $1`,
      [userId],
    );
    const row = fetched.rows[0];
    return {
      status: "consented",
      days,
      fetch: {
        last_outcome: row?.last_outcome ?? null,
        last_success_date:
          row?.last_success_at?.toISOString().slice(0, 10) ?? null,
        last_value_date: row?.last_value_date ?? null,
        key_expires_on: keyExpiresOn,
      },
    };
  });
}

/** Recordings and health data of the caller's own watch workouts (GAR-B5-02). */
async function watchRecordings(
  db: Database,
  userId: string,
  clientSessionIds: readonly string[],
): Promise<readonly WatchRecordingData[]> {
  if (!clientSessionIds.length) return [];
  return db.asUser(userId, async (c) => {
    const rows = await c.query<{
      client_session_id: string;
      started_at_utc: string;
      ended_at_utc: string;
      set_timings: WatchRecordingData["set_timings"];
      has_health: boolean;
      hr: NonNullable<WatchRecordingData["health"]>["hr"];
      calories_kcal: number | null;
      before: NonNullable<WatchRecordingData["health"]>["before"];
      after: NonNullable<WatchRecordingData["health"]>["after"];
    }>(
      `select r.client_session_id, r.started_at_utc, r.ended_at_utc, r.set_timings,
              h.client_session_id is not null as has_health,
              h.hr, h.calories_kcal, h.before, h.after
         from arnold.workout_recordings r
         left join arnold.workout_health h
           on h.user_id = r.user_id and h.client_session_id = r.client_session_id
        where r.user_id = $1 and r.client_session_id = any($2::text[])`,
      [userId, [...clientSessionIds]],
    );
    return rows.rows.map((row) => ({
      client_session_id: row.client_session_id,
      started_at_utc: row.started_at_utc,
      ended_at_utc: row.ended_at_utc,
      set_timings: row.set_timings,
      health: row.has_health
        ? {
            hr: row.hr,
            calories_kcal: row.calories_kcal,
            before: row.before,
            after: row.after,
          }
        : null,
    }));
  });
}
