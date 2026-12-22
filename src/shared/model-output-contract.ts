/**
 * D-20: what the model sees of a tool result.
 *
 * `structuredContent` is read by the model; `_meta` reaches only the card. Ids
 * of the account or tracker, schema markers and bookkeeping timestamps are of
 * no use to the model for any follow-up call, so the server takes them out of
 * `structuredContent` and hands them to the card in `_meta.arnold.internal`
 * as a sparse tree of the same shape. The card merges them back before it
 * reads the result, so its views keep the full contract.
 *
 * Stays visible: functional handles the model needs for writes and follow-up
 * calls (plan/session/exercise/workout ids, revision, row_revision,
 * request_id) and domain times (workout_date_local, started/ended_at_utc,
 * activated/retired_at_utc, confirmed/cancelled_at_utc).
 */
import { z } from "zod";

/** Keys that never reach the model. */
export const MODEL_HIDDEN_KEYS: ReadonlySet<string> = new Set([
  "tracker_id",
  "user_id",
  "schema_id",
  "file_role",
  "metrics_version",
  "generated_at",
  "created_at_utc",
  "updated_at_utc",
  "onboarding_session_id",
  "session_token",
]);

type Tree = Record<string, unknown> | unknown[];

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

/**
 * Splits a value into what the model may see and the sparse tree of the hidden
 * parts. `internal` is undefined when nothing was hidden. Arrays keep their
 * positions; an entry without hidden parts is `null` there.
 */
export function splitModelOutput<T>(value: T): {
  visible: T;
  internal: Tree | undefined;
} {
  if (Array.isArray(value)) {
    let any = false;
    const visible: unknown[] = [];
    const internal: unknown[] = [];
    for (const item of value) {
      const part = splitModelOutput(item);
      visible.push(part.visible);
      internal.push(part.internal ?? null);
      if (part.internal !== undefined) any = true;
    }
    return { visible: visible as T, internal: any ? internal : undefined };
  }
  if (!isRecord(value)) return { visible: value, internal: undefined };
  const visible: Record<string, unknown> = {};
  const internal: Record<string, unknown> = {};
  for (const [key, item] of Object.entries(value)) {
    if (MODEL_HIDDEN_KEYS.has(key)) {
      internal[key] = item;
      continue;
    }
    const part = splitModelOutput(item);
    visible[key] = part.visible;
    if (part.internal !== undefined) internal[key] = part.internal;
  }
  return {
    visible: visible as T,
    internal: Object.keys(internal).length ? internal : undefined,
  };
}

/** Puts the hidden parts back; the inverse of {@link splitModelOutput}. */
export function mergeModelOutput(visible: unknown, internal: unknown): unknown {
  if (internal === undefined || internal === null) return visible;
  if (Array.isArray(visible) && Array.isArray(internal))
    return visible.map((item, index) =>
      mergeModelOutput(item, internal[index]),
    );
  if (!isRecord(visible) || !isRecord(internal)) return visible;
  const merged: Record<string, unknown> = { ...visible };
  for (const [key, item] of Object.entries(internal))
    merged[key] =
      MODEL_HIDDEN_KEYS.has(key) && !(key in visible)
        ? item
        : mergeModelOutput(visible[key], item);
  return merged;
}

/* ------------------------------------------------------- catalogs for cards */

/**
 * Lists the model gets only in part: the whole exercise catalog (320 and more
 * entries, 90 to 160 KB) rode along in every overview, workout and plan
 * answer, although the model only ever needs the entries the answer itself
 * talks about. For these tools the model sees the entries that are referenced
 * elsewhere in the same answer or that the user has trained; any other
 * exercise it finds with `find_exercises`. The card gets the whole list in
 * `_meta.arnold.card` and puts it back before it reads the answer.
 *
 * The reduced list keeps the contract (same shape, fewer entries), so a card
 * bundle from before this rule still reads the answer; it then offers only
 * the user's own exercises where it lists the catalog.
 */
export const MODEL_CATALOG_LISTS: Readonly<Record<string, readonly string[]>> =
  Object.freeze({
    show_arnold_dashboard: ["exercises"],
    get_arnold_dashboard: ["exercises"],
    get_next_workout: ["exercises"],
    get_workout: ["exercises"],
    get_plan_editor_context: ["exercises"],
  });

