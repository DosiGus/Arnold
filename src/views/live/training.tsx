import { Alert } from "@openai/apps-sdk-ui/components/Alert";
import { Button } from "@openai/apps-sdk-ui/components/Button";
import { Checkbox } from "@openai/apps-sdk-ui/components/Checkbox";
import { Input } from "@openai/apps-sdk-ui/components/Input";
import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import { DataLLM, useSendFollowUpMessage, useViewState } from "skybridge/web";
import { ArnoldWorkoutHistoryViewSchema } from "../../shared/arnold-view.js";
import { PlanContextSchema } from "../../shared/plan-contract.js";
import {
  WorkoutContextSchema,
  WriteResponseSchema,
  type SessionProposal,
  type WorkoutContext,
} from "../../shared/workout-contract.js";
import {
  ArnoldCallError,
  localDate,
  newRequestId,
  useArnoldTool,
} from "../arnold-client.js";
import type { PlanKind } from "../demo/model.js";
import { shortDate } from "../model/dashboard.js";
import {
  cardMessage,
  cardioInput,
  cardioTitle,
  cardioUnitsOf,
  exercisesForWorkout,
  openTrainingOf,
  openWorkoutsOf,
  proposalFor,
  type CardioUnit,
  type SessionExercise,
} from "../model/training.js";
import {
  finishReplacement,
  replacementStep,
  TrainingSync,
  UnsavedSchema,
  type Replacement,
  type TrainingCalls,
  type Unsaved,
} from "../model/training-sync.js";
import { ScreenHeader, SessionRpeAsk } from "../onboarding/screens.js";
import { deviceZone, useArmed } from "./card-kit.js";
import { dataChanged } from "./data-changed.js";
import { draftOf, dropDraft } from "./drafts.js";
import { LiveMobilityScreen } from "./mobility.js";
import { TrainingScreen } from "./training-screen.js";

type OpenWorkout = WorkoutContext["workouts"][number];

type Props = {
  kind: PlanKind;
  sessionId: string | null;
  /** An open training to go on with, tapped on the overview. */
  workoutId?: string | null;
  /** A watch is paired. */
  watch: boolean;
  backup: Backup;
  onBack: () => void;
};

/**
 * The training screen on Arnold's data: strength from `get_next_workout`, morning
 * routine and mobility from `get_mobility_overview`. Runs are recorded by the
 * watch or told in the chat.
 */
export function LiveTrainingScreen(props: Props) {
  const sendFollowUp = useSendFollowUpMessage();
  if (props.kind === "strength") return <LiveStrength {...props} />;
  if (props.kind !== "run")
    return <LiveMobilityScreen kind={props.kind} onBack={props.onBack} />;
  return (
    <div className="flex flex-col gap-4">
      <ScreenHeader title="Lauf" onBack={props.onBack} />
      <p className="m-0 text-secondary">
        Läufe zeichnet deine Uhr auf, oder du erzählst sie im Chat.
      </p>
      <Button
        color="primary"
        block
        onClick={() => void sendFollowUp("Zeig mir meinen heutigen Lauf.")}
      >
        Heutigen Lauf ansehen
      </Button>
    </div>
  );
}

const failureText = (e: unknown) =>
  e instanceof ArnoldCallError
    ? cardMessage(e.message)
    : "Das Training ließ sich nicht speichern.";

type Backup = {
  read: () => Unsaved | null;
  write: (unsaved: Unsaved | null) => void;
  /** A finished training whose predecessor is not taken back yet. */
  readReplacement: () => unknown;
  writeReplacement: (open: Replacement | null) => void;
};

/**
 * Ticks that did not reach Arnold yet, in the host's card state: they survive
 * a reload of the card. Belongs above the screens, so it still hears that
 * they were stored after the user went back.
 */
export function useTrainingBackup(): {
  backup: Backup;
  /** Whether a replacement is open; the host may hand its state over late. */
  replacementOpen: boolean;
} {
  const [state, setState] = useViewState<{
    unsaved_training?: unknown;
    open_replacement?: unknown;
  }>({});
  const latest = useRef({ state, setState });
  latest.current = { state, setState };
  const backup = useMemo<Backup>(() => {
    const write = (
      key: "unsaved_training" | "open_replacement",
      value: Unsaved | Replacement | null,
    ) => {
      const { state: now, setState: set } = latest.current;
      if (JSON.stringify(now?.[key] ?? null) === JSON.stringify(value)) return;
      // At once: the next write may come before the card renders again.
      latest.current = { state: { ...now, [key]: value }, setState: set };
      set((s) => ({ ...s, [key]: value }));
    };
    return {
      read: () =>
        UnsavedSchema.safeParse(latest.current.state?.unsaved_training).data ??
        null,
      write: (unsaved) => write("unsaved_training", unsaved),
      readReplacement: () => latest.current.state?.open_replacement ?? null,
      writeReplacement: (open) => write("open_replacement", open),
    };
  }, []);
  return { backup, replacementOpen: !!state?.open_replacement };
}

