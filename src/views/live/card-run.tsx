/**
 * The chat cards of `show_arnold_run`: today, result, week, stats and setup.
 * Each reads the run tools itself; every number on a card is Arnold's.
 */
import { Alert } from "@openai/apps-sdk-ui/components/Alert";
import { Badge } from "@openai/apps-sdk-ui/components/Badge";
import { Button } from "@openai/apps-sdk-ui/components/Button";
import { Input } from "@openai/apps-sdk-ui/components/Input";
import { useState } from "react";
import { DataLLM } from "skybridge/web";
import { cardRefusal } from "../../shared/card-words.js";
import type { RunCard } from "../../shared/run-card-contract.js";
import {
  RunAnalysisResponseSchema,
  RunProfileResponseSchema,
  RunWeekResponseSchema,
  RunWriteResponseSchema,
  ScheduleRunWeekResponseSchema,
  type RunProfileResponse,
  type RunWriteResponse,
  type ScheduleRunWeekResult,
} from "../../shared/run-contract.js";
import {
  ArnoldCallError,
  localDate,
  newRequestId,
  useArnoldTool,
} from "../arnold-client.js";
import {
  ENVIRONMENT_LABEL,
  lastCompletedRun,
  minutesText,
  missingText,
  cancelInput,
  experienceAnswer,
  moveInput,
  openItems,
  planRunToday,
  previewModel,
  RUN_GOALS,
  runDraft,
  runProfileInput,
  runResultModel,
  runStatsModel,
  runTodayModel,
  savedLength,
  shortenInput,
  shorterText,
  upcomingRun,
  weekDays,
  thisWeekOf,
  weekHeading,
  type RunDraft,
  type RunTodayModel,
} from "../model/run.js";
import { STALE_CODES } from "../model/plan-change.js";
import { RunRoutineFolds } from "../onboarding/run-routine.js";
import {
  Actions,
  Box,
  Card,
  Choice,
  deviceZone,
  Loading,
  LoadError,
  Note,
  Rows,
  useArmed,
  useCardWrite,
  useLoad,
  WriteAlert,
  type WriteFailure,
} from "./card-kit.js";

type Open = (card: RunCard, workoutId?: string) => void;
type CardProps = { onBack: () => void; onOpen: Open };

export function RunCards({
  card,
  workoutId,
  onBack,
}: {
  card: RunCard;
  workoutId: string | null;
  onBack: () => void;
}) {
  const [shown, setShown] = useState({ card, workoutId });
  const onOpen: Open = (next, id) =>
    setShown({ card: next, workoutId: id ?? null });
  const props = { onBack, onOpen };
  switch (shown.card) {
    case "run_today":
      return <Today {...props} />;
    case "run_result":
      return (
        <Result key={shown.workoutId} {...props} workoutId={shown.workoutId} />
      );
    case "run_week":
      return <Week {...props} />;
    case "run_stats":
      return <Stats {...props} />;
    case "run_setup":
      return <Setup {...props} />;
  }
}

const Other = ({ label, onClick }: { label: string; onClick: () => void }) => (
  <Button color="secondary" variant="soft" size="lg" block onClick={onClick}>
    {label}
  </Button>
);

/** What the last write did; it outlives the reload that shows the new run. */
type Notice = {
  color: "success" | "warning";
  title: string;
  description?: string;
};

const NoticeAlert = ({ notice }: { notice: Notice | null }) =>
  notice && <Alert variant="soft" {...notice} />;

/** The run step by step, as Arnold words it. */
const Steps = ({ steps }: { steps: string[] }) =>
  steps.length > 0 && (
    <Box>
      <h3 className="heading-xs m-0">So läufst du</h3>
      <ol aria-label="Ablauf" className="m-0 flex list-none flex-col p-0">
        {steps.map((step, i) => (
          <li
            key={i}
            className="border-b border-subtle py-2 first:pt-0 last:border-b-0 last:pb-0"
          >
            {step}
          </li>
        ))}
      </ol>
    </Box>
  );

const stepsNote = (steps: string[]) =>
  steps.length ? ` Ablauf: ${steps.join("; ")}.` : "";

