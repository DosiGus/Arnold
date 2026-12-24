/**
 * The open units of the plan in a calendar week: planned strength and runs
 * show on their days, done ones once, and only free days are free.
 * Synthetic data only.
 */
import { describe, expect, it } from "vitest";
import {
  openPlanUnits,
  type OpenPlanUnitsInput,
  type PlanWeekUnit,
} from "../src/analytics/running/index.js";
import {
  createFixturePlanning,
  planFixtureDataset,
} from "../src/server/plan/fixture";
import { planUnits } from "../src/server/run/week";
import { RunWeekResponseSchema } from "../src/shared/run-contract";
import {
  weekDays,
  weekHeading,
  openItems,
  planRunToday,
  previewModel,
  thisWeekOf,
} from "../src/views/model/run";
import { workout } from "./fixtures/arnold-analytics";
import { cardServer } from "./fixtures/views-cards";

/** Monday 2026-03-02; "today" is the Wednesday. */
const WEEK = "2026-03-02";
const TODAY = "2026-03-04";
const unit = (
  kind: PlanWeekUnit["kind"],
  session_id: string,
  weekday: number | null,
  order = 1,
): PlanWeekUnit => ({ kind, session_id, name: session_id, weekday, order });
const UNITS = [
  unit("strength", "upper", 1, 1),
  unit("strength", "legs", 4, 2),
  unit("run", "easy", 2, 3),
  unit("run", "long", 6, 4),
];
const open = (over: Partial<OpenPlanUnitsInput> = {}) =>
  openPlanUnits({
    week_start: WEEK,
    today: TODAY,
    since: "2026-01-01",
    units: UNITS,
    trainings: [],
    ...over,
  }).map((u) => [u.session_id, u.date?.slice(8) ?? null, u.status]);

describe("openPlanUnits", () => {
  it("puts each unit on its day and marks days gone by", () => {
    expect(open()).toEqual([
      ["upper", "02", "missed"],
      ["easy", "03", "missed"],
      ["legs", "05", "planned"],
      ["long", "07", "planned"],
    ]);
  });

  it("counts a unit done on another day once, also by name or on the day of a free run", () => {
    expect(
      open({
        trainings: [
          // the leg day, done early
          { kind: "strength", session_id: "legs", name: null, date: WEEK },
          // a workout of an older version of the plan, known by its name
          { kind: "strength", session_id: "old", name: "upper", date: TODAY },
          // entered in the chat, without a plan unit
          { kind: "run", session_id: null, name: null, date: "2026-03-03" },
          { kind: "run", session_id: "long", name: null, date: TODAY },
        ],
      }),
    ).toEqual([]);
  });

  it("counts runs done on other days for the closest open runs", () => {
    const units = [unit("run", "tue", 2, 1), unit("run", "thu", 4, 2)];
    const free = (date: string, completed = true) => ({
      kind: "run" as const,
      session_id: null,
      name: null,
      date,
      completed,
    });
    // Monday and Wednesday instead of Tuesday and Thursday.
    expect(
      open({ units, trainings: [free(WEEK), free("2026-03-04")] }),
    ).toEqual([]);
    // One run counts once: the closest one.
    expect(open({ units, trainings: [free("2026-03-06")] })).toEqual([
      ["tue", "03", "missed"],
    ]);
    // The same day comes first, also for the later run.
    expect(
      open({ units, trainings: [free(WEEK), free("2026-03-03")] }),
    ).toEqual([]);
    // Only done runs move; they take no strength unit.
    expect(open({ units, trainings: [free(WEEK, false)] })).toHaveLength(2);
    expect(
      open({
        units: [unit("strength", "upper", 1), unit("cardio", "bike", 5)],
        trainings: [free("2026-03-03")],
      }),
    ).toHaveLength(2);
  });

  it("starts on the day the plan starts", () => {
    expect(open({ since: TODAY }).map((u) => u[0])).toEqual(["legs", "long"]);
    expect(open({ since: "2026-03-20" })).toEqual([]);
  });

  it("names units without a day instead of guessing one", () => {
    const units = [unit("strength", "upper", null)];
    expect(open({ units })).toEqual([["upper", null, "planned"]]);
    expect(open({ units, today: "2026-03-12" })).toEqual([
      ["upper", null, "missed"],
    ]);
  });

  it("follows an adjustment for a while", () => {
    const range = {
      start: TODAY,
      end: "2026-03-08",
      today_only: false,
      units: [
        unit("strength", "upper", 1, 1),
        unit("strength", "legs", 4, 2),
      ].map((u) => ({ ...u, name: `${u.name} short` })),
    };
    const shown = openPlanUnits({
      week_start: WEEK,
      today: TODAY,
      since: "2026-01-01",
      units: UNITS,
      adjustments: [range],
      trainings: [],
    });
    expect(shown.find((u) => u.session_id === "legs")).toMatchObject({
      date: "2026-03-05",
      name: "legs short",
      adjusted: true,
    });
    // Its day lies before the adjustment: gone by as in the plan, once.
    expect(shown.filter((u) => u.session_id === "upper")).toMatchObject([
      { date: "2026-03-02", status: "missed", adjusted: false },
    ]);
    // Other sessions for a while: the plan's own days are not claimed.
    const month = {
      ...range,
      start: WEEK,
      units: [unit("strength", "full", null)],
    };
    expect(open({ adjustments: [month] }).map((u) => [u[0], u[1]])).toEqual([
      ["easy", "03"],
      ["long", "07"],
      ["full", null],
    ]);
    // Only today: that unit today, the replaced day stays open.
    const today = {
      start: TODAY,
      end: TODAY,
      today_only: true,
      units: [unit("strength", "legs", 4)],
    };
    expect(open({ adjustments: [today] })).toContainEqual([
      "legs",
      "04",
      "planned",
    ]);
  });
});

