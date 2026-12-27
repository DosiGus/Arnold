/**
 * Account tools: what Arnold stores about a user and how it is deleted.
 *
 * `delete_arnold_account` runs in two stages. The first call returns a
 * summary and a short-lived confirmation token; only the card sends the token
 * back, after an explicit click. ChatGPT never sends it on its own.
 *
 * Where the token travels: the card reads the full first-stage answer
 * (`DeleteAccountConfirmSchema`) from `_meta.arnold.delete_account`, which the
 * model does not see. `structuredContent`, which the model sees, is the same
 * answer without the token (`DeleteAccountConfirmPublicSchema`).
 */
import { z } from "zod";

const isoDateTime = z.string().datetime({ offset: true });

export const DeleteAccountInputSchema = z.strictObject({
  confirmation_token: z.string().min(16).max(256).optional(),
});
export type DeleteAccountInput = z.infer<typeof DeleteAccountInputSchema>;

/** First stage: what would be deleted. Nothing is deleted yet. */
export const DeleteAccountConfirmSchema = z.strictObject({
  stage: z.literal("confirm"),
  summary: z.strictObject({
    /** German labels of everything Arnold stores about this user. */
    stored_items: z.array(z.string()),
    /**
     * Only when the login at the provider (with the e-mail address) stays:
     * the card then says so and where to ask for its deletion.
     */
    login_remains: z.literal(true).optional(),
  }),
  confirmation_token: z.string().min(16),
  expires_at: isoDateTime,
});

/** Second stage: everything Arnold stored about the user is gone. */
export const DeleteAccountDeletedSchema = z.strictObject({
  stage: z.literal("deleted"),
});

export const DeleteAccountResponseSchema = z.discriminatedUnion("stage", [
  DeleteAccountConfirmSchema,
  DeleteAccountDeletedSchema,
]);
export type DeleteAccountResponse = z.infer<typeof DeleteAccountResponseSchema>;

/** The first stage as the model sees it: no token. */
export const DeleteAccountConfirmPublicSchema = DeleteAccountConfirmSchema.omit(
  { confirmation_token: true },
);

/** `structuredContent` of `delete_arnold_account`. */
export const DeleteAccountPublicResponseSchema = z.discriminatedUnion("stage", [
  DeleteAccountConfirmPublicSchema,
  DeleteAccountDeletedSchema,
]);

export const DELETE_ACCOUNT_ERROR_CODES = [
  /** The token is unknown, already used, belongs to someone else or expired. */
  "CONFIRMATION_INVALID",
  /** The provider did not confirm deleting the login; nothing was deleted. */
  "LOGIN_REMOVAL_FAILED",
  "STORAGE_UNAVAILABLE",
] as const;

/* ------------------------------------------------ copy of the own data */

/**
 * `export_arnold_data`: the card gets a short-lived link to the download in
 * `_meta.arnold.data_export`. What the model sees says only that there is one.
 */
export const DataExportPublicSchema = z.strictObject({
  data_export: z.literal("ready"),
  expires_at: isoDateTime,
});
export const DataExportLinkSchema = z.strictObject({
  url: z.url({ protocol: /^https?$/ }),
  expires_at: isoDateTime,
});
export type DataExportLink = z.infer<typeof DataExportLinkSchema>;

/* ------------------------------------------------------- stored data (B7) */

export const STORED_DATA_KEYS = [
  "account",
  "setup",
  "health_notice",
  "training_data",
  "mobility",
  "write_journal",
  "audit_log",
  "garmin_watches",
  "watch_recordings",
  "watch_health",
  "heart_rate_zones",
  "garmin_daily_values",
  "health_consent",
] as const;
export type StoredDataKey = (typeof STORED_DATA_KEYS)[number];

/**
 * Which tables each kind of data covers. A test compares this with the
 * database: a new table with user data has to appear in the answer to "Was
 * speichert ihr über mich?".
 */
export const STORED_DATA_TABLES: Readonly<
  Record<StoredDataKey, readonly string[]>
> = {
  account: ["users", "identity_connections"],
  setup: ["onboarding_sessions"],
  health_notice: ["health_notice_acknowledgements"],
  training_data: [
    "exercises",
    "plan_versions",
    "plan_items",
    "plan_adjustments",
    "plan_run_sessions",
    "plan_cardio_sessions",
    "workouts",
    "sets",
    "run_profiles",
    "runs",
    "run_segments",
    "cardio_results",
    "goals",
    "body_weights",
  ],
  mobility: ["mobility_profiles", "plan_mobility_sessions", "mobility_results"],
  write_journal: ["operations"],
  audit_log: ["audit_events"],
  garmin_watches: ["watch_devices", "watch_pairings", "watch_plan_receipts"],
  watch_recordings: ["workout_recordings"],
  watch_health: ["workout_health"],
  heart_rate_zones: ["run_hr_zones"],
  garmin_daily_values: [
    "health_daily",
    "health_daily_raw",
    "health_daily_sync",
  ],
  health_consent: ["health_consents"],
};

/** One kind of data Arnold keeps on its own server about the user. */
export const StoredDataItemSchema = z.strictObject({
  key: z.enum(STORED_DATA_KEYS),
  /** German label for the user. */
  label: z.string(),
  /** What it contains, in plain German. Never the content itself. */
  contains: z.string(),
  /** Number of records, where counting makes sense. */
  count: z.number().int().nonnegative().nullable(),
  oldest_at: isoDateTime.nullable(),
  newest_at: isoDateTime.nullable(),
  /** How long it is kept, in plain German. */
  kept: z.string(),
});
export type StoredDataItem = z.infer<typeof StoredDataItemSchema>;

export const StoredDataSchema = z.strictObject({
  items: z.array(StoredDataItemSchema),
  retention_days: z.number().int().positive(),
});
export type StoredData = z.infer<typeof StoredDataSchema>;