function Today({ onBack, onOpen }: CardProps) {
  const week = useArnoldTool("get_run_week", RunWeekResponseSchema);
  const analysis = useArnoldTool("get_run_analysis", RunAnalysisResponseSchema);
  const load = useLoad(async () => {
    const timezone = deviceZone();
    const w = await week.call({ timezone });
    const run = upcomingRun(w);
    // A run the plan holds today comes before a stored one of a later day.
    const open = run?.date === w.today ? null : planRunToday(w);
    if (open || !run?.workout_id) return { model: null, today: w.today, open };
    const a = await analysis.call({
      view: "run",
      workout_id: run.workout_id,
      timezone,
    });
    return {
      model: runTodayModel(a, w, run.level, run.changed),
      today: w.today,
      open: null,
    };
  });
  // Survives the reload after a write, which remounts the run below.
  const [notice, setNotice] = useState<Notice | null>(null);
  const title = "Heutiger Lauf";
  if (load.failed)
    return (
      <LoadError
        title={title}
        onBack={onBack}
        onRetry={() => void load.reload()}
      />
    );
  if (!load.data) return <Loading title={title} onBack={onBack} />;
  const m = load.data.model;
  const open = load.data.open;
  if (open)
    return (
      <DataLLM
        content={`Laufkarte: Heute steht „${open.name}“ an (${open.detail}), noch nicht eingetragen und nicht gespeichert.${stepsNote(open.steps)}`}
      >
        <Card title={open.name} subtitle="Heute" onBack={onBack}>
          <NoticeAlert notice={notice} />
          <Note>{open.detail}</Note>
          <Steps steps={open.steps} />
          <Note>Dieser Lauf ist noch nicht eingetragen.</Note>
          <Other label="Woche ansehen" onClick={() => onOpen("run_week")} />
        </Card>
      </DataLLM>
    );
  if (!m)
    return (
      <DataLLM content="Laufkarte: Heute ist kein Lauf geplant.">
        <Card title="Heute ist kein Lauf geplant" onBack={onBack}>
          <NoticeAlert notice={notice} />
          <Note>Plane einen Lauf im Chat oder deine Laufwoche hier.</Note>
          <Other label="Woche ansehen" onClick={() => onOpen("run_week")} />
        </Card>
      </DataLLM>
    );
  return (
    <TodayRun
      key={`${m.workoutId}-${m.rowRevision}`}
      model={m}
      today={load.data.today}
      onBack={onBack}
      onOpen={onOpen}
      reload={load.reload}
      notice={notice}
      setNotice={setNotice}
    />
  );
}

