/**
 * The new setup card's model (src/views/model/onboarding.ts) against the real
 * fixture onboarding service: card taps become one patch, the stored state
 * comes back as the card shows it, the plan carries Arnold's figures.
 */
import { randomUUID } from "node:crypto";
import { describe, expect, it } from "vitest";
import { createFixtureOnboarding } from "../src/server/onboarding/fixture";
import type { OnboardingState } from "../src/shared/onboarding-contract";
import {
  MUSCLE_GROUPS,
  STARTER_EXERCISES,
} from "../src/shared/exercise-starter-catalog";
import { catalogRow } from "../src/server/account/catalog";
import { planFixtureDataset } from "../src/server/plan/fixture";
import {
  areaComplete,
  areaQuestions,
  askForArea,
  awaitsChat,
  buildsOnStored,
  type CardProfile,
  cardPlanFrom,
  cardProfileOf,
  cardViewOf,
  editorProgress,
  EXERCISE_CHOICES_MAX,
  exerciseChoiceLine,
  exerciseGroups,
  minutesNoteOf,
  nextArea,
  patchOf,
  sessionMinutesOf,
  phaseOf,
  placeByDayAsked,
  weekdaysText,
  toggleExercise,
} from "../src/views/model/onboarding";
import {
  CARD_STRENGTH,
  emptyProfile,
  stressPlan,
} from "./helpers/stresstest-plan";
import type { Profile } from "../src/views/demo/model";
import { HEALTH_NOTICE_TEXT_VERSION } from "../src/shared/health-notice";

const rid = () => randomUUID();

async function setup() {
  // The whole starter catalog, as a real account has it.
  const { onboarding } = createFixtureOnboarding({
    dataset: {
      ...planFixtureDataset("empty"),
      exercises: STARTER_EXERCISES.map((e) =>
        catalogRow(e, "2026-01-01T00:00:00Z"),
      ),
    },
  });
  const started = await onboarding.startOnboarding({ request_id: rid() });
  let state = started.state!;
  const tap = async (change: Partial<CardProfile>) => {
    const profile = patchOf(state.session.profile, change);
    expect(profile).not.toBeNull();
    const res = await onboarding.updateProfile({ request_id: rid(), profile });
    expect(res.ok, res.error?.message).toBe(true);
    state = res.state!;
    return state;
  };
  return { onboarding, tap, state: () => state };
}

