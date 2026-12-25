/**
 * W3-09c (ARN-WP, OR-73): planner findings of the Fable review W3
 * (GUTACHTEN-W3-teil-B): B-01 one name per session, B-04 a wish never takes
 * a weekly pattern and the default fill is the planner's representative,
 * B-05 short sessions never above 1.40, B-06 no group above 20 weekly sets,
 * B-08 the candidate lists keep the plan inside its check, R-F70-04 a
 * beginner's group that stays below two sessions is said
 * (`group_frequency_unreachable`), OR-71 a run the single-run cap
 * shortens is `downgraded`. Profiles come from the W3-05 generator; no test
 * relies on fixed planner numbers.
 */
import { describe, expect, test } from "vitest";
import { candidatesFor } from "../src/analytics/planner/candidates";
import { traitsOf } from "../src/analytics/planner/exercise-traits";
import {
  SHORT_SESSION_MAX_MIN,
  SHORT_SESSION_MAX_RATIO,
  TIME_OVERRIDABLE_ABOVE,
  WEEKLY_SETS_CAP_FOCUS,
  WEEKLY_SETS_HARD_CAP_NO_WISH,
} from "../src/analytics/planner/constants";
import {
  distinctSessionNames,
  structuralFrequencyGaps,
} from "../src/analytics/planner/template-slots";
import type {
  PlannerProfile,
  PlannerState,
  WeekTemplate,
} from "../src/analytics/planner/types";
import { planWeek, standardStateFor } from "../src/analytics/planner/week";
import { numberedNames } from "../src/analytics/plan-rules/rules-strength";
import { newTrackerDataset } from "../src/server/account/catalog";
import { buildPlanFromPicks } from "../src/server/plan/build-from-picks";
import { catalogForPlanner } from "../src/server/plan/planner-profile";
import { buildStoredScaffold } from "../src/server/plan/scaffold";
import { mulberry32 } from "./analytics-running-week-helpers";
import {
  blocking,
  evaluate,
  has,
  swapTo,
  type PlanCase,
} from "./analytics-plan-rules-fixtures";
import {
  CATALOG,
  MON,
  RUN,
  plan,
  withRun,
} from "./analytics-week-planner-fixtures";
import {
  beginnerOf,
  modeOf,
  randomProfileOf,
  tryCase,
} from "./fixtures/plan-rules-v2-profiles";

const caseOf = (
  i: number,
  over: Partial<PlannerProfile> = {},
): PlanCase | null =>
  tryCase(
    `free-${i}`,
    { ...randomProfileOf("free", i), ...over },
    null,
    modeOf(i),
  );

const casesOf = (
  n: number,
  over: (p: PlannerProfile) => Partial<PlannerProfile> = () => ({}),
): PlanCase[] => {
  const out: PlanCase[] = [];
  for (let i = 0; i < n; i++) {
    const base = randomProfileOf("free", i);
    const c = tryCase(`free-${i}`, { ...base, ...over(base) }, null, modeOf(i));
    if (c !== null) out.push(c);
  }
  return out;
};

const traitsById = (id: string | null | undefined) =>
  traitsOf(CATALOG.find((e) => e.exercise_id === id)!);
const listOf = (c: PlanCase, slot: Parameters<typeof candidatesFor>[0]) =>
  candidatesFor(slot, c.scaffold.profile, CATALOG, []).map(
    (k) => k.exercise_id,
  );

const blockCodes = (c: PlanCase) =>
  new Set(blocking(evaluate(c, c.plan)).map((f) => f.code));

const SWEEP = casesOf(300);

/** OR-108: the planned time of the strength block (planned_min minus the optional extras). */
const strengthMinOf = (s: {
  planned_min: number | null;
  cardio_finisher_min: number | null;
  mobility_after_min: number | null;
  combine_run_min: number | null;
}): number =>
  (s.planned_min ?? 0) -
  (s.cardio_finisher_min ?? 0) -
  (s.mobility_after_min ?? 0) -
  (s.combine_run_min === null ? 0 : s.combine_run_min + 5);

