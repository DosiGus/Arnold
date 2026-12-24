/**
 * Own cardio of today: the planned minutes, ticked off with the optional
 * session question and stored as one `log_workout` of kind cardio. It has a
 * screen of its own and stands in the strength training of the same day.
 */
import { Alert } from "@openai/apps-sdk-ui/components/Alert";
import { Button } from "@openai/apps-sdk-ui/components/Button";
import { Checkbox } from "@openai/apps-sdk-ui/components/Checkbox";
import { CheckMd } from "@openai/apps-sdk-ui/components/Icon";
import { Input } from "@openai/apps-sdk-ui/components/Input";
import { useState } from "react";
import { DataLLM } from "skybridge/web";
import { WriteResponseSchema } from "../../shared/workout-contract.js";
import { localDate } from "../arnold-client.js";
import {
  cardMessage,
  cardioInput,
  cardioTitle,
  type CardioDay,
  type CardioUnit,
} from "../model/training.js";
import { Box, ScreenHeader, SessionRpeAsk } from "../onboarding/screens.js";
import { deviceZone, useArmed, useCardWrite, WriteAlert } from "./card-kit.js";
import { dataChanged } from "./data-changed.js";
import { draftOf, dropDraft } from "./drafts.js";

type Day = CardioDay & {
  /** Stored from this card, shown as such before the overview knows it. */
  saved: readonly CardioUnit[];
  onSaved: (unit: CardioUnit) => void;
};

/** The day with what this card stored since it was opened. */
export function useCardioDay(day: CardioDay): Day {
  const [saved, setSaved] = useState<CardioUnit[]>([]);
  const here = (id: string | null) => saved.some((u) => u.sessionId === id);
  return {
    units: day.units.filter((u) => !here(u.sessionId)),
    done: day.done.filter((d) => !here(d.sessionId)),
    saved,
    onSaved: (unit) => setSaved((all) => [...all, unit]),
  };
}

export function CardioUnits({
  units,
  done,
  saved,
  onSaved,
  main = false,
}: Day & {
  /** The screen's own task: saving is its main button. */
  main?: boolean;
}) {
  return (
    <>
      {done.map((d) => (
        <Done
          key={d.id}
          title={d.name}
          text={`Heute erledigt${d.minutes === null ? "" : ` · ${d.minutes} Min.`}`}
        />
      ))}
      {saved.map((u) => (
        <Done
          key={u.sessionId}
          title={cardioTitle(u)}
          text="Cardio gespeichert."
        />
      ))}
      {units.map((u) => (
        <CardioEntry
          key={u.sessionId}
          unit={u}
          main={main}
          onSaved={() => onSaved(u)}
        />
      ))}
    </>
  );
}

/** Only the cardio of today, opened from its row on the overview. */
export function LiveCardioScreen({
  day,
  sessionId,
  onBack,
}: {
  day: CardioDay;
  /** The tapped unit; without it, or once it is gone, all of today's. */
  sessionId: string | null;
  onBack: () => void;
}) {
  const all = useCardioDay(day);
  const mine = <T extends { sessionId: string | null }>(list: readonly T[]) =>
    list.filter((x) => x.sessionId === sessionId);
  const picked = {
    ...all,
    units: mine(all.units),
    done: mine(all.done),
    saved: mine(all.saved),
  };
  const shown =
    picked.units.length || picked.done.length || picked.saved.length
      ? picked
      : all;
  const open = shown.units.length;
  return (
    <div className="flex flex-col gap-4">
      <DataLLM
        content={
          open
            ? `Cardio-Karte: ${shown.units.map(cardioTitle).join(", ")}, noch nicht eingetragen. Die Karte speichert selbst, nicht noch einmal eintragen.`
            : "Cardio-Karte: für heute ist nichts mehr offen."
        }
      />
      <ScreenHeader title="Cardio" onBack={onBack} />
      <CardioUnits {...shown} main />
      {!open && (
        <>
          {!shown.done.length && !shown.saved.length && (
            <p className="m-0 text-secondary">Heute steht kein Cardio an.</p>
          )}
          <Button color="primary" size="lg" block onClick={onBack}>
            Zum Dashboard
          </Button>
        </>
      )}
    </div>
  );
}