describe("card taps → service → card", () => {
  it("asks the days once: weekdays say the total, changing days drop them (23.12.2026)", async () => {
    const { tap } = await setup();
    await tap({ path: "arnold_plan", healthNotice: true });
    await tap({ run: true, strength: false });
    let s = await tap({ runDays: ["sat", "tue"] } as Partial<CardProfile>);
    expect(s.session.profile.training).toMatchObject({
      days_per_week: 2,
      run: { weekdays: ["tue", "sat"] },
    });
    // Fixed days, then "Meine Tage wechseln" with three runs: the stored
    // weekdays must not stay the count (click test, B1).
    await tap({ daysChange: true });
    s = await tap({ runsPerWeek: 3 } as Partial<CardProfile>);
    expect(s.session.profile.training.run?.weekdays ?? []).toEqual([]);
    expect(s.session.profile.training).toMatchObject({
      days_per_week: 3,
      days_change_weekly: true,
      run: { runs_per_week: 3 },
    });
    // Strength joins with its weekdays; a run on one of them takes no day.
    await tap({ strength: true, daysChange: false });
    await tap({ trainingDays: ["mon", "wed", "fri"] });
    s = await tap({ runDays: ["wed", "sat"] } as Partial<CardProfile>);
    expect(s.session.profile.training.days_per_week).toBe(4);
  });

  it("round-trips every card answer", async () => {
    const { tap } = await setup();
    await tap({ path: "arnold_plan", healthNotice: true });
    expect(phaseOf(await tap({ weight: 80, sex: "female" }), "open")).toBe(
      "profile",
    );
    await tap({ goals: ["muscle_gain", "fat_loss"] });
    await tap({
      strengthStand: { recent: "irregular", years: "gt3", pause: "lt3m" },
    });
    await tap({ days: 4, minutes: 60, places: ["home"] });
    await tap({ equipment: ["dumbbells"] });
    await tap({ run: true, mobility: true, morning: true });
    await tap({
      runGoals: ["longer"],
      runStand: { recent: "none", years: "lt1", pause: "gt12m" },
    });
    await tap({
      mobilityFocus: ["lower_back"],
      placement: "own_days",
      job: "moving",
    });
    await tap({ strengthDays: 2, runDays: ["tue", "fri"] } as Partial<Profile>);
    await tap({ priority: "running" });
    const s = await tap({ morningMinutes: 5, notes: "  Knie schonen " });
    const card = cardProfileOf(s.session.profile);
    expect(card).toMatchObject({
      path: "arnold_plan",
      weight: 80,
      sex: "female",
      goals: ["muscle_gain", "fat_loss"],
      strengthStand: { recent: "irregular", years: "gt3", pause: "lt3m" },
      days: 4,
      minutes: 60,
      places: ["home"],
      strength: true,
      run: true,
      mobility: true,
      morning: true,
      runGoals: ["longer"],
      mobilityFocus: ["lower_back"],
      placement: "own_days",
      job: "moving",
      morningMinutes: 5,
      strengthDays: 2,
      runDays: ["tue", "fri"],
      priority: "running",
      notes: "Knie schonen",
    });
    expect(s.session.profile.training.experience).toBe("advanced");
    const view = cardViewOf(s, "open");
    expect(view.canCreatePlan).toBe(true);
    expect(view.answered).toBe(view.total);
    expect(view.required.every((r) => r.value !== null)).toBe(true);
  });

  it("ticks no area by itself and lets every area go off and on", async () => {
    const { tap, state } = await setup();
    const fresh = askForArea(
      cardViewOf(await tap({ path: "arnold_plan" }), "open"),
    );
    expect(fresh.profile).toMatchObject({
      strength: false,
      run: false,
      mobility: false,
      morning: false,
    });
    expect(fresh.canCreatePlan).toBe(false);
    expect(fresh.required.map((r) => r.label)).toEqual([
      "mindestens ein Bereich",
    ]);
    await tap({ run: true });
    expect(cardProfileOf(state().session.profile).strength).toBe(false);
    // Strength comes on again after it was off.
    await tap({ strength: true });
    expect(cardProfileOf(state().session.profile).strength).toBe(true);
    await tap({ strength: false });
    expect(cardProfileOf(state().session.profile).strength).toBe(false);
    // The last area can be unticked; there is nothing to store then.
    expect(patchOf(state().session.profile, { run: false })).toBeNull();
    await tap({ run: false, strength: true });
    expect(cardProfileOf(state().session.profile)).toMatchObject({
      strength: true,
      run: false,
    });
  });

  it("clears answers again and shows what is missing with the card's labels", async () => {
    const { tap } = await setup();
    await tap({ path: "arnold_plan", goals: ["strength"] });
    const s = await tap({ goals: [], weight: undefined });
    expect(s.session.profile.training.primary_goal).toBeNull();
    expect(s.session.profile.person.body_weight_kg).toBeUndefined();
    const missing = cardViewOf(s, "open")
      .required.filter((r) => r.value === null)
      .map((r) => r.label);
    expect(missing).toContain("Hauptziel Kraft");
    expect(missing).toContain("Trainingsstand Kraft");
  });

  it("shows the plan with Arnold's weekly sets and example week, confirms and finishes", async () => {
    const { onboarding, tap } = await setup();
    await tap({
      path: "arnold_plan",
      healthNotice: true,
      goals: ["muscle_gain"],
      strengthStand: { recent: "regular", years: "lt1" },
      days: 2,
      minutes: 60,
      places: ["gym"],
    });
    const requested = await onboarding.requestPlanProposal({
      request_id: rid(),
    });
    expect(cardViewOf(requested.state!, "open").phase).toBe("profile");
    const proposed = await onboarding.buildPlanProposal({ request_id: rid() });
    expect(proposed.ok, proposed.error?.message).toBe(true);
    const state: OnboardingState = proposed.state!;
    const view = cardViewOf(state, "open");
    expect(view.phase).toBe("plan");
    const plan = view.plan!;
    expect(plan.days).toHaveLength(2);
    expect(plan.days[0]!.exercises[0]).toMatchObject({
      sets: 3,
      reps: "8–12",
    });
    expect(plan.week).toHaveLength(7);
    expect(plan.week!.flat().filter((k) => k === "strength")).toHaveLength(2);
    expect(plan.weeklySets!.length).toBeGreaterThan(0);
    expect(plan.weeklySets!.every((r) => r.min! <= r.max!)).toBe(true);
    // No explanation was written: the card shows none, never an invented one.
    expect(plan.explanation).toBeUndefined();

    const done = await onboarding.confirmPlan({
      request_id: rid(),
      confirmation: {
        plan_version_id: state.plan!.plan_version_id,
        row_revision: state.plan!.row_revision,
        confirmed: true,
      },
    });
    expect(done.ok, done.error?.message).toBe(true);
    expect(cardViewOf(done.state!, "open").phase).toBe("wearable");
    // The card finishes the setup (if the confirmation did not already) before
    // it leaves the watch step.
    const finished =
      done.state!.session.status === "COMPLETED"
        ? done
        : await onboarding.finishSetup({ request_id: rid() });
    expect(finished.state!.session.status).toBe("COMPLETED");
    // B8: an old card opened again does not fall back to the watch step.
    expect(cardViewOf(finished.state!, "open").phase).toBe("done");
    // Choosing "Uhr koppeln" keeps the step until paired or skipped.
    expect(cardViewOf(finished.state!, "connect").phase).toBe("wearable");
    expect(cardViewOf(finished.state!, "paired").phase).toBe("done");
    expect(cardViewOf(finished.state!, "later").phase).toBe("done");
  });

  it("reads the plan card after the setup: plan, figures, saved answers", async () => {
    const { onboarding } = createFixtureOnboarding({
      dataset: planFixtureDataset(),
    });
    const card = await onboarding.planCard({});
    expect(card.plan).not.toBeNull();
    // No stored setup: no range is claimed.
    expect(card.profile).toBeNull();
    expect(card.plan_insights!.weekly_sets.every((r) => r.min === null)).toBe(
      true,
    );
    const plan = cardPlanFrom(
      card.plan,
      card.plan_insights,
      card.load_estimates,
    )!;
    expect(plan.split).toBe("Push / Pull / Beine");
    expect(plan.days.length).toBe(card.plan!.session_count);
    expect(plan.week).toHaveLength(7);
  });

  it("answers without a plan instead of failing", async () => {
    const { onboarding } = createFixtureOnboarding();
    const card = await onboarding.planCard({});
    expect(card).toMatchObject({ plan: null, plan_insights: null });
  });
});