describe("B-01: every session of the week has its own name", () => {
  test("a template name used twice takes the weekday, never a number", () => {
    const c = caseOf(0)!;
    const names = c.scaffold.template.sessions.map((s) => s.name_de);
    expect(new Set(names).size).toBe(names.length);
    expect(numberedNames(names)).toEqual([]);
    expect(
      names.some((n) =>
        / (Montag|Dienstag|Mittwoch|Donnerstag|Freitag|Samstag|Sonntag)$/.test(
          n,
        ),
      ),
    ).toBe(true);
    expect(has(evaluate(c, c.plan), "session_names_numbered")).toBe(false);
  });

  test("unique names stay as they are; a name without weekday is left to the server", () => {
    const out = distinctSessionNames([
      { name_de: "Oberkörper", weekday: 1 },
      { name_de: "Beine", weekday: 2 },
      { name_de: "Oberkörper", weekday: 4 },
      { name_de: "Drücken", weekday: null },
    ]);
    expect(out.map((s) => s.name_de)).toEqual([
      "Oberkörper Montag",
      "Beine",
      "Oberkörper Donnerstag",
      "Drücken",
    ]);
  });

  test("sweep, also with split upper/lower: names unique and never numbered", () => {
    for (const c of [
      ...SWEEP,
      ...casesOf(150, () => ({ split: "upper_lower" })),
    ]) {
      const names = c.scaffold.template.sessions.map((s) => s.name_de);
      expect(new Set(names.map((n) => n.toLowerCase())).size, c.id).toBe(
        names.length,
      );
      expect(numberedNames(names), c.id).toEqual([]);
    }
  });
});

describe("B-04: a wish never takes a weekly pattern; the default fill is the representative", () => {
  for (const [id, wish] of [
    [38, "pull-up"],
    [1, "dumbbell-row"],
  ] as const)
    test(`free-${id} with the wish ${wish}: no pattern_week_missing`, () => {
      const c = caseOf(id, { preferred_exercise_ids: [wish] })!;
      expect(blockCodes(c).has("pattern_week_missing")).toBe(false);
    });

  test("wishes pull-up and dumbbell-row over 150 profiles: no pattern_week_missing", () => {
    for (const wish of ["pull-up", "dumbbell-row"])
      for (const c of casesOf(150, () => ({ preferred_exercise_ids: [wish] })))
        expect(
          blockCodes(c).has("pattern_week_missing"),
          `${c.id} ${wish}`,
        ).toBe(false);
  });

  test("the first candidate of every slot is its representative; no exercise twice in a session", () => {
    for (const c of SWEEP)
      for (const session of c.scaffold.template.sessions) {
        for (const slot of session.slots)
          expect(
            candidatesFor(slot, c.scaffold.profile, CATALOG, [])[0]
              ?.exercise_id,
            `${c.id} ${slot.slot_id}`,
          ).toBe(slot.representative_id);
        const ids = session.slots.map((s) => s.representative_id);
        expect(new Set(ids).size, `${c.id} ${session.session_key}`).toBe(
          ids.length,
        );
      }
  });

  test("main and secondary slots with two patterns list only their own pattern", () => {
    let seen = 0;
    for (const c of SWEEP)
      for (const session of c.scaffold.template.sessions)
        for (const slot of session.slots) {
          const [own] = slot.filter.patterns;
          if (
            slot.role === "accessory" ||
            slot.runner_slot_type !== null ||
            slot.filter.patterns.length !== 2 ||
            slot.pattern !== own
          )
            continue;
          seen += 1;
          for (const id of listOf(c, slot))
            expect(
              traitsById(id).pattern,
              `${c.id} ${slot.slot_id} ${id}`,
            ).toBe(own);
        }
    expect(seen).toBeGreaterThan(50);
  });
});

describe("B-05: a short session is never planned above its block limit", () => {
  const limitOf = (budget: number) =>
    budget <= SHORT_SESSION_MAX_MIN
      ? SHORT_SESSION_MAX_RATIO
      : TIME_OVERRIDABLE_ABOVE;

  test("free-8 with 20 minutes and no supersets: no time_budget_exceeded", () => {
    const c = caseOf(8, { session_minutes: 20, supersets_allowed: false })!;
    // planned_min is whole minutes (rounded up); the ratio is not.
    for (const s of c.scaffold.template.sessions)
      expect(strengthMinOf(s), s.session_key).toBeLessThanOrEqual(
        Math.ceil(limitOf(s.budget_min) * s.budget_min),
      );
    expect(blockCodes(c).has("time_budget_exceeded")).toBe(false);
  });

  for (const minutes of [20, 21, 22])
    test(`${minutes} minutes without supersets over 200 profiles: no time_budget_exceeded`, () => {
      for (const c of casesOf(200, () => ({
        session_minutes: minutes,
        supersets_allowed: false,
      }))) {
        expect(blockCodes(c).has("time_budget_exceeded"), c.id).toBe(false);
        for (const s of c.scaffold.template.sessions)
          if (s.budget_min > 0 && s.planned_min !== null)
            expect(
              strengthMinOf(s),
              `${c.id} ${s.session_key}`,
            ).toBeLessThanOrEqual(
              Math.ceil(limitOf(s.budget_min) * s.budget_min),
            );
      }
    });
});

