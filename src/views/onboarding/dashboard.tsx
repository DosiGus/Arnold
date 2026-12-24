import { Alert } from "@openai/apps-sdk-ui/components/Alert";
import { Badge } from "@openai/apps-sdk-ui/components/Badge";
import { Button } from "@openai/apps-sdk-ui/components/Button";
import { Popover } from "@openai/apps-sdk-ui/components/Popover";
import { CircularProgress } from "@openai/apps-sdk-ui/components/Indicator";
import {
  ArrowUpRight,
  CheckMd,
  ChevronDown,
} from "@openai/apps-sdk-ui/components/Icon";
import {
  Animate,
  AnimateLayout,
} from "@openai/apps-sdk-ui/components/Transition";
import { useLayoutEffect, useRef, useState } from "react";
import { z } from "zod";
import { PlanAdjustmentWriteResponseSchema } from "../../shared/plan-adjustment-contract.js";
import type {
  DashboardData,
  DashboardToday,
  TrainingKind,
} from "../demo/dashboard.js";
import { dataChanged } from "../live/data-changed.js";
import { deviceZone, useCardWrite, WriteAlert } from "../live/card-kit.js";
import type { PlanningNotes } from "../model/dashboard.js";
import {
  offerToShow,
  type HintNote,
  type OfferNote,
  type ShortenedNote,
} from "../model/recap.js";
import { NO_RECORDS } from "./screens.js";

/** `decline_training_offer` answers with the receipt; only "ok" is read. */
const DeclineAnswerSchema = z.looseObject({ ok: z.boolean() });

const KIND_LABEL: Record<DashboardToday["kind"], string> = {
  strength: "Krafttraining",
  run: "Laufen",
  cardio: "Cardio",
  mobility: "Mobility",
  morning: "Morgenroutine",
};

function Card({
  title,
  aside,
  children,
}: {
  title?: string;
  aside?: React.ReactNode;
  children: React.ReactNode;
}) {
  return (
    <section className="flex flex-col gap-3 rounded-2xl border border-subtle bg-surface p-4">
      {(title || aside) && (
        <div className="flex items-center justify-between gap-3">
          {title && <h3 className="heading-xs m-0">{title}</h3>}
          {aside}
        </div>
      )}
      {children}
    </section>
  );
}

function Fold({
  title,
  summary,
  defaultOpen = false,
  children,
}: {
  title: string;
  summary: string;
  defaultOpen?: boolean;
  children: React.ReactNode;
}) {
  const [open, setOpen] = useState(defaultOpen);
  return (
    <section className="overflow-hidden rounded-2xl border border-subtle bg-surface">
      <button
        type="button"
        aria-expanded={open}
        onClick={() => setOpen((o) => !o)}
        className="flex w-full items-center justify-between gap-3 p-4 text-left transition-colors hover:bg-secondary-soft focus-visible:outline-2"
      >
        <h3 className="heading-xs m-0">{title}</h3>
        <span className="flex items-center gap-2 text-sm text-secondary">
          {summary}
          <ChevronDown
            className={`size-4 transition-transform duration-300 ${open ? "rotate-180" : ""}`}
          />
        </span>
      </button>
      <AnimateLayout
        hideOverflow
        initial={{ opacity: 0 }}
        enter={{ opacity: 1, duration: 200 }}
        exit={{ opacity: 0, duration: 100 }}
      >
        {open && (
          <div key="body" className="border-t border-subtle p-4">
            {children}
          </div>
        )}
      </AnimateLayout>
    </section>
  );
}

/**
 * Card whose list shows the first row in full, fades the second out and
 * opens with a chevron. Heights are measured, so rows of any size work.
 */
