/**
 * One user's training data in Postgres.
 *
 * Reads return the same `ArnoldDataset` the rest of Arnold works with, and
 * writes go through `write`: one transaction, serialised per user by an
 * advisory lock, in which the data, the audit events and the write receipt
 * are stored together or not at all.
 */
import {
  ARNOLD_TABLE_HEADERS,
  ArnoldDatasetSchema,
  type ArnoldDataset,
} from "../../shared/arnold-schema-v1.js";
import { trackerConfig } from "../account/catalog.js";
import type {
  WatchRecordingRow,
  WatchRecordingTransaction,
} from "../plan/commit.js";
import {
  StoredOperationSchema,
  WriteError,
  entityId,
  type ArnoldStore,
  type ArnoldTransaction,
  type AuditEvent,
  type AuditLogRepository,
  type EntityChange,
  type StoredOperation,
} from "../workout/infrastructure.js";
import { receiptRow, withoutBodyValues } from "../workout/body-values.js";
import { rowWithoutNulls } from "../../shared/plan-item-fields.js";
import type { Database, Queryable } from "./database.js";
import { forgetRequestReads, readOncePerRequest } from "./request-reads.js";

/** Dataset key → database table and its columns, in schema order. */
const TABLES = {
  exercises: { table: "exercises", columns: ARNOLD_TABLE_HEADERS.EXERCISES },
  plans: { table: "plan_versions", columns: ARNOLD_TABLE_HEADERS.PLANS },
  planItems: { table: "plan_items", columns: ARNOLD_TABLE_HEADERS.PLAN_ITEMS },
  // client_session_id ties a watch upload to its recording (07 D-09).
  workouts: {
    table: "workouts",
    columns: [...ARNOLD_TABLE_HEADERS.WORKOUTS, "client_session_id"],
  },
  sets: { table: "sets", columns: ARNOLD_TABLE_HEADERS.SETS },
  goals: { table: "goals", columns: ARNOLD_TABLE_HEADERS.GOALS },
  bodyWeights: {
    table: "body_weights",
    columns: ARNOLD_TABLE_HEADERS.BODY_WEIGHTS,
  },
  // Running, schema 1.1.0 (migration 004).
  runProfiles: {
    table: "run_profiles",
    columns: ARNOLD_TABLE_HEADERS.RUN_PROFILES,
  },
  planRunSessions: {
    table: "plan_run_sessions",
    columns: ARNOLD_TABLE_HEADERS.PLAN_RUN_SESSIONS,
  },
  runs: { table: "runs", columns: ARNOLD_TABLE_HEADERS.RUNS },
  runSegments: {
    table: "run_segments",
    columns: ARNOLD_TABLE_HEADERS.RUN_SEGMENTS,
  },
  // UX-008, adjustments for a while (migration 007).
  planAdjustments: {
    table: "plan_adjustments",
    columns: ARNOLD_TABLE_HEADERS.PLAN_ADJUSTMENTS,
  },
  // Mobility, schema 1.2.0 (migration 009; has_mat migration 010).
  mobilityProfiles: {
    table: "mobility_profiles",
    columns: ARNOLD_TABLE_HEADERS.MOBILITY_PROFILES,
  },
  planMobilitySessions: {
    table: "plan_mobility_sessions",
    columns: ARNOLD_TABLE_HEADERS.PLAN_MOBILITY_SESSIONS,
  },
  mobilityResults: {
    table: "mobility_results",
    columns: ARNOLD_TABLE_HEADERS.MOBILITY_RESULTS,
  },
  // Planner v2 (migration 016).
  planCardioSessions: {
    table: "plan_cardio_sessions",
    columns: ARNOLD_TABLE_HEADERS.PLAN_CARDIO_SESSIONS,
  },
  // Done own cardio sessions (migration 017).
  cardioResults: {
    table: "cardio_results",
    columns: ARNOLD_TABLE_HEADERS.CARDIO_RESULTS,
  },
} as const satisfies Record<
  EntityChange["table"],
  { table: string; columns: readonly string[] }
>;

