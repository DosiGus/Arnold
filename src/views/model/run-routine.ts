/**
 * Words for what belongs around a run (`RunRoutine`): the two lines that open,
 * and the exercises below them. Minutes and seconds are the server's; the cue
 * text comes from the mobility catalog.
 */
import { mobilityExercise } from "../../shared/mobility-catalog.js";
import type { RunRoutine, RunRoutinePart } from "../../shared/run-contract.js";

const DRILLS_WHEN = {
  run_in: "Lauf-ABC, nach dem Einlaufen",
  easy_start: "Lauf-ABC, nach den ersten lockeren Minuten",
  strides: "Lauf-ABC, vor den Steigerungen",
} as const;

export interface RoutineFold {
  key: "before" | "after";
  label: string;
  value: string;
  parts: {
    title: string | null;
    items: { id: string; name: string; time: string; cue: string | null }[];
  }[];
  note: string;
}

const partOf = (title: string | null, part: RunRoutinePart) => ({
  title,
  items: part.items.map((i) => ({
    id: i.exercise_id,
    name: i.name,
    time: i.sides === 2 ? `${i.seconds} Sek. je Seite` : `${i.seconds} Sek.`,
    cue: mobilityExercise(i.exercise_id)?.cue_de ?? null,
  })),
});

export function runRoutineFolds(routine: RunRoutine): RoutineFold[] {
  const { before, drills, after } = routine;
  return [
    ...(before || drills
      ? [
          {
            key: "before" as const,
            label: "Vorher",
            value: [
              before && `${before.minutes} Min. Aufwärmen`,
              drills && `${drills.minutes} Min. Lauf-ABC`,
            ]
              .filter(Boolean)
              .join(", "),
            parts: [
              ...(before
                ? [partOf(drills ? "Vor dem Loslaufen" : null, before)]
                : []),
              ...(drills ? [partOf(DRILLS_WHEN[drills.when], drills)] : []),
            ],
            note: "Kommt zur Laufzeit dazu.",
          },
        ]
      : []),
    {
      key: "after",
      label: "Danach, freiwillig",
      value: `${after.minutes} Min. Mobility`,
      parts: [partOf(null, after)],
      note: "Nur, wenn du magst.",
    },
  ];
}
