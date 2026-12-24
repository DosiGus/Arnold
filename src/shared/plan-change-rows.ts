import { PLAN_RULES } from "../analytics/plan-rules/codes.js";
import { RUN_TYPE_NAMES } from "../analytics/running/catalog.js";
import { formatNumber } from "./arnold-format.js";
import {
  GOAL_LABEL,
  SPLIT_LABEL,
  type Split,
  type TrainingGoal,
} from "./onboarding-contract.js";
import type { PlanChange, PlanVersionComparison } from "./plan-contract.js";
import { rowLabels } from "./plan-item-fields.js";

/**
 * Turns the server's plan comparison into what the change card shows: one
 * block per unit ("Neu", "Entfällt", "Geändert").
 *
 * Pure and free of I/O: the comparison (`compare_plan_versions`) already says
 * what changed, this only decides how it reads. Stored values (codes, numbers,
 * ids) are put in words here; a value nobody can put in words is only named as
 * changed, never shown raw.
 */
export type PlanChangeRow = {
  key: string;
  label: string;
  before: string;
  after: string;
};

export type PlanChangeGroup = {
  key: string;
  title: string;
  status: "new" | "gone" | "changed";
  /** "Sandsack-Schleppen (3 × 40 s)". */
  added: string[];
  removed: string[];
  /** Old → new. */
  rows: PlanChangeRow[];
  /** Changed, with no readable old and new value. */
  notes: string[];
};

const UNSET = "nicht gesetzt";
const PLAN_GROUP = "plan";

const FIELD_LABEL: Record<string, string> = {
  split_key: "Aufteilung",
  goal_key: "Trainingsziel",
  days_per_week: "Trainingstage pro Woche",
  // The position fields come from the register.
  ...rowLabels(),
  // Session settings.
  preferred_weekday: "Tag",
  cardio_finisher_min: "Cardio am Ende",
  // Mobility sessions (ARN-MOB).
  minutes: "Dauer",
  placement: "Platz",
  exercise_ids: "Übungen",
  // Run and cardio sessions.
  run_type: "Art",
  meters: "Strecke",
  repetitions: "Wiederholungen",
  environment: "Ort",
  level: "Stufe",
  intensity: "Intensität",
  modality: "Art",
};

export const DAY_NAME = [
  "Montag",
  "Dienstag",
  "Mittwoch",
  "Donnerstag",
  "Freitag",
  "Samstag",
  "Sonntag",
];
const DAY_SHORT = ["Mo", "Di", "Mi", "Do", "Fr", "Sa", "So"];

const WORDS: Record<string, Record<string, string>> = {
  environment: {
    outdoor: "draußen",
    treadmill: "Laufband",
    track: "Bahn",
  },
  intensity: { easy: "locker", moderate: "mittel", hard: "hart" },
  modality: {
    bike: "Rad",
    cross_trainer: "Crosstrainer",
    rowing: "Rudern",
    walking: "Gehen",
    other: "Cardio",
  },
  run_type: RUN_TYPE_NAMES,
  goal_key: GOAL_LABEL satisfies Record<TrainingGoal, string>,
  split_key: {
    ...(SPLIT_LABEL satisfies Record<Split, string>),
    // Short keys older plans carry.
    ppl: SPLIT_LABEL.push_pull_legs,
    fullbody: SPLIT_LABEL.full_body,
    full_body_3x: SPLIT_LABEL.full_body,
    upper_lower_4x: SPLIT_LABEL.upper_lower,
  },
};

