/**
 * "Deine Woche" on the plan proposal of the setup: fixed days or flexible,
 * and the cardio box when losing weight is a goal. Every change is stored at
 * once; the card shows what the server holds.
 */
import { Alert } from "@openai/apps-sdk-ui/components/Alert";
import { Button } from "@openai/apps-sdk-ui/components/Button";
import { ChevronDown } from "@openai/apps-sdk-ui/components/Icon";
import { LoadingDots } from "@openai/apps-sdk-ui/components/Indicator";
import { Select } from "@openai/apps-sdk-ui/components/Select";
import { useRef, useState } from "react";
import type { OnboardingState } from "../../shared/onboarding-contract.js";
import type { Plan } from "../demo/model.js";
import {
  cardioEdit,
  dayChoiceOf,
  hasCardioFinisher,
  WEEKDAY_NAMES,
  WEEKDAY_SHORT,
  weekStripOf,
  weekUnitsOf,
} from "../model/onboarding.js";
import {
  cardioLine,
  confirmBlockersOf,
  MODALITY_TEXT,
  planExtrasOf,
  type CardioUnit,
  type PlanExtras,
  type WeekKind,
} from "../model/plan-v2.js";
import {
  EditAlert,
  useFieldError,
  type ProposalEditor,
} from "./proposal-exercises.js";
import type { PlanEdit } from "./use-plan-edit.js";

const WEEK = ["Mo", "Di", "Mi", "Do", "Fr", "Sa", "So"];

/** One entry of the week strip; own cardio is the fourth kind. */
export type StripEntry = { kind: WeekKind; label: string };

const MODALITY_OPTIONS = Object.entries(MODALITY_TEXT).map(
  ([value, label]) => ({ value, label }),
);

/** "+ Morgenroutine …" beside the week, or nothing without one. */
export function morningTextOf(plan: Plan): string | null {
  const morning = plan.morningDays
    ? plan.morningDays.length > 0
    : plan.days.some((d) => d.kind === "morning");
  if (!morning) return null;
  return !plan.morningDays || plan.morningDays.length === 7
    ? "+ Morgenroutine täglich"
    : `+ Morgenroutine ${plan.morningDays.map((d) => WEEK[d - 1]).join(", ")}`;
}

/** Seven columns, Monday first. */
export function WeekGrid({ days }: { days: StripEntry[][] }) {
  return (
    <ul
      aria-label="Wochentage"
      className="m-0 grid list-none grid-cols-[repeat(7,minmax(0,1fr))] gap-1 p-0"
    >
      {days.map((entries, i) => (
        <li key={WEEK[i]} className="flex min-w-0 flex-col items-center gap-1">
          <span className="text-xs text-secondary">{WEEK[i]}</span>
          {entries.length ? (
            entries.map((e, n) => (
              <span
                key={n}
                className={[
                  "w-full truncate rounded-md px-0.5 py-1 text-center text-xs leading-none",
                  "border bg-secondary-soft",
                  e.kind === "strength"
                    ? "border-info-outline"
                    : e.kind === "run"
                      ? "border-[var(--pink-300)]"
                      : e.kind === "cardio"
                        ? "border-strong"
                        : "border-success-outline",
                ].join(" ")}
              >
                {e.label}
              </span>
            ))
          ) : (
            <span className="w-full rounded-md py-1 text-center text-xs leading-none text-secondary">
              –
            </span>
          )}
        </li>
      ))}
    </ul>
  );
}

/** The strip's entries plus the plan's own cardio on its days. */
export function withCardioEntries(
  days: StripEntry[][],
  cardio: CardioUnit[],
): StripEntry[][] {
  return days.map((entries, i) => [
    ...entries,
    ...cardio
      .filter((c) => c.weekday === i + 1)
      .map((): StripEntry => ({ kind: "cardio", label: "Cardio" })),
  ]);
}

/** The plan card's week in route v2: strip with own cardio, leg load, minutes. */
export function PlanV2Week({
  plan,
  extras,
}: {
  plan: Plan;
  extras: PlanExtras;
}) {
  const days = plan.week;
  if (!days || !extras.days) return null;
  const morning = morningTextOf(plan);
  return (
    <section
      aria-labelledby="plan-v2-week"
      className="flex flex-col gap-2 rounded-2xl border border-subtle bg-surface p-3"
    >
      <div className="flex items-baseline justify-between gap-2">
        <h3 id="plan-v2-week" className="heading-xs m-0">
          Deine Woche
        </h3>
        {morning && <span className="text-xs text-secondary">{morning}</span>}
      </div>
      <WeekGrid days={withCardioEntries(weekStripOf(days), extras.cardio)} />
    </section>
  );
}

