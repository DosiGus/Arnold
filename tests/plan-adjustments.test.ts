/**
 * UX-008: adjustment for a while.
 *
 * All data is synthetic (plan fixture "Push Pull Legs angepasst", pfx-v2).
 * The clock is fixed in every test; no test depends on the time or zone of
 * the machine it runs on.
 */
import { describe, expect, it, vi } from "vitest";
import { harness, type Harness } from "./fixtures/arnold-plan";
import { planFixtureDataset } from "../src/server/plan/fixture";
import { adjustmentModel } from "../src/views/model/plan-change";
import type { ShortenRequest } from "../src/analytics/planner/types";
import {
  adjustmentPeriod,
  appliesAt,
  isBasicExercise,
  runningAdjustment,
  trainingView,
  type AdjustedItem,
} from "../src/server/plan/adjustment-rules";
import { exerciseBudget } from "../src/shared/onboarding-profile";
import { nextSession } from "../src/analytics/home";
import { prepareAnalyticsInput } from "../src/analytics/eligibility";
import { proposeActivePlan } from "../src/server/workout/proposal";
import { buildDirectory, planMark } from "../src/server/watch/plan";
import { WorkoutLoggingService } from "../src/server/workout/service";
import { FixtureAuthorizationGuard } from "../src/server/workout/infrastructure";
import {
  PlanAdjustmentWriteResponseSchema,
  type PlanAdjustmentWriteOperation,
} from "../src/shared/plan-adjustment-contract";
import {
  ArnoldDatasetSchema,
  type ArnoldDataset,
  type ArnoldExercise,
  type ArnoldPlanAdjustment,
  type ArnoldPlanItem,
} from "../src/shared/arnold-schema-v1";

/** What `shorten` was asked with: the only trace of the other sessions' sets. */
const cuts: ShortenRequest[] = [];
vi.mock("../src/analytics/planner/shorten", async (original) => {
  const real =
    await original<typeof import("../src/analytics/planner/shorten")>();
  return {
    ...real,
    shorten: (request: ShortenRequest) => {
      cuts.push(request);
      return real.shorten(request);
    },
  };
});

// Tuesday, 17 November 2026, 10:00 in Berlin.
const NOW = "2026-11-17T09:00:00Z";
const TZ = "Europe/Berlin";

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

let requests = 0;
const rid = () => `adj-${++requests}`;

async function write(
  h: Harness,
  operation: PlanAdjustmentWriteOperation,
  input: Record<string, unknown>,
) {
  return PlanAdjustmentWriteResponseSchema.parse(
    await h.plans.adjustments.execute(operation, input),
  );
}

async function create(h: Harness, input: Record<string, unknown>) {
  const response = await write(h, "create_plan_adjustment", {
    request_id: rid(),
    timezone: TZ,
    ...input,
  });
  expect(
    response.error,
    `${response.error?.code} ${response.error?.message}`,
  ).toBeNull();
  return response.result!.plan_adjustment;
}

async function confirm(h: Harness, adjustment: ArnoldPlanAdjustment) {
  const response = await write(h, "confirm_plan_adjustment", {
    request_id: rid(),
    plan_adjustment_id: adjustment.plan_adjustment_id,
    expected_row_revision: adjustment.row_revision,
  });
  expect(response.error).toBeNull();
  return response.result!.plan_adjustment;
}

const activeRows = (data: ArnoldDataset) => ({
  plan: data.plans.find((p) => p.plan_version_id === "pfx-v2"),
  items: data.planItems.filter((i) => i.plan_version_id === "pfx-v2"),
});

/** A confirmed adjustment row for the pure rules. */
const row = (
  start: string,
  end: string,
  timezone = TZ,
): ArnoldPlanAdjustment => ({
  plan_adjustment_id: "pa-1",
  plan_version_id: "temp-1",
  base_plan_version_id: "pfx-v2",
  kind: "range",
  start_date_local: start,
  end_date_local: end,
  timezone,
  minutes_per_session: null,
  sessions_per_week: null,
  reason: null,
  status: "confirmed",
  confirmed_at_utc: "2026-11-17T08:00:00.000Z",
  cancelled_at_utc: null,
  created_at_utc: "2026-11-17T08:00:00.000Z",
  updated_at_utc: "2026-11-17T08:00:00.000Z",
  row_revision: 2,
});

