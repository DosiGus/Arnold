import { Alert } from "@openai/apps-sdk-ui/components/Alert";
import { Button } from "@openai/apps-sdk-ui/components/Button";
import {
  DotsVertical,
  Flag,
  Plus,
  Sparkles,
} from "@openai/apps-sdk-ui/components/Icon";
import { LoadingDots } from "@openai/apps-sdk-ui/components/Indicator";
import { Input } from "@openai/apps-sdk-ui/components/Input";
import {
  createContext,
  useContext,
  useEffect,
  useRef,
  useState,
  useSyncExternalStore,
  type PointerEvent,
  type ReactNode,
} from "react";
import { ExerciseAlternativesSchema } from "../../shared/exercise-alternatives-contract.js";
import { useArnoldTool } from "../arnold-client.js";
import { ExerciseMotion, MotionButton, motionOf } from "../exercise-motion.js";
import {
  candidatesOf,
  CHOICES_SHOWN,
  newExerciseTargets,
  searchChoices,
  suggestedChoices,
  type Candidate,
  type Choice,
} from "../model/exercise-choice.js";
import {
  doubleTapGuard,
  holdSecondsOf,
  kgNumber,
  loadWheelOf,
  missingLoadsText,
  movedIds,
  type ProposalRow,
  type ProposalSession,
} from "../model/onboarding.js";
import { nextStepOf, type PlanEdit } from "./use-plan-edit.js";
import { Wheel, WheelGroup, WheelUnit } from "./wheel.js";

/** What the proposal card needs from `usePlanEdit`. */
export type ProposalEditor = {
  edit: (edits: PlanEdit[]) => Promise<boolean>;
  pending: boolean;
  error: string | null;
  clearError: () => void;
  /** A way out of the current error that the card can offer itself. */
  recover?: { label: string; run: () => void } | null;
  /** Hints of the server's check that the last change brought. */
  brought?: readonly string[];
};

/**
 * The one open panel of the card: animation, menu, weight, sets and reps,
 * swap list, removal to confirm, or a session's list of exercises to add.
 */
export type OpenPanel = {
  id: string;
  mode: "motion" | "menu" | "load" | "reps" | "swap" | "remove" | "add";
} | null;

const sessionIdOf = (s: ProposalSession) => s.sessionId;

/* --------------------------------------------------------------- weight */

function LoadEditor({
  row,
  onSave,
  onCancel,
}: {
  row: ProposalRow;
  onSave: (kg: number | null) => void;
  onCancel: () => void;
}) {
  const kg = row.load.kind === "bodyweight" ? null : row.load.kg;
  const wheel = loadWheelOf(kg, row.basis);
  const [value, setValue] = useState(wheel.value);
  const perImplement = row.basis === "per_implement";
  return (
    <div className="flex flex-col gap-3 pt-1 pb-3">
      <WheelGroup>
        <Wheel
          label={`Gewicht für ${row.name}`}
          values={wheel.values}
          value={value}
          onChange={setValue}
          format={kgNumber}
          valueText={(v) =>
            `${kgNumber(v)} Kilogramm${perImplement ? " je Hantel" : ""}`
          }
        />
        <WheelUnit>{perImplement ? "kg je Hantel" : "kg"}</WheelUnit>
      </WheelGroup>
      <div className="flex flex-col gap-2">
        <Button color="primary" block onClick={() => onSave(value)}>
          Übernehmen
        </Button>
        <div className="flex flex-col gap-2">
          <Button
            color="secondary"
            variant="soft"
            block
            onClick={() => onSave(null)}
          >
            Offen lassen
          </Button>
          <Button color="secondary" variant="ghost" block onClick={onCancel}>
            Abbrechen
          </Button>
        </div>
      </div>
    </div>
  );
}

/* -------------------------------------------------------- sets and reps */

const SET_VALUES = Array.from({ length: 10 }, (_, i) => i + 1);
const REP_VALUES = Array.from({ length: 30 }, (_, i) => i + 1);

