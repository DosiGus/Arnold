/**
 * Which hints of the plan check belong to Arnold's own proposal and which to
 * the user's choices. Shared by the server (stores the keys with a built
 * proposal) and the card (leaves them out). Pure.
 */

/**
 * Hints that follow from what the user chose. On Arnold's own, unchanged
 * proposal only these are shown: the other hints would have Arnold find
 * fault with a plan it built itself (click test 23.12.2026). On an own plan
 * every hint is shown.
 */
export const OWN_CHOICE_HINTS: ReadonlySet<string> = new Set([
  "cardio_gap",
  "low_time_slow_progress",
  "feasibility",
  "protect_area_medium_intensity",
  "protect_area_high_load_unreviewed",
  "strength_priority_run_volume_high",
]);

/** A scope as one string, whatever the order of its keys. */
export const scopeKey = (scope: object) =>
  JSON.stringify(
    Object.entries(scope)
      .filter(([, v]) => v !== undefined)
      .sort(([a], [b]) => a.localeCompare(b)),
  );

/** One finding by what it is about: its code and scope. */
export const hintKey = (f: { code: string; scope: object }) =>
  `${f.code}|${scopeKey(f.scope)}`;

/** Most keys stored with a proposal, and the longest one. */
export const BUILT_IN_HINTS_MAX = 40;
export const BUILT_IN_HINT_KEY_MAX = 400;

/**
 * The hints a built proposal has before the user changed it (those that do
 * not follow from an answer). They stay out of the card after an edit too:
 * only what the edit brought is the user's to look at.
 */
export function builtInHintKeys(
  findings: ReadonlyArray<{ code: string; class: string; scope: object }>,
): string[] {
  return [
    ...new Set(
      findings
        .filter((f) => f.class === "hint" && !OWN_CHOICE_HINTS.has(f.code))
        .map(hintKey)
        .filter((k) => k.length <= BUILT_IN_HINT_KEY_MAX),
    ),
  ].slice(0, BUILT_IN_HINTS_MAX);
}
