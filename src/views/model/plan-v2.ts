/**
 * What a plan from the new planning way (route v2) shows beyond the old card:
 * leg load and minutes per day, hold time in seconds, superset brackets
 * (A1/A2), own cardio units, findings with their rule text and the exceptions
 * the user asked for (W7-02). Mapping only: days, leg load and minutes come
 * from the server (scaffold, insights, check); nothing is decided here.
 * Without these fields (own or old plans) `planExtrasOf` returns null and the card
 * looks as it always did.
 */
import { OWN_CHOICE_HINTS, scopeKey } from "../../shared/plan-hint-keys.js";
import type { PlanInsights } from "../../shared/onboarding-contract.js";
import type {
  TrainingPlanCardioSession,
  TrainingPlanVersion,
  PlanValidationResult,
} from "../../shared/plan-contract.js";

export type LegLevel = "none" | "light" | "heavy";
export type WeekKind = "strength" | "run" | "mobility" | "cardio";

const DAY_NAMES = ["Mo", "Di", "Mi", "Do", "Fr", "Sa", "So"] as const;

export const LEG_TEXT: Record<LegLevel, string> = {
  none: "Keine Beinlast",
  light: "Leichte Beinlast",
  heavy: "Schwere Beinlast",
};

export const INTENSITY_TEXT: Record<
  TrainingPlanCardioSession["intensity"],
  string
> = { easy: "locker", moderate: "mittel", hard: "hart" };

export const MODALITY_TEXT: Record<
  TrainingPlanCardioSession["modality"],
  string
> = {
  bike: "Rad",
  cross_trainer: "Crosstrainer",
  rowing: "Rudern",
  walking: "Gehen",
  other: "Anderes",
};

export type DayLoad = {
  weekday: number;
  name: string;
  leg: LegLevel;
  minutes: number | null;
  /** OR-108: voluntary extras on top (mobility after strength, cardio finisher, combined run). */
  optionalMinutes: number;
  kinds: WeekKind[];
};

export type CardioUnit = {
  sessionId: string;
  name: string;
  weekday: number | null;
  minutes: number;
  intensity: TrainingPlanCardioSession["intensity"];
  modality: TrainingPlanCardioSession["modality"];
};

export type ItemExtra = { hold: string | null; superset: string | null };

export type FindingRow = {
  key: string;
  /** "Muss geändert werden", "Ausnahme möglich" or "Hinweis". */
  label: string;
  tone: "danger" | "warning" | "info";
  message: string;
  hint: string | null;
  /** Parts of the message, for merging equal sentences. */
  subject?: string;
  text?: string;
};

export type WishRow = {
  key: string;
  wording: string;
  drawback: string;
  /** The rule's text when the check still names it. */
  rule: string | null;
};

export type PlanExtras = {
  /** Seven days, Monday first; null when the server gave no leg load. */
  days: DayLoad[] | null;
  cardio: CardioUnit[];
  /** By plan_item_id; only items with a hold time or a superset. */
  items: Map<string, ItemExtra>;
  strengthOverBudget?: ReadonlyMap<string, { minutes: number; budget: number }>;
  findings: FindingRow[];
  wishes: WishRow[];
};

/** "3 × 45 s": a hold exercise is counted in seconds, never in repetitions. */
export const holdSchemeOf = (sets: number | null, seconds: number) =>
  `${sets ?? "?"} × ${seconds} s`;

/**
 * Superset brackets of one session: groups in the order they first appear
 * get the letters A, B, …; the members count 1, 2, … in plan order. A group
 * of one is no superset and gets no label.
 */
export function supersetLabelsOf(
  items: { plan_item_id: string; superset_group?: number | null }[],
): Map<string, string> {
  const groups = new Map<number, string[]>();
  for (const item of items)
    if (item.superset_group != null)
      groups.set(item.superset_group, [
        ...(groups.get(item.superset_group) ?? []),
        item.plan_item_id,
      ]);
  const out = new Map<string, string>();
  let letter = 0;
  for (const ids of groups.values()) {
    if (ids.length < 2) continue;
    const name = String.fromCharCode(65 + letter++);
    ids.forEach((id, i) => out.set(id, `${name}${i + 1}`));
  }
  return out;
}