// Column names become SQL identifiers; they come from the schema constants
// above, never from input, and are checked once here regardless.
for (const { table, columns } of Object.values(TABLES))
  for (const name of [table, ...columns])
    if (!/^[a-z][a-z0-9_]*$/.test(name))
      throw new Error(`Ungültiger Spaltenname im Schema: ${name}`);

const ID_COLUMN = {
  exercises: "exercise_id",
  plans: "plan_version_id",
  planItems: "plan_item_id",
  workouts: "workout_id",
  sets: "set_id",
  goals: "goal_id",
  bodyWeights: "body_weight_id",
  runProfiles: "run_profile_id",
  planRunSessions: "plan_run_session_id",
  runs: "workout_id",
  runSegments: "run_segment_id",
  planAdjustments: "plan_adjustment_id",
  mobilityProfiles: "mobility_profile_id",
  planMobilitySessions: "plan_mobility_session_id",
  mobilityResults: "workout_id",
  planCardioSessions: "plan_cardio_session_id",
  cardioResults: "workout_id",
} as const satisfies Record<EntityChange["table"], string>;

/**
 * jsonb columns. node-postgres would send a JavaScript array as a Postgres
 * array, so these are serialised explicitly.
 */
const JSON_COLUMNS: ReadonlySet<string> = new Set([
  "alarm_settings",
  "explanation",
  "week_scaffold",
  "overrides",
  "template",
  "prescription",
  "splits_100m",
  "hr_zone_seconds",
  "items",
  "primary_muscles",
  "secondary_muscles",
]);
/**
 * Columns whose absence in a row means the column default. A strength
 * workout carries no activity_type (schema 1.1.0), so rows and receipts
 * written before migration 004 compare equal to what is read back.
 */
const COLUMN_DEFAULTS: Readonly<Record<string, unknown>> = {
  activity_type: "strength",
};

/**
 * The 1.2.0 lists are optional in the dataset: an empty one is left out, so a
 * dataset without mobility reads back exactly as before migration 009.
 */
const optionalList = <K extends string>(key: K, rows: unknown[]) =>
  rows.length === 0 ? {} : ({ [key]: rows } as Record<K, unknown[]>);

/** All training tables in one statement, each as a JSON array in insertion order. */
const READ_DATASET = `select ${Object.entries(TABLES)
  .map(
    ([key, { table, columns }]) =>
      `(select coalesce(json_agg(json_build_object(${columns
        .map((c) => `'${c}', t.${c}`)
        .join(
          ", ",
        )}) order by t.seq), '[]'::json) from arnold.${table} t where t.user_id = $1) as "${key}"`,
  )
  .join(", ")}`;

type DatasetRows = Record<keyof typeof TABLES, unknown[]>;

async function datasetRows(
  client: Queryable,
  userId: string,
): Promise<DatasetRows> {
  return (await client.query<DatasetRows>(READ_DATASET, [userId])).rows[0]!;
}

async function readDataset(
  client: Queryable,
  userId: string,
  trackerId: string,
): Promise<ArnoldDataset> {
  return parseDataset(await datasetRows(client, userId), trackerId);
}

