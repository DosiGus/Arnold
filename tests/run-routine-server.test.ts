/**
 * The run routine through the server: a plan Arnold builds has it in the plan
 * answer, the card and the plan check; the same plan of an earlier planner
 * and a plan without scaffold stay exactly as they were. Synthetic data only.
 */
import { beforeAll, describe, expect, it } from "vitest";
import type {
  ArnoldDataset,
  ArnoldRun,
  ArnoldWorkout,
} from "../src/shared/arnold-schema-v1";
import type { TrainingPlanVersion } from "../src/shared/plan-contract";
import type { OnboardingState } from "../src/shared/onboarding-contract";
import { planUnderCheck } from "../src/server/plan/plan-under-check";
import {
  planRunRoutines,
  planRunRoutineText,
  routineOfPlannedRun,
  routineOfSession,
} from "../src/server/run/routine";
import { prescriptionTag, watchRoutine } from "../src/server/run/watch";
import { buildRunPrescription } from "../src/analytics/running/index";
import { runRoutine } from "../src/analytics/running/run-routine";
import {
  RUN_TYPES,
  RUN_WATCH_BUDGET_BYTES,
  WatchRunDetailSchema,
  jsonBytes,
  type RunType,
} from "../src/shared/run-contract";
import { cardPlanFrom } from "../src/views/model/onboarding";
import { runRoutineFolds } from "../src/views/model/run-routine";
import { MIXED, proposedPlan } from "./helpers/v2-proposal";

let state: OnboardingState;
let data: ArnoldDataset;
let plan: TrainingPlanVersion;
let chat: string;
beforeAll(async () => {
  const p = await proposedPlan(MIXED);
  state = await p.state();
  plan = state.plan!;
  data = await p.runtime.store.read();
  chat = (
    await p.runtime.plans.getPlanForChat({
      plan_version_id: plan.plan_version_id,
    })
  ).run_routines;
});
const stored = () =>
  data.plans.find((p) => p.plan_version_id === plan.plan_version_id)!;
const older = () => ({
  ...stored().week_scaffold!,
  planner_version: "pl-1",
});

describe("a plan Arnold builds from now on", () => {
  it("shows the routine of every run on the plan card, apart from its minutes", () => {
    const card = cardPlanFrom(plan, state.plan_insights, [])!;
    const runs = card.days.filter((d) => d.kind === "run");
    expect(runs.length).toBeGreaterThan(0);
    for (const run of runs) {
      expect(run.routine).toBeDefined();
      expect(runRoutineFolds(run.routine!).at(-1)!.label).toBe(
        "Danach, freiwillig",
      );
    }
    // Without the routine the card's days are the same: nothing is counted in.
    const { run_routines: _, ...insights } = state.plan_insights!;
    expect(cardPlanFrom(plan, insights, [])!.days).toEqual(
      card.days.map(({ routine: __, ...day }) => day),
    );
  });

  it("tells the chat the exercises in the plan answer", () => {
    expect(chat).toContain("Rund um die Läufe");
    expect(chat).toContain("danach freiwillig 4 Min.");
    expect(Buffer.byteLength(chat)).toBeLessThan(2_000);
  });

  it("gives the plan check the real warm-up, with the time unchanged", () => {
    const slot_ids = new Map<string, string>();
    const scaffold = stored().week_scaffold!;
    const checked = planUnderCheck(
      plan,
      { slot_ids, scaffold },
      data.exercises,
    );
    const bare = planUnderCheck(plan, { slot_ids }, data.exercises);
    const warmups = checked.mobility.filter((m) => m.kind === "warmup");
    expect(warmups.length).toBeGreaterThan(0);
    // MIXED has no mobility routine: the warm-ups carry the foot exercise.
    expect(
      warmups.some((m) => m.exercises.some((e) => e.areas.includes("feet"))),
    ).toBe(true);
    // Only what follows a session counts as its time.
    expect(warmups.every((m) => m.after_session_id === null)).toBe(true);
    expect({
      ...checked,
      mobility: checked.mobility.filter((m) => m.kind !== "warmup"),
    }).toEqual(bare);
  });

  it("belongs to a planned run, not to a finished one", () => {
    const session = data.planRunSessions.find(
      (s) => s.plan_version_id === plan.plan_version_id,
    )!;
    const workout = {
      status: "planned",
      plan_version_id: plan.plan_version_id,
      session_id: session.session_id,
      workout_date_local: "2026-12-08",
    } as ArnoldWorkout;
    const run = { run_type: session.run_type } as ArnoldRun;
    expect(routineOfPlannedRun(data, workout, run)?.after.minutes).toBe(4);
    expect(
      routineOfPlannedRun(data, { ...workout, status: "completed" }, run),
    ).toBeNull();
  });

  it("a run moved away from the strength day gets its full warm-up back", () => {
    const base = data.planRunSessions.find(
      (s) => s.plan_version_id === plan.plan_version_id,
    )!;
    // Tuesday after strength.
    const session = {
      ...base,
      placement: "after_strength" as const,
      preferred_weekday: 2,
      run_type: "base" as const,
    };
    const moved = { ...data, planRunSessions: [session] } as ArnoldDataset;
    const on = (workout_date_local: string) =>
      routineOfPlannedRun(
        moved,
        {
          status: "planned",
          plan_version_id: plan.plan_version_id,
          session_id: session.session_id,
          workout_date_local,
        } as ArnoldWorkout,
        { run_type: "base" } as ArnoldRun,
      )!.before!.items.length;
    expect(on("2026-12-08")).toBe(1); // only the foot exercise
    expect(on("2026-12-09")).toBe(5);
  });
});