export function cardioUnitsOf(plan: TrainingPlanVersion): CardioUnit[] {
  return (plan.cardio_sessions ?? [])
    .filter((c) => c.status === "active")
    .map((c) => ({
      sessionId: c.session_id,
      name: c.session_name,
      weekday: c.preferred_weekday ?? null,
      minutes: c.minutes,
      intensity: c.intensity,
      modality: c.modality,
    }));
}

/** "Rad · locker · 30 Min." */
export const cardioLine = (c: CardioUnit) =>
  `${MODALITY_TEXT[c.modality]} · ${INTENSITY_TEXT[c.intensity]} · ${c.minutes} Min.`;

type Finding = NonNullable<PlanValidationResult["findings"]>[number];

const FINDING_LABEL = {
  hard: { label: "Muss geändert werden", tone: "danger" },
  overridable: { label: "Ausnahme möglich", tone: "warning" },
  hint: { label: "Hinweis", tone: "info" },
} as const;

const GROUP_DE: Record<string, string> = {
  chest: "Brust",
  back: "Rücken",
  shoulders: "Schultern",
  arms: "Arme",
  legs: "Beine",
  legs_front: "Beine vorn",
  legs_back: "Beine hinten",
  glutes: "Po",
  core: "Bauch",
  calves: "Waden",
};
const WEEKDAY_DE = [
  "Montag",
  "Dienstag",
  "Mittwoch",
  "Donnerstag",
  "Freitag",
  "Samstag",
  "Sonntag",
];

/** "Rücken: " or "Freitag: ", so a standard sentence says what it is about. */
function findingSubject(f: Finding): string {
  const group = f.scope?.muscle_group;
  const day = f.scope?.weekday;
  const parts = [
    typeof group === "string" ? GROUP_DE[group] : undefined,
    typeof day === "number" ? WEEKDAY_DE[day - 1] : undefined,
  ].filter((x): x is string => !!x);
  return parts.length > 0 ? `${parts.join(", ")}: ` : "";
}

const SOFT_PATTERN_DE: Record<string, string> = {
  push_vertical: "Drücken über Kopf",
  knee_flexion: "Beinbeuger",
};

/** Numbers that make a standard sentence concrete. */
function findingDetail(f: Finding): string {
  const v = f.data?.value;
  if (f.code === "week_pattern_soft") {
    // The check wants both; only what is missing is named.
    const names = [
      ...new Set(
        String(f.data?.patterns ?? "")
          .split(/[,|]/)
          .flatMap((p) => SOFT_PATTERN_DE[p.trim()] ?? []),
      ),
    ];
    return names.length ? ` Es fehlt: ${names.join(" und ")}.` : "";
  }
  if (f.code === "hard_share_high" && typeof v === "number")
    return ` Etwa ${Math.round(v * 100)} Prozent der Laufzeit sind hart, üblich sind höchstens 15 Prozent.`;
  return "";
}

const PLURAL: [RegExp, string][] = [
  [/Diese Muskelgruppe /g, "Diese Muskelgruppen "],
  [/ liegt /g, " liegen "],
  [/ ist /g, " sind "],
];

/**
 * The same sentence twice is said once; the same sentence about several
 * muscle groups or days becomes one line ("Beine hinten und Beine vorn: …").
 */
export function compressFindings(rows: FindingRow[]): FindingRow[] {
  const groups = new Map<string, FindingRow[]>();
  for (const r of rows) {
    const k = `${r.text ?? r.message}|${r.hint ?? ""}`;
    groups.set(k, [...(groups.get(k) ?? []), r]);
  }
  return [...groups.values()].map((g) => {
    const first = g[0]!;
    const subjects = [...new Set(g.map((r) => r.subject).filter(Boolean))];
    if (subjects.length <= 1 && g.length === 1) return first;
    let text = first.text ?? first.message;
    if (subjects.length > 1)
      for (const [re, to] of PLURAL) text = text.replace(re, to);
    const list =
      subjects.length > 1
        ? `${subjects.slice(0, -1).join(", ")} und ${subjects.at(-1)}`
        : (subjects[0] ?? "");
    return { ...first, message: list ? `${list}: ${text}` : text };
  });
}