/**
 * The record history of every exercise grows with every record and is shown
 * by the records card only. The model keeps each exercise's latest record and
 * the count; the course of one exercise is `get_arnold_exercise_progress`.
 */
const RECORD_HISTORY = "home.records_by_exercise";
const RECORD_HISTORY_TOOLS: ReadonlySet<string> = new Set([
  "show_arnold_dashboard",
  "get_arnold_dashboard",
]);

const latestRecordOnly = (entry: unknown): unknown =>
  isRecord(entry) && Array.isArray(entry.history) && entry.history.length > 1
    ? { ...entry, history: entry.history.slice(0, 1) }
    : entry;

/**
 * Parts that name their exercises themselves (id and name side by side, as
 * the candidates of a plan slot do): they need no catalog entry.
 */
const SELF_NAMED: Readonly<Record<string, readonly string[]>> = Object.freeze({
  get_plan_editor_context: ["slots"],
});

/**
 * The stored week template of a plan is input of the planner (22 KB, with
 * every candidate of every slot), not something to read: the next training
 * stands in `proposals`, the plan in `plan_items`. The key is optional in the
 * contract; the card gets the rows whole.
 */
function withoutScaffold(plans: unknown): unknown[] | undefined {
  if (!Array.isArray(plans)) return undefined;
  if (!plans.some((p) => isRecord(p) && p.week_scaffold !== undefined))
    return undefined;
  return plans.map((plan) => {
    if (!isRecord(plan)) return plan;
    const { week_scaffold: _engineInput, ...rest } = plan;
    return rest;
  });
}

/** Never cut below this: short lists are not worth a second channel. */
const CATALOG_KEEP_ALL_UP_TO = 40;

function collectStrings(value: unknown, into: Set<string>): void {
  if (typeof value === "string") into.add(value);
  else if (Array.isArray(value))
    for (const item of value) collectStrings(item, into);
  else if (isRecord(value))
    for (const item of Object.values(value)) collectStrings(item, into);
}

/**
 * Splits a tool answer into the model's part and the lists only the card
 * gets whole. `card` is undefined when nothing was cut.
 */
export function splitCardLists<T>(
  tool: string,
  value: T,
): { visible: T; card: Record<string, unknown[]> | undefined } {
  const lists = MODEL_CATALOG_LISTS[tool] ?? [];
  if (!isRecord(value)) return { visible: value, card: undefined };
  const visible: Record<string, unknown> = { ...value };
  const card: Record<string, unknown[]> = {};
  if (tool === "get_next_workout" || tool === "get_workout") {
    const plans = withoutScaffold(value.plans);
    if (plans) {
      visible.plans = plans;
      card.plans = value.plans as unknown[];
    }
  }
  const selfNamed = SELF_NAMED[tool] ?? [];
  for (const key of lists) {
    const list = value[key];
    if (!Array.isArray(list) || list.length <= CATALOG_KEEP_ALL_UP_TO) continue;
    // Every id the rest of the answer names keeps its entry, so the model
    // can resolve each id it sees to a name.
    const named = new Set<string>();
    for (const [other, item] of Object.entries(visible))
      if (other !== key && !selfNamed.includes(other))
        collectStrings(item, named);
    const kept = list.filter(
      (entry) =>
        isRecord(entry) &&
        ((typeof entry.exercise_id === "string" &&
          named.has(entry.exercise_id)) ||
          (typeof entry.logged_sets === "number" && entry.logged_sets > 0)),
    );
    if (kept.length === list.length) continue;
    visible[key] = kept;
    card[key] = list;
  }
  if (
    RECORD_HISTORY_TOOLS.has(tool) &&
    isRecord(value.home) &&
    Array.isArray(value.home.records_by_exercise)
  ) {
    const whole = value.home.records_by_exercise;
    const cut = whole.map(latestRecordOnly);
    if (cut.some((entry, i) => entry !== whole[i])) {
      visible.home = { ...value.home, records_by_exercise: cut };
      card[RECORD_HISTORY] = whole;
    }
  }
  return Object.keys(card).length
    ? { visible: visible as T, card }
    : { visible: value, card: undefined };
}

