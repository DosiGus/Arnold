import {
  ARNOLD_SCHEMA_VERSION,
  ArnoldDatasetSchema,
  ArnoldExerciseSchema,
  type ArnoldDataset,
  type ArnoldExercise,
} from "../../shared/arnold-schema-v1.js";
import {
  CATALOG_VERSION,
  MUSCLE_GROUP_LABEL,
  STARTER_EXERCISES,
  type StarterExercise,
} from "../../shared/exercise-starter-catalog.js";

/** The operation under which an account was brought to this catalog version. */
export const catalogRequestId = (version = CATALOG_VERSION) =>
  `exercise-catalog-v${version}`;

/**
 * What the catalog says about an exercise, as row fields. These are the
 * catalog's to set and to correct. How an exercise is loaded and executed
 * (load basis, execution, implements) is NOT among them: once a row exists
 * those belong to the account, because logged sets were measured that way.
 * Only an impossible execution is corrected (`executionPossible`).
 */
function catalogFields(exercise: StarterExercise) {
  return {
    name_de: exercise.name_de,
    name_en: exercise.name_en,
    equipment: exercise.equipment_label,
    primary_muscle: MUSCLE_GROUP_LABEL[exercise.muscle_group],
    family_key: exercise.family_key,
    kind: exercise.kind,
    mechanic: exercise.mechanic,
    level: exercise.level,
    primary_muscles: [...exercise.primary_muscles],
    secondary_muscles: [...exercise.secondary_muscles],
  };
}

/** A catalog exercise as a new row of an account. */
export function catalogRow(
  exercise: StarterExercise,
  timestamp: string,
): ArnoldExercise {
  return ArnoldExerciseSchema.parse({
    exercise_id: exercise.exercise_id,
    ...catalogFields(exercise),
    variant_key: exercise.exercise_id,
    default_load_basis: exercise.load_basis,
    default_execution_mode: exercise.execution_mode,
    default_implement_count: exercise.implement_count,
    status: "active",
    created_at_utc: timestamp,
    updated_at_utc: timestamp,
    row_revision: 1,
  });
}

/**
 * One-sided work has one implement, alternating at most two: the rule of the
 * plan check and of every logged set. The first catalog broke it for two
 * split squats, so a plan with them was refused in the accounts of that time.
 * No set can have been logged that way, which is why such a row is corrected.
 */
const executionPossible = (row: ArnoldExercise) =>
  row.default_execution_mode === "unilateral"
    ? row.default_implement_count === 1
    : row.default_execution_mode !== "alternating" ||
      row.default_implement_count <= 2;

const same = (a: unknown, b: unknown) =>
  JSON.stringify(a ?? null) === JSON.stringify(b ?? null);

/**
 * What brings an account's exercises up to the catalog: a new row for every
 * catalog exercise it lacks, and the catalog's own fields corrected where
 * they differ. Pure. A user's own exercises (ids outside the catalog) are
 * never touched, a retired exercise stays retired, and nothing is ever
 * removed: plans and logged sets may refer to any row.
 */
export function catalogChanges(
  exercises: readonly ArnoldExercise[],
  timestamp: string,
): { before: ArnoldExercise | null; after: ArnoldExercise }[] {
  const rows = new Map(exercises.map((row) => [row.exercise_id, row]));
  const changes: { before: ArnoldExercise | null; after: ArnoldExercise }[] =
    [];
  for (const exercise of STARTER_EXERCISES) {
    const before = rows.get(exercise.exercise_id);
    if (!before) {
      changes.push({ before: null, after: catalogRow(exercise, timestamp) });
      continue;
    }
    const fields = {
      ...catalogFields(exercise),
      ...(executionPossible(before)
        ? {}
        : {
            default_execution_mode: exercise.execution_mode,
            default_implement_count: exercise.implement_count,
          }),
    };
    const differs = Object.entries(fields).some(
      ([key, value]) => !same(before[key as keyof ArnoldExercise], value),
    );
    if (!differs) continue;
    changes.push({
      before,
      after: ArnoldExerciseSchema.parse({
        ...before,
        ...fields,
        // A later stamp than the row's own, also when clocks disagree.
        updated_at_utc:
          timestamp > before.updated_at_utc ? timestamp : before.updated_at_utc,
        row_revision: before.row_revision + 1,
      }),
    });
  }
  return changes;
}

/** The fixed settings of a user's tracker. */
export function trackerConfig(trackerId: string) {
  return {
    schema_id: "arnold.training_raw",
    schema_version: ARNOLD_SCHEMA_VERSION,
    template_version: "1.0.0",
    file_role: "USER_TRACKER",
    tracker_id: trackerId,
    unit_mass: "kg",
    date_storage: "ISO-8601",
    raw_data_policy: "NO_CALCULATED_COLUMNS",
    onboarding_storage: "BACKEND_ONLY",
    plan_history: "IMMUTABLE_VERSION_IDS",
    write_policy: "MCP_BACKEND_ONLY",
    master_data_policy: "NO_REAL_USER_DATA",
    deleted_record_policy: "TOMBSTONE",
    schema_fingerprint: "CONFIG|EXERCISES|PLANS|PLAN_ITEMS|WORKOUTS|SETS",
  } as const;
}

/**
 * A new tracker: the exercise catalog and nothing else — no invented
 * workouts, plans, sets or start weights. Every exercise a user can pick or a
 * plan can name exists in their data.
 */
export function newTrackerDataset(trackerId: string): ArnoldDataset {
  const config = trackerConfig(trackerId);
  const timestamp = new Date().toISOString();
  return ArnoldDatasetSchema.parse({
    config,
    configEntries: Object.entries(config).map(([key, value]) => ({
      key,
      value,
      description: null,
    })),
    exercises: STARTER_EXERCISES.map((exercise) =>
      catalogRow(exercise, timestamp),
    ),
    plans: [],
    planItems: [],
    workouts: [],
    sets: [],
  });
}