function CardioCard({
  unit,
  editor,
}: {
  unit: CardioUnit;
  editor?: ProposalEditor;
}) {
  const field = useFieldError(editor);
  return (
    <li className="flex flex-col gap-2 rounded-xl bg-info-soft-alpha p-3">
      <div className="flex items-baseline justify-between gap-2">
        <span className="text-sm font-medium">{unit.name}</span>
        <span className="text-xs tabular-nums">{unit.minutes} Min.</span>
      </div>
      <span className="text-xs">{cardioLine(unit)}</span>
      {editor ? (
        <div
          role="group"
          aria-label={`Art des Cardios für ${unit.name}`}
          className="w-44"
        >
          <Select
            block
            size="2xl"
            disabled={editor.pending}
            triggerClassName="min-h-11"
            options={MODALITY_OPTIONS}
            value={unit.modality}
            onChange={(o) => {
              if (o.value === unit.modality) return;
              editor.clearError();
              field.track(
                editor.edit([
                  {
                    type: "update_cardio_session",
                    session_id: unit.sessionId,
                    modality: o.value as CardioUnit["modality"],
                  },
                ]),
              );
            }}
          />
        </div>
      ) : null}
      {field.text !== null && (
        <Alert
          color="danger"
          variant="soft"
          title="Nicht gespeichert"
          description={field.text}
        />
      )}
    </li>
  );
}

/**
 * Own cardio units, findings with the rule's text and the user's exceptions.
 * The modality can be chosen while the plan is an open proposal (`editor`).
 */
export function PlanV2Details({
  extras,
  editor,
}: {
  extras: PlanExtras;
  editor?: ProposalEditor;
}) {
  const { cardio, wishes } = extras;
  if (!cardio.length && !wishes.length) return null;
  return (
    <div className="flex flex-col gap-3">
      {cardio.length > 0 && (
        <section
          aria-labelledby="plan-cardio"
          className="flex flex-col gap-2 rounded-2xl border border-subtle bg-surface p-3"
        >
          <h3 id="plan-cardio" className="heading-xs m-0">
            Cardio
          </h3>
          <ul className="m-0 flex list-none flex-col gap-2 p-0">
            {cardio.map((c) => (
              <CardioCard key={c.sessionId} unit={c} editor={editor} />
            ))}
          </ul>
        </section>
      )}
      {wishes.length > 0 && (
        <section
          aria-labelledby="plan-wishes"
          className="flex flex-col gap-2 rounded-2xl border border-subtle bg-surface p-3"
        >
          <h3 id="plan-wishes" className="heading-xs m-0">
            Deine Ausnahmen
          </h3>
          <ul className="m-0 flex list-none flex-col gap-2.5 p-0">
            {wishes.map((w) => (
              <li key={w.key} className="flex flex-col gap-0.5">
                {w.rule && <span className="text-sm">{w.rule}</span>}
                <span className="text-sm">Auf deinen Wunsch: {w.wording}</span>
                <span className="text-xs text-secondary">
                  Nachteil: {w.drawback}
                </span>
              </li>
            ))}
          </ul>
        </section>
      )}
    </div>
  );
}

/** What stands between the proposal and "Plan bestätigen", beside the button. */
export function ConfirmBlockers({ lines }: { lines: string[] }) {
  if (!lines.length) return null;
  return (
    <Alert
      color="warning"
      variant="soft"
      title="Noch nicht bestätigbar"
      description={
        <ul className="m-0 flex list-disc flex-col gap-1 pl-4">
          {lines.map((line) => (
            <li key={line}>{line}</li>
          ))}
        </ul>
      }
    />
  );
}

/** What the day field reads: the setup's state, or the plan screen's card. */
export type DayPickerState = Pick<
  OnboardingState,
  "plan" | "plan_validation"
> & { proposal?: OnboardingState["proposal"] };

/**
 * The weekday of one session, chosen in its timeline card: in the setup's
 * proposal when the days are fixed, on the plan screen always. The days
 * unfold inside the card: a floating menu scrolled the page to itself.
 */