describe("B-05: the places of a superset are neighbours", () => {
  test("free-41/303/963 with split upper/lower at 20 minutes: no time_budget_exceeded", () => {
    // free-41 now has seven days (a conflict, no plan); the others still plan.
    let checked = 0;
    for (const id of [41, 303, 963]) {
      const c = caseOf(id, { split: "upper_lower" });
      if (c === null) continue;
      checked += 1;
      expect(blockCodes(c).has("time_budget_exceeded"), c.id).toBe(false);
    }
    expect(checked).toBeGreaterThanOrEqual(2);
  });

  test("sweep: every superset pair sits on two neighbouring slots", () => {
    let pairs = 0;
    for (const c of [
      ...SWEEP,
      ...casesOf(200, () => ({ session_minutes: 20 })),
    ])
      for (const s of c.scaffold.template.sessions)
        for (const [a, b] of s.superset_pairs) {
          pairs += 1;
          const ia = s.slots.findIndex((x) => x.slot_id === a);
          const ib = s.slots.findIndex((x) => x.slot_id === b);
          expect(Math.abs(ia - ib), `${c.id} ${a}/${b}`).toBe(1);
        }
    expect(pairs).toBeGreaterThan(20);
  });
});

describe("B-06: no group above 20 weekly sets (32 for a chosen focus)", () => {
  for (const [id, equipment, code] of [
    [792, ["dumbbells"], "back"],
    [523, ["kettlebell", "pull_up_bar"], "arms"],
    [694, ["kettlebell", "pull_up_bar"], "arms"],
    [730, ["kettlebell", "pull_up_bar"], "arms"],
  ] as const)
    test(`free-${id} with ${equipment.join("+")}: ${code} at most 20, no weekly_sets_out_of_tolerance`, () => {
      const c = caseOf(id, { equipment: [...equipment] })!;
      expect(blockCodes(c).has("weekly_sets_out_of_tolerance")).toBe(false);
      // A chosen focus is the wish that lifts the cap of 20 (to 32).
      const focus = c.scaffold.profile.focus_muscle_groups as readonly string[];
      for (const [group, entry] of Object.entries(
        c.scaffold.template.weekly_sets,
      ))
        expect(entry!.target, `${c.id} ${group}`).toBeLessThanOrEqual(
          focus.includes(group)
            ? WEEKLY_SETS_CAP_FOCUS
            : WEEKLY_SETS_HARD_CAP_NO_WISH,
        );
    });

  test("equipment variants over 300 profiles: no weekly_sets_out_of_tolerance", () => {
    for (const equipment of [["dumbbells"], ["kettlebell", "pull_up_bar"]])
      for (const c of casesOf(300, () => ({ equipment })))
        expect(
          blockCodes(c).has("weekly_sets_out_of_tolerance"),
          `${c.id} ${equipment}`,
        ).toBe(false);
    // 600 plans: about 7 s alone, over the default limit in the full run.
  }, 60_000);
});

describe("R-F70-04: a beginner's group below two sessions is said", () => {
  const notesOf = (t: WeekTemplate) =>
    t.notices.filter((n) => n.code === "group_frequency_unreachable");
  const withoutNotes = (c: PlanCase): PlanCase => {
    const scaffold = structuredClone(c.scaffold);
    scaffold.template.notices = scaffold.template.notices.filter(
      (n) => n.code !== "group_frequency_unreachable",
    );
    return { ...c, scaffold };
  };
  const lowGroups = (c: PlanCase) =>
    evaluate(c, c.plan)
      .findings.filter((f) => f.code === "beginner_group_frequency_low")
      .map((f) => String(f.scope.muscle_group));

  test("the notice names exactly the groups the check would find, at the plan's level; with it no finding", () => {
    let found = 0;
    for (const c of [
      ...casesOf(1000),
      ...casesOf(300, () => ({
        session_minutes: 20,
        supersets_allowed: false,
      })),
    ]) {
      const notes = notesOf(c.scaffold.template);
      const without = lowGroups(withoutNotes(c)).sort();
      found += without.length;
      expect(notes.map((n) => String(n.data.group)).sort(), c.id).toEqual(
        without,
      );
      for (const n of notes) expect(n.data.required).toBe(2);
      expect(lowGroups(c), c.id).toEqual([]);
    }
    expect(found).toBeGreaterThan(0);
  }, 60_000);

  test("never for non-beginners", () => {
    for (const c of SWEEP)
      if (c.scaffold.template.levels.strength !== "beginner")
        expect(notesOf(c.scaffold.template), c.id).toEqual([]);
  });
});