/**
 * A tool answer as the card reads it: hidden ids and timestamps merged back
 * (`_meta.arnold.internal`), whole lists put back (`_meta.arnold.card`).
 */
export function cardOutput(visible: unknown, arnoldMeta: unknown): unknown {
  const meta = isRecord(arnoldMeta) ? arnoldMeta : {};
  const merged = mergeModelOutput(visible, meta.internal);
  if (!isRecord(merged) || !isRecord(meta.card)) return merged;
  const { [RECORD_HISTORY]: records, ...lists } = meta.card;
  const whole: Record<string, unknown> = { ...merged, ...lists };
  if (records !== undefined && isRecord(whole.home))
    whole.home = { ...whole.home, records_by_exercise: records };
  return whole;
}

/* ------------------------------------------------------------ output schema */

type Def = Record<string, unknown> & { type: string };
type Schema = z.ZodType & {
  _zod: { def: Def };
  clone: (def: Def) => z.ZodType;
};

const memo = new WeakMap<z.ZodType, z.ZodType>();

/**
 * The same schema without {@link MODEL_HIDDEN_KEYS}, for a tool's advertised
 * `outputSchema`. Nodes without hidden keys keep their identity (and with it
 * their refinements and descriptions); changed nodes are cloned.
 */
export function modelVisibleSchema(schema: z.ZodType): z.ZodType {
  const known = memo.get(schema);
  if (known) return known;
  // Guards a recursive (lazy) schema against endless descent.
  memo.set(schema, schema);
  const result = rebuild(schema as Schema);
  memo.set(schema, result);
  return result;
}

function rebuild(schema: Schema): z.ZodType {
  const def = schema._zod.def;
  const keep = (next: Def) => {
    const same = (a: unknown, b: unknown) =>
      Array.isArray(a) && Array.isArray(b)
        ? a.length === b.length && a.every((item, i) => item === b[i])
        : a === b;
    const changed = Object.keys(next).some((key) => !same(next[key], def[key]));
    if (!changed) return schema;
    const clone = schema.clone(next);
    const meta = z.globalRegistry.get(schema);
    if (meta) z.globalRegistry.add(clone, meta);
    return clone;
  };
  const sub = (key: string) =>
    def[key] ? modelVisibleSchema(def[key] as z.ZodType) : def[key];
  switch (def.type) {
    case "object": {
      const shape = (schema as unknown as z.ZodObject).shape;
      const next: Record<string, z.ZodType> = {};
      let changed = false;
      let removed = false;
      for (const [key, value] of Object.entries(shape)) {
        if (MODEL_HIDDEN_KEYS.has(key)) {
          changed = removed = true;
          continue;
        }
        next[key] = modelVisibleSchema(value as z.ZodType);
        if (next[key] !== value) changed = true;
      }
      // A refinement may read a removed key; only then is it dropped.
      if (!changed) return schema;
      return keep(
        removed ? { ...def, shape: next, checks: [] } : { ...def, shape: next },
      );
    }
    case "array":
      return keep({ ...def, element: sub("element") });
    case "optional":
    case "nullable":
    case "default":
    case "prefault":
    case "readonly":
    case "catch":
    case "nonoptional":
    case "success":
      return keep({ ...def, innerType: sub("innerType") });
    case "pipe":
      return keep({ ...def, in: sub("in"), out: sub("out") });
    case "record":
      return keep({ ...def, valueType: sub("valueType") });
    case "intersection":
      return keep({ ...def, left: sub("left"), right: sub("right") });
    case "union": {
      const options = (def.options as z.ZodType[]).map(modelVisibleSchema);
      return keep({ ...def, options });
    }
    case "tuple": {
      const items = (def.items as z.ZodType[]).map(modelVisibleSchema);
      return keep({ ...def, items, rest: sub("rest") });
    }
    case "lazy": {
      const inner = (def.getter as () => z.ZodType)();
      const visible = modelVisibleSchema(inner);
      return visible === inner ? schema : z.lazy(() => visible);
    }
    default:
      return schema;
  }
}
