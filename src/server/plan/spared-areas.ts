/**
 * What a plan says about the areas the user spares today, beyond the plan
 * check: which exercises load them highly and which own exercises Arnold
 * cannot judge. Pure. One measure everywhere (check, adjustment for a while,
 * the answer to a new report): a newly chosen exercise with a reviewed high
 * load needs the user's own words in a plan with a week scaffold; what the
 * active plan has already, and every plan without a scaffold, gets hints.
 */
import { traitsOf } from "../../analytics/planner/exercise-traits.js";
import type {
  BodyArea,
  EvaluationResult,
} from "../../analytics/planner/types.js";
import type {
  ArnoldDataset,
  ArnoldExercise,
  ArnoldPlanItem,
  ArnoldPlanVersion,
} from "../../shared/arnold-schema-v1.js";
import { SPARED_AREA_DE } from "../../shared/onboarding-contract.js";
import type {
  PlanValidationIssue,
  TrainingPlanVersion,
} from "../../shared/plan-contract.js";
import { catalogForPlanner } from "./planner-profile.js";

export interface SparedAreaLoad {
  exercise_id: string;
  name_de: string;
  /** The spared areas it loads highly. */
  areas: BodyArea[];
  /** One of these loads is reviewed: a block, not only a hint (R-F72-09). */
  reviewed: boolean;
}

/** The exercises among `ids` that load a spared area highly, and those unknown. */
export function sparedAreaLoads(
  ids: Iterable<string>,
  exercises: readonly ArnoldExercise[],
  areas: readonly BodyArea[],
): { high: SparedAreaLoad[]; unknown: ArnoldExercise[] } {
  const high: SparedAreaLoad[] = [];
  const unknown: ArnoldExercise[] = [];
  if (!areas.length) return { high, unknown };
  const rows = new Map(exercises.map((e) => [e.exercise_id, e]));
  for (const id of new Set(ids)) {
    const row = rows.get(id);
    if (!row) continue;
    const traits = traitsOf(catalogForPlanner({ exercises: [row] })[0]!);
    if (traits.derived) {
      unknown.push(row);
      continue;
    }
    const hit = areas.filter((a) => traits.area_load[a]?.level === "high");
    if (hit.length)
      high.push({
        exercise_id: id,
        name_de: row.name_de,
        areas: hit,
        reviewed: hit.some((a) => traits.area_load[a]!.reviewed),
      });
  }
  return { high, unknown };
}

const joined = (parts: readonly string[]) =>
  parts.length < 2
    ? (parts[0] ?? "")
    : `${parts.slice(0, -1).join(", ")} und ${parts.at(-1)}`;

/** "Kniebeuge und Ausfallschritt belasten dein Knie stark." One per area. */
export const highLoadSentences = (
  loads: readonly Pick<SparedAreaLoad, "name_de" | "areas">[],
): string[] =>
  [...new Set(loads.flatMap((l) => l.areas))].map((area) => {
    const names = loads
      .filter((l) => l.areas.includes(area))
      .map((l) => l.name_de);
    return `${joined(names)} ${names.length === 1 ? "belastet" : "belasten"} ${SPARED_AREA_DE[area]} stark.`;
  });

/** An own exercise carries no load data: said, never blocked. */
export const unknownLoadSentence = (
  names: readonly string[],
  areas: readonly BodyArea[],
): string =>
  `Bei ${joined(names.map((n) => `„${n}“`))} kann Arnold nicht prüfen, ob ${names.length === 1 ? "die Übung" : "die Übungen"} ${joined(areas.map((a) => SPARED_AREA_DE[a]))} ${names.length === 1 ? "schont" : "schonen"}.`;

/**
 * The hints of a plan version. In planned mode the plan check itself says
 * what loads an area highly; without a scaffold it does not, so it is said here.
 */
export function sparedAreaIssues(
  version: TrainingPlanVersion,
  exercises: readonly ArnoldExercise[],
  areas: readonly BodyArea[],
  mode: EvaluationResult["mode"],
): PlanValidationIssue[] {
  const items = version.sessions.flatMap((session) =>
    session.exercises
      .filter((e) => e.status === "active")
      .map((e) => ({ ...e, session_id: session.session_id })),
  );
  const { high, unknown } = sparedAreaLoads(
    items.map((i) => i.exercise_id),
    exercises,
    areas,
  );
  const issue = (message: string, exercise_id: string): PlanValidationIssue => {
    const at = items.find((i) => i.exercise_id === exercise_id)!;
    return {
      code: "SPARED_AREA_HINT",
      severity: "recommendation",
      message,
      session_id: at.session_id,
      plan_item_id: at.plan_item_id,
      exercise_id,
      field: null,
    };
  };
  return [
    ...(mode === "analysis" && high.length
      ? [
          issue(
            `${highLoadSentences(high).join(" ")} Du willst das schonen. Tausche die Übung, wenn sie sich dort nicht gut anfühlt.`,
            high[0]!.exercise_id,
          ),
        ]
      : []),
    ...(unknown.length
      ? [
          issue(
            unknownLoadSentence(
              unknown.map((e) => e.name_de),
              areas,
            ),
            unknown[0]!.exercise_id,
          ),
        ]
      : []),
  ];
}

/**
 * The positions whose exercise the active plan has already, so the user trains
 * it today: at the same place, or moved (as many as the active plan has).
 * Where the user made an exception, that one counts as before.
 */
export function trainedItemIds(
  dataset: Pick<ArnoldDataset, "plans" | "planItems">,
  plan: Pick<ArnoldPlanVersion, "plan_version_id" | "overrides">,
  items: readonly ArnoldPlanItem[],
): string[] {
  const active = dataset.plans.find((p) => p.status === "active");
  if (!active) return [];
  const excepted = new Set(
    (plan.overrides ?? [])
      .filter((o) => o.code === "protect_area_high_load")
      .map((o) => o.scope.session_id),
  );
  const places = new Map<string, string[]>();
  for (const i of dataset.planItems)
    if (i.plan_version_id === active.plan_version_id && i.status === "active")
      places.set(i.exercise_id, [
        ...(places.get(i.exercise_id) ?? []),
        i.session_id,
      ]);
  const own = items.filter(
    (i) => i.plan_version_id === plan.plan_version_id && i.status === "active",
  );
  const out: string[] = [];
  const take = (item: ArnoldPlanItem, at: number) => {
    if (at < 0) return false;
    places.get(item.exercise_id)!.splice(at, 1);
    if (!excepted.has(item.session_id)) out.push(item.plan_item_id);
    return true;
  };
  const moved = own.filter(
    (i) => !take(i, (places.get(i.exercise_id) ?? []).indexOf(i.session_id)),
  );
  for (const i of moved) take(i, (places.get(i.exercise_id)?.length ?? 0) - 1);
  return out;
}
