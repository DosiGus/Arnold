import { ChevronDown } from "@openai/apps-sdk-ui/components/Icon";
import { AnimateLayout } from "@openai/apps-sdk-ui/components/Transition";
import { useState } from "react";
import type { RunRoutine } from "../../shared/run-contract.js";
import { ExerciseMotion, MotionButton } from "../exercise-motion.js";
import { runRoutineFolds } from "../model/run-routine.js";

/**
 * Warm-up, running drills and voluntary mobility of a run: two closed lines,
 * each opens its exercises. Used by the run card, the plan and the proposal.
 */
export function RunRoutineFolds({ routine }: { routine: RunRoutine }) {
  const [openKey, setOpenKey] = useState<string | null>(null);
  /** The exercise whose animation is open. */
  const [shown, setShown] = useState<string | null>(null);
  return (
    <div className="flex flex-col">
      {runRoutineFolds(routine).map((fold) => {
        const open = openKey === fold.key;
        return (
          <div
            key={fold.key}
            className="border-b border-subtle last:border-b-0"
          >
            <button
              type="button"
              aria-expanded={open}
              onClick={() => setOpenKey(open ? null : fold.key)}
              className="flex min-h-11 w-full items-center gap-3 py-2 text-left focus-visible:outline-2"
            >
              <span className="flex min-w-0 flex-1 flex-col">
                <span className="text-sm text-secondary">{fold.label}</span>
                <span>{fold.value}</span>
              </span>
              <ChevronDown
                className={`size-4 shrink-0 text-secondary transition-transform duration-300 ${open ? "rotate-180" : ""}`}
              />
            </button>
            <AnimateLayout
              hideOverflow
              initial={{ opacity: 0 }}
              enter={{ opacity: 1, duration: 200 }}
              exit={{ opacity: 0, duration: 100 }}
            >
              {open && (
                <div key="open" className="flex flex-col gap-3 pb-3">
                  {fold.parts.map((part) => (
                    <div key={part.title ?? "all"} className="flex flex-col">
                      {part.title && (
                        <p className="m-0 text-sm font-medium">{part.title}</p>
                      )}
                      <ul className="m-0 flex list-none flex-col p-0">
                        {part.items.map((item) => (
                          <li
                            key={item.id}
                            className="flex flex-col gap-2 py-1.5"
                          >
                            <span className="flex items-center gap-3">
                              <MotionButton
                                exerciseId={item.id}
                                name={item.name}
                                open={shown === item.id}
                                onToggle={() =>
                                  setShown(shown === item.id ? null : item.id)
                                }
                              />
                              <span className="flex min-w-0 flex-1 flex-col">
                                <span className="flex items-baseline justify-between gap-3">
                                  <span
                                    lang="de"
                                    className="min-w-0 hyphens-auto break-words"
                                  >
                                    {item.name}
                                  </span>
                                  <span className="shrink-0 text-right text-sm tabular-nums">
                                    {item.time}
                                  </span>
                                </span>
                                {item.cue && (
                                  <span className="text-sm text-secondary">
                                    {item.cue}
                                  </span>
                                )}
                              </span>
                            </span>
                            {shown === item.id && (
                              <ExerciseMotion
                                exerciseId={item.id}
                                name={item.name}
                              />
                            )}
                          </li>
                        ))}
                      </ul>
                    </div>
                  ))}
                  <p className="m-0 text-sm text-secondary">{fold.note}</p>
                </div>
              )}
            </AnimateLayout>
          </div>
        );
      })}
    </div>
  );
}