describe("training and run days as weekdays", () => {
  it("names the days in words", () => {
    expect(weekdaysText(["mon", "wed", "sun"])).toBe("Mo, Mi, So");
  });

  it("sends the weekdays and counts, never a placement", () => {
    const empty = {
      path: "arnold_plan",
      person: {},
      training: {},
      revision: 0,
      updated_at_utc: null,
    } as never;
    const patch = patchOf(empty, {
      days: 4,
      trainingDays: ["mon", "thu"],
      runDays: ["tue", "fri"],
      daysChange: false,
      strengthDays: 2,
      runsPerWeek: 2,
      runPlacement: "extra",
    } as Partial<CardProfile>)!;
    expect(patch.training).toMatchObject({
      days_per_week: 4,
      training_days: ["mon", "thu"],
      days_change_weekly: false,
      strength_days_per_week: 2,
      run: { weekdays: ["tue", "fri"], runs_per_week: 2 },
    });
    expect(patch.training).not.toHaveProperty("run_placement");
    // A run answer by weekdays sends no count with it.
    expect(patchOf(empty, { runDays: ["tue", "fri"] })!.training?.run).toEqual({
      weekdays: ["tue", "fri"],
    });
  });

  it("stores weekdays and the counts through the service", async () => {
    const { tap, state } = await setup();
    await tap({ path: "arnold_plan", strength: true, run: true });
    await tap({ days: 4, trainingDays: ["mon", "wed", "fri"] });
    expect(state().session.profile.training.training_days).toEqual([
      "mon",
      "wed",
      "fri",
    ]);
    await tap({ runDays: ["thu", "sun"] });
    await tap({ daysChange: true, strengthDays: 2, runsPerWeek: 2 });
    const p = cardProfileOf(state().session.profile);
    // The run weekdays go with the switch: a stored weekday counts as a run.
    expect(p.runDays).toBeUndefined();
    expect(p.runsPerWeek).toBe(2);
    expect(p.strengthDays).toBe(2);
    expect(p.daysChange).toBe(true);
    expect(p.trainingDays).toEqual(["mon", "wed", "fri"]);
    expect(state().session.profile.training.run_placement).toBeUndefined();
  });
});

async function setupV2() {
  const { onboarding } = createFixtureOnboarding({});
  const started = await onboarding.startOnboarding({ request_id: rid() });
  let state = started.state!;
  const tap = async (change: Partial<CardProfile>) => {
    const profile = patchOf(state.session.profile, change);
    expect(profile).not.toBeNull();
    const res = await onboarding.updateProfile({ request_id: rid(), profile });
    expect(res.ok, res.error?.message).toBe(true);
    state = res.state!;
    return state;
  };
  return { tap, state: () => state };
}