export function Peek({
  title,
  summary,
  rows,
  empty,
  footer,
  showAll = false,
}: {
  /** Empty: no header row (the caller writes its own above the card). */
  title: string;
  summary: string;
  rows: React.ReactNode[];
  /** Shown instead of the list while there is nothing in it. */
  empty: string;
  /** The way to the full screen: always shown. */
  footer: React.ReactNode;
  /** Every row always visible: no fade, no fold button. */
  showAll?: boolean;
}) {
  const [open, setOpen] = useState(false);
  const list = useRef<HTMLUListElement>(null);
  const [closedH, setClosedH] = useState<number | null>(null);
  const [fullH, setFullH] = useState(0);
  const [fadeFrom, setFadeFrom] = useState(0);
  useLayoutEffect(() => {
    const ul = list.current;
    if (!ul) return;
    const measure = () => {
      // Row one stays clear; row two is already fading out.
      const second = ul.children[1] as HTMLElement | undefined;
      setFullH(ul.scrollHeight);
      if (second && ul.children.length > 2) {
        const top =
          second.getBoundingClientRect().top - ul.getBoundingClientRect().top;
        const h = second.getBoundingClientRect().height;
        setClosedH(Math.round(top + h + 2));
        setFadeFrom(Math.max(0, top - 8));
      } else setClosedH(null);
    };
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(ul);
    return () => ro.disconnect();
  }, [rows.length]);
  const peeking = !showAll && closedH !== null && !open;
  const mask = peeking
    ? `linear-gradient(to bottom, black ${(fadeFrom / (closedH ?? 1)) * 100}%, rgba(0, 0, 0, 0.22) 100%)`
    : undefined;
  return (
    <section className="flex flex-col gap-3 rounded-2xl border border-subtle bg-surface p-4">
      {title && (
        <div className="flex items-baseline justify-between gap-3">
          <h3 className="heading-xs m-0">{title}</h3>
          <span className="text-sm text-secondary">{summary}</span>
        </div>
      )}
      <div
        className="overflow-hidden transition-[max-height] duration-500 ease-out"
        style={{
          maxHeight:
            showAll || closedH === null ? undefined : open ? fullH : closedH,
          maskImage: mask,
          WebkitMaskImage: mask,
        }}
      >
        <ul
          ref={list}
          className="relative m-0 flex list-none flex-col gap-4 p-0"
        >
          {rows.map((r, i) => (
            <li key={i}>{r}</li>
          ))}
        </ul>
      </div>
      {rows.length === 0 && (
        <p className="m-0 text-sm text-secondary">{empty}</p>
      )}
      {!showAll && closedH !== null && (
        <Button
          color="secondary"
          variant="ghost"
          size="sm"
          pill
          className="self-center"
          aria-expanded={open}
          aria-label={open ? `${title} einklappen` : `Alle ${title} zeigen`}
          onClick={() => setOpen((o) => !o)}
        >
          <ChevronDown
            className={`size-4 transition-transform duration-300 ${open ? "rotate-180" : ""}`}
          />
        </Button>
      )}
      {footer}
    </section>
  );
}

function Bar({ value, label }: { value: number | null; label: string }) {
  return (
    <div
      className="h-1.5 w-full overflow-hidden rounded-full bg-secondary-soft"
      role="progressbar"
      aria-label={label}
      aria-valuemin={0}
      aria-valuemax={100}
      aria-valuenow={value === null ? undefined : Math.round(value * 100)}
    >
      <div
        className="h-full rounded-full bg-primary-solid transition-all duration-700"
        style={{ width: `${Math.round((value ?? 0) * 100)}%` }}
      />
    </div>
  );
}

function TodayNote({
  note,
  onAsk,
}: {
  note: NonNullable<DashboardData["todayNote"]>;
  onAsk: (sentence: string) => void;
}) {
  const { action } = note;
  return (
    <div className="flex flex-col gap-2">
      <p className="m-0 text-sm text-secondary">{note.text}</p>
      {action && (
        <Button
          color="secondary"
          variant="soft"
          block
          onClick={() => onAsk(action.ask)}
        >
          {action.label}
        </Button>
      )}
    </div>
  );
}

/**
 * A training that was started and not finished. Going on with the latest one
 * is the main button of the day.
 */
