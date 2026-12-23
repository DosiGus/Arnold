/**
 * What the first test days showed on the start screen and the recap: days that
 * are not today's, records without a history, loads and offers from weeks that
 * never happened. Synthetic data only.
 */
import type { ReactElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { buildHomeAnalytics } from "../src/analytics";
import { weekLoad } from "../src/analytics/planner/week-load";
import { computeRecap } from "../src/analytics/recap";
import { scheduledSession } from "../src/analytics/schedule";
import { buildDashboardView } from "../src/server/arnold-presenter";
import { mobilityDueToday } from "../src/server/mobility/day";
import { buildStoredScaffold } from "../src/server/plan/scaffold";
import { proposeActivePlan } from "../src/server/workout/proposal";
import { reviewOffersFor } from "../src/server/workout/review-offers";
import type { ArnoldDataset } from "../src/shared/arnold-schema-v1";
import type { ArnoldDashboardView } from "../src/shared/arnold-view";
import { toTopOnChange } from "../src/views/live/scroll-top";
import { dashboardModel } from "../src/views/model/dashboard";
import { suggestionText } from "../src/views/model/recap";
import { Dashboard } from "../src/views/onboarding/dashboard";
import { CATALOG, MON, p0 } from "./analytics-week-planner-fixtures";
import {
  dataset,
  exercise,
  plan,
  planItem,
  set,
  workout,
} from "./fixtures/arnold-analytics";

const noop = () => undefined;
const html = (node: ReactElement) => renderToStaticMarkup(node);

/** 2026-11-02 is a Monday. */
const UPPER = {
  plan_item_id: "i-upper",
  session_id: "upper",
  session_name: "Oberkörper",
  session_order: 1,
  preferred_weekday: 1,
};
const LOWER = {
  plan_item_id: "i-lower",
  session_id: "lower",
  session_name: "Unterkörper",
  session_order: 2,
  preferred_weekday: 4,
};
const weekPlan = (workouts: Record<string, unknown>[] = []) =>
  dataset({
    exercises: [exercise()],
    plans: [plan({ activated_at_utc: "2026-10-26T08:00:00Z" })],
    planItems: [planItem(UPPER), planItem(LOWER)],
    workouts,
    sets: workouts.map((w, i) =>
      set({ set_id: `s-${i}`, workout_id: w.workout_id }),
    ),
  });
const upperDone = (date: string) =>
  workout({
    workout_id: `w-${date}`,
    workout_date_local: date,
    plan_version_id: "plan-v1",
    session_id: "upper",
    session_name_snapshot: "Oberkörper",
  });

const viewOn = (data: ArnoldDataset, today: string): ArnoldDashboardView => ({
  ...buildDashboardView(
    data,
    { generatedAt: `${today}T12:00:00Z` },
    { reference_date: today },
  ),
  reference: { date: today, timezone: "Europe/Berlin", source: "timezone" },
});

describe("the next unit by the calendar (E5)", () => {
  it("names the planned day, and a missed session is not today's", () => {
    // Wednesday, Monday was missed: Thursday is next, today is free.
    const home = buildHomeAnalytics(weekPlan(), {
      reference_date: "2026-11-04",
    });
    expect(home.next_session).toMatchObject({
      session_id: "lower",
      date: "2026-11-05",
    });
  });

  it("says that today is free, with the next unit below, still startable", () => {
    const d = dashboardModel(viewOn(weekPlan(), "2026-11-04"));
    expect(d.freeDay).toBe(true);
    expect(d.today.filter((t) => t.kind === "strength")).toEqual([]);
    expect(d.upcoming).toEqual({
      name: "Unterkörper",
      when: "Donnerstag, 5. Nov.",
    });
    const page = html(<Dashboard d={d} onAsk={noop} go={noop} />);
    expect(page).toContain("Heute ist frei");
    expect(page).toContain(
      "Nächste Einheit: Unterkörper (Donnerstag, 5. Nov.)",
    );
    expect(page).toContain("Trotzdem starten");
  });

  it("keeps the unit of the day, and moves on once it is trained", () => {
    const monday = dashboardModel(viewOn(weekPlan(), "2026-11-02"));
    expect(monday.upcoming).toBeUndefined();
    expect(monday.next?.name).toBe("Oberkörper");
    const after = dashboardModel(
      viewOn(weekPlan([upperDone("2026-11-02")]), "2026-11-02"),
    );
    expect(after.upcoming?.name).toBe("Unterkörper");
    expect(after.freeDay).toBeUndefined();
  });

  it("counts a session trained the evening before as done", () => {
    const schedule = {
      sessions: [
        { session_id: "upper", session_name: "Oberkörper", weekday: 1 },
        { session_id: "lower", session_name: "Unterkörper", weekday: 4 },
      ],
      done: [
        {
          date_local: "2026-11-01",
          session_id: "upper",
          session_name: "Oberkörper",
        },
      ],
    };
    expect(scheduledSession(schedule, "2026-11-02")).toEqual({
      session_id: "lower",
      date: "2026-11-05",
    });
  });

  it("goes by the order for a plan without fixed days", () => {
    const data = dataset({
      exercises: [exercise()],
      plans: [plan()],
      planItems: [
        planItem({ ...UPPER, preferred_weekday: undefined }),
        planItem({ ...LOWER, preferred_weekday: undefined }),
      ],
    });
    const d = dashboardModel(viewOn(data, "2026-11-04"));
    expect(d.next?.name).toBe("Oberkörper");
    expect(d.upcoming).toBeUndefined();
    expect(d.freeDay).toBeUndefined();
  });
});

describe("mobility after strength (E6)", () => {
  const routine = (id: string, after: string) => ({
    session_id: id,
    name: id,
    placement: "after_strength" as const,
    after_session_id: after,
    weekdays: [],
    minutes: 10,
  });
  const inputs = (
    next: string,
    done: { date_local: string; session_id: string; session_name: string }[],
  ) =>
    ({
      wants: true,
      plan_activated_at_utc: "2026-10-26T08:00:00Z",
      sessions: [
        routine("after-upper", "upper"),
        routine("after-lower", "lower"),
      ],
      next_strength_session_id: next,
      strength_schedule: {
        sessions: [
          { session_id: "upper", session_name: "Oberkörper", weekday: 1 },
          { session_id: "lower", session_name: "Unterkörper", weekday: 4 },
        ],
        done,
      },
      strength_done: done,
      done: [],
    }) as unknown as Parameters<typeof mobilityDueToday>[0];
  const due = (i: Parameters<typeof mobilityDueToday>[0], today: string) =>
    mobilityDueToday(i, today).map((r) => r.session.session_id);
  const monday = {
    date_local: "2026-11-02",
    session_id: "upper",
    session_name: "Oberkörper",
  };

  it("follows only the training of today, not the one that comes next", () => {
    expect(due(inputs("lower", [monday]), "2026-11-02")).toEqual([
      "after-upper",
    ]);
  });

  it("is not due on a free day", () => {
    expect(due(inputs("lower", []), "2026-11-04")).toEqual([]);
    expect(due(inputs("lower", []), "2026-11-05")).toEqual(["after-lower"]);
  });
});

describe("the week's runs (E7)", () => {
  const run = {
    kind: "run" as const,
    workout_id: "r-1",
    date: "2026-11-03",
    name: "Lauf",
    working_sets: null,
    timer_s: 1800,
    distance_m: 5000,
  };
  const note = (sessions: (typeof run)[], planDays: number[]) => {
    const base = viewOn(weekPlan(), "2026-11-04");
    return dashboardModel({
      ...base,
      home: {
        ...base.home,
        week_sessions: sessions,
        today: {
          date: "2026-11-04",
          done: [],
          planned_runs: [],
          next_run: null,
          has_run_plan: true,
          plan_run_weekdays: planDays,
        },
      },
    }).todayNote;
  };

  it("does not say the runs are missing when one was run", () => {
    expect(note([run], [2, 6])?.text).toMatch(/^Diese Woche schon gelaufen:/);
    expect(note([run], [2])?.text).toBe(
      "Deine Läufe für diese Woche sind geschafft.",
    );
    expect(note([], [2, 6])?.text).toContain("noch nicht eingetragen");
  });
});

describe("records need a history (E3)", () => {
  const sets = (workoutId: string, reps: number[]) =>
    reps.map((r, i) =>
      set({
        set_id: `${workoutId}-${i}`,
        workout_id: workoutId,
        set_number: i + 1,
        reps: r,
        load_kg: 60,
      }),
    );
  const day = (id: string, date: string) =>
    workout({ workout_id: id, workout_date_local: date });

  it("calls nothing a new record in the first training of an exercise", () => {
    const first = dataset({
      exercises: [exercise()],
      workouts: [day("a", "2026-11-02")],
      sets: sets("a", [8, 10, 12]),
    });
    expect(
      buildHomeAnalytics(first, { reference_date: "2026-11-02" }).records,
    ).toEqual([]);
  });

  it("compares a later training with the best of the earlier ones", () => {
    const later = dataset({
      exercises: [exercise()],
      workouts: [day("a", "2026-11-02"), day("b", "2026-11-05")],
      sets: [...sets("a", [8, 10]), ...sets("b", [11])],
    });
    const records = buildHomeAnalytics(later, {
      reference_date: "2026-11-05",
    }).records;
    expect(records.length).toBeGreaterThan(0);
    expect(records.every((r) => r.workout_id === "b")).toBe(true);
  });
});

describe("week load (E4)", () => {
  it("is unknown when only mobility is known", () => {
    const load = weekLoad({
      week_start_local: MON,
      sessions: [
        {
          session_id: "m",
          date_local: MON,
          kind: "mobility",
          minutes: null,
          session_rpe: null,
          planned_rpe: 0,
        },
      ],
      reference_load_au: 300,
      previous_weeks_au: [],
    } as unknown as Parameters<typeof weekLoad>[0]);
    expect(load.week_load_au).toBeNull();
    expect(load.ratio).toBeNull();
  });
});

describe("recap suggestion (E2)", () => {
  const data = dataset({
    exercises: [exercise()],
    plans: [plan()],
    planItems: [planItem({ target_sets: 3, rep_min: 8, rep_max: 12 })],
    workouts: [workout({ workout_id: "a", workout_date_local: "2026-11-02" })],
    sets: [10, 9, 8].map((reps, i) =>
      set({
        set_id: `s-${i}`,
        workout_id: "a",
        set_number: i + 1,
        reps,
        load_kg: 70,
      }),
    ),
  });
  const home = buildHomeAnalytics(data, { reference_date: "2026-11-02" });

  it("names only what changes, and says nothing when nothing does", () => {
    const suggestion = computeRecap(
      data,
      home,
      proposeActivePlan(data),
      "2026-11-02",
    )!.suggestion;
    if (suggestion) {
      expect([suggestion.next_reps, suggestion.next_load_kg]).not.toEqual([
        suggestion.last_reps,
        suggestion.last_load_kg,
      ]);
    }
    expect(
      suggestionText({
        exercise_name: "Bankdrücken",
        next_reps: 10,
        last_reps: 10,
        next_load_kg: 70,
        last_load_kg: 70,
      } as never),
    ).toBeNull();
    expect(
      suggestionText({
        exercise_name: "Bankdrücken",
        set_number: 2,
        next_reps: 10,
        last_reps: 9,
        next_load_kg: 70,
        last_load_kg: 70,
      } as never),
    ).toContain("Satz 2: 10 statt 9 Wiederholungen");
  });
});

describe("days that never happened (E1)", () => {
  const built = buildStoredScaffold({
    profile: p0(),
    mode: "rebuild",
    catalog: CATALOG,
    plan_start_local: MON,
    now: new Date("2026-08-30T09:00:00Z"),
  });
  if (built.status !== "ok") throw new Error(built.status);
  const version = (id: string, activated: string, retired = false) => ({
    plan_version_id: id,
    plan_family_id: "family",
    status: retired ? "retired" : "active",
    activated_at_utc: activated,
    week_scaffold: built.scaffold,
  });
  /** One training in each week from 2026-09-07 to 2026-10-12. */
  const workouts = [
    "2026-09-09",
    "2026-09-16",
    "2026-09-23",
    "2026-09-30",
    "2026-10-07",
    "2026-10-13",
  ].map((date) => ({
    workout_id: date,
    status: "completed",
    workout_date_local: date,
    timezone: "Europe/Berlin",
  }));
  const mismatch = async (plans: object[], done = workouts) =>
    (
      await reviewOffersFor(
        {
          exercises: [],
          plans,
          planItems: [],
          workouts: done,
          sets: [],
        } as unknown as ArnoldDataset,
        "2026-10-14",
        undefined,
      )
    ).some((o) => o.kind === "declared_mismatch");

  it("offers nothing before four full weeks since the activation", async () => {
    const fresh = [version("pv", "2026-10-13T08:00:00Z")];
    expect(await mismatch(fresh, workouts.slice(-1))).toBe(false);
  });

  it("keeps counting across a small change of the same plan", async () => {
    expect(
      await mismatch([
        version("pv1", "2026-09-07T08:00:00Z", true),
        version("pv2", "2026-10-13T08:00:00Z"),
      ]),
    ).toBe(true);
  });
});

describe("the overview itself (E8, E10, E11)", () => {
  const d = {
    ...dashboardModel(viewOn(weekPlan(), "2026-11-02")),
    goals: [
      {
        name: "Bankdrücken",
        current: "Start 60 kg",
        separator: " · ",
        target: "Ziel 67,5 kg",
        progress: null,
      },
    ],
  };
  const page = html(<Dashboard d={d} onAsk={noop} go={noop} />);

  it("leads to the history and names the health data in German", () => {
    expect(page).toContain("Deine Einheiten");
    expect(page).toContain("Gesundheit");
    expect(page).not.toContain("Health Data");
    expect(page).toContain("Start 60 kg</span> · Ziel 67,5 kg");
  });

  it("cuts no word off and puts the two boxes under each other on a phone", () => {
    expect(page).not.toContain("truncate");
    expect(page).toContain("grid-cols-1 gap-2 min-[30rem]:grid-cols-");
  });
});

describe("a new page starts at its top (E9)", () => {
  const calls: unknown[] = [];
  const doc = {
    documentElement: {
      scrollIntoView: (options: unknown) => calls.push(options),
    },
  } as unknown as Document;

  it("scrolls on a change, never on the first load", () => {
    const first = toTopOnChange(undefined, "dashboard", doc);
    toTopOnChange(first, "dashboard", doc);
    expect(calls).toEqual([]);
    const second = toTopOnChange(first, "goals", doc);
    toTopOnChange(second, "dashboard", doc);
    expect(calls).toEqual([{ block: "start" }, { block: "start" }]);
  });
});