/** Rows as stored → the checked dataset; builds new objects on every call. */
function parseDataset(rows: DatasetRows, trackerId: string): ArnoldDataset {
  const config = trackerConfig(trackerId);
  const parsed = ArnoldDatasetSchema.safeParse({
    config,
    configEntries: Object.entries(config).map(([key, value]) => ({
      key,
      value,
      description: null,
    })),
    // An exercise without the classification of migration 014 (null) reads
    // back without the fields, so rows and receipts written before the
    // columns still match; unknown stays unknown.
    exercises: (rows.exercises as Record<string, unknown>[]).map(
      ({
        kind,
        mechanic,
        level,
        primary_muscles,
        secondary_muscles,
        ...row
      }) => ({
        ...row,
        ...(kind == null ? {} : { kind }),
        ...(mechanic == null ? {} : { mechanic }),
        ...(level == null ? {} : { level }),
        ...(primary_muscles == null ? {} : { primary_muscles }),
        ...(secondary_muscles == null ? {} : { secondary_muscles }),
      }),
    ),
    // A plan without an explanation (null, migration 011) reads back without
    // the field, so rows and receipts written before the column still match.
    // The same holds for the scaffold and the exceptions (null, migration 016).
    plans: (rows.plans as Record<string, unknown>[]).map(
      ({ explanation, week_scaffold, overrides, ...row }) => ({
        ...row,
        ...(explanation == null ? {} : { explanation }),
        ...(week_scaffold == null ? {} : { week_scaffold }),
        ...(overrides == null ? {} : { overrides }),
      }),
    ),
    // A position without a role or an effort target (null, migration 013)
    // reads back without the fields, so rows and receipts written before the
    // columns still match.
    // Migration 015 does the same for the weekday and the cardio minutes.
    // Which columns are meant comes from the position-field register.
    planItems: (rows.planItems as Record<string, unknown>[]).map(
      rowWithoutNulls,
    ),
    // Absent rather than null without a watch, so rows and receipts written
    // before the column existed still compare equal.
    // Likewise a strength workout reads back without activity_type, and a
    // workout without a session RPE (null, migration 017) without the field.
    workouts: (rows.workouts as Record<string, unknown>[]).map(
      ({ client_session_id, activity_type, session_rpe, ...row }) => ({
        ...row,
        ...(client_session_id == null ? {} : { client_session_id }),
        ...(activity_type === "strength" ? {} : { activity_type }),
        ...(session_rpe == null ? {} : { session_rpe }),
      }),
    ),
    // A set without hold time or times (null, migration 017) reads back
    // without the fields, so rows and receipts written before the columns
    // still match; unknown stays unknown, never 0.
    sets: (rows.sets as Record<string, unknown>[]).map(
      ({ duration_s, started_at_utc, ended_at_utc, ...row }) => ({
        ...row,
        ...(duration_s == null ? {} : { duration_s }),
        ...(started_at_utc == null ? {} : { started_at_utc }),
        ...(ended_at_utc == null ? {} : { ended_at_utc }),
      }),
    ),
    // A goal without a run distance (null, migration 012) reads back without
    // the field, so rows and receipts written before the column still match.
    goals: (rows.goals as Record<string, unknown>[]).map(
      ({ run_distance_m, ...row }) =>
        run_distance_m == null ? row : { ...row, run_distance_m },
    ),
    bodyWeights: rows.bodyWeights,
    // A profile without a long-run limit (null, migration 016) reads back
    // without the fields, so older rows and receipts still compare equal.
    runProfiles: (rows.runProfiles as Record<string, unknown>[]).map(
      ({ long_run_minutes_max, long_run_minutes_firm, ...row }) => ({
        ...row,
        ...(long_run_minutes_max == null ? {} : { long_run_minutes_max }),
        ...(long_run_minutes_firm == null ? {} : { long_run_minutes_firm }),
      }),
    ),
    // A run without a placement or race flag (null, migration 016) reads back
    // without the fields, so older rows and receipts still compare equal.
    planRunSessions: (rows.planRunSessions as Record<string, unknown>[]).map(
      ({ placement, after_session_id, is_race, ...row }) => ({
        ...row,
        ...(placement == null ? {} : { placement }),
        ...(after_session_id == null ? {} : { after_session_id }),
        ...(is_race == null ? {} : { is_race }),
      }),
    ),
    runs: rows.runs,
    runSegments: rows.runSegments,
    // An ordinary adjustment (lighter null, migration 013) reads back without
    // the field, so rows and receipts written before the column still match.
    planAdjustments: (rows.planAdjustments as Record<string, unknown>[]).map(
      ({ lighter, ...row }) => (lighter === true ? { ...row, lighter } : row),
    ),
    // A profile without a mat answer (null, migration 010) reads back without
    // has_mat, so rows and receipts written before the column existed still
    // compare equal; unknown stays unknown, never false.
    ...optionalList(
      "mobilityProfiles",
      (rows.mobilityProfiles as Record<string, unknown>[]).map(
        ({ has_mat, ...row }) => (has_mat == null ? row : { ...row, has_mat }),
      ),
    ),
    ...optionalList("planMobilitySessions", rows.planMobilitySessions),
    ...optionalList("mobilityResults", rows.mobilityResults),
    // A cardio session without a fixed weekday (null) reads back without it.
    ...optionalList(
      "planCardioSessions",
      (rows.planCardioSessions as Record<string, unknown>[]).map(
        ({ preferred_weekday, ...row }) =>
          preferred_weekday == null ? row : { ...row, preferred_weekday },
      ),
    ),
    // A cardio result reads back without what is unknown (null): the plan
    // reference of free cardio, minutes, intensity, modality.
    ...optionalList(
      "cardioResults",
      (rows.cardioResults as Record<string, unknown>[]).map((row) =>
        Object.fromEntries(Object.entries(row).filter(([, v]) => v != null)),
      ),
    ),
  });
  if (!parsed.success)
    throw new WriteError(
      "SCHEMA_MISMATCH",
      "Gespeicherte Trainingsdaten verletzen das Datenformat.",
      false,
      parsed.error.issues
        .slice(0, 5)
        .map((issue) => `${issue.path.join(".")}: ${issue.message}`),
    );
  return parsed.data;
}