function RepsEditor({
  row,
  onSave,
  onCancel,
}: {
  row: ProposalRow;
  onSave: (v: { sets: number; repMin: number; repMax: number }) => void;
  onCancel: () => void;
}) {
  const [sets, setSets] = useState(row.sets ?? 3);
  const [repMin, setRepMin] = useState(row.repMin ?? 8);
  const [repMax, setRepMax] = useState(row.repMax ?? 12);
  // The range never turns around: raising the low end lifts the high end.
  const low = (v: number) => {
    setRepMin(v);
    if (v > repMax) setRepMax(v);
  };
  const high = (v: number) => {
    setRepMax(v);
    if (v < repMin) setRepMin(v);
  };
  return (
    <div className="flex flex-col gap-3 pt-1 pb-3">
      <WheelGroup>
        <Wheel
          label={`Sätze für ${row.name}`}
          values={SET_VALUES}
          value={sets}
          onChange={setSets}
          valueText={(v) => `${v} Sätze`}
        />
        <WheelUnit>Sätze à</WheelUnit>
        <Wheel
          label={`Wiederholungen von, ${row.name}`}
          values={REP_VALUES}
          value={repMin}
          onChange={low}
          valueText={(v) => `ab ${v} Wiederholungen`}
        />
        <WheelUnit>bis</WheelUnit>
        <Wheel
          label={`Wiederholungen bis, ${row.name}`}
          values={REP_VALUES}
          value={repMax}
          onChange={high}
          valueText={(v) => `bis ${v} Wiederholungen`}
        />
      </WheelGroup>
      <div className="flex flex-col gap-2">
        <Button
          color="primary"
          block
          onClick={() => onSave({ sets, repMin, repMax })}
        >
          Übernehmen
        </Button>
        <Button color="secondary" variant="ghost" block onClick={onCancel}>
          Abbrechen
        </Button>
      </div>
    </div>
  );
}

/** Sets and hold time of a hold exercise. */
function HoldEditor({
  row,
  onSave,
  onCancel,
}: {
  row: ProposalRow;
  onSave: (v: { sets: number; seconds: number }) => void;
  onCancel: () => void;
}) {
  const [sets, setSets] = useState(row.sets ?? 3);
  const [seconds, setSeconds] = useState(row.seconds ?? 30);
  return (
    <div className="flex flex-col gap-3 pt-1 pb-3">
      <WheelGroup>
        <Wheel
          label={`Sätze für ${row.name}`}
          values={SET_VALUES}
          value={sets}
          onChange={setSets}
          valueText={(v) => `${v} Sätze`}
        />
        <WheelUnit>Sätze à</WheelUnit>
        <Wheel
          label={`Sekunden für ${row.name}`}
          values={holdSecondsOf(row.seconds ?? 30)}
          value={seconds}
          onChange={setSeconds}
          valueText={(v) => `${v} Sekunden`}
        />
        <WheelUnit>Sekunden</WheelUnit>
      </WheelGroup>
      <div className="flex flex-col gap-2">
        <Button color="primary" block onClick={() => onSave({ sets, seconds })}>
          Übernehmen
        </Button>
        <Button color="secondary" variant="ghost" block onClick={onCancel}>
          Abbrechen
        </Button>
      </div>
    </div>
  );
}

/* ----------------------------------------------------------------- swap */

/**
 * The plan version the rows belong to, where it is not the setup's draft
 * (the dashboard's plan screen); undefined in the setup.
 */
export const PlanVersionContext = createContext<string | undefined>(undefined);

/**
 * What the server offers here: asked when a list opens, with the suggestions
 * for a swap. It alone decides what is allowed.
 */
function useOffered(at: { plan_item_id: string } | { session_id: string }) {
  const tool = useArnoldTool(
    "get_exercise_alternatives",
    ExerciseAlternativesSchema,
  );
  const { call } = tool;
  const planVersionId = useContext(PlanVersionContext);
  const [found, setFound] = useState<{
    alternatives: Choice[];
    offered: Candidate[];
  }>();
  const [failed, setFailed] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const key = JSON.stringify(at);
  useEffect(() => {
    let live = true;
    setFailed(false);
    call({
      ...(JSON.parse(key) as typeof at),
      ...(planVersionId ? { plan_version_id: planVersionId } : {}),
    })
      .then((res) => {
        if (!live) return;
        setFound({
          alternatives: res.alternatives,
          offered: candidatesOf(res.offered),
        });
      })
      .catch(() => live && setFailed(true));
    return () => {
      live = false;
    };
  }, [call, key, planVersionId, attempt]);
  return {
    ...found,
    failed: failed && !found,
    retry: () => setAttempt((n) => n + 1),
  };
}

/**
 * The one list for swapping and adding: Arnold's suggestions, a search over
 * the exercises open to the user, and a way back.
 */
