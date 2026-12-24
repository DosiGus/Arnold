/**
 * A plan change while an adjustment for a while runs or waits: the change
 * counts in the adjustment, too, or the user is told that it does not.
 * All data is synthetic (plan fixture "Push Pull Legs angepasst", pfx-v2).
 */
import { describe, expect, it } from "vitest";
import { harness, type Harness } from "./fixtures/arnold-plan";
import { planFixtureDataset } from "../src/server/plan/fixture";
import {
  sessionsOfVersion,
  trainingView,
} from "../src/server/plan/adjustment-rules";
import { proposeActivePlan } from "../src/server/workout/proposal";
import { buildDirectory, planMark } from "../src/server/watch/plan";
import { WorkoutLoggingService } from "../src/server/workout/service";
import { FixtureAuthorizationGuard } from "../src/server/workout/infrastructure";
import type { PlanAdjustmentWriteOperation } from "../src/shared/plan-adjustment-contract";
import type { PlanEdit } from "../src/shared/plan-contract";

// Tuesday, 17 November 2026, 10:00 in Berlin.
const NOW = "2026-11-17T09:00:00Z";
const TZ = "Europe/Berlin";
let requests = 0;
const rid = () => `pca-${++requests}`;

/** Push Monday, Pull Thursday, Legs Saturday. */
const DAYS: Record<string, number> = {
  "pfx-s-push": 1,
  "pfx-s-pull": 4,
  "pfx-s-legs": 6,
};
function fixedDays() {
  const data = planFixtureDataset("active_ppl");
  return harness("active_ppl", {
    now: NOW,
    dataset: {
      ...data,
      planItems: data.planItems.map((i) =>
        i.plan_version_id === "pfx-v2"
          ? { ...i, preferred_weekday: DAYS[i.session_id] }
          : i,
      ),
    },
  });
}

const adjustment = async (
  h: Harness,
  operation: PlanAdjustmentWriteOperation,
  input: Record<string, unknown>,
) =>
  h.plans.adjustments.execute(operation, {
    request_id: rid(),
    ...input,
  });

async function adjust(h: Harness, input: Record<string, unknown>) {
  const made = await adjustment(h, "create_plan_adjustment", {
    timezone: TZ,
    ...input,
  });
  expect(made.error, made.error?.message).toBeNull();
  const a = made.result!.plan_adjustment.adjustment;
  const done = await adjustment(h, "confirm_plan_adjustment", {
    plan_adjustment_id: a.plan_adjustment_id,
    expected_row_revision: a.row_revision,
  });
  expect(done.error, done.error?.message).toBeNull();
  h.advance();
  return done.result!.plan_adjustment.adjustment;
}

/** A draft of the active plan with these edits. */
async function draftWith(
  h: Harness,
  edits: (h: Harness) => Promise<PlanEdit[]>,
) {
  const active = (await h.dataset()).plans.find((p) => p.status === "active")!;
  const draft = (
    await h.ok("create_plan_version", {
      request_id: rid(),
      source_plan_version_id: active.plan_version_id,
    })
  ).plan!.version;
  const edited = (
    await h.ok("update_plan_draft", {
      request_id: rid(),
      plan_version_id: draft.plan_version_id,
      expected_row_revision: draft.row_revision,
      edits: await edits(h),
    })
  ).plan!.version;
  return { from: active.plan_version_id, draft: edited };
}

async function activate(
  h: Harness,
  draft: { plan_version_id: string; row_revision: number },
) {
  const result = await h.ok("activate_training_plan", {
    request_id: rid(),
    plan_version_id: draft.plan_version_id,
    expected_row_revision: draft.row_revision,
    confirmation: {
      plan_version_id: draft.plan_version_id,
      row_revision: draft.row_revision,
      confirmed: true,
    },
  });
  h.advance();
  return result;
}

/** Changes the plan and takes it over; what card and answer say about it. */
async function change(h: Harness, edits: (h: Harness) => Promise<PlanEdit[]>) {
  const { from, draft } = await draftWith(h, edits);
  const compared = await h.plans.compare({
    from_plan_version_id: from,
    to_plan_version_id: draft.plan_version_id,
  });
  const result = await activate(h, draft);
  return {
    before: compared.adjustments ?? [],
    after: result.activation!.adjustments ?? [],
  };
}