/** Data structures and stored codes: never something to read. */
const RAW = /^\s*[[{]|^[a-z0-9]+(_[a-z0-9]+)+$/;

const distance = (value: string) => {
  const parts = value.split("–").map(Number);
  if (parts.some((n) => !Number.isFinite(n))) return value;
  const km = Math.max(...parts) >= 1000;
  return `${parts.map((n) => formatNumber(km ? n / 1000 : n, 2)).join("–")} ${km ? "km" : "m"}`;
};

const days = (value: string) =>
  value
    .split(", ")
    .map((d) => DAY_NAME[DAY_SHORT.indexOf(d)] ?? d)
    .join(", ");

/** One side of a change in words; null when the value cannot be shown. */
function worded(change: PlanChange, value: string | null): string | null {
  const field = change.field ?? "";
  if (value === null)
    return field === "preferred_weekday"
      ? "kein fester Tag"
      : field === "cardio_finisher_min"
        ? "keins"
        : UNSET;
  if (field === "preferred_weekday")
    return value === "kein Wunschtag" ? "kein fester Tag" : days(value);
  if (field === "placement")
    return value.startsWith("nach ") ? value : days(value);
  if (field === "minutes" || field === "cardio_finisher_min")
    return /^[\d–]+( Min\.)?$/.test(value)
      ? `${value.replace(" Min.", "")} Minuten`
      : value;
  if (field === "meters") return distance(value);
  if (field === "repetitions") return `${value} Wiederholungen`;
  if (field === "level") return `Stufe ${value}`;
  const known = WORDS[field]?.[value.toLowerCase()];
  if (known) return known;
  // Free text of the user (names, notes) stays as written.
  if (field === "notes" || field === "name" || field === "session_name")
    return value;
  return RAW.test(value) ? null : value;
}

/**
 * Mobility sessions arrive as session changes; only their label says so, and
 * it always starts with the noun. Reading it here keeps the contract's change
 * kinds as they are.
 */
const isMorning = (change: PlanChange) =>
  change.label.startsWith("Morgenroutine");

const withoutDays = (name: string) =>
  name
    .replace(
      new RegExp(
        `\\(?\\b(${[...DAY_NAME, ...DAY_SHORT].join("|")})\\b\\)?`,
        "g",
      ),
      "",
    )
    .replace(/\s+/g, " ")
    .trim();

/**
 * A name that only follows a moved day ("… (Donnerstag)" → "… (Freitag)") is
 * no change of its own: the day change says it.
 */
function carriedByDay(change: PlanChange, dayMoved: boolean) {
  if (!dayMoved || change.before === null || change.after === null)
    return false;
  const isName =
    change.kind === "session_renamed" ||
    (change.field === "placement" && change.before.startsWith("nach "));
  return isName && withoutDays(change.before) === withoutDays(change.after);
}

/**
 * An exception by the rule it lifts. The comparison carries the rule's code
 * and the scope with its ids; neither belongs on a card.
 */
function exceptionRule(change: PlanChange): string {
  return (
    PLAN_RULES.find((r) => r.code === change.field)?.text_de ??
    "Auf deinen Wunsch"
  );
}

const withDetail = (name: string, detail: string | undefined) =>
  detail ? `${name} (${detail})` : name;

const SWAPS = new Set<PlanChange["kind"]>([
  "exercise_added",
  "exercise_removed",
  "exercise_replaced",
]);

const keyOf = (change: PlanChange) =>
  change.session_name === null
    ? PLAN_GROUP
    : (change.session_id ?? change.session_name);

/** Plan first, then changed units, new ones, dropped ones. */
const ORDER = { changed: 1, new: 2, gone: 3 };

export function planChangeGroups(
  changes: readonly PlanChange[],
): PlanChangeGroup[] {
  const dayMoved = changes.some((c) => c.field === "preferred_weekday");
  const groups = new Map<string, PlanChangeGroup>();
  changes.forEach((change, index) => {
    if (carriedByDay(change, dayMoved)) return;
    const id = keyOf(change);
    const own = changes.filter((c) => keyOf(c) === id);
    // Positions move by themselves when exercises or days change.
    if (
      change.kind === "exercise_reordered" &&
      own.some((c) => SWAPS.has(c.kind))
    )
      return;
    if (
      change.kind === "session_reordered" &&
      own.some((c) => c.field === "preferred_weekday")
    )
      return;
    let group = groups.get(id);
    if (!group) {
      group = {
        key: id,
        title: change.session_name ?? "Plan",
        status: "changed",
        added: [],
        removed: [],
        rows: [],
        notes: [],
      };
      groups.set(id, group);
    }
    const key = `${index}-${change.kind}`;
    const row = (label: string, before: string, after: string) =>
      group.rows.push({ key, label, before, after });
    const position = (value: string | null) =>
      value === null ? UNSET : `Position ${value}`;
    switch (change.kind) {
      case "plan_renamed":
        row("Planname", change.before ?? UNSET, change.after ?? UNSET);
        break;
      case "session_added":
        group.status = "new";
        if (change.detail) group.added.push(...change.detail.split(" · "));
        break;
      case "session_removed":
        group.status = "gone";
        break;
      case "session_renamed":
        row("Name", change.before ?? UNSET, change.after ?? UNSET);
        break;
      case "session_reordered":
        row("Reihenfolge", position(change.before), position(change.after));
        break;
      case "exercise_added":
        group.added.push(
          withDetail(
            change.after ?? change.exercise_name ?? "Übung",
            change.detail,
          ),
        );
        break;
      case "exercise_removed":
        group.removed.push(change.before ?? change.exercise_name ?? "Übung");
        break;
      case "exercise_replaced":
        row(
          "Übung",
          change.before ?? UNSET,
          withDetail(change.after ?? UNSET, change.detail),
        );
        break;
      case "exercise_reordered":
        row(
          change.exercise_name ?? "Reihenfolge",
          position(change.before),
          position(change.after),
        );
        break;
      case "override_recorded":
        group.notes.push(`Ausnahme gespeichert: ${exceptionRule(change)}`);
        break;
      case "override_removed":
        group.notes.push(`Ausnahme entfernt: ${exceptionRule(change)}`);
        break;
      case "plan_metadata_changed":
      case "superset_changed":
      case "targets_changed":
      case "execution_changed": {
        const field =
          change.field === "placement" && isMorning(change)
            ? "Tage"
            : change.field === "placement" &&
                !change.before?.startsWith("nach ")
              ? "Tag"
              : change.kind === "superset_changed"
                ? "Supersatz"
                : (FIELD_LABEL[change.field ?? ""] ?? "Einstellung");
        const label = change.exercise_name
          ? `${change.exercise_name} · ${field}`
          : field;
        const known = (change.field ?? "") in FIELD_LABEL;
        const before = worded(change, change.before);
        const after = worded(change, change.after);
        if (
          (known || change.kind === "superset_changed") &&
          before !== null &&
          after !== null
        )
          row(label, before, after);
        else group.notes.push(`${label} geändert`);
        break;
      }
    }
  });
  return [...groups.values()].sort(
    (a, b) =>
      (a.key === PLAN_GROUP ? 0 : ORDER[a.status]) -
      (b.key === PLAN_GROUP ? 0 : ORDER[b.status]),
  );
}

/** Lines a reader sees, for the sentence that tells the chat. */
export const planChangeCount = (groups: readonly PlanChangeGroup[]) =>
  groups.reduce(
    (sum, g) =>
      sum +
      Math.max(
        g.added.length + g.removed.length + g.rows.length + g.notes.length,
        g.status === "changed" ? 0 : 1,
      ),
    0,
  );

/** Units come and go, or most exercises do: the new week says more. */
export const isRebuild = (changes: readonly PlanChange[]) =>
  changes.some(
    (c) => c.kind === "session_added" || c.kind === "session_removed",
  ) || changes.filter((c) => SWAPS.has(c.kind)).length >= 8;

/** The new week in short: one line per day. */
export function planWeekRows(
  week: NonNullable<PlanVersionComparison["week"]>,
): { key: string; label: string; value: string }[] {
  return [1, 2, 3, 4, 5, 6, 7, null].flatMap((weekday) => {
    const names = week.filter((u) => u.weekday === weekday).map((u) => u.name);
    return names.length
      ? [
          {
            key: String(weekday),
            label:
              weekday === null ? "Ohne festen Tag" : DAY_NAME[weekday - 1]!,
            value: names.join(" · "),
          },
        ]
      : [];
  });
}