/**
 * Catches up on a replacement a reload cut off, as soon as the card opens;
 * without an answer again with the next screen. Returns what the user has to
 * know if it is refused.
 */
export function useOpenReplacement(
  { backup, replacementOpen }: ReturnType<typeof useTrainingBackup>,
  screen: string,
): string | null {
  const { call: read } = useArnoldTool(
    "get_next_workout",
    WorkoutContextSchema,
  );
  const { call: list } = useArnoldTool(
    "get_arnold_workouts",
    ArnoldWorkoutHistoryViewSchema,
  );
  const { call: void_workout } = useArnoldTool(
    "void_workout",
    WriteResponseSchema,
  );
  const [failure, setFailure] = useState<string | null>(null);
  const requestId = useRef<string | null>(null);
  const busy = useRef(false);
  useEffect(() => {
    if (!replacementOpen || busy.current) return;
    const note = backup.readReplacement();
    const next = replacementStep(note, {
      today: localDate(),
      running: !!draftOf<TrainingSync>(RUNNING).value,
    });
    if (next.step === "drop") backup.writeReplacement(null);
    if (next.step !== "go") return;
    const stands = () =>
      JSON.stringify(backup.readReplacement()) === JSON.stringify(note);
    busy.current = true;
    requestId.current ??= newRequestId();
    finishReplacement(
      next.open,
      {
        read,
        stands,
        write: (_tool, args) => void_workout(args),
        completedOn: async (date) =>
          (
            await list({
              from: date,
              to: date,
              workout_statuses: ["completed"],
              limit: 200,
            })
          ).workouts.map((w) => w.workout_id),
      },
      requestId.current,
    )
      .then((result) => {
        requestId.current = null;
        // A newer decision has its own note.
        if (stands()) backup.writeReplacement(null);
        setFailure(result.failure);
        if (result.done) dataChanged();
      })
      // No answer: the note stays in the card state for the next try.
      .catch(() => undefined)
      .finally(() => (busy.current = false));
  }, [backup, replacementOpen, screen, read, list, void_workout]);
  return failure;
}

/** Values only typed so far belong to exactly this version of the session. */
const sameSession = (t: TrainingSync, p: SessionProposal | null) =>
  t.session.plan_version_id === p?.plan_version_id &&
  t.session.session_id === p?.session_id;

/** The training of this card; "back" and in again finds it as it was. */
const RUNNING = "training";

/**
 * Strength training: opens today's session, or goes on with one that is
 * already open. Every tick is stored right away (model/training-sync.ts).
 */