function OpenTrainings({
  items,
  onResume,
}: {
  items: NonNullable<DashboardData["openTrainings"]>;
  onResume: (sessionId: string | null, workoutId: string) => void;
}) {
  return items.map((t, i) => (
    <div
      key={t.workoutId}
      className="flex items-center justify-between gap-3 rounded-xl border border-subtle px-3 py-2"
    >
      <span className="flex min-w-0 flex-col">
        <span className="font-medium break-words">{t.title} ist offen</span>
        <span className="text-sm break-words text-secondary">{t.sub}</span>
      </span>
      <Button
        color={i ? "secondary" : "primary"}
        variant={i ? "soft" : "solid"}
        size="sm"
        pill
        className="min-h-11"
        onClick={() => onResume(t.sessionId, t.workoutId)}
      >
        Weitermachen
      </Button>
    </div>
  ));
}

/**
 * The next strength session when today is not its day: said as such, a missed
 * one offered first, and no start once strength was trained today.
 */
function Upcoming({
  unit,
  taken,
  onStart,
}: {
  unit: NonNullable<DashboardData["upcoming"]>;
  /** Something else of the day has the main button. */
  taken: boolean;
  onStart: (sessionId: string) => void;
}) {
  const { missed } = unit;
  return (
    <div className="flex flex-col gap-2">
      <p className="m-0 text-sm text-secondary">
        Nächste Einheit: {unit.name} ({unit.when})
      </p>
      {missed && (
        <Button
          color={taken ? "secondary" : "primary"}
          variant={taken ? "soft" : "solid"}
          block
          onClick={() => onStart(missed.sessionId)}
        >
          Verpasst: {missed.name} nachholen
        </Button>
      )}
      {unit.startable && (
        <Button
          color={taken || missed ? "secondary" : "primary"}
          variant={missed ? "ghost" : taken ? "soft" : "solid"}
          block
          onClick={() => onStart(unit.sessionId)}
        >
          {unit.name} schon heute starten
        </Button>
      )}
    </div>
  );
}

/** What the server says about the newest training, until it is dismissed. */
function Recap({
  recap,
  onSeen,
  onNext,
}: {
  recap: NonNullable<DashboardData["recap"]>;
  onSeen: () => void;
  onNext: () => void;
}) {
  const [hidden, setHidden] = useState(false);
  if (hidden) return null;
  const done = (then?: () => void) => {
    setHidden(true);
    onSeen();
    then?.();
  };
  return (
    <section
      aria-label={
        recap.kind === "run"
          ? "Rückblick auf deinen Lauf"
          : "Rückblick auf dein Training"
      }
      className="flex flex-col gap-3 rounded-2xl border border-subtle bg-surface p-4"
    >
      <Badge color="success" variant="soft" pill className="self-start">
        Rückblick
      </Badge>
      <div className="flex flex-col gap-1">
        <h3 className="heading-xs m-0">{recap.title}</h3>
        {recap.detail && (
          <p className="m-0 text-sm text-secondary">{recap.detail}</p>
        )}
      </div>
      {recap.lines.length > 0 && (
        <ul className="m-0 flex list-none flex-col gap-1 p-0 text-sm">
          {recap.lines.map((line) => (
            <li key={line} className="flex items-start gap-2">
              <CheckMd className="mt-0.5 size-4 shrink-0" />
              {line}
            </li>
          ))}
        </ul>
      )}
      {recap.weekLoad && (
        <div className="flex items-baseline justify-between gap-3 border-t border-subtle pt-2 text-sm">
          <span className="text-secondary">Belastung bisher</span>
          <span className="tabular-nums">{recap.weekLoad}</span>
        </div>
      )}
      {recap.hint && <HintAlert hint={recap.hint} />}
      {recap.suggestion && <p className="m-0 text-sm">{recap.suggestion}</p>}
      <div className="flex flex-col gap-2">
        {recap.suggestion && (
          <Button color="primary" block onClick={() => done(onNext)}>
            Nächstes Training ansehen
          </Button>
        )}
        <Button
          color={recap.suggestion ? "secondary" : "primary"}
          variant={recap.suggestion ? "soft" : "solid"}
          block
          onClick={() => done()}
        >
          Verstanden
        </Button>
      </div>
    </section>
  );
}

