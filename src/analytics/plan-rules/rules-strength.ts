/**
 * Check rules: Übungen, Plätze, Muster, Wiederholungen (ARN-WP W3-03;
 * Handbuch 4.4, 5.3; E6 2.3, 2.5, E3-6, E3-10, G-17). The register
 * (`codes.ts`) owns class, rule id, texts and status; a rule only returns its
 * raw findings with empty texts and numbers in `data`. Derived values (slot
 * matches, leg load per weekday, the week) come from `RuleInput`; nothing
 * here recounts them. Pure and deterministic: no I/O, no clock.
 *
 * Scope: per-session findings carry `session_id` (overridable codes exactly
 * their `overridable_scope`, OR-58 Nr. 2); week findings carry `{}`. Every
 * code + scope appears once (OR-55 F1), so `data` names the first hit and
 * counts the rest.
 *
 * Notices of the planner (OR-55 F3): `pattern_week_uncovered` and
 * `slot_dropped_no_candidate` give only the hint `pattern_uncovered`, never
 * `pattern_week_missing` or `main_slot_unfilled`.
 */
import {
  candidatesFor,
  equipmentOk,
  placeOfWeekday,
  protectedAreasOf,
  startsEasy,
  tooHardFor,
} from "../planner/candidates.js";
import {
  PROTECT_AREA_MEDIUM_REPS_MIN,
  PROTECT_AREA_MEDIUM_RIR_MIN,
  PROTECT_AREA_OVERRIDE_REPS_MIN,
  PROTECT_AREA_OVERRIDE_RIR_MIN,
  REP_EXTREME_MAX,
  REP_EXTREME_MIN,
  REP_RANGES,
  REP_WIDTH_BODYWEIGHT,
  REP_WIDTH_WEIGHTED,
  REST_MIN_S,
  TARGET_RIR,
} from "../planner/constants.js";
import { traitsOf } from "../planner/exercise-traits.js";
import { isWorkingItem, legSetsOf } from "../planner/set-count.js";
import type {
  BodyArea,
  ExerciseTraits,
  Pattern,
  Place,
  PlannerExercise,
  PlanRule,
  PlanRuleCode,
  PlanUnderCheck,
  RuleInput,
  SessionTemplate,
  SessionTemplateKey,
} from "../planner/types.js";
import { STARTER_EXERCISES } from "../../shared/exercise-starter-catalog.js";
import { mainItemIds } from "./matching.js";

type Session = PlanUnderCheck["sessions"][number];
type Item = Session["items"][number];
type Raw = ReturnType<PlanRule["check"]>[number];
type Planned = NonNullable<RuleInput["scaffold"]>;
type KnownItem = Item & { traits: ExerciseTraits };

/* ----------------------------------------------------------------- Names */

/**
 * Names that are the same once a trailing letter, digit or roman numeral is
 * taken off ("Ganzkörper A/B/C", "Tag 1/2", "Push II"). The user reads and
 * says these names every day; a letter tells them nothing. The marker is
 * only a–h, 1–99 or I–V at the end of the name (C3 8.2); a single name with
 * a marker is no numbering. Taken over from `plan-quality.ts` (OR-55 F6).
 */
export function numberedNames(names: readonly string[]): string[] {
  const stem = (name: string) =>
    name
      .trim()
      .toLowerCase()
      .replace(/(?:^|[\s·:–-]+)(?:[a-h]|\d{1,2}|i{1,3}|iv|v)$/i, "")
      .trim();
  const groups = new Map<string, string[]>();
  for (const name of names) {
    const key = stem(name);
    // A name that is nothing but the marker ("A", "1") has no stem at all.
    groups.set(key, [...(groups.get(key) ?? []), name]);
  }
  return [...groups.entries()]
    .filter(
      ([key, list]) =>
        list.length > 1 && list.some((n) => n.trim().toLowerCase() !== key),
    )
    .flatMap(([, list]) => list);
}

/* ----------------------------------------------------------------- Helpers */

const finding = (
  code: PlanRuleCode,
  scope: Raw["scope"],
  data: Raw["data"],
): Raw => ({
  code,
  message_de: "",
  fix_hint_de: null,
  drawback_de: null,
  scope,
  data,
});

/** One finding per session for the positions that hit (first named, all counted). */
function perSession(
  code: PlanRuleCode,
  session: Session,
  hits: readonly Item[],
  extra: Raw["data"] = {},
): Raw[] {
  const first = hits[0];
  if (first === undefined) return [];
  return [
    finding(
      code,
      { session_id: session.session_id },
      {
        plan_item_id: first.plan_item_id,
        exercise_id: first.exercise_id,
        count: hits.length,
        ...extra,
      },
    ),
  ];
}

