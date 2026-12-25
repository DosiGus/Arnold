/**
 * The one list of the fields a plan position carries besides its identity.
 *
 * Positions are copied in many places (duplicate a session, derive a version,
 * replace an exercise, adjust for a period, compare two versions, read a row
 * back). Each place used to keep its own hand-written field list, and a field
 * missing from one of them was lost without any error. Every one of those
 * places now reads this register, so a new field is one new row here.
 *
 * Pure and free of I/O. Not in the register on purpose: identifiers and
 * ordering (`plan_item_id`, `plan_version_id`, `session_id`, `session_name`,
 * `session_order`, `exercise_order`, `exercise_id`), `status` and
 * `row_revision`. A test keeps the register and `ArnoldPlanItemSchema` in step.
 */
import type { ArnoldExercise, ArnoldPlanItem } from "./arnold-schema-v1.js";
import {
  EXECUTION_MODE_LABEL,
  EXERCISE_ROLE_LABEL,
  LOAD_BASIS_LABEL,
  SET_SCHEME_LABEL,
  formatNumber,
  targetRirLabel,
} from "./arnold-format.js";

/** Every column of a plan position except identifiers and ordering. */
export type PlanItemField = Exclude<
  keyof ArnoldPlanItem,
  | "plan_item_id"
  | "plan_version_id"
  | "session_id"
  | "session_name"
  | "session_order"
  | "exercise_order"
  | "exercise_id"
  | "status"
  | "row_revision"
>;

/**
 * - `target`: what the position prescribes (compared as a retargeting).
 * - `execution`: how the movement is done (compared as an execution change).
 * - `session_setting`: lives on the session but is stored on every position.
 * - `server`: written by the server only, never by a caller.
 */
export type PlanItemFieldKind =
  "target" | "execution" | "session_setting" | "server";

/**
 * What happens to the field when an exercise is replaced by another movement.
 * - `keep`: stays, unless the caller states a new value (`??`).
 * - `clear`: belongs to the old movement; becomes the catalog default or
 *   unknown unless the caller states a value.
 * - `place`: belongs to the place in the session; stays, and the caller may
 *   state a new value or clear it with null.
 */
export type PlanItemOnReplace = "keep" | "clear" | "place";

/**
 * What a temporary adjustment (`itemRows`) does with the field.
 * - `copy`: taken from the base position.
 * - `null_if_replaced`: copied, but unknown for a swapped exercise.
 * - `catalog_default_if_replaced`: copied, but the catalog default for a
 *   swapped exercise.
 * - `adjusted`: comes from the adjusted position (shortened sets and rest).
 * - `skip`: not carried into the temporary version.
 */
export type PlanItemOnAdjustment =
  | "copy"
  | "null_if_replaced"
  | "catalog_default_if_replaced"
  | "adjusted"
  | "skip";

export interface PlanItemFieldSpec {
  field: PlanItemField;
  kind: PlanItemFieldKind;
  /** Duplicating a session copies the field (deriving a version copies all but `server`). */
  on_duplicate: boolean;
  on_replace: PlanItemOnReplace;
  on_adjustment: PlanItemOnAdjustment;
  /** True: a row without a value has no such key instead of null (migrations 013/015). */
  absent_when_null: boolean;
  /** Catalog column that fills the field when nobody states it, or null. */
  catalog_default: keyof ArnoldExercise | null;
  /** Part of the version comparison: which group and how it is labelled. */
  compare: { group: "target" | "execution"; label: string } | null;
  /** Short label in the change card, or null when the card does not name it. */
  row_label: string | null;
  /** The value as the user reads it; absent: `String(value)`. */
  display?: (value: unknown) => string;
}