/** A hint of the server (week load, rest times); the sentence is the server's. */
function HintAlert({ hint }: { hint: HintNote }) {
  return (
    <div role="note" className="flex flex-col gap-1">
      <Alert
        color="info"
        variant="soft"
        title={hint.title}
        description={hint.text ?? undefined}
      />
      {hint.footnote && (
        <p className="m-0 text-xs text-secondary">{hint.footnote}</p>
      )}
    </div>
  );
}

/** A hint on the overview: "Verstanden" hides it until the card is opened again. */
function HintCard({ hint }: { hint: HintNote }) {
  const [hidden, setHidden] = useState(false);
  if (hidden) return null;
  return (
    <div className="flex flex-col gap-2">
      <HintAlert hint={hint} />
      <Button
        color="secondary"
        variant="soft"
        block
        onClick={() => setHidden(true)}
      >
        Verstanden
      </Button>
    </div>
  );
}

/**
 * An offer with "Ja" and "Nein". "Nein" is remembered by the server
 * (`decline_training_offer`), "Ja" is the adjustment the server prepared
 * (`create_plan_adjustment`); the offer without a ready adjustment is talked
 * through in the chat. Nothing happens without the click.
 */
function OfferCard({
  offer,
  onAsk,
}: {
  offer: OfferNote;
  onAsk: (sentence: string) => void;
}) {
  const decline = useCardWrite("decline_training_offer", DeclineAnswerSchema);
  const adjust = useCardWrite(
    "create_plan_adjustment",
    PlanAdjustmentWriteResponseSchema,
  );
  const [gone, setGone] = useState(false);
  if (gone) return null;
  const busy = decline.pending || adjust.pending;
  const finish = (answer: unknown) => {
    if (!answer) return;
    setGone(true);
    dataChanged();
  };
  const no = async () =>
    finish(
      await decline.send(offer.offerId, (request_id) => ({
        request_id,
        offer_id: offer.offerId,
      })),
    );
  const yes = async () =>
    offer.yes &&
    finish(
      await adjust.send(offer.offerId, (request_id) => ({
        ...offer.yes!.input,
        request_id,
        timezone: deviceZone(),
      })),
    );
  return (
    <section
      aria-label={offer.title}
      className="flex flex-col gap-3 rounded-2xl border border-subtle bg-surface p-4"
    >
      <div className="flex flex-wrap items-center gap-2">
        <Badge color="secondary" variant="soft" pill>
          {offer.tag}
        </Badge>
        <h3 className="heading-xs m-0">{offer.title}</h3>
      </div>
      <p className="m-0 text-sm">{offer.text}</p>
      {offer.basis && (
        <p className="m-0 text-xs text-secondary">{offer.basis}</p>
      )}
      <WriteAlert error={decline.error ?? adjust.error} />
      <div className="flex flex-col gap-2">
        {offer.notice && (
          <Button
            color="secondary"
            variant="soft"
            block
            onClick={() => setGone(true)}
          >
            Verstanden
          </Button>
        )}
        {offer.yes && (
          <Button
            color="secondary"
            variant="soft"
            block
            loading={adjust.pending}
            disabled={busy}
            onClick={yes}
          >
            {offer.yes.label}
          </Button>
        )}
        {offer.talk && (
          <Button
            color="secondary"
            variant="soft"
            block
            disabled={busy}
            onClick={() => onAsk(offer.talk!.sentence)}
          >
            {offer.talk.label}
          </Button>
        )}
        {!offer.notice && (
          <Button
            color="secondary"
            variant="ghost"
            block
            loading={decline.pending}
            disabled={busy}
            onClick={no}
          >
            {offer.noLabel}
          </Button>
        )}
      </div>
    </section>
  );
}