const byOrder = (a: Item, b: Item): number =>
  a.exercise_order - b.exercise_order ||
  (a.plan_item_id < b.plan_item_id
    ? -1
    : a.plan_item_id > b.plan_item_id
      ? 1
      : 0);

const ordered = (session: Session): Item[] => [...session.items].sort(byOrder);

/** In the catalog or an own exercise of the account (then with traits). */
const isKnown = (item: Item): item is KnownItem =>
  item.catalog.known && item.traits !== null;

/** A hold has no repetitions (U-b-42); unknown: by its stored target time. */
const isHold = (item: Item): boolean =>
  item.target_seconds !== null || item.traits?.measure === "seconds";

/** Jumps (F90): plyo pattern, jump contacts or catalog kind `plyometric`. */
const isJump = (item: Item): boolean =>
  item.catalog.kind === "plyometric" ||
  (item.traits !== null &&
    (item.traits.pattern === "plyo" || item.traits.plyo !== null));

const isPowerOrPlyo = (item: Item): boolean =>
  isJump(item) ||
  item.catalog.kind === "power" ||
  item.traits?.pattern === "power";

/**
 * Grundübung (R-F28-04): isolation is only `mechanic === "isolation"`;
 * jumps and power lifts count as compound (C3 8.2).
 */
const isCompound = (item: KnownItem): boolean =>
  item.traits.compound ||
  item.traits.pattern === "plyo" ||
  item.traits.pattern === "power" ||
  item.traits.plyo !== null;

/**
 * Isolation only with a known mechanic (OR-65 F3). An own exercise (derived
 * traits) carries `compound: false` for `isolation` and for `null` alike;
 * unknown is neither compound nor isolation, so it counts for no rule.
 */
const isIsolation = (item: KnownItem): boolean =>
  !item.traits.derived && !isCompound(item);

/**
 * Equipment that only carries the body (bars, bench, box); an exercise that
 * needs nothing else is bodyweight (F39, F88, U-a-22). Bands are a load.
 */
const BODY_ONLY_EQUIPMENT: ReadonlySet<string> = new Set([
  "pull_up_bar",
  "dip_bars",
  "bench",
  "box",
]);
const isBodyweight = (item: Item): boolean =>
  item.catalog.needs.every((need) => BODY_ONLY_EQUIPMENT.has(need));

/** A valid repetition range (U-a-22): both set, positive, min ≤ max. */
const validRange = (
  item: Item,
): item is Item & { reps_min: number; reps_max: number } =>
  item.reps_min !== null &&
  item.reps_max !== null &&
  item.reps_min > 0 &&
  item.reps_max > 0 &&
  item.reps_min <= item.reps_max;

/** Bound session templates by plan session id ("s:<session_key>" → session_id). */
function templatesOf(scaffold: Planned | null): Map<string, SessionTemplate> {
  const out = new Map<string, SessionTemplate>();
  if (scaffold === null) return out;
  for (const [key, sessionId] of Object.entries(scaffold.bindings)) {
    if (!key.startsWith("s:") || out.has(sessionId)) continue;
    const template = scaffold.template.sessions.find(
      (s) => s.session_key === key.slice(2),
    );
    if (template !== undefined) out.set(sessionId, template);
  }
  return out;
}

/**
 * Strength beginner (A-14, R-F37-04, R-F90-06): the scaffold's resolved
 * level first, as `levelsOf` in `rules-week.ts`, also with `profile = null`;
 * without a scaffold the profile (R-F1-08, U-b-37: unknown or
 * `last_training = never` is a beginner); without both the level is unknown
 * (OR-65 F4). Deliberately the stricter variant of `levelsOf` (OR-78): a
 * scaffold level `null` counts as beginner (like the planner, OR-65 F5), and
 * no module condition applies, since these rules only look at strength
 * positions that exist.
 */
function isBeginner(input: RuleInput): boolean {
  const { scaffold, profile } = input;
  if (scaffold !== null)
    return (
      scaffold.template.levels.strength === null ||
      scaffold.template.levels.strength === "beginner"
    );
  if (profile === null) return false;
  return (
    profile.strength_level === null ||
    profile.strength_level === "beginner" ||
    profile.strength_last_training === "never"
  );
}

/* ----------------------------------------------------------------- Data rules */

/** `unknown_exercise` (R-F75-10), `unknown_sets`, `unknown_muscle` (R-F79-01). */
const DATA_RULE: PlanRule = {
  codes: ["unknown_exercise", "unknown_sets", "unknown_muscle"],
  check(input) {
    return input.plan.sessions.flatMap((session) => [
      // Own exercises of the account are known (catalog.known), never unknown.
      ...perSession(
        "unknown_exercise",
        session,
        session.items.filter((item) => !item.catalog.known),
      ),
      ...perSession(
        "unknown_sets",
        session,
        session.items.filter((item) => item.sets === null),
      ),
      ...perSession(
        "unknown_muscle",
        session,
        session.items.filter(
          (item) => isKnown(item) && item.primary_muscles.length === 0,
        ),
      ),
    ]);
  },
};

