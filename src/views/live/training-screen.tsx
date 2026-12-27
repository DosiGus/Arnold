/**
 * The running strength training: sets with weight, repetitions and tick,
 * changes for today, the end and the summary. What is stored when is decided
 * in model/training-sync.ts; this file shows its state.
 */
import { Alert } from "@openai/apps-sdk-ui/components/Alert";
import { Badge } from "@openai/apps-sdk-ui/components/Badge";
import { Button } from "@openai/apps-sdk-ui/components/Button";
import { Play } from "@openai/apps-sdk-ui/components/Icon";
import { Input } from "@openai/apps-sdk-ui/components/Input";
import {
  useEffect,
  useRef,
  useState,
  useSyncExternalStore,
  type ReactNode,
} from "react";
import type {
  EffortAnswer,
  WorkoutContext,
} from "../../shared/workout-contract.js";
import type { PlanExercise } from "../demo/model.js";
import { ExerciseMotion, MotionButton, motionOf } from "../exercise-motion.js";
import {
  effortRow,
  holdsOf,
  keyOf,
  runningText,
  setDuration,
  setNumberAt,
  summaryOf,
  trainingDayOf,
  type RowIssue,
  type SaveQuestion,
  type SessionExercise,
} from "../model/training.js";
import type { TrainingSync } from "../model/training-sync.js";
import {
  Bar,
  Box,
  ScreenHeader,
  SessionRpeAsk,
  type SetRow,
} from "../onboarding/screens.js";
import { useArmed } from "./card-kit.js";
import { ExercisePicker } from "./exercise-picker.js";
import { TickBox } from "./tick-box.js";

/** The three answers of the effort question, in the order shown. */
const EFFORT_CHOICES: readonly { value: EffortAnswer; label: string }[] = [
  { value: "none", label: "Keine" },
  { value: "some", label: "1–2" },
  { value: "plenty", label: "3 oder mehr" },
];
const SIDE = { left: " links", right: " rechts" } as const;

const openSetsText = (n: number) =>
  `${n === 1 ? "Ein Satz ist" : `${n} Sätze sind`} noch offen. Du kannst trotzdem beenden.`;

