import { Button } from "@openai/apps-sdk-ui/components/Button";
import { Animate } from "@openai/apps-sdk-ui/components/Transition";
import {
  useEffect,
  useRef,
  useState,
  type MouseEvent,
  type ReactNode,
} from "react";
import type { CardQuestion } from "../model/onboarding.js";
import { OptionalBadge } from "./parts.js";

/**
 * After the step to the next question a second tap at the same place would
 * choose whatever stands there now. So taps right after a step do nothing.
 */
export const STEP_LOCK_MS = 400;
export function stepLock(now: () => number = Date.now) {
  let moved = -Infinity;
  return {
    moved: () => {
      moved = now();
    },
    /** `detail` is 0 for keyboard and screen reader: they always count. */
    swallows: (click: { detail: number }) =>
      click.detail > 0 && now() - moved < STEP_LOCK_MS,
  };
}
/** One for the card: the step can also lead into the next area. */
const lock = stepLock();
export const swallowSecondTap = (e: MouseEvent) => {
  if (!lock.swallows(e)) return;
  e.preventDefault();
  e.stopPropagation();
};

export type FlowControls = {
  /** On to the next open question. */
  next: () => void;
};

/**
 * Brings the question into view without a jump: only as far as needed, and
 * once more after the card has settled (areas fold, the host resizes the
 * frame around the card).
 */
function revealNearest(...els: (HTMLElement | null)[]) {
  const run = () => {
    for (const el of els) el?.scrollIntoView({ block: "nearest" });
  };
  const frame = requestAnimationFrame(run);
  const later = setTimeout(run, 350);
  return () => {
    cancelAnimationFrame(frame);
    clearTimeout(later);
  };
}

/**
 * One question at a time: answered ones stand above as one line each (tap to
 * change), the open one below with "Frage x von n". `progress` counts the
 * questions of this area (the badge above the card counts all areas). `next`
 * goes to the first question that is neither answered nor skipped; with none
 * left, `onDone`.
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
  /** Voluntary questions passed over; stored with the answers. */
  skipped: ReadonlySet<string>;
  onSkip: (id: string) => void;
  onDone: () => void;
  /** The area opened by itself, so the focus follows. */
  focusOnOpen: boolean;
  render: (q: CardQuestion, flow: FlowControls) => ReactNode;
}) {
  const [current, setCurrent] = useState<string | null>(null);
  const [hint, setHint] = useState(false);
  const pending = (q: CardQuestion) =>
    (q.answer === null && !skipped.has(q.id)) || q.blocked === true;
  // The open question stays until `next`, also once it has an answer, so a
  // multiple choice does not run away at the first tap.
  const open =
    questions.find((q) => q.id === current) ?? questions.find(pending) ?? null;
  if (open && open.id !== current) setCurrent(open.id);

  // The new question takes the focus when the user moved there.
  const focus = useRef(focusOnOpen);
  // State, not a ref object: the heading of a new question can arrive a
  // render after the question changed (the old one leaves first).
  const [title, setTitle] = useState<HTMLHeadingElement | null>(null);
  // The card's transition wrappers pass new answers down one render after the
  // tap. So the step happens a tick later, on the answers as they are then.
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
  useEffect(() => () => clearTimeout(timer.current), []);
  const advanced = useRef(false);
  const next = () => {
    lock.moved();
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

  // A new question takes the focus (when the user moved there) without the
  // browser's own scroll, which can throw the page far down. Instead it is
  // brought into view only as far as needed.
  useEffect(() => {
    if (!title) return;
    if (focus.current) {
      focus.current = false;
      title.focus({ preventScroll: true });
    }
    return revealNearest(title.closest<HTMLElement>("[data-question]"), title);
  }, [title]);

  const goTo = (id: string) => {
    focus.current = true;
    setHint(false);
    setCurrent(id);
  };

  const index = open ? questions.indexOf(open) : questions.length;
  // Every answer given stays in sight, also the ones after the open question
  // (an earlier one reopened must not look as if the later were gone).
  const given = (q: CardQuestion) =>
    q !== open && (q.answer !== null || skipped.has(q.id));
  const rows = questions.slice(0, index).filter(given);
  const later = questions.slice(index + 1).filter(given);
  // A multiple choice moves on with "Weiter"; a voluntary one has its own.
  const multi = open
    ? (open.several === true && !open.optional) || open.confirm === true
    : false;
  // The place in the list, so a look back at an earlier question counts back.
  const number = index + 1;
  const total = questions.length;

  const answered = (list: CardQuestion[]) =>
    list.length > 0 && (
      <ul className="m-0 flex list-none flex-col p-0">
        {list.map((q) => (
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
    );

  return (
    <div className="flex flex-col gap-3">
      {answered(rows)}
      <p aria-live="polite" className="m-0 text-xs text-secondary">
        {open ? `Frage ${number} von ${total}` : ""}
      </p>
      {open && (
        <>
          <div aria-hidden className="h-1 rounded-full bg-secondary-soft">
            <div
              className="h-1 rounded-full bg-success-solid transition-all duration-300 motion-reduce:transition-none"
              style={{ width: `${(index / total) * 100}%` }}
            />
          </div>
          <Animate
            as="div"
            className="motion-reduce:*:!transition-none"
            initial={{ opacity: 0 }}
            enter={{ opacity: 1, duration: 200 }}
            exit={{ opacity: 0, duration: 0 }}
          >
            <div key={open.id} data-question className="flex flex-col gap-3">
              <div className="flex flex-wrap items-center gap-2">
                <h4
                  ref={setTitle}
                  tabIndex={-1}
                  className="m-0 text-base font-medium"
                >
                  {open.title}
                </h4>
                {open.optional && <OptionalBadge />}
              </div>
              {open.several && (
                <p className="m-0 text-xs text-secondary">Mehrere möglich</p>
              )}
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
                  // An answer that does not fit says why itself; stay here.
                  disabled={open.blocked === true}
                  onClick={() => {
                    if (open.blocked) return;
                    if (open.answer === null) setHint(true);
                    else next();
                  }}
                >
                  Weiter
                </Button>
              )}
              {open.optional && (
                <Button
                  color={open.answer === null ? "secondary" : "primary"}
                  variant={open.answer === null ? "ghost" : "solid"}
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
      {open && answered(later)}
    </div>
  );
}