/** The fixture plan with weekdays (Monday, Wednesday, Friday). */
function withWeekdays(done: boolean) {
  const base = planFixtureDataset("active_ppl");
  const day: Record<string, number> = {
    "pfx-s-push": 1,
    "pfx-s-pull": 3,
    "pfx-s-legs": 5,
  };
  const today = new Date().toLocaleDateString("sv", {
    timeZone: "Europe/Berlin",
  });
  return {
    ...base,
    planItems: base.planItems.map((i) => ({
      ...i,
      preferred_weekday: day[i.session_id],
    })),
    workouts: [
      ...base.workouts,
      ...(done
        ? [
            workout({
              workout_id: "w-done",
              workout_date_local: today,
              plan_version_id: "pfx-v2",
              session_id: "pfx-s-legs",
              session_name_snapshot: "Legs",
            }),
          ]
        : []),
    ],
  } as never;
}

const weekOf = async (dataset: never, offsetDays = 0) => {
  const server = await cardServer(createFixturePlanning(dataset));
  try {
    return await server.read("get_run_week", RunWeekResponseSchema, {
      timezone: "Europe/Berlin",
      date: new Date(Date.now() + offsetDays * 86_400_000).toLocaleDateString(
        "sv",
        { timeZone: "Europe/Berlin" },
      ),
    });
  } finally {
    await server.close();
  }
};