function TodayRun({
  model: m,
  today,
  onBack,
  onOpen,
  reload,
  notice,
  setNotice,
}: CardProps & {
  model: RunTodayModel;
  today: string;
  reload: () => Promise<void>;
  notice: Notice | null;
  setNotice: (notice: Notice | null) => void;
}) {
  const write = useCardWrite("update_planned_run", RunWriteResponseSchema);
  const cancel = useCardWrite("cancel_planned_run", RunWriteResponseSchema);
  const [mode, setMode] = useState<"shorter" | "move" | "cancel" | null>(null);
  const armed = useArmed(mode === "cancel");
  /** The wish sent for the chosen length. */
  const [ask, setAsk] = useState<number | null>(null);
  const chosen = m.shorter?.lengths.find((l) => l.ask === ask);
  const [day, setDay] = useState("");
  const close = () => {
    write.clear();
    cancel.clear();
    setMode(null);
  };
  const show = (next: "shorter" | "move" | "cancel") => {
    close();
    setNotice(null);
    setAsk(null);
    setDay(m.date > localDate() ? m.date : "");
    setMode(next);
  };
  /** The run changed since the card opened: show it as it is now. */
  const onFail = (failure: WriteFailure) => {
    if (!STALE_CODES.includes(failure.code)) return;
    close();
    setNotice({
      color: "warning",
      title: "Der Lauf wurde inzwischen geändert.",
      description: "Hier ist der aktuelle Stand; gespeichert ist noch nichts.",
    });
    void reload();
  };
  const finish = async (
    tool: typeof write,
    key: unknown,
    input: (id: string) => Record<string, unknown>,
    done: (answer: RunWriteResponse) => Omit<Notice, "color">,
  ) => {
    const answer = await tool.send(key, input, onFail);
    if (!answer?.ok) return;
    setNotice({ color: "success", ...done(answer) });
    setMode(null);
    await reload();
  };
  return (
    <DataLLM
      content={`Laufkarte: ${m.heading} „${m.title}“ (${m.subtitle}), Status ${m.status}, workout_id ${m.workoutId}.${stepsNote(m.steps)}`}
    >
      <Card
        title={m.title}
        subtitle={`${m.heading} · ${m.subtitle}`}
        status={m.status}
        onBack={onBack}
      >
        <Box>
          <Rows label="Vorgabe" items={m.rows} />
          {m.hints.map((h) => (
            <Note key={h}>{h}</Note>
          ))}
        </Box>
        <Steps steps={m.steps} />
        {m.routine && (
          <Box>
            <RunRoutineFolds routine={m.routine} />
          </Box>
        )}
        <NoticeAlert notice={notice} />
        {mode === "shorter" && m.shorter && (
          <Box>
            <h3 className="heading-xs m-0">Neue Dauer</h3>
            {m.shorter.lengths.length > 0 && (
              <>
                <Choice
                  label="Neue Dauer"
                  options={m.shorter.lengths.map((l) => ({
                    value: l.ask,
                    label: minutesText(l.minutes),
                  }))}
                  value={ask}
                  onChange={setAsk}
                />
                <Note>
                  Arnold berechnet Abschnitte, Tempi und Pulsbereiche neu.
                </Note>
              </>
            )}
            <Note>{shorterText(m.shorter)}</Note>
            <WriteAlert error={write.error} />
            {m.shorter.lengths.length > 0 ? (
              <Actions
                label="Kürzer speichern"
                loading={write.pending}
                disabled={!chosen}
                onClick={() =>
                  void finish(
                    write,
                    ["shorter", ask],
                    (id) => shortenInput(m, ask!, id),
                    (answer) => savedLength(answer, chosen!.minutes),
                  )
                }
                secondary={{ label: "Abbrechen", onClick: close }}
              />
            ) : (
              <Other label="Abbrechen" onClick={close} />
            )}
            <Note>Reicht die Zeit nicht?</Note>
            <div className="grid auto-cols-fr grid-flow-col gap-2">
              <Other label="Verschieben" onClick={() => show("move")} />
              <Other label="Absagen" onClick={() => show("cancel")} />
            </div>
          </Box>
        )}
        {mode === "cancel" && (
          <Box>
            <h3 className="heading-xs m-0">Lauf wirklich absagen?</h3>
            <Note>Der Lauf fällt aus. Dein Plan bleibt, wie er ist.</Note>
            <WriteAlert error={cancel.error} />
            <Actions
              label="Ja, absagen"
              loading={cancel.pending}
              disabled={!armed}
              onClick={() =>
                void finish(
                  cancel,
                  "cancel",
                  (id) => cancelInput(m, id),
                  () => ({ title: "Der Lauf ist abgesagt." }),
                )
              }
              secondary={{ label: "Abbrechen", onClick: close }}
            />
          </Box>
        )}
        {mode === "move" && (
          <Box>
            <h3 className="heading-xs m-0">Neuer Tag</h3>
            <Input
              type="date"
              aria-label="Neuer Tag"
              min={today}
              value={day}
              onChange={(e) => setDay(e.target.value)}
            />
            <WriteAlert error={write.error} />
            <Actions
              label="Verschieben"
              loading={write.pending}
              disabled={!day || day === m.date}
              onClick={() =>
                void finish(
                  write,
                  ["move", day],
                  (id) => moveInput(m, day, deviceZone(), id),
                  () => ({ title: "Verschoben und gespeichert." }),
                )
              }
              secondary={{ label: "Abbrechen", onClick: close }}
            />
          </Box>
        )}
        {!mode && m.canChange && (
          <>
            <div className="grid auto-cols-fr grid-flow-col gap-2">
              <Button
                color="secondary"
                variant="soft"
                size="lg"
                block
                disabled={!m.shorter}
                onClick={() => show("shorter")}
              >
                Kürzer
              </Button>
              <Button
                color="secondary"
                variant="soft"
                size="lg"
                block
                onClick={() => show("move")}
              >
                Verschieben
              </Button>
            </div>
            {m.plannedMinutes === null && (
              <Note>
                Die geplante Dauer ist nicht bekannt, darum geht Kürzen noch
                nicht.
              </Note>
            )}
          </>
        )}
        {m.completed && (
          <Other
            label="Ergebnis ansehen"
            onClick={() => onOpen("run_result", m.workoutId)}
          />
        )}
        <Other label="Woche ansehen" onClick={() => onOpen("run_week")} />
      </Card>
    </DataLLM>
  );
}

