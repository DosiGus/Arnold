import { useLayoutEffect, useRef, type ReactNode } from "react";

/** Height of one number; five are visible, the middle one is chosen. */
const ITEM = 36;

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
  const index = Math.max(0, values.indexOf(value));
  const at = (i: number) => Math.max(0, Math.min(values.length - 1, i));
  const pick = (i: number) => {
    const next = values[at(i)];
    if (next !== undefined && next !== value) onChange(next);
  };
  const move = (i: number) => {
    if (ref.current) ref.current.scrollTop = at(i) * ITEM;
    pick(i);
  };
  // Only the wheel itself scrolls, never the page around it. Once: afterwards
  // the wheel's position leads.
  const first = useRef(index);
  useLayoutEffect(() => {
    if (ref.current) ref.current.scrollTop = first.current * ITEM;
  }, []);
  const keys: Record<string, number> = {
    ArrowUp: index - 1,
    ArrowDown: index + 1,
    PageUp: index - 5,
    PageDown: index + 5,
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
      onScroll={(e) => pick(Math.round(e.currentTarget.scrollTop / ITEM))}
      onKeyDown={(e) => {
        const to = keys[e.key];
        if (to === undefined) return;
        e.preventDefault();
        move(to);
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