/** `session_names_numbered` (R-F75-14): one finding for the whole plan. */
const NAMES_RULE: PlanRule = {
  codes: ["session_names_numbered"],
  check(input) {
    const names = numberedNames(input.plan.sessions.map((s) => s.session_name));
    if (names.length === 0) return [];
    return [
      finding(
        "session_names_numbered",
        {},
        {
          names: names.join(", "),
          count: names.length,
        },
      ),
    ];
  },
};

/* ----------------------------------------------------------------- Profile choices */

/** A catalog row for the planner's equipment check (only `needs` counts). */
const asExercise = (item: Item): PlannerExercise => ({
  exercise_id: item.exercise_id,
  name_de: "",
  status: "active",
  family_key: "",
  muscle_group: "",
  primary_muscles: [...item.primary_muscles],
  secondary_muscles: [...item.secondary_muscles],
  mechanic: null,
  kind: item.catalog.kind,
  level: item.catalog.level,
  needs: [...item.catalog.needs],
  default_execution_mode: item.catalog.execution_mode,
});

/**
 * `avoided_exercise` (R-F32-03, R-F75-07), `equipment_impossible`
 * (R-F32-02, R-F75-08), `equipment_missing` (R-F79), `preferred_not_placed`
 * (R-F31-03). Equipment: the planner's own check (`equipmentOk`). With
 * `mixed` and no known place the smallest common set applies (home, F107);
 * a lack there is hard like at a known place (A-8, OR-65 F2 as written): a
 * gym day elsewhere does not make it a hint, since the session is not bound
 * to it. `equipment_missing` stays in the register for a substitute the
 * place offers (5.3); the check has no such case left.
 */
const CHOICE_RULE: PlanRule = {
  codes: [
    "avoided_exercise",
    "equipment_impossible",
    "equipment_missing",
    "preferred_not_placed",
  ],
  check(input) {
    const profile = input.profile;
    if (profile === null) return [];
    const avoided = new Set(profile.avoided_exercise_ids);
    const out: Raw[] = [];
    for (const session of input.plan.sessions) {
      out.push(
        ...perSession(
          "avoided_exercise",
          session,
          session.items.filter((item) => avoided.has(item.exercise_id)),
        ),
      );
      const place = placeOfWeekday(profile, session.weekday);
      // An unknown place plans with the smallest common set (home, F107):
      // `equipmentOk(null)` is that check, and a missing device is hard
      // (A-8, OR-65 F2).
      const lacking = session.items.filter(
        (item) =>
          item.catalog.known && !equipmentOk(asExercise(item), place, profile),
      );
      out.push(...perSession("equipment_impossible", session, lacking));
    }
    const placed = new Set(
      input.plan.sessions.flatMap((s) => s.items.map((i) => i.exercise_id)),
    );
    const missing = profile.preferred_exercise_ids.filter(
      (id) => !placed.has(id) && !avoided.has(id),
    );
    if (missing.length > 0)
      out.push(
        finding(
          "preferred_not_placed",
          {},
          {
            exercise_id: missing[0] as string,
            exercise_ids: missing.join(","),
            count: missing.length,
          },
        ),
      );
    return out;
  },
};

/* ----------------------------------------------------------------- Protected areas */

/**
 * `protect_area_high_load` (R-F32-04, R-F72-09: reviewed `high` only),
 * `protect_area_high_load_unreviewed` (E3-10: unreviewed `high`),
 * `protect_area_medium_intensity` (R-F72-03, G-17: `medium` with too little
 * reserve or too few repetitions; RIR floor per role after F35; A-10,
 * R-F72-09: also a reviewed `high` exercise below the conditions of an
 * override, RIR `PROTECT_AREA_OVERRIDE_RIR_MIN` and
 * `PROTECT_AREA_OVERRIDE_REPS_MIN` repetitions, so the hint stays once the
 * block is overridden). An exercise of the active plan
 * (`context.trained_item_ids`) never blocks: an area named later must not
 * keep the user from editing the plan, so it is said as the unreviewed hint.
 */