describe("days in the user's zone", () => {
  it("means today, until Sunday, until month end", () => {
    expect(adjustmentPeriod("today", "2026-11-17")).toEqual({
      start: "2026-11-17",
      end: "2026-11-17",
      capped: false,
    });
    // Tuesday → Sunday of the same week.
    expect(adjustmentPeriod("week", "2026-11-17").end).toBe("2026-11-22");
    // A Sunday is its own last day.
    expect(adjustmentPeriod("week", "2026-11-22").end).toBe("2026-11-22");
    expect(adjustmentPeriod("month", "2026-11-17").end).toBe("2026-11-30");
    expect(adjustmentPeriod("month", "2028-02-03").end).toBe("2028-02-29");
    expect(adjustmentPeriod("month", "2026-12-31").end).toBe("2026-12-31");
  });

  it("applies from local midnight of the first day to local midnight after the last", () => {
    const a = row("2026-11-20", "2026-11-22");
    // Berlin is UTC+1 in November.
    expect(appliesAt(a, new Date("2026-11-19T22:59:59Z"))).toBe(false);
    expect(appliesAt(a, new Date("2026-11-19T23:00:00Z"))).toBe(true);
    expect(appliesAt(a, new Date("2026-11-22T22:59:59Z"))).toBe(true);
    expect(appliesAt(a, new Date("2026-11-22T23:00:00Z"))).toBe(false);
  });

  it("counts midnight in the adjustment's own zone, east and west of UTC", () => {
    const tokyo = row("2026-11-20", "2026-11-20", "Asia/Tokyo"); // UTC+9
    expect(appliesAt(tokyo, new Date("2026-11-19T14:59:59Z"))).toBe(false);
    expect(appliesAt(tokyo, new Date("2026-11-19T15:00:00Z"))).toBe(true);
    expect(appliesAt(tokyo, new Date("2026-11-20T14:59:59Z"))).toBe(true);
    expect(appliesAt(tokyo, new Date("2026-11-20T15:00:00Z"))).toBe(false);
    const la = row("2026-11-20", "2026-11-20", "America/Los_Angeles"); // UTC-8
    expect(appliesAt(la, new Date("2026-11-20T07:59:59Z"))).toBe(false);
    expect(appliesAt(la, new Date("2026-11-20T08:00:00Z"))).toBe(true);
    expect(appliesAt(la, new Date("2026-11-21T07:59:59Z"))).toBe(true);
    expect(appliesAt(la, new Date("2026-11-21T08:00:00Z"))).toBe(false);
  });

  it("never applies a draft or a cancelled adjustment", () => {
    const at = new Date("2026-11-20T12:00:00Z");
    expect(
      appliesAt({ ...row("2026-11-20", "2026-11-20"), status: "draft" }, at),
    ).toBe(false);
    expect(
      appliesAt(
        { ...row("2026-11-20", "2026-11-20"), status: "cancelled" },
        at,
      ),
    ).toBe(false);
  });
});