describe("get_run_week shows the plan", () => {
  it("lists planned strength on its days, counts it and calls only other days free", async () => {
    const week = await weekOf(withWeekdays(false), 7);
    expect(
      week.days.map((d) => (d.planned ?? []).map((u) => u.name).join()),
    ).toEqual(["Push", "", "Pull", "", "Legs", "", ""]);
    expect(week.summary.strength_open).toBe(3);
    expect(week.summary.strength_planned).toBe(0);
    expect(weekHeading(week).subtitle).toContain("Kraft: 0 gemacht, 3 offen");
    const card = weekDays(week.days, week.open_units, week.today);
    expect(card[0]!.items[0]).toMatchObject({
      name: "Push",
      detail: "laut Plan",
      status: "Geplant",
    });
    expect(card[1]!.items).toEqual([]);
    expect(card[1]!.empty).toBe("Frei");
  });

  it("does not show a session again that was done on another day", async () => {
    const week = await weekOf(withWeekdays(true));
    const names = [
      ...week.days.flatMap((d) => d.planned ?? []),
      ...(week.open_units ?? []),
    ].map((u) => u.name);
    expect(names).not.toContain("Legs");
    expect(week.summary.strength_completed).toBe(1);
    expect(week.summary.strength_open).toBe(names.length);
  });

  it("does not list a strength session again while it is running", async () => {
    const data = withWeekdays(true) as unknown as {
      workouts: { workout_id: string; status: string }[];
    };
    data.workouts.find((w) => w.workout_id === "w-done")!.status =
      "in_progress";
    const week = await weekOf(data as never);
    expect(week.days.flatMap((d) => d.planned ?? [])).not.toContainEqual(
      expect.objectContaining({ name: "Legs" }),
    );
    const today = weekDays(week.days, week.open_units, week.today).find(
      (d) => d.today,
    )!;
    expect(today.items.filter((i) => i.name === "Legs")).toMatchObject([
      { status: "Begonnen" },
    ]);
    expect(week.summary.strength_completed).toBe(0);
  });

  it("names sessions without a weekday and calls no day free then", async () => {
    const week = await weekOf(planFixtureDataset("active_ppl") as never, 7);
    expect(week.open_units!.map((u) => u.name)).toEqual([
      "Push",
      "Pull",
      "Legs",
    ]);
    expect(week.summary.strength_open).toBe(3);
    expect(openItems(week.open_units)[0]).toMatchObject({
      status: "Geplant",
    });
    for (const day of weekDays(week.days, week.open_units, week.today))
      expect(day.empty).toBe("Nichts fest geplant");
  });
});

describe("the run card for today", () => {
  it("knows a run the plan holds today that nothing is entered for", () => {
    const planned = [{ kind: "run", name: "Grundlage" }];
    const at = (date: string) =>
      planRunToday({ today: TODAY, days: [{ date, planned }] } as never);
    expect(at(TODAY)).toMatchObject({ name: "Grundlage" });
    expect(at(WEEK)).toBeNull();
  });
});

/*
 * Coordinator finding 23.12.2026: a done cardio training was nowhere in the
 * week: its plan unit counted as done and the day looked free.
 */