export function ExerciseChooser({
  title,
  note,
  suggestions,
  offered,
  present,
  failed,
  onRetry,
  onPick,
  onCancel,
}: {
  title: string;
  /** Said under the title, e.g. that the plan stays as it is. */
  note?: string;
  /** Undefined while they load. */
  suggestions: readonly Choice[] | undefined;
  offered: readonly Candidate[] | undefined;
  /** The session's exercises: none of them is offered. */
  present: ReadonlySet<string>;
  failed?: boolean;
  onRetry?: () => void;
  onPick: (exerciseId: string) => void;
  onCancel: () => void;
}) {
  const [search, setSearch] = useState("");
  /** The exercise whose animation is open, to look before choosing. */
  const [looked, setLooked] = useState<string | null>(null);
  const searching = search.trim() !== "" && offered !== undefined;
  const hits = searching ? searchChoices(search, offered, present) : [];
  const list = searching ? hits.slice(0, CHOICES_SHOWN) : suggestions;
  const count = !searching
    ? ""
    : hits.length === 0
      ? "Keine Treffer"
      : hits.length === 1
        ? "1 Treffer"
        : `${hits.length} Treffer`;
  return (
    <div className="flex flex-col gap-2 pt-1 pb-3">
      <p className="m-0 text-sm font-medium">{title}</p>
      {note && <p className="m-0 text-sm text-secondary">{note}</p>}
      <p className="m-0 text-sm text-secondary">
        Bild antippen: ansehen. Namen antippen: nehmen.
      </p>
      <Input
        type="search"
        aria-label="Übung suchen"
        placeholder="Übung suchen"
        value={search}
        onChange={(e) => setSearch(e.target.value)}
      />
      {/* There from the start, so a screen reader hears it change. */}
      <p role="status" className="sr-only">
        {count}
      </p>
      {/* What there is to search in stays searchable without suggestions. */}
      {failed && !searching ? (
        <div className="flex flex-col gap-2">
          <p className="m-0 text-sm text-secondary">
            Die Übungen lassen sich gerade nicht laden. Versuche es noch einmal
            oder sag es mir im Chat.
          </p>
          <Button color="secondary" variant="soft" block onClick={onRetry}>
            Erneut versuchen
          </Button>
        </div>
      ) : !list ? (
        <span
          role="status"
          className="flex min-h-11 items-center gap-2 text-sm text-secondary"
        >
          <LoadingDots /> Lädt Vorschläge
        </span>
      ) : list.length === 0 ? (
        <p className="m-0 text-sm text-secondary">
          {searching
            ? "Keine passende Übung gefunden. Sag mir im Chat, welche du meinst."
            : "Keine passende Alternative. Such nach dem Namen oder sag es mir im Chat."}
        </p>
      ) : (
        <ul className="m-0 flex list-none flex-col p-0">
          {list.map((a) => (
            <li key={a.exercise_id}>
              {/* The picture shows the exercise, the name takes it. */}
              <div className="flex items-center gap-1 py-1.5">
                <MotionButton
                  exerciseId={a.exercise_id}
                  name={a.name_de}
                  open={looked === a.exercise_id}
                  onToggle={() =>
                    setLooked((id) =>
                      id === a.exercise_id ? null : a.exercise_id,
                    )
                  }
                />
                <button
                  type="button"
                  data-choice={a.exercise_id}
                  onClick={() => onPick(a.exercise_id)}
                  className="flex min-h-12 min-w-0 flex-1 cursor-pointer flex-col justify-center rounded-lg px-2 text-left transition-colors hover:bg-secondary-soft focus-visible:outline-2 motion-reduce:transition-none"
                >
                  <span className="max-w-full break-words">{a.name_de}</span>
                  {a.equipment_label && (
                    <span className="text-xs text-secondary">
                      {a.equipment_label}
                    </span>
                  )}
                </button>
              </div>
              {looked === a.exercise_id && (
                <div className="flex flex-col gap-3 pt-1 pb-3">
                  <ExerciseMotion exerciseId={a.exercise_id} name={a.name_de} />
                  <div className="flex flex-col gap-2">
                    <Button
                      color="primary"
                      block
                      onClick={() => onPick(a.exercise_id)}
                    >
                      Diese Übung nehmen
                    </Button>
                    <Button
                      color="secondary"
                      variant="ghost"
                      block
                      onClick={() => setLooked(null)}
                    >
                      Schließen
                    </Button>
                  </div>
                </div>
              )}
            </li>
          ))}
        </ul>
      )}
      {hits.length > CHOICES_SHOWN && (
        <p className="m-0 text-sm text-secondary">
          Mehr Treffer: Tipp genauer.
        </p>
      )}
      <Button color="secondary" variant="ghost" block onClick={onCancel}>
        Abbrechen
      </Button>
    </div>
  );
}

function SwapList({
  row,
  present,
  onPick,
  onCancel,
}: {
  row: ProposalRow;
  present: ReadonlySet<string>;
  onPick: (exerciseId: string) => void;
  onCancel: () => void;
}) {
  const found = useOffered({ plan_item_id: row.id });
  return (
    <ExerciseChooser
      title="Ähnliche Übungen"
      suggestions={found.alternatives}
      offered={found.offered}
      present={present}
      failed={found.failed}
      onRetry={found.retry}
      onPick={onPick}
      onCancel={onCancel}
    />
  );
}

