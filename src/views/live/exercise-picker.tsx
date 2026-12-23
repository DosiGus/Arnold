/**
 * Another exercise for today's training: suggestions for a planned place
 * (`get_exercise_alternatives`) and the search of the catalog
 * (`find_exercises`). Picking changes the training only, never the plan.
 */
import { Button } from "@openai/apps-sdk-ui/components/Button";
import { Input } from "@openai/apps-sdk-ui/components/Input";
import { useEffect, useState } from "react";
import { ExerciseAlternativesSchema } from "../../shared/exercise-alternatives-contract.js";
import { FindExercisesResultSchema } from "../../shared/exercise-search.js";
import type { WorkoutContext } from "../../shared/workout-contract.js";
import { useArnoldTool } from "../arnold-client.js";
import { Note } from "./card-kit.js";

type Exercise = WorkoutContext["exercises"][number];
type Hits = { query: string; ids: string[] } | { query: string; failed: true };

export function ExercisePicker({
  title,
  place,
  catalog,
  taken,
  onPick,
  onClose,
}: {
  title: string;
  /** The planned position to suggest something for; null: search only. */
  place: { planItemId: string; planVersionId: string } | null;
  catalog: readonly Exercise[];
  /** Exercises already in this training. */
  taken: (exerciseId: string) => boolean;
  onPick: (exercise: Exercise) => void;
  onClose: () => void;
}) {
  const { call: suggest } = useArnoldTool(
    "get_exercise_alternatives",
    ExerciseAlternativesSchema,
  );
  const { call: find } = useArnoldTool(
    "find_exercises",
    FindExercisesResultSchema,
  );
  const [suggested, setSuggested] = useState<string[]>([]);
  const [search, setSearch] = useState("");
  const [hits, setHits] = useState<Hits | null>(null);
  const query = search.trim();
  const planItemId = place?.planItemId;
  const planVersionId = place?.planVersionId;
  useEffect(() => {
    if (!planItemId) return;
    let live = true;
    suggest({ plan_item_id: planItemId, plan_version_id: planVersionId })
      .then(
        (r) => live && setSuggested(r.alternatives.map((a) => a.exercise_id)),
      )
      // Without suggestions the search is still there.
      .catch(() => undefined);
    return () => {
      live = false;
    };
  }, [suggest, planItemId, planVersionId]);
  useEffect(() => {
    if (!query) return setHits(null);
    let live = true;
    const timer = setTimeout(() => {
      find({ query: query.slice(0, 80), limit: 20 })
        .then(
          (r) =>
            live &&
            setHits({ query, ids: r.exercises.map((e) => e.exercise_id) }),
        )
        .catch(() => live && setHits({ query, failed: true }));
    }, 300);
    return () => {
      live = false;
      clearTimeout(timer);
    };
  }, [find, query]);

  const ids = !query ? suggested : hits && "ids" in hits ? hits.ids : [];
  const rows = ids.flatMap((id) => {
    const found = taken(id)
      ? undefined
      : catalog.find((e) => e.exercise_id === id);
    return found ? [found] : [];
  });
  return (
    <div role="group" aria-label={title} className="flex flex-col gap-2">
      <span className="font-medium">{title}</span>
      <Note>Nur für heute, dein Plan bleibt.</Note>
      <Input
        type="search"
        aria-label="Übung suchen"
        placeholder="Übung suchen"
        value={search}
        onChange={(e) => setSearch(e.target.value)}
      />
      {query &&
        (hits?.query !== query ? (
          <p role="status" className="m-0 text-sm text-secondary">
            Sucht …
          </p>
        ) : "failed" in hits ? (
          <p role="status" className="m-0 text-sm text-secondary">
            Die Suche geht gerade nicht. Versuche es noch einmal.
          </p>
        ) : (
          !rows.length && (
            <p role="status" className="m-0 text-sm text-secondary">
              Keine weitere Übung gefunden.
            </p>
          )
        ))}
      {rows.length > 0 && (
        <ul
          aria-label={query ? "Treffer" : "Vorschläge"}
          className="m-0 flex list-none flex-col p-0"
        >
          {rows.map((e) => (
            <li key={e.exercise_id}>
              <button
                type="button"
                onClick={() => onPick(e)}
                className="flex min-h-11 w-full cursor-pointer flex-col justify-center rounded-lg border-0 bg-transparent px-2 py-1.5 text-left hover:bg-secondary-soft focus-visible:outline-2"
              >
                {e.name_de}
              </button>
            </li>
          ))}
        </ul>
      )}
      <Button color="secondary" variant="ghost" block onClick={onClose}>
        Abbrechen
      </Button>
    </div>
  );
}
