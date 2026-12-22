/**
 * `find_exercises`: the model's way to an exercise that is not part of the
 * answer it already has. The search itself is pure (`exercise-search.ts`);
 * this file only reads the caller's own catalog.
 */
import type { McpServer } from "@modelcontextprotocol/server";
import {
  FindExercisesInputSchema,
  FindExercisesResultSchema,
  findExercises,
} from "../shared/exercise-search.js";
import type { ArnoldDataset } from "../shared/arnold-schema-v1.js";
import { READ_ONLY } from "./tool-annotations.js";

export function registerExerciseSearch(
  server: McpServer,
  load: () => Promise<ArnoldDataset>,
  failure: (error: unknown) => {
    content: { type: "text"; text: string }[];
    isError: true;
  },
) {
  server.registerTool(
    "find_exercises",
    {
      title: "Übung im Katalog suchen",
      description:
        "Sucht eine Übung im Übungskatalog des Nutzers nach Namen (deutsch oder englisch), Hauptmuskel oder Gerät und liefert exercise_id, Namen, Gerät, Muskeln und die Lastangabe der Übung. Verwenden, wenn eine Übung gebraucht wird, die in der vorliegenden Antwort nicht steht: get_workout, get_arnold_dashboard und get_plan_editor_context nennen in exercises nur die Übungen des Plans und die schon trainierten. Für Übungen zum Eintragen (log_workout, log_workout_sets), für Planänderungen, Ziele und den Übungsverlauf die exercise_id von hier nehmen, nie raten. match some_words heißt: kein genauer Treffer, nur ähnliche; dann den Nutzer fragen, welche Übung gemeint ist. Ohne Treffer nachfragen oder create_exercise anbieten. Ändert nichts.",
      inputSchema: FindExercisesInputSchema,
      outputSchema: FindExercisesResultSchema,
      annotations: READ_ONLY,
    },
    async (input) => {
      try {
        const result = findExercises((await load()).exercises, input);
        return {
          content: [
            {
              type: "text" as const,
              text:
                result.match === "none"
                  ? "Keine passende Übung im Katalog."
                  : result.match === "some_words"
                    ? `Kein genauer Treffer; ${result.total} ähnliche Übungen. Den Nutzer fragen, welche gemeint ist.`
                    : `${result.total} Übungen gefunden${result.total > result.exercises.length ? `, ${result.exercises.length} geliefert (genauer suchen oder limit erhöhen)` : ""}.`,
            },
          ],
          structuredContent: result,
        };
      } catch (error) {
        return failure(error);
      }
    },
  );
}