async function applyChange(
  client: Queryable,
  userId: string,
  change: EntityChange,
) {
  const { table, columns } = TABLES[change.table];
  const row = change.after as unknown as Record<string, unknown>;
  const values = columns.map((column: string) => {
    const value = row[column] ?? COLUMN_DEFAULTS[column] ?? null;
    return value !== null && JSON_COLUMNS.has(column)
      ? JSON.stringify(value)
      : value;
  });
  if (!change.before) {
    const result = await client.query(
      `insert into arnold.${table} (user_id, ${columns.join(", ")}) values ($1, ${columns
        .map((_, i) => `$${i + 2}`)
        .join(", ")}) on conflict do nothing`,
      [userId, ...values],
    );
    if (result.rowCount !== 1)
      throw new WriteError(
        "REVISION_CONFLICT",
        "Ein Datensatz mit dieser Kennung existiert bereits.",
      );
    return;
  }
  const idColumn = ID_COLUMN[change.table];
  const result = await client.query(
    `update arnold.${table} set ${columns
      .map((column, i) => `${column} = $${i + 4}`)
      .join(
        ", ",
      )} where user_id = $1 and ${idColumn} = $2 and row_revision = $3`,
    [userId, entityId(change.before), change.before.row_revision, ...values],
  );
  if (result.rowCount !== 1)
    throw new WriteError(
      "REVISION_CONFLICT",
      "Datensatz wurde zwischenzeitlich verändert.",
    );
}

export async function appendAudit(
  client: Queryable,
  userId: string,
  events: readonly AuditEvent[],
) {
  for (const event of events)
    await client.query(
      `insert into arnold.audit_events (user_id, operation_id, entity_id, event_type, event)
       values ($1, $2, $3, $4, $5) on conflict do nothing`,
      [
        userId,
        event.operation_id,
        event.entity_id,
        event.event_type,
        JSON.stringify(withoutBodyValues(event)),
      ],
    );
}

/** Postgres error classes that mean "this write is not valid", not "try again". */
function toWriteError(error: unknown): unknown {
  if (error instanceof WriteError) return error;
  const code = (error as { code?: unknown })?.code;
  if (typeof code === "string") {
    if (code === "23505")
      return new WriteError(
        "REVISION_CONFLICT",
        "Der Datensatz kollidiert mit einem gespeicherten Stand. Erneut laden und noch einmal versuchen.",
      );
    if (code.startsWith("23"))
      return new WriteError(
        "VALIDATION_ERROR",
        "Die Änderung verletzt eine Regel der Datenbank.",
      );
  }
  return error;
}

export class PostgresArnoldStore implements ArnoldStore {
  readonly kind = "database" as const;
  readonly audit: AuditLogRepository;

  constructor(
    private readonly db: Database,
    private readonly userId: string,
    private readonly trackerId: string,
  ) {
    this.audit = {
      append: (events) =>
        db.asUser(userId, (client) => appendAudit(client, userId, events)),
    };
  }

  /**
   * The user's dataset. Within one request the rows are fetched once and
   * parsed for every reader anew; a write of this store drops them.
   */
  async read(): Promise<ArnoldDataset> {
    const rows = await readOncePerRequest(this, "dataset", () =>
      this.db.asUser(this.userId, (client) => datasetRows(client, this.userId)),
    );
    return parseDataset(rows, this.trackerId);
  }

