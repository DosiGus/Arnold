/**
 * The only way a view talks to Arnold: one tool call through the host bridge
 * (Skybridge `useCallTool`), no network of its own.
 *
 * Every answer is read the same way:
 * 1. D-20: the server keeps ids, bookkeeping timestamps and the whole
 *    exercise catalog out of what the model sees and hands them to the card
 *    in `_meta.arnold.internal` and `_meta.arnold.card`. They are merged back
 *    once, before anything reads the result.
 * 2. The merged result is checked against the tool's own Zod contract. A
 *    result that does not fit is an error, never shown half-read.
 * 3. A tool error carries Arnold's code in `_meta.arnold` (or the text).
 */
import { useCallback, useMemo, useState } from "react";
import { useCallTool, useToolInfo } from "skybridge/web";
import type { z } from "zod";
import { cardOutput } from "../shared/model-output-contract.js";

export type ToolMeta = Record<string, unknown> | undefined;

/** A failed call: Arnold's error code when the server sent one. */
export class ArnoldCallError extends Error {
  constructor(
    readonly tool: string,
    readonly code: string,
    message: string,
    readonly retryable = false,
    /** The write error's `details`, e.g. the ids a refusal is about. */
    readonly details: readonly string[] = [],
  ) {
    super(message);
    this.name = "ArnoldCallError";
  }
}

/** Why a call never got an answer from Arnold. */
export type HostFailure = "timeout" | "connection" | "unknown";

const HOST_FAILURE_TEXT: Record<HostFailure, string> = {
  timeout:
    "Arnold hat nicht rechtzeitig geantwortet. Prüfe deine Verbindung und versuche es noch einmal.",
  connection:
    "Die Verbindung zu Arnold ist abgebrochen. Prüfe deine Verbindung und versuche es noch einmal.",
  unknown:
    "Das hat nicht geklappt, und Arnold weiß nicht, woran es lag. Versuche es noch einmal. Hilft das nicht, öffne die Karte im Chat neu.",
};

/**
 * A call that failed on the way: the host refused it, ran out of time or lost
 * the connection. Not an {@link ArnoldCallError}: Arnold never answered, so
 * there is no code and no text of the server. The message is the German
 * sentence the user reads, with what to do next.
 */
export class HostCallError extends Error {
  constructor(
    readonly tool: string,
    readonly kind: HostFailure,
    /** The error as the host raised it (for the console, not for the user). */
    readonly raised: unknown,
  ) {
    super(HOST_FAILURE_TEXT[kind]);
    this.name = "HostCallError";
  }
}

const TIMED_OUT = /timed?[ -]?out|deadline|-32001/i;
const NO_CONNECTION =
  /failed to fetch|network|load failed|connection|closed|offline|disconnect|econn|socket/i;

/** Sorts what the host threw; its own text never reaches the card. */
export function hostFailureOf(e: unknown): HostFailure {
  const text = e instanceof Error ? `${e.name} ${e.message}` : String(e);
  if (TIMED_OUT.test(text)) return "timeout";
  if (NO_CONNECTION.test(text)) return "connection";
  return "unknown";
}

/**
 * Turns whatever the host threw into a {@link HostCallError} and logs it, so
 * it can be read in the browser's console. Only the tool and the error are
 * logged, never the arguments (no user data).
 */
export function hostCallError(tool: string, e: unknown): HostCallError {
  if (e instanceof HostCallError) return e;
  const kind = hostFailureOf(e);
  const what = e instanceof Error ? `${e.name}: ${e.message}` : String(e);
  console.error(`[arnold] ${tool} failed (${kind}): ${what.slice(0, 200)}`);
  return new HostCallError(tool, kind, e);
}

/** Runs the host's call; whatever it throws becomes a {@link HostCallError}. */
export async function callHost<T>(
  tool: string,
  call: () => Promise<T>,
): Promise<T> {
  try {
    return await call();
  } catch (e) {
    throw hostCallError(tool, e);
  }
}

const arnoldMeta = (meta: ToolMeta) =>
  (meta?.arnold ?? undefined) as Record<string, unknown> | undefined;

/**
 * Visible result plus what only the card gets (`_meta.arnold.internal`, the
 * whole lists in `_meta.arnold.card`), as the card needs it.
 */
export function withInternals(structured: unknown, meta: ToolMeta): unknown {
  return cardOutput(structured, arnoldMeta(meta));
}

function textOf(content: unknown): string {
  if (!Array.isArray(content)) return "";
  return content
    .map((c) =>
      c && typeof c === "object" && "text" in c ? String(c.text) : "",
    )
    .join(" ")
    .trim();
}

/**
 * The SDK answers arguments outside a tool's schema with an English dump of
 * the schema issues; the card never shows that to the user.
 */
const SCHEMA_REFUSAL = /^(MCP error -32602|Input validation error)/;
const germanText = (text: string) =>
  SCHEMA_REFUSAL.test(text)
    ? "Eine Angabe liegt außerhalb des erlaubten Bereichs. Bitte prüfe deine Eingabe."
    : text;