describe("B-08: the candidate lists keep the plan inside its check", () => {
  test("a slot lists only exercises of its representative's measure", () => {
    for (const c of SWEEP)
      for (const session of c.scaffold.template.sessions)
        for (const slot of session.slots) {
          const hold = slot.target_seconds !== null;
          for (const id of listOf(c, slot))
            expect(
              traitsById(id).measure,
              `${c.id} ${slot.slot_id} ${id}`,
            ).toBe(hold ? "seconds" : "reps");
        }
  });

  test("B-03, planner side: any pick from the offered candidates gives a position with its target (server fill)", () => {
    const catalog = catalogForPlanner(
      newTrackerDataset("w309c-fixture-tracker"),
    );
    let positions = 0;
    for (let i = 0; i < 300; i++) {
      let built;
      try {
        built = buildStoredScaffold({
          profile: randomProfileOf("free", i),
          mode: modeOf(i),
          catalog,
          plan_start_local: "2026-12-07",
          now: new Date("2026-12-07T09:00:00Z"),
        });
      } catch {
        continue;
      }
      if (built.status !== "ok") continue;
      const random = mulberry32(4242 + i);
      for (let round = 0; round < 2; round++) {
        const picks = built.scaffold.template.sessions.flatMap((session) =>
          session.slots.flatMap((slot) => {
            const list = candidatesFor(
              slot,
              built.scaffold.profile,
              catalog,
              [],
            );
            if (list.length === 0) return [];
            const k = list[Math.floor(random() * list.length)]!;
            return [{ slot_id: slot.slot_id, exercise_id: k.exercise_id }];
          }),
        );
        const plan = buildPlanFromPicks(built.scaffold, picks, catalog);
        expect(plan.measure_mismatch_slot_ids, `free-${i}`).toEqual([]);
        for (const session of plan.strength)
          for (const e of session.exercises) {
            positions += 1;
            const hasTarget =
              e.target_seconds !== null ||
              (e.rep_min !== null && e.rep_max !== null);
            expect(hasTarget, `free-${i} ${e.slot_id} ${e.exercise_id}`).toBe(
              true,
            );
          }
      }
    }
    expect(positions).toBeGreaterThan(1000);
  });

  test("free-384: the only compound slot of a session lists only compounds", () => {
    const c = caseOf(384)!;
    let checked = 0;
    for (const session of c.scaffold.template.sessions) {
      const compound = session.slots.filter(
        (s) => traitsById(s.representative_id).compound,
      );
      if (compound.length !== 1) continue;
      checked += 1;
      for (const id of listOf(c, compound[0]!))
        expect(traitsById(id).compound, `${session.session_key} ${id}`).toBe(
          true,
        );
    }
    expect(checked).toBeGreaterThan(0);
  });

  test("any single candidate in place of the representative: no new block (200 profiles)", () => {
    const watched = new Set([
      "pattern_week_missing",
      "no_compound",
      "leg_load_above_skeleton",
      "time_budget_exceeded",
      "rep_range_missing",
    ]);
    for (const c of casesOf(200)) {
      const before = blockCodes(c);
      c.plan.sessions.forEach((session, si) =>
        session.items.forEach((item, ii) => {
          const slot = c.scaffold.template.sessions
            .flatMap((s) => s.slots)
            .find((s) => s.slot_id === item.slot_id);
          if (slot === undefined) return;
          for (const id of listOf(c, slot).slice(1)) {
            const row = CATALOG.find((e) => e.exercise_id === id)!;
            const p = structuredClone(c.plan);
            swapTo(p.sessions[si]!.items[ii]!, row);
            const now = new Set(blocking(evaluate(c, p)).map((f) => f.code));
            for (const code of now)
              if (watched.has(code) && !before.has(code))
                expect.fail(`${c.id} ${slot.slot_id} ${id}: ${code}`);
          }
        }),
      );
    }
  }, 60_000);
});

