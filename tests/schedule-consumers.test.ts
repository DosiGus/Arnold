/**
 * One answer to "what is next" for everyone who asks: the card, "heute
 * kürzer", the training during an adjustment and the watch. Plan days Monday,
 * Thursday and Saturday; synthetic data, fixed clock.
 */
import { describe, expect, it } from "vitest";
import { leftOutOn } from "../src/analytics/adjusted-days";
import { nextSession } from "../src/analytics/home";
import { prepareAnalyticsInput } from "../src/analytics/eligibility";
import { trainingView } from "../src/server/plan/adjustment-rules";
import { planFixtureDataset } from "../src/server/plan/fixture";
import { buildDirectory, planMark } from "../src/server/watch/plan";
import { deliveryOf } from "../src/server/watch/delivery";
import {
  PlanAdjustmentWriteResponseSchema,
  type PlanAdjustmentWriteOperation,
} from "../src/shared/plan-adjustment-contract";
import type { ArnoldDataset } from "../src/shared/arnold-schema-v1";
import { workout } from "./fixtures/arnold-analytics";
import { harness, type Harness } from "./fixtures/arnold-plan";

// Tuesday, 17 November 2026, 10:00 in Berlin. Monday's session was missed.
const NOW = "2026-11-17T09:00:00Z";
const ALL = {
  from: null,
  to: null,
  exercise_ids: null,
  plan_version_ids: null,
  session_ids: null,
  workout_ids: null,
  set_types: null,
  workout_statuses: null,
} as const;

/** The plan fixture with a fixed weekday per session, in plan order. */
function fixedDays(): ArnoldDataset {
  const data = planFixtureDataset("active_ppl");
  const active = data.plans.find((p) => p.status === "active")!;
  return {
    ...data,
    planItems: data.planItems.map((i) =>
      i.plan_version_id === active.plan_version_id
        ? { ...i, preferred_weekday: [1, 4, 6][i.session_order - 1]! }
        : i,
    ),
  };
}

const sessionId = (data: ArnoldDataset, order: number) => {
  const active = data.plans.find((p) => p.status === "active")!;
  return data.planItems.find(
    (i) =>
      i.plan_version_id === active.plan_version_id && i.session_order === order,
  )!.session_id;
};

const next = (data: ArnoldDataset, today: string) =>
  nextSession(prepareAnalyticsInput(data, ALL), today)!;

let requests = 0;
async function write(
  h: Harness,
  operation: PlanAdjustmentWriteOperation,
  input: Record<string, unknown>,
) {
  const response = PlanAdjustmentWriteResponseSchema.parse(
    await h.plans.adjustments.execute(operation, {
      request_id: `sched-${++requests}`,
      ...input,
    }),
  );
  expect(response.error, response.error?.message).toBeNull();
  return response.result!.plan_adjustment;
}

async function adjust(input: Record<string, unknown>) {
  const data = fixedDays();
  const h = harness("active_ppl", { now: NOW, dataset: data });
  const view = await write(h, "create_plan_adjustment", {
    timezone: "Europe/Berlin",
    ...input,
  });
  await write(h, "confirm_plan_adjustment", {
    plan_adjustment_id: view.adjustment.plan_adjustment_id,
    expected_row_revision: view.adjustment.row_revision,
  });
  return { data, view, during: trainingView(await h.dataset(), new Date(NOW)) };
}

describe("the watch (next by its own day)", () => {
  const data = fixedDays();

  it("names the unit the card offers", () => {
    expect(buildDirectory(data, "de", "2026-11-17").next).toBe(
      sessionId(data, 1),
    );
    // Thursday: the day's own session, not the missed one.
    expect(buildDirectory(data, "de", "2026-11-19").next).toBe(
      sessionId(data, 2),
    );
  });

  it("moves its mark only when another session is next", () => {
    const tuesday = planMark(data, "2026-11-17");
    expect(planMark(data, "2026-11-18")).toBe(tuesday);
    expect(planMark(data, "2026-11-19")).not.toBe(tuesday);
    // A watch counts as current by its own day.
    const watch = {
      app_version: "1.0.0",
      plan_mark: tuesday,
      current_mark: tuesday,
    };
    expect(deliveryOf(planMark(data), [watch])).toBe("delivered");
  });
});

describe('"heute kürzer" on a day without a session', () => {
  it("cuts the missed one the card offers first, and it is today's", async () => {
    const { data, view, during } = await adjust({
      kind: "today",
      minutes_per_session: 30,
    });
    expect(next(data, "2026-11-17").session_id).toBe(sessionId(data, 1));
    expect(view.sessions.map((s) => s.session_id)).toEqual([
      sessionId(data, 1),
    ]);
    expect(next(during, "2026-11-17")).toMatchObject({
      session_id: sessionId(data, 1),
      date: "2026-11-17",
    });
    expect(buildDirectory(during, "de", "2026-11-17").next).toBe(
      sessionId(data, 1),
    );
  });
});

