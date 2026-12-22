/**
 * D-20: no tool result shows the model an internal id, schema marker or
 * bookkeeping timestamp. Like the auth guard, this intercepts
 * `McpServer.registerTool`, so every tool — also those added through
 * `registerAppTool` or after the server was built (account, watch) — is
 * covered without each one remembering to strip its output.
 *
 * Three things happen to every answer here, in this order:
 * 1. It is checked against the tool's full contract (the Zod schema the tool
 *    registered, without the hidden keys), as the SDK did before.
 * 2. Lists only the card needs whole (the exercise catalog) are cut down for
 *    the model; the card gets them in `_meta.arnold.card`.
 * 3. Hidden keys leave `structuredContent`; the card gets them back in
 *    `_meta.arnold.internal` (see `src/shared/model-output-contract.ts`).
 *
 * The advertised `outputSchema` is an outline of the contract (the top two
 * levels), not the whole tree: the full schemas made the tool list 1.6 MB,
 * of which twenty setup tools each repeated the same 69 KB. The answers keep
 * the full contract and still pass the full check in step 1.
 */
import type { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import { presentTool } from "./tool-annotations.js";
import {
  modelVisibleSchema,
  splitCardLists,
  splitModelOutput,
} from "../shared/model-output-contract.js";

type RegisterTool = (
  name: string,
  config: Record<string, unknown>,
  handler: (...args: unknown[]) => unknown,
) => unknown;

type ToolResult = {
  structuredContent?: unknown;
  _meta?: Record<string, unknown>;
  [key: string]: unknown;
};

/** Takes the hidden keys out of one tool result. */
export function hideInternals<T>(result: T): T {
  if (!result || typeof result !== "object") return result;
  const value = result as ToolResult;
  if (value.structuredContent === undefined) return result;
  const { visible, internal } = splitModelOutput(value.structuredContent);
  if (internal === undefined) return result;
  const arnold = (value._meta?.arnold ?? {}) as Record<string, unknown>;
  return {
    ...value,
    structuredContent: visible,
    _meta: { ...value._meta, arnold: { ...arnold, internal } },
  } as T;
}

/** Moves the lists only the card needs whole to `_meta.arnold.card`. */
export function cutCardLists<T>(tool: string, result: T): T {
  if (!result || typeof result !== "object") return result;
  const value = result as ToolResult;
  if (value.structuredContent === undefined || value.isError) return result;
  const { visible, card } = splitCardLists(tool, value.structuredContent);
  if (card === undefined) return result;
  const arnold = (value._meta?.arnold ?? {}) as Record<string, unknown>;
  return {
    ...value,
    structuredContent: visible,
    _meta: { ...value._meta, arnold: { ...arnold, card } },
  } as T;
}

/* ---------------------------------------------------- advertised outline */

type Json = Record<string, unknown>;
const isJson = (value: unknown): value is Json =>
  typeof value === "object" && value !== null && !Array.isArray(value);

/** How many levels of properties the advertised schema spells out. */
const OUTLINE_DEPTH = 1;

const COMBINATORS = ["anyOf", "oneOf", "allOf"] as const;

/**
 * The schema down to `depth` levels of properties. Below that only the type
 * (and description) of a node remains, which accepts everything the full
 * node accepts: an answer that fits the contract fits its outline.
 */
export function outlineOf(node: unknown, depth = OUTLINE_DEPTH): Json {
  if (!isJson(node)) return {};
  // A reference would point into definitions the outline does not carry.
  if (typeof node.$ref === "string") return {};
  const out: Json = {};
  for (const key of ["type", "description", "enum", "const"] as const)
    if (node[key] !== undefined && (key !== "enum" || depth > 0))
      out[key] = node[key];
  if (depth <= 0) return out;
  if (isJson(node.properties)) {
    out.properties = Object.fromEntries(
      Object.entries(node.properties).map(([key, child]) => [
        key,
        outlineOf(child, depth - 1),
      ]),
    );
    if (Array.isArray(node.required)) out.required = node.required;
  }
  if (node.items !== undefined) out.items = outlineOf(node.items, depth - 1);
  for (const key of COMBINATORS)
    if (Array.isArray(node[key]))
      out[key] = node[key].map((option) => outlineOf(option, depth));
  return out;
}

const outlines = new WeakMap<z.ZodType, unknown>();

/**
 * What a tool advertises as `outputSchema`: the outline of its contract as a
 * ready JSON Schema. It validates nothing itself; the full check runs in
 * {@link checked}. Built once per contract, not once per request.
 */
export function advertisedOutputSchema(contract: z.ZodType): unknown {
  const known = outlines.get(contract);
  if (known) return known;
  let json: Json;
  try {
    const whole = z.toJSONSchema(modelVisibleSchema(contract), {
      target: "draft-2020-12",
      io: "output",
      unrepresentable: "any",
    }) as Json;
    json = { type: "object", ...outlineOf(whole) };
    if (json.type !== "object") json = { type: "object" };
  } catch {
    // A contract JSON Schema cannot express still promises an object.
    json = { type: "object" };
  }
  const schema = {
    "~standard": {
      version: 1 as const,
      vendor: "arnold",
      jsonSchema: { input: () => json, output: () => json },
      validate: (value: unknown) => ({ value }),
    },
  };
  outlines.set(contract, schema);
  return schema;
}

/**
 * The check the SDK ran on every answer, against the full contract without
 * the hidden keys. A failure is a tool error with the SDK's wording.
 */
function checked(tool: string, contract: z.ZodType, result: unknown): void {
  const value = result as ToolResult | undefined;
  if (!value || typeof value !== "object" || value.isError) return;
  if (value.resultType !== undefined && value.resultType !== "complete") return;
  if (value.structuredContent === undefined)
    throw new Error(
      `Output validation error: Tool ${tool} has an output schema but no structured content was provided`,
    );
  const parsed = modelVisibleSchema(contract).safeParse(
    splitModelOutput(value.structuredContent).visible,
  );
  if (!parsed.success)
    throw new Error(
      `Output validation error: Invalid structured content for tool ${tool}: ${z.prettifyError(parsed.error)}`,
    );
}

/** Patches `registerTool` so no later registration leaks internals. */
export function hideModelInternals(server: McpServer): McpServer {
  const original = server.registerTool.bind(server) as unknown as RegisterTool;
  const patched: RegisterTool = (name, config, handler) => {
    const contract = config.outputSchema as z.ZodType | undefined;
    // Title and safety hints come from one table; no entry, no tool.
    const presented = presentTool(name, config);
    return original(
      name,
      contract
        ? { ...presented, outputSchema: advertisedOutputSchema(contract) }
        : presented,
      async (...args: unknown[]) => {
        const result = await handler(...args);
        if (contract) checked(name, contract, result);
        return hideInternals(cutCardLists(name, result));
      },
    );
  };
  Object.defineProperty(server, "registerTool", {
    value: patched,
    configurable: true,
    writable: true,
  });
  return server;
}