/** The newest draft's position of an exercise. */
const swap =
  (from: string, to: string) =>
  async (h: Harness): Promise<PlanEdit[]> => {
    const data = await h.dataset();
    const draft = data.plans.filter((p) => p.status === "draft").at(-1)!;
    const item = data.planItems.find(
      (i) =>
        i.plan_version_id === draft.plan_version_id &&
        i.exercise_id === from &&
        i.status === "active",
    )!;
    return [
      {
        type: "replace_plan_exercise",
        plan_item_id: item.plan_item_id,
        new_exercise_id: to,
      },
    ];
  };
const move = (session_id: string, preferred_weekday: number) => async () =>
  [
    { type: "set_session_weekday", session_id, preferred_weekday },
  ] as unknown as PlanEdit[];

/** The exercises training sees at an instant, by session. */
async function trained(h: Harness, at: string) {
  const view = trainingView(await h.dataset(), new Date(at));
  const active = view.plans.find((p) => p.status === "active")!;
  return Object.fromEntries(
    sessionsOfVersion(view.planItems, active.plan_version_id).map((s) => [
      s.session_id,
      s.items.map((i) => i.exercise_id),
    ]),
  );
}

const THREE_WEEKS = {
  kind: "range",
  start_date_local: "2026-11-17",
  end_date_local: "2026-12-07",
};