describe("planner v2: the new setup questions (W7-01)", () => {
  const strength: CardProfile = {
    path: "arnold_plan",
    strength: true,
    run: false,
    mobility: false,
    morning: false,
    goals: ["fat_loss"],
    trainingDays: ["mon", "wed"],
    places: ["gym", "home"],
  };
  const ids = (
    area: "strength" | "run",
    p: CardProfile,
    part: "main" | "extra" = "main",
  ) => areaQuestions(area, p, part).map((q) => q.id);

  it("asks them in this order: the short main run, then the voluntary rest", () => {
    // The focus muscles come second (Kevin, 23.12.2026), never among the rest.
    expect(ids("strength", strength)).toEqual([
      "goals",
      "focusAreas",
      "recent",
      "years",
      "days",
      "minutes",
      "places",
      "equipment",
      "protect",
    ]);
    expect(ids("strength", strength, "extra")).toEqual([
      "performance",
      "exercises",
      "placeByDay",
      "job",
    ]);
    // Dropped on 23.12.2026: the planner never used them.
    for (const gone of ["focusRegion", "cardioMinutes", "strengthCount"])
      expect([
        ...ids("strength", strength),
        ...ids("strength", strength, "extra"),
      ]).not.toContain(gone);
    const run = {
      ...strength,
      strength: false,
      run: true,
      runStand: { recent: "gt10", years: "1to3" },
    } as CardProfile;
    expect(ids("run", run)).toEqual([
      "runGoals",
      "recent",
      "years",
      "runDays",
      "protect",
    ]);
    expect(ids("run", run, "extra")).toEqual([
      "longestRun",
      "longRun",
      "performance",
    ]);
    // Every voluntary question is voluntary, and the main run asks none of them.
    for (const q of areaQuestions("run", run, "extra"))
      expect(q).toMatchObject({ optional: true, extra: true });
  });

  it("asks the longest run only of someone who has been running, and stores it", () => {
    const run = { ...strength, strength: false, run: true } as CardProfile;
    for (const [recent, asked] of [
      ["gt10", true],
      ["lt10", true],
      ["none", false],
      [undefined, false],
    ] as const)
      expect(
        ids(
          "run",
          {
            ...run,
            runStand: recent && { recent },
          } as CardProfile,
          "extra",
        ).includes("longestRun"),
        String(recent),
      ).toBe(asked);
    const question = areaQuestions(
      "run",
      {
        ...run,
        runStand: { recent: "gt10" },
      } as CardProfile,
      "extra",
    ).find((q) => q.id === "longestRun")!;
    expect(question).toMatchObject({ optional: true, answer: null });
    const patch = patchOf(
      emptyProfile() as never,
      { longestRun: 75 } as never,
    ) as { training: { run: object } };
    expect(patch.training.run).toEqual({ longest_run_4w_min: 75 });
  });

  it("the longest run decides how long the long run starts", async () => {
    const longRunOf = async (longestRun?: number) => {
      const { brief } = await stressPlan({
        card: {
          ...CARD_STRENGTH,
          run: true,
          strengthStand: { recent: "regular", years: "gt3" },
          trainingDays: ["mon", "wed"],
          minutes: 90,
          runGoals: ["longer", "faster"],
          runStand: { recent: "gt10", years: "gt3" },
          runDays: ["tue", "thu", "sun"],
          days: 5,
          ...(longestRun === undefined ? {} : { longestRun }),
        } as never,
        submit: false,
      });
      const runs = brief.week_plan.runs as {
        run_type: string;
        minutes: [number, number];
      }[];
      return runs.find((r) => r.run_type === "long")!.minutes[1];
    };
    const [unknown, short, far] = [
      await longRunOf(),
      await longRunOf(30),
      await longRunOf(90),
    ];
    expect(short).toBeLessThan(unknown);
    expect(far).toBeGreaterThan(unknown);
  });

  it("says at the minutes that many strength days mean shorter sessions", () => {
    const days = (n: number): CardProfile => ({
      ...strength,
      trainingDays: undefined,
      days: n,
    });
    expect(minutesNoteOf(days(4))).toBeNull();
    expect(minutesNoteOf(days(5))).toContain("Bei 5 Krafttagen");
    expect(minutesNoteOf(days(6))).toContain("weniger Krafttage");
    expect(
      minutesNoteOf({ ...days(6), run: true, strengthDays: 3, runsPerWeek: 3 }),
    ).toBeNull();
  });

  it("asks the endurance only for fat loss and the place per day only for mixed places and fixed days", () => {
    const v2 = strength;
    expect(placeByDayAsked(v2)).toBe(true);
    expect(placeByDayAsked({ ...v2, places: ["gym"] })).toBe(false);
    expect(placeByDayAsked({ ...v2, trainingDays: undefined })).toBe(false);
    expect(placeByDayAsked({ ...v2, daysChange: true })).toBe(false);
    // Spare areas and the Alltag are asked once: with mobility the Alltag
    // belongs to it, and the spare areas go to the first chosen area.
    expect(ids("strength", { ...v2, mobility: true }, "extra")).not.toContain(
      "job",
    );
    expect(ids("run", { ...v2, run: true })).not.toContain("protect");
  });

  it("stores every new answer through the v2 service and reads it back", async () => {
    const { tap, state } = await setupV2();
    await tap({ path: "arnold_plan", strength: true, run: true });
    await tap({
      healthNotice: true,
      goals: ["fat_loss"],
      places: ["gym", "home"],
      trainingDays: ["mon", "wed", "fri"],
      minutes: 45,
    });
    await tap({ placeByDay: { mon: "gym", fri: "gym" } });
    await tap({ placeByDay: { wed: "home" } });
    await tap({
      protectAreas: ["ankle", "knee"],
      daysChange: false,
      cardioMinutes: 0,
      job: "sitting",
    });
    await tap({ longRunMax: 90, longRunFirm: true });
    const profile = state().session.profile;
    expect(profile.person.health_notice).toMatchObject({
      text_version: HEALTH_NOTICE_TEXT_VERSION,
      adult_confirmed: true,
    });
    expect(profile.training.place_by_weekday).toEqual({
      mon: "gym",
      wed: "home",
      fri: "gym",
    });
    const card = cardProfileOf(profile);
    expect(card).toMatchObject({
      healthNotice: true,
      protectAreas: ["ankle", "knee"],
      daysChange: false,
      cardioMinutes: 0,
      job: "sitting",
      minutes: 45,
      longRunMax: 90,
      longRunFirm: true,
      placeByDay: { mon: "gym", wed: "home", fri: "gym" },
    });
    await tap({ minutes: 75 });
    expect(cardProfileOf(state().session.profile).minutes).toBe(75);
  });

  it("lists the same required answers as the server and no more", async () => {
    const { tap, state } = await setupV2();
    await tap({ path: "arnold_plan", strength: true, run: true });
    const view = () => cardViewOf(state(), "open", undefined);
    const labels = () => view().required.map((r) => r.label);
    expect(labels()).toEqual(expect.arrayContaining(["Gesundheitshinweis"]));
    // The card asks the days of both areas itself.
    expect(labels()).toEqual(expect.arrayContaining(["Krafttage", "Lauftage"]));
    // Each required row stands once, and the counts are the server's.
    expect(new Set(labels()).size).toBe(labels().length);
    // ... except the server's split field: the card's rows for the days of
    // both areas stand in for it, and the card shows no row of its own name.
    // What comes first is asked by the card only.
    expect(labels()).not.toContain("training.run_placement");
    expect(view().total).toBe(state().progress.total_required - 1 + 3);
    // A confirmed notice and the days of both areas answer their rows.
    await tap({
      healthNotice: true,
      trainingDays: ["mon", "wed"],
      runDays: ["thu", "sun"],
      priority: "balanced",
    });
    const rows = view().required;
    expect(rows.find((r) => r.label === "Gesundheitshinweis")?.value).toBe(
      "ok",
    );
    expect(rows.find((r) => r.label === "Krafttage")?.value).toBe("ok");
    expect(rows.find((r) => r.label === "Lauftage")?.value).toBe("ok");
  });

  it("does not overwrite what chat stored when the card builds on it", async () => {
    const { tap, state } = await setupV2();
    await tap({ path: "arnold_plan", strength: true, places: ["gym", "home"] });
    // Chat names the Wednesday; the card was opened before and taps Monday.
    const before = state().session.profile;
    await tap({ placeByDay: { wed: "home" } });
    const stale = { ...before };
    const patch = patchOf(stale, { placeByDay: { mon: "gym" } })!;
    expect(patch.training?.place_by_weekday).toEqual({ mon: "gym" });
    expect(
      buildsOnStored({ placeByDay: { mon: "gym" } } as Partial<Profile>),
    ).toBe(true);
    expect(
      patchOf(state().session.profile, { placeByDay: { mon: "gym" } })!.training
        ?.place_by_weekday,
    ).toEqual({ wed: "home", mon: "gym" });
  });
});

