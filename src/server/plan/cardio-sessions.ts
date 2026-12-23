/**
 * Own cardio sessions of a plan version (AB-60, W3-07c).
 *
 * Like the mobility sessions (`mobility-sessions.ts`) a cardio session is
 * reported with the existing change kinds, so the plan review needs nothing
 * new: added, removed, renamed, and minutes, intensity, kind and weekday as
 * `targets_changed`. The labels speak German ("Rad", "locker"); `before` and
 * `after` keep the stored values, so a change line stays machine-readable.
 */
import type {
  PlanChange,
  TrainingPlanCardioSession,
} from "../../shared/plan-contract.js";

type Modality = TrainingPlanCardioSession["modality"];
type Intensity = TrainingPlanCardioSession["intensity"];

/** The kind of cardio as the user reads it. */
export const CARDIO_MODALITY_NAME: Record<Modality, string> = {
  bike: "Rad",
  cross_trainer: "Crosstrainer",
  rowing: "Rudern",
  walking: "Gehen",
  other: "Cardio",
};

/** The intensity as the user reads it. */
export const CARDIO_INTENSITY_NAME: Record<Intensity, string> = {
  easy: "locker",
  moderate: "mittel",
  hard: "hart",
};

/**
 * The name Arnold gives a cardio session nobody named, the same pattern the
 * plan from the scaffold uses ("Cardio: Rad, locker").
 */
export function cardioSessionName(
  modality: Modality,
  intensity: Intensity,
): string {
  return `Cardio: ${CARDIO_MODALITY_NAME[modality]}, ${CARDIO_INTENSITY_NAME[intensity]}`;
}

const WEEKDAY = ["Mo", "Di", "Mi", "Do", "Fr", "Sa", "So"];

const normalize = (value: string) =>
  value
    .normalize("NFKD")
    .replace(/\p{M}/gu, "")
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]/gu, "");

const base = (session: TrainingPlanCardioSession): PlanChange => ({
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

const active = (list: readonly TrainingPlanCardioSession[] | undefined) =>
  (list ?? []).filter((s) => s.status === "active");

const day = (value: number | null | undefined) =>
  value === null || value === undefined
    ? null
    : (WEEKDAY[value - 1] ?? String(value));

/** "30 Min., Rad, locker". */
const summary = (s: TrainingPlanCardioSession) =>
  `${s.minutes} Min., ${CARDIO_MODALITY_NAME[s.modality]}, ${CARDIO_INTENSITY_NAME[s.intensity]}`;

/**
 * Differences of the own cardio sessions between two states. Paired by
 * session id (inside a family the id stays), then by name.
 */
export function diffCardioSessions(
  from: readonly TrainingPlanCardioSession[] | undefined,
  to: readonly TrainingPlanCardioSession[] | undefined,
): PlanChange[] {
  const before = active(from);
  const after = active(to);
  const unmatched = new Set(before);
  const changes: PlanChange[] = [];
  for (const target of after) {
    const source =
      before.find(
        (s) => unmatched.has(s) && s.session_id === target.session_id,
      ) ??
      before.find(
        (s) =>
          unmatched.has(s) &&
          normalize(s.session_name) === normalize(target.session_name),
      );
    if (!source) {
      changes.push({
        ...base(target),
        kind: "session_added",
        after: target.session_name,
        label: `Cardio-Einheit "${target.session_name}" hinzugefügt (${summary(target)})`,
        detail: [
          `${target.minutes} Minuten`,
          CARDIO_MODALITY_NAME[target.modality],
          CARDIO_INTENSITY_NAME[target.intensity],
        ].join(" · "),
      });
      continue;
    }
    unmatched.delete(source);
    if (source.session_name !== target.session_name)
      changes.push({
        ...base(target),
        kind: "session_renamed",
        field: "session_name",
        before: source.session_name,
        after: target.session_name,
        label: `Cardio-Einheit umbenannt: "${source.session_name}" → "${target.session_name}"`,
      });
    const fields: [
      string,
      string,
      string | null,
      string | null,
      string,
      string,
    ][] = [
      [
        "minutes",
        "Dauer",
        String(source.minutes),
        String(target.minutes),
        `${source.minutes} Min.`,
        `${target.minutes} Min.`,
      ],
      [
        "intensity",
        "Intensität",
        source.intensity,
        target.intensity,
        CARDIO_INTENSITY_NAME[source.intensity],
        CARDIO_INTENSITY_NAME[target.intensity],
      ],
      [
        "modality",
        "Art",
        source.modality,
        target.modality,
        CARDIO_MODALITY_NAME[source.modality],
        CARDIO_MODALITY_NAME[target.modality],
      ],
      [
        "preferred_weekday",
        "Wunschtag",
        day(source.preferred_weekday),
        day(target.preferred_weekday),
        day(source.preferred_weekday) ?? "kein fester Tag",
        day(target.preferred_weekday) ?? "kein fester Tag",
      ],
    ];
    for (const [field, name, old, next, oldText, nextText] of fields)
      if (old !== next)
        changes.push({
          ...base(target),
          field,
          before: old,
          after: next,
          label: `Cardio-Einheit "${target.session_name}": ${name} ${oldText} → ${nextText}`,
        });
  }
  for (const source of unmatched)
    changes.push({
      ...base(source),
      kind: "session_removed",
      before: source.session_name,
      label: `Cardio-Einheit "${source.session_name}" entfernt`,
    });
  return changes;
}