function Result({
  workoutId,
  onBack,
  onOpen,
}: CardProps & { workoutId: string | null }) {
  const week = useArnoldTool("get_run_week", RunWeekResponseSchema);
  const analysis = useArnoldTool("get_run_analysis", RunAnalysisResponseSchema);
  const load = useLoad(async () => {
    const timezone = deviceZone();
    const id = workoutId ?? lastCompletedRun(await week.call({ timezone }));
    if (!id) return { model: null };
    return {
      model: runResultModel(
        await analysis.call({ view: "run", workout_id: id, timezone }),
      ),
    };
  });
  const title = "Lauf-Ergebnis";
  if (load.failed)
    return (
      <LoadError
        title={title}
        onBack={onBack}
        onRetry={() => void load.reload()}
      />
    );
  if (!load.data) return <Loading title={title} onBack={onBack} />;
  const m = load.data.model;
  if (!m)
    return (
      <DataLLM content="Laufkarte: Diese Woche ist noch kein Lauf gelaufen.">
        <Card title="Noch kein Lauf gelaufen" onBack={onBack}>
          <Note>
            Sobald ein Lauf gespeichert ist, erscheint hier sein Ergebnis.
          </Note>
          <Other label="Verlauf ansehen" onClick={() => onOpen("run_stats")} />
          <Other label="Woche ansehen" onClick={() => onOpen("run_week")} />
        </Card>
      </DataLLM>
    );
  const block = (heading: string, rows: typeof m.rows) =>
    rows.length > 0 && (
      <Box>
        <h3 className="heading-xs m-0">{heading}</h3>
        <Rows label={heading} items={rows} />
      </Box>
    );
  return (
    <DataLLM
      content={`Laufkarte: Ergebnis „${m.title}“ (${m.subtitle}), ${m.completed ? "gelaufen" : "noch nicht gelaufen"}. Die Karte zeigt die Werte bereits.`}
    >
      <Card
        title={m.title}
        subtitle={m.subtitle}
        status={m.completed ? "Gelaufen" : "Nicht gelaufen"}
        onBack={onBack}
      >
        {!m.completed && (
          <Note>
            Dieser Lauf ist noch nicht gelaufen. Es gibt keine Kennzahlen.
          </Note>
        )}
        {block("Ergebnis", m.rows)}
        {m.hint && <Note>{m.hint}</Note>}
        {block("Zeit in den Pulszonen", m.zones)}
        {m.zonesNote && <Note>{m.zonesNote}</Note>}
        {block("Bestzeiten in diesem Lauf", m.bests)}
        {block("Kilometerzeiten", m.kilometres)}
        <Other label="Verlauf ansehen" onClick={() => onOpen("run_stats")} />
        <Other label="Woche ansehen" onClick={() => onOpen("run_week")} />
      </Card>
    </DataLLM>
  );
}

type Item = ReturnType<typeof weekDays>[number]["items"][number];

function Unit({
  item: i,
  onResult,
}: {
  item: Item;
  onResult: (workoutId: string) => void;
}) {
  return (
    <div className="flex items-start justify-between gap-3">
      <span className="flex min-w-0 flex-col">
        <span className="font-medium">{i.name}</span>
        {i.detail && <span className="text-sm text-secondary">{i.detail}</span>}
      </span>
      <span className="flex shrink-0 flex-col items-end gap-1">
        <Badge
          color={i.done ? "success" : "secondary"}
          variant="soft"
          size="sm"
          pill
        >
          {i.status}
        </Badge>
        {i.resultId && (
          <Button
            color="secondary"
            variant="ghost"
            size="sm"
            onClick={() => onResult(i.resultId!)}
          >
            Ergebnis
          </Button>
        )}
      </span>
    </div>
  );
}

