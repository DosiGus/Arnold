/**
 * What belongs around a planned run: run types × runner × spared areas, the
 * bounds of the mobility catalog, and which plans have it at all.
 */
import { describe, expect, it } from "vitest";
import {
  hasDrills,
  runRoutine,
  runRoutineContext,
} from "../src/analytics/running/run-routine";
import { NO_JUMP_AREAS } from "../src/analytics/planner/candidates";
import { WARMUP_STATIC_HOLD_MAX_S } from "../src/analytics/planner/constants";
import type {
  BodyArea,
  PlannerProfile,
  StoredScaffold,
} from "../src/analytics/planner/types";
import { CORE_MOBILITY_IDS } from "../src/shared/exercise-tiers";
import { mobilityExercise } from "../src/shared/mobility-catalog";
import {
  HARD_RUN_TYPES,
  RUN_TYPES,
  type RunRoutine,
} from "../src/shared/run-contract";

type Run = NonNullable<PlannerProfile["run"]>;
const RUNNER = {
  run_level: "advanced",
  run_gap: "none",
  runs_regularly: true,
} as Partial<Run>;

/** Only the fields the routine reads. */
const scaffoldOf = (
  profile: Partial<Omit<PlannerProfile, "run">> & {
    run?: Partial<Run> | null;
  } = {},
  options: { version?: string; feet?: boolean; kind?: string } = {},
) =>
  ({
    kind: options.kind ?? "planned",
    planner_version: options.version ?? "pl-2",
    profile: {
      modules: { strength: true, running: true },
      protect_areas: [],
      protect_areas_temp: [],
      age_years: 35,
      inactive_3m: false,
      run: RUNNER,
      ...profile,
    },
    template: {
      mobility: [{ kind: "warmup", require_feet: options.feet ?? false }],
    },
  }) as unknown as StoredScaffold;

const routineOf = (
  run_type: (typeof RUN_TYPES)[number],
  scaffold = scaffoldOf(),
  more: { is_race?: boolean; after_strength?: boolean } = {},
): RunRoutine =>
  runRoutine(
    { run_type, is_race: false, after_strength: false, ...more },
    runRoutineContext(scaffold)!,
  );
const ids = (part: { items: { exercise_id: string }[] } | null) =>
  part?.items.map((i) => i.exercise_id) ?? null;

const NO_JUMPS = ["mob_ankling", "mob_butt_kicks"];
const FULL = [
  "mob_ankling",
  "mob_skipping",
  "mob_butt_kicks",
  "mob_high_knees",
  "mob_pogo",
];