function LiveStrength({
  sessionId,
  workoutId = null,
  watch,
  backup,
  onBack,
}: Props) {
  const sendFollowUp = useSendFollowUpMessage();
  const { call } = useArnoldTool("get_next_workout", WorkoutContextSchema);
  const { call: start_workout } = useArnoldTool(
    "start_workout",
    WriteResponseSchema,
  );
  const { call: log_workout_sets } = useArnoldTool(
    "log_workout_sets",
    WriteResponseSchema,
  );
  const { call: update_set } = useArnoldTool("update_set", WriteResponseSchema);
  const { call: void_set } = useArnoldTool("void_set", WriteResponseSchema);
  const { call: complete_workout } = useArnoldTool(
    "complete_workout",
    WriteResponseSchema,
  );
  const { call: cancel_workout } = useArnoldTool(
    "cancel_workout",
    WriteResponseSchema,
  );
  const { call: void_workout } = useArnoldTool(
    "void_workout",
    WriteResponseSchema,
  );
  const calls = useMemo<TrainingCalls>(() => {
    const tools = {
      start_workout,
      log_workout_sets,
      update_set,
      void_set,
      complete_workout,
      cancel_workout,
      void_workout,
    };
    return { write: (tool, args) => tools[tool](args), read: call };
  }, [
    start_workout,
    log_workout_sets,
    update_set,
    void_set,
    complete_workout,
    cancel_workout,
    void_workout,
    call,
  ]);
  const plan = useArnoldTool("get_plan_editor_context", PlanContextSchema);
  /** Own cardio units of today the plan answer carries; none: nothing shown. */
  const [cardio, setCardio] = useState<CardioUnit[]>([]);
  const { call: readPlan } = plan;
  useEffect(() => {
    // Optional: a plan answer without cardio, or without answer, shows none.
    readPlan()
      .then((c) =>
        setCardio(cardioUnitsOf(c, ((new Date().getDay() + 6) % 7) + 1)),
      )
      .catch(() => setCardio([]));
  }, [readPlan]);
  const [context, setContext] = useState<WorkoutContext | null>(null);
  const [failed, setFailed] = useState(false);
  const [training, setTraining] = useState<TrainingSync | null>(null);
  const [notice, setNotice] = useState<string | undefined>();
  /** The open training the user has to decide about. */
  const [asking, setAsking] = useState<OpenWorkout | null>(null);
  /** Its discarding, kept so that a second try is the same write. */
  const discarding = useRef<TrainingSync | null>(null);
  const [discardLost, setDiscardLost] = useState(false);
  /** Discarding an open training takes a second tap. */
  const [confirmDiscard, setConfirmDiscard] = useState(false);
  const [discardFailed, setDiscardFailed] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const discardArmed = useArmed(confirmDiscard);

  const create = (
    session: TrainingSync["session"],
    exercises: readonly SessionExercise[],
    more: { separate?: boolean; date?: string } = {},
  ) =>
    new TrainingSync({
      session,
      exercises,
      calls,
      requestId: newRequestId,
      today: localDate,
      timezone: deviceZone(),
      ...more,
    });

  const noteReplacement = (t: TrainingSync) => {
    const note = t.replacementNote();
    if (note !== undefined) backup.writeReplacement(note);
  };

  /** Shows a training and keeps it, with everything not stored yet. */
  const show = (next: TrainingSync) => {
    const draft = draftOf<TrainingSync>(RUNNING);
    draft.value = next;
    let phase = next.snapshot().phase;
    next.subscribe(() => {
      if (draftOf<TrainingSync>(RUNNING).value !== next) return;
      backup.write(next.unsaved());
      noteReplacement(next);
      const now = next.snapshot().phase;
      if (now === phase) return;
      phase = now;
      if (now === "saved" || now === "discarded") dropDraft(RUNNING);
      dataChanged();
    });
    backup.write(next.unsaved());
    setAsking(null);
    setTraining(next);
  };

  const resumed = async (c: WorkoutContext, open: OpenWorkout) => {
    const proposal =
      c.proposals.find((p) => p.session_id === open.session_id) ?? null;
    const next = create(
      {
        plan_version_id: open.plan_version_id,
        session_id: open.session_id,
        session_name:
          open.session_name_snapshot ?? proposal?.session_name ?? "Training",
      },
      exercisesForWorkout(proposal, open, c.plan_items),
    );
    await next.open(open.workout_id);
    return next;
  };

  const resume = async (c: WorkoutContext, open: OpenWorkout) => {
    const next = await resumed(c, open);
    const unsaved = backup.read();
    const mine =
      unsaved?.date === open.workout_date_local &&
      unsaved.session === next.session.session_name;
    if (unsaved && mine) next.restore(unsaved, c.exercises);
    setNotice(
      open.workout_date_local === localDate()
        ? undefined
        : `Fortgesetzt: Training vom ${shortDate(open.workout_date_local)}.`,
    );
    show(next);
    if (mine) void next.work();
  };

  const begin = (c: WorkoutContext, separate: boolean) => {
    const unsaved = backup.read();
    if (unsaved) {
      // Ticks of this card that never arrived come first, on their own day.
      const p = c.proposals.find((x) => x.session_name === unsaved.session);
      const next = create(
        {
          plan_version_id: p?.plan_version_id ?? null,
          session_id: p?.session_id ?? null,
          session_name: unsaved.session,
        },
        p?.exercises ?? [],
        { separate, date: unsaved.date },
      );
      next.restore(unsaved, c.exercises);
      setNotice(
        unsaved.date === localDate()
          ? undefined
          : `Training vom ${shortDate(unsaved.date)}.`,
      );
      return show(next);
    }
    const proposal = proposalFor(c, sessionId);
    setAsking(null);
    if (proposal) show(create(proposal, proposal.exercises, { separate }));
  };

  const load = useCallback(async () => {
    setFailed(false);
    try {
      const c = await call();
      setContext(c);
      const today = localDate();
      const kept = draftOf<TrainingSync>(RUNNING).value;
      const state = kept?.snapshot();
      if (
        kept &&
        (workoutId === null || state?.workoutId === workoutId) &&
        ((state?.phase === "closed" && kept.loose() > 0) ||
          (state?.phase === "open" &&
            (state.date ?? today) === today &&
            (state.workoutId ||
              kept.unsaved() ||
              (kept.touched() &&
                sameSession(kept, proposalFor(c, sessionId))))))
      ) {
        // Without an answer the ticks still show, and are sent again.
        if (state?.phase === "open" && state.workoutId)
          await kept.open(state.workoutId).catch(() => undefined);
        setTraining(kept);
        return void kept.work();
      }
      const unsaved = backup.read();
      if (unsaved) {
        // Ticks that never arrived go first: into the training they belong
        // to, else as one of their own. No other training may push them out.
        const home = openWorkoutsOf(c).find(
          (w) =>
            w.workout_date_local === unsaved.date &&
            w.session_name_snapshot === unsaved.session,
        );
        return home ? await resume(c, home) : begin(c, false);
      }
      const open = await openTrainingOf(
        c,
        proposalFor(c, sessionId)?.session_id ?? null,
        today,
        call,
        workoutId,
      );
      if (!open) return begin(c, false);
      if (!open.ask) return await resume(c, open.workout);
      setAsking(open.workout);
    } catch {
      setFailed(true);
    }
    // One look when the screen opens; later answers must not swap the
    // training on screen for the next session.
  }, [call]);
  useEffect(() => {
    void load();
  }, [load]);
  // Leaving: what was typed last goes out, the overview shows the new sets.
  useEffect(
    () => () => {
      training?.leave();
      if (training?.snapshot().workoutId) dataChanged();
    },
    [training],
  );

  const message = (children: React.ReactNode) => (
    <div className="flex flex-col gap-4">
      <ScreenHeader title="Training" onBack={onBack} />
      {children}
    </div>
  );
  if (failed)
    return message(
      <>
        <Alert
          color="danger"
          variant="soft"
          title="Dein Training lässt sich gerade nicht laden."
        />
        <Button
          color="secondary"
          variant="soft"
          block
          onClick={() => void load()}
        >
          Erneut versuchen
        </Button>
      </>,
    );
  if (context && training)
    return (
      <div className="flex flex-col gap-4">
        <RunningText training={training} />
        <TrainingScreen
          training={training}
          catalog={context.exercises}
          watch={watch}
          notice={notice}
          onBack={onBack}
        />
        {cardio.map((unit) => (
          <LiveCardio key={unit.sessionId} unit={unit} />
        ))}
      </div>
    );
  if (context && asking)
    return message(
      <>
        <p className="m-0 text-secondary">
          Du hast ein offenes Training vom{" "}
          {shortDate(asking.workout_date_local)} (
          {asking.session_name_snapshot ?? "Training"}).
        </p>
        <Button
          color="primary"
          block
          disabled={busy || discardLost}
          onClick={() => {
            setBusy(true);
            resume(context, asking)
              .catch(() => setFailed(true))
              .finally(() => setBusy(false));
          }}
        >
          Fortsetzen
        </Button>
        <Button
          color="secondary"
          variant="soft"
          block
          disabled={busy || discardLost}
          onClick={() => begin(context, true)}
        >
          Neues Training
        </Button>
        <Button
          color="danger"
          variant={confirmDiscard ? "soft" : "ghost"}
          block
          loading={busy}
          disabled={confirmDiscard && !discardArmed}
          onClick={() => {
            if (!confirmDiscard) return setConfirmDiscard(true);
            setDiscardFailed(null);
            setBusy(true);
            (discarding.current
              ? Promise.resolve(discarding.current)
              : resumed(context, asking)
            )
              .then((t) => {
                discarding.current = t;
                return t.discard();
              })
              .then((error) => {
                // Without an answer it may be gone already: only another try
                // tells, so the other two ways wait for it.
                setDiscardLost(
                  discarding.current?.snapshot().pending === "discard",
                );
                if (error) return setDiscardFailed(error);
                if (discarding.current) noteReplacement(discarding.current);
                discarding.current = null;
                setAsking(null);
                dataChanged();
                return load();
              })
              .catch(() =>
                setDiscardFailed(
                  "Das Verwerfen kam nicht an. Versuche es noch einmal.",
                ),
              )
              .finally(() => {
                setBusy(false);
                setConfirmDiscard(false);
              });
          }}
        >
          {confirmDiscard ? "Wirklich verwerfen?" : "Offenes verwerfen"}
        </Button>
        {discardFailed && (
          <Alert color="danger" variant="soft" title={discardFailed} />
        )}
      </>,
    );
  if (!context || proposalFor(context, sessionId))
    return message(
      <p className="m-0 text-secondary">Training wird geladen …</p>,
    );
  return message(
    <>
      <p className="m-0 text-secondary">
        Dein Plan hat gerade keine Krafteinheit.
      </p>
      <Button
        color="secondary"
        variant="soft"
        block
        onClick={() => void sendFollowUp("Was steht heute an?")}
      >
        Im Chat fragen
      </Button>
    </>,
  );
}

