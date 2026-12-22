/**
 * Search in the user's exercise catalog, for the model.
 *
 * The whole catalog (320 and more entries) no longer rides along in every
 * answer; the model sees the user's own exercises there and looks up any
 * other one here by name. Pure: the same catalog and query give the same
 * result in the same order.
 */
import { z } from "zod";
import {
  ArnoldExecutionModeSchema,
  ArnoldLoadBasisSchema,
  type ArnoldExercise,
} from "./arnold-schema-v1.js";
import {
  EXERCISE_KINDS,
  EXERCISE_LEVELS,
  EXERCISE_MECHANICS,
  MUSCLES,
} from "./exercise-starter-catalog.js";

export const EXERCISE_SEARCH_DEFAULT_LIMIT = 12;
export const EXERCISE_SEARCH_MAX_LIMIT = 30;

export const FindExercisesInputSchema = z.strictObject({
  query: z
    .string()
    .trim()
    .min(1)
    .max(80)
    .optional()
    .describe(
      "Name oder Teil des Namens, deutsch oder englisch, wie der Nutzer ihn nennt (z. B. „Bankdrücken“, „bizeps curl kurzhantel“). Mehrere Wörter müssen alle vorkommen.",
    ),
  muscle: z
    .enum(MUSCLES)
    .optional()
    .describe("Nur Übungen, die diesen Muskel hauptsächlich trainieren."),
  equipment: z
    .string()
    .trim()
    .min(1)
    .max(60)
    .optional()
    .describe("Nur Übungen mit diesem Gerät (z. B. „Kurzhantel“, „Kabelzug“)."),
  limit: z
    .number()
    .int()
    .min(1)
    .max(EXERCISE_SEARCH_MAX_LIMIT)
    .optional()
    .describe(
      `Höchstzahl der Treffer (Standard ${EXERCISE_SEARCH_DEFAULT_LIMIT}).`,
    ),
});
export type FindExercisesInput = z.infer<typeof FindExercisesInputSchema>;

export const FoundExerciseSchema = z.strictObject({
  exercise_id: z.string(),
  name_de: z.string(),
  name_en: z.string().nullable(),
  equipment: z.string(),
  primary_muscle: z.string(),
  default_load_basis: ArnoldLoadBasisSchema,
  default_execution_mode: ArnoldExecutionModeSchema,
  default_implement_count: z.number().int(),
  kind: z.enum(EXERCISE_KINDS).optional(),
  mechanic: z.enum(EXERCISE_MECHANICS).optional(),
  level: z.enum(EXERCISE_LEVELS).optional(),
  primary_muscles: z.array(z.enum(MUSCLES)).optional(),
  secondary_muscles: z.array(z.enum(MUSCLES)).optional(),
});

export const FindExercisesResultSchema = z.strictObject({
  /** How the hits fit: every word found, or only some (then ask the user). */
  match: z.enum(["all_words", "some_words", "none"]),
  /** All hits of this kind, also those beyond `limit`. */
  total: z.number().int().min(0),
  exercises: z.array(FoundExerciseSchema),
});
export type FindExercisesResult = z.infer<typeof FindExercisesResultSchema>;

/** Lower case, no accents, ß as ss, everything else that is no letter or digit a space. */
export function searchKey(text: string): string {
  return text
    .toLowerCase()
    .replace(/ß/g, "ss")
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[^a-z0-9]+/g, " ")
    .trim();
}

const found = (e: ArnoldExercise): z.infer<typeof FoundExerciseSchema> => ({
  exercise_id: e.exercise_id,
  name_de: e.name_de,
  name_en: e.name_en ?? null,
  equipment: e.equipment,
  primary_muscle: e.primary_muscle,
  default_load_basis: e.default_load_basis,
  default_execution_mode: e.default_execution_mode,
  default_implement_count: e.default_implement_count,
  ...(e.kind ? { kind: e.kind } : {}),
  ...(e.mechanic ? { mechanic: e.mechanic } : {}),
  ...(e.level ? { level: e.level } : {}),
  ...(e.primary_muscles ? { primary_muscles: [...e.primary_muscles] } : {}),
  ...(e.secondary_muscles
    ? { secondary_muscles: [...e.secondary_muscles] }
    : {}),
});

/**
 * Active exercises that fit. A hit needs every word of the query in name,
 * id, equipment or muscle group; without such a hit, exercises with at least
 * one word are returned as `some_words`, best first. Order: name equals the
 * query, name starts with it, every word in the name, then the rest; within
 * a group by German name.
 */
export function findExercises(
  catalog: readonly ArnoldExercise[],
  input: FindExercisesInput,
): FindExercisesResult {
  const limit = input.limit ?? EXERCISE_SEARCH_DEFAULT_LIMIT;
  const equipment = input.equipment ? searchKey(input.equipment) : null;
  const pool = catalog.filter(
    (e) =>
      e.status === "active" &&
      (!input.muscle || e.primary_muscles?.includes(input.muscle)) &&
      (!equipment || searchKey(e.equipment).includes(equipment)),
  );
  const byName = (a: ArnoldExercise, b: ArnoldExercise) =>
    a.name_de.localeCompare(b.name_de, "de") ||
    a.exercise_id.localeCompare(b.exercise_id);
  const answer = (
    match: FindExercisesResult["match"],
    hits: ArnoldExercise[],
  ): FindExercisesResult => ({
    match: hits.length ? match : "none",
    total: hits.length,
    exercises: hits.slice(0, limit).map(found),
  });
  const query = input.query ? searchKey(input.query) : "";
  if (!query) return answer("all_words", [...pool].sort(byName));
  const words = query.split(" ");
  const scored = pool.map((e) => {
    const names = [searchKey(e.name_de), searchKey(e.name_en ?? "")];
    const all = `${names.join(" ")} ${searchKey(e.exercise_id)} ${searchKey(e.equipment)} ${searchKey(e.primary_muscle)}`;
    const inAll = words.filter((w) => all.includes(w)).length;
    const rank = names.includes(query)
      ? 0
      : names.some((n) => n.startsWith(query))
        ? 1
        : names.some((n) => words.every((w) => n.includes(w)))
          ? 2
          : 3;
    return { e, inAll, rank };
  });
  const whole = scored
    .filter((s) => s.inAll === words.length)
    .sort((a, b) => a.rank - b.rank || byName(a.e, b.e));
  if (whole.length)
    return answer(
      "all_words",
      whole.map((s) => s.e),
    );
  const partial = scored
    .filter((s) => s.inAll > 0)
    .sort((a, b) => b.inAll - a.inAll || byName(a.e, b.e));
  return answer(
    "some_words",
    partial.map((s) => s.e),
  );
}
