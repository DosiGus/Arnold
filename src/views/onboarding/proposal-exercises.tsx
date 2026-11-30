import { Alert } from "@openai/apps-sdk-ui/components/Alert";
import { Button } from "@openai/apps-sdk-ui/components/Button";
import {
  ArrowDownSm,
  ArrowUpSm,
  CompareArrows,
  DotsVertical,
  Sparkles,
} from "@openai/apps-sdk-ui/components/Icon";
import { LoadingDots } from "@openai/apps-sdk-ui/components/Indicator";
import { useEffect, useRef, useState, type PointerEvent } from "react";
import { ExerciseAlternativesSchema } from "../../shared/exercise-alternatives-contract.js";
import { useArnoldTool } from "../arnold-client.js";
import {
  kgNumber,
  loadWheelOf,
  missingLoadsText,
  movedIds,
  type ProposalRow,
  type ProposalSession,
} from "../model/onboarding.js";
import type { PlanEdit } from "./use-plan-edit.js";
import { Wheel, WheelGroup, WheelUnit } from "./wheel.js";

/** What the proposal card needs from `usePlanEdit`. */
export type ProposalEditor = {
  edit: (edits: PlanEdit[]) => Promise<boolean>;
  pending: boolean;
  error: string | null;
  clearError: () => void;
};

/** The one open panel of the card: a weight editor or a swap list. */
export type OpenPanel = { id: string; mode: "load" | "swap" } | null;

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
        <div className="grid grid-cols-2 gap-2">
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

/* ----------------------------------------------------------------- swap */