describe("awaitsChat", () => {
  const state = (status: string, path: string | null, plan: unknown = null) =>
    ({ session: { status, profile: { path } }, plan }) as never;

  it("reads on while Arnold builds or the own plan is still to come", () => {
    expect(awaitsChat(state("WAITING_FOR_PLAN_PROPOSAL", "arnold_plan"))).toBe(
      true,
    );
    expect(awaitsChat(state("COLLECTING_PROFILE", "own_plan"))).toBe(true);
  });

  it("stops once the plan is there or the setup is done", () => {
    expect(awaitsChat(state("REVIEWING_PLAN", "own_plan", {}))).toBe(false);
    expect(awaitsChat(state("COMPLETED", "own_plan"))).toBe(false);
    expect(awaitsChat(state("COLLECTING_PROFILE", "arnold_plan"))).toBe(false);
  });
});

describe("one question at a time", () => {
  const ids = (area: Parameters<typeof areaQuestions>[0], p: Profile) =>
    areaQuestions(area, p).map((q) => q.id);
  const base: Profile = {
    path: "arnold_plan",
    strength: false,
    run: true,
    mobility: false,
    morning: false,
  };

  it("asks the pause only when needed", () => {
    const run = (recent: "lt10" | "gt10") =>
      ids("run", { ...base, runStand: { recent } });
    expect(run("lt10")).toContain("pause");
    expect(run("gt10")).not.toContain("pause");
    // Weekdays replace both the count and the placement question.
    const both = ids("run", { ...base, strength: true });
    expect(both).toContain("runDays");
    expect(both).not.toContain("runPlacement");
    expect(both).not.toContain("runsPerWeek");
  });

  it("reopens running when changing days need a count", () => {
    const run: Profile & CardProfile = {
      ...base,
      runGoals: ["fitness"],
      runStand: { recent: "gt10", years: "1to3" },
      runDays: ["tue", "fri"],
    };
    expect(areaComplete("run", run)).toBe(true);
    // Changing weekdays: the weekdays picked before are no answer now.
    const changing = {
      ...run,
      strength: true,
      daysChange: true,
      priority: "balanced" as const,
    };
    expect(areaComplete("run", changing)).toBe(false);
    expect(nextArea("strength", { ...changing, run: true })).toBe("run");
    expect(areaComplete("run", { ...changing, runsPerWeek: 2 })).toBe(true);
    expect(nextArea("run", { ...run, morning: true })).toBe("morning");
  });

  it("asks the days of the areas and nothing about the placement", () => {
    const p: CardProfile = { ...base, strength: true };
    const strength = (c: Partial<CardProfile>) =>
      areaQuestions("strength", { ...p, ...c });
    // Strength with running: weekdays, or a count of the changing days.
    expect(strength({}).find((q) => q.id === "days")).toMatchObject({
      title: "An welchen Tagen trainierst du?",
      answer: null,
    });
    expect(
      strength({ trainingDays: ["mon", "thu"] }).find((q) => q.id === "days")
        ?.answer,
    ).toBe("Mo, Do");
    // Changing days: the question holds the counts too, and stays open until
    // the total and (with running) the strength days are said.
    const days = (c: Partial<CardProfile>) =>
      strength({ daysChange: true, ...c }).find((q) => q.id === "days")?.answer;
    expect(days({})).toBeNull();
    expect(days({ days: 5 })).toBeNull();
    expect(days({ days: 5, strengthDays: 3 })).toBe(
      "Wechselnd, 5 Tage, 3× Kraft",
    );
    // Strength alone: the total is all there is to say.
    const alone = areaQuestions("strength", {
      ...p,
      run: false,
      daysChange: true,
      days: 4,
    });
    expect(alone.find((q) => q.id === "days")?.answer).toBe(
      "Wechselnd, 4 Tage",
    );
    // Running: weekdays, or with changing days a count of runs.
    const runQ = (c: Partial<CardProfile>) =>
      areaQuestions("run", { ...base, ...c }).find((q) => q.id === "runDays")!;
    expect(runQ({ runDays: ["tue", "fri"] }).answer).toBe("Di, Fr");
    expect(runQ({ daysChange: true, runDays: ["tue"] })).toMatchObject({
      title: "Wie oft läufst du pro Woche?",
      answer: null,
    });
    expect(runQ({ daysChange: true, runsPerWeek: 2 }).answer).toBe(
      "2× pro Woche",
    );
  });

  it("requires the total and the run days with running alone, the days of both with both", async () => {
    const { tap } = await setup();
    await tap({ path: "arnold_plan", healthNotice: true });
    await tap({ run: true, strength: false });
    let s = await tap({
      runGoals: ["fitness"],
      runStand: { recent: "gt10", years: "1to3" },
    });
    let view = cardViewOf(s, "open");
    expect(view.canCreatePlan).toBe(false);
    const open = () =>
      view.required.filter((r) => !r.value).map((r) => r.label);
    expect(open()).toEqual(["Trainingstage", "Lauftage"]);
    expect(view.answered).toBe(view.total - 2);

    s = await tap({ days: 4, runsPerWeek: 3 } as Partial<Profile>);
    expect(s.session.profile.training.run).toMatchObject({
      runs_per_week: 3,
      aims: ["fitness"],
    });
    view = cardViewOf(s, "open");
    expect(view.canCreatePlan).toBe(true);
    expect(view.answered).toBe(view.total);

    s = await tap({ strength: true });
    s = await tap({
      goals: ["muscle_gain"],
      strengthStand: { recent: "regular", years: "1to3" },
      minutes: 60,
      places: ["gym"],
    });
    view = cardViewOf(s, "open");
    expect(view.canCreatePlan).toBe(false);
    expect(open()).toEqual(["Krafttage", "Kraft oder Laufen wichtiger"]);

    s = await tap({
      daysChange: true,
      strengthDays: 3,
      priority: "strength",
    });
    view = cardViewOf(s, "open");
    expect(view.canCreatePlan).toBe(true);
    expect(cardProfileOf(s.session.profile)).toMatchObject({
      days: 4,
      strengthDays: 3,
      runsPerWeek: 3,
      daysChange: true,
    });
    expect(s.session.profile.training.run_placement).toBeUndefined();
  });
});