const PROTECT_RULE: PlanRule = {
  codes: [
    "protect_area_high_load",
    "protect_area_high_load_unreviewed",
    "protect_area_medium_intensity",
  ],
  check(input) {
    if (input.profile === null) return [];
    const areas = protectedAreasOf(input.profile);
    if (areas.length === 0) return [];
    const areaWith = (
      item: Item,
      test: (load: { level: "medium" | "high"; reviewed: boolean }) => boolean,
    ): BodyArea | null =>
      areas.find((area) => {
        const load = item.traits?.area_load[area];
        return load !== undefined && test(load);
      }) ?? null;
    const rirFloor = (item: Item): number =>
      item.role === "accessory"
        ? TARGET_RIR.accessory.protect_area
        : PROTECT_AREA_MEDIUM_RIR_MIN;
    const tooHard = (item: Item): boolean =>
      !isHold(item) &&
      (item.target_rir === null ||
        item.target_rir < rirFloor(item) ||
        item.reps_min === null ||
        item.reps_min < PROTECT_AREA_MEDIUM_REPS_MIN);
    // A-10, R-F72-09: a reviewed `high` exercise kept by an override still
    // wants RIR ≥ 3 and at least 10 repetitions; harder is the hint.
    const tooHardKept = (item: Item): boolean =>
      !isHold(item) &&
      (item.target_rir === null ||
        item.target_rir < PROTECT_AREA_OVERRIDE_RIR_MIN ||
        item.reps_min === null ||
        item.reps_min < PROTECT_AREA_OVERRIDE_REPS_MIN);
    const intensityHit = (item: Item): BodyArea | null =>
      areaWith(item, (l) => l.level === "medium") !== null && tooHard(item)
        ? areaWith(item, (l) => l.level === "medium")
        : tooHardKept(item)
          ? areaWith(item, (l) => l.level === "high" && l.reviewed)
          : null;
    const trained = new Set(input.context.trained_item_ids ?? []);
    const out: Raw[] = [];
    for (const session of input.plan.sessions) {
      const group = (
        code: PlanRuleCode,
        test: (
          load: { level: "medium" | "high"; reviewed: boolean },
          item: Item,
        ) => boolean,
      ) => {
        const hits = session.items.filter(
          (item) => areaWith(item, (l) => test(l, item)) !== null,
        );
        const first = hits[0];
        return first === undefined
          ? []
          : perSession(code, session, hits, {
              area: areaWith(first, (l) => test(l, first)),
            });
      };
      out.push(
        ...group(
          "protect_area_high_load",
          (l, item) =>
            l.level === "high" && l.reviewed && !trained.has(item.plan_item_id),
        ),
        ...group(
          "protect_area_high_load_unreviewed",
          (l, item) =>
            l.level === "high" &&
            (!l.reviewed || trained.has(item.plan_item_id)),
        ),
      );
      const intense = session.items.filter(
        (item) => intensityHit(item) !== null,
      );
      const firstIntense = intense[0];
      if (firstIntense !== undefined)
        out.push(
          ...perSession("protect_area_medium_intensity", session, intense, {
            area: intensityHit(firstIntense),
          }),
        );
    }
    return out;
  },
};

/* ----------------------------------------------------------------- Slots and weekly patterns */

/** Weekly duty (U-a-5, R-F26-05/-07): any pattern of an entry counts. */
const dutiesOf = (strengthDays: number): Pattern[][] =>
  strengthDays === 0
    ? []
    : [
        ["squat"],
        ["hinge", "hip_extension"],
        ["push_horizontal"],
        ["pull_vertical", "pull_horizontal"],
        ...(strengthDays >= 3
          ? [["pull_vertical"] as Pattern[], ["pull_horizontal"] as Pattern[]]
          : []),
      ];

/** Soft weekly duty from three strength days on (R-F26-06). */
const softDutiesOf = (strengthDays: number): Pattern[][] =>
  strengthDays >= 3 ? [["push_vertical"], ["knee_flexion"]] : [];

/** Patterns the planner found no candidate for this week (OR-53 Nr. 2, E3-6). */
function uncoveredPatterns(input: RuleInput): Set<string> {
  const notices = [
    ...(input.scaffold?.template.notices ?? []),
    ...(input.week?.notices ?? []),
  ];
  const out = new Set<string>();
  for (const notice of notices)
    if (notice.code === "pattern_week_uncovered") {
      const patterns = notice.data.patterns;
      if (typeof patterns === "string")
        for (const p of patterns.split(",")) out.add(p.trim());
    }
  return out;
}

/** The exercise catalog with the planner's traits, for the substitute check. */
const CATALOG: readonly PlannerExercise[] = STARTER_EXERCISES.map((e) => ({
  exercise_id: e.exercise_id,
  name_de: e.name_de,
  status: "active",
  family_key: e.family_key,
  muscle_group: e.muscle_group,
  primary_muscles: [...e.primary_muscles],
  secondary_muscles: [...e.secondary_muscles],
  mechanic: e.mechanic,
  kind: e.kind,
  level: e.level,
  needs: [...e.needs],
  default_execution_mode: e.execution_mode,
}));
const CATALOG_TRAITS: ReadonlyArray<{
  exercise: PlannerExercise;
  traits: ExerciseTraits;
}> = CATALOG.map((exercise) => ({ exercise, traits: traitsOf(exercise) }));

