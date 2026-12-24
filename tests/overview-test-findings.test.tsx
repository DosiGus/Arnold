/**
 * What the first test days showed on the start screen and the recap: days that
 * are not today's, records without a history, loads and offers from weeks that
 * never happened. Synthetic data only.
 */
import type { ReactElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { buildHomeAnalytics } from "../src/analytics";
import { strengthScheduleOf } from "../src/analytics/home";
import { laterUnitHint, welcomeHint } from "../src/server/mcp-arnold";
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
import { openTrainingOf } from "../src/views/model/training";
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
const weekPlan = (
  workouts: Record<string, unknown>[] = [],
  sets?: Record<string, unknown>[],
) =>
  dataset({
    exercises: [exercise()],
    plans: [plan({ activated_at_utc: "2026-10-26T08:00:00Z" })],
    planItems: [planItem(UPPER), planItem(LOWER)],
    workouts,
    sets:
      sets ??
      workouts.map((w, i) =>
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
    // Wednesday, Monday was missed: the plan does not move, Monday's is
    // offered to catch up and Thursday stays the next one.
    const home = buildHomeAnalytics(weekPlan(), {
      reference_date: "2026-11-04",
    });
    expect(home.next_session).toMatchObject({
      session_id: "upper",
      date: "2026-11-02",
      following: { session_id: "lower", date: "2026-11-05" },
    });
  });

  it("on a free day offers the missed session first, then the next one", () => {
    const d = dashboardModel(viewOn(weekPlan(), "2026-11-04"));
    expect(d.today.filter((t) => t.kind === "strength")).toEqual([]);
    expect(d.upcoming).toEqual({
      name: "Unterkörper",
      when: "Donnerstag, 5. Nov.",
      sessionId: "lower",
      title: "Heute ist frei",
      startable: true,
      missed: { name: "Oberkörper", weekday: "Montag", sessionId: "upper" },
    });
    // The training card and "Heute kürzer" take the unit offered first.
    expect(d.next?.sessionId).toBe("upper");
    const page = html(<Dashboard d={d} onAsk={noop} go={noop} />);
    expect(page).toContain("Heute ist frei");
    expect(page).toContain(
      "Nächste Einheit: Unterkörper (Donnerstag, 5. Nov.)",
    );
    expect(page.indexOf("Verpasst: Oberkörper nachholen")).toBeGreaterThan(0);
    expect(page.indexOf("Verpasst: Oberkörper nachholen")).toBeLessThan(
      page.indexOf("Unterkörper schon heute starten"),
    );
  });

  it("shows one offer at a time, below „Heute“, and never as the main button", () => {
    const d = dashboardModel({
      ...viewOn(weekPlan(), "2026-11-04"),
      review_offers: [
        {
          kind: "plan_review",
          offer_id: "first",
          message_de: "Erstes Angebot.",
        },
        {
          kind: "exercise_refresh",
          offer_id: "second",
          message_de: "Zweites Angebot.",
        },
      ],
    });
    expect(d.planning?.offers).toHaveLength(2);
    const page = html(<Dashboard d={d} onAsk={noop} go={noop} />);
    expect(page).toContain("Erstes Angebot.");
    expect(page).not.toContain("Zweites Angebot.");
    expect(page.indexOf("Verpasst: Oberkörper nachholen")).toBeLessThan(
      page.indexOf("Erstes Angebot."),
    );
    // The one main button belongs to the training.
    expect(
      page.match(/data-color="primary"[^>]*data-variant="solid"/g),
    ).toHaveLength(1);
  });

  it("keeps the unit of the day, and moves on once it is trained", () => {
    const monday = dashboardModel(viewOn(weekPlan(), "2026-11-02"));
    expect(monday.upcoming).toBeUndefined();
    expect(monday.next?.name).toBe("Oberkörper");
    const after = dashboardModel(
      viewOn(weekPlan([upperDone("2026-11-02")]), "2026-11-02"),
    );
    // After the training of today: named, with nothing to start.
    expect(after.upcoming).toEqual({
      name: "Unterkörper",
      when: "Donnerstag, 5. Nov.",
      sessionId: "lower",
    });
    const page = html(<Dashboard d={after} onAsk={noop} go={noop} />);
    expect(page).toContain("Nächste Einheit: Unterkörper");
    expect(page).not.toContain("schon heute starten");
    expect(page).not.toContain("Heute steht kein Krafttraining an");
  });

  it("counts a session trained the evening before as done", () => {
    const schedule = {
      sessions: [
        { session_id: "upper", session_name: "Oberkörper", weekday: 1 },
        { session_id: "lower", session_name: "Unterkörper", weekday: 4 },
      ],
      // That week's Monday was trained on its day: Sunday is for the new one.
      done: ["2026-10-26", "2026-11-01"].map((date_local) => ({
        date_local,
        session_id: "upper",
        session_name: "Oberkörper",
      })),
    };
    expect(scheduledSession(schedule, "2026-11-02")).toEqual({
      next: { session_id: "lower", date: "2026-11-05" },
      missed: null,
    });
  });

  it("does not let a catch-up on Sunday swallow the Monday after it", () => {
    const sessions = [
      { session_id: "upper", session_name: "Oberkörper", weekday: 1 },
      { session_id: "lower", session_name: "Unterkörper", weekday: 4 },
    ];
    const done = (...dates: string[]) =>
      dates.map((date_local) => ({
        date_local,
        session_id: "upper",
        session_name: "Oberkörper",
      }));
    const on = (today: string, ...dates: string[]) =>
      scheduledSession(
        { sessions, done: done(...dates), since: "2026-10-01" },
        today,
      )?.next;
    // Monday 26.10. was missed, so Sunday 1.11. made up for it.
    expect(on("2026-11-01", "2026-11-01")?.date).toBe("2026-11-02");
    expect(on("2026-11-02", "2026-11-01")).toEqual({
      session_id: "upper",
      date: "2026-11-02",
    });
    // Two catch-ups in a row stay catch-ups.
    expect(on("2026-11-09", "2026-11-01", "2026-11-08")?.date).toBe(
      "2026-11-09",
    );
    // With the old week's session done, Sunday counts ahead.
    expect(on("2026-11-02", "2026-10-28", "2026-11-01")?.session_id).toBe(
      "lower",
    );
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

describe("a plan on Monday and Thursday, day by day", () => {
  const on = (today: string, done: Record<string, unknown>[]) => {
    const next = buildHomeAnalytics(weekPlan(done), {
      reference_date: today,
    }).next_session!;
    return [next.session_id, next.date, next.following?.session_id ?? null];
  };
  const caughtUp = upperDone("2026-11-03");
  const lowerDone = workout({
    workout_id: "w-lower",
    workout_date_local: "2026-11-05",
    plan_version_id: "plan-v1",
    session_id: "lower",
    session_name_snapshot: "Unterkörper",
  });

  it("proposes no session twice and leaves none out of reach", () => {
    // Monday missed: offered on the free Tuesday.
    expect(on("2026-11-03", [])).toEqual(["upper", "2026-11-02", "lower"]);
    // Caught up: Thursday is next, nothing is missing.
    expect(on("2026-11-03", [caughtUp])).toEqual(["lower", "2026-11-05", null]);
    expect(on("2026-11-04", [caughtUp])).toEqual(["lower", "2026-11-05", null]);
    expect(on("2026-11-05", [caughtUp])).toEqual(["lower", "2026-11-05", null]);
    expect(on("2026-11-05", [caughtUp, lowerDone])).toEqual([
      "upper",
      "2026-11-09",
      null,
    ]);
    expect(on("2026-11-09", [caughtUp, lowerDone])).toEqual([
      "upper",
      "2026-11-09",
      null,
    ]);
  });

  it("keeps the missed one within reach until the week ends", () => {
    expect(on("2026-11-06", [lowerDone])).toEqual([
      "upper",
      "2026-11-02",
      "upper",
    ]);
    // A new week: nothing from the last one is carried over.
    expect(on("2026-11-09", [])).toEqual(["upper", "2026-11-09", null]);
  });

  it("calls nothing missed that lies before the plan began", () => {
    const fresh = dataset({
      exercises: [exercise()],
      plans: [plan({ activated_at_utc: "2026-11-04T08:00:00Z" })],
      planItems: [planItem(UPPER), planItem(LOWER)],
    });
    expect(
      buildHomeAnalytics(fresh, { reference_date: "2026-11-04" }).next_session,
    ).toMatchObject({ session_id: "lower", date: "2026-11-05" });
  });
});

describe("two sessions on one weekday", () => {
  const sessions = [
    { session_id: "a", session_name: "Drücken", weekday: 3 },
    { session_id: "b", session_name: "Ziehen", weekday: 3 },
  ];
  const done = (id: string) => ({
    date_local: "2026-11-04",
    session_id: id,
    session_name: null,
  });
  const next = (ids: string[]) =>
    scheduledSession({ sessions, done: ids.map(done) }, "2026-11-04")!.next;

  it("offers the second once the first is done", () => {
    expect(next([])).toEqual({ session_id: "a", date: "2026-11-04" });
    expect(next(["a"])).toEqual({ session_id: "b", date: "2026-11-04" });
    expect(next(["b"])).toEqual({ session_id: "a", date: "2026-11-04" });
    expect(next(["a", "b"])).toEqual({ session_id: "a", date: "2026-11-11" });
  });

  it("shows the second as today's next to the done first one", () => {
    const data = dataset({
      exercises: [exercise()],
      plans: [plan({ activated_at_utc: "2026-10-26T08:00:00Z" })],
      planItems: [
        planItem({ ...UPPER, preferred_weekday: 3 }),
        planItem({ ...LOWER, preferred_weekday: 3 }),
      ],
      workouts: [upperDone("2026-11-04")],
      sets: [set({ workout_id: "w-2026-11-04" })],
    });
    const d = dashboardModel(viewOn(data, "2026-11-04"));
    expect(
      d.today.filter((t) => t.kind === "strength").map((t) => t.state),
    ).toEqual(["done", "next"]);
    expect(d.upcoming).toBeUndefined();
  });
});

describe("weekdays of a session", () => {
  it("come from the first position that names one", () => {
    const data = dataset({
      exercises: [exercise()],
      plans: [plan()],
      planItems: [
        planItem({ ...UPPER, preferred_weekday: undefined }),
        planItem({ ...UPPER, plan_item_id: "i-2", exercise_order: 2 }),
      ],
    });
    expect(strengthScheduleOf(data).sessions[0]!.weekday).toBe(1);
  });
});

describe("what the chat says about the day", () => {
  const day = (date: string) => ({
    date,
    timezone: "Europe/Berlin",
    source: "timezone" as const,
    recap_until: date,
  });

  it("names the missed session before the next one", () => {
    const hint = laterUnitHint(
      viewOn(weekPlan(), "2026-11-04"),
      day("2026-11-04"),
    );
    expect(hint).toContain("Heute ist frei");
    expect(hint).toMatch(
      /Verpasst wurde „Oberkörper“.*Nächste Einheit ist „Unterkörper“/,
    );
  });

  it("offers no second start after today's training", () => {
    const view = viewOn(weekPlan([upperDone("2026-11-02")]), "2026-11-02");
    const hint = welcomeHint(view, day("2026-11-02"));
    expect(hint).toContain("Nächste Einheit ist „Unterkörper“");
    expect(hint).not.toContain("trotzdem");
    expect(hint).not.toContain("Heute ist frei");
  });
});

describe("the day line next to other things", () => {
  const withToday = (
    today: Record<string, unknown>,
    mobility: unknown[] = [],
  ) => {
    const base = viewOn(weekPlan(), "2026-11-04");
    return dashboardModel({
      ...base,
      home: {
        ...base.home,
        mobility: { today: mobility } as never,
        today: { ...base.home.today!, ...today },
      },
    });
  };

  it("does not call a day with mobility free", () => {
    const d = withToday({ free: true }, [
      { kind: "morning", name: "Morgenroutine", minutes: 10, done: false },
    ]);
    expect(d.upcoming?.title).toBe("Heute kein Kraft- oder Lauftraining");
  });

  it("keeps the cardio of the day next to the note about runs", () => {
    const d = withToday({
      free: false,
      cardio_planned: true,
      has_run_plan: true,
      plan_run_weekdays: [2],
    });
    expect(d.todayNote?.text).toMatch(/^Heute steht Cardio im Plan\. .*Läufe/);
    expect(d.todayNote?.action?.label).toBe("Laufwoche planen");
  });
});

describe("one main button and the cardio of the day", () => {
  const cardio = [
    {
      done: false,
      name: "Rad locker",
      minutes: 30,
      session_id: "c-1",
      plan_version_id: "plan-v1",
      intensity: "easy",
      modality: "bike",
    },
  ];
  const model = (
    day: string,
    today: Record<string, unknown> = {},
    more: Record<string, unknown> = {},
    workouts: Record<string, unknown>[] = [],
  ) => {
    const base = viewOn(weekPlan(workouts), day);
    return dashboardModel({
      ...base,
      home: {
        ...base.home,
        ...more,
        today: { ...base.home.today!, ...today },
      },
    } as ArnoldDashboardView);
  };
  const page = (d: ReturnType<typeof model>) =>
    html(<Dashboard d={d} onAsk={noop} go={noop} />);
  /** Texts of the main buttons on the page. */
  const mains = (d: ReturnType<typeof model>) =>
    [
      ...page(d).matchAll(
        /<button[^>]*data-color="primary"[^>]*>(.*?)<\/button>/g,
      ),
    ].map((m) => m[1]!.replace(/<[^>]+>/g, ""));
  const MOBILITY = {
    mobility: {
      today: [{ kind: "session", name: "Hüfte", minutes: 15, done: false }],
    },
  };
  const OPEN = {
    open_trainings: [
      {
        workout_id: "o",
        session_id: "upper",
        name: "Oberkörper",
        date: "2026-11-04",
        sets: 2,
      },
    ],
  };

  it("calls no day free that still offers cardio without a weekday", () => {
    const freeOn = (due: boolean) =>
      buildHomeAnalytics(weekPlan(), {
        reference_date: "2026-11-04",
        day_runs: {
          has_run_plan: false,
          runs: [],
          own_cardio: {
            units: !due
              ? []
              : [
                  {
                    plan_version_id: "pv",
                    intensity: "easy",
                    modality: "bike",
                    session_id: "c-any",
                    name: "Rad locker",
                    weekday: null,
                    minutes: 30,
                  },
                ],
            done: [],
          },
        },
      }).today?.free;
    expect(freeOn(true)).toBe(false);
    expect(freeOn(false)).toBe(true);
  });

  it("gives cardio its own row with a button", () => {
    const d = model("2026-11-03", { cardio_planned: true, cardio }, {}, [
      upperDone("2026-11-02"),
    ]);
    expect(d.today).toEqual([
      {
        id: "c-1",
        kind: "cardio",
        title: "Rad locker",
        sub: "Rad, locker · 30 Min.",
        state: "next",
      },
    ]);
    expect(d.todayNote).toBeUndefined();
    expect(mains(d)).toEqual(["Eintragen"]);
  });

  it("shows it as done without a button", () => {
    const done = { done: true, name: "Rad", minutes: 28, session_id: "c-1" };
    const d = model("2026-11-03", { cardio: [done] });
    expect(d.today).toMatchObject([{ state: "done", sub: "28 Min." }]);
    expect(page(d)).not.toContain("Eintragen");
  });

  it("has exactly one main button in every state", () => {
    const week = [upperDone("2026-11-02")];
    // Missed on Monday; then with cardio and mobility next to it.
    expect(mains(model("2026-11-04"))).toEqual([
      "Verpasst: Oberkörper nachholen",
    ]);
    expect(mains(model("2026-11-04", { cardio }, MOBILITY))).toEqual([
      "Verpasst: Oberkörper nachholen",
    ]);
    expect(mains(model("2026-11-04", { cardio }, OPEN))).toEqual([
      "Weitermachen",
    ]);
    expect(mains(model("2026-11-02"))).toEqual(["Starten"]);
    expect(mains(model("2026-11-03", {}, {}, week))).toEqual([
      "Unterkörper schon heute starten",
    ]);
    expect(mains(model("2026-11-03", {}, MOBILITY, week))).toEqual(["Starten"]);
  });

  it("says that the day is free above the mobility", () => {
    const text = page(model("2026-11-04", { free: true }, MOBILITY));
    const title = text.indexOf("Heute kein Kraft- oder Lauftraining");
    expect(title).toBeGreaterThan(-1);
    expect(title).toBeLessThan(text.indexOf("Hüfte"));
  });

  it("ends a sentence after a month with one dot", () => {
    const run = { ...upperDone("2026-11-02"), kind: "run", date: "2026-11-02" };
    const d = model(
      "2026-11-04",
      { has_run_plan: true },
      { week_sessions: [run] },
    );
    expect(d.todayNote?.text).toContain("2. Nov. Weitere Läufe");
  });

  it("does not promise a record after the first training", () => {
    const text = page(model("2026-11-02"));
    expect(text).toContain("gegenüber einem früheren Training steigerst");
    expect(text).not.toContain("Nach deinem ersten Training");
  });
});

describe("an open training", () => {
  const open = (date: string, more: Record<string, unknown> = {}) =>
    workout({
      workout_id: `open-${date}`,
      workout_date_local: date,
      status: "in_progress",
      plan_version_id: "plan-v1",
      session_id: "upper",
      session_name_snapshot: "Oberkörper",
      ...more,
    });
  const sets = (
    w: Record<string, unknown>,
    ...statuses: ("active" | "voided")[]
  ) =>
    statuses.map((status, i) =>
      set({
        set_id: `${String(w.workout_id)}-${i}`,
        workout_id: w.workout_id,
        set_number: i + 1,
        status,
      }),
    );
  const data = (
    workouts: Record<string, unknown>[],
    rows: Record<string, unknown>[],
  ) => weekPlan(workouts, rows);

  it("is listed with its sets and counts in no figure", () => {
    const now = open("2026-11-02");
    const view = viewOn(
      data([now], sets(now, "active", "voided")),
      "2026-11-02",
    );
    expect(view.home.open_trainings).toEqual([
      {
        workout_id: "open-2026-11-02",
        session_id: "upper",
        name: "Oberkörper",
        date: "2026-11-02",
        sets: 1,
      },
    ]);
    const without = viewOn(data([], []), "2026-11-02");
    expect(view.kpis).toEqual(without.kpis);
    expect(view.totals.workouts_in_period).toBe(0);
    expect(view.totals.sets_in_period).toBe(0);
    expect(view.home.today?.done).toEqual([]);
    expect(view.home.streak).toEqual(without.home.streak);
    expect(view.home.week_sessions).toEqual([]);
  });

  it("is never shown without an active set", () => {
    const empty = open("2026-11-02");
    const undone = open("2026-11-01");
    const view = viewOn(
      data([empty, undone], sets(undone, "voided")),
      "2026-11-02",
    );
    expect(view.home.open_trainings).toBeUndefined();
    expect(dashboardModel(view).openTrainings).toBeUndefined();
  });

  it("stands for today's unit under Heute, with its way back", () => {
    const now = open("2026-11-02");
    const view = viewOn(data([now], sets(now, "active")), "2026-11-02");
    const d = dashboardModel(view);
    expect(d.openTrainings).toEqual([
      {
        workoutId: "open-2026-11-02",
        sessionId: "upper",
        title: "Oberkörper",
        sub: "1 Satz gespeichert · noch nicht beendet",
      },
    ]);
    // Not a second time as the next unit, and nothing calls the day free.
    expect(d.today).toEqual([]);
    expect(d.todayNote).toBeUndefined();
    const card = html(<Dashboard d={d} onAsk={noop} go={noop} />);
    expect(card).toContain("Oberkörper ist offen");
    expect(card).toContain("Weitermachen");
    expect(card).not.toContain("Heute steht nichts an");
  });

  it("is not offered as missed too when it was begun on an earlier day", () => {
    const monday = open("2026-11-02");
    const d = dashboardModel(
      viewOn(data([monday], sets(monday, "active")), "2026-11-04"),
    );
    expect(d.openTrainings).toHaveLength(1);
    expect(d.upcoming).toMatchObject({ name: "Unterkörper" });
    expect(d.upcoming?.missed).toBeUndefined();
  });

  it("carries its date when it is older", () => {
    const old = open("2026-10-29", { session_id: "lower" });
    const view = viewOn(
      data([old], sets(old, "active", "active")),
      "2026-11-04",
    );
    const [row] = dashboardModel(view).openTrainings!;
    expect(row!.sub).toBe(
      "2 Sätze gespeichert · vom Do, 29. Okt. · noch nicht beendet",
    );
    expect(dashboardModel(view).upcoming?.title).toBe("Heute ist frei");
  });

  it("is told to the chat", () => {
    const now = open("2026-11-02");
    const view = viewOn(data([now], sets(now, "active")), "2026-11-02");
    const day = {
      date: "2026-11-02",
      source: "timezone",
      timezone: "Europe/Berlin",
    } as Parameters<typeof welcomeHint>[1];
    expect(welcomeHint(view, day)).toContain(
      "Offen ist noch das Krafttraining „Oberkörper“ von heute, 1 Satz gespeichert",
    );
    expect(welcomeHint(view, day)).not.toContain("Als Nächstes");
    const later = { ...day, date: "2026-11-05" };
    expect(
      welcomeHint(
        viewOn(data([now], sets(now, "active")), "2026-11-05"),
        later,
      ),
    ).toContain("vom 2.11.");
  });

  it("opens as tapped, without a question", async () => {
    const old = open("2026-10-29", { session_id: "lower" });
    const context = { workouts: [old] } as unknown as Parameters<
      typeof openTrainingOf
    >[0];
    const read = async () => ({ sets: sets(old, "active") }) as never;
    expect(
      await openTrainingOf(context, "upper", "2026-11-04", read),
    ).toMatchObject({ ask: true });
    expect(
      await openTrainingOf(
        context,
        "upper",
        "2026-11-04",
        read,
        "open-2026-10-29",
      ),
    ).toMatchObject({ ask: false, workout: { workout_id: "open-2026-10-29" } });
  });
});

describe("the very first training, still open", () => {
  it("is on the start screen too", () => {
    const now = workout({
      workout_id: "first",
      workout_date_local: "2026-11-02",
      status: "in_progress",
      plan_version_id: "plan-v1",
      session_id: "upper",
      session_name_snapshot: "Oberkörper",
    });
    const view = viewOn(
      weekPlan([now], [set({ workout_id: "first" })]),
      "2026-11-02",
    );
    const card = html(
      <Dashboard d={dashboardModel(view)} onAsk={noop} go={noop} />,
    );
    expect(card).toContain("Oberkörper ist offen");
  });
});