describe("plans that were there before", () => {
  it.each([
    ["an earlier planner", () => older()],
    ["no scaffold", () => null],
  ])("%s: no routine anywhere", (_, scaffold) => {
    const s = scaffold() as Parameters<typeof planRunRoutines>[0];
    expect(planRunRoutines(s, plan.run_sessions)).toEqual([]);
    expect(planRunRoutineText(s, plan.run_sessions)).toBe("");
    const slot_ids = new Map<string, string>();
    expect(
      planUnderCheck(plan, { slot_ids, scaffold: s ?? null }, data.exercises),
    ).toEqual(planUnderCheck(plan, { slot_ids }, data.exercises));
  });
});

describe("on the watch", () => {
  const LEVELS = ["gentle", "standard", "full"] as const;
  const prescribed = (run_type: RunType, km = false) => {
    const built = buildRunPrescription({
      run_type,
      environment: "outdoor",
      experience: "advanced",
      ...(km ? { meters: 9_000 } : {}),
    });
    if (!built.ok) throw new Error(built.message);
    return built.prescription;
  };
  const around = (
    run_type: RunType,
    drills: (typeof LEVELS)[number] = "full",
    is_race = false,
  ) =>
    runRoutine(
      { run_type, is_race, after_strength: false },
      { drills, protected_areas: [], feet: true, shin: false },
    );

  it("says at which place of the run the drills come", () => {
    const at = (type: RunType, km = false, race = false) =>
      watchRoutine(prescribed(type, km), around(type, "full", race), "de")!.d
        ?.at;
    // After the warm-up segment, before the first stride, five easy minutes in.
    expect(at("intervals")).toEqual([1, 0]);
    expect(at("tempo")).toEqual([1, 0]);
    expect(at("strides")).toEqual([1, 0]);
    expect(at("progression")).toEqual([0, 300]);
    expect(at("progression", true)).toEqual([0, 300]);
    // A race is never interrupted; an easy run has no drills.
    expect(at("base", false, true)).toBeNull();
    expect(at("base")).toBeUndefined();
  });

  it("fits the budget for every run type and level, in both languages", () => {
    for (const type of RUN_TYPES)
      for (const level of LEVELS)
        for (const lang of ["de", "en"] as const) {
          const built = buildRunPrescription({
            run_type: type,
            environment: "outdoor",
            experience: "advanced",
          });
          if (!built.ok) continue;
          const rt = watchRoutine(
            built.prescription,
            around(type, level),
            lang,
          );
          const label = `${type} ${level} ${lang}`;
          // With the cues: nothing a planned run has pushes them out.
          expect(rt?.b?.ex[0]!.h, label).toBeTruthy();
          const body = WatchRunDetailSchema.parse({
            api_version: 1,
            min_app_version: "1.0.0",
            id: `wrk_${"x".repeat(40)}`,
            p: built.prescription,
            rt,
          });
          expect(jsonBytes(body), label).toBeLessThanOrEqual(
            RUN_WATCH_BUDGET_BYTES.prescription,
          );
        }
  });

  it("drops the cues, then the routine, before the run would not fit", () => {
    const p = prescribed("intervals");
    const routine = around("intervals");
    const grown = (bytes: number) =>
      ({ ...p, h: (p.h ?? "") + "x".repeat(bytes) }) as typeof p;
    const cues = (rt: ReturnType<typeof watchRoutine>) =>
      rt?.b?.ex.every((e) => e.h !== undefined);
    expect(cues(watchRoutine(p, routine, "de"))).toBe(true);
    const free = RUN_WATCH_BUDGET_BYTES.prescription - 250 - jsonBytes(p);
    const full = jsonBytes(watchRoutine(p, routine, "de"));
    expect(cues(watchRoutine(grown(free - full + 50), routine, "de"))).toBe(
      false,
    );
    expect(watchRoutine(grown(free), routine, "de")).toBeNull();
  });

  it("changes the tag with the routine and the language, and only then", () => {
    const p = prescribed("intervals");
    const tag = (level: (typeof LEVELS)[number], lang: "de" | "en") =>
      prescriptionTag(p, watchRoutine(p, around("intervals", level), lang));
    expect(tag("full", "de")).toBe(tag("full", "de"));
    expect(
      new Set([
        prescriptionTag(p),
        tag("full", "de"),
        tag("full", "en"),
        tag("gentle", "de"),
      ]).size,
    ).toBe(4);
    // Without a routine it stays the tag older answers had.
    expect(prescriptionTag(p, null)).toBe(prescriptionTag(p));
  });

  it("gives the routine of a plan session, none for an earlier planner", () => {
    const session = data.planRunSessions.find(
      (s) => s.plan_version_id === plan.plan_version_id,
    )!;
    expect(routineOfSession(data, session)).not.toBeNull();
    const old = {
      ...data,
      plans: data.plans.map((p) => ({ ...p, week_scaffold: older() })),
    };
    expect(routineOfSession(old, session)).toBeNull();
  });
});