  async hasOperation(requestId: string): Promise<boolean> {
    const found = await this.db.asUser(this.userId, (client) =>
      client.query(
        "select 1 from arnold.operations where user_id = $1 and request_id = $2",
        [this.userId, requestId],
      ),
    );
    return found.rowCount === 1;
  }

  async plansCreatedBy(requestPrefix: string): Promise<readonly string[]> {
    const found = await this.db.asUser(this.userId, (client) =>
      client.query<{ plan_version_id: string }>(
        `select distinct result #>> '{plan,version,plan_version_id}' as plan_version_id
           from arnold.operations
          where user_id = $1 and starts_with(request_id, $2)
            and result #>> '{plan,version,plan_version_id}' is not null`,
        [this.userId, requestPrefix],
      ),
    );
    return found.rows.map((row) => row.plan_version_id);
  }

  async write<T>(work: (tx: ArnoldTransaction) => Promise<T>): Promise<T> {
    const { userId, trackerId } = this;
    // Nothing read before this write is handed out after it, whether it
    // commits or fails half-way.
    forgetRequestReads();
    try {
      return await this.db.asUser(userId, async (client) => {
        // One writer per user at a time, across all server instances.
        await client.query(
          "select pg_advisory_xact_lock(hashtextextended($1, 11))",
          [userId],
        );
        let committed = false;
        const tx: ArnoldTransaction & WatchRecordingTransaction = {
          read: () => readDataset(client, userId, trackerId),
          operation: async (requestId) => {
            const found = await client.query<{
              request_id: string;
              fingerprint: string;
              actor: string;
              changes: unknown;
              result: unknown;
            }>(
              `select request_id, fingerprint, actor, changes, result
                 from arnold.operations where user_id = $1 and request_id = $2`,
              [userId, requestId],
            );
            const row = found.rows[0];
            if (!row) return undefined;
            return StoredOperationSchema.parse({
              requestId: row.request_id,
              fingerprint: row.fingerprint,
              actor: row.actor,
              changes: receiptRow(row.changes),
              audit: [],
              result: receiptRow(row.result),
            });
          },
          commit: async (operation: StoredOperation) => {
            if (committed)
              throw new Error(
                "Eine Transaktion speichert genau einen Vorgang.",
              );
            committed = true;
            const parsed = StoredOperationSchema.parse(operation);
            for (const change of parsed.changes)
              await applyChange(client, userId, change);
            await appendAudit(client, userId, parsed.audit);
            const receipt = await client.query(
              `insert into arnold.operations (user_id, request_id, fingerprint, actor, changes, result)
               values ($1, $2, $3, $4, $5, $6) on conflict do nothing`,
              [
                userId,
                parsed.requestId,
                parsed.fingerprint,
                parsed.actor,
                // Append only: a revoked consent could not reach these.
                JSON.stringify(withoutBodyValues(parsed.changes)),
                JSON.stringify(withoutBodyValues(parsed.result)),
              ],
            );
            if (receipt.rowCount !== 1)
              throw new WriteError(
                "DUPLICATE_OPERATION",
                "Operations-ID wurde gleichzeitig schon verwendet; dieselbe Anfrage erneut senden.",
                true,
              );
          },
          // Only after the workout in the same transaction; the device must
          // be one of this user's (foreign key with user_id).
          recordWatchWorkout: async (row: WatchRecordingRow) => {
            if (!committed)
              throw new Error("Aufzeichnung nur zusammen mit dem Training.");
            await client.query(
              `insert into arnold.workout_recordings
                 (user_id, client_session_id, device_id, started_at_utc, ended_at_utc, set_timings, app_version)
               values ($1, $2, $3, $4, $5, $6, $7)`,
              [
                userId,
                row.client_session_id,
                row.device_id,
                row.started_at_utc,
                row.ended_at_utc,
                JSON.stringify(row.set_timings),
                row.app_version,
              ],
            );
          },
        };
        return work(tx);
      });
    } catch (error) {
      throw toWriteError(error);
    } finally {
      forgetRequestReads();
    }
  }
}