export function DayPicker({
  state,
  sessionId,
  editor,
  always,
}: {
  state: DayPickerState;
  sessionId: string;
  editor: ProposalEditor;
  /** The plan screen: a plan without weekdays can get them there. */
  always?: boolean;
}) {
  const { edit, pending, clearError } = editor;
  // A refused move says why right at the field, never silently jumps back;
  // the card's general error box then leaves it out.
  const field = useFieldError(editor);
  // The day as chosen, until the server's answer is back (never a jump back).
  const [picked, setPicked] = useState<number | null>(null);
  const [open, setOpen] = useState(false);
  // A day with a session of the same kind: trade or both, the user says.
  const [asked, setAsked] = useState<number | null>(null);
  // Choosing takes the focused button away: the field gets it back.
  const trigger = useRef<HTMLButtonElement>(null);
  const draft = state.plan;
  if (!draft) return null;
  const units = weekUnitsOf(draft);
  const u = units.find((x) => x.id === sessionId);
  const fixed =
    always ||
    (state.proposal?.fixed_weekdays ?? units.some((x) => x.day !== null));
  if (!u || !fixed) return null;
  const blockers = confirmBlockersOf(state.plan_validation);
  const brought = editor.brought ?? [];
  const shown = picked ?? u.day;
  const back = () => trigger.current?.focus();
  const move = (day: number, edits: PlanEdit[]) => {
    back();
    setAsked(null);
    clearError();
    setPicked(day);
    const done = edit(edits);
    field.track(done);
    void done.then(() => setPicked(null));
  };
  const choose = (day: number) => {
    back();
    setOpen(false);
    const choice = dayChoiceOf(units, u.id, day);
    if (choice.taken) setAsked(day);
    else if (choice.move.length) move(day, [...choice.move]);
  };
  const choice = asked === null ? null : dayChoiceOf(units, u.id, asked);
  return (
    <div
      role="group"
      aria-label={`Tag für ${u.name}`}
      className="flex flex-col gap-2 border-t border-subtle px-4 py-2"
    >
      <div className="flex items-center justify-between gap-3">
        <span className="text-sm text-secondary">Tag</span>
        <button
          ref={trigger}
          type="button"
          aria-haspopup="listbox"
          aria-expanded={open}
          // Not `disabled`: that would throw the focus away while saving.
          aria-disabled={pending}
          onClick={() => {
            if (pending) return;
            setAsked(null);
            setOpen(!open);
          }}
          className="flex min-h-11 w-36 shrink-0 cursor-pointer items-center justify-between gap-2 rounded-full border border-default px-4 text-sm transition-colors hover:bg-secondary-soft focus-visible:outline-2 aria-disabled:cursor-default aria-disabled:opacity-40 motion-reduce:transition-none"
        >
          {shown === null ? "Tag wählen" : WEEKDAY_NAMES[shown - 1]}
          <ChevronDown
            aria-hidden
            className={`size-4 shrink-0 text-secondary ${open ? "rotate-180" : ""}`}
          />
        </button>
      </div>
      {open && (
        <div
          role="listbox"
          aria-label={`Tage für ${u.name}`}
          className="grid grid-cols-4 gap-1"
        >
          {WEEKDAY_NAMES.map((name, i) => (
            <button
              key={name}
              type="button"
              role="option"
              aria-selected={shown === i + 1}
              aria-label={name}
              onClick={() => choose(i + 1)}
              className={`min-h-11 cursor-pointer rounded-lg text-sm focus-visible:outline-2 ${shown === i + 1 ? "bg-primary-solid text-primary-solid" : "bg-secondary-soft"}`}
            >
              {WEEKDAY_SHORT[i]}
            </button>
          ))}
        </div>
      )}
      {choice?.taken && asked !== null && (
        <div className="flex flex-col gap-2 rounded-xl bg-secondary-soft p-3">
          <p className="m-0 text-sm">
            Am {WEEKDAY_NAMES[asked - 1]} liegt schon {choice.taken.name}.
          </p>
          {choice.swap && (
            <Button
              color="primary"
              block
              onClick={() => move(asked, choice.swap!)}
            >
              Tage tauschen
            </Button>
          )}
          <Button
            color="secondary"
            variant="outline"
            block
            onClick={() => move(asked, [...choice.move])}
          >
            Beide am {WEEKDAY_NAMES[asked - 1]}
          </Button>
          <Button
            color="secondary"
            variant="ghost"
            block
            onClick={() => {
              back();
              setAsked(null);
            }}
          >
            Abbrechen
          </Button>
        </div>
      )}
      {field.text !== null && (
        <EditAlert
          editor={editor}
          title="Der Tag wurde nicht geändert"
          text={field.text}
        />
      )}
      {brought.length > 0 && !pending && field.text === null && (
        <Alert
          color="info"
          variant="soft"
          title="Gut zu wissen"
          description={<Lines lines={brought} />}
        />
      )}
      {blockers.length > 0 && !pending && field.text === null && (
        <Alert
          color="warning"
          variant="soft"
          title={
            // The plan screen's button is "Übernehmen", the setup's "Plan
            // bestätigen".
            always
              ? "So lässt sich der Entwurf nicht übernehmen"
              : "So lässt sich der Plan noch nicht bestätigen"
          }
          description={<Lines lines={blockers} />}
        />
      )}
    </div>
  );
}

