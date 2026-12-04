/**
 * Assignment of plan positions to the slots of the week template (ARN-WP
 * W3-01, AB-61). Pure and deterministic.
 *
 * 1. A position with `slot_id` (setup or rebuild) keeps it, when the template
 *    knows that slot (`via: "slot_id"`). Duplicates copy the `slot_id`
 *    (`plan-item-fields.ts`), so several positions may share one.
 * 2. A position without a known `slot_id` (old plan, user edit) gets the first
 *    free slot of its own session (by `StoredScaffold.bindings`, template
 *    order): first a slot with the same pattern and role, then a slot whose
 *    filter allows the pattern and the role (`via: "pattern_role"`).
 *    Positions are taken in `exercise_order`, ties by `plan_item_id`.
 * 3. Otherwise `slot_id: null, via: "none"`; so always without a scaffold
 *    (analysis mode) and for an unknown exercise.
 */
import type {
  PlanUnderCheck,
  RuleInput,
  SessionSlot,
  StoredScaffold,
} from "../planner/types.js";

export type SlotMatch = RuleInput["matches"][number];

type Item = PlanUnderCheck["sessions"][number]["items"][number];

const byOrder = (a: Item, b: Item): number =>
  a.exercise_order - b.exercise_order ||
  (a.plan_item_id < b.plan_item_id
    ? -1
    : a.plan_item_id > b.plan_item_id
      ? 1
      : 0);

const exact = (slot: SessionSlot, item: Item): boolean =>
  item.traits !== null &&
  slot.pattern === item.traits.pattern &&
  slot.role === item.role;

const allowed = (slot: SessionSlot, item: Item): boolean =>
  item.traits !== null &&
  slot.filter.patterns.includes(item.traits.pattern) &&
  (item.role === null || slot.filter.roles_ok.includes(item.role));

/** Session key of every bound session id ("s:<session_key>" → session_id). */
function sessionKeys(
  scaffold: Extract<StoredScaffold, { kind: "planned" }>,
): Map<string, string> {
  const keys = new Map<string, string>();
  for (const [key, sessionId] of Object.entries(scaffold.bindings))
    if (key.startsWith("s:") && !keys.has(sessionId))
      keys.set(sessionId, key.slice(2));
  return keys;
}

/**
 * The main positions of the plan (A-4, R-F29-05, R-F36-06, R-F35-02,
 * R-F93-08): every position `matches` assigns to a slot with role `main`,
 * and every position with the stored role `main` (the fallback without a
 * scaffold, and cautious: a stored main lift stays one). A re-added main
 * lift (role null, no `slot_id`) that takes the free main slot is one.
 */
export function mainItemIds(
  input: Pick<RuleInput, "plan" | "scaffold" | "matches">,
): Set<string> {
  const roleOf = new Map<string, SessionSlot["role"]>(
    (input.scaffold?.template.sessions ?? []).flatMap((s) =>
      s.slots.map((slot) => [slot.slot_id, slot.role] as const),
    ),
  );
  const out = new Set<string>();
  for (const match of input.matches)
    if (match.slot_id !== null && roleOf.get(match.slot_id) === "main")
      out.add(match.plan_item_id);
  for (const session of input.plan.sessions)
    for (const item of session.items)
      if (item.role === "main") out.add(item.plan_item_id);
  return out;
}

/** One match per plan position, in plan order (sessions, then items). */
export function matchSlots(
  plan: PlanUnderCheck,
  scaffold: Extract<StoredScaffold, { kind: "planned" }> | null,
): SlotMatch[] {
  if (scaffold === null)
    return plan.sessions.flatMap((session) =>
      session.items.map((item) => ({
        plan_item_id: item.plan_item_id,
        slot_id: null,
        via: "none" as const,
      })),
    );

  const slotsOf = new Map<string, readonly SessionSlot[]>(
    scaffold.template.sessions.map((s) => [s.session_key, s.slots]),
  );
  const known = new Set<string>(
    scaffold.template.sessions.flatMap((s) => s.slots.map((x) => x.slot_id)),
  );
  const keyOf = sessionKeys(scaffold);
  const result = new Map<string, SlotMatch>();
  const used = new Set<string>();

  // Pass 1: stored slot ids of the whole plan, before any free slot is taken.
  for (const session of plan.sessions)
    for (const item of session.items)
      if (item.slot_id !== null && known.has(item.slot_id)) {
        result.set(item.plan_item_id, {
          plan_item_id: item.plan_item_id,
          slot_id: item.slot_id,
          via: "slot_id",
        });
        used.add(item.slot_id);
      }

  // Pass 2: the rest by pattern and role inside its own session.
  for (const session of plan.sessions) {
    const key = keyOf.get(session.session_id);
    const slots = key === undefined ? [] : (slotsOf.get(key) ?? []);
    const open = [...session.items]
      .filter((item) => !result.has(item.plan_item_id))
      .sort(byOrder);
    for (const item of open) {
      const free = slots.filter((slot) => !used.has(slot.slot_id));
      const slot =
        free.find((s) => exact(s, item)) ?? free.find((s) => allowed(s, item));
      if (slot !== undefined) used.add(slot.slot_id);
      result.set(item.plan_item_id, {
        plan_item_id: item.plan_item_id,
        slot_id: slot?.slot_id ?? null,
        via: slot === undefined ? "none" : "pattern_role",
      });
    }
  }

  return plan.sessions.flatMap((session) =>
    session.items.map((item) => result.get(item.plan_item_id) as SlotMatch),
  );
}