describe("liked and avoided exercises", () => {
  const strength: Profile = {
    path: "arnold_plan",
    strength: true,
    run: false,
    mobility: false,
    morning: false,
  };
  const question = (p: Parameters<typeof areaQuestions>[1]) =>
    areaQuestions("strength", p, "extra").find((q) => q.id === "exercises")!;

  it("asks voluntarily, and counts both lists in the line", () => {
    expect(question(strength)).toMatchObject({
      id: "exercises",
      optional: true,
      answer: null,
    });
    expect(
      question({
        ...strength,
        likedExercises: ["bench-press", "squat", "deadlift"],
        avoidedExercises: ["lunge", "leg-press"],
      }).answer,
    ).toBe("3 mag ich, 2 meide ich");
    expect(question({ ...strength, avoidedExercises: ["lunge"] }).answer).toBe(
      "1 meide ich",
    );
  });

  it("names the choices, shortened, and counts them per group", () => {
    expect(exerciseChoiceLine({})).toBeNull();
    const p = {
      likedExercises: ["bench-press", "squat"],
      avoidedExercises: ["deadlift"],
    };
    expect(exerciseChoiceLine(p)).toBe(
      "Mag ich: Bankdrücken, Kniebeugen · Meide ich: Kreuzheben",
    );
    expect(
      exerciseChoiceLine({
        likedExercises: ["bench-press", "squat", "deadlift", "push-up", "dips"],
      }),
    ).toBe("Mag ich: Bankdrücken, Kniebeugen, Kreuzheben +2");
    const groups = exerciseGroups({
      places: ["gym"],
      likedExercises: ["bench-press", "push-up"],
      avoidedExercises: ["chest-press-machine"],
    });
    expect(groups[0]!.chosen).toBe("2 mag ich · 1 meide ich");
    expect(groups[1]!.chosen).toBeNull();
  });

  it("keeps one choice per exercise and takes it back on a second tap", () => {
    const liked = toggleExercise({}, "squat", "liked")!;
    expect(liked).toEqual({
      likedExercises: ["squat"],
      avoidedExercises: [],
    });
    const avoided = toggleExercise(liked, "squat", "avoided")!;
    expect(avoided).toEqual({
      likedExercises: [],
      avoidedExercises: ["squat"],
    });
    expect(toggleExercise(avoided, "squat", "avoided")).toEqual({
      likedExercises: [],
      avoidedExercises: [],
    });
  });

  it("refuses the 41st of a list but still takes one back", () => {
    const full = {
      likedExercises: Array.from(
        { length: EXERCISE_CHOICES_MAX },
        (_, i) => `e${i}`,
      ),
    };
    expect(toggleExercise(full, "squat", "liked")).toBeNull();
    expect(toggleExercise(full, "e0", "liked")!.likedExercises).toHaveLength(
      39,
    );
    expect(toggleExercise(full, "squat", "avoided")!.avoidedExercises).toEqual([
      "squat",
    ]);
  });

  it("stores, reloads and clears both lists through the service", async () => {
    const { tap, state } = await setup();
    await tap({ path: "arnold_plan" });
    await tap({ strength: true, places: ["gym"] });
    await tap({
      likedExercises: ["bench-press", "squat"],
      avoidedExercises: ["deadlift"],
    } as Partial<Profile>);
    expect(state().session.profile.training).toMatchObject({
      preferred_exercise_ids: ["bench-press", "squat"],
      avoided_exercise_ids: ["deadlift"],
    });
    expect(cardProfileOf(state().session.profile)).toMatchObject({
      likedExercises: ["bench-press", "squat"],
      avoidedExercises: ["deadlift"],
    });
    await tap({ likedExercises: [], avoidedExercises: [] } as Partial<Profile>);
    expect(state().session.profile.training).not.toHaveProperty(
      "preferred_exercise_ids",
    );
    expect(state().session.profile.training).not.toHaveProperty(
      "avoided_exercise_ids",
    );
  });

  const ids = (groups: ReturnType<typeof exerciseGroups>) =>
    groups.flatMap((g) => g.options.map((o) => o.id));

  it("offers the basic strength lifts first and the rest on demand", () => {
    const folded = exerciseGroups({ places: ["gym"] });
    expect(folded.map((g) => g.label)).toEqual([
      "Brust",
      "Rücken",
      "Schultern",
      "Arme",
      "Beine",
      "Po",
      "Bauch",
    ]);
    const featured = STARTER_EXERCISES.filter(
      (e) => e.featured && e.kind === "strength",
    ).map((e) => e.exercise_id);
    expect(ids(folded).sort()).toEqual(featured.sort());
    expect(folded.every((g) => g.expandable)).toBe(true);
    const open = exerciseGroups(
      { places: ["gym"] },
      { expanded: new Set(["chest"]) },
    );
    expect(open[0]!.options.length).toBeGreaterThan(folded[0]!.options.length);
    expect(open[1]!.options).toEqual(folded[1]!.options);
    // Strength only: no jumps, throws or power lifts anywhere.
    const strengthIds = new Set(
      STARTER_EXERCISES.filter((e) => e.kind === "strength").map(
        (e) => e.exercise_id,
      ),
    );
    const all = exerciseGroups(
      { places: ["gym"] },
      { expanded: new Set(MUSCLE_GROUPS) },
    );
    expect(ids(all).sort()).toEqual([...strengthIds].sort());
  });

  it("follows the place, keeps chosen ones and searches by name", () => {
    const home = ids(exerciseGroups({ places: ["home"] }));
    expect(home).not.toContain("bench-press");
    expect(
      ids(
        exerciseGroups({ places: ["home"], likedExercises: ["bench-press"] }),
      ),
    ).toContain("bench-press");
    const found = exerciseGroups({ places: ["gym"] }, { search: "bank drü" });
    expect(found.length).toBeGreaterThan(0);
    expect(found.every((g) => !g.expandable)).toBe(true);
    expect(ids(found)).toContain("bench-press");
    expect(exerciseGroups({ places: ["gym"] }, { search: "xyz" })).toEqual([]);
  });
});

