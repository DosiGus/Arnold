import { Button } from "@openai/apps-sdk-ui/components/Button";
import { Animate } from "@openai/apps-sdk-ui/components/Transition";
import { useEffect, useRef, useState, type ReactNode } from "react";
import type { CardQuestion } from "../model/onboarding.js";
import { OptionalBadge } from "./parts.js";

export type FlowControls = {
  /** On to the next open question. */
  next: () => void;
};

const reducedMotion = () =>
  typeof matchMedia === "function" &&
  matchMedia("(prefers-reduced-motion: reduce)").matches;

/**
 * One question at a time: answered ones stand above as one line each (tap to
 * change), the open one below with "Frage x von n". `next` goes to the first
 * question that is neither answered nor skipped; with none left, `onDone`.
 */
export function QuestionFlow({
  questions,
  skipped,
  onSkip,
  onDone,
  focusOnOpen,
  render,
}: {
  questions: CardQuestion[];
  /** Voluntary questions passed over; kept while the card is open. */
  skipped: ReadonlySet<string>;
  onSkip: (id: string) => void;
  onDone: () => void;
  /** The area opened by itself, so the focus follows. */
  focusOnOpen: boolean;
  render: (q: CardQuestion, flow: FlowControls) => ReactNode;
}) {
  const [current, setCurrent] = useState<string | null>(null);
  const [hint, setHint] = useState(false);
  const pending = (q: CardQuestion) => q.answer === null && !skipped.has(q.id);
  // The open question stays until `next`, also once it has an answer, so a
  // multiple choice does not run away at the first tap.
  const open =
    questions.find((q) => q.id === current) ?? questions.find(pending) ?? null;
  if (open && open.id !== current) setCurrent(open.id);

  // The new question takes the focus when the user moved there.
  const focus = useRef(focusOnOpen);
  // The card's transition wrappers pass new answers down one render after the
  // tap. So the step happens a tick later, on the answers as they are then.
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
  useEffect(() => () => clearTimeout(timer.current), []);
  const advanced = useRef(false);
  const next = () => {
    clearTimeout(timer.current);
    timer.current = setTimeout(() => {
      advanced.current = true;
      focus.current = true;
      setHint(false);
      setCurrent(null);
    });
  };
  useEffect(() => {
    if (!advanced.current) return;
    advanced.current = false;
    if (!questions.some(pending)) onDone();
  });

  const takeFocus = (title: HTMLHeadingElement | null) => {
    if (!title || !focus.current) return;
    focus.current = false;
    title.focus({ preventScroll: reducedMotion() });
  };
  const goTo = (id: string) => {
    focus.current = true;
    setHint(false);
    setCurrent(id);
  };

  const index = open ? questions.indexOf(open) : questions.length;
  const rows = questions
    .slice(0, index)
    .filter((q) => q.answer !== null || skipped.has(q.id));
  const multi = open ? MULTI.has(open.id) : false;

  return (
    <div className="flex flex-col gap-3">
      {rows.length > 0 && (
        <ul className="m-0 flex list-none flex-col p-0">
          {rows.map((q) => (
            <li key={q.id} className="border-b border-subtle">
              <button
                type="button"
                onClick={() => goTo(q.id)}
                className="flex min-h-11 w-full items-center justify-between gap-3 rounded-lg text-left text-sm focus-visible:outline-2"
              >
                <span className="shrink-0 text-secondary">{q.short}</span>
                <span className="min-w-0 truncate">
                  {q.answer ?? "Übersprungen"}
                </span>
              </button>
            </li>
          ))}
        </ul>
      )}
      <p aria-live="polite" className="m-0 text-xs text-secondary">
        {open ? `Frage ${index + 1} von ${questions.length}` : ""}
      </p>
      {open && (
        <>
          <div aria-hidden className="h-1 rounded-full bg-secondary-soft">
            <div
              className="h-1 rounded-full bg-success-solid transition-all duration-300 motion-reduce:transition-none"
              style={{ width: `${((index + 1) / questions.length) * 100}%` }}
            />
          </div>
          <Animate
            as="div"
            className="motion-reduce:*:!transition-none"
            initial={{ opacity: 0 }}
            enter={{ opacity: 1, duration: 200 }}
            exit={{ opacity: 0, duration: 0 }}
          >
            <div key={open.id} className="flex flex-col gap-3">
              <div className="flex flex-wrap items-center gap-2">
                <h4
                  ref={takeFocus}
                  tabIndex={-1}
                  className="m-0 text-base font-medium"
                >
                  {open.title}
                </h4>
                {open.optional && <OptionalBadge />}
              </div>
              {render(open, { next })}
              {hint && open.answer === null && (
                <p role="alert" className="m-0 text-sm text-danger">
                  Wähle mindestens eins
                </p>
              )}
              {multi && (
                <Button
                  color="primary"
                  block
                  onClick={() =>
                    open.answer === null ? setHint(true) : next()
                  }
                >
                  Weiter
                </Button>
              )}
              {open.optional && (
                <Button
                  color="secondary"
                  variant={open.answer === null ? "ghost" : "soft"}
                  block
                  onClick={() => {
                    if (open.answer === null) onSkip(open.id);
                    next();
                  }}
                >
                  {open.answer === null ? "Überspringen" : "Weiter"}
                </Button>
              )}
            </div>
          </Animate>
        </>
      )}
    </div>
  );
}

/** Questions with several answers: they move on with "Weiter". */
const MULTI = new Set([
  "goals",
  "days",
  "runDays",
  "places",
  "runGoals",
  "mobilityFocus",
]);