function AddList({
  sessionId,
  rows,
  present,
  onAdd,
  onCancel,
}: {
  sessionId: string;
  rows: readonly ProposalRow[];
  present: ReadonlySet<string>;
  onAdd: (edit: PlanEdit) => void;
  onCancel: () => void;
}) {
  const found = useOffered({ session_id: sessionId });
  return (
    <ExerciseChooser
      title="Übung hinzufügen"
      suggestions={found.offered && suggestedChoices(found.offered, present)}
      offered={found.offered}
      present={present}
      failed={found.failed}
      onRetry={found.retry}
      onCancel={onCancel}
      onPick={(exerciseId) => {
        const picked = found.offered!.find(
          (c) => c.exercise_id === exerciseId,
        )!;
        onAdd({
          type: "add_plan_exercise",
          session_id: sessionId,
          exercise_id: exerciseId,
          ...newExerciseTargets(picked, rows),
        });
      }}
    />
  );
}

/** The second tap before an exercise leaves the plan. */
function RemoveConfirm({
  row,
  last,
  onRemove,
  onCancel,
}: {
  row: ProposalRow;
  /** The session's only exercise: the session goes with it. */
  last: boolean;
  onRemove: () => void;
  onCancel: () => void;
}) {
  return (
    <div
      role="group"
      aria-label={`${row.name} entfernen`}
      className="mb-2 flex flex-col gap-2 rounded-xl bg-secondary-soft p-3"
    >
      <p className="m-0 text-sm">
        {row.name} aus dieser Einheit entfernen?
        {last &&
          " Es ist die letzte Übung: Dann fällt die ganze Einheit aus dem Plan."}
      </p>
      <div className="flex flex-col gap-2">
        <Button color="danger" variant="soft" block onClick={onRemove}>
          Wirklich entfernen
        </Button>
        <Button color="secondary" variant="ghost" block onClick={onCancel}>
          Abbrechen
        </Button>
      </div>
    </div>
  );
}

/** A refused change, said where the user tapped, with the way on. */
export function EditAlert({
  editor,
  title,
  text,
}: {
  editor: Pick<ProposalEditor, "recover">;
  title: string;
  text: string;
}) {
  const next = nextStepOf(text);
  return (
    <Alert
      color="danger"
      variant="soft"
      title={title}
      description={next ? `${text} ${next}` : text}
      actions={
        editor.recover ? (
          <Button color="secondary" variant="soft" onClick={editor.recover.run}>
            {editor.recover.label}
          </Button>
        ) : undefined
      }
    />
  );
}

/* ------------------------------------------------------------------ row */