/**
 * Findings the user still has to look at, and the exceptions on record
 * (I-11): "Auf deinen Wunsch" appears only for a stored exception; a finding
 * the check calls overridden without one stays an ordinary finding.
 */
export function findingsAndWishes(
  findings: Finding[],
  overrides: NonNullable<TrainingPlanVersion["overrides"]>,
): { findings: FindingRow[]; wishes: WishRow[] } {
  const stored = new Map(
    overrides.map((o) => [`${o.code}|${scopeKey(o.scope)}`, o]),
  );
  const matched = new Set<string>();
  const rows: FindingRow[] = [];
  const ruleOf = new Map<string, string>();
  findings.forEach((f, i) => {
    const key = `${f.code}|${scopeKey(f.scope)}`;
    const wished =
      (f.status === "overridden" || f.status === "overridden_pending") &&
      stored.has(key);
    if (wished) {
      matched.add(key);
      ruleOf.set(key, f.message_de);
      return;
    }
    const cls = FINDING_LABEL[f.class];
    rows.push({
      key: `${key}#${i}`,
      label: cls.label,
      tone: cls.tone,
      message: `${findingSubject(f)}${f.message_de}${findingDetail(f)}`,
      hint: f.fix_hint_de,
      subject: findingSubject(f).replace(/: $/, ""),
      text: `${f.message_de}${findingDetail(f)}`,
    });
  });
  const wishes = overrides.map((o, i) => {
    const key = `${o.code}|${scopeKey(o.scope)}`;
    return {
      key: `${key}#${i}`,
      wording: o.user_wording,
      drawback: o.drawback_de,
      rule: ruleOf.get(key) ?? null,
    };
  });
  return { findings: compressFindings(rows), wishes };
}

/**
 * Why the stored proposal cannot be confirmed yet, in the user's words, each
 * with what to do about it; empty when nothing blocks. The same findings the
 * server refuses the confirmation for: open guard rails, then any other
 * blocking error.
 */
export function confirmBlockersOf(
  validation: PlanValidationResult | null,
): string[] {
  if (!validation || validation.valid) return [];
  const open = (validation.findings ?? []).filter(
    (f) =>
      f.class === "hard" || (f.class === "overridable" && f.status === "open"),
  );
  const lines = [
    ...open.map((f) =>
      [
        `${findingSubject(f)}${f.message_de}`,
        f.fix_hint_de,
        f.class === "overridable"
          ? "Willst du es trotzdem, sag im Chat, warum."
          : null,
      ]
        .filter(Boolean)
        .join(" "),
    ),
    ...validation.errors
      .filter((e) => e.code !== "PLAN_RULE_VIOLATION")
      .map((e) => e.message),
  ];
  return lines.length
    ? [...new Set(lines)]
    : ["Dem Plan fehlt noch etwas. Lass ihn neu erstellen."];
}

/** The seven days with leg load, minutes and kinds (own cardio included). */
export function dayLoadsOf(
  insights: PlanInsights | null,
  cardio: CardioUnit[],
): DayLoad[] | null {
  if (!insights || !insights.week.some((d) => d.leg_load !== undefined))
    return null;
  return insights.week.map((d) => ({
    weekday: d.weekday,
    name: DAY_NAMES[d.weekday - 1] ?? String(d.weekday),
    leg: d.leg_load ?? "none",
    minutes: d.minutes ?? null,
    optionalMinutes: d.optional_minutes ?? 0,
    kinds: [
      ...d.kinds,
      ...cardio
        .filter((c) => c.weekday === d.weekday)
        .map(() => "cardio" as const),
    ],
  }));
}