function Days({
  days,
  open,
  onResult,
}: {
  days: ReturnType<typeof weekDays>;
  open: Item[];
  onResult: (workoutId: string) => void;
}) {
  return (
    <Box>
      <ul aria-label="Tage" className="m-0 flex list-none flex-col p-0">
        {days.map((d) => (
          <li
            key={d.date}
            className="flex flex-col gap-1 border-b border-subtle py-2 first:pt-0 last:border-b-0 last:pb-0"
          >
            <span className="text-sm text-secondary">
              {d.name}, {d.day}
              {d.today ? " · heute" : ""}
            </span>
            {d.items.length === 0 && <span>{d.empty}</span>}
            {d.items.map((i) => (
              <Unit key={i.key} item={i} onResult={onResult} />
            ))}
          </li>
        ))}
      </ul>
      {open.length > 0 && (
        <div className="flex flex-col gap-1 border-t border-subtle pt-2">
          <h3 className="text-sm font-normal text-secondary m-0">
            Ohne festen Tag
          </h3>
          {open.map((i) => (
            <Unit key={i.key} item={i} onResult={onResult} />
          ))}
        </div>
      )}
    </Box>
  );
}

/**
 * The week and Arnold's proposal for the next days. The proposal is shown
 * first and saves nothing; "Woche bestätigen" sends the hash of exactly that
 * preview, with one request id per preview.
 */
function Week({ onBack, onOpen }: CardProps) {
  const week = useArnoldTool("get_run_week", RunWeekResponseSchema);
  const schedule = useArnoldTool(
    "schedule_run_week",
    ScheduleRunWeekResponseSchema,
  );
  const load = useLoad(() => week.call({ timezone: deviceZone() }));
  const [preview, setPreview] = useState<{
    result: ScheduleRunWeekResult;
    requestId: string;
  } | null>(null);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<{
    color: "info" | "danger" | "success";
    text: string;
  } | null>(null);
  const failed = (e: unknown) =>
    e instanceof ArnoldCallError
      ? cardRefusal(e.message)
      : "Das hat gerade nicht geklappt. Versuche es noch einmal.";

  const requestPreview = async (note?: string) => {
    setBusy(true);
    setMessage(null);
    try {
      const out = await schedule.call({ timezone: deviceZone() });
      if (!out.result) throw new Error();
      setPreview({ result: out.result, requestId: newRequestId() });
      if (note) setMessage({ color: "info", text: note });
    } catch (e) {
      setPreview(null);
      setMessage({ color: "danger", text: failed(e) });
    } finally {
      setBusy(false);
    }
  };

  const confirm = async () => {
    if (!preview) return;
    setBusy(true);
    setMessage(null);
    try {
      await schedule.call({
        timezone: deviceZone(),
        confirm: true,
        request_id: preview.requestId,
        preview_hash: preview.result.preview_hash,
      });
      setPreview(null);
      setMessage({
        color: "success",
        text: "Gespeichert. Die Woche ist geplant.",
      });
      await load.reload();
    } catch (e) {
      const error = e as { code?: string; retryable?: boolean };
      if (error.code === "CONFIRMATION_REQUIRED") {
        // The week changed since the preview: show the new one, nothing saved.
        await requestPreview(
          "Die Woche hat sich geändert. Hier ist die neue Vorschau; gespeichert ist noch nichts.",
        );
        return;
      }
      // Unclear outcome: the preview keeps its request id, so trying again
      // never saves twice. A definite refusal starts a new preview.
      if (error.code && !error.retryable) setPreview(null);
      setMessage({ color: "danger", text: failed(e) });
    } finally {
      setBusy(false);
    }
  };

  const title = "Trainingswoche";
  if (load.failed)
    return (
      <LoadError
        title={title}
        onBack={onBack}
        onRetry={() => void load.reload()}
      />
    );
  if (!load.data) return <Loading title={title} onBack={onBack} />;
  const head = weekHeading(load.data);
  const next = preview
    ? previewModel(preview.result, load.data.sessions)
    : null;
  const thisWeek = thisWeekOf(load.data);
  return (
    <DataLLM
      content={
        next
          ? `Laufkarte: Vorschau ${next.title}, noch nicht gespeichert. Nur der Klick des Nutzers speichert sie.`
          : `Laufkarte: Woche ${head.title}. ${head.subtitle}.`
      }
    >
      <Card
        title={next ? "Vorschau" : title}
        subtitle={next ? `${next.title} · ${next.subtitle}` : head.title}
        onBack={onBack}
      >
        {!next && <Note>{head.subtitle}</Note>}
        {!next && head.missed && <Note>{head.missed}</Note>}
        <Days
          days={
            next
              ? next.days
              : weekDays(
                  load.data.days,
                  load.data.open_units,
                  load.data.today,
                  load.data.sessions,
                  thisWeek,
                )
          }
          open={next ? next.open : openItems(load.data.open_units, thisWeek)}
          onResult={(id) => onOpen("run_result", id)}
        />
        {(next ? next.notes : head.notes).map((n) => (
          <Note key={n}>{n}</Note>
        ))}
        {next && next.violations.length > 0 && (
          <Alert
            color="warning"
            variant="soft"
            title={next.violations.join(" ")}
          />
        )}
        {message && !(next?.notes ?? head.notes).includes(message.text) && (
          <Alert color={message.color} variant="soft" title={message.text} />
        )}
        {next ? (
          <Actions
            label="Woche bestätigen"
            loading={busy}
            onClick={() => void confirm()}
            secondary={{
              label: "Verwerfen",
              onClick: () => {
                setPreview(null);
                setMessage(null);
              },
            }}
          />
        ) : (
          <>
            <Actions
              label="Nächste Woche planen"
              loading={busy}
              onClick={() => void requestPreview()}
            />
            <Other label="Heutiger Lauf" onClick={() => onOpen("run_today")} />
          </>
        )}
      </Card>
    </DataLLM>
  );
}

