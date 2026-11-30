/**
 * "Deine Woche" on the plan proposal of the setup: fixed days or flexible,
 * and the cardio box when losing weight is a goal. Every change is stored at
 * once; the card shows what the server holds.
 */
import { Alert } from "@openai/apps-sdk-ui/components/Alert";
import { Checkbox } from "@openai/apps-sdk-ui/components/Checkbox";
import { LoadingDots } from "@openai/apps-sdk-ui/components/Indicator";
import { SegmentedControl } from "@openai/apps-sdk-ui/components/SegmentedControl";
import { Select } from "@openai/apps-sdk-ui/components/Select";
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
  type WeekEntry,
} from "../model/onboarding.js";
import type { usePlanEdit } from "./use-plan-edit.js";

const WEEK = ["Mo", "Di", "Mi", "Do", "Fr", "Sa", "So"];

const DAY_OPTIONS = WEEKDAY_NAMES.map((label, i) => ({
  value: String(i + 1),
  label,
}));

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
export function WeekGrid({ days }: { days: WeekEntry[][] }) {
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
          <WeekGrid days={weekStripOf(week, units, fixed)} />
        </div>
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
                      store(moveUnitEdits(units, u.id, Number(o.value)))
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
