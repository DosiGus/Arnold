/**
 * D-20: a tool result as the card reads it. The server keeps ids and
 * bookkeeping timestamps out of `structuredContent` (the model's view) and
 * hands them to the card in `_meta.arnold.internal` (whole lists in
 * `_meta.arnold.card`); `src/views/arnold-client.ts`
 * merges them back. Tests of the card contract read the result the same way.
 */
import type { CallToolResult } from "@modelcontextprotocol/client";
import { cardOutput } from "../../src/shared/model-output-contract";

export function asCard<T extends CallToolResult>(result: T): T {
  const arnold = result._meta?.arnold as Record<string, unknown> | undefined;
  if (
    (arnold?.internal === undefined && arnold?.card === undefined) ||
    result.structuredContent === undefined
  )
    return result;
  return {
    ...result,
    structuredContent: cardOutput(result.structuredContent, arnold),
  } as T;
}
