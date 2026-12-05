/**
 * "Deine Woche" on the plan proposal of the setup: fixed days or flexible,
 * and the cardio box when losing weight is a goal. Every change is stored at
 * once; the card shows what the server holds.
 */
import { Alert } from "@openai/apps-sdk-ui/components/Alert";
import { Button } from "@openai/apps-sdk-ui/components/Button";
import { Badge } from "@openai/apps-sdk-ui/components/Badge";
import { Checkbox } from "@openai/apps-sdk-ui/components/Checkbox";
import { LoadingDots } from "@openai/apps-sdk-ui/components/Indicator";
import { SegmentedControl } from "@openai/apps-sdk-ui/components/SegmentedControl";
import { Select } from "@openai/apps-sdk-ui/components/Select";
import { ChevronDown } from "@openai/apps-sdk-ui/components/Icon";
import { useState } from "react";
import type { OnboardingState } from "../../shared/onboarding-contract.js";
import type { Plan } from "../demo/model.js";
import {
  cardioEdit,
  fixedEdits,
  flexibleEdits,
  flexibleSentence,
  hasCardioFinisher,
  moveUnitEdits,
  WEEKDAY_NAMES,
  weekStripOf,
  weekUnitsOf,
} from "../model/onboarding.js";
import {
  cardioLine,
  LEG_TEXT,
  MODALITY_TEXT,
  planExtrasOf,
  type CardioUnit,
  type DayLoad,
  type PlanExtras,
  type WeekKind,
} from "../model/plan-v2.js";
import type { usePlanEdit } from "./use-plan-edit.js";

const WEEK = ["Mo", "Di", "Mi", "Do", "Fr", "Sa", "So"];

const DAY_OPTIONS = WEEKDAY_NAMES.map((label, i) => ({
  value: String(i + 1),
  label,
}));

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
                  e.kind === "strength"
                    ? "bg-primary-solid text-primary-solid"
                    : e.kind === "run"
                      ? "border border-strong"
                      : e.kind === "cardio"
                        ? "bg-info-soft-alpha"
                        : "bg-secondary-soft",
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
      <WeekGrid
        days={withCardioEntries(weekStripOf(days, [], false), extras.cardio)}
      />
      <DayLoadList days={extras.days} />
    </section>
  );
}

/** Route v2: one session to a day, no exchange with another session. */
function moveOneEdit(
  units: { id: string; day: number | null }[],
  id: string,
  day: number,
) {
  const unit = units.find((u) => u.id === id);
  if (!unit || unit.day === day) return [];
  return [
    {
      type: "set_session_weekday" as const,
      session_id: id,
      preferred_weekday: day,
    },
  ];
}

/** Leg load and minutes per day, as the server's scaffold and check give them. */
export function DayLoadList({ days }: { days: DayLoad[] }) {
  const shown = days.filter((d) => d.kinds.length > 0 || d.minutes !== null);
  if (!shown.length) return null;
  return (
    <ul
      aria-label="Beinlast und Dauer je Tag"
      className="m-0 flex list-none flex-col p-0"
    >
      {shown.map((d) => (
        <li
          key={d.weekday}
          className="flex items-baseline justify-between gap-3 border-t border-subtle py-2 text-sm first:border-t-0"
        >
          <span className="w-8 font-medium">{d.name}</span>
          <span className="min-w-0 flex-1 text-secondary">
            {LEG_TEXT[d.leg]}
          </span>
          <span className="w-16 text-right tabular-nums">
            {d.minutes === null ? "–" : `${d.minutes} Min.`}
            {d.optionalMinutes > 0 ? (
              <span className="block text-xs text-secondary">
                {`+ ${d.optionalMinutes} optional`}
              </span>
            ) : null}
          </span>
        </li>
      ))}
    </ul>
  );
}