/** Reads one tool answer: error → throw, else merge internals and parse. */
export function readResult<S extends z.ZodType>(
  tool: string,
  schema: S,
  res: {
    structuredContent?: unknown;
    isError?: boolean;
    meta?: ToolMeta;
    content?: unknown;
  },
): z.infer<S> {
  if (res.isError) {
    const m = arnoldMeta(res.meta);
    // Write tools report their failure in the result: { error: { code, message } }.
    const e = (res.structuredContent as { error?: unknown } | undefined)
      ?.error as Record<string, unknown> | null | undefined;
    const code =
      typeof m?.code === "string"
        ? m.code
        : typeof e?.code === "string"
          ? e.code
          : "TOOL_ERROR";
    const message =
      typeof e?.message === "string" && e.message
        ? e.message
        : germanText(textOf(res.content)) || "Das hat nicht geklappt.";
    throw new ArnoldCallError(
      tool,
      code,
      message,
      m?.retryable === true || e?.recovery === "retry_same_request",
      Array.isArray(e?.details) ? e.details.map(String) : [],
    );
  }
  const parsed = schema.safeParse(
    withInternals(res.structuredContent, res.meta),
  );
  if (!parsed.success)
    throw new ArnoldCallError(
      tool,
      "CONTRACT_MISMATCH",
      "Die Antwort passt nicht zum erwarteten Format.",
    );
  return parsed.data;
}

/**
 * One Arnold tool, typed by its contract. `call` resolves with the parsed
 * result or rejects with an {@link ArnoldCallError}; `pending` is true while
 * a call of this hook runs.
 */
export function useArnoldTool<S extends z.ZodType>(name: string, schema: S) {
  const tool = useCallTool<Record<string, unknown>>(name);
  const [pending, setPending] = useState(0);
  const call = useCallback(
    async (args: Record<string, unknown> = {}): Promise<z.infer<S>> => {
      setPending((n) => n + 1);
      try {
        const res = await callHost(name, () => tool.callToolAsync(args));
        return readResult(name, schema, res);
      } finally {
        setPending((n) => n - 1);
      }
    },
    // `tool` changes identity per render; only name and schema matter.
    [name, schema],
  );
  /**
   * Like `call`, plus the answer's `_meta.arnold`: two-step tools hand the
   * card its confirmation token there, out of the model's sight.
   */
  const callWithMeta = useCallback(
    async (
      args: Record<string, unknown> = {},
    ): Promise<{ data: z.infer<S>; arnold: Record<string, unknown> }> => {
      setPending((n) => n + 1);
      try {
        const res = await callHost(name, () => tool.callToolAsync(args));
        return {
          data: readResult(name, schema, res),
          arnold: arnoldMeta(res.meta) ?? {},
        };
      } finally {
        setPending((n) => n - 1);
      }
    },
    [name, schema],
  );
  return useMemo(
    () => ({ call, callWithMeta, pending: pending > 0 }),
    [call, callWithMeta, pending],
  );
}

export type OpeningResult<T> =
  | { status: "pending" }
  /** Something arrived, but not (yet) the whole answer. */
  | { status: "incomplete" }
  | { status: "ok"; data: T }
  | { status: "error"; error: ArnoldCallError };

/**
 * Reads what the host has delivered so far. The host can hand over a result
 * without its metadata or cut short; that is no failure of Arnold's, and a
 * later delivery may complete it. An error is only what Arnold itself
 * reported (`_meta.arnold.code`): the host's hook does not pass `isError` on.
 */
export function openingResultOf<S extends z.ZodType>(
  tool: string,
  schema: S,
  info: { isPending: boolean; output?: unknown; responseMetadata?: unknown },
  cardMetaKey?: string,
): OpeningResult<z.infer<S>> {
  if (info.isPending) return { status: "pending" };
  const meta = (info.responseMetadata ?? undefined) as ToolMeta | undefined;
  const arnold = arnoldMeta(meta);
  try {
    return {
      status: "ok",
      data: readResult(tool, schema, {
        structuredContent:
          (cardMetaKey && arnold?.[cardMetaKey]) || info.output || undefined,
        meta,
      }),
    };
  } catch (e) {
    if (typeof arnold?.code !== "string") return { status: "incomplete" };
    return {
      status: "error",
      error: new ArnoldCallError(
        tool,
        arnold.code,
        e instanceof ArnoldCallError && e.code !== "CONTRACT_MISMATCH"
          ? e.message
          : "Das hat nicht geklappt.",
        arnold.retryable === true,
      ),
    };
  }
}

/** The result of the tool that opened this view, read like any other answer. */
export function useOpeningResult<S extends z.ZodType>(
  tool: string,
  schema: S,
  cardMetaKey?: string,
): OpeningResult<z.infer<S>> {
  const { isPending, output, responseMetadata } = useToolInfo<{
    input: Record<string, unknown>;
    output: Record<string, unknown>;
    responseMetadata: Record<string, unknown>;
  }>();
  return useMemo(
    () =>
      openingResultOf(
        tool,
        schema,
        { isPending, output, responseMetadata },
        cardMetaKey,
      ),
    [isPending, output, responseMetadata, tool, schema, cardMetaKey],
  );
}

/** A fresh request id for one write (retries reuse it). */
export const newRequestId = () =>
  typeof crypto !== "undefined" && "randomUUID" in crypto
    ? crypto.randomUUID()
    : `card-${Date.now()}-${Math.random().toString(36).slice(2)}`;

/** The user's calendar day, as the device shows it (never from UTC). */
export const localDate = () => new Date().toLocaleDateString("sv-SE");