/** "Heute kürzer": what the adjustment shortened, as the server sent it. */
function ShortenedCard({
  items,
  onStart,
  onAsk,
}: {
  items: ShortenedNote[];
  onStart: () => void;
  onAsk: (sentence: string) => void;
}) {
  return (
    <section
      aria-label="Heute kürzer"
      className="flex flex-col gap-3 rounded-2xl border border-subtle bg-surface p-4"
    >
      <h3 className="heading-xs m-0">Heute kürzer</h3>
      <ul className="m-0 flex list-none flex-col gap-2 p-0 text-sm">
        {items.map((s) => (
          <li
            key={s.sessionId}
            className="flex flex-col gap-0.5 border-t border-subtle pt-2 first:border-0 first:pt-0"
          >
            <span className="font-medium">{s.name}</span>
            <span className="text-secondary">
              {s.dropped.length
                ? `Entfällt: ${s.dropped.join(", ")}`
                : "Keine Übung entfällt."}
            </span>
            {!s.fits && (
              <span className="text-secondary">
                Es dauert trotzdem länger als gewünscht.
              </span>
            )}
            {s.offer && (
              <>
                <span>{s.offer.text}</span>
                <Button
                  color="secondary"
                  variant="soft"
                  block
                  onClick={() => onAsk(s.offer!.sentence)}
                >
                  Im Chat besprechen
                </Button>
              </>
            )}
          </li>
        ))}
      </ul>
      <Button color="primary" block onClick={onStart}>
        Training ansehen
      </Button>
    </section>
  );
}

export type Screen =
  | "dashboard"
  | "plan"
  | "training"
  | "records"
  | "history"
  | "goals"
  | "stats"
  | "settings"
  | "health"
  | "adjustment";