function CardioCard({
  unit,
  editor,
}: {
  unit: CardioUnit;
  editor?: ReturnType<typeof usePlanEdit>;
}) {
  const [failed, setFailed] = useState(false);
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
              setFailed(false);
              void editor
                .edit([
                  {
                    type: "update_cardio_session",
                    session_id: unit.sessionId,
                    modality: o.value as CardioUnit["modality"],
                  },
                ])
                .then((ok) => setFailed(!ok));
            }}
          />
        </div>
      ) : null}
      {failed && editor?.error && (
        <Alert
          color="danger"
          variant="soft"
          title="Nicht gespeichert"
          description={editor.error}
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
  editor?: ReturnType<typeof usePlanEdit>;
}) {
  const { cardio, findings, wishes } = extras;
  const [hintsOpen, setHintsOpen] = useState(false);
  if (!cardio.length && !findings.length && !wishes.length) return null;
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
      {findings.length > 0 && (
        <section
          aria-labelledby="plan-findings"
          className="flex flex-col gap-2"
        >
          <Button
            id="plan-findings"
            color="secondary"
            variant="outline"
            size="sm"
            pill
            className="self-start"
            aria-expanded={hintsOpen}
            onClick={() => setHintsOpen((o) => !o)}
          >
            Hinweise ({findings.length})
            <ChevronDown
              className={`size-4 transition-transform duration-300 ${hintsOpen ? "rotate-180" : ""}`}
            />
          </Button>
          {hintsOpen && (
            <div className="rounded-2xl border border-subtle bg-surface p-3">
              <ul className="m-0 flex list-none flex-col gap-2.5 p-0">
                {findings.map((f) => (
                  <li key={f.key} className="flex flex-col gap-1">
                    <span>
                      <Badge color={f.tone} variant="soft" size="sm" pill>
                        {f.label}
                      </Badge>
                    </span>
                    <span className="text-sm">{f.message}</span>
                    {f.hint && (
                      <span className="text-xs text-secondary">{f.hint}</span>
                    )}
                  </li>
                ))}
              </ul>
            </div>
          )}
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

export function ProposalWeek({
  state,
  plan,
  editor,
}: {
  state: OnboardingState;
  /** The card's plan: Arnold's example week and the morning routine. */
  plan: Plan;
  /** The proposal's one edit queue, shared with the rest of the card. */
  editor: ReturnType<typeof usePlanEdit>;
}) {
  const { edit, pending, error, clearError } = editor;
  // The error is shared: show it here only after a change made here.
  const [failed, setFailed] = useState(false);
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
  const v2 = extras?.days != null;
  const morning = morningTextOf(plan);
  const cardio =
    state.proposal?.cardio_recommended === true &&
    units.some((u) => u.kind === "strength");
  const store = (edits: Parameters<typeof edit>[0]) => {
    if (!edits.length) return;
    clearError();
    setFailed(false);
    void edit(edits).then((ok) => setFailed(!ok));
  };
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
        <SegmentedControl
          aria-label="Trainingstage"
          block
          // The options sit inside the track: 3xl keeps them at 44 px.
          size="3xl"
          disabled={pending}
          value={fixed ? "fixed" : "flexible"}
          onChange={(next: string) =>
            store(
              next === "fixed" ? fixedEdits(units, week) : flexibleEdits(units),
            )
          }
        >
          <SegmentedControl.Option value="fixed">
            Feste Tage
          </SegmentedControl.Option>
          <SegmentedControl.Option value="flexible">
            Flexibel
          </SegmentedControl.Option>
        </SegmentedControl>
        {failed && error && (
          <Alert
            color="danger"
            variant="soft"
            title="Nicht gespeichert"
            description={error}
          />
        )}
        {!fixed && (
          <p className="m-0 text-sm text-secondary">
            {flexibleSentence(units)}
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
            days={withCardioEntries(
              weekStripOf(week, units, fixed),
              extras?.cardio ?? [],
            )}
          />
        </div>
        {extras?.days && <DayLoadList days={extras.days} />}
        {fixed && (
          <ul className="m-0 flex list-none flex-col p-0">
            {units.map((u) => (
              <li
                key={u.id}
                className="flex items-center justify-between gap-3 border-t border-subtle py-2"
              >
                <span className="flex min-w-0 flex-col">
                  <span className="text-sm">{u.name}</span>
                  <span className="text-xs text-secondary">
                    {u.kind === "run" ? "Lauf" : "Kraft"}
                  </span>
                </span>
                {/* The trigger takes no label of its own. */}
                <div
                  role="group"
                  aria-label={`Tag für ${u.name}`}
                  className="w-36 shrink-0"
                >
                  <Select
                    block
                    size="2xl"
                    disabled={pending}
                    placeholder="Tag wählen"
                    triggerClassName="min-h-11"
                    options={DAY_OPTIONS}
                    value={u.day === null ? "" : String(u.day)}
                    onChange={(o) =>
                      store(
                        v2
                          ? // The server's scaffold decides; no exchange here.
                            moveOneEdit(units, u.id, Number(o.value))
                          : moveUnitEdits(units, u.id, Number(o.value)),
                      )
                    }
                  />
                </div>
              </li>
            ))}
          </ul>
        )}
      </div>
      {cardio && (
        <div className="flex flex-col gap-1 rounded-2xl border border-subtle bg-surface p-3">
          <Checkbox
            className="min-h-11"
            checked={hasCardioFinisher(draft)}
            disabled={pending}
            onCheckedChange={(on) => store([cardioEdit(on === true)])}
            label="10 bis 15 Minuten lockeres Cardio nach jeder Krafteinheit"
          />
          <p className="m-0 text-sm text-secondary">
            Hilft beim Abnehmen: mehr Energieverbrauch, die Kraftsätze erhalten
            deine Muskeln.
          </p>
          <p className="m-0 text-xs text-secondary">
            Die Uhr zeigt das Cardio noch nicht an.
          </p>
        </div>
      )}
    </section>
  );
}