function Lines({ lines }: { lines: readonly string[] }) {
  return (
    <ul className="m-0 flex list-disc flex-col gap-1 pl-4">
      {lines.map((line) => (
        <li key={line}>{line}</li>
      ))}
    </ul>
  );
}

export function ProposalWeek({
  state,
  plan,
  editor,
}: {
  state: OnboardingState;
  /** The card's plan: Arnold's example week and the morning routine. */
  plan: Plan;
  /** The proposal's one edit queue, shared with the rest of the card. */
  editor: ProposalEditor;
}) {
  const { pending } = editor;
  const draft = state.plan!;
  const units = weekUnitsOf(draft);
  const fixed =
    state.proposal?.fixed_weekdays ?? units.some((u) => u.day !== null);
  const week = plan.week ?? Array.from({ length: 7 }, () => []);
  // Route v2: leg load, minutes and own cardio from the server's plan.
  const extras = planExtrasOf(
    draft,
    state.plan_insights,
    state.plan_validation,
  );
  const morning = morningTextOf(plan);
  return (
    <section aria-labelledby="proposal-week" className="flex flex-col gap-3">
      <div className="flex flex-col gap-3 rounded-2xl border border-subtle bg-surface p-3">
        <div className="flex items-center justify-between gap-2">
          <h3 id="proposal-week" className="heading-xs m-0">
            Deine Woche
          </h3>
          <span
            role="status"
            className="flex items-center gap-1.5 text-xs text-secondary"
          >
            {pending && (
              <>
                <LoadingDots /> speichert
              </>
            )}
          </span>
        </div>
        {units.some((u) => u.kind === "strength") && (
          <p className="m-0 text-sm text-secondary">
            Verpasst du eine Krafteinheit, ist sie beim nächsten Mal dran.
          </p>
        )}
        <div className="flex flex-col gap-1">
          {(!fixed || morning) && (
            <div className="flex items-baseline justify-between gap-2 text-xs text-secondary">
              <span>{!fixed && "Beispiel"}</span>
              <span>{morning}</span>
            </div>
          )}
          <WeekGrid
            days={withCardioEntries(weekStripOf(week), extras?.cardio ?? [])}
          />
        </div>
      </div>
    </section>
  );
}

/** Cardio after every strength session, offered on each card as optional. */
export function cardioFinisherOf(
  state: OnboardingState,
  editor: ProposalEditor,
) {
  const draft = state.plan;
  if (
    !draft ||
    state.proposal?.cardio_recommended !== true ||
    !weekUnitsOf(draft).some((u) => u.kind === "strength")
  )
    return undefined;
  return {
    checked: hasCardioFinisher(draft),
    // Not locked while saving: the queue takes a second tap in turn.
    disabled: false,
    onChange: (on: boolean) => {
      editor.clearError();
      return editor.edit([cardioEdit(on)]);
    },
  };
}

/** The cardio tick as tapped, until the server has caught up with the taps. */
export function useCardioFinisher(
  state: OnboardingState,
  editor: ProposalEditor,
) {
  const [tapped, setTapped] = useState<boolean | null>(null);
  const turn = useRef(0);
  const finisher = cardioFinisherOf(state, editor);
  return (
    finisher && {
      ...finisher,
      checked: tapped ?? finisher.checked,
      onChange: (on: boolean) => {
        setTapped(on);
        const mine = ++turn.current;
        void finisher.onChange(on).finally(() => {
          if (mine === turn.current) setTapped(null);
        });
      },
    }
  );
}