describe("W3-09c2 (OR-79): structural frequency only, wishes said, supersets stored", () => {
  test("a group the 20-set cap would take below two sessions is no notice; one below two before the cap is", () => {
    const groups = ["back", "chest", "legs_back"] as const;
    const before = new Map<(typeof groups)[number], number>([
      ["back", 2],
      ["chest", 3],
      ["legs_back", 1],
    ]);
    const after = new Map<(typeof groups)[number], number>([
      ["back", 1],
      ["chest", 3],
      ["legs_back", 1],
    ]);
    expect(structuralFrequencyGaps(groups, before, after, 2)).toEqual([
      { group: "legs_back", sessions: 1 },
    ]);
  });

  test("beginners with full equipment over 300 profiles: a note only where the check would find the group (the cap never takes one below two)", () => {
    const gym = [
      "barbell",
      "dumbbells",
      "bench",
      "rack",
      "cable",
      "machine",
      "pull_up_bar",
    ];
    for (let i = 0; i < 300; i++) {
      const base = beginnerOf(randomProfileOf("free", i));
      const c = tryCase(
        `b-${i}`,
        { ...base, environment: "gym", equipment: gym, session_minutes: 90 },
        null,
        modeOf(i),
      );
      if (c === null) continue;
      const scaffold = structuredClone(c.scaffold);
      scaffold.template.notices = scaffold.template.notices.filter(
        (n) => n.code !== "group_frequency_unreachable",
      );
      const without = evaluate({ ...c, scaffold }, c.plan)
        .findings.filter((f) => f.code === "beginner_group_frequency_low")
        .map((f) => String(f.scope.muscle_group))
        .sort();
      const noted = c.scaffold.template.notices
        .filter((n) => n.code === "group_frequency_unreachable")
        .map((n) => String(n.data.group))
        .sort();
      expect(noted, c.id).toEqual(without);
    }
  });

  test("a wish no slot holds is said: placed or preferred_exercise_not_placed (150 profiles × 3 wishes)", () => {
    let placed = 0;
    let said = 0;
    for (const wish of ["pull-up", "dumbbell-row", "hip-thrust"])
      for (const c of casesOf(150, (base) => ({
        preferred_exercise_ids: [wish],
        // The random profile may avoid the wish; a wish is meant here.
        avoided_exercise_ids: base.avoided_exercise_ids.filter(
          (id) => id !== wish,
        ),
      }))) {
        const reps = c.scaffold.template.sessions.flatMap((s) =>
          s.slots.map((x) => x.representative_id),
        );
        const note = c.scaffold.template.notices.find(
          (n) =>
            n.code === "preferred_exercise_not_placed" &&
            n.data.exercise_id === wish,
        );
        if (reps.includes(wish)) {
          placed += 1;
          expect(note, `${c.id} ${wish}`).toBeUndefined();
        } else {
          said += 1;
          expect(note, `${c.id} ${wish}`).toBeDefined();
          expect(["weekly_pattern", "no_fitting_slot"]).toContain(
            note!.data.reason,
          );
        }
      }
    expect(placed).toBeGreaterThan(0);
    expect(said).toBeGreaterThan(0);
  }, 60_000);

  test("after adjacentSupersets: stored positions keep the pairs (neighbouring exercise_order, one superset_group)", () => {
    const catalog = catalogForPlanner(
      newTrackerDataset("w309c2-fixture-tracker"),
    );
    let pairs = 0;
    for (let i = 0; i < 300; i++) {
      let built;
      try {
        built = buildStoredScaffold({
          profile: { ...randomProfileOf("free", i), session_minutes: 25 },
          mode: modeOf(i),
          catalog,
          plan_start_local: "2026-12-07",
          now: new Date("2026-12-07T09:00:00Z"),
        });
      } catch {
        continue;
      }
      if (built.status !== "ok") continue;
      const plan = buildPlanFromPicks(built.scaffold, [], catalog);
      for (const session of built.scaffold.template.sessions) {
        const stored = plan.strength.find(
          (s) => s.session_key === session.session_key,
        );
        if (stored === undefined) continue;
        // Slot order and stored order agree.
        const order = stored.exercises.map((e) => e.slot_id);
        expect(order, `free-${i} ${session.session_key}`).toEqual(
          session.slots
            .map((x) => x.slot_id)
            .filter((id) => order.includes(id)),
        );
        for (const [a, b] of session.superset_pairs) {
          const ea = stored.exercises.find((e) => e.slot_id === a);
          const eb = stored.exercises.find((e) => e.slot_id === b);
          if (ea === undefined || eb === undefined) continue;
          pairs += 1;
          expect(
            Math.abs(ea.exercise_order - eb.exercise_order),
            `free-${i} ${a}/${b}`,
          ).toBe(1);
          expect(ea.superset_group, `free-${i} ${a}`).toBeDefined();
          expect(ea.superset_group).toBe(eb.superset_group);
        }
      }
    }
    expect(pairs).toBeGreaterThan(20);
  });
});