describe("done cardio in the week", () => {
  const today = () =>
    new Date().toLocaleDateString("sv", { timeZone: "Europe/Berlin" });
  const AFTER = "Cardio nach dem Krafttraining";
  const stamp = {
    created_at_utc: "2026-03-01T08:00:00Z",
    updated_at_utc: "2026-03-01T08:00:00Z",
    row_revision: 1,
  };
  /** A done cardio training of today; `unit` is the plan's cardio today. */
  function withCardio(input: {
    name: string;
    session_id?: string;
    minutes?: number;
    modality?: "bike";
    unit?: boolean;
    strength?: boolean;
  }) {
    const data = withWeekdays(input.strength ?? false) as unknown as Record<
      string,
      unknown[]
    >;
    return {
      ...data,
      planCardioSessions: input.unit
        ? [
            {
              plan_cardio_session_id: "c-1",
              plan_version_id: "pfx-v2",
              session_id: "pfx-s-bike",
              session_order: 4,
              session_name: "Rad locker",
              preferred_weekday:
                new Date(`${today()}T00:00:00Z`).getUTCDay() || 7,
              minutes: 30,
              intensity: "easy",
              modality: "bike",
              status: "active",
              row_revision: 1,
            },
          ]
        : [],
      workouts: [
        ...data.workouts!,
        workout({
          workout_id: "w-cardio",
          activity_type: "cardio",
          workout_date_local: today(),
          plan_version_id: input.session_id ? "pfx-v2" : null,
          session_id: input.session_id ?? null,
          session_name_snapshot: input.name,
        }),
      ],
      cardioResults: [
        {
          ...stamp,
          workout_id: "w-cardio",
          activity_type: "cardio",
          ...(input.minutes === undefined ? {} : { minutes: input.minutes }),
          ...(input.modality ? { modality: input.modality } : {}),
          ...(input.session_id
            ? { plan_version_id: "pfx-v2", session_id: input.session_id }
            : {}),
          result_source: "watch",
        },
      ],
    } as never;
  }
  const todayOf = async (dataset: never) => {
    const week = await weekOf(dataset);
    const day = weekDays(week.days, week.open_units, week.today).find(
      (d) => d.today,
    )!;
    return { week, day };
  };

  it("stands on its day with kind and minutes, and is no run", async () => {
    const { week, day } = await todayOf(
      withCardio({ name: "Cardio", minutes: 25, modality: "bike" }),
    );
    expect(day.items.filter((i) => i.name === "Cardio")).toMatchObject([
      { detail: "Rad · 25 Min.", status: "Gemacht", done: true },
    ]);
    expect(week.summary).toMatchObject({
      runs_completed: 0,
      runs_planned: 0,
      run_minutes_completed: 0,
    });
    expect(week.days.find((d) => d.is_today)!.runs).toEqual([]);
  });

  it("shows the plan's cardio once when it is done", async () => {
    const { week, day } = await todayOf(
      withCardio({
        name: "Rad locker",
        session_id: "pfx-s-bike",
        minutes: 30,
        unit: true,
      }),
    );
    expect(day.items.filter((i) => i.name === "Rad locker")).toMatchObject([
      { status: "Gemacht" },
    ]);
    expect(week.days.flatMap((d) => d.planned ?? [])).not.toContainEqual(
      expect.objectContaining({ kind: "cardio" }),
    );
  });

  it("keeps cardio after strength with that day and the plan's cardio open", async () => {
    const { day } = await todayOf(
      withCardio({ name: AFTER, minutes: 10, unit: true, strength: true }),
    );
    const names = day.items.map((i) => i.name);
    expect(names.indexOf(AFTER)).toBeGreaterThan(names.indexOf("Legs"));
    expect(day.items.filter((i) => i.name === "Rad locker")).toMatchObject([
      { status: "Geplant" },
    ]);
  });

  it("names no minutes that nobody knows", async () => {
    const { day } = await todayOf(withCardio({ name: "Cardio" }));
    expect(day.items.find((i) => i.name === "Cardio")).toMatchObject({
      detail: "",
      status: "Gemacht",
    });
  });
});

describe("a run that is another one this week", () => {
  const planned = (session_id: string, name: string, run_type: string) => ({
    kind: "run",
    session_id,
    name,
    run_type,
    minutes_min: 47,
    minutes_max: 47,
    status: "planned",
    adjusted: false,
  });
  const week = {
    today: TODAY,
    week_start: WEEK,
    week_end: "2026-03-08",
    sessions: [],
    days: [
      {
        date: TODAY,
        runs: [],
        strength: [],
        planned: [planned("s-1", "Fahrtspiel", "fartlek")],
      },
      {
        date: "2026-03-06",
        runs: [],
        strength: [],
        planned: [planned("s-2", "Langer Lauf", "long")],
      },
    ],
    suggestions: [
      {
        session_id: "s-1",
        date: TODAY,
        run_type: "base",
        minutes: 30,
        minutes_reserved: false,
      },
    ],
    notes: [{ code: "session_dropped", session_id: "s-2", text: "Pause." }],
  } as never as Parameters<typeof thisWeekOf>[0];
  const rows = weekDays(week.days, [], TODAY, [], thisWeekOf(week)).map(
    (d) => d.items[0]!,
  );

  it("stands there as it counts, the plan's kind only behind it", () => {
    expect(rows[0]).toMatchObject({
      name: "Lockerer Dauerlauf",
      detail: "30 Min. · im Plan: Fahrtspiel, 47 Min.",
      status: "Geplant",
    });
    expect(planRunToday(week)).toMatchObject({ name: "Lockerer Dauerlauf" });
  });

  it("is never planned and left out at once", () => {
    expect(rows[1]).toMatchObject({
      name: "Langer Lauf",
      detail: "im Plan: 47 Min.",
      status: "Nicht eingeplant",
    });
  });
});