describe("one count for the setup editor (tester findings M1, N2, N3)", () => {
  const base: CardProfile = {
    path: "arnold_plan",
    strength: true,
    run: false,
    mobility: false,
    morning: false,
    goals: ["fat_loss"],
    trainingDays: ["mon", "wed"],
    places: ["gym", "home"],
  };

  it("counts what the plan needs, over the chosen areas only", () => {
    const needed = (area: "strength" | "run", p: CardProfile) =>
      areaQuestions(area, p).filter((q) => !q.optional);
    expect(editorProgress(base)).toEqual({
      done: needed("strength", base).filter((q) => q.answer !== null).length,
      total: needed("strength", base).length,
    });
    // Running ticked adds its questions, and only while it is ticked.
    const both = { ...base, run: true };
    expect(editorProgress(both).total).toBe(
      needed("strength", both).length + needed("run", both).length,
    );
    expect(editorProgress({ ...base, strength: false }).total).toBe(0);
    // A voluntary answer never moves the badge.
    expect(editorProgress({ ...base, focusAreas: ["chest"] })).toEqual(
      editorProgress(base),
    );
    expect(
      editorProgress({ ...base, lifts: { squat: { kg: 80, reps: 5 } } }),
    ).toEqual(editorProgress(base));
  });

  it("is full exactly when every area is complete", () => {
    const done: CardProfile = {
      ...base,
      strengthStand: { recent: "regular", years: "1to3" },
      minutes: 60,
      equipment: [],
    };
    const p = editorProgress(done);
    expect(p.done).toBe(p.total);
    expect(areaComplete("strength", done)).toBe(true);
    const open = editorProgress({ ...done, minutes: undefined });
    expect(open.done).toBe(open.total - 1);
  });

  it("says which questions allow several answers", () => {
    const several = (area: "strength" | "run" | "mobility", p: CardProfile) =>
      areaQuestions(area, p)
        .filter((q) => q.several)
        .map((q) => q.id);
    expect(several("strength", base)).toEqual([
      "goals",
      "days",
      "places",
      "equipment",
      "protect",
    ]);
    // The weekdays stay several choices; the count of changing runs is one.
    expect(several("strength", { ...base, daysChange: true })).toEqual([
      "goals",
      "days",
      "places",
      "equipment",
      "protect",
    ]);
    expect(several("run", { ...base, run: true, daysChange: true })).toEqual([
      "runGoals",
    ]);
    expect(several("run", { ...base, run: true })).toEqual([
      "runGoals",
      "runDays",
    ]);
    expect(several("mobility", { ...base, mobility: true })).toEqual([
      "mobilityFocus",
    ]);
  });

  it("shows no row of an area that is switched off", () => {
    const rows = (p: CardProfile) =>
      (["strength", "run", "mobility", "morning"] as const).flatMap((area) =>
        p[area] ? areaQuestions(area, p).map((q) => q.short) : [],
      );
    const all: CardProfile = {
      ...base,
      run: true,
      mobility: true,
      morning: true,
      runGoals: ["fitness"] as never,
      mobilityFocus: ["posture"] as never,
      morningMinutes: 10,
    };
    expect(rows(all)).toContain("Lauftage");
    expect(rows(all)).toContain("Bereiche");
    const off = rows({
      ...all,
      run: false,
      mobility: false,
      morning: false,
    });
    for (const gone of ["Lauftage", "Schwerpunkt", "Bereiche", "Wann"])
      expect(off).not.toContain(gone);
  });
});

