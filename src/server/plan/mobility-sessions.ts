/**
 * Differences between the mobility sessions of two plan versions (ARN-MOB).
 *
 * Like the run sessions (`run-sessions.ts`) a mobility session is reported
 * with the existing change kinds, so the plan review UI needs nothing new:
 * added, removed, renamed, moved, and everything else as `targets_changed`
 * with a label that says "Morgenroutine" or "Mobility-Einheit". The seconds
 * of a routine are not shown as such: a changed routine reads as the new
 * length and the number of exercises.
 */
import { CORE_MOBILITY_IDS } from "../../shared/exercise-tiers.js";
import {
  MOBILITY_CATALOG,
  MOBILITY_INTENSE_IDS,
  MOBILITY_CATALOG_VERSION,
  mobilityExercise,
} from "../../shared/mobility-catalog.js";
import type {
  PlanChange,
  PlanMobilitySession,
} from "../../shared/plan-contract.js";
import {
  buildMobilityRoutine,
  MOBILITY_LENGTHS,
  type MobilityRoutineKind,
} from "../../analytics/mobility/timing.js";
import { mobilityCandidatesFor } from "../../analytics/planner/template-slots.js";
import type { MobilitySlot } from "../../analytics/planner/types.js";

const normalize = (value: string) =>
  value
    .normalize("NFKD")
    .replace(/\p{M}/gu, "")
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]/gu, "");

const WEEKDAY = ["Mo", "Di", "Mi", "Do", "Fr", "Sa", "So"];

const weekdaysText = (days: readonly number[]) =>
  days.length
    ? [...days]
        .sort((a, b) => a - b)
        .map((day) => WEEKDAY[day - 1] ?? String(day))
        .join(", ")
    : "kein eigener Tag";

const noun = (session: PlanMobilitySession) =>
  session.kind === "morning" ? "Morgenroutine" : "Mobility-Einheit";

const base = (session: PlanMobilitySession): PlanChange => ({
  kind: "targets_changed",
  session_id: session.session_id,
  session_name: session.session_name,
  plan_item_id: null,
  exercise_id: null,
  exercise_name: null,
  field: null,
  before: null,
  after: null,
  label: "",
});

const active = (sessions: readonly PlanMobilitySession[] | undefined) =>
  (sessions ?? []).filter((session) => session.status === "active");

/** "10 Min., 6 Übungen". */
const summary = (session: PlanMobilitySession) =>
  `${session.minutes} Min., ${session.template.exercise_ids.length} Übungen`;

const where = (
  session: PlanMobilitySession,
  strengthNames: ReadonlyMap<string, string>,
) =>
  session.placement === "after_strength"
    ? `nach "${strengthNames.get(session.after_session_id ?? "") ?? "Krafteinheit"}"`
    : weekdaysText(session.weekdays);