export function TrainingScreen({
  training,
  catalog,
  watch,
  notice,
  extra,
  onBack,
}: {
  training: TrainingSync;
  catalog: WorkoutContext["exercises"];
  /** A watch is paired: only then the card speaks of it. */
  watch: boolean;
  notice?: string;
  /** Stands above the buttons at the end (the own cardio of the day). */
  extra?: ReactNode;
  onBack: () => void;
}) {
  const state = useSyncExternalStore(
    training.subscribe,
    training.snapshot,
    training.snapshot,
  );
  const { exercises, rows, phase, ending, closing, pending } = state;
  const [message, setMessage] = useState<string | null>(null);
  const [question, setQuestion] = useState<SaveQuestion | null>(null);
  const [discarding, setDiscarding] = useState(false);
  /** The open search: an exercise's key, or "add". */
  const [picking, setPicking] = useState<string | null>(null);
  const [now, setNow] = useState(() => new Date());
  const armed = useArmed(question);
  const discardArmed = useArmed(discarding);
  const all = Object.values(rows).flat();
  const running = phase === "open" && all.some((r) => r.startedAt && !r.done);
  useEffect(() => {
    if (!running) return;
    const timer = setInterval(() => setNow(new Date()), 1000);
    return () => clearInterval(timer);
  }, [running]);
  // The set with the problem comes into view, ready to be changed.
  const list = useRef<HTMLDivElement>(null);
  const { attention } = state;
  useEffect(() => {
    if (!attention) return;
    const row = list.current?.querySelector<HTMLElement>(
      `[data-row="${attention.id}"]`,
    );
    row?.scrollIntoView({ block: "center" });
    row?.querySelector("input")?.focus({ preventScroll: true });
  }, [attention]);

  const total = all.length;
  const done = all.filter((r) => r.done).length;
  const day = trainingDayOf({ ...training.session, session_id: "", exercises });
  const holds = holdsOf({ exercises });
  /** A change takes an open question and an old message with it. */
  const change = (f: () => void) => {
    setQuestion(null);
    setMessage(null);
    setDiscarding(false);
    f();
  };
  const settle = async (write: () => ReturnType<TrainingSync["finish"]>) => {
    setMessage(null);
    setDiscarding(false);
    const outcome = await write();
    setMessage(typeof outcome === "string" ? outcome : null);
    setQuestion(outcome && typeof outcome !== "string" ? outcome : null);
  };
  const header = (
    <ScreenHeader
      title={training.session.session_name}
      onBack={onBack}
      aside={
        <Badge color="secondary" variant="soft" pill>
          {done} von {total} Sätzen
        </Badge>
      }
    />
  );

  if (phase === "saved") {
    const summary = summaryOf(exercises, rows);
    return (
      <div className="flex flex-col gap-4">
        {header}
        <Box>
          <p role="status" className="m-0 font-medium">
            Training gespeichert.
          </p>
          {state.failure && (
            <Alert color="warning" variant="soft" title={state.failure} />
          )}
          <p className="m-0 text-secondary">{summary.text}</p>
          <ul
            aria-label="Zusammenfassung"
            className="m-0 flex list-none flex-col gap-2 p-0"
          >
            {summary.items.map((i) => (
              <li key={i.key} className="flex flex-col">
                <span>{i.name}</span>
                <span className="text-sm text-secondary tabular-nums">
                  {i.line}
                </span>
              </li>
            ))}
          </ul>
        </Box>
        {extra}
        <Button color="primary" size="lg" block onClick={onBack}>
          Zum Dashboard
        </Button>
      </div>
    );
  }

  if (phase === "closed" || phase === "discarded")
    return (
      <div className="flex flex-col gap-4">
        {header}
        <Alert
          color={state.failure ? "warning" : "info"}
          variant="soft"
          title={
            state.failure ??
            (phase === "discarded"
              ? "Training verworfen."
              : "Dieses Training ist schon beendet.")
          }
        />
        {phase === "closed" && training.loose() > 0 && (
          <Button color="primary" block onClick={() => training.detach()}>
            Als eigenes Training speichern
          </Button>
        )}
        <Button
          color="secondary"
          variant="soft"
          block
          onClick={() => {
            training.abandon();
            onBack();
          }}
        >
          {phase === "closed" && training.loose() > 0
            ? "Nicht speichern"
            : "Zum Dashboard"}
        </Button>
      </div>
    );

  const picker = (key: string, title: string, exercise?: SessionExercise) => {
    const planned = exercise?.original ?? exercise;
    const planVersionId = training.session.plan_version_id;
    return (
      <ExercisePicker
        title={title}
        place={
          planned?.plan_item_id && planVersionId
            ? { planItemId: planned.plan_item_id, planVersionId }
            : null
        }
        catalog={catalog}
        taken={(id) => training.has(id)}
        onClose={() => setPicking(null)}
        onPick={(next) => {
          setPicking(null);
          change(() =>
            exercise ? training.swap(key, next) : training.add(next),
          );
        }}
      />
    );
  };

  return (
    <div ref={list} className="flex flex-col gap-4">
      {header}
      <p className="m-0 text-secondary">
        {day.focus}.{" "}
        {watch
          ? "Auf der Uhr trainierst du ohne Handy, hier erfasst du Sätze von Hand."
          : "Hake jeden Satz ab, den du gemacht hast."}
      </p>
      {notice && <Alert color="info" variant="soft" title={notice} />}
      <Bar value={total ? done / total : 0} />
      {exercises.map((exercise, index) => {
        const key = keyOf(exercise);
        return (
          <Exercise
            key={key}
            exercise={exercise}
            shown={day.exercises[index]!}
            hold={holds[key]}
            rows={rows[key] ?? []}
            now={now}
            training={training}
            disabled={ending}
            change={change}
            onSwap={() => setPicking(key)}
          >
            {picking === key &&
              picker(key, `${exercise.exercise_name} tauschen`, exercise)}
          </Exercise>
        );
      })}
      {picking === "add" ? (
        <Box>{picker("add", "Übung hinzufügen")}</Box>
      ) : (
        <Button
          color="secondary"
          variant="soft"
          block
          disabled={ending}
          onClick={() => setPicking("add")}
        >
          Übung hinzufügen
        </Button>
      )}
      {extra}
      {done > 0 && (
        <Box>
          <SessionRpeAsk
            value={state.rpe}
            onChange={(v) => training.setRpe(v)}
          />
        </Box>
      )}
      {done > 0 && !state.failure && (
        <p role="status" className="m-0 text-center text-sm text-secondary">
          {state.saving
            ? "Wird gespeichert …"
            : training.unsaved()?.sets.length
              ? "Noch nicht alles gespeichert."
              : "Abgehakte Sätze sind gespeichert. In Woche, Rekorden und Fortschritt zählen sie, sobald du das Training beendest."}
        </p>
      )}
      {state.failure && !closing && (
        <>
          <Alert color="danger" variant="soft" title={state.failure} />
          {/* An end is sent again with its own button below. */}
          {!pending && (
            <Button
              color="secondary"
              variant="soft"
              block
              onClick={() => void training.work()}
            >
              Erneut speichern
            </Button>
          )}
        </>
      )}
      {message && message !== state.failure && (
        <Alert color="danger" variant="soft" title={message} />
      )}
      {question ? (
        <>
          <Alert color="warning" variant="soft" title={question.question} />
          {question.choices.map(({ label, kind, run }) => (
            <Button
              key={label}
              color={kind === "primary" ? "primary" : "secondary"}
              variant={
                kind === "primary"
                  ? "solid"
                  : kind === "soft"
                    ? "soft"
                    : "ghost"
              }
              block
              // It stands where "Training beenden" was: no double tap.
              disabled={!armed || state.saving}
              onClick={() => (run ? void settle(run) : setQuestion(null))}
            >
              {label}
            </Button>
          ))}
        </>
      ) : (
        <>
          {done > 0 && done < total && !training.unsaved()?.sets.length && (
            <p className="m-0 text-center text-sm text-secondary">
              {openSetsText(total - done)}
            </p>
          )}
          <Button
            color="primary"
            size="lg"
            block
            disabled={done === 0 || pending === "discard"}
            loading={closing && !discarding}
            onClick={() => void settle(() => training.finish())}
          >
            Training beenden
          </Button>
          {(done > 0 || state.workoutId) && (
            <Button
              color="danger"
              variant={discarding ? "soft" : "ghost"}
              block
              disabled={
                closing || pending === "finish" || (discarding && !discardArmed)
              }
              onClick={() => {
                setMessage(null);
                if (!discarding) return setDiscarding(true);
                void training.discard().then((error) => {
                  setDiscarding(false);
                  if (error) setMessage(error);
                  else onBack();
                });
              }}
            >
              {discarding ? "Wirklich verwerfen?" : "Training verwerfen"}
            </Button>
          )}
        </>
      )}
    </div>
  );
}