function Stats({ onBack, onOpen }: CardProps) {
  const analysis = useArnoldTool("get_run_analysis", RunAnalysisResponseSchema);
  const load = useLoad(async () =>
    runStatsModel(
      await analysis.call({ view: "four_weeks", timezone: deviceZone() }),
    ),
  );
  const title = "Laufverlauf";
  if (load.failed)
    return (
      <LoadError
        title={title}
        onBack={onBack}
        onRetry={() => void load.reload()}
      />
    );
  const m = load.data;
  if (!m) return <Loading title={title} onBack={onBack} />;
  return (
    <DataLLM content={`Laufkarte: Verlauf der letzten Wochen. ${m.until}.`}>
      <Card title={title} subtitle={m.until} onBack={onBack}>
        <Box>
          <Rows label="Belastung" items={[m.ratio]} />
          <Note>Das Verhältnis ist eine Orientierung, keine Diagnose.</Note>
        </Box>
        {m.weeks.length === 0 && <Note>Noch kein Verlauf gespeichert.</Note>}
        {m.weeks.map((w) => (
          <Box key={w.key}>
            <h3 className="heading-xs m-0">{w.title}</h3>
            {w.rows.length ? (
              <Rows label={w.title} items={w.rows} />
            ) : (
              <Note>Keine Läufe gelaufen.</Note>
            )}
            <Note>{w.strength}</Note>
          </Box>
        ))}
        {m.notes.map((n) => (
          <Note key={n}>{n}</Note>
        ))}
        <Other label="Woche ansehen" onClick={() => onOpen("run_week")} />
      </Card>
    </DataLLM>
  );
}

function Setup({ onBack, onOpen }: CardProps) {
  const read = useArnoldTool("get_run_profile", RunProfileResponseSchema);
  const load = useLoad(() => read.call({ timezone: deviceZone() }));
  const [saved, setSaved] = useState(false);
  const [stale, setStale] = useState(false);
  const title = "Laufprofil";
  if (load.failed)
    return (
      <LoadError
        title={title}
        onBack={onBack}
        onRetry={() => void load.reload()}
      />
    );
  if (!load.data) return <Loading title={title} onBack={onBack} />;
  return (
    <ProfileForm
      key={load.data.profile?.row_revision ?? "new"}
      data={load.data}
      saved={saved}
      setSaved={setSaved}
      stale={stale}
      setStale={setStale}
      onBack={onBack}
      onOpen={onOpen}
      reload={load.reload}
    />
  );
}