export function diffMobilitySessions(
  from: readonly PlanMobilitySession[] | undefined,
  to: readonly PlanMobilitySession[] | undefined,
  /** Names of the strength sessions per version, to say "after Push". */
  names: {
    from?: ReadonlyMap<string, string>;
    to?: ReadonlyMap<string, string>;
  } = {},
): PlanChange[] {
  const before = active(from);
  const after = active(to);
  const unmatched = new Set(before);
  const matched: [PlanMobilitySession, PlanMobilitySession][] = [];
  const added: PlanMobilitySession[] = [];
  for (const target of after) {
    // Inside a family the session keeps its id; across families the name is
    // all that is left to say "the same routine".
    const source =
      before.find(
        (s) => unmatched.has(s) && s.session_id === target.session_id,
      ) ??
      before.find(
        (s) =>
          unmatched.has(s) &&
          normalize(s.session_name) === normalize(target.session_name),
      );
    if (source) {
      unmatched.delete(source);
      matched.push([source, target]);
    } else added.push(target);
  }

  const changes: PlanChange[] = [];
  for (const session of added)
    changes.push({
      ...base(session),
      kind: "session_added",
      after: session.session_name,
      label: `${noun(session)} "${session.session_name}" hinzugefügt (${summary(session)})`,
      detail: `${session.minutes} Minuten · ${session.template.exercise_ids.length} Übungen`,
    });
  for (const session of unmatched)
    changes.push({
      ...base(session),
      kind: "session_removed",
      before: session.session_name,
      label: `${noun(session)} "${session.session_name}" entfernt`,
    });

  const rank = (list: readonly PlanMobilitySession[], s: PlanMobilitySession) =>
    list.indexOf(s) + 1;
  const keptBefore = before.filter((s) => !unmatched.has(s));
  const keptAfter = after.filter((s) => !added.includes(s));
  for (const [source, target] of matched) {
    if (source.session_name !== target.session_name)
      changes.push({
        ...base(target),
        kind: "session_renamed",
        field: "session_name",
        before: source.session_name,
        after: target.session_name,
        label: `${noun(target)} umbenannt: "${source.session_name}" → "${target.session_name}"`,
      });
    const beforeRank = rank(keptBefore, source);
    const afterRank = rank(keptAfter, target);
    if (beforeRank !== afterRank)
      changes.push({
        ...base(target),
        kind: "session_reordered",
        field: "session_order",
        before: String(beforeRank),
        after: String(afterRank),
        label: `${noun(target)} "${target.session_name}" verschoben: Position ${beforeRank} → ${afterRank}`,
      });

    const was = where(source, names.from ?? new Map());
    const now = where(target, names.to ?? new Map());
    const fields: [string, string, string, string][] = [
      ["minutes", "Dauer", `${source.minutes} Min.`, `${target.minutes} Min.`],
      ["placement", target.kind === "morning" ? "Tage" : "Platz", was, now],
      [
        "exercise_ids",
        "Übungen",
        source.template.exercise_ids
          .map((id) => mobilityExercise(id)?.name_de ?? id)
          .join(", "),
        target.template.exercise_ids
          .map((id) => mobilityExercise(id)?.name_de ?? id)
          .join(", "),
      ],
    ];
    for (const [field, text, prev, next] of fields)
      if (prev !== next)
        changes.push({
          ...base(target),
          field,
          before: prev,
          after: next,
          label:
            field === "exercise_ids"
              ? `${noun(target)} "${target.session_name}": Übungen geändert (${summary(source)} → ${summary(target)})`
              : `${noun(target)} "${target.session_name}": ${text} ${prev} → ${next}`,
        });
  }
  return changes;
}

/**
 * The mobility catalog as the plan editor context hands it to the model: what
 * it needs to choose exercises, without the cue texts (they belong to the
 * watch and the routine view, not to the choice).
 */
export function mobilityCatalogRows() {
  return MOBILITY_CATALOG.map((e) => ({
    id: e.id,
    name_de: e.name_de,
    areas: [...e.areas],
    mode: e.mode,
    per_side: e.per_side,
    position: e.position,
    default_s: e.default_s,
    min_s: e.min_s,
    max_s: e.max_s,
    intense: MOBILITY_INTENSE_IDS.has(e.id),
  }));
}

/** The same rows as compact lines for the text of `get_plan_editor_context`. */
export function mobilityCatalogText(): string {
  const lines = mobilityCatalogRows().map(
    (e) =>
      `${e.id} | ${e.name_de} | ${e.areas.join(",")} | ${e.mode}${e.per_side ? " je Seite" : ""} | ${e.position} | ${e.default_s} s (${e.min_s}-${e.max_s})${e.intense ? " | intensiv" : ""}`,
  );
  return `Mobility-Katalog (Version ${MOBILITY_CATALOG_VERSION}; id | Name | Bereiche | Modus | Ort | Sekunden):\n${lines.join("\n")}`;
}

/* ------------------------------------------------------------ selection */

/** What the chooser needs of a mobility place of the week scaffold. */
export type MobilityChoiceSlot = Pick<
  MobilitySlot,
  | "kind"
  | "minutes"
  | "areas"
  | "before"
  | "pre_training"
  | "require_feet"
  | "require_runner_type_7"
>;

/**
 * How many exercises a routine of this length gets by default: a morning
 * routine many short ones, a session fewer and longer (Kevin, 05.12.2026).
 */
const TARGET_COUNT: Readonly<
  Record<MobilityRoutineKind, Record<number, number>>
> = {
  morning: { 5: 4, 10: 6, 15: 8 },
  session: { 15: 6, 20: 7, 30: 10 },
};