/**
 * Is there a permissible substitute in the catalog for one of the patterns
 * (R-F75-05 "Ersatz vorhanden", R-F32-06, E3-6)? A strength exercise with
 * repetitions, not avoided, with the equipment of one of the places, no
 * `high` load in a protected area (reviewed or not, like the planner) and a
 * level the user has. Without a profile it is unknown, so it counts as there.
 */
function substituteExists(
  patterns: readonly string[],
  places: ReadonlyArray<Place | null>,
  input: RuleInput,
): boolean {
  const profile = input.profile;
  if (profile === null) return true;
  const avoided = new Set(profile.avoided_exercise_ids);
  const areas = protectedAreasOf(profile);
  const level =
    input.scaffold?.template.levels.strength ??
    profile.strength_level ??
    "beginner";
  return CATALOG_TRAITS.some(
    ({ exercise, traits }) =>
      exercise.kind === "strength" &&
      traits.measure === "reps" &&
      patterns.includes(traits.pattern) &&
      !avoided.has(exercise.exercise_id) &&
      !tooHardFor(exercise, profile, level) &&
      !areas.some((area) => traits.area_load[area]?.level === "high") &&
      places.some((place) => equipmentOk(exercise, place, profile)),
  );
}

/**
 * `main_slot_unfilled` (U-a-4, R-F26-09, R-F75-04, R-F80-08): a required
 * main or secondary slot of the scaffold without a position of its session
 * whose exercise fits the slot's patterns, while the slot has a candidate.
 * `pattern_week_missing` (U-a-5, R-F26-05, R-F75-05, R-F64-05) and
 * `week_pattern_soft` (R-F26-06) over the full strength sessions (no
 * `runner_strength`, G-12; no holds, E3 1.1). `pattern_uncovered`
 * (R-F88-05/-06, R-F32-06, E3-6) where no substitute exists: a missing
 * weekly pattern without a catalog substitute at the week's places or named
 * by `pattern_week_uncovered`, an unfilled slot without a candidate, a slot
 * the planner dropped (`slot_dropped_no_candidate`) whose pattern its
 * session lacks (OR-55 F3).
 */