describe("during an adjustment for a while", () => {
  it("offers no session of the plan that the adjustment left out", async () => {
    const { data, during } = await adjust({
      kind: "week",
      minutes_per_session: 30,
    });
    // Monday's session lies before the adjustment and is not part of it.
    expect(next(during, "2026-11-17")).toMatchObject({
      session_id: sessionId(data, 2),
      date: "2026-11-19",
    });
    expect(next(during, "2026-11-17").following).toBeUndefined();
  });

  it("a single later day holds its unit on that day, as „today“ does", async () => {
    const data = fixedDays();
    const h = harness("active_ppl", { now: NOW, dataset: data });
    const view = await write(h, "create_plan_adjustment", {
      timezone: "Europe/Berlin",
      kind: "range",
      start_date_local: "2026-11-18",
      end_date_local: "2026-11-18",
      minutes_per_session: 20,
      session_id: sessionId(data, 3),
    });
    await write(h, "confirm_plan_adjustment", {
      plan_adjustment_id: view.adjustment.plan_adjustment_id,
      expected_row_revision: view.adjustment.row_revision,
    });
    const during = trainingView(
      await h.dataset(),
      new Date("2026-11-18T09:00:00Z"),
    );
    expect(next(during, "2026-11-18")).toMatchObject({
      session_id: sessionId(data, 3),
      date: "2026-11-18",
    });
  });

  it.each([false, true])(
    "what it left out is not missed after it (called off early: %s)",
    async (calledOff) => {
      const data = fixedDays();
      const h = harness("active_ppl", {
        now: "2026-11-16T05:00:00Z",
        dataset: data,
      });
      const { adjustment } = await write(h, "create_plan_adjustment", {
        timezone: "Europe/Berlin",
        kind: "range",
        start_date_local: "2026-11-16",
        end_date_local: "2026-11-19",
        sessions_per_week: 1,
      });
      const confirmed = await write(h, "confirm_plan_adjustment", {
        plan_adjustment_id: adjustment.plan_adjustment_id,
        expected_row_revision: adjustment.row_revision,
      });
      const stored = await h.dataset();
      const kept = new Set(
        stored.planItems
          .filter((i) => i.plan_version_id === adjustment.plan_version_id)
          .map((i) => i.session_id),
      );
      const left = [1, 2]
        .map((order) => sessionId(data, order))
        .filter((id) => !kept.has(id));
      expect(left.length).toBeGreaterThan(0);
      const after = calledOff
        ? {
            ...stored,
            planAdjustments: stored.planAdjustments.map((a) => ({
              ...a,
              status: "cancelled" as const,
              // 00:30 on Friday in Berlin, still Thursday in UTC.
              cancelled_at_utc: "2026-11-19T23:30:00Z",
            })),
          }
        : stored;
      expect(confirmed.adjustment.status).toBe("confirmed");
      const view = trainingView(after, new Date("2026-11-20T09:00:00Z"));
      // What the adjustment kept was trained; only the rest is in question.
      const trained = {
        ...view,
        workouts: [
          ...view.workouts,
          ...[...kept].map((session_id, i) =>
            workout({
              workout_id: `kept-${i}`,
              workout_date_local: "2026-11-16",
              plan_version_id: adjustment.plan_version_id,
              session_id,
            }),
          ),
        ],
      } as ArnoldDataset;
      const friday = nextSession(
        prepareAnalyticsInput(trained, ALL),
        "2026-11-20",
        "Europe/Berlin",
      )!;
      expect(friday.date! >= "2026-11-20").toBe(true);
    },
  );

  it("goes back to the plan after its last day", async () => {
    const { data, view, during } = await adjust({
      kind: "week",
      minutes_per_session: 30,
    });
    const end = view.adjustment.end_date_local;
    expect(end).toBe("2026-11-22");
    // Both sessions of the adjustment are trained.
    const done = [
      [2, "2026-11-19"],
      [3, "2026-11-21"],
    ] as const;
    const trained = {
      ...during,
      workouts: [
        ...during.workouts,
        ...done.map(([order, date]) =>
          workout({
            workout_id: `w-${date}`,
            workout_date_local: date,
            session_id: sessionId(data, order),
          }),
        ),
      ],
    } as ArnoldDataset;
    const after = next(trained, "2026-11-21");
    expect(after).toMatchObject({
      session_id: sessionId(data, 1),
      date: "2026-11-23",
      after_adjustment: true,
      plan_version_id: data.plans.find((p) => p.status === "active")!
        .plan_version_id,
    });
  });
});

describe("a plan set up shortly after midnight", () => {
  // 00:30 on Tuesday in Berlin is still Monday in UTC.
  const setUp = (): ArnoldDataset => {
    const data = fixedDays();
    return {
      ...data,
      plans: data.plans
        .filter((p) => p.status === "active")
        .map((p) => ({ ...p, activated_at_utc: "2026-11-16T23:30:00Z" })),
    };
  };

  it("has missed nothing of the day before", () => {
    const data = setUp();
    const on = (zone: string | null) =>
      nextSession(prepareAnalyticsInput(data, ALL), "2026-11-17", zone);
    expect(on("Europe/Berlin")).toMatchObject({
      session_id: sessionId(data, 2),
      date: "2026-11-19",
    });
    // Without a known zone the UTC day is all there is.
    expect(on(null)).toMatchObject({ session_id: sessionId(data, 1) });
    // The watch names the same unit.
    expect(buildDirectory(data, "de", "2026-11-17", "Europe/Berlin").next).toBe(
      sessionId(data, 2),
    );
  });
});

it("a replaced adjustment: before the change of the plan both speak, in any order", () => {
  const old = {
    from: "2026-11-16",
    to: "2026-11-17",
    session_ids: new Set(["a"]),
  };
  // Its successor keeps the first day and now holds another session.
  const made = {
    from: "2026-11-16",
    to: "2026-11-22",
    session_ids: new Set(["b"]),
  };
  for (const days of [
    [old, made],
    [made, old],
  ]) {
    expect(leftOutOn(days, "2026-11-17", "b")).toBe(true);
    expect(leftOutOn(days, "2026-11-18", "b")).toBe(false);
    expect(leftOutOn(days, "2026-11-18", "a")).toBe(true);
    expect(leftOutOn(days, "2026-11-23", "a")).toBe(false);
  }
});