function Exercise({
  exercise,
  shown,
  hold,
  rows,
  now,
  training,
  disabled,
  change,
  onSwap,
  children,
}: {
  exercise: SessionExercise;
  shown: PlanExercise;
  /** Target seconds of a hold; null when unknown, undefined: repetitions. */
  hold: number | null | undefined;
  rows: readonly SetRow[];
  now: Date;
  training: TrainingSync;
  disabled: boolean;
  change: (f: () => void) => void;
  onSwap: () => void;
  /** The search, while it is open. */
  children: ReactNode;
}) {
  const key = keyOf(exercise);
  const name = exercise.exercise_name;
  const [motion, setMotion] = useState(false);
  // Without a plan behind it an exercise has no goal to show.
  const goal =
    hold !== undefined
      ? hold === null
        ? "Halteübung"
        : `${shown.sets ?? "?"} × ${hold} s halten`
      : shown.sets === null || shown.reps === "?"
        ? null
        : `Ziel ${shown.sets} × ${shown.reps}`;
  return (
    <Box>
      <div className="flex items-center gap-3">
        {motionOf(exercise.exercise_id) && (
          <MotionButton
            exerciseId={exercise.exercise_id}
            name={name}
            open={motion}
            onToggle={() => setMotion(!motion)}
          />
        )}
        <div className="flex min-w-0 flex-1 flex-wrap items-baseline justify-between gap-x-3">
          <h3 className="heading-xs m-0">{name}</h3>
          <span className="text-sm text-secondary">
            {[goal, shown.effort].filter(Boolean).join(" · ")}
          </span>
        </div>
      </div>
      {motion && (
        <ExerciseMotion exerciseId={exercise.exercise_id} name={name} />
      )}
      {exercise.added && (
        <p className="m-0 text-sm text-secondary">
          {exercise.replaces
            ? `Heute statt ${exercise.replaces}`
            : "Heute zusätzlich"}
        </p>
      )}
      {shown.schemeHint && (
        <p className="m-0 text-sm text-secondary">{shown.schemeHint}</p>
      )}
      {shown.warmup && (
        <p className="m-0 text-sm text-secondary">Aufwärmen: {shown.warmup}</p>
      )}
      <ul className="m-0 flex list-none flex-col gap-2 p-0">
        {rows.map((row, i) => (
          <SetLine
            key={row.id}
            name={`${name} Satz ${setNumberAt(rows, i)}${row.side ? SIDE[row.side] : ""}`}
            number={setNumberAt(rows, i)}
            row={row}
            hold={hold !== undefined}
            bodyweight={!!shown.bodyweight}
            issue={training.issue(exercise, row)}
            now={now}
            training={training}
            disabled={disabled}
            change={change}
          />
        ))}
      </ul>
      <Effort
        name={name}
        rows={rows}
        first={!!shown.effortAfterFirst}
        disabled={disabled}
        onAnswer={(id, effort) => change(() => training.effort(id, effort))}
      />
      {children || (
        <div className="flex flex-wrap gap-2">
          <Button
            color="secondary"
            variant="ghost"
            size="sm"
            aria-label={`Satz hinzufügen: ${name}`}
            disabled={disabled}
            onClick={() => change(() => training.addSet(key))}
          >
            Satz hinzufügen
          </Button>
          {training.canRemoveSet(key) && (
            <Button
              color="secondary"
              variant="ghost"
              size="sm"
              aria-label={`Satz entfernen: ${name}`}
              disabled={disabled}
              onClick={() => change(() => training.removeSet(key))}
            >
              Satz entfernen
            </Button>
          )}
          {rows.some((r) => !r.done) && (
            <Button
              color="secondary"
              variant="ghost"
              size="sm"
              aria-label={`Tauschen: ${name}`}
              disabled={disabled}
              onClick={onSwap}
            >
              Tauschen
            </Button>
          )}
          {training.canRemoveExercise(key) && (
            <Button
              color="secondary"
              variant="ghost"
              size="sm"
              aria-label={`${exercise.original ? "Tausch zurücknehmen" : "Übung entfernen"}: ${name}`}
              disabled={disabled}
              onClick={() => change(() => training.removeExercise(key))}
            >
              {exercise.original ? "Tausch zurücknehmen" : "Übung entfernen"}
            </Button>
          )}
        </div>
      )}
    </Box>
  );
}