const PATTERN_RULE: PlanRule = {
  codes: [
    "main_slot_unfilled",
    "pattern_week_missing",
    "week_pattern_soft",
    "pattern_uncovered",
  ],
  check(input) {
    const out: Raw[] = [];
    const templates = templatesOf(input.scaffold);
    const sessionOfItem = new Map<string, string>();
    const itemsById = new Map<string, Item>();
    for (const session of input.plan.sessions)
      for (const item of session.items) {
        sessionOfItem.set(item.plan_item_id, session.session_id);
        itemsById.set(item.plan_item_id, item);
      }
    const suggestFor = (patterns: readonly string[]) =>
      patterns.some((p) => p.startsWith("pull_")) ? "band_or_bar" : null;

    // Weekly patterns over the full strength sessions.
    const full = input.plan.sessions.filter(
      (s) =>
        s.items.length > 0 &&
        templates.get(s.session_id)?.supplementary !== true,
    );
    const present = new Set<string>(
      full.flatMap((s) =>
        s.items
          .filter((item) => isKnown(item) && !isHold(item))
          .map((item) => (item as KnownItem).traits.pattern),
      ),
    );
    const profile = input.profile;
    const places =
      profile === null
        ? [null]
        : [...new Set(full.map((s) => placeOfWeekday(profile, s.weekday)))];
    const missing = (duties: Pattern[][]) =>
      duties.filter((need) => !need.some((p) => present.has(p)));
    const named = uncoveredPatterns(input);
    const noSubstitute = (need: Pattern[]) =>
      need.every((p) => named.has(p)) || !substituteExists(need, places, input);
    const missingHard = missing(dutiesOf(full.length));
    const blocked = missingHard.filter((need) => !noSubstitute(need));
    const noCandidate = missingHard.filter(noSubstitute);
    const list = (needs: Pattern[][]) =>
      needs.map((n) => n.join("|")).join(",");
    if (blocked.length > 0)
      out.push(
        finding(
          "pattern_week_missing",
          {},
          {
            patterns: list(blocked),
            count: blocked.length,
          },
        ),
      );
    const weekUncovered = new Set<string>(noCandidate.flat());
    if (noCandidate.length > 0)
      out.push(
        finding(
          "pattern_uncovered",
          {},
          {
            patterns: list(noCandidate),
            count: noCandidate.length,
            suggest: suggestFor(noCandidate.flat()),
          },
        ),
      );
    const missingSoft = missing(softDutiesOf(full.length));
    if (missingSoft.length > 0)
      out.push(
        finding(
          "week_pattern_soft",
          {},
          {
            patterns: list(missingSoft),
            count: missingSoft.length,
          },
        ),
      );

    // Slots of the scaffold.
    for (const session of input.plan.sessions) {
      const template = templates.get(session.session_id);
      if (template === undefined) continue;
      const onSlot = new Map<string, Item[]>();
      for (const match of input.matches) {
        if (match.slot_id === null) continue;
        if (sessionOfItem.get(match.plan_item_id) !== session.session_id)
          continue;
        const item = itemsById.get(match.plan_item_id);
        if (item !== undefined)
          onSlot.set(match.slot_id, [
            ...(onSlot.get(match.slot_id) ?? []),
            item,
          ]);
      }
      const unfilled = template.slots.filter(
        (slot) =>
          slot.required &&
          slot.role !== "accessory" &&
          // An unknown exercise is blocked by unknown_exercise, not here.
          !(onSlot.get(slot.slot_id) ?? []).some(
            (item) =>
              !isKnown(item) ||
              slot.filter.patterns.includes(item.traits.pattern),
          ),
      );
      const withCandidate = unfilled.filter(
        (slot) =>
          profile === null ||
          candidatesFor(slot, profile, CATALOG, []).length > 0,
      );
      const first = withCandidate[0];
      if (first !== undefined)
        out.push(
          finding(
            "main_slot_unfilled",
            { session_id: session.session_id },
            {
              slot_id: first.slot_id,
              pattern: first.pattern,
              role: first.role,
              count: withCandidate.length,
            },
          ),
        );
      const lost = unfilled.find(
        (slot) =>
          !withCandidate.includes(slot) &&
          !slot.filter.patterns.every((p) => weekUncovered.has(p)),
      );
      if (lost !== undefined)
        out.push(
          finding(
            "pattern_uncovered",
            { session_id: session.session_id },
            {
              slot_id: lost.slot_id,
              patterns: lost.filter.patterns.join("|"),
              count: 1,
              suggest: suggestFor(lost.filter.patterns),
            },
          ),
        );
    }

    // Slots the planner dropped without a candidate (OR-55 F3).
    if (input.scaffold !== null) {
      const sessionByKey = new Map<string, Session>();
      for (const session of input.plan.sessions) {
        const template = templates.get(session.session_id);
        if (template !== undefined && !sessionByKey.has(template.session_key))
          sessionByKey.set(template.session_key, session);
      }
      for (const notice of input.scaffold.template.notices) {
        if (notice.code !== "slot_dropped_no_candidate") continue;
        const slotId = notice.data.slot_id;
        const pattern = notice.data.pattern;
        if (typeof slotId !== "string" || typeof pattern !== "string") continue;
        const key = slotId.slice(0, Math.max(0, slotId.lastIndexOf("-")));
        const session = sessionByKey.get(key);
        if (session === undefined) continue;
        const has = session.items.some(
          (item) => isKnown(item) && item.traits.pattern === pattern,
        );
        if (!has && !weekUncovered.has(pattern))
          out.push(
            finding(
              "pattern_uncovered",
              { session_id: session.session_id },
              {
                slot_id: slotId,
                patterns: pattern,
                count: 1,
                suggest: suggestFor([pattern]),
              },
            ),
          );
      }
    }
    return out;
  },
};

/* ----------------------------------------------------------------- Session structure */

/**
 * Light templates where isolation may outweigh compounds (R-F28-02); the
 * supplementary `runner_strength` session is no full strength session (G-12).
 */
const ISOLATION_OK_TEMPLATES: ReadonlySet<SessionTemplateKey> = new Set([
  "fb_light",
  "lower_light",
  "legs_light",
  "runner_strength",
]);

/** Leg days of the scaffold (`leg_day_accessory`); a full-body day is none. */
const LEG_DAY_TEMPLATES: ReadonlySet<SessionTemplateKey> = new Set([
  "lower_heavy",
  "legs_heavy",
  "lower_light",
  "legs_light",
]);

/** A heavy main lift: the rep range of the strength goal's main lift (F37, R-F93-08 "über 80 %"). */
const HEAVY_MAIN_REPS_MAX = REP_RANGES.strength.main[1];

const isLegDayAccessory = (item: KnownItem): boolean =>
  item.traits.pattern === "core" ||
  (item.traits.pattern === "isolation_upper" &&
    item.traits.isolation_group === "shoulder");

const countedOf = (item: Item) => ({
  exercise_id: item.exercise_id,
  sets: item.sets,
  target_rir: item.target_rir,
  reps_max: item.reps_max,
  target_seconds: item.target_seconds,
  warmup_drill: false,
});