function Row({
  row,
  goal,
  count,
  saving,
  panel,
  setPanel,
  onLoad,
  onReps,
  onHold,
  onSwap,
  onRemove,
  onReorder,
  present,
  error,
  selected,
  placing,
  dragging,
  onPlace,
  onDragStart,
}: {
  row: ProposalRow;
  /** The goal line of this exercise ("Ziel 110 kg × 5"), if it has one. */
  goal?: string;
  count: number;
  saving: boolean;
  panel: OpenPanel;
  setPanel: (p: OpenPanel) => void;
  onLoad: (kg: number | null) => void;
  onReps: (v: { sets: number; repMin: number; repMax: number }) => void;
  onHold: (v: { sets: number; seconds: number }) => void;
  onSwap: (exerciseId: string) => void;
  onRemove: () => void;
  present: ReadonlySet<string>;
  /** The refusal of this row's last change, shown under it. */
  error?: ReactNode;
  /** "Position tauschen": this row is picked up. */
  onReorder: () => void;
  /** This row is the picked-up one. */
  selected: boolean;
  /** Some row of the session is picked up. */
  placing: boolean;
  dragging: boolean;
  /** Tap on another row: the picked-up row goes to this place. */
  onPlace: () => void;
  onDragStart: (e: PointerEvent<HTMLLIElement>) => void;
}) {
  const mode = panel?.id === row.id ? panel.mode : null;
  const load = row.load;
  const pillText =
    load.kind === "bodyweight"
      ? null
      : `${load.text}${load.suffix ? ` ${load.suffix}` : ""}`;
  const motion = motionOf(row.exerciseId);
  const open = (m: NonNullable<OpenPanel>["mode"]) =>
    setPanel(mode === m ? null : { id: row.id, mode: m });
  return (
    <li
      data-row={row.id}
      data-selected={selected || undefined}
      onPointerDown={selected ? onDragStart : undefined}
      className={`relative border-b border-subtle last:border-b-0 ${selected ? `-mx-2 cursor-grab touch-none rounded-xl px-2 ring-2 ring-[var(--color-text-primary)] ring-inset select-none ${dragging ? "bg-secondary-soft" : ""}` : ""}`}
    >
      {placing && !selected && (
        <button
          type="button"
          aria-label={`Hierhin verschieben: ${row.name}`}
          onClick={onPlace}
          className="absolute inset-0 z-10 cursor-pointer rounded-xl bg-transparent focus-visible:outline-2"
        />
      )}
      {/* Narrow cards: weight and menu move under the name instead of
          squeezing it into a column of a few letters (23.12.2026). */}
      <div className="flex flex-wrap items-start gap-x-1 gap-y-0.5 py-2">
        <span className="mr-2 shrink-0">
          <MotionButton
            exerciseId={row.exerciseId}
            name={row.name}
            open={mode === "motion"}
            onToggle={() => open("motion")}
          />
        </span>
        <span className="flex min-h-12 min-w-[min(11rem,60%)] flex-1 flex-col justify-center">
          <span className="flex items-center gap-1.5">
            {goal && (
              <Flag
                className="size-4 shrink-0 text-success"
                aria-label="Zielübung"
              />
            )}
            <span lang="de" className="min-w-0 break-words hyphens-auto">
              {row.name}
            </span>
          </span>
          {goal && <span className="text-xs text-success">{goal}</span>}
          <span className="text-xs break-words text-secondary">
            {saving ? "speichert …" : row.detail}
          </span>
          {row.sparedNote && (
            <span
              data-spared-note
              className="text-xs break-words text-secondary"
            >
              {row.sparedNote}
            </span>
          )}
          {load.kind === "open" && (row.loadNote || row.noEstimate) && (
            <span className="text-xs break-words text-secondary">
              {row.loadNote ??
                "Dafür hat Arnold keine Schätzung. Trag das Gewicht selbst ein."}
            </span>
          )}
        </span>
        <span className="ml-auto flex shrink-0 items-center">
          <span
            className={`text-sm tabular-nums ${pillText === null || load.kind === "open" ? "text-secondary" : "font-medium"}`}
          >
            {pillText === null ? (
              load.text
            ) : (
              // It looks like a button, so it is one: the weight wheel.
              <button
                type="button"
                aria-expanded={mode === "load"}
                aria-label={`${pillText}, Gewicht ändern für ${row.name}`}
                onClick={() => open("load")}
                className="group flex min-h-11 cursor-pointer items-center rounded-full focus-visible:outline-2"
              >
                <span className="rounded-full bg-secondary-soft px-2.5 py-1 group-hover:bg-secondary-soft-hover">
                  {pillText}
                </span>
              </button>
            )}
          </span>
          <button
            type="button"
            aria-expanded={mode === "menu"}
            aria-label={`Aktionen für ${row.name}`}
            onClick={() => open("menu")}
            className="-mr-2 flex size-11 shrink-0 cursor-pointer items-center justify-center rounded-full text-secondary transition-colors hover:bg-secondary-soft focus-visible:outline-2 motion-reduce:transition-none"
          >
            <DotsVertical className="size-4" />
          </button>
        </span>
      </div>
      {mode === "motion" && motion && (
        <div className="flex flex-col gap-3 pt-1 pb-3">
          <ExerciseMotion exerciseId={row.exerciseId!} name={row.name} />
          <div className="flex flex-col gap-2">
            <Button
              color="secondary"
              variant="soft"
              block
              onClick={() => open("swap")}
            >
              Übung wechseln
            </Button>
            <Button
              color="secondary"
              variant="ghost"
              block
              onClick={() => setPanel(null)}
            >
              Schließen
            </Button>
          </div>
        </div>
      )}
      {mode === "menu" && (
        <ul
          aria-label={`Aktionen für ${row.name}`}
          className="m-0 mb-2 flex list-none flex-col rounded-xl bg-secondary-soft p-1"
        >
          {[
            { label: "Übung wechseln", run: () => open("swap"), show: true },
            {
              label: "Position tauschen",
              run: onReorder,
              show: true,
              off: count < 2,
            },
            {
              label: "Gewicht ändern",
              run: () => open("load"),
              show: pillText !== null,
            },
            {
              label: row.hold
                ? "Sätze und Sekunden"
                : "Sätze und Wiederholungen",
              run: () => open("reps"),
              show: true,
            },
            {
              label: "Übung entfernen",
              run: () => open("remove"),
              show: true,
            },
          ]
            .filter((a) => a.show)
            .map((a) => (
              <li key={a.label}>
                <button
                  type="button"
                  disabled={a.off}
                  onClick={a.run}
                  className="flex min-h-11 w-full cursor-pointer items-center rounded-lg px-3 text-left text-sm transition-colors hover:bg-surface focus-visible:outline-2 disabled:cursor-default disabled:opacity-40 motion-reduce:transition-none"
                >
                  {a.label}
                </button>
              </li>
            ))}
        </ul>
      )}
      {mode === "load" && (
        <LoadEditor
          // New values from the server while open: start from those.
          key={JSON.stringify(row.load)}
          row={row}
          onCancel={() => setPanel(null)}
          onSave={(kg) => {
            setPanel(null);
            onLoad(kg);
          }}
        />
      )}
      {mode === "reps" && row.hold && (
        <HoldEditor
          key={`${row.sets}-${row.seconds}`}
          row={row}
          onCancel={() => setPanel(null)}
          onSave={(v) => {
            setPanel(null);
            onHold(v);
          }}
        />
      )}
      {mode === "reps" && !row.hold && (
        <RepsEditor
          key={`${row.sets}-${row.repMin}-${row.repMax}`}
          row={row}
          onCancel={() => setPanel(null)}
          onSave={(v) => {
            setPanel(null);
            onReps(v);
          }}
        />
      )}
      {mode === "swap" && (
        <SwapList
          row={row}
          present={present}
          onCancel={() => setPanel(null)}
          onPick={(id) => {
            setPanel(null);
            onSwap(id);
          }}
        />
      )}
      {mode === "remove" && (
        <RemoveConfirm
          row={row}
          last={count < 2}
          onCancel={() => setPanel(null)}
          onRemove={() => {
            setPanel(null);
            onRemove();
          }}
        />
      )}
      {error && <div className="pb-3">{error}</div>}
    </li>
  );
}