export const PLAN_ITEM_FIELDS: readonly PlanItemFieldSpec[] = [
  {
    field: "target_sets",
    kind: "target",
    on_duplicate: true,
    on_replace: "keep",
    on_adjustment: "adjusted",
    absent_when_null: false,
    catalog_default: null,
    compare: { group: "target", label: "Zielsätze" },
    row_label: "Sätze",
  },
  {
    field: "rep_min",
    kind: "target",
    on_duplicate: true,
    on_replace: "keep",
    on_adjustment: "copy",
    absent_when_null: false,
    catalog_default: null,
    compare: { group: "target", label: "Wiederholungsminimum" },
    row_label: "Wiederholungen ab",
  },
  {
    field: "rep_max",
    kind: "target",
    on_duplicate: true,
    on_replace: "keep",
    on_adjustment: "copy",
    absent_when_null: false,
    catalog_default: null,
    compare: { group: "target", label: "Wiederholungsmaximum" },
    row_label: "Wiederholungen bis",
  },
  {
    field: "target_load_kg",
    kind: "target",
    on_duplicate: true,
    on_replace: "clear",
    on_adjustment: "null_if_replaced",
    absent_when_null: false,
    catalog_default: null,
    compare: { group: "target", label: "Zielgewicht" },
    row_label: "Gewicht",
    display: (value) => `${formatNumber(value as number, 2)} kg`,
  },
  {
    field: "target_load_basis",
    kind: "target",
    on_duplicate: true,
    on_replace: "clear",
    on_adjustment: "catalog_default_if_replaced",
    absent_when_null: false,
    catalog_default: "default_load_basis",
    compare: { group: "target", label: "Gewichtsdefinition" },
    row_label: "Gewichtsdefinition",
    display: (value) =>
      LOAD_BASIS_LABEL[value as keyof typeof LOAD_BASIS_LABEL],
  },
  {
    field: "rest_seconds",
    kind: "target",
    on_duplicate: true,
    on_replace: "keep",
    on_adjustment: "adjusted",
    absent_when_null: false,
    catalog_default: null,
    compare: { group: "target", label: "Pause" },
    row_label: "Pause",
    display: (value) => `${value} s`,
  },
  {
    field: "notes",
    kind: "target",
    on_duplicate: true,
    on_replace: "clear",
    // The adjustment writes its own note for a swapped exercise.
    on_adjustment: "null_if_replaced",
    absent_when_null: false,
    catalog_default: null,
    compare: { group: "target", label: "Notiz" },
    row_label: "Notiz",
  },
  {
    field: "exercise_role",
    kind: "target",
    on_duplicate: true,
    on_replace: "place",
    on_adjustment: "copy",
    absent_when_null: true,
    catalog_default: null,
    compare: { group: "target", label: "Rolle" },
    row_label: "Rolle",
    display: (value) =>
      EXERCISE_ROLE_LABEL[value as keyof typeof EXERCISE_ROLE_LABEL],
  },
  {
    field: "target_rir",
    kind: "target",
    on_duplicate: true,
    on_replace: "place",
    // A lighter adjustment recomputes it in `itemRows` (the one named exception).
    on_adjustment: "copy",
    absent_when_null: true,
    catalog_default: null,
    compare: { group: "target", label: "Anstrengung" },
    row_label: "Anstrengung",
    display: (value) => targetRirLabel(value as number),
  },
  {
    field: "set_scheme",
    kind: "target",
    on_duplicate: true,
    on_replace: "place",
    on_adjustment: "copy",
    absent_when_null: true,
    catalog_default: null,
    compare: { group: "target", label: "Satzaufbau" },
    row_label: "Satzaufbau",
    display: (value) =>
      SET_SCHEME_LABEL[value as keyof typeof SET_SCHEME_LABEL],
  },
  {
    field: "target_execution_mode",
    kind: "execution",
    on_duplicate: true,
    on_replace: "clear",
    on_adjustment: "catalog_default_if_replaced",
    absent_when_null: false,
    catalog_default: "default_execution_mode",
    compare: { group: "execution", label: "Ausführung" },
    row_label: "Ausführung",
    display: (value) =>
      EXECUTION_MODE_LABEL[value as keyof typeof EXECUTION_MODE_LABEL],
  },
  {
    field: "target_implement_count",
    kind: "execution",
    on_duplicate: true,
    on_replace: "clear",
    // Today a swapped exercise in an adjustment has an unknown count, while a
    // replacement in a draft takes the catalog default. Both stay as they are.
    on_adjustment: "null_if_replaced",
    absent_when_null: false,
    catalog_default: "default_implement_count",
    compare: { group: "execution", label: "Anzahl Geräte" },
    row_label: "Anzahl Geräte",
  },
  {
    field: "preferred_weekday",
    kind: "session_setting",
    // A copy of a session is another day; deriving a version keeps the day.
    on_duplicate: false,
    on_replace: "keep",
    on_adjustment: "skip",
    absent_when_null: true,
    catalog_default: null,
    compare: null,
    row_label: null,
  },
  {
    field: "cardio_finisher_min",
    kind: "session_setting",
    on_duplicate: true,
    on_replace: "keep",
    on_adjustment: "skip",
    absent_when_null: true,
    catalog_default: null,
    compare: null,
    row_label: null,
  },
  // Migration 016. Hold time and superset belong to the position; the place
  // binding is the server's alone and never part of a tool's targets (OR-09).
  {
    field: "target_seconds",
    kind: "target",
    on_duplicate: true,
    on_replace: "place",
    on_adjustment: "copy",
    absent_when_null: true,
    catalog_default: null,
    compare: { group: "target", label: "Haltezeit" },
    row_label: "Haltezeit",
    display: (value) => `${value} s`,
  },
  {
    field: "superset_group",
    kind: "target",
    on_duplicate: true,
    on_replace: "place",
    on_adjustment: "copy",
    absent_when_null: true,
    catalog_default: null,
    compare: { group: "target", label: "Supersatz" },
    row_label: "Supersatz",
    display: (value) => `Paar ${value}`,
  },
  {
    field: "slot_id",
    kind: "server",
    on_duplicate: true,
    on_replace: "place",
    on_adjustment: "copy",
    absent_when_null: true,
    catalog_default: null,
    compare: null,
    row_label: null,
  },
  // Migration 018: belongs to the weight and goes with it.
  {
    field: "load_confirmed",
    kind: "server",
    on_duplicate: true,
    on_replace: "clear",
    on_adjustment: "null_if_replaced",
    absent_when_null: true,
    catalog_default: null,
    compare: null,
    row_label: null,
  },
];