/**
 * `no_compound` (R-F28-04), `compound_lt_isolation` (R-F28-02),
 * `main_not_first` (R-F29-05), `main_in_superset` (R-F36-06, strength goal),
 * `leg_day_accessory` (R-F79: core or shoulder isolation on a leg day that
 * is not light; a leg day is a leg template of the scaffold, without one a
 * session with at least half leg sets),
 * `warmup_sets_skipped_heavy_main` (R-F93-08: a heavy main lift on a slot
 * without warm-up sets; the position's own `warmup_sets` before the slot's).
 */
const SESSION_RULE: PlanRule = {
  codes: [
    "no_compound",
    "compound_lt_isolation",
    "main_not_first",
    "main_in_superset",
    "leg_day_accessory",
    "warmup_sets_skipped_heavy_main",
  ],
  check(input) {
    const out: Raw[] = [];
    const templates = templatesOf(input.scaffold);
    const slotOf = new Map(
      input.matches.map((m) => [m.plan_item_id, m.slot_id] as const),
    );
    const slotsById = new Map(
      (input.scaffold?.template.sessions ?? []).flatMap((s) =>
        s.slots.map((slot) => [slot.slot_id, slot] as const),
      ),
    );
    const strengthGoal = input.profile?.primary_goal === "strength";
    // A-4: the main lift is the position on a main slot (matching), the
    // stored role only besides it.
    const mains = mainItemIds(input);
    const isMain = (item: Item) => mains.has(item.plan_item_id);
    for (const session of input.plan.sessions) {
      const items = ordered(session);
      const known = items.filter(isKnown);
      const template = templates.get(session.session_id);

      // Compounds; an unknown exercise leaves it open (unknown_exercise blocks).
      // The supplementary runner session has runner slots, no compound duty (G-12).
      if (known.length > 0 && known.length === items.length) {
        const compounds = known.filter(isCompound).length;
        const isolations = known.filter(isIsolation).length;
        const unknownMechanic = known.length - compounds - isolations;
        // Someone new does the bridge as their hinge: the compound steps after
        // it are held back on purpose (`aboveEasyStart`), so none is asked for.
        const easyHinge =
          input.profile !== null &&
          startsEasy(input.profile, isBeginner(input) ? "beginner" : null) &&
          known.some((i) => i.traits.pattern === "hip_extension");
        if (
          compounds === 0 &&
          !easyHinge &&
          unknownMechanic === 0 &&
          template?.supplementary !== true
        )
          out.push(
            finding(
              "no_compound",
              { session_id: session.session_id },
              {
                count: isolations,
              },
            ),
          );
        else if (
          compounds < isolations &&
          !(
            template !== undefined &&
            ISOLATION_OK_TEMPLATES.has(template.template)
          )
        )
          out.push(
            finding(
              "compound_lt_isolation",
              { session_id: session.session_id },
              {
                value: compounds,
                isolation: isolations,
              },
            ),
          );
      }

      // Main lift first, or second behind one power/plyo exercise.
      const misplaced = items.filter((item, index) => {
        if (!isMain(item)) return false;
        if (index === 0) return false;
        return !(index === 1 && isPowerOrPlyo(items[0] as Item));
      });
      out.push(
        ...perSession("main_not_first", session, misplaced, {
          position: misplaced[0] ? items.indexOf(misplaced[0]) + 1 : null,
        }),
      );

      // Main lift of the strength goal alone (a group of one is no superset).
      if (strengthGoal)
        out.push(
          ...perSession(
            "main_in_superset",
            session,
            items.filter(
              (item) =>
                isMain(item) &&
                item.superset_group !== null &&
                items.some(
                  (other) =>
                    other !== item &&
                    other.superset_group === item.superset_group,
                ),
            ),
          ),
        );

      // Core or shoulder isolation on a leg day.
      const working = items.filter((item) => isWorkingItem(countedOf(item)));
      const legSets = legSetsOf(working.map(countedOf), (id) => ({
        primary:
          items.find((i) => i.exercise_id === id && isKnown(i))
            ?.primary_muscles ?? [],
      }));
      const allSets = working.every((i) => i.sets !== null)
        ? working.reduce((sum, i) => sum + (i.sets as number), 0)
        : null;
      const dayLevel =
        session.weekday === null
          ? null
          : (input.leg_load_by_weekday[session.weekday]?.level ?? null);
      const legDay =
        template !== undefined
          ? LEG_DAY_TEMPLATES.has(template.template)
          : legSets !== null &&
            allSets !== null &&
            allSets > 0 &&
            legSets * 2 >= allSets;
      if (legDay && dayLevel !== "light" && dayLevel !== "none") {
        // 05.12.2026: core or shoulder work the user chose as a focus on a
        // leg day is wanted, not a finding.
        const focus = input.profile?.focus_muscle_groups ?? [];
        const extras = known.filter(
          (item) =>
            isLegDayAccessory(item) &&
            !focus.includes(
              item.traits.pattern === "core" ? "core" : "shoulders",
            ),
        );
        out.push(
          ...perSession("leg_day_accessory", session, extras, {
            kind: extras[0]?.traits.pattern === "core" ? "core" : "shoulder",
          }),
        );
      }

      // Heavy main lift on a slot without warm-up sets (planned mode only).
      out.push(
        ...perSession(
          "warmup_sets_skipped_heavy_main",
          session,
          items.filter((item) => {
            if (!isMain(item) || isHold(item)) return false;
            if (item.reps_max === null || item.reps_max > HEAVY_MAIN_REPS_MAX)
              return false;
            const slotId = slotOf.get(item.plan_item_id) ?? null;
            const slot = slotId === null ? undefined : slotsById.get(slotId);
            if (slot === undefined) return false;
            // OR-67 W2-09f: the position's own warm-up sets come first (OR-65
            // W2-09e g, as evaluate.ts counts the time), else the slot's.
            return (item.warmup_sets ?? slot.warmup_sets) === 0;
          }),
        ),
      );
    }
    return out;
  },
};