/* -------------------------------------------------------------- session */

/**
 * The editable exercise rows of one strength session in the setup's
 * proposal (OBP-006): one menu per row (swap for a similar exercise, order
 * up or down, weight, sets and reps). No dragging: a long press selects text
 * in ChatGPT. Every change is one
 * `update_plan_draft` call; the rows then show the server's state.
 */
export function ProposalExercises({
  session,
  editor,
  panel,
  setPanel,
  goals,
}: {
  session: ProposalSession;
  /** Exercise id → goal line; the exercise of a goal is marked. */
  goals?: Map<string, string>;
  editor: ProposalEditor;
  panel: OpenPanel;
  setPanel: (p: OpenPanel) => void;
}) {
  // Rows being saved, by id; the order while a move is saved.
  const [saving, setSaving] = useState<Set<string>>(new Set());
  const [order, setOrder] = useState<string[] | null>(null);
  // The row picked up with "Position tauschen", and the drag over the rows.
  const [picked, setPicked] = useState<string | null>(null);
  const [drag, setDrag] = useState<{ id: string; gap: number } | null>(null);
  const list = useRef<HTMLUListElement>(null);
  const [oneTap] = useState(() => doubleTapGuard());
  // A refused change says why where it was tapped: at the exercise (its
  // catalog id survives the draft copy of the plan screen) or at "add".
  const field = useFieldError(editor);
  const [failedAt, setFailedAt] = useState<string | null>(null);

  const byId = new Map(session.rows.map((r) => [r.id, r]));
  const rows =
    order && order.every((id) => byId.has(id)) && order.length === byId.size
      ? order.map((id) => byId.get(id)!)
      : session.rows;
  const ids = rows.map((r) => r.id);
  const present = new Set(rows.flatMap((r) => r.exerciseId ?? []));
  const addPanel = `add:${session.sessionId}`;
  const adding = panel?.id === addPanel;
  const errorAt = (at: string) =>
    field.text !== null && failedAt === at ? (
      <EditAlert editor={editor} title="Nicht gespeichert" text={field.text} />
    ) : undefined;
  const placed = rows.some((r) => r.exerciseId === failedAt);

  const save = async (id: string, edits: PlanEdit[], at?: string) => {
    setSaving((s) => new Set(s).add(id));
    editor.clearError();
    setFailedAt(at ?? byId.get(id)?.exerciseId ?? id);
    const done = editor.edit(edits);
    field.track(done);
    try {
      await done;
    } finally {
      setSaving((s) => {
        const next = new Set(s);
        next.delete(id);
        return next;
      });
    }
  };

  const move = (id: string, next: string[]) => {
    if (next.join() === ids.join()) return;
    setOrder(next);
    void save(id, [
      {
        type: "reorder_plan_exercises",
        session_id: sessionIdOf(session),
        plan_item_ids: next,
      },
    ]).finally(() => setOrder(null));
  };

  // The gap (0…n) the pointer is over: before the row whose middle is below.
  const gapAt = (y: number) => {
    const items = [
      ...(list.current?.querySelectorAll(":scope > li[data-row]") ?? []),
    ];
    const i = items.findIndex((el) => {
      const r = el.getBoundingClientRect();
      return y < r.top + r.height / 2;
    });
    return i === -1 ? items.length : i;
  };

  // The picked-up row follows the finger at once: no press and hold, which
  // would select text in ChatGPT.
  const startDrag = (id: string) => (e: PointerEvent<HTMLLIElement>) => {
    if (e.button !== 0) return;
    if ((e.target as HTMLElement).closest("button")) return;
    e.preventDefault();
    const el = e.currentTarget;
    el.setPointerCapture(e.pointerId);
    const from = ids.indexOf(id);
    const startY = e.clientY;
    let moved = false;
    const onMoveEvent = (ev: globalThis.PointerEvent) => {
      if (!moved && Math.abs(ev.clientY - startY) < 6) return;
      moved = true;
      setDrag({ id, gap: gapAt(ev.clientY) });
    };
    const end = (ev: globalThis.PointerEvent) => {
      el.removeEventListener("pointermove", onMoveEvent);
      el.removeEventListener("pointerup", end);
      el.removeEventListener("pointercancel", end);
      setDrag(null);
      if (ev.type !== "pointerup" || !moved) return;
      const gap = gapAt(ev.clientY);
      move(id, movedIds(ids, from, gap > from ? gap - 1 : gap));
    };
    el.addEventListener("pointermove", onMoveEvent);
    el.addEventListener("pointerup", end);
    el.addEventListener("pointercancel", end);
  };

  const marker = (gap: number) =>
    drag &&
    drag.gap === gap &&
    gap !== ids.indexOf(drag.id) &&
    gap !== ids.indexOf(drag.id) + 1 ? (
      <li
        aria-hidden
        data-marker
        className="pointer-events-none -my-px h-0.5 rounded-full bg-primary-solid"
      />
    ) : null;

  return (
    <div className="flex flex-col">
      {session.warmup && (
        <p className="m-0 border-b border-subtle py-3 text-sm text-secondary">
          {session.warmup}
        </p>
      )}
      {picked && (
        <div className="flex items-center justify-between gap-3 border-b border-subtle py-2">
          <p className="m-0 text-sm text-secondary">
            Zieh die Übung an eine neue Stelle oder tipp auf die Stelle.
          </p>
          <Button
            color="secondary"
            variant="soft"
            size="sm"
            pill
            onClick={() => setPicked(null)}
          >
            Fertig
          </Button>
        </div>
      )}
      <ul
        ref={list}
        aria-label="Übungen"
        className="m-0 flex list-none flex-col p-0"
      >
        {rows.flatMap((row, i) => [
          marker(i),
          <Row
            key={row.id}
            row={row}
            goal={row.exerciseId ? goals?.get(row.exerciseId) : undefined}
            count={rows.length}
            present={present}
            error={row.exerciseId ? errorAt(row.exerciseId) : undefined}
            onRemove={() =>
              void save(row.id, [
                { type: "remove_plan_exercise", plan_item_id: row.id },
              ])
            }
            saving={saving.has(row.id)}
            panel={panel}
            setPanel={setPanel}
            selected={picked === row.id}
            placing={picked !== null}
            dragging={drag?.id === row.id}
            onDragStart={startDrag(row.id)}
            onReorder={() => {
              setPanel(null);
              setPicked(row.id);
            }}
            onPlace={() => {
              // The row under the finger has changed: not while saving.
              if (order || !oneTap()) return;
              const from = ids.indexOf(picked!);
              move(picked!, movedIds(ids, from, i));
            }}
            onLoad={(kg) =>
              void save(row.id, [
                {
                  type: "update_plan_exercise_targets",
                  plan_item_id: row.id,
                  targets: { target_load_kg: kg },
                },
              ])
            }
            onReps={({ sets, repMin, repMax }) =>
              void save(row.id, [
                {
                  type: "update_plan_exercise_targets",
                  plan_item_id: row.id,
                  targets: {
                    target_sets: sets,
                    rep_min: repMin,
                    rep_max: repMax,
                  },
                },
              ])
            }
            onHold={({ sets, seconds }) =>
              void save(row.id, [
                {
                  type: "update_plan_exercise_targets",
                  plan_item_id: row.id,
                  targets: { target_sets: sets, target_seconds: seconds },
                },
              ])
            }
            onSwap={(exerciseId) =>
              void save(row.id, [
                {
                  type: "replace_plan_exercise",
                  plan_item_id: row.id,
                  new_exercise_id: exerciseId,
                },
              ])
            }
          />,
        ])}
        {marker(rows.length)}
      </ul>
      {!picked && (
        <div className="flex flex-col gap-2 border-t border-subtle py-2">
          {adding ? (
            <AddList
              sessionId={sessionIdOf(session)}
              rows={rows}
              present={present}
              onCancel={() => setPanel(null)}
              onAdd={(edit) => {
                setPanel(null);
                void save(addPanel, [edit], "add");
              }}
            />
          ) : (
            <Button
              color="secondary"
              variant="soft"
              block
              loading={saving.has(addPanel)}
              onClick={() => setPanel({ id: addPanel, mode: "add" })}
            >
              <Plus className="size-4" /> Übung hinzufügen
            </Button>
          )}
          {errorAt("add")}
          {failedAt !== "add" && !placed && errorAt(failedAt ?? "")}
        </div>
      )}
    </div>
  );
}