describe("the three cases of the owner", () => {
  it("„Ich habe heute nur 20 Minuten“: the session due today, shortened, only today", async () => {
    const h = harness("active_ppl", { now: NOW });
    const before = await h.dataset();
    const due = nextSession(prepareAnalyticsInput(before, ALL))!;
    const view = await create(h, { kind: "today", minutes_per_session: 20 });
    expect(view.adjustment).toMatchObject({
      kind: "today",
      status: "draft",
      start_date_local: "2026-11-17",
      end_date_local: "2026-11-17",
    });
    expect(view.normal_from).toBe("2026-11-18");
    expect(view.sessions.map((s) => s.session_id)).toEqual([due.session_id]);
    const [session] = view.sessions;
    expect(session!.exercises.length).toBeLessThanOrEqual(
      exerciseBudget(20).max,
    );
    // Either it fits, or the answer says that it does not (never in silence).
    if (session!.minutes! > 20)
      expect(view.shortened![0]).toMatchObject({ fits: false });
    // Old → new names only what changed, never the other sessions.
    expect(view.changes.length).toBeGreaterThan(0);
    expect(view.changes.every((c) => c.session_id === due.session_id)).toBe(
      true,
    );
  });

  it("says so instead of adjusting when today was already trained", async () => {
    const h = harness("active_ppl", { now: NOW });
    const logging = new WorkoutLoggingService({
      mode: "fixture",
      trackerId: (await h.dataset()).config.tracker_id,
      store: h.store,
      authorization: new FixtureAuthorizationGuard(
        (await h.dataset()).config.tracker_id,
      ),
      clock: () => new Date(NOW),
    });
    const started = await logging.startWorkout({
      request_id: "w-today",
      workout_date_local: "2026-11-17",
      timezone: TZ,
      session_name: "Pull",
    });
    expect(started.ok, started.error?.message).toBe(true);
    const workout = started.result!.workout!;
    const due = (extra: object = {}) =>
      write(h, "create_plan_adjustment", {
        request_id: rid(),
        timezone: TZ,
        kind: "today",
        minutes_per_session: 20,
        session_id: "pfx-s-pull",
        ...extra,
      });
    const logged = await logging.logWorkoutSets({
      request_id: "w-today-set",
      workout_id: workout.workout_id,
      sets: [
        {
          exercise_id: "plan-fx-bench",
          set_type: "working",
          reps: 8,
          reps_basis: "total",
          load_kg: 60,
          load_basis: "total",
          implement_count: 1,
          execution_mode: "bilateral_simultaneous",
          side: "both",
        },
      ],
    });
    expect(logged.ok, logged.error?.message).toBe(true);
    // Begun and with a set: it says so and makes no second one.
    const open = await due();
    expect(open.error?.message).toContain("„Pull“ läuft heute schon");
    expect((await h.dataset()).planAdjustments ?? []).toHaveLength(0);
    // Another unit is not in the way.
    expect((await due({ session_id: "pfx-s-legs" })).error).toBeNull();
    const current = (await h.dataset()).workouts.find(
      (w) => w.workout_id === workout.workout_id,
    )!;
    const done = await logging.completeWorkout({
      request_id: "w-today-done",
      workout_id: workout.workout_id,
      expected_row_revision: current.row_revision,
    });
    expect(done.ok, done.error?.message).toBe(true);
    const before = await h.dataset();
    const refused = await write(h, "create_plan_adjustment", {
      request_id: rid(),
      timezone: TZ,
      kind: "today",
      minutes_per_session: 20,
    });
    expect(refused.error?.code).toBe("ALREADY_TRAINED_TODAY");
    expect(refused.error?.message).toContain("schon trainiert");
    expect(await h.dataset()).toEqual(before);
  });

  it("„Ich habe diese Woche wenig Zeit“: until Sunday, fewer days, shorter", async () => {
    const h = harness("active_ppl", { now: NOW });
    const view = await create(h, {
      kind: "week",
      sessions_per_week: 2,
      minutes_per_session: 30,
    });
    expect(view.adjustment.start_date_local).toBe("2026-11-17");
    expect(view.adjustment.end_date_local).toBe("2026-11-22");
    expect(view.sessions).toHaveLength(2);
    for (const s of view.sessions) expect(s.minutes!).toBeLessThanOrEqual(30);
    // Starts with the session that is due next.
    const due = nextSession(prepareAnalyticsInput(await h.dataset(), ALL))!;
    expect(view.sessions[0]!.session_id).toBe(due.session_id);
    expect(
      view.changes.some(
        (c) =>
          c.field === "days_per_week" && c.before === "3" && c.after === "2",
      ),
    ).toBe(true);
  });

  it("„Ich habe diesen Monat keine Zeit“: until month end, short full-body sessions", async () => {
    const h = harness("active_ppl", { now: NOW });
    const view = await create(h, { kind: "month" });
    expect(view.adjustment.end_date_local).toBe("2026-11-30");
    expect(view.normal_from).toBe("2026-12-01");
    expect(view.sessions).toHaveLength(2);
    const data = await h.dataset();
    const muscle = new Map(
      data.exercises.map((e) => [e.exercise_id, e.primary_muscle]),
    );
    for (const s of view.sessions) {
      expect(s.session_name).toMatch(/^Ganzkörper kurz [AB]$/);
      expect(s.minutes!).toBeLessThanOrEqual(30);
      const groups = s.exercises.map((e) => muscle.get(e.exercise_id));
      // A full-body session: no muscle group twice where the plan allows it.
      expect(new Set(groups).size).toBe(groups.length);
    }
  });

  it("a holiday: a range with exercises swapped for what is there", async () => {
    const h = harness("active_ppl", { now: NOW });
    const view = await create(h, {
      kind: "range",
      start_date_local: "2026-12-01",
      end_date_local: "2026-12-14",
      reason: "Urlaub",
      replacements: [
        {
          from_exercise_id: "plan-fx-bench",
          to_exercise_id: "plan-fx-db-bench",
        },
      ],
    });
    const swapped = view.sessions
      .flatMap((s) => s.exercises)
      .find((e) => e.exercise_id === "plan-fx-db-bench")!;
    expect(swapped.replaced).toBe(true);
    const data = await h.dataset();
    const row = data.planItems.find(
      (i) =>
        i.plan_version_id === view.adjustment.plan_version_id &&
        i.exercise_id === "plan-fx-db-bench",
    )!;
    // The planned load of another exercise is unknown, never carried over.
    expect(row.target_load_kg).toBeNull();
  });

  it("refuses a range in the past or longer than 56 days", async () => {
    const h = harness("active_ppl", { now: NOW });
    for (const [start, end] of [
      ["2026-11-16", "2026-11-20"],
      ["2026-11-17", "2027-01-12"],
    ]) {
      const refused = await write(h, "create_plan_adjustment", {
        request_id: rid(),
        timezone: TZ,
        kind: "range",
        start_date_local: start,
        end_date_local: end,
        minutes_per_session: 30,
      });
      expect(refused.error?.code, `${start}..${end}`).toBe("VALIDATION_ERROR");
    }
    // 56 days including the first is still fine.
    await create(h, {
      kind: "range",
      start_date_local: "2026-11-17",
      end_date_local: "2027-01-11",
      minutes_per_session: 30,
    });
  });
});

