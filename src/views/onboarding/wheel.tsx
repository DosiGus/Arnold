import {
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type ReactNode,
} from "react";

/** Height of one number; five are visible, the middle one is chosen. */
const ITEM = 36;

/** After this long without movement the wheel rests. */
export const WHEEL_REST_MS = 150;

/**
 * Keeps the wheel's position and the stored value together: the row in the
 * middle is the one that is marked and the one that is stored. The user's
 * scrolling always leads. A wheel that was scrolled is never put back by the
 * app: iOS drops such a correction while its own snapping still runs, and the
 * marked row then stood beside the middle (Kevin 28.12.2026). Only a value
 * the app changed itself moves the wheel, and only while it rests.
 */
export function wheelSync(pick: (index: number) => void) {
  let el: { scrollTop: number } | null = null;
  /** The row that counts: the user's last one, or the app's newer value. */
  let index = 0;
  /** The app's value at the last render. */
  let shown: number | null = null;
  let held = false;
  let resting: ReturnType<typeof setTimeout> | undefined;
  const position = () => Math.round((el?.scrollTop ?? 0) / ITEM);
  const follow = () => {
    const at = position();
    if (at === index) return;
    index = at;
    pick(at);
  };
  const rest = () => {
    clearTimeout(resting);
    const before = el?.scrollTop;
    resting = setTimeout(() => {
      resting = undefined;
      // The last scroll event may come before the last movement.
      follow();
      // A value the app set meanwhile gives way to the row in the middle.
      if (shown !== index) pick(index);
      if (!held && el?.scrollTop !== before) rest();
    }, WHEEL_REST_MS);
  };
  return {
    attach: (node: { scrollTop: number } | null) => {
      el = node;
    },
    /** The stored value's place; called after every render. */
    show: (next: number) => {
      const changed = next !== shown;
      shown = next;
      if (held || resting !== undefined) return;
      if (changed) index = next;
      if (el && position() !== index) el.scrollTop = index * ITEM;
    },
    /** A step by key: the wheel goes there at once. */
    step: (to: number) => {
      if (el) el.scrollTop = to * ITEM;
      follow();
    },
    scrolled: () => {
      // The app's own movement ends where it already stands.
      if (el?.scrollTop === index * ITEM && resting === undefined) return;
      follow();
      rest();
    },
    /** A finger on the wheel: nothing moves under it. */
    hold: (down: boolean) => {
      held = down;
      if (!down) rest();
    },
    stop: () => clearTimeout(resting),
  };
}

/** The place of a value; one that is not listed stands at its neighbour. */
export const wheelIndexOf = (values: readonly number[], value: number) =>
  values.reduce(
    (best, v, i) =>
      Math.abs(v - value) < Math.abs(values[best]! - value) ? i : best,
    0,
  );

/**
 * A scroll wheel for one number, as in the iPhone timer. It takes no text
 * input, so no keyboard opens; arrow keys move it for keyboard users.
 */
export function Wheel({
  label,
  values,
  value,
  onChange,
  format = String,
  valueText = format,
}: {
  label: string;
  values: number[];
  value: number;
  onChange: (v: number) => void;
  format?: (v: number) => string;
  valueText?: (v: number) => string;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const index = wheelIndexOf(values, value);
  const at = (i: number) => Math.max(0, Math.min(values.length - 1, i));
  // Not compared with `value`: two rows can pass before the next render, and
  // the way back to the first one counts too.
  const pick = (i: number) => {
    const next = values[at(i)];
    if (next !== undefined) onChange(next);
  };
  // Only the wheel itself scrolls, never the page around it.
  const latest = useRef(pick);
  latest.current = pick;
  const [sync] = useState(() => wheelSync((i) => latest.current(i)));
  useLayoutEffect(() => {
    sync.attach(ref.current);
    sync.show(index);
  });
  useEffect(() => () => sync.stop(), [sync]);
  const keys: Record<string, number> = {
    ArrowUp: index + 1,
    ArrowDown: index - 1,
    PageUp: index + 5,
    PageDown: index - 5,
    Home: 0,
    End: values.length - 1,
  };
  return (
    <div
      ref={ref}
      role="spinbutton"
      tabIndex={0}
      aria-label={label}
      aria-valuenow={value}
      aria-valuemin={values[0]}
      aria-valuemax={values[values.length - 1]}
      aria-valuetext={valueText(value)}
      onScroll={sync.scrolled}
      onTouchStart={() => sync.hold(true)}
      onTouchEnd={() => sync.hold(false)}
      onTouchCancel={() => sync.hold(false)}
      onKeyDown={(e) => {
        const to = keys[e.key];
        if (to === undefined) return;
        e.preventDefault();
        sync.step(at(to));
      }}
      className="relative h-[180px] w-20 snap-y snap-mandatory overflow-y-auto overscroll-contain rounded-lg text-center select-none [scrollbar-width:none] focus-visible:outline-2 [&::-webkit-scrollbar]:hidden"
    >
      <div aria-hidden className="h-[72px]" />
      {values.map((v, i) => (
        <div
          key={v}
          aria-hidden
          onClick={() =>
            ref.current?.scrollTo({ top: i * ITEM, behavior: "smooth" })
          }
          className={`h-9 cursor-pointer snap-center leading-9 ${i === index ? "text-xl font-semibold" : "text-base text-secondary"}`}
        >
          {format(v)}
        </div>
      ))}
      <div aria-hidden className="h-[72px]" />
    </div>
  );
}

/** Wheels side by side with one band marking the chosen row. */
export function WheelGroup({ children }: { children: ReactNode }) {
  return (
    <div className="relative flex items-center justify-center gap-1">
      <div
        aria-hidden
        className="pointer-events-none absolute inset-x-0 top-[72px] h-9 rounded-lg bg-secondary-soft"
      />
      {children}
    </div>
  );
}

export function WheelUnit({ children }: { children: ReactNode }) {
  return <span className="relative text-sm text-secondary">{children}</span>;
}