/* ---------------------------------------------------- around the sessions */

/** Above the sessions: missing weights and "Arnold schätzen lassen". */
export function MissingLoads({
  count,
  estimable,
  editor,
}: {
  count: number;
  /** Of those, how many Arnold has an estimate for. */
  estimable: number;
  editor: ProposalEditor;
}) {
  const [busy, setBusy] = useState(false);
  const field = useFieldError(editor);
  if (!count) return null;
  return (
    <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl bg-secondary-soft px-3 py-2">
      <p className="m-0 text-sm">
        {missingLoadsText(count)}
        {!estimable &&
          " Dafür hat Arnold keine Schätzung: Öffne die Einheit und trag das Gewicht selbst ein."}
      </p>
      {estimable > 0 && (
        <Button
          color="secondary"
          variant="outline"
          size="md"
          loading={busy}
          onClick={() => {
            setBusy(true);
            editor.clearError();
            const done = editor.edit([{ type: "estimate_plan_loads" }]);
            field.track(done);
            void done.finally(() => setBusy(false));
          }}
        >
          <Sparkles className="size-4" /> Arnold schätzen lassen
        </Button>
      )}
      {field.text !== null && (
        <div className="basis-full">
          <EditAlert
            editor={editor}
            title="Nicht gespeichert"
            text={field.text}
          />
        </div>
      )}
    </div>
  );
}