function SetLine({
  name,
  number,
  row,
  hold,
  bodyweight,
  issue,
  now,
  training,
  disabled,
  change,
}: {
  name: string;
  number: number;
  row: SetRow;
  hold: boolean;
  bodyweight: boolean;
  issue: RowIssue | null;
  now: Date;
  training: TrainingSync;
  disabled: boolean;
  change: (f: () => void) => void;
}) {
  const id = row.id!;
  const fields = useRef<HTMLDivElement>(null);
  const armed = useArmed(issue?.text ?? null);
  const invalid = issue !== null;
  const duration = setDuration(row);
  const edit = (values: Parameters<TrainingSync["edit"]>[1]) =>
    change(() => training.edit(id, values));
  return (
    <li
      data-row={id}
      className={
        invalid
          ? "flex flex-col gap-2 rounded-xl border border-danger-outline p-2"
          : "flex flex-col gap-2"
      }
    >
      {/* Three digits and a comma must fit at 320 px: a cut-off "105" reads as
          "10". The weight gets the larger share, and there the running time
          moves to a line of its own. */}
      <div
        ref={fields}
        className="flex items-center gap-2 max-[360px]:flex-wrap max-[360px]:gap-1.5"
      >
        <span className="flex w-12 shrink-0 flex-col text-sm text-secondary">
          Satz {number}
          {row.side && <span className="text-xs">{SIDE[row.side].trim()}</span>}
        </span>
        {hold ? (
          <div className="min-w-0 flex-[3]">
            <Input
              aria-label={`${name} Sekunden`}
              inputMode="numeric"
              value={row.seconds ?? ""}
              disabled={disabled}
              invalid={invalid}
              gutterSize="2xs"
              endAdornment="s"
              onChange={(e) => edit({ seconds: e.target.value })}
            />
          </div>
        ) : bodyweight ? (
          <span className="shrink-0 text-sm text-secondary max-[360px]:text-xs">
            Körpergewicht
          </span>
        ) : (
          <div className="min-w-0 flex-[3]">
            <Input
              aria-label={`${name} Gewicht`}
              inputMode="decimal"
              value={row.kg}
              disabled={disabled}
              invalid={invalid}
              gutterSize="2xs"
              endAdornment="kg"
              placeholder="offen"
              onChange={(e) => edit({ kg: e.target.value })}
            />
          </div>
        )}
        {!hold && (
          <div className="min-w-0 flex-[2]">
            <Input
              aria-label={`${name} Wiederholungen`}
              inputMode="numeric"
              value={row.reps}
              disabled={disabled}
              invalid={invalid}
              gutterSize="2xs"
              endAdornment="×"
              onChange={(e) => edit({ reps: e.target.value })}
            />
          </div>
        )}
        {/* Voluntary: without a start the beginning stays empty. */}
        {!row.done && !row.startedAt && (
          <Button
            color="secondary"
            variant="ghost"
            size="sm"
            uniform
            aria-label={`${name} starten`}
            title="Satz starten"
            disabled={disabled}
            onClick={() => change(() => training.start(id))}
          >
            <Play className="size-4" />
          </Button>
        )}
        {runningText(row, now) && (
          <span className="shrink-0 text-sm font-medium whitespace-nowrap text-info max-[360px]:order-last max-[360px]:w-full max-[360px]:text-right">
            {runningText(row, now)}
          </span>
        )}
        {duration && (
          <span
            className="shrink-0 text-sm text-secondary max-[360px]:order-last max-[360px]:w-full max-[360px]:text-right"
            aria-label={`Satzdauer ${duration}`}
          >
            {duration}
          </span>
        )}
        {/* On narrow phones it grows into the margin, not into the fields. */}
        <TickBox
          className="max-[360px]:-mr-1.5"
          aria-label={`Satz erledigt: ${name}`}
          checked={row.done}
          disabled={disabled}
          onCheckedChange={(v) => change(() => training.tick(id, v))}
        />
      </div>
      {issue && (
        <p role="alert" className="m-0 text-sm text-danger">
          {issue.text}
        </p>
      )}
      {issue?.kind === "conflict" && (
        <div className="grid grid-cols-2 gap-2">
          {[false, true].map((mine) => (
            <Button
              key={String(mine)}
              color={mine ? "secondary" : "primary"}
              variant={mine ? "soft" : "solid"}
              size="sm"
              block
              aria-label={`${mine ? issue.yes : issue.keep}: ${name}`}
              disabled={!armed || disabled}
              onClick={() => change(() => training.resolve(id, mine))}
            >
              {mine ? issue.yes : issue.keep}
            </Button>
          ))}
        </div>
      )}
      {issue?.kind === "ask" && (
        <div className="grid grid-cols-2 gap-2">
          <Button
            color="primary"
            size="sm"
            block
            aria-label={`Wert ändern: ${name}`}
            onClick={() => {
              const input = fields.current?.querySelector("input");
              input?.focus();
              input?.select(); // typing replaces the doubtful value
            }}
          >
            Wert ändern
          </Button>
          <Button
            color="secondary"
            variant="soft"
            size="sm"
            block
            aria-label={`${issue.yes}: ${name}`}
            disabled={!armed || disabled}
            onClick={() => change(() => training.confirm(id))}
          >
            {issue.yes}
          </Button>
        </div>
      )}
    </li>
  );
}