export function Dashboard({
  d,
  onAsk,
  go,
  onRecapSeen,
}: {
  /** The user dismissed the recap or followed it to the next training. */
  onRecapSeen?: (workoutId: string) => void;
  d: DashboardData & { planning?: PlanningNotes };
  /** Sends a sentence to the chat (the model answers with the right tool). */
  onAsk: (sentence: string) => void;
  go: (
    screen: Screen,
    kind?: TrainingKind,
    sessionId?: string,
    workoutId?: string,
  ) => void;
}) {
  const open = !!d.openTrainings;
  // One offer per visit: the first. Once answered none takes its place, also
  // when the overview loads again. Only the advice to see a doctor does not
  // wait for the next visit.
  const [firstOffer] = useState(() => d.planning?.offers[0]?.offerId);
  const offer = offerToShow(d.planning?.offers ?? [], firstOffer);
  const dayTitle = d.upcoming?.title && (
    <p className="m-0 font-medium">{d.upcoming.title}</p>
  );
  return (
    <Animate
      initial={{ opacity: 0, y: 10 }}
      enter={{ opacity: 1, y: 0, duration: 300 }}
    >
      <div key="dash" className="flex flex-col gap-4">
        <div className="flex items-start justify-between gap-3">
          <div className="flex flex-col gap-1">
            <h2 className="heading-lg m-0">Dein Überblick</h2>
          </div>
          {d.sample && (
            <Badge color="secondary" variant="outline" pill>
              Beispieldaten
            </Badge>
          )}
        </div>

        {d.recap && (
          <Recap
            recap={d.recap}
            onSeen={() => onRecapSeen?.(d.recap!.workoutId)}
            onNext={() => go("training", "strength")}
          />
        )}

        {d.adjustmentHint && (
          <div role="note" className="flex flex-col gap-2">
            <Alert color="info" variant="soft" title={d.adjustmentHint} />
            <Button
              color="secondary"
              variant="soft"
              block
              onClick={() => go("adjustment")}
            >
              Anpassung ansehen
            </Button>
          </div>
        )}

        {d.planning && d.planning.shortened.length > 0 && (
          <ShortenedCard
            items={d.planning.shortened}
            onStart={() => go("training", "strength")}
            onAsk={onAsk}
          />
        )}

        {/* Side by side only where both fit; on a phone one under the other. */}
        <div className="grid grid-cols-1 gap-2 min-[30rem]:grid-cols-[minmax(0,1.35fr)_minmax(0,1fr)]">
          <section className="flex min-w-0 flex-col justify-center rounded-2xl border border-subtle bg-surface p-3">
            <div
              aria-label="Scores"
              className="grid grid-cols-[repeat(3,minmax(0,1fr))] gap-1"
            >
              {d.scores.map((s) => (
                <Popover key={s.name} showOnHover hoverOpenDelay={150}>
                  <Popover.Trigger>
                    <button
                      type="button"
                      className="flex w-full flex-col items-center gap-1 focus-visible:outline-2"
                    >
                      <span className="relative flex size-10 shrink-0 items-center justify-center">
                        <CircularProgress
                          progress={s.value ?? 0}
                          size={40}
                          strokeWidth={1}
                          className="absolute inset-0"
                        />
                        <span className="text-sm font-semibold tabular-nums">
                          {s.value ?? "–"}
                        </span>
                      </span>
                      <span className="w-full min-w-0 text-center text-[11px] leading-tight break-words text-secondary">
                        {s.name}
                      </span>
                      {/* The name starts with the visible text. */}
                      <span className="sr-only">
                        So setzt sich der Wert zusammen
                      </span>
                    </button>
                  </Popover.Trigger>
                  <Popover.Content width={260} minWidth="auto">
                    <div className="flex flex-col gap-2 p-3">
                      <span className="heading-xs">{s.name}</span>
                      <span className="text-sm text-secondary">{s.note}</span>
                      <ul className="m-0 flex list-none flex-col gap-1 p-0 text-sm">
                        {s.parts.map(([k, v]) => (
                          <li key={k} className="flex justify-between gap-3">
                            <span className="text-secondary">{k}</span>
                            <span className="tabular-nums">{v}</span>
                          </li>
                        ))}
                      </ul>
                    </div>
                  </Popover.Content>
                </Popover>
              ))}
            </div>
          </section>

          <section className="flex min-w-0 flex-col justify-center gap-2 rounded-2xl border border-subtle bg-surface p-3">
            <div className="flex items-baseline justify-between gap-2">
              <h3 className="m-0 text-xs font-medium">Diese Woche</h3>
              <span className="shrink-0 text-sm font-semibold whitespace-nowrap tabular-nums">
                {d.week.goal === null ? (
                  d.week.done || "–"
                ) : (
                  <>
                    {d.week.done}
                    <span className="text-secondary"> / {d.week.goal}</span>
                  </>
                )}
              </span>
            </div>
            <div className="grid grid-cols-[repeat(7,minmax(0,1fr))] gap-0.5">
              {d.week.days.map((day) => {
                const dot = (
                  <span
                    className={[
                      "flex size-5 items-center justify-center rounded-full",
                      day.trained
                        ? "bg-primary-solid text-primary-solid"
                        : "bg-secondary-soft",
                      day.today && !day.trained
                        ? "ring-2 ring-[var(--color-border-strong)]"
                        : "",
                    ].join(" ")}
                  >
                    {day.trained ? <CheckMd className="size-3" /> : null}
                  </span>
                );
                const label = (
                  <span
                    className={`text-[10px] leading-none ${day.today ? "font-semibold" : "text-secondary"}`}
                  >
                    {day.label}
                  </span>
                );
                if (!day.trained || !day.session)
                  return (
                    <span
                      key={day.label}
                      aria-label={`${day.label}${day.today ? ", heute" : ""}`}
                      className="flex flex-col items-center gap-1"
                    >
                      {label}
                      {dot}
                    </span>
                  );
                return (
                  <Popover key={day.label} showOnHover hoverOpenDelay={150}>
                    <Popover.Trigger>
                      <button
                        type="button"
                        aria-label={`${day.label}, trainiert: ${day.session.title}`}
                        className="flex flex-col items-center gap-1 focus-visible:outline-2"
                      >
                        {label}
                        {dot}
                      </button>
                    </Popover.Trigger>
                    <Popover.Content width={240} minWidth="auto">
                      <div className="flex flex-col gap-1 p-3">
                        <span className="text-sm text-secondary">
                          {day.session.when}
                        </span>
                        <span className="heading-xs">{day.session.title}</span>
                        <span className="text-sm text-secondary">
                          {day.session.sub}
                        </span>
                      </div>
                    </Popover.Content>
                  </Popover>
                );
              })}
            </div>
          </section>
        </div>

        <div className="grid grid-cols-2 gap-2">
          <Button
            color="secondary"
            variant="soft"
            size="lg"
            block
            onClick={() => go("health")}
          >
            Gesundheit
            <ArrowUpRight className="size-4" />
          </Button>
          <Button
            color="secondary"
            variant="soft"
            size="lg"
            block
            onClick={() => go("plan")}
          >
            Trainingsplan
            <ArrowUpRight className="size-4" />
          </Button>
        </div>

        {d.today.length === 0 && (
          <Card title="Heute">
            {d.openTrainings && (
              <OpenTrainings
                items={d.openTrainings}
                onResume={(session, workout) =>
                  go("training", "strength", session ?? undefined, workout)
                }
              />
            )}
            {d.hasPlan ? (
              <>
                {dayTitle}
                {d.upcoming && (
                  <Upcoming
                    unit={d.upcoming}
                    taken={open}
                    onStart={(id) => go("training", "strength", id)}
                  />
                )}
                {(d.todayNote || (!d.upcoming && !d.openTrainings)) && (
                  <TodayNote
                    note={d.todayNote ?? { text: "Heute steht nichts an." }}
                    onAsk={onAsk}
                  />
                )}
                {d.mobilityNote && (
                  <p className="m-0 text-sm text-secondary">{d.mobilityNote}</p>
                )}
              </>
            ) : (
              <>
                <p className="m-0 text-secondary">
                  Du hast noch keinen Plan. Arnold baut dir einen.
                </p>
                <Button
                  color={open ? "secondary" : "primary"}
                  variant={open ? "soft" : "solid"}
                  block
                  onClick={() => onAsk("Erstelle meinen Plan.")}
                >
                  Plan erstellen
                </Button>
              </>
            )}
          </Card>
        )}

        {d.today.length > 0 && (
          <Fold
            title="Heute"
            defaultOpen
            summary={`${d.today.filter((t) => t.state === "done").length} von ${d.today.length} erledigt`}
          >
            {d.openTrainings && (
              <div className="mb-3 flex flex-col gap-2">
                <OpenTrainings
                  items={d.openTrainings}
                  onResume={(session, workout) =>
                    go("training", "strength", session ?? undefined, workout)
                  }
                />
              </div>
            )}
            {dayTitle && <div className="mb-3">{dayTitle}</div>}
            <ol className="m-0 flex list-none flex-col p-0">
              {d.today.map((t, i) => {
                const last = i === d.today.length - 1;
                const next = t.state === "next";
                const done = t.state === "done";
                return (
                  <li key={t.id ?? t.kind} className="flex gap-3">
                    <span className="flex flex-col items-center">
                      <span
                        className={[
                          "flex size-6 shrink-0 items-center justify-center rounded-full text-xs",
                          done
                            ? "bg-success-solid text-white"
                            : next
                              ? "bg-primary-solid text-primary-solid"
                              : "border border-strong text-secondary",
                        ].join(" ")}
                      >
                        {done ? <CheckMd className="size-3.5" /> : i + 1}
                      </span>
                      {!last && (
                        <span className="my-1 w-px flex-1 bg-secondary-soft" />
                      )}
                    </span>
                    <span
                      className={`mb-3 flex min-w-0 flex-1 items-start justify-between gap-3 rounded-xl px-3 py-2 ${next ? "bg-secondary-soft" : ""} ${last ? "mb-0" : ""}`}
                    >
                      <span className="flex min-w-0 flex-col">
                        <span
                          className={`break-words ${done ? "text-secondary line-through" : "font-medium"}`}
                        >
                          {t.title}
                        </span>
                        <span className="text-sm break-words text-secondary">
                          {KIND_LABEL[t.kind]} · {t.sub}
                        </span>
                      </span>
                      {!done && (
                        <Button
                          color={next ? "primary" : "secondary"}
                          variant={next ? "solid" : "soft"}
                          size="sm"
                          pill
                          className="min-h-11"
                          onClick={() =>
                            t.ask
                              ? onAsk(t.ask)
                              : go(
                                  "training",
                                  t.kind,
                                  t.kind === "cardio" ? t.id : undefined,
                                )
                          }
                        >
                          {t.ask
                            ? "Ansehen"
                            : t.kind === "cardio"
                              ? "Eintragen"
                              : "Starten"}
                        </Button>
                      )}
                    </span>
                  </li>
                );
              })}
            </ol>
            {(d.upcoming || d.todayNote || d.mobilityNote) && (
              <div className="mt-3 flex flex-col gap-2">
                {d.upcoming && (
                  <Upcoming
                    unit={d.upcoming}
                    taken={open || d.today.some((t) => t.state === "next")}
                    onStart={(id) => go("training", "strength", id)}
                  />
                )}
                {d.todayNote && <TodayNote note={d.todayNote} onAsk={onAsk} />}
                {d.mobilityNote && (
                  <p className="m-0 text-sm text-secondary">{d.mobilityNote}</p>
                )}
              </div>
            )}
          </Fold>
        )}

        {/* Below "Heute": the day comes first, offers and hints after it. */}
        {offer && <OfferCard key={offer.offerId} offer={offer} onAsk={onAsk} />}
        {d.planning?.weekLoad && <HintCard hint={d.planning.weekLoad} />}
        {d.planning?.restHint && <HintCard hint={d.planning.restHint} />}

        <Peek
          title="Ziele"
          summary={`${d.goals.length} ${d.goals.length === 1 ? "Ziel" : "Ziele"}`}
          empty="Noch keine Ziele. Leg dein erstes Ziel an."
          rows={d.goals.map((g) => (
            <div key={g.name} className="flex flex-col gap-2">
              <div className="flex flex-wrap items-baseline justify-between gap-x-3">
                <span className="min-w-0 break-words">{g.name}</span>
                <span className="text-sm tabular-nums text-secondary">
                  <span className="font-medium text-default">{g.current}</span>
                  {g.separator ?? " / "}
                  {g.target}
                </span>
              </div>
              <Bar value={g.progress} label={`${g.name} Fortschritt`} />
            </div>
          ))}
          footer={
            <Button
              color="secondary"
              variant="soft"
              block
              onClick={() => go("goals")}
            >
              Ziel hinzufügen
            </Button>
          }
        />

        <Peek
          title="Rekorde"
          summary={d.records.length ? `Letzte ${d.records.length}` : ""}
          empty={NO_RECORDS}
          rows={d.records.map((r) => (
            <div
              key={r.exercise}
              className="flex items-center justify-between gap-3"
            >
              <span className="flex min-w-0 flex-col break-words">
                <span>{r.exercise}</span>
                {r.when && (
                  <span className="text-sm text-secondary">{r.when}</span>
                )}
              </span>
              <span className="shrink-0 font-medium tabular-nums">
                {r.value}
              </span>
            </div>
          ))}
          footer={
            <Button
              color="secondary"
              variant="soft"
              block
              onClick={() => go("records")}
            >
              Alle Rekorde ansehen
            </Button>
          }
        />

        <div className="flex flex-col gap-2">
          <Button
            color="secondary"
            variant="soft"
            size="lg"
            block
            onClick={() => go("history")}
          >
            Deine Einheiten
          </Button>
          <Button
            color="secondary"
            variant="soft"
            size="lg"
            block
            onClick={() => go("stats")}
          >
            Trainingsentwicklung ansehen
          </Button>
          <Button
            color="secondary"
            variant="ghost"
            size="lg"
            block
            onClick={() => go("settings")}
          >
            Einstellungen
          </Button>
        </div>
      </div>
    </Animate>
  );
}