describe("a lighter week", () => {
  const WEEK = {
    kind: "range",
    start_date_local: "2026-11-17",
    end_date_local: "2026-11-23",
    lighter: true,
  };

  it("keeps every exercise with about half the sets and more in reserve", async () => {
    const h = harness("active_ppl", { now: NOW });
    const before = activeRows(await h.dataset()).items.filter(
      (i) => i.status === "active",
    );
    const view = await create(h, WEEK);
    expect(view.adjustment.lighter).toBe(true);
    const data = await h.dataset();
    const temp = data.planItems.filter(
      (i) => i.plan_version_id === view.adjustment.plan_version_id,
    );
    expect(temp).toHaveLength(before.length);
    for (const item of temp) {
      const source = before.find(
        (i) =>
          i.session_id === item.session_id &&
          i.exercise_id === item.exercise_id,
      )!;
      expect(item.target_sets).toBe(
        source.target_sets === null ? null : Math.ceil(source.target_sets / 2),
      );
      expect(item.target_load_kg).toBe(source.target_load_kg);
      expect(item.rep_min).toBe(source.rep_min);
      // Two more in reserve than the plan (or its standard of two).
      expect(item.target_rir).toBe(Math.min(5, (source.target_rir ?? 2) + 2));
    }
    // The active plan is untouched.
    expect(activeRows(data).items.filter((i) => i.status === "active")).toEqual(
      before,
    );
  });

  it("is refused together with „diesen Monat keine Zeit“", async () => {
    const h = harness("active_ppl", { now: NOW });
    const response = await write(h, "create_plan_adjustment", {
      request_id: rid(),
      timezone: TZ,
      kind: "month",
      lighter: true,
    });
    expect(response.error?.code).toBe("VALIDATION_ERROR");
  });

  it("proposes the fewer sets without stepping anything up, and is not built on afterwards", async () => {
    const h = harness("active_ppl", { now: NOW });
    const stored = await h.dataset();
    const normalBefore = proposeActivePlan(stored);
    const view = await create(h, WEEK);
    await confirm(h, view.adjustment);

    const during = proposeActivePlan(
      trainingView(await h.dataset(), new Date(NOW)),
    );
    const temp = (await h.dataset()).planItems.filter(
      (i) => i.plan_version_id === view.adjustment.plan_version_id,
    );
    for (const session of during)
      for (const e of session.exercises) {
        expect(e.lighter).toBe(true);
        expect(e.progression).toBeUndefined();
        const item = temp.find((i) => i.plan_item_id === e.plan_item_id)!;
        if (item.target_sets !== null && e.source !== "plan") {
          const perSet = e.conventions.execution_mode === "unilateral" ? 2 : 1;
          expect(e.sets).toHaveLength(item.target_sets * perSet);
        }
        const bottom = item.rep_min ?? item.rep_max;
        if (bottom && e.source !== "plan")
          for (const s of e.sets) expect(s.reps).toBeLessThanOrEqual(bottom);
      }

    // Train the first session of the lighter week as proposed.
    const trackerId = (await h.dataset()).config.tracker_id;
    const logging = new WorkoutLoggingService({
      mode: "fixture",
      trackerId,
      store: h.store,
      authorization: new FixtureAuthorizationGuard(trackerId),
      clock: () => new Date(NOW),
    });
    const logged = await logging.execute("log_workout", {
      request_id: rid(),
      workout_date_local: "2026-11-17",
      timezone: TZ,
      plan_version_id: view.adjustment.plan_version_id,
      session_id: during[0]!.session_id,
      source: "ui",
    });
    expect(logged.error, logged.error?.message).toBeNull();

    // After the week the normal plan proposes what it proposed before: the
    // lighter session is no history to build on.
    const afterwards = proposeActivePlan(
      trainingView(await h.dataset(), new Date("2026-11-24T09:00:00Z")),
    );
    expect(afterwards).toEqual(normalBefore);
  });
});