describe("the routine around a run", () => {
  it("gives every run mobility before and voluntary mobility after, drills only to fast ones", () => {
    for (const type of RUN_TYPES) {
      const r = routineOf(type);
      const fast = HARD_RUN_TYPES.includes(type) || type === "strides";
      expect(ids(r.before), type).toEqual([
        "mob_leg_swing_front",
        "mob_leg_swing_side",
        "mob_hip_circles",
        "mob_ankle_circles",
      ]);
      expect(r.before!.minutes).toBe(3);
      expect(ids(r.drills), type).toEqual(fast ? FULL : null);
      expect(ids(r.after), type).toEqual([
        "mob_calf_wall",
        "mob_kneeling_hip_flexor",
        "mob_standing_hamstring",
      ]);
      expect(r.after.minutes).toBe(4);
      expect(hasDrills({ run_type: type, is_race: false })).toBe(fast);
    }
  });

  it("places the drills after easy running, never cold; a race has them too", () => {
    expect(routineOf("intervals").drills!.when).toBe("run_in");
    expect(routineOf("progression").drills!.when).toBe("easy_start");
    expect(routineOf("strides").drills!.when).toBe("strides");
    expect(routineOf("base", undefined, { is_race: true }).drills!.when).toBe(
      "run_in",
    );
  });

  it.each<[string, Parameters<typeof scaffoldOf>[0]]>([
    ["a beginner", { run: { ...RUNNER, run_level: "beginner" } }],
    ["an unknown level", { run: { ...RUNNER, run_level: null } }],
    ["a break of 3 to 12 months", { run: { ...RUNNER, run_gap: "3to12m" } }],
    ["a break of over a year", { run: { ...RUNNER, run_gap: "gt12m" } }],
    ["not running regularly", { run: { ...RUNNER, runs_regularly: false } }],
    ["three inactive months", { inactive_3m: true }],
    ["65 years and older", { age_years: 65 }],
    ["no running profile", { run: null }],
    ...NO_JUMP_AREAS.map(
      (area) =>
        [`a spared ${area}`, { protect_areas: [area] }] as [
          string,
          Parameters<typeof scaffoldOf>[0],
        ],
    ),
    ["an ankle spared for now", { protect_areas_temp: ["ankle"] }],
  ])("%s gets no drill with jumps", (_, profile) => {
    for (const type of [...HARD_RUN_TYPES, "strides"] as const) {
      const drills = routineOf(type, scaffoldOf(profile)).drills!;
      expect(ids(drills), type).toEqual(NO_JUMPS);
      for (const i of drills.items)
        expect(
          mobilityExercise(i.exercise_id)!.contacts_per_min ?? 0,
          i.exercise_id,
        ).toBe(0);
    }
  });

  it("leaves the ankle hops out where regular running is not known", () => {
    const { runs_regularly: _, ...run } = RUNNER;
    expect(ids(routineOf("intervals", scaffoldOf({ run })).drills)).toEqual(
      FULL.slice(0, -1),
    );
    // A spared shoulder does not touch the legs.
    expect(
      ids(
        routineOf("intervals", scaffoldOf({ protect_areas: ["shoulder"] }))
          .drills,
      ),
    ).toEqual(FULL);
  });

  it("without strength training the shin comes after the run", () => {
    const only = scaffoldOf({
      modules: { strength: false, running: true } as PlannerProfile["modules"],
    });
    for (const type of RUN_TYPES) {
      const { after } = routineOf(type, only);
      expect(after.items[0], type).toMatchObject({
        exercise_id: "mob_tib_raise_wall",
        seconds: 40,
        sides: 1,
      });
      expect(after.items).toHaveLength(4);
      expect(after.minutes).toBe(5);
      expect(ids(routineOf(type).after)).not.toContain("mob_tib_raise_wall");
    }
  });

  it("right after strength the user is warm: no mobility before, drills stay", () => {
    const after = { after_strength: true };
    expect(routineOf("base", undefined, after).before).toBeNull();
    const fast = routineOf("intervals", undefined, after);
    expect(fast.before).toBeNull();
    expect(ids(fast.drills)).toEqual(FULL);
  });

  it("carries the foot exercise where no mobility routine does", () => {
    const feet = scaffoldOf({}, { feet: true });
    const easy = routineOf("base", feet);
    expect(ids(easy.before)).toContain("mob_ankling");
    expect(easy.before!.minutes).toBe(3);
    expect(
      ids(routineOf("base", feet, { after_strength: true }).before),
    ).toEqual(["mob_ankling"]);
    // The drills start with the foot work already.
    expect(ids(routineOf("intervals", feet).before)).not.toContain(
      "mob_ankling",
    );
  });

  it("does not kneel on a spared knee and does not bend a spared back", () => {
    const after = (area: BodyArea) =>
      ids(routineOf("base", scaffoldOf({ protect_areas: [area] })).after);
    expect(after("knee")).toContain("mob_split_stance_hip");
    expect(after("knee")).not.toContain("mob_kneeling_hip_flexor");
    expect(after("lower_back")).toContain("mob_supine_hamstring");
    expect(after("lower_back")).not.toContain("mob_standing_hamstring");
  });

  it("stays inside the catalog in every combination, without long holds before", () => {
    const areas: (BodyArea | null)[] = [
      null,
      "ankle",
      "knee",
      "hip",
      "lower_back",
    ];
    for (const type of RUN_TYPES)
      for (const run_level of ["beginner", "advanced", null] as const)
        for (const area of areas)
          for (const feet of [true, false])
            for (const after_strength of [true, false])
              for (const is_race of [true, false]) {
                const scaffold = scaffoldOf(
                  {
                    run: { ...RUNNER, run_level },
                    protect_areas: area ? [area] : [],
                  },
                  { feet },
                );
                const r = routineOf(type, scaffold, {
                  is_race,
                  after_strength,
                });
                expect(r).toEqual(
                  routineOf(type, scaffold, { is_race, after_strength }),
                );
                for (const part of [r.before, r.drills, r.after])
                  for (const item of part?.items ?? []) {
                    const e = mobilityExercise(item.exercise_id)!;
                    expect(item.seconds).toBeGreaterThanOrEqual(e.min_s);
                    expect(item.seconds).toBeLessThanOrEqual(e.max_s);
                    expect(item.sides).toBe(e.per_side ? 2 : 1);
                    if (part !== r.after)
                      expect(
                        e.mode !== "hold" ||
                          item.seconds <= WARMUP_STATIC_HOLD_MAX_S,
                      ).toBe(true);
                    // Core exercises, but for the gentle replacements.
                    expect([
                      ...CORE_MOBILITY_IDS,
                      "mob_split_stance_hip",
                      "mob_supine_hamstring",
                    ]).toContain(item.exercise_id);
                  }
                if (r.drills) {
                  expect(r.drills.minutes).toBeGreaterThanOrEqual(2);
                  expect(r.drills.minutes).toBeLessThanOrEqual(3);
                }
              }
  });
});

describe("which plans have a routine", () => {
  it("only plans of planner pl-2 on; own, imported and old plans have none", () => {
    expect(runRoutineContext(null)).toBeNull();
    expect(runRoutineContext(undefined)).toBeNull();
    expect(runRoutineContext(scaffoldOf({}, { kind: "analysis" }))).toBeNull();
    expect(runRoutineContext(scaffoldOf({}, { version: "pl-1" }))).toBeNull();
    expect(
      runRoutineContext(scaffoldOf({}, { version: "pl-2" })),
    ).not.toBeNull();
    expect(
      runRoutineContext(scaffoldOf({}, { version: "pl-10" })),
    ).not.toBeNull();
  });
});