describe("B-04, B-08: random picks for every slot at once", () => {
  test("200 profiles × 2 rounds: no pattern_week_missing, no_compound, leg_load_above_skeleton, rep_range_missing", () => {
    const watched = [
      "pattern_week_missing",
      "no_compound",
      "leg_load_above_skeleton",
      "rep_range_missing",
    ] as const;
    let rounds = 0;
    for (const c of casesOf(200)) {
      const random = mulberry32(777 + Number(c.id.slice(5)));
      const before = blockCodes(c);
      const slots = new Map(
        c.scaffold.template.sessions.flatMap((s) =>
          s.slots.map((x) => [x.slot_id, x] as const),
        ),
      );
      for (let round = 0; round < 2; round++) {
        rounds += 1;
        const p = structuredClone(c.plan);
        for (const session of p.sessions)
          for (const item of session.items) {
            const slot = slots.get(item.slot_id ?? "");
            if (slot === undefined) continue;
            const list = listOf(c, slot);
            const id = list[Math.floor(random() * list.length)]!;
            swapTo(
              item,
              CATALOG.find((e) => e.exercise_id === id)!,
            );
          }
        const now = new Set(blocking(evaluate(c, p)).map((f) => f.code));
        for (const code of watched)
          expect(
            now.has(code) && !before.has(code),
            `${c.id} r${round} ${code}`,
          ).toBe(false);
      }
    }
    expect(rounds).toBeGreaterThan(300);
  });
});

describe("OR-71 (W3-09c2): single_run_growth counts the week's minutes", () => {
  test("a shorter longest run of the last 30 days: no single_run_growth on the planner's own runs; a stored run the user lengthened still is", () => {
    const profile = withRun(
      { days_per_week: 3 },
      {
        ...RUN,
        runs_per_week: 3,
        longest_run_4w_min: 40,
        base_minutes_per_week: 120,
      },
    );
    const base = tryCase("run-15", profile, null, "rebuild")!;
    const state: PlannerState = {
      ...standardStateFor(base.scaffold.template, MON),
      longest_30d_min: 15,
    };
    const c: PlanCase = { ...base, state };
    expect(has(evaluate(c, c.plan), "single_run_growth")).toBe(false);
    const p = structuredClone(c.plan);
    p.runs[0]!.minutes = (p.runs[0]!.minutes ?? 0) + 30;
    expect(has(evaluate(c, p), "single_run_growth")).toBe(true);
  });
});

describe("OR-71: a run the single-run cap shortens is downgraded", () => {
  test("longest run of the last 30 days 15 min: every capped run says downgraded", () => {
    const profile = withRun(
      { days_per_week: 3 },
      {
        ...RUN,
        runs_per_week: 3,
        longest_run_4w_min: 40,
        base_minutes_per_week: 120,
      },
    );
    const t = plan(profile, "rebuild");
    const standard = planWeek(t, standardStateFor(t, MON), profile);
    const state: PlannerState = {
      ...standardStateFor(t, MON),
      longest_30d_min: 15,
    };
    const w = planWeek(t, state, profile);
    const before = new Map(
      standard.days.flatMap((d) =>
        d.runs.map((r) => [r.run_slot_id, r.minutes] as const),
      ),
    );
    let capped = 0;
    for (const r of w.days.flatMap((d) => d.runs)) {
      if (r.is_race) continue;
      if (r.minutes < (before.get(r.run_slot_id) ?? 0)) {
        capped += 1;
        expect(r.downgraded, r.run_slot_id).toBe(true);
      }
    }
    expect(capped).toBeGreaterThan(0);
  });
});