describe("confirm, return, cancel", () => {
  it("takes effect only once confirmed and never touches the active plan", async () => {
    const h = harness("active_ppl", { now: NOW });
    const before = activeRows(await h.dataset());
    const view = await create(h, { kind: "today", minutes_per_session: 20 });
    // A draft does not apply.
    expect(runningAdjustment(await h.dataset(), new Date(NOW))).toBeNull();
    const done = await confirm(h, view.adjustment);
    expect(done.adjustment.status).toBe("confirmed");
    expect(done.running).toBe(true);
    const after = await h.dataset();
    expect(activeRows(after)).toEqual(before);
    // The stored data still holds against the full contract.
    expect(ArnoldDatasetSchema.safeParse(after).success).toBe(true);
  });

  it("lays the adjustment over the plan for training, and returns by itself after the last day", async () => {
    const h = harness("active_ppl", { now: NOW });
    const view = await create(h, { kind: "today", minutes_per_session: 20 });
    await confirm(h, view.adjustment);
    const data = await h.dataset();
    const temp = view.adjustment.plan_version_id;

    const during = trainingView(data, new Date(NOW));
    expect(
      nextSession(prepareAnalyticsInput(during, ALL))!.plan_version_id,
    ).toBe(temp);
    expect(proposeActivePlan(during).map((p) => p.plan_version_id)).toEqual([
      temp,
    ]);

    // 18 November, 00:00 in Berlin: no write, the normal plan again.
    const next = new Date("2026-11-17T23:00:00Z");
    const afterwards = trainingView(data, next);
    expect(afterwards).toBe(data);
    expect(
      nextSession(prepareAnalyticsInput(afterwards, ALL))!.plan_version_id,
    ).toBe("pfx-v2");
    // One minute earlier it still applies.
    expect(
      runningAdjustment(data, new Date("2026-11-17T22:59:00Z")),
    ).not.toBeNull();
  });

  it("gives the watch the adjusted sessions and a new plan mark", async () => {
    const h = harness("active_ppl", { now: NOW });
    const normal = await h.dataset();
    const normalMark = planMark(normal);
    const view = await create(h, { kind: "today", minutes_per_session: 20 });
    // A draft changes nothing on the watch.
    expect(planMark(trainingView(await h.dataset(), new Date(NOW)))).toBe(
      normalMark,
    );
    await confirm(h, view.adjustment);
    const during = trainingView(await h.dataset(), new Date(NOW));
    const directory = buildDirectory(during, "de");
    expect(directory.p).toBe(view.adjustment.plan_version_id);
    expect(directory.days.map((d) => d.id)).toEqual(
      view.sessions.map((s) => s.session_id),
    );
    expect(planMark(during)).not.toBe(normalMark);
    // After the last day the watch gets the normal plan with its old mark.
    expect(
      planMark(
        trainingView(await h.dataset(), new Date("2026-11-18T06:00:00Z")),
      ),
    ).toBe(normalMark);
  });

  it("a repeated yes with the revision from before says that it applies", async () => {
    const h = harness("active_ppl", { now: NOW });
    const view = await create(h, { kind: "week", minutes_per_session: 30 });
    await confirm(h, view.adjustment);
    const again = (expected_row_revision: number) =>
      write(h, "confirm_plan_adjustment", {
        request_id: rid(),
        plan_adjustment_id: view.adjustment.plan_adjustment_id,
        expected_row_revision,
      });
    expect((await again(view.adjustment.row_revision)).error).toMatchObject({
      code: "INVALID_STATUS_TRANSITION",
      message: "Diese Anpassung gilt schon. Es ist nichts mehr zu tun.",
    });
    // Any other revision is still a conflict.
    expect((await again(view.adjustment.row_revision + 5)).error?.code).toBe(
      "REVISION_CONFLICT",
    );
  });

  it("cancels at once, also while running", async () => {
    const h = harness("active_ppl", { now: NOW });
    const view = await create(h, { kind: "week", minutes_per_session: 30 });
    const confirmed = await confirm(h, view.adjustment);
    const response = await write(h, "cancel_plan_adjustment", {
      request_id: rid(),
      plan_adjustment_id: confirmed.adjustment.plan_adjustment_id,
      expected_row_revision: confirmed.adjustment.row_revision,
    });
    expect(response.result!.plan_adjustment.adjustment.status).toBe(
      "cancelled",
    );
    expect(runningAdjustment(await h.dataset(), new Date(NOW))).toBeNull();
  });

  it("refuses an overlapping adjustment with a readable text", async () => {
    const h = harness("active_ppl", { now: NOW });
    const week = await create(h, { kind: "week", minutes_per_session: 30 });
    // Two drafts may overlap; the second confirmation is refused.
    const today = await create(h, { kind: "today", minutes_per_session: 20 });
    await confirm(h, week.adjustment);
    const refused = await write(h, "confirm_plan_adjustment", {
      request_id: rid(),
      plan_adjustment_id: today.adjustment.plan_adjustment_id,
      expected_row_revision: today.adjustment.row_revision,
    });
    expect(refused.error?.code).toBe("ADJUSTMENT_OVERLAP");
    expect(refused.error?.message).toBe(
      "Vom Di. 17.11. bis So. 22.11. gilt schon eine Anpassung. Sag sie zuerst ab oder wähle einen anderen Zeitraum.",
    );
    // A new draft for those days is refused right away.
    const again = await write(h, "create_plan_adjustment", {
      request_id: rid(),
      timezone: TZ,
      kind: "range",
      start_date_local: "2026-11-22",
      end_date_local: "2026-11-24",
      minutes_per_session: 30,
    });
    expect(again.error?.code).toBe("ADJUSTMENT_OVERLAP");
    // The day after the week is free.
    await create(h, {
      kind: "range",
      start_date_local: "2026-11-23",
      end_date_local: "2026-11-24",
      minutes_per_session: 30,
    });
  });

  it("is idempotent per request_id and refuses a reused id for another payload", async () => {
    const h = harness("active_ppl", { now: NOW });
    const input = {
      request_id: "same-id",
      timezone: TZ,
      kind: "today",
      minutes_per_session: 20,
    };
    const first = await write(h, "create_plan_adjustment", input);
    const second = await write(h, "create_plan_adjustment", input);
    expect(first.ok && second.ok).toBe(true);
    expect(second.replayed).toBe(true);
    expect(second.result).toEqual(first.result);
    expect((await h.dataset()).planAdjustments).toHaveLength(1);
    const other = await write(h, "create_plan_adjustment", {
      ...input,
      minutes_per_session: 25,
    });
    expect(other.error?.code).toBe("DUPLICATE_OPERATION");
    expect((await h.dataset()).planAdjustments).toHaveLength(1);
  });
});

describe("temporary versions stay out of the plan flows", () => {
  it("are never listed, a draft, comparable, a basis or activatable", async () => {
    const h = harness("active_ppl", { now: NOW });
    const view = await create(h, { kind: "today", minutes_per_session: 20 });
    const temp = view.adjustment.plan_version_id;
    const ids = (await h.plans.list()).families.flatMap((f) =>
      f.versions.map((v) => v.plan_version_id),
    );
    expect(ids).not.toContain(temp);
    expect((await h.plans.list()).changes_vs_active).not.toHaveProperty(temp);
    const context = await h.plans.context({});
    expect(context.drafts.map((d) => d.plan_version_id)).not.toContain(temp);
    await expect(h.plans.getPlan({ plan_version_id: temp })).rejects.toThrow();
    await expect(
      h.plans.compare({
        from_plan_version_id: "pfx-v2",
        to_plan_version_id: temp,
      }),
    ).rejects.toThrow();
    for (const [operation, input] of [
      [
        "activate_training_plan",
        {
          plan_version_id: temp,
          expected_row_revision: 1,
          confirmation: {
            plan_version_id: temp,
            row_revision: 1,
            confirmed: true,
          },
        },
      ],
      [
        "archive_plan_draft",
        { plan_version_id: temp, expected_row_revision: 1 },
      ],
      [
        "update_plan_draft",
        {
          plan_version_id: temp,
          expected_row_revision: 1,
          edits: [
            { type: "rename_session", session_id: "x", session_name: "y" },
          ],
        },
      ],
      ["create_plan_version", { source_plan_version_id: temp }],
    ] as const) {
      const error = await h.fails(operation, { request_id: rid(), ...input });
      expect(error.code, operation).toBe("PLAN_VERSION_NOT_FOUND");
    }
    // The active plan is still the one the plan tools report.
    expect((await h.plans.getPlan()).plan.plan_version_id).toBe("pfx-v2");
  });

  it("records a workout on a temporary version only once it was confirmed", async () => {
    const h = harness("active_ppl", { now: NOW });
    const view = await create(h, { kind: "today", minutes_per_session: 20 });
    const trackerId = (await h.dataset()).config.tracker_id;
    const logging = new WorkoutLoggingService({
      mode: "fixture",
      trackerId,
      store: h.store,
      authorization: new FixtureAuthorizationGuard(trackerId),
      clock: () => new Date(NOW),
    });
    const start = (request_id: string) =>
      logging.startWorkout({
        request_id,
        workout_date_local: "2026-11-17",
        timezone: TZ,
        session_name: view.sessions[0]!.session_name,
        plan_version_id: view.adjustment.plan_version_id,
        session_id: view.sessions[0]!.session_id,
      });
    expect((await start("w-draft")).error?.code).toBe("VALIDATION_ERROR");
    await confirm(h, view.adjustment);
    const started = await start("w-confirmed");
    expect(started.ok, started.error?.message).toBe(true);
  });
});