/** What the chat knows of the card: above all, not to log the sets again. */
function RunningText({ training }: { training: TrainingSync }) {
  const { phase, rows, date } = useSyncExternalStore(
    training.subscribe,
    training.snapshot,
    training.snapshot,
  );
  const all = Object.values(rows).flat();
  const done = all.filter((r) => r.done).length;
  const name = training.session.session_name;
  return (
    <DataLLM
      content={
        phase === "saved"
          ? `Trainingskarte: ${name} beendet, ${done} Sätze gespeichert.`
          : phase === "open"
            ? `Trainingskarte: ${name}${date ? ` vom ${date}` : ""}, ${done} von ${all.length} Sätzen abgehakt. Die Karte speichert jeden abgehakten Satz selbst, nicht noch einmal eintragen.`
            : `Trainingskarte: ${name}, nicht mehr offen.`
      }
    />
  );
}

/**
 * An own cardio unit: the planned minutes, ticked off. The tick asks the
 * optional session question; the unit is then stored as one `log_workout`
 * of kind cardio (Arnold assigns it to the planned unit).
 */
function LiveCardio({ unit }: { unit: CardioUnit }) {
  const log = useArnoldTool("log_workout", WriteResponseSchema);
  const key = `cardio:${localDate()}:${unit.sessionId}`;
  const draft = draftOf<{ done: boolean; minutes: string; rpe: number | null }>(
    key,
  );
  const start = draft.value ?? {
    done: false,
    minutes: String(unit.minutes),
    rpe: null,
  };
  const [done, setDone] = useState(start.done);
  const [minutes, setMinutes] = useState(start.minutes);
  const [rpe, setRpe] = useState<number | null>(start.rpe);
  const [failure, setFailure] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);
  const keep = (next: Partial<typeof start>) => {
    draft.value = { done, minutes, rpe, ...next };
    setFailure(null);
  };
  const save = async (rating: number | null) => {
    const built = cardioInput(unit, minutes, {
      requestId: draft.requestId,
      date: localDate(),
      timezone: Intl.DateTimeFormat().resolvedOptions().timeZone,
      sessionRpe: rating,
    });
    if (!built.ok) return setFailure(built.error);
    try {
      await log.call({
        ...built.input,
        request_id: `${draft.requestId}${rating === null ? "" : "-rated"}`,
      });
      dropDraft(key);
      dataChanged();
      setSaved(true);
    } catch (e) {
      setFailure(failureText(e));
    }
  };
  return (
    <section
      className="flex flex-col gap-3 rounded-2xl border border-subtle bg-surface p-4"
      aria-label={cardioTitle(unit)}
    >
      <div className="flex items-baseline justify-between gap-3">
        <h3 className="heading-xs m-0">{cardioTitle(unit)}</h3>
        <span className="text-sm text-secondary">
          geplant {unit.minutes} min
        </span>
      </div>
      {saved ? (
        <p className="m-0 font-medium">Cardio gespeichert.</p>
      ) : (
        <>
          <div className="flex items-center gap-2">
            <Input
              aria-label={`${cardioTitle(unit)} Minuten`}
              inputMode="numeric"
              value={minutes}
              endAdornment="min"
              onChange={(ev) => {
                setMinutes(ev.target.value);
                keep({ minutes: ev.target.value });
              }}
            />
            <Checkbox
              aria-label="Cardio erledigt"
              checked={done}
              onCheckedChange={(v) => {
                setDone(v);
                keep({ done: v });
              }}
            />
          </div>
          {done && (
            <>
              <SessionRpeAsk
                value={rpe}
                onChange={(v) => {
                  setRpe(v);
                  keep({ rpe: v });
                }}
              />
              {failure && (
                <Alert color="danger" variant="soft" title={failure} />
              )}
              <Button
                color="primary"
                block
                loading={log.pending}
                onClick={() => void save(rpe)}
              >
                Cardio speichern
              </Button>
            </>
          )}
          {!done && failure && (
            <Alert color="danger" variant="soft" title={failure} />
          )}
        </>
      )}
    </section>
  );
}