const SPEC_BY_FIELD = new Map<string, PlanItemFieldSpec>(
  PLAN_ITEM_FIELDS.map((spec) => [spec.field, spec]),
);

/** The register row of a field; undefined for a name that is not a position field. */
export const planItemField = (field: string): PlanItemFieldSpec | undefined =>
  SPEC_BY_FIELD.get(field);

/** Fields a position row carries for itself (everything but session settings). */
export const POSITION_FIELDS: readonly PlanItemFieldSpec[] =
  PLAN_ITEM_FIELDS.filter((spec) => spec.kind !== "session_setting");

/** Fields that live on the session and are stored on each of its positions. */
export const SESSION_SETTING_FIELDS: readonly PlanItemFieldSpec[] =
  PLAN_ITEM_FIELDS.filter((spec) => spec.kind === "session_setting");

type Source = Readonly<Record<string, unknown>>;

/**
 * The listed fields of `source` as a row stores them: a field that is absent
 * when null appears only when it has a value, every other field appears as it
 * is. Callers say null for "not stated"; a row never holds null in the former.
 */
export function fieldsAsStored(
  source: object,
  fields: readonly PlanItemFieldSpec[],
): Record<string, unknown> {
  const values = source as Source;
  const out: Record<string, unknown> = {};
  for (const spec of fields) {
    const value = values[spec.field];
    if (spec.absent_when_null ? value != null : value !== undefined)
      out[spec.field] = value;
  }
  return out;
}

/** What `duplicate_session` and `sessionInputsOf` take over from a position. */
export function duplicatedFields(source: object): Record<string, unknown> {
  return fieldsAsStored(
    source,
    POSITION_FIELDS.filter((spec) => spec.on_duplicate),
  );
}

/**
 * The session settings of a position or an input.
 * `onlyDuplicated`: just those a copied session keeps.
 */
export function sessionSettingsOf(
  source: object,
  onlyDuplicated = false,
): Record<string, number> {
  return fieldsAsStored(
    source,
    SESSION_SETTING_FIELDS.filter(
      (spec) => !onlyDuplicated || spec.on_duplicate,
    ),
  ) as Record<string, number>;
}

/**
 * Reads a database row back: the absent-when-null columns lose their key when
 * null, so rows and receipts written before those columns still compare equal.
 */
export function rowWithoutNulls<T extends object>(row: T): T {
  const rest = { ...row } as Record<string, unknown>;
  for (const spec of PLAN_ITEM_FIELDS)
    if (spec.absent_when_null) delete rest[spec.field];
  return {
    ...rest,
    ...fieldsAsStored(
      row,
      PLAN_ITEM_FIELDS.filter((spec) => spec.absent_when_null),
    ),
  } as T;
}

/** A comparison group of the register as `[field, label]` pairs. */
export function comparisonFields(
  group: "target" | "execution",
): readonly (readonly [PlanItemField, string])[] {
  return PLAN_ITEM_FIELDS.flatMap((spec) =>
    spec.compare?.group === group
      ? [[spec.field, spec.compare.label] as const]
      : [],
  );
}

/** The change-card labels of the fields, keyed by field name. */
export function rowLabels(): Record<string, string> {
  const labels: Record<string, string> = {};
  for (const spec of PLAN_ITEM_FIELDS)
    if (spec.row_label !== null) labels[spec.field] = spec.row_label;
  return labels;
}

/** A field value as the user reads it in a comparison; null when there is none. */
export function displayField(field: string, value: unknown): string | null {
  if (value === null || value === undefined) return null;
  const spec = SPEC_BY_FIELD.get(field);
  return spec?.display ? spec.display(value) : String(value);
}

/** Position fields a row leaves out when they hold no value (role, effort, scheme). */
export const SPARSE_POSITION_FIELDS: readonly PlanItemFieldSpec[] =
  POSITION_FIELDS.filter((spec) => spec.absent_when_null);
