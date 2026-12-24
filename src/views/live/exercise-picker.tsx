/**
 * Another exercise for today's training: the plan's own list
 * (`ExerciseChooser`) over the exercises of the account, with suggestions for
 * a planned place (`get_exercise_alternatives`). Picking changes the training
 * only, never the plan.
 */
import { useEffect, useMemo, useState } from "react";
import { ExerciseAlternativesSchema } from "../../shared/exercise-alternatives-contract.js";
import type { WorkoutContext } from "../../shared/workout-contract.js";
import { useArnoldTool } from "../arnold-client.js";
import {
  candidatesOf,
  suggestedChoices,
  type Choice,
} from "../model/exercise-choice.js";
import { ExerciseChooser } from "../onboarding/proposal-exercises.js";

type Exercise = WorkoutContext["exercises"][number];

export function ExercisePicker({
  title,
  place,
  catalog,
  taken,
  onPick,
  onClose,
}: {
  title: string;
  /** The planned position to suggest something for; null: usual exercises. */
  place: { planItemId: string; planVersionId: string } | null;
  /** Every exercise of the account, the user's own ones too. */
  catalog: readonly Exercise[];
  /** Exercises already in this training. */
  taken: (exerciseId: string) => boolean;
  onPick: (exercise: Exercise) => void;
  onClose: () => void;
}) {
  const { call } = useArnoldTool(
    "get_exercise_alternatives",
    ExerciseAlternativesSchema,
  );
  const [found, setFound] = useState<readonly Choice[]>();
  const [failed, setFailed] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const planItemId = place?.planItemId;
  const planVersionId = place?.planVersionId;
  useEffect(() => {
    if (!planItemId) return;
    let live = true;
    setFailed(false);
    call({ plan_item_id: planItemId, plan_version_id: planVersionId })
      .then((r) => live && setFound(r.alternatives))
      .catch(() => live && setFailed(true));
    return () => {
      live = false;
    };
  }, [call, planItemId, planVersionId, attempt]);
  const offered = useMemo(
    () =>
      candidatesOf(
        catalog.map((e) => ({
          exercise_id: e.exercise_id,
          name_de: e.name_de,
          equipment_label: e.equipment,
        })),
      ),
    [catalog],
  );
  const present = new Set(
    catalog.map((e) => e.exercise_id).filter((id) => taken(id)),
  );
  const known = new Set(offered.map((e) => e.exercise_id));
  return (
    <ExerciseChooser
      title={title}
      note="Nur für heute, dein Plan bleibt."
      suggestions={
        planItemId
          ? found?.filter(
              (a) => known.has(a.exercise_id) && !present.has(a.exercise_id),
            )
          : suggestedChoices(offered, present)
      }
      offered={offered}
      present={present}
      failed={failed && !found}
      onRetry={() => setAttempt((n) => n + 1)}
      onPick={(id) => {
        const picked = catalog.find((e) => e.exercise_id === id);
        if (picked) onPick(picked);
      }}
      onCancel={onClose}
    />
  );
}