/* ------------------------------------------------------------ route v2 */

describe("time adjustments (W6-02)", () => {
  const open = () => harness("active_ppl", { now: NOW });

  it("reports every cut session", async () => {
    const h = open();
    const view = await create(h, { kind: "today", minutes_per_session: 30 });
    expect(view.shortened).toHaveLength(1);
    expect(view.shortened![0]!.session_id).toBe(view.sessions[0]!.session_id);
    expect(view.shortened![0]!.fits).toBe(true);
  });

  it("20 and 30 minutes: the time model says it fits, 30 holds at least as much as 20", async () => {
    const short = await create(open(), {
      kind: "today",
      minutes_per_session: 20,
    });
    const long = await create(open(), {
      kind: "today",
      minutes_per_session: 30,
    });
    // `fits` is the planner's verdict; when it fits, the card agrees. The
    // fixture plan has no roles and thin weekly sets (4 per group stay),
    // so 20 minutes may not fit: that is said in `fits`, not hidden.
    for (const [view, minutes] of [
      [short, 20],
      [long, 30],
    ] as const)
      if (view.shortened![0]!.fits)
        expect(view.sessions[0]!.minutes!).toBeLessThanOrEqual(minutes);
      else expect(view.sessions[0]!.minutes!).toBeGreaterThan(minutes);
    expect(long.shortened![0]!.fits).toBe(true);
    const sets = (v: typeof short) =>
      v.sessions[0]!.exercises.reduce((n, e) => n + (e.target_sets ?? 0), 0);
    expect(sets(long)).toBeGreaterThanOrEqual(sets(short));
  });

  it("session_id: cuts that session instead of the due one", async () => {
    const h = open();
    const data = await h.dataset();
    const due = nextSession(prepareAnalyticsInput(data, ALL))!;
    const other = [
      ...new Set(
        data.planItems
          .filter((i) => i.plan_version_id === "pfx-v2")
          .map((i) => i.session_id),
      ),
    ].find((id) => id !== due.session_id)!;
    const response = await write(h, "create_plan_adjustment", {
      request_id: rid(),
      timezone: TZ,
      kind: "today",
      minutes_per_session: 30,
      session_id: other,
    });
    expect(response.error).toBeNull();
    const view = response.result!.plan_adjustment;
    expect(view.sessions.map((s) => s.session_id)).toEqual([other]);
    expect(view.shortened![0]!.session_id).toBe(other);
  });

  it("session_id only with kind today, and only for a session of the plan", async () => {
    const h = open();
    const week = await write(h, "create_plan_adjustment", {
      request_id: rid(),
      timezone: TZ,
      kind: "week",
      minutes_per_session: 30,
      session_id: "x",
    });
    expect(week.error?.code).toBe("VALIDATION_ERROR");
    const unknown = await write(h, "create_plan_adjustment", {
      request_id: rid(),
      timezone: TZ,
      kind: "today",
      minutes_per_session: 30,
      session_id: "no-such-session",
    });
    expect(unknown.error?.code).toBe("VALIDATION_ERROR");
  });

  it("under 15 minutes there is no strength session and nothing is written", async () => {
    const h = open();
    const before = await h.dataset();
    for (const kind of ["today", "week", "month"]) {
      const response = await write(h, "create_plan_adjustment", {
        request_id: rid(),
        timezone: TZ,
        kind,
        minutes_per_session: 14,
      });
      expect(response.error?.code).toBe("TOO_SHORT_FOR_STRENGTH");
    }
    const after = await h.dataset();
    expect(after.planAdjustments ?? []).toEqual(before.planAdjustments ?? []);
    expect(after.planItems).toHaveLength(before.planItems.length);
    // 15 minutes is the limit and still a strength session.
    const ok = await create(h, { kind: "today", minutes_per_session: 15 });
    expect(ok.sessions).toHaveLength(1);
  });

  it("week and month cut every session with shorten; left-out sessions are not merged (F86)", async () => {
    const h = open();
    const data = await h.dataset();
    const week = await create(h, {
      kind: "week",
      sessions_per_week: 2,
      minutes_per_session: 30,
    });
    expect(week.sessions).toHaveLength(2);
    expect(week.shortened!.map((s) => s.session_id)).toEqual(
      week.sessions.map((s) => s.session_id),
    );
    for (const s of week.sessions) expect(s.minutes!).toBeLessThanOrEqual(30);
    // Nothing of the left-out session is added to the others (R-F86-03):
    // every exercise shown was already in the session it is shown in.
    const own = new Map(
      week.sessions.map((s) => [
        s.session_id,
        new Set(
          data.planItems
            .filter(
              (i) =>
                i.plan_version_id === "pfx-v2" && i.session_id === s.session_id,
            )
            .map((i) => i.exercise_id),
        ),
      ]),
    );
    for (const s of week.sessions)
      for (const e of s.exercises)
        expect(own.get(s.session_id)!.has(e.exercise_id)).toBe(true);
    // Never carried into the next week (R-F86-04): it ends on Sunday.
    expect(week.adjustment.end_date_local).toBe("2026-11-22");
    expect(week.normal_from).toBe("2026-11-23");
    await write(h, "cancel_plan_adjustment", {
      request_id: rid(),
      plan_adjustment_id: week.adjustment.plan_adjustment_id,
      expected_row_revision: week.adjustment.row_revision,
    });
    const month = await create(h, { kind: "month" });
    expect(month.sessions).toHaveLength(2);
    expect(month.shortened).toHaveLength(2);
    for (const s of month.sessions) {
      expect(s.session_name).toMatch(/^Ganzkörper kurz [AB]$/);
      expect(s.minutes!).toBeLessThanOrEqual(30);
    }
  });

  it("the temporary version stores the cut values for the watch", async () => {
    const h = open();
    const view = await create(h, { kind: "today", minutes_per_session: 20 });
    await confirm(h, view.adjustment);
    const data = await h.dataset();
    const rows = data.planItems.filter(
      (i) => i.plan_version_id === view.adjustment.plan_version_id,
    );
    expect(rows.length).toBe(view.sessions[0]!.exercises.length);
    for (const r of rows) {
      expect(r.target_sets).not.toBeNull();
      expect(r.rest_seconds).not.toBeNull();
    }
  });
});