function SwapList({
  row,
  onPick,
}: {
  row: ProposalRow;
  onPick: (exerciseId: string) => void;
}) {
  const tool = useArnoldTool(
    "get_exercise_alternatives",
    ExerciseAlternativesSchema,
  );
  const { call } = tool;
  const [list, setList] =
    useState<
      { exercise_id: string; name_de: string; equipment_label: string | null }[]
    >();
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    let live = true;
    call({ plan_item_id: row.id })
      .then((res) => live && setList(res.alternatives))
      .catch(() => live && setFailed(true));
    return () => {
      live = false;
    };
  }, [call, row.id]);
  return (
    <div className="flex flex-col gap-1 pt-1 pb-3">
      <p className="m-0 text-sm font-medium">Ähnliche Übungen</p>
      {failed ? (
        <p className="m-0 text-sm text-secondary">
          Die Vorschläge lassen sich gerade nicht laden. Bitte versuch es noch
          einmal.
        </p>
      ) : !list ? (
        <span
          role="status"
          className="flex min-h-11 items-center gap-2 text-sm text-secondary"
        >
          <LoadingDots /> Lädt Vorschläge
        </span>
      ) : list.length === 0 ? (
        <p className="m-0 text-sm text-secondary">
          Keine passende Alternative. Sag mir im Chat, was du stattdessen
          möchtest.
        </p>
      ) : (
        <ul className="m-0 flex list-none flex-col p-0">
          {list.map((a) => (
            <li key={a.exercise_id}>
              <button
                type="button"
                onClick={() => onPick(a.exercise_id)}
                className="flex min-h-11 w-full flex-col justify-center rounded-lg px-2 py-1.5 text-left transition-colors hover:bg-secondary-soft focus-visible:outline-2 motion-reduce:transition-none"
              >
                <span>{a.name_de}</span>
                {a.equipment_label && (
                  <span className="text-xs text-secondary">
                    {a.equipment_label}
                  </span>
                )}
              </button>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

/* ------------------------------------------------------------------ row */

function Row({
  row,
  index,
  count,
  saving,
  dragging,
  panel,
  setPanel,
  onLoad,
  onSwap,
  onMove,
  onDragStart,
}: {
  row: ProposalRow;
  index: number;
  count: number;
  saving: boolean;
  dragging: boolean;
  panel: OpenPanel;
  setPanel: (p: OpenPanel) => void;
  onLoad: (kg: number | null) => void;
  onSwap: (exerciseId: string) => void;
  onMove: (to: number) => void;
  onDragStart: (e: PointerEvent<HTMLSpanElement>) => void;
}) {
  const mode = panel?.id === row.id ? panel.mode : null;
  const load = row.load;
  const pillText =
    load.kind === "bodyweight"
      ? null
      : `${load.text}${load.suffix ? ` ${load.suffix}` : ""}`;
  return (
    <li
      data-row={row.id}
      className={`relative border-b border-subtle last:border-b-0 ${dragging ? "rounded-lg bg-secondary-soft" : ""}`}
    >
      <div className="flex items-center gap-1 py-1.5">
        <span
          aria-hidden
          onPointerDown={onDragStart}
          data-handle
          className="-ml-2 flex size-11 shrink-0 cursor-grab touch-none items-center justify-center text-secondary active:cursor-grabbing"
        >
          <DotsVertical className="size-4" />
        </span>
        <span className="flex min-w-0 flex-1 flex-col">
          <span lang="de" className="break-words hyphens-auto">
            {row.name}
          </span>
          <span className="text-xs break-words text-secondary">
            {saving ? "speichert …" : row.detail}
          </span>
        </span>
        {pillText === null ? (
          <span className="shrink-0 px-2 text-sm text-secondary">
            Körpergewicht
          </span>
        ) : (
          <button
            type="button"
            aria-expanded={mode === "load"}
            aria-label={`${pillText}, Gewicht für ${row.name} ändern`}
            onClick={() =>
              setPanel(mode === "load" ? null : { id: row.id, mode: "load" })
            }
            className="flex min-h-11 shrink-0 items-center focus-visible:outline-2"
          >
            <span
              className={`rounded-full px-2.5 py-1 text-sm tabular-nums transition-colors motion-reduce:transition-none ${mode === "load" ? "bg-primary-soft" : "bg-secondary-soft"} ${load.kind === "open" ? "text-secondary" : "font-medium"}`}
            >
              {pillText}
            </span>
          </button>
        )}
        <button
          type="button"
          aria-expanded={mode === "swap"}
          aria-label={`Übung tauschen: ${row.name}`}
          onClick={() =>
            setPanel(mode === "swap" ? null : { id: row.id, mode: "swap" })
          }
          className="-mr-2 flex size-11 shrink-0 items-center justify-center rounded-full text-secondary transition-colors hover:bg-secondary-soft focus-visible:outline-2 motion-reduce:transition-none"
        >
          <CompareArrows className="size-4" />
        </button>
      </div>
      {/*
        Without dragging: shown over the row while focused (keyboard, screen
        reader), so the row's height never changes.
      */}
      <div className="pointer-events-none absolute top-0 left-9 flex h-14 items-center gap-2">
        <button
          type="button"
          disabled={index === 0}
          aria-label={`Nach oben: ${row.name}`}
          onClick={() => onMove(index - 1)}
          className="sr-only rounded-lg px-3 text-sm focus-visible:pointer-events-auto focus-visible:not-sr-only focus-visible:flex focus-visible:min-h-11 focus-visible:items-center focus-visible:gap-1 focus-visible:bg-surface focus-visible:shadow-md"
        >
          <ArrowUpSm className="size-4" /> Nach oben
        </button>
        <button
          type="button"
          disabled={index === count - 1}
          aria-label={`Nach unten: ${row.name}`}
          onClick={() => onMove(index + 1)}
          className="sr-only rounded-lg px-3 text-sm focus-visible:pointer-events-auto focus-visible:not-sr-only focus-visible:flex focus-visible:min-h-11 focus-visible:items-center focus-visible:gap-1 focus-visible:bg-surface focus-visible:shadow-md"
        >
          <ArrowDownSm className="size-4" /> Nach unten
        </button>
      </div>
      {mode === "load" && (
        <LoadEditor
          row={row}
          onCancel={() => setPanel(null)}
          onSave={(kg) => {
            setPanel(null);
            onLoad(kg);
          }}
        />
      )}
      {mode === "swap" && (
        <SwapList
          row={row}
          onPick={(id) => {
            setPanel(null);
            onSwap(id);
          }}
        />
      )}
    </li>
  );
}

/* -------------------------------------------------------------- session */

/**
 * The editable exercise rows of one strength session in the setup's
 * proposal (OBP-006): weight per row (wheel), swap for a similar exercise,
 * order by dragging the handle or with the focus buttons. Every change is one
 * `update_plan_draft` call; the rows then show the server's state.
 */
export function ProposalExercises({
  session,
  editor,
  panel,
  setPanel,
}: {
  session: ProposalSession;
  editor: ProposalEditor;
  panel: OpenPanel;
  setPanel: (p: OpenPanel) => void;
}) {
  // Rows being saved, by id; the order while a move is saved.
  const [saving, setSaving] = useState<Set<string>>(new Set());
  const [order, setOrder] = useState<string[] | null>(null);
  const [drag, setDrag] = useState<{ id: string; gap: number } | null>(null);
  const list = useRef<HTMLUListElement>(null);

  const byId = new Map(session.rows.map((r) => [r.id, r]));
  const rows =
    order && order.every((id) => byId.has(id)) && order.length === byId.size
      ? order.map((id) => byId.get(id)!)
      : session.rows;
  const ids = rows.map((r) => r.id);

  const save = async (id: string, edits: PlanEdit[]) => {
    setSaving((s) => new Set(s).add(id));
    try {
      await editor.edit(edits);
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

  const startDrag = (id: string) => (e: PointerEvent<HTMLSpanElement>) => {
    if (e.button !== 0) return;
    e.preventDefault();
    const handle = e.currentTarget;
    handle.setPointerCapture(e.pointerId);
    const from = ids.indexOf(id);
    setPanel(null);
    setDrag({ id, gap: from });
    const onMoveEvent = (ev: globalThis.PointerEvent) =>
      setDrag({ id, gap: gapAt(ev.clientY) });
    const end = (ev: globalThis.PointerEvent) => {
      handle.removeEventListener("pointermove", onMoveEvent);
      handle.removeEventListener("pointerup", end);
      handle.removeEventListener("pointercancel", end);
      setDrag(null);
      if (ev.type !== "pointerup") return;
      const gap = gapAt(ev.clientY);
      move(id, movedIds(ids, from, gap > from ? gap - 1 : gap));
    };
    handle.addEventListener("pointermove", onMoveEvent);
    handle.addEventListener("pointerup", end);
    handle.addEventListener("pointercancel", end);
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
            index={i}
            count={rows.length}
            saving={saving.has(row.id)}
            dragging={drag?.id === row.id}
            panel={panel}
            setPanel={setPanel}
            onDragStart={startDrag(row.id)}
            onMove={(to) => move(row.id, movedIds(ids, i, to))}
            onLoad={(kg) =>
              void save(row.id, [
                {
                  type: "update_plan_exercise_targets",
                  plan_item_id: row.id,
                  targets: { target_load_kg: kg },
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
    </div>
  );
}

/* ---------------------------------------------------- around the sessions */

/** Above the sessions: missing weights and "Arnold schätzen lassen". */
export function MissingLoads({
  count,
  editor,
}: {
  count: number;
  editor: ProposalEditor;
}) {
  const [busy, setBusy] = useState(false);
  if (!count) return null;
  return (
    <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl bg-secondary-soft px-3 py-2">
      <p className="m-0 text-sm">{missingLoadsText(count)}</p>
      <Button
        color="secondary"
        variant="outline"
        size="md"
        loading={busy}
        onClick={() => {
          setBusy(true);
          void editor
            .edit([{ type: "estimate_plan_loads" }])
            .finally(() => setBusy(false));
        }}
      >
        <Sparkles className="size-4" /> Arnold schätzen lassen
      </Button>
    </div>
  );
}

/** The hook's error, with the server's state already back on the card. */
export function EditError({ editor }: { editor: ProposalEditor }) {
  if (!editor.error) return null;
  return (
    <Alert
      color="danger"
      variant="soft"
      title={editor.error}
      actions={
        <Button color="secondary" variant="ghost" onClick={editor.clearError}>
          Schließen
        </Button>
      }
    />
  );
}

/** Below the sessions. */
export function LoadLegend() {
  return (
    <p className="m-0 text-sm text-secondary">
      ≈ von Arnold geschätzt. Tippe auf ein Gewicht, um es zu ändern.
    </p>
  );
}