describe("the head tile 'Pro Einheit' (M6)", () => {
  const planWith = (summary: Record<string, unknown>) =>
    ({
      summary: {
        strengthDays: 3,
        runDays: 2,
        minutesPerSession: 58,
        firstWeekday: null,
        firstKind: null,
        firstMinutes: null,
        restWeekdays: [],
        ...summary,
      },
      days: [],
    }) as unknown as Parameters<typeof sessionMinutesOf>[0];

  it("shows strength and running time apart", () => {
    expect(
      sessionMinutesOf(planWith({ strengthMinutes: 60, runMinutes: 50 })),
    ).toEqual({ value: "Kraft ca. 60 Min. · Lauf ca. 50 Min.", note: null });
  });

  it("shows only what is planned", () => {
    expect(
      sessionMinutesOf(planWith({ strengthMinutes: 45, runMinutes: null }))
        ?.value,
    ).toBe("Kraft ca. 45 Min.");
    expect(
      sessionMinutesOf(planWith({ strengthMinutes: null, runMinutes: 40 }))
        ?.value,
    ).toBe("Lauf ca. 40 Min.");
  });

  it("falls back to the mean, and to nothing when no minutes are known", () => {
    expect(sessionMinutesOf(planWith({}))?.value).toBe("ca. 58 Min.");
    expect(sessionMinutesOf(planWith({ minutesPerSession: null }))).toBeNull();
  });

  it("explains a strength block well below the given minutes, with the server's figures", () => {
    const out = sessionMinutesOf(
      planWith({
        strengthMinutes: 52,
        runMinutes: null,
        strengthMinutesWanted: 90,
      }),
    );
    expect(out?.note).toBe(
      "Du hast 90 Min. angegeben. Für dein Ziel reichen ca. 52 Min. Krafttraining, mehr Sätze bringen hier keinen Zusatznutzen.",
    );
    expect(
      sessionMinutesOf(planWith({ strengthMinutes: 52 }))?.note,
    ).toBeNull();
  });
});