/**
 * The exercises Arnold puts into a mobility place of the setup plan (the
 * direct build, Kevin 09.12.2026), so no chat has to choose them:
 *
 *   - the place's candidates (`mobilityCandidatesFor`: timing use, hold
 *     limits, the place's areas first);
 *   - the morning routine stays gentle (no intense exercise, no jump drill);
 *     a session works mostly intense exercises (active end range);
 *   - the duties of the place first (feet, calf/ankle and hip for runners),
 *     then the areas in their order, round robin, then anything that fits;
 *   - exercises for an area the user protects and did not call stiff last;
 *   - `exclude` (exercises that load a spared joint) never;
 *   - `avoid` (the morning routine's exercises) only when enough remain;
 *   - `turn` rotates the choice inside an area, so two sessions differ.
 *
 * Deterministic. The count follows the length and is checked against the
 * timing engine; null when no selection fills the length (the caller then
 * leaves the place out and says so).
 */
export function chooseMobilityExercises(
  slot: MobilityChoiceSlot,
  options: {
    avoid?: ReadonlySet<string>;
    protectedAreas?: readonly string[];
    /** Exercises that load a spared joint: never chosen. */
    exclude?: ReadonlySet<string>;
    turn?: number;
  } = {},
): string[] | null {
  if (slot.kind === "warmup") return null;
  const kind: MobilityRoutineKind =
    slot.kind === "morning" ? "morning" : "session";
  const bounds = MOBILITY_LENGTHS[kind][slot.minutes];
  if (!bounds) return null;
  const { ids } = mobilityCandidatesFor(
    {
      mobility_slot_id: "choice",
      weekdays: [],
      ...slot,
    },
    MOBILITY_CATALOG,
  );
  const protectedAreas = new Set(options.protectedAreas ?? []);
  const stiff = new Set(slot.areas);
  const touchesProtected = (id: string) =>
    (mobilityExercise(id)?.areas ?? []).some(
      (area) => protectedAreas.has(area) && !stiff.has(area),
    );
  const fits = ids.filter((id) => {
    const exercise = mobilityExercise(id);
    if (!exercise || exercise.contacts_per_min !== undefined) return false;
    if (options.exclude?.has(id)) return false;
    return kind === "session" || !MOBILITY_INTENSE_IDS.has(id);
  });
  const avoid = options.avoid ?? new Set<string>();
  const fresh = fits.filter((id) => !avoid.has(id));
  const pool = fresh.length >= bounds.max ? fresh : fits;
  // Stable order: protected areas last, intense first in a session, then the
  // proven exercises (`exercise-tiers.ts`).
  const rank = (id: string) =>
    (touchesProtected(id) ? 4 : 0) +
    (kind === "session" && !MOBILITY_INTENSE_IDS.has(id) ? 2 : 0) +
    (CORE_MOBILITY_IDS.has(id) ? 0 : 1);
  const ordered = pool
    .map((id, index) => ({ id, index }))
    .sort((a, b) => rank(a.id) - rank(b.id) || a.index - b.index)
    .map(({ id }) => id);
  const inArea = (area: string) =>
    ordered.filter((id) => mobilityExercise(id)!.areas.includes(area as never));

  const pick = (count: number): string[] => {
    const chosen: string[] = [];
    const take = (list: readonly string[], turn = 0) => {
      for (let i = 0; i < list.length; i++) {
        const id = list[(i + turn) % list.length]!;
        if (!chosen.includes(id)) {
          chosen.push(id);
          return true;
        }
      }
      return false;
    };
    if (slot.require_feet) take(inArea("feet"));
    if (slot.require_runner_type_7) {
      take(inArea("calves_ankles"));
      take(inArea("hips"));
    }
    const turn = options.turn ?? 0;
    let progress = true;
    while (chosen.length < count && progress) {
      progress = false;
      for (const area of slot.areas) {
        if (chosen.length >= count) break;
        if (take(inArea(area), turn)) progress = true;
      }
    }
    for (const id of ordered) {
      if (chosen.length >= count) break;
      if (!chosen.includes(id)) chosen.push(id);
    }
    return chosen.slice(0, Math.max(count, 0));
  };

  const target = TARGET_COUNT[kind][slot.minutes] ?? bounds.min;
  const counts = [target];
  for (let step = 1; step <= bounds.max - bounds.min; step++)
    counts.push(target + step, target - step);
  for (const count of counts) {
    if (count < bounds.min || count > bounds.max) continue;
    const chosen = pick(count);
    if (chosen.length !== count) continue;
    if (
      buildMobilityRoutine({
        kind,
        minutes: slot.minutes,
        exercise_ids: chosen,
      }).ok
    )
      return chosen;
  }
  return null;
}