/* ----------------------------------------------------------------- Dose per position */

/**
 * `rep_range_missing` (R-F34-03, U-a-22), `wide_rep_range` (R-F80-10,
 * U-a-22: width outside `REP_WIDTH_*`), `rep_range_extreme` (R-F34-04:
 * weighted only), `rest_below_60` (R-F36-02), `rir_zero_main_lift`
 * (R-F35-02, U-a-24: main or `leg_damage: high`), `top_backoff_beginner`
 * (R-F37-04), `plyometric_beginner` (R-F90-06). Holds have no repetitions
 * and no RIR (U-b-42).
 */
const DOSE_RULE: PlanRule = {
  codes: [
    "rep_range_missing",
    "wide_rep_range",
    "rep_range_extreme",
    "rest_below_60",
    "rir_zero_main_lift",
    "top_backoff_beginner",
    "plyometric_beginner",
  ],
  check(input) {
    const beginner = isBeginner(input);
    const mains = mainItemIds(input);
    const out: Raw[] = [];
    for (const session of input.plan.sessions) {
      const items = ordered(session);
      const reps = items.filter((item) => !isHold(item));
      out.push(
        ...perSession(
          "rep_range_missing",
          session,
          reps.filter((item) => !validRange(item)),
        ),
      );
      const wide = reps.filter((item) => {
        if (!validRange(item)) return false;
        const [lo, hi] = isBodyweight(item)
          ? REP_WIDTH_BODYWEIGHT
          : REP_WIDTH_WEIGHTED;
        const width = item.reps_max - item.reps_min;
        return width < lo || width > hi;
      });
      out.push(
        ...perSession("wide_rep_range", session, wide, {
          value: wide[0]
            ? (wide[0].reps_max ?? 0) - (wide[0].reps_min ?? 0)
            : null,
        }),
      );
      out.push(
        ...perSession(
          "rep_range_extreme",
          session,
          reps.filter(
            (item) =>
              !isBodyweight(item) &&
              ((item.reps_min !== null && item.reps_min < REP_EXTREME_MIN) ||
                (item.reps_max !== null && item.reps_max > REP_EXTREME_MAX)),
          ),
        ),
      );
      const short = items.filter(
        (item) => item.rest_seconds !== null && item.rest_seconds < REST_MIN_S,
      );
      out.push(
        ...perSession("rest_below_60", session, short, {
          value: short[0]?.rest_seconds ?? null,
        }),
      );
      out.push(
        ...perSession(
          "rir_zero_main_lift",
          session,
          items.filter(
            (item) =>
              item.target_rir === 0 &&
              (mains.has(item.plan_item_id) ||
                // Unknown traits count as high damage (unknown is not 0).
                item.traits === null ||
                item.traits.leg_damage === "high"),
          ),
        ),
      );
      if (beginner) {
        out.push(
          ...perSession(
            "top_backoff_beginner",
            session,
            items.filter((item) => item.set_scheme === "top_backoff"),
          ),
          ...perSession("plyometric_beginner", session, items.filter(isJump)),
        );
      }
    }
    return out;
  },
};

export const STRENGTH_RULES: readonly PlanRule[] = [
  DATA_RULE,
  NAMES_RULE,
  CHOICE_RULE,
  PROTECT_RULE,
  PATTERN_RULE,
  SESSION_RULE,
  DOSE_RULE,
];