/** Null when the plan carries nothing of route v2. */
export function planExtrasOf(
  plan: TrainingPlanVersion | null,
  insights: PlanInsights | null,
  validation: PlanValidationResult | null = null,
  opts: {
    ownChoicesOnly?: boolean;
    /** Keys stored with the proposal (`builtInHintKeys`): hints to leave out. */
    hidden?: ReadonlySet<string>;
  } = {},
): PlanExtras | null {
  if (!plan) return null;
  const items = new Map<string, ItemExtra>();
  for (const session of plan.sessions) {
    const active = session.exercises.filter((e) => e.status === "active");
    const labels = supersetLabelsOf(active);
    for (const e of active) {
      const hold =
        e.target_seconds != null
          ? holdSchemeOf(e.target_sets, e.target_seconds)
          : null;
      const superset = labels.get(e.plan_item_id) ?? null;
      if (hold || superset) items.set(e.plan_item_id, { hold, superset });
    }
  }
  const cardio = cardioUnitsOf(plan);
  const days = dayLoadsOf(insights, cardio);
  const strengthOverBudget = new Map(
    (insights?.strength_over_budget ?? []).map(
      ({ session_id, minutes, budget }) => [session_id, { minutes, budget }],
    ),
  );
  // Two hints on the same thing with the same advice: the one with the
  // figures stays.
  const hardShare = (validation?.findings ?? []).some(
    (f) => f.code === "hard_share_high" && f.class === "hint",
  );
  const { findings, wishes } = findingsAndWishes(
    (validation?.findings ?? []).filter(
      (f) =>
        !(hardShare && f.code === "easy_share_min" && f.class === "hint") &&
        (f.class !== "hint" ||
          OWN_CHOICE_HINTS.has(f.code) ||
          (!opts.ownChoicesOnly &&
            !opts.hidden?.has(`${f.code}|${scopeKey(f.scope)}`))),
    ),
    plan.overrides ?? [],
  );
  if (
    !days &&
    !cardio.length &&
    !items.size &&
    !strengthOverBudget.size &&
    !findings.length &&
    !wishes.length
  )
    return null;
  return {
    days,
    cardio,
    items,
    findings,
    wishes,
    ...(strengthOverBudget.size ? { strengthOverBudget } : {}),
  };
}

/** The week strip's kinds per day, own cardio added as a fourth kind. */
export function stripKindsOf(
  week: WeekKind[][],
  cardio: CardioUnit[],
): WeekKind[][] {
  return week.map((kinds, i) => [
    ...kinds,
    ...cardio.filter((c) => c.weekday === i + 1).map(() => "cardio" as const),
  ]);
}

/**
 * The hints a change brought: what the check says after it and did not say
 * before, each with its way out. Without a check from before, nothing: the
 * standing hints of a plan are not news.
 */
export function broughtHints(
  before: PlanValidationResult | null | undefined,
  after: PlanValidationResult | null | undefined,
): string[] {
  if (!before || !after) return [];
  const keyOf = (f: Finding) => `${f.code}|${scopeKey(f.scope)}`;
  const had = new Set((before.findings ?? []).map(keyOf));
  return [
    ...new Set(
      (after.findings ?? [])
        .filter((f) => f.class === "hint" && !had.has(keyOf(f)))
        .map((f) =>
          [
            `${findingSubject(f)}${f.message_de}${findingDetail(f)}`,
            f.fix_hint_de,
          ]
            .filter(Boolean)
            .join(" "),
        ),
    ),
  ];
}

const RULE_TEXT_START = /^PLAN_RULE_VIOLATION: ([a-z_0-9]+): (.*)$/;

/** The rule a refused activation names, from the write error's details. */
export function ruleFromDetails(
  details: readonly string[],
): { code: string; text: string } | null {
  for (const d of details) {
    const m = RULE_TEXT_START.exec(d);
    if (m) return { code: m[1]!, text: m[2]! };
  }
  return null;
}