describe("a plan change while an adjustment runs", () => {
  it("swaps the exercise in the running adjustment, too", async () => {
    const h = fixedDays();
    const a = await adjust(h, { ...THREE_WEEKS, lighter: true });
    const said = await change(
      h,
      swap("plan-fx-legpress", "plan-fx-split-squat"),
    );

    const during = await trained(h, "2026-11-21T09:00:00Z");
    expect(during["pfx-s-legs"]).toContain("plan-fx-split-squat");
    expect(during["pfx-s-legs"]).not.toContain("plan-fx-legpress");
    // Same rules as confirmed: days, kind, half the sets.
    const data = await h.dataset();
    const now = data.planAdjustments!.filter((x) => x.status === "confirmed");
    expect(now).toHaveLength(1);
    expect(now[0]).toMatchObject({
      kind: "range",
      start_date_local: a.start_date_local,
      end_date_local: a.end_date_local,
      lighter: true,
    });
    const squat = data.planItems.find(
      (i) =>
        i.plan_version_id === now[0]!.plan_version_id &&
        i.exercise_id === "plan-fx-squat",
    )!;
    expect(squat.target_sets).toBe(2);
    // Said before and after, the same.
    for (const list of [said.before, said.after])
      expect(list).toMatchObject([
        { outcome: "carried", end_date_local: "2026-12-07" },
      ]);
  });

  it("reaches one that starts later, and every one of several", async () => {
    const h = fixedDays();
    await adjust(h, { kind: "week", minutes_per_session: 30 });
    await adjust(h, {
      kind: "range",
      start_date_local: "2026-12-01",
      end_date_local: "2026-12-14",
      minutes_per_session: 40,
    });
    const said = await change(h, swap("plan-fx-squat", "plan-fx-split-squat"));
    expect(said.after.map((x) => x.outcome)).toEqual(["carried", "carried"]);
    for (const day of ["2026-11-21", "2026-12-05"]) {
      const legs = (await trained(h, `${day}T09:00:00Z`))["pfx-s-legs"];
      expect(legs, day).toContain("plan-fx-split-squat");
      expect(legs, day).not.toContain("plan-fx-squat");
    }
  });

  it("follows a moved day", async () => {
    const h = fixedDays();
    // Tuesday to Friday: only Pull lies in it.
    await adjust(h, {
      kind: "range",
      start_date_local: "2026-11-17",
      end_date_local: "2026-11-20",
      minutes_per_session: 30,
    });
    await change(h, move("pfx-s-legs", 5));
    expect(Object.keys(await trained(h, "2026-11-18T09:00:00Z"))).toEqual([
      "pfx-s-pull",
      "pfx-s-legs",
    ]);
  });

  it("ends when none of its sessions is left on its days", async () => {
    const h = fixedDays();
    await adjust(h, {
      kind: "range",
      start_date_local: "2026-11-19",
      end_date_local: "2026-11-19",
      minutes_per_session: 20,
    });
    const said = await change(h, move("pfx-s-pull", 3));
    expect(said.before).toMatchObject([{ outcome: "ended" }]);
    expect(said.after).toMatchObject([{ outcome: "ended" }]);
    const data = await h.dataset();
    expect(data.planAdjustments!.map((a) => a.status)).toEqual(["cancelled"]);
    expect(Object.keys(await trained(h, "2026-11-19T09:00:00Z"))).toHaveLength(
      3,
    );
  });

  it("keeps the adjustment's own swaps and removals", async () => {
    const h = fixedDays();
    await adjust(h, {
      ...THREE_WEEKS,
      replacements: [
        { from_exercise_id: "plan-fx-bench", to_exercise_id: "plan-fx-dip" },
      ],
      remove_exercise_ids: ["plan-fx-legcurl"],
    });
    const said = await change(
      h,
      swap("plan-fx-legpress", "plan-fx-split-squat"),
    );
    expect(said.after).toMatchObject([{ outcome: "carried" }]);
    const during = await trained(h, NOW);
    expect(during["pfx-s-push"]).toContain("plan-fx-dip");
    expect(during["pfx-s-push"]).not.toContain("plan-fx-bench");
    expect(during["pfx-s-legs"]).toEqual([
      "plan-fx-squat",
      "plan-fx-split-squat",
    ]);
  });

  it("leaves out what it had left out, also when there is room now", async () => {
    const h = fixedDays();
    await adjust(h, {
      ...THREE_WEEKS,
      minutes_per_session: 30,
      remove_exercise_ids: ["plan-fx-legpress"],
    });
    const said = await change(h, async (x) => {
      const [edit] = await swap("plan-fx-legcurl", "plan-fx-legcurl")(x);
      return [
        {
          type: "remove_plan_exercise",
          plan_item_id: (edit as { plan_item_id: string }).plan_item_id,
        },
      ];
    });
    expect(said.after).toMatchObject([{ outcome: "carried" }]);
    expect((await trained(h, NOW))["pfx-s-legs"]).toEqual(["plan-fx-squat"]);
  });

  it("does not guess when the plan now asks for what it had left out", async () => {
    const h = fixedDays();
    await adjust(h, {
      ...THREE_WEEKS,
      remove_exercise_ids: ["plan-fx-legpress"],
    });
    const said = await change(h, swap("plan-fx-row", "plan-fx-legpress"));
    expect(said.after).toMatchObject([{ outcome: "unchanged" }]);
  });

  it("still does not guess when it saves time as well", async () => {
    const h = fixedDays();
    await adjust(h, {
      ...THREE_WEEKS,
      minutes_per_session: 40,
      // The main exercise is never cut for time: this was the user.
      remove_exercise_ids: ["plan-fx-squat"],
    });
    const said = await change(h, swap("plan-fx-row", "plan-fx-squat"));
    expect(said.after).toMatchObject([{ outcome: "unchanged" }]);
  });

  it("takes in what it had only cut for time, and says so", async () => {
    const h = fixedDays();
    const all = await trained(h, NOW);
    await adjust(h, { ...THREE_WEEKS, minutes_per_session: 15 });
    const during = await trained(h, NOW);
    const cut = all["pfx-s-legs"]!.find(
      (id) => !Object.values(during).flat().includes(id),
    )!;
    const main = during["pfx-s-pull"]![0]!;
    const said = await change(h, swap(main, cut));
    expect(said.after).toMatchObject([{ outcome: "carried" }]);
    expect(said.after[0]!.message).toContain("Wieder dabei: ");
    const now = await trained(h, NOW);
    expect(now["pfx-s-pull"]).toContain(cut);
    expect(now["pfx-s-legs"]).not.toContain(cut);
  });

  it("goes on without an exercise the plan drops", async () => {
    const h = fixedDays();
    await adjust(h, { ...THREE_WEEKS, minutes_per_session: 40 });
    const said = await change(h, async (x) => {
      const [edit] = await swap("plan-fx-row", "plan-fx-row")(x);
      return [
        {
          type: "remove_plan_exercise",
          plan_item_id: (edit as { plan_item_id: string }).plan_item_id,
        },
      ];
    });
    expect(said.after).toMatchObject([{ outcome: "carried" }]);
    expect((await trained(h, NOW))["pfx-s-pull"]).not.toContain("plan-fx-row");
  });

  it("says so when it cannot work the adjustment out again", async () => {
    const h = fixedDays();
    // The month keeps no trace of which exercise a swap replaced.
    await adjust(h, {
      kind: "month",
      replacements: [
        {
          from_exercise_id: "plan-fx-squat",
          to_exercise_id: "plan-fx-split-squat",
        },
      ],
    });
    const before = await trained(h, NOW);
    const said = await change(h, swap("plan-fx-bench", "plan-fx-dip"));
    for (const list of [said.before, said.after])
      expect(list).toMatchObject([
        { outcome: "unchanged", running: true, end_date_local: "2026-11-30" },
      ]);
    expect(said.after[0]!.message).toMatch(
      /Mo\. 30\.11\..*Di\. 01\.12\.(?!\.)/,
    );
    expect(await trained(h, NOW)).toEqual(before);
  });

  it("works on a plan without weekdays, twice in a row", async () => {
    const h = harness("active_ppl", { now: NOW });
    await adjust(h, { kind: "week", minutes_per_session: 40 });
    const sessions = Object.keys(await trained(h, NOW));
    await change(h, swap("plan-fx-pullup", "plan-fx-pulldown"));
    const said = await change(h, swap("plan-fx-squat", "plan-fx-split-squat"));
    expect(said.after).toMatchObject([{ outcome: "carried" }]);
    const during = await trained(h, NOW);
    expect(Object.keys(during)).toEqual(sessions);
    expect(during["pfx-s-pull"]).toContain("plan-fx-pulldown");
    expect(during["pfx-s-legs"]).toContain("plan-fx-split-squat");
  });

  it("hands the watch the new session and finishes an open training", async () => {
    const h = fixedDays();
    await adjust(h, { ...THREE_WEEKS, lighter: true });
    const tracker = (await h.dataset()).config.tracker_id;
    const logging = new WorkoutLoggingService({
      mode: "fixture",
      trackerId: tracker,
      store: h.store,
      authorization: new FixtureAuthorizationGuard(tracker),
      clock: () => new Date(NOW),
    });
    const started = await logging.startWorkout({
      request_id: rid(),
      workout_date_local: "2026-11-17",
      timezone: TZ,
      session_name: "Legs",
    });
    expect(started.ok, started.error?.message).toBe(true);
    const mark = planMark(trainingView(await h.dataset(), new Date(NOW)));
    await change(h, swap("plan-fx-legpress", "plan-fx-split-squat"));

    const view = trainingView(await h.dataset(), new Date(NOW));
    expect(planMark(view)).not.toBe(mark);
    expect(buildDirectory(view, "de").days).toHaveLength(3);
    expect(
      proposeActivePlan(view).flatMap((s) =>
        s.exercises.map((e) => e.exercise_id),
      ),
    ).toContain("plan-fx-split-squat");
    const logged = await logging.logWorkoutSets({
      request_id: rid(),
      workout_id: started.result!.workout!.workout_id,
      sets: [
        {
          exercise_id: "plan-fx-squat",
          set_type: "working",
          reps: 5,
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
  });

  it("finds the new state behind an older card", async () => {
    const h = fixedDays();
    const old = await adjust(h, { ...THREE_WEEKS, lighter: true });
    await change(h, swap("plan-fx-legpress", "plan-fx-split-squat"));
    const refused = await adjustment(h, "cancel_plan_adjustment", {
      plan_adjustment_id: old.plan_adjustment_id,
      expected_row_revision: old.row_revision,
    });
    expect(refused.error?.code).toBe("REVISION_CONFLICT");
    const list = await h.plans.adjustments.list({
      plan_adjustment_id: old.plan_adjustment_id,
    });
    const found = list.adjustments[0]!.adjustment;
    expect(found.status).toBe("confirmed");
    const cancelled = await adjustment(h, "cancel_plan_adjustment", {
      plan_adjustment_id: found.plan_adjustment_id,
      expected_row_revision: found.row_revision,
    });
    expect(cancelled.error).toBeNull();
  });

  it("does not confirm a proposal made from the plan before", async () => {
    const h = fixedDays();
    const made = await adjustment(h, "create_plan_adjustment", {
      timezone: TZ,
      ...THREE_WEEKS,
      lighter: true,
    });
    const a = made.result!.plan_adjustment.adjustment;
    await change(h, swap("plan-fx-legpress", "plan-fx-split-squat"));
    const refused = await adjustment(h, "confirm_plan_adjustment", {
      plan_adjustment_id: a.plan_adjustment_id,
      expected_row_revision: a.row_revision,
    });
    expect(refused.ok).toBe(false);
    expect(refused.error?.message).toContain("neu an");
  });

  it("says nothing without an adjustment", async () => {
    const said = await change(
      fixedDays(),
      swap("plan-fx-legpress", "plan-fx-split-squat"),
    );
    expect(said).toEqual({ before: [], after: [] });
  });
});
