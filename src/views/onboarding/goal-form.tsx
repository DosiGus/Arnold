import { Alert } from "@openai/apps-sdk-ui/components/Alert";
import { Button } from "@openai/apps-sdk-ui/components/Button";
import { Input } from "@openai/apps-sdk-ui/components/Input";
import { SegmentedControl } from "@openai/apps-sdk-ui/components/SegmentedControl";
import { useState } from "react";
import type { AddedGoal } from "../../shared/onboarding-contract.js";
import { MotionStill } from "../exercise-motion.js";
import { CHOICES_SHOWN, searchChoices } from "../model/exercise-choice.js";
import {
  BODY_WEIGHT,
  placeholderFor,
  RUNNING,
  type GoalFormUnit,
} from "../model/goals.js";
import {
  addedGoalOf,
  type GoalExercise,
  type goalExercises,
} from "../model/setup-goal-form.js";

type About = "exercise" | typeof RUNNING | typeof BODY_WEIGHT;

const ABOUT: { value: About; label: string; unit: GoalFormUnit }[] = [
  { value: "exercise", label: "Übung", unit: "kg" },
  { value: RUNNING, label: "Laufen", unit: "5 km" },
  { value: BODY_WEIGHT, label: "Körpergewicht", unit: "kg" },
];

const RUN_UNITS: { unit: GoalFormUnit; label: string }[] = [
  { unit: "5 km", label: "5 km" },
  { unit: "10 km", label: "10 km" },
  { unit: "km", label: "Strecke" },
  { unit: "Min.", label: "Dauer" },
];

/** What stands behind the number: "kg", "km"; a time says it itself. */
const adornment = (unit: GoalFormUnit) =>
  placeholderFor(unit) === "mm:ss" ? undefined : unit;

const NONE: ReadonlySet<string> = new Set();

/**
 * A goal named right on the plan proposal, without the way through the chat
 * (Kevin 28.12.2026): what it is about, then the number.
 */
export function GoalForm({
  exercises,
  onSave,
  onCancel,
}: {
  exercises: ReturnType<typeof goalExercises>;
  onSave: (goal: AddedGoal) => void;
  onCancel: () => void;
}) {
  const [about, setAbout] = useState<About>("exercise");
  const [exercise, setExercise] = useState<GoalExercise | null>(null);
  const [search, setSearch] = useState("");
  const [unit, setUnit] = useState<GoalFormUnit>("kg");
  const [target, setTarget] = useState("");
  const [error, setError] = useState<string | null>(null);

  const change = (next: GoalFormUnit) => {
    setUnit(next);
    setError(null);
  };
  const save = () => {
    const built = addedGoalOf({
      choice: about === "exercise" ? (exercise?.exercise_id ?? "") : about,
      unit,
      target,
    });
    if (built.ok) onSave(built.goal);
    else setError(built.error);
  };
  const searching = search.trim() !== "";
  const list = (
    searching
      ? searchChoices(search, exercises.all, NONE)
      : exercises.inPlan.length
        ? exercises.inPlan
        : exercises.all.filter((e) => e.featured)
  ).slice(0, CHOICES_SHOWN) as GoalExercise[];
  const picking = about === "exercise" && !exercise;

  return (
    <div
      role="group"
      aria-label="Neues Ziel"
      className="flex flex-col gap-3 border-t border-subtle pt-3"
    >
      <h4 className="m-0 text-sm font-medium">Neues Ziel</h4>
      <SegmentedControl
        aria-label="Worum geht es?"
        block
        pill
        value={about}
        onChange={(value) => {
          setAbout(value);
          setExercise(null);
          setTarget("");
          change(ABOUT.find((a) => a.value === value)!.unit);
        }}
      >
        {ABOUT.map((a) => (
          <SegmentedControl.Option key={a.value} value={a.value}>
            {a.label}
          </SegmentedControl.Option>
        ))}
      </SegmentedControl>

      {picking && (
        <div className="flex flex-col gap-2">
          <Input
            type="search"
            aria-label="Übung für das Ziel suchen"
            placeholder="Übung suchen"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
          />
          {list.length === 0 ? (
            <p role="status" className="m-0 text-sm text-secondary">
              Keine passende Übung gefunden.
            </p>
          ) : (
            <ul
              aria-label={searching ? "Treffer" : "Übungen für ein Ziel"}
              className="m-0 flex list-none flex-col p-0"
            >
              {list.map((e) => (
                <li key={e.exercise_id}>
                  <button
                    type="button"
                    onClick={() => {
                      setExercise(e);
                      setSearch("");
                      change(e.weighted ? "kg" : "Wdh.");
                    }}
                    className="flex min-h-11 w-full cursor-pointer items-center gap-3 rounded-lg px-2 py-1.5 text-left transition-colors hover:bg-secondary-soft focus-visible:outline-2 motion-reduce:transition-none"
                  >
                    <MotionStill exerciseId={e.exercise_id} />
                    <span className="flex min-w-0 flex-col">
                      <span>{e.name_de}</span>
                      {e.equipment_label && (
                        <span className="text-xs text-secondary">
                          {e.equipment_label}
                        </span>
                      )}
                    </span>
                  </button>
                </li>
              ))}
            </ul>
          )}
        </div>
      )}

      {exercise && (
        <div className="flex items-center gap-3">
          <MotionStill exerciseId={exercise.exercise_id} />
          <span className="min-w-0 flex-1">{exercise.name_de}</span>
          <Button
            color="secondary"
            variant="ghost"
            size="sm"
            pill
            onClick={() => {
              setExercise(null);
              setTarget("");
              setError(null);
            }}
          >
            Andere Übung
          </Button>
        </div>
      )}
      {exercise?.weighted && (
        <SegmentedControl
          aria-label="Einheit"
          block
          pill
          value={unit}
          onChange={change}
        >
          <SegmentedControl.Option value="kg">Gewicht</SegmentedControl.Option>
          <SegmentedControl.Option value="Wdh.">
            Wiederholungen
          </SegmentedControl.Option>
        </SegmentedControl>
      )}
      {about === RUNNING && (
        <SegmentedControl
          aria-label="Art des Laufziels"
          block
          pill
          value={unit}
          onChange={(next) => {
            setTarget("");
            change(next);
          }}
        >
          {RUN_UNITS.map((u) => (
            <SegmentedControl.Option key={u.unit} value={u.unit}>
              {u.label}
            </SegmentedControl.Option>
          ))}
        </SegmentedControl>
      )}
      {!picking && (
        <Input
          aria-label="Zielwert"
          inputMode={placeholderFor(unit) === "mm:ss" ? "text" : "decimal"}
          placeholder={
            placeholderFor(unit) === "mm:ss"
              ? "Zielzeit, z. B. 25:00"
              : "Zielwert"
          }
          endAdornment={adornment(unit)}
          value={target}
          onChange={(e) => {
            setTarget(e.target.value);
            setError(null);
          }}
          onKeyDown={(e) => {
            if (e.key === "Enter" && target.trim() !== "") save();
          }}
        />
      )}
      {error && <Alert color="danger" variant="soft" title={error} />}
      <div className="flex flex-col gap-2">
        {!picking && (
          <Button
            color="primary"
            block
            disabled={target.trim() === ""}
            onClick={save}
          >
            Ziel speichern
          </Button>
        )}
        <Button color="secondary" variant="ghost" block onClick={onCancel}>
          Abbrechen
        </Button>
      </div>
    </div>
  );
}