function Done({ title, text }: { title: string; text: string }) {
  return (
    <Box>
      <h3 className="heading-xs m-0">{title}</h3>
      <p role="status" className="m-0 flex items-center gap-2">
        <CheckMd className="size-4 shrink-0" />
        {text}
      </p>
    </Box>
  );
}

type Typed = { done: boolean; minutes: string; rpe: number | null };

function CardioEntry({
  unit,
  main,
  onSaved,
}: {
  unit: CardioUnit;
  main: boolean;
  onSaved: () => void;
}) {
  const title = cardioTitle(unit);
  const log = useCardWrite("log_workout", WriteResponseSchema);
  const key = `cardio:${localDate()}:${unit.sessionId}`;
  const [typed, setTyped] = useState<Typed>(
    () =>
      draftOf<Typed>(key).value ?? {
        done: false,
        minutes: String(unit.minutes),
        rpe: null,
      },
  );
  const [wrong, setWrong] = useState<string | null>(null);
  // Stored meanwhile by the watch, the chat or an answer that got lost.
  const twice = log.error?.code === "DUPLICATE_WORKOUT";
  const armed = useArmed(twice);
  const change = (next: Partial<Typed>) => {
    const value = { ...typed, ...next };
    draftOf<Typed>(key).value = value;
    setTyped(value);
    setWrong(null);
    log.clear();
  };
  const finish = () => {
    dropDraft(key);
    onSaved();
    dataChanged();
  };
  const save = async (again = false) => {
    const input = (requestId: string) =>
      cardioInput(unit, typed.minutes, {
        requestId,
        date: localDate(),
        timezone: deviceZone(),
        sessionRpe: typed.rpe,
        again,
      });
    const checked = input("check");
    if (!checked.ok) return setWrong(checked.error);
    const answer = await log.send(
      { minutes: typed.minutes, rpe: typed.rpe, again },
      (id) => ({ ...checked.input, request_id: id }),
    );
    if (answer) finish();
  };
  return (
    <section
      className="flex flex-col gap-3 rounded-2xl border border-subtle bg-surface p-4"
      aria-label={title}
    >
      <div className="flex items-baseline justify-between gap-3">
        <h3 className="heading-xs m-0">{title}</h3>
        <span className="text-sm text-secondary">
          geplant {unit.minutes} Min.
        </span>
      </div>
      <div className="flex items-center gap-2">
        <Input
          aria-label={`${title} Minuten`}
          inputMode="numeric"
          value={typed.minutes}
          endAdornment="Min."
          disabled={log.pending}
          onChange={(ev) => change({ minutes: ev.target.value })}
        />
        <Checkbox
          aria-label="Cardio erledigt"
          checked={typed.done}
          disabled={log.pending}
          onCheckedChange={(done) => change({ done })}
        />
      </div>
      {wrong && <Alert color="danger" variant="soft" title={wrong} />}
      {typed.done && (
        <>
          <SessionRpeAsk
            value={typed.rpe}
            onChange={(rpe) => change({ rpe })}
          />
          {twice ? (
            <>
              <Alert
                color="warning"
                variant="soft"
                title="Diese Einheit ist für heute schon eingetragen. Noch einmal zusätzlich speichern?"
              />
              <Button
                color={main ? "primary" : "secondary"}
                variant={main ? "solid" : "soft"}
                block
                disabled={!armed}
                onClick={finish}
              >
                Nicht noch einmal speichern
              </Button>
              <Button
                color="secondary"
                variant="ghost"
                block
                disabled={!armed}
                loading={log.pending}
                onClick={() => void save(true)}
              >
                Zusätzlich speichern
              </Button>
            </>
          ) : (
            <>
              <WriteAlert
                error={
                  log.error && {
                    ...log.error,
                    message: cardMessage(log.error.message),
                  }
                }
              />
              <Button
                color={main ? "primary" : "secondary"}
                variant={main ? "solid" : "soft"}
                block
                loading={log.pending}
                onClick={() => void save()}
              >
                Cardio speichern
              </Button>
            </>
          )}
        </>
      )}
    </section>
  );
}