describe("a step of a run", () => {
  it("is said in words, never as bare numbers", () => {
    const { notes } = previewModel({
      from: WEEK,
      to: "2026-03-08",
      days: [],
      open_units: [],
      levels: [
        { session_id: "s-1", session_name: "Tempolauf", from: 0, to: 1 },
      ],
      dropped: [],
      notes: [],
    } as never);
    expect(notes).toContain(
      "Tempolauf: etwas schwerer als bisher (eine Stufe höher).",
    );
  });
});

describe("the plan's units and what the user changed", () => {
  // Monday 2 March 2026; Push Monday, Pull Wednesday, Legs Friday.
  const at = (over: object = {}) =>
    ({ ...(withWeekdays(false) as object), ...over }) as never;
  const base = withWeekdays(false) as {
    plans: { plan_version_id: string }[];
    planItems: { plan_version_id: string; session_id: string }[];
    workouts: object[];
  };
  const shown = (data: never) => {
    const { open, byDate } = planUnits(
      data,
      WEEK,
      "2026-03-08",
      WEEK,
      "Europe/Berlin",
      ["strength"],
    );
    return {
      open: open.map((u) => u.name),
      days: Object.fromEntries(
        [...byDate].map(([d, units]) => [d.slice(8), units.map((u) => u.name)]),
      ),
    };
  };
  /** A confirmed adjustment; its version keeps no weekdays. */
  const adjusted = (over: object, only?: string) => {
    const active = base.plans.find((p) => p.plan_version_id === "pfx-v2")!;
    return at({
      plans: [
        ...base.plans,
        {
          ...active,
          plan_version_id: "temp",
          plan_family_id: "temp-family",
          status: "temporary",
          activated_at_utc: null,
        },
      ],
      planItems: [
        ...base.planItems,
        ...base.planItems
          .filter(
            (i) =>
              i.plan_version_id === "pfx-v2" &&
              (!only || i.session_id === only),
          )
          .map((i) => ({
            ...i,
            plan_version_id: "temp",
            preferred_weekday: null,
          })),
      ],
      planAdjustments: [
        {
          plan_adjustment_id: "pa",
          plan_version_id: "temp",
          base_plan_version_id: "pfx-v2",
          status: "confirmed",
          ...over,
        },
      ],
    });
  };
  const usual = { "02": ["Push"], "04": ["Pull"], "06": ["Legs"] };

  it("keep their days during an adjustment for a while", () => {
    for (const kind of ["week", "range"])
      expect(
        shown(
          adjusted({
            kind,
            start_date_local: WEEK,
            end_date_local: "2026-03-08",
          }),
        ),
      ).toEqual({ open: [], days: usual });
  });

  it("stand on the one day an adjustment is for, also a later one", () => {
    const { days } = shown(
      adjusted(
        {
          kind: "range",
          start_date_local: "2026-03-03",
          end_date_local: "2026-03-03",
        },
        "pfx-s-legs",
      ),
    );
    expect(days["03"]).toEqual(["Legs"]);
    expect(days["06"]).toBeUndefined();
  });

  it("stay open after a discarded strength workout", () => {
    const cancelled = {
      ...workout({
        workout_id: "w-gone",
        workout_date_local: WEEK,
        plan_version_id: "pfx-v2",
        session_id: "pfx-s-push",
        session_name_snapshot: "Push",
      }),
      status: "cancelled",
    };
    expect(shown(at({ workouts: [...base.workouts, cancelled] })).days).toEqual(
      usual,
    );
  });
});