describe("an adjustment over days touches only their sessions (Befund C5)", () => {
  // Push Monday, Pull Thursday, Legs Saturday; NOW is a Tuesday.
  const weekdays = (
    other: Record<string, number> = {},
    exercise: (e: ArnoldExercise) => ArnoldExercise = (e) => e,
  ) => {
    const data = planFixtureDataset("active_ppl");
    const day: Record<string, number> = {
      "pfx-s-push": 1,
      "pfx-s-pull": 4,
      "pfx-s-legs": 6,
      ...other,
    };
    return harness("active_ppl", {
      now: NOW,
      dataset: {
        ...data,
        exercises: data.exercises.map(exercise),
        planItems: data.planItems.map((i) =>
          i.plan_version_id === "pfx-v2"
            ? { ...i, preferred_weekday: day[i.session_id] }
            : i,
        ),
      },
    });
  };
  const oneDay = (date: string, minutes = 20) => ({
    kind: "range",
    start_date_local: date,
    end_date_local: date,
    minutes_per_session: minutes,
  });

  it("„Donnerstag nur 20 Minuten“: that session alone, in about 20 minutes", async () => {
    const h = weekdays();
    const view = await create(h, oneDay("2026-11-19"));
    expect(view.sessions.map((s) => s.session_name)).toEqual(["Pull"]);
    expect(view.sessions[0]!.minutes!).toBeLessThanOrEqual(20);
    expect(view.shortened![0]).toMatchObject({ fits: true });
    // Nothing of the other days is named or struck out.
    expect(view.changes.length).toBeGreaterThan(0);
    expect(view.changes.map((c) => c.session_id)).not.toContain("pfx-s-push");
    expect(view.changes.map((c) => c.session_id)).not.toContain("pfx-s-legs");
    expect(view.changes.map((c) => c.field)).not.toContain("preferred_weekday");
    expect(adjustmentModel(view).tooLong).toEqual([]);

    // Training and watch get that session on that day, nothing else.
    await confirm(h, view.adjustment);
    const during = trainingView(
      await h.dataset(),
      new Date("2026-11-19T09:00:00Z"),
    );
    const days = buildDirectory(during, "de").days;
    expect(days.map((d) => d.id)).toEqual(["pfx-s-pull"]);
    // The watch names the same minutes as the card.
    expect(days[0]!.m).toBe(view.sessions[0]!.minutes);
  });

  it("the rest of the week holds the days that are left, each in the time", async () => {
    const view = await create(weekdays(), {
      kind: "week",
      minutes_per_session: 20,
    });
    expect(view.sessions.map((s) => s.session_name)).toEqual(["Pull", "Legs"]);
    for (const s of view.sessions) expect(s.minutes!).toBeLessThanOrEqual(20);
    expect(view.changes.map((c) => c.session_id)).not.toContain("pfx-s-push");
  });

  it("says so for a day without a session and writes nothing", async () => {
    const h = weekdays();
    const before = await h.dataset();
    const today = await write(h, "create_plan_adjustment", {
      request_id: rid(),
      timezone: TZ,
      ...oneDay("2026-11-17"),
    });
    expect(today.error?.code).toBe("NO_SESSION_TODAY");
    const later = await write(h, "create_plan_adjustment", {
      request_id: rid(),
      timezone: TZ,
      ...oneDay("2026-11-18"),
    });
    expect(later.error?.code).toBe("VALIDATION_ERROR");
    expect(later.error?.message).toContain(
      "Am Mi. 18.11. steht keine Krafteinheit in deinem Plan.",
    );
    expect(await h.dataset()).toEqual(before);
    // The user may still name the session for that one day.
    const named = await create(h, {
      ...oneDay("2026-11-18"),
      session_id: "pfx-s-legs",
    });
    expect(named.sessions.map((s) => s.session_name)).toEqual(["Legs"]);
  });

  it("without weekdays one day holds the session due next", async () => {
    const h = harness("active_ppl", { now: NOW });
    const due = nextSession(prepareAnalyticsInput(await h.dataset(), ALL))!;
    const view = await create(h, oneDay("2026-11-18"));
    expect(view.sessions.map((s) => s.session_id)).toEqual([due.session_id]);
    expect(view.changes.every((c) => c.session_id === due.session_id)).toBe(
      true,
    );
    expect(view.sessions[0]!.minutes!).toBeLessThanOrEqual(20);
  });

  /** Logs today's (Tuesday's) training of one session through the service. */
  async function train(h: Harness, sessionId: string) {
    const trackerId = (await h.dataset()).config.tracker_id;
    const logging = new WorkoutLoggingService({
      mode: "fixture",
      trackerId,
      store: h.store,
      authorization: new FixtureAuthorizationGuard(trackerId),
      clock: () => new Date(NOW),
    });
    const logged = await logging.execute("log_workout", {
      request_id: rid(),
      workout_date_local: "2026-11-17",
      timezone: TZ,
      plan_version_id: "pfx-v2",
      session_id: sessionId,
      source: "ui",
    });
    expect(logged.error, logged.error?.message).toBeNull();
  }
  // Push Tuesday, Pull Thursday, Legs Saturday.
  const tuesdayPush = () => weekdays({ "pfx-s-push": 2 });
  const names = (v: { sessions: { session_name: string }[] }) =>
    v.sessions.map((s) => s.session_name);

  it("trained today: the rest of the week starts tomorrow", async () => {
    const h = tuesdayPush();
    await train(h, "pfx-s-push");
    const view = await create(h, {
      kind: "week",
      sessions_per_week: 1,
      minutes_per_session: 30,
    });
    expect(view.adjustment.start_date_local).toBe("2026-11-18");
    expect(names(view)).toEqual(["Pull"]);
    // Done is done: the trained session is not struck out.
    expect(view.changes.map((c) => c.session_id)).not.toContain("pfx-s-push");
  });

  it("trained today: a range of today alone is refused like „today“", async () => {
    const h = tuesdayPush();
    await train(h, "pfx-s-push");
    const before = await h.dataset();
    for (const extra of [{}, { session_id: "pfx-s-legs" }]) {
      const refused = await write(h, "create_plan_adjustment", {
        request_id: rid(),
        timezone: TZ,
        ...oneDay("2026-11-17"),
        ...extra,
      });
      expect(refused.error?.code).toBe("ALREADY_TRAINED_TODAY");
    }
    expect(await h.dataset()).toEqual(before);
  });

  it("a session trained early takes no place this week, but again next week", async () => {
    // Thursday's Pull is done on Tuesday already.
    const h = weekdays();
    await train(h, "pfx-s-pull");
    const week = await create(h, {
      kind: "week",
      sessions_per_week: 1,
      minutes_per_session: 30,
    });
    expect(names(week)).toEqual(["Legs"]);
    expect(week.changes.map((c) => c.session_id)).not.toContain("pfx-s-pull");
    // Over the week's end it is due again, in the order of the days.
    const over = await create(h, {
      kind: "range",
      start_date_local: "2026-11-18",
      end_date_local: "2026-11-27",
      minutes_per_session: 30,
    });
    expect(names(over)).toEqual(["Legs", "Push", "Pull"]);
  });

  it("a range across the week's end takes the days of both weeks", async () => {
    // Saturday to Monday.
    const view = await create(weekdays(), {
      kind: "range",
      start_date_local: "2026-11-21",
      end_date_local: "2026-11-23",
      minutes_per_session: 30,
    });
    expect(names(view)).toEqual(["Legs", "Push"]);
  });

  it("without weekdays a trained session takes no place either", async () => {
    const h = harness("active_ppl", { now: NOW });
    await train(h, "pfx-s-push");
    const view = await create(h, { kind: "week", minutes_per_session: 30 });
    expect(names(view).sort()).toEqual(["Legs", "Pull"]);
    expect(view.changes.map((c) => c.session_id)).not.toContain("pfx-s-push");
  });

  it("a named session on one day does not count twice in the week", async () => {
    // Legs named on Thursday (Pull's day): the other sessions of the week are
    // Push and Pull, the same as when Legs is due on its own Saturday.
    // The fixture's exercises name no muscles; give the squat its own.
    const squatting = () =>
      weekdays({}, (e) =>
        e.exercise_id === "plan-fx-squat"
          ? { ...e, primary_muscles: ["quads" as const] }
          : e,
      );
    cuts.length = 0;
    await create(squatting(), {
      ...oneDay("2026-11-19", 30),
      session_id: "pfx-s-legs",
    });
    await create(squatting(), oneDay("2026-11-21", 30));
    expect(cuts).toHaveLength(2);
    expect(cuts[0]!.week_sets_other).toEqual(cuts[1]!.week_sets_other);
  });

  it("says before the yes that a session cannot be made short enough", async () => {
    const view = await create(weekdays(), oneDay("2026-11-19"));
    const long = {
      ...view,
      sessions: view.sessions.map((s) => ({ ...s, minutes: 32 })),
    };
    expect(adjustmentModel(long).tooLong).toEqual([
      "Pull dauert etwa 32 Minuten, nicht 20. Kürzer kann Arnold die Einheit nicht sicher machen.",
    ]);
  });
});