function ProfileForm({
  data,
  saved,
  setSaved,
  stale,
  setStale,
  onBack,
  onOpen,
  reload,
}: CardProps & {
  data: RunProfileResponse;
  saved: boolean;
  setSaved: (saved: boolean) => void;
  stale: boolean;
  setStale: (stale: boolean) => void;
  reload: () => Promise<void>;
}) {
  const [draft, setDraft] = useState<RunDraft>(() => runDraft(data.profile));
  const write = useCardWrite("update_run_profile", RunWriteResponseSchema);
  const set = (patch: Partial<RunDraft>) => {
    setSaved(false);
    setStale(false);
    setDraft((d) => ({ ...d, ...patch }));
  };
  const built = runProfileInput(data.profile, draft);
  const missing = missingText(data.missing);
  const answer = experienceAnswer(data);
  return (
    <DataLLM
      content={`Laufkarte: Laufprofil ${data.profile ? "vorhanden" : "noch nicht eingerichtet"}.`}
    >
      <Card
        title={data.profile ? "Dein Laufprofil" : "Laufen einrichten"}
        subtitle="Tempi und Zonen berechnet Arnold selbst."
        onBack={onBack}
      >
        <Box>
          <h3 className="heading-xs m-0">Ziel</h3>
          <Choice
            label="Ziel"
            options={RUN_GOALS}
            value={draft.goal}
            onChange={(goal) => set({ goal })}
          />
          <h3 className="heading-xs m-0">Läufe pro Woche</h3>
          <Choice
            label="Läufe pro Woche"
            options={[1, 2, 3, 4, 5, 6, 7].map((v) => ({
              value: v,
              label: String(v),
            }))}
            value={draft.perWeek}
            onChange={(perWeek) => set({ perWeek })}
          />
          <h3 className="heading-xs m-0">Wo läufst du meistens?</h3>
          <Choice
            label="Wo läufst du meistens?"
            options={(["outdoor", "treadmill", "track"] as const).map((v) => ({
              value: v,
              label: ENVIRONMENT_LABEL[v],
            }))}
            value={draft.environment}
            onChange={(environment) => set({ environment })}
          />
          <Input
            aria-label="Wie lange läufst du schon (Monate, optional)"
            placeholder="Seit wie vielen Monaten? (optional)"
            inputMode="numeric"
            value={draft.months}
            onChange={(e) => set({ months: e.target.value })}
          />
          {answer && !draft.months && (
            <span className="text-sm text-secondary">
              Deine Angabe: du läufst {answer}.
            </span>
          )}
          <span className="text-sm text-secondary">
            Wettkampftag (optional)
          </span>
          <Input
            type="date"
            aria-label="Wettkampftag (optional)"
            value={draft.raceDate}
            onChange={(e) => set({ raceDate: e.target.value })}
          />
        </Box>
        {missing && <Note>{missing}</Note>}
        {!built.ok && built.hint && (
          <Alert color="warning" variant="soft" title={built.hint} />
        )}
        <WriteAlert error={write.error} />
        {stale && (
          <Alert
            color="warning"
            variant="soft"
            title="Dein Laufprofil wurde inzwischen geändert."
            description="Hier ist der aktuelle Stand; gespeichert ist noch nichts."
          />
        )}
        {saved && <Alert color="success" variant="soft" title="Gespeichert." />}
        <Actions
          label="Speichern"
          loading={write.pending}
          disabled={!built.ok}
          onClick={async () => {
            if (!built.ok) return;
            const answer = await write.send(
              built.input,
              (request_id) => ({ ...built.input, request_id }),
              (failure) => {
                if (!STALE_CODES.includes(failure.code)) return;
                write.clear();
                setStale(true);
                void reload();
              },
            );
            if (!answer?.ok) return;
            setSaved(true);
            await reload();
          }}
        />
        <Other label="Woche ansehen" onClick={() => onOpen("run_week")} />
      </Card>
    </DataLLM>
  );
}