/**
 * Asked once per exercise, after its last set is ticked (after the first,
 * when that is the heavy one). Optional: without an answer Arnold steers by
 * repetitions alone.
 */
function Effort({
  name,
  rows,
  first,
  disabled,
  onAnswer,
}: {
  name: string;
  rows: readonly SetRow[];
  first: boolean;
  disabled: boolean;
  onAnswer: (id: string, effort: SetRow["effort"]) => void;
}) {
  const row = rows[effortRow(rows.length, first)];
  if (!row?.done) return null;
  const question = first
    ? "Wie viele wären beim schweren Satz noch gegangen?"
    : "Wie viele wären noch gegangen?";
  return (
    <div
      className="flex flex-col gap-2"
      role="group"
      aria-label={`${name}: ${question}`}
    >
      <span className="text-sm text-secondary">{question}</span>
      <div className="grid auto-cols-fr grid-flow-col gap-2">
        {EFFORT_CHOICES.map(({ value, label }) => {
          const chosen = row.effort === value;
          return (
            <Button
              key={value}
              color={chosen ? "primary" : "secondary"}
              variant={chosen ? "solid" : "soft"}
              size="sm"
              block
              aria-pressed={chosen}
              disabled={disabled}
              onClick={() => onAnswer(row.id!, chosen ? undefined : value)}
            >
              {label}
            </Button>
          );
        })}
      </div>
    </div>
  );
}
