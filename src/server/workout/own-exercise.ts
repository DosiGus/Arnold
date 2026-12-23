/**
 * An exercise the catalog does not have, as a row of the account
 * (`create_exercise`). Pure. What the user stated is stored in the catalog's
 * own words: the movement as `family_key`, so the planner reads it like any
 * other exercise, and a hold as the family `hold` (counted in seconds).
 *
 * What a word settles by definition is filled in (a row has several joints, a
 * cable shows its own weight); what only the user can know, above all the
 * muscles, stays absent and is never guessed.
 */
import type { z } from "zod";
import type { ArnoldExercise } from "../../shared/arnold-schema-v1.js";
import {
  MUSCLE_GROUP_LABEL,
  MUSCLE_GROUP_OF,
  starterExercise,
  type ExerciseKind,
  type ExerciseMechanic,
} from "../../shared/exercise-starter-catalog.js";
import type {
  OwnMovement,
  WriteInputs,
} from "../../shared/workout-contract.js";

type Input = Omit<
  z.infer<(typeof WriteInputs)["create_exercise"]>,
  "request_id"
>;
type Fields = Omit<
  ArnoldExercise,
  | "exercise_id"
  | "status"
  | "created_at_utc"
  | "updated_at_utc"
  | "row_revision"
>;

const MECHANIC: Partial<Record<OwnMovement, ExerciseMechanic>> = {
  press: "compound",
  pull: "compound",
  row: "compound",
  squat: "compound",
  lunge: "compound",
  hinge: "compound",
  carry: "compound",
  jump: "compound",
  throw: "compound",
  olympic: "compound",
  fly: "isolation",
  raise: "isolation",
  extension: "isolation",
  curl: "isolation",
  shrug: "isolation",
  abduction: "isolation",
  adduction: "isolation",
  flexion: "isolation",
};
const KIND: Partial<Record<OwnMovement, ExerciseKind>> = {
  jump: "plyometric",
  throw: "plyometric",
  olympic: "power",
};

const slug = (name: string) =>
  name
    .normalize("NFKD")
    .replace(/\p{M}/gu, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-|-$/g, "") || "eigene";

/** How the weight of this equipment is counted when nobody said. */
function loadBasisOf(equipment: string): ArnoldExercise["default_load_basis"] {
  const text = equipment.toLowerCase();
  if (/kurzhantel|dumbbell/.test(text)) return "per_implement";
  if (/maschine|machine|kabel|cable/.test(text)) return "machine_display";
  if (/körpergewicht|bodyweight|ohne (geräte?|ausrüstung)\b/.test(text))
    return "bodyweight_only";
  return "total";
}

/** The stated fields of a new own exercise, or why they contradict. */
export function ownExerciseFields(
  input: Input,
): { ok: true; fields: Fields } | { ok: false; message: string } {
  if (input.measure === "reps" && input.movement === "hold")
    return {
      ok: false,
      message:
        "Eine Halteübung (movement hold) zählt Sekunden: measure seconds angeben oder weglassen.",
    };
  const movement: OwnMovement | undefined =
    input.measure === "seconds" ? "hold" : input.movement;
  const mode =
    input.default_execution_mode ??
    (input.unilateral ? "unilateral" : "bilateral_simultaneous");
  if (input.unilateral !== undefined && input.default_execution_mode)
    if (input.unilateral !== (input.default_execution_mode === "unilateral"))
      return {
        ok: false,
        message: "unilateral und default_execution_mode widersprechen sich.",
      };
  const load_basis = input.default_load_basis ?? loadBasisOf(input.equipment);
  const count =
    input.default_implement_count ??
    (load_basis === "per_implement" && mode !== "unilateral" ? 2 : 1);
  if (
    (mode === "unilateral" && count !== 1) ||
    (mode === "alternating" && count > 2)
  )
    return { ok: false, message: "Übungsdefaults sind widersprüchlich." };
  const primary = input.primary_muscles;
  // Without a muscle, strength would be a guess about an old kind of call.
  const kind =
    input.kind ??
    (movement && KIND[movement]) ??
    (primary ? ("strength" as const) : undefined);
  const mechanic = input.mechanic ?? (movement && MECHANIC[movement]);
  const secondary = input.secondary_muscles?.filter(
    (muscle) => !primary?.includes(muscle),
  );
  return {
    ok: true,
    fields: {
      name_de: input.name_de,
      name_en: input.name_en ?? null,
      family_key: movement ?? input.family_key ?? slug(input.name_de),
      variant_key: input.variant_key ?? slug(input.name_de),
      equipment: input.equipment,
      primary_muscle:
        input.primary_muscle ??
        (primary
          ? MUSCLE_GROUP_LABEL[MUSCLE_GROUP_OF[primary[0]!]]
          : "nicht angegeben"),
      ...(kind ? { kind } : {}),
      ...(mechanic ? { mechanic } : {}),
      ...(primary ? { primary_muscles: primary } : {}),
      ...(primary && secondary?.length ? { secondary_muscles: secondary } : {}),
      default_load_basis: load_basis,
      default_execution_mode: mode,
      default_implement_count: count,
    },
  };
}

/** Columns `create_exercise` may add to an own exercise that lacks muscles. */
export const CLASSIFICATION_COLUMNS = [
  "family_key",
  "primary_muscle",
  "kind",
  "mechanic",
  "primary_muscles",
  "secondary_muscles",
] as const;

/** An own exercise nobody has said the muscles of. */
export const isUnclassified = (exercise: ArnoldExercise): boolean =>
  !exercise.primary_muscles?.length &&
  starterExercise(exercise.exercise_id) === undefined;

/**
 * The same own exercise with the muscles it lacked. How it is measured and
 * loaded stays: sets may have been logged that way.
 */
export function classified(
  before: ArnoldExercise,
  fields: Fields,
  input: Input,
  now: string,
): ArnoldExercise {
  // A hold is another measure; sets of this exercise were counted in reps.
  const movement = input.movement === "hold" ? undefined : input.movement;
  const { family_key: _family, primary_muscle, kind, mechanic } = fields;
  return {
    ...before,
    ...(movement ? { family_key: movement } : {}),
    primary_muscle,
    ...((before.kind ?? kind) ? { kind: before.kind ?? kind } : {}),
    ...((before.mechanic ?? mechanic)
      ? { mechanic: before.mechanic ?? mechanic }
      : {}),
    primary_muscles: fields.primary_muscles,
    ...(fields.secondary_muscles
      ? { secondary_muscles: fields.secondary_muscles }
      : {}),
    updated_at_utc: now,
    row_revision: before.row_revision + 1,
  };
}