/**
 * A field that shows a refused edit itself (a day, a kind of cardio) claims
 * it, so the card's general box (`EditError`) does not say it a second time.
 * `busy` counts field edits in flight: their error is not known yet, and must
 * not flash in the box first. `texts` are the errors a field stands for.
 */
const claims = { busy: 0, texts: new Map<symbol, string>() };
const claimListeners = new Set<() => void>();
const claimsChanged = () => claimListeners.forEach((l) => l());
const subscribeClaims = (l: () => void) => {
  claimListeners.add(l);
  return () => void claimListeners.delete(l);
};
let claimVersion = 0;
const claimSnapshot = () => claimVersion;
const touchClaims = () => {
  claimVersion += 1;
  claimsChanged();
};

/**
 * For one field: `track` an edit it started; `text` is the refusal to show at
 * the field (never while the edit is saving, and only as long as the hook's
 * error is still that one, so a later error of another edit is not lost).
 */
export function useFieldError(
  editor: Pick<ProposalEditor, "error" | "pending"> | undefined,
) {
  const [failed, setFailed] = useState(false);
  const [own, setOwn] = useState<string | null>(null);
  const token = useRef(Symbol("field-error"));
  // This field has an edit in flight or a refusal it has not yet read.
  const holding = useRef(false);
  const hold = (on: boolean) => {
    if (holding.current === on) return;
    holding.current = on;
    claims.busy += on ? 1 : -1;
    touchClaims();
  };
  const error = editor?.error ?? null;
  const pending = editor?.pending ?? false;

  useEffect(() => {
    if (failed && own === null && !pending) {
      if (error !== null) {
        // Claimed before the hold ends: the box never sees it in between.
        claims.texts.set(token.current, error);
        setOwn(error);
      } else setFailed(false);
      hold(false);
    } else if (own !== null && error !== own) {
      setFailed(false);
      setOwn(null);
    }
  });

  const text = failed && own !== null && own === error && !pending ? own : null;
  useEffect(() => {
    const id = token.current;
    if (text === null) claims.texts.delete(id);
    else claims.texts.set(id, text);
    touchClaims();
  }, [text]);
  useEffect(
    () => () => {
      claims.texts.delete(token.current);
      hold(false);
    },
    [],
  );

  return {
    text,
    track: (done: Promise<boolean>) => {
      setFailed(false);
      setOwn(null);
      hold(true);
      void done.then((ok) => {
        if (ok) hold(false);
        else setFailed(true);
      });
    },
  };
}

/** The hook's error, with the server's state already back on the card. */
export function EditError({ editor }: { editor: ProposalEditor }) {
  useSyncExternalStore(subscribeClaims, claimSnapshot, claimSnapshot);
  if (!editor.error) return null;
  // A field shows this error itself (or is just finding out).
  if (claims.busy > 0 || [...claims.texts.values()].includes(editor.error))
    return null;
  return (
    <Alert
      color="danger"
      variant="soft"
      title={editor.error}
      description={nextStepOf(editor.error)}
      actions={
        <>
          {editor.recover && (
            <Button
              color="secondary"
              variant="soft"
              onClick={editor.recover.run}
            >
              {editor.recover.label}
            </Button>
          )}
          <Button color="secondary" variant="ghost" onClick={editor.clearError}>
            Schließen
          </Button>
        </>
      }
    />
  );
}
