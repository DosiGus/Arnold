/**
 * W3-09a (ARN-WP, OR-73): the server findings of the Fable review W3
 * (GUTACHTEN-W3-teil-B B-01, B-03, B-10 to B-13, B-17, B-19; teil-A A-1
 * and A-5 on the server side), through the real plan service with the
 * fixture store. Synthetic profiles only.
 */
import { describe, expect, it } from "vitest";
import type {
  PlannerProfile,
  PlannerState,
  PlanRule,
} from "../src/analytics/planner/types";
import { PLAN_RULE_SET } from "../src/analytics/plan-rules/evaluate";
import { traitsOf } from "../src/analytics/planner/exercise-traits";
import { ArnoldDatasetSchema } from "../src/shared/arnold-schema-v1";
import type { TrainingPlanVersion } from "../src/shared/plan-contract";
import { candidatesFor } from "../src/analytics/planner/candidates";
import { buildPlanFromPicks } from "../src/server/plan/build-from-picks";
import {
  checkTimezone,
  draftWeekState,
} from "../src/server/plan/plan-under-check";
import { buildStoredScaffold } from "../src/server/plan/scaffold";
import { harness } from "./fixtures/arnold-plan";
import { randomProfileOf } from "./fixtures/plan-rules-v2-profiles";
import { PLANNER_MODES } from "./helpers/planner-modes";
import {
  SCAFFOLD_CATALOG as CATALOG,
  SCAFFOLD_DATASET as DATASET,
} from "./helpers/plan-scaffold";
import { withRun } from "./analytics-week-planner-fixtures";

const DAY = 24 * 60 * 60 * 1000;
const MONDAY = "2026-12-07T09:00:00Z";
const FRIDAY = "2026-12-11T09:00:00Z";
const WORDS = "Ich will das genau so haben.";

type Harness = ReturnType<typeof harness>;

/** Scaffold, plan without picks and a v2 harness at `now`. */
function setup(
  profile: PlannerProfile,
  now = MONDAY,
  options: { planRules?: readonly PlanRule[] } = {},
) {
  const built = buildStoredScaffold({
    profile,
    mode: "onboarding",
    catalog: CATALOG,
    plan_start_local: now.slice(0, 10),
    now: new Date(now),
  });
  if (built.status !== "ok") throw new Error(`scaffold: ${built.status}`);
  const h = harness("empty", {
    dataset: DATASET,
    planner: "v2",
    now,
    ...options,
  });
  return {
    h,
    scaffold: built.scaffold,
    plan: buildPlanFromPicks(built.scaffold, [], CATALOG),
  };
}

async function create(
  h: Harness,
  s: ReturnType<typeof setup>,
  request_id = "cfs-1",
) {
  const response = await h.plans.createFromScaffold({
    request_id,
    scaffold: s.scaffold,
    built: s.plan,
    overrides: [],
    origin: "ai_proposal",
    name: "Plan",
  });
  expect(response.error, JSON.stringify(response.error)).toBeNull();
  return response.result!;
}

const edit = (h: Harness, v: TrainingPlanVersion, edits: unknown[]) =>
  h.write("update_plan_draft", {
    request_id: `e-${Math.random().toString(36).slice(2)}`,
    plan_version_id: v.plan_version_id,
    expected_row_revision: v.row_revision,
    edits,
  });

const blocks = (
  findings:
    readonly { code: string; class: string; status: string }[] | undefined,
) =>
  (findings ?? [])
    .filter(
      (f) =>
        f.class === "hard" ||
        (f.class === "overridable" && f.status === "open"),
    )
    .map((f) => f.code)
    .sort();

/** The same data under "src-" ids in a fresh harness (ids never collide). */
async function fork(from: Harness, version: TrainingPlanVersion) {
  const h = harness("empty", {
    dataset: ArnoldDatasetSchema.parse(
      JSON.parse(
        JSON.stringify(await from.dataset()).replaceAll('"gen-', '"src-'),
      ),
    ),
    planner: "v2",
    now: MONDAY,
  });
  const id = version.plan_version_id.replace(/^gen-/, "src-");
  return { h, version: (await h.plans.getPlan({ plan_version_id: id })).plan };
}

const combine = () =>
  withRun(
    { run_placement: "combine", days_per_week: 3, session_minutes: 75 },
    { runs_per_week: 2 },
  );

/* ------------------------------------------------------------ B-10, B-11 */

describe("run fields placement, after_session_id, is_race (B-10, B-11)", () => {
  it("are in the projection, and the check sees a hard run inside a combined session", async () => {
    const s = setup(combine());
    const result = await create(s.h, s);
    const version = result.plan!.version;
    const after = (version.run_sessions ?? []).filter(
      (r) => r.placement === "after_strength",
    );
    expect(after.length).toBeGreaterThan(0);
    const strengthIds = new Set(version.sessions.map((x) => x.session_id));
    for (const run of after) {
      expect(strengthIds.has(run.after_session_id!)).toBe(true);
      expect(run.is_race).toBe(false);
    }
    // Make a combined run hard: the server check reports it (it saw
    // `placement: null` before and missed `hard_run_in_combine`).
    const r = await edit(s.h, version, [
      {
        type: "update_run_session",
        session_id: after[0]!.session_id,
        run_type: "intervals",
      },
    ]);
    expect(r.error, JSON.stringify(r.error)).toBeNull();
    const codes = r.result!.validation!.findings!.map((f) => f.code);
    expect(codes).toContain("hard_run_in_combine");
    // Reading gives the same findings.
    const read = await s.h.plans.validate({
      plan_version_id: version.plan_version_id,
    });
    expect(read.findings).toEqual(r.result!.validation!.findings);
  });

  it("travel with a copy in the family and in a new family (anchor follows its session)", async () => {
    const s = setup(combine());
    const source = (await create(s.h, s)).plan!.version;
    const same = await s.h.ok("create_plan_version", {
      request_id: "copy-same",
      source_plan_version_id: source.plan_version_id,
    });
    const fresh = await s.h.ok("create_plan_version", {
      request_id: "copy-new",
      source_plan_version_id: source.plan_version_id,
      as_new_family: true,
    });
    const shape = (v: TrainingPlanVersion) => {
      const names = new Map(
        v.sessions.map((x) => [x.session_id, x.session_name]),
      );
      return (v.run_sessions ?? []).map((r) => ({
        name: r.session_name,
        placement: r.placement,
        after:
          r.after_session_id === undefined
            ? undefined
            : names.get(r.after_session_id),
        is_race: r.is_race,
      }));
    };
    expect(shape(same.plan!.version)).toEqual(shape(source));
    expect(shape(fresh.plan!.version)).toEqual(shape(source));
    // Same family: same ids; new family: the anchor is the copy's own session.
    const copyIds = new Set(
      fresh.plan!.version.sessions.map((x) => x.session_id),
    );
    for (const run of fresh.plan!.version.run_sessions ?? [])
      if (run.after_session_id !== undefined)
        expect(copyIds.has(run.after_session_id)).toBe(true);
  });

  it.each(PLANNER_MODES)(
    "are copied in route %s too (data care, Handbuch 3.5)",
    async (planner) => {
      const s = setup(combine());
      const source = (await create(s.h, s)).plan!.version;
      const data = ArnoldDatasetSchema.parse(
        JSON.parse(
          JSON.stringify(await s.h.dataset()).replaceAll('"gen-', '"src-'),
        ),
      );
      const id = source.plan_version_id.replace(/^gen-/, "src-");
      const h = harness("empty", { dataset: data, planner, now: MONDAY });
      const copy = await h.ok("create_plan_version", {
        request_id: "copy-route",
        source_plan_version_id: id,
      });
      const rows = (await h.dataset()).planRunSessions.filter(
        (r) => r.plan_version_id === copy.plan!.version.plan_version_id,
      );
      expect(rows.some((r) => r.placement === "after_strength")).toBe(true);
      for (const row of rows) expect(row.is_race).toBe(false);
    },
  );

  it("route v2 refuses to remove a strength session a run follows, in any order of the batch", async () => {
    const s = setup(combine());
    const version = (await create(s.h, s)).plan!.version;
    const run = (version.run_sessions ?? []).find(
      (r) => r.placement === "after_strength",
    )!;
    const r = await edit(s.h, version, [
      { type: "remove_session", session_id: run.after_session_id },
    ]);
    expect(r.ok).toBe(false);
    expect(r.error!.code).toBe("VALIDATION_ERROR");
    expect(r.error!.message).toContain(run.session_name);
    // OR-75 Nr. 2: checked after the whole batch, so removing the session
    // first and its run second is the same as the other way round.
    for (const edits of [
      [
        { type: "remove_session", session_id: run.after_session_id },
        { type: "remove_run_session", session_id: run.session_id },
      ],
      [
        { type: "remove_run_session", session_id: run.session_id },
        { type: "remove_session", session_id: run.after_session_id },
      ],
    ]) {
      const f = await fork(s.h, version);
      const done = await edit(
        f.h,
        f.version,
        JSON.parse(JSON.stringify(edits).replaceAll('"gen-', '"src-')),
      );
      expect(done.error, JSON.stringify(done.error)).toBeNull();
    }
  });

  it("replace_draft_sessions: a run follows the new session on its day, else the batch is refused", async () => {
    const s = setup(combine());
    const version = (await create(s.h, s)).plan!.version;
    const reps = CATALOG.find(
      (e) =>
        e.status === "active" &&
        e.kind === "strength" &&
        traitsOf(e).measure === "reps",
    )!;
    const inputs = (keep: (day: number | null) => boolean) =>
      version.sessions
        .filter((x) => keep(x.preferred_weekday ?? null))
        .map((x) => ({
          session_name: `${x.session_name} neu`,
          preferred_weekday: x.preferred_weekday,
          exercises: [
            {
              exercise_id: reps.exercise_id,
              target_sets: 3,
              rep_min: 8,
              rep_max: 12,
            },
          ],
        }));
    const runs = (version.run_sessions ?? []).filter(
      (r) => r.placement === "after_strength",
    );
    // Same days: every run follows the new session on its weekday.
    const f = await fork(s.h, version);
    const same = await edit(f.h, f.version, [
      { type: "replace_draft_sessions", sessions: inputs(() => true) },
    ]);
    expect(same.error, JSON.stringify(same.error)).toBeNull();
    const after = same.result!.plan!.version;
    const dayOf = new Map(
      after.sessions.map((x) => [x.session_id, x.preferred_weekday]),
    );
    for (const run of after.run_sessions ?? [])
      if (run.placement === "after_strength") {
        expect(dayOf.has(run.after_session_id!)).toBe(true);
        expect(dayOf.get(run.after_session_id!)).toBe(run.preferred_weekday);
      }
    // Without a session on the run's day: refused, naming the run.
    const gone = runs[0]!.preferred_weekday;
    const refused = await edit(s.h, version, [
      {
        type: "replace_draft_sessions",
        sessions: inputs((day) => day !== gone),
      },
    ]);
    expect(refused.ok).toBe(false);
    expect(refused.error!.code).toBe("VALIDATION_ERROR");
    expect(refused.error!.message).toContain(runs[0]!.session_name);
  });
});

/* ------------------------------------------------------------ B-12, B-13 */

/** A rule that only records the week state it was given. */
function recorder(seen: (PlannerState | null)[]): PlanRule {
  return {
    codes: ["no_rest_day"],
    check(input) {
      seen.push(input.context.week_state);
      return [];
    },
  };
}

describe("a draft is checked against the whole week of its start (B-12)", () => {
  it("Monday and Friday give the same findings; Friday cannot activate around a hard lock", async () => {
    // GUTACHTEN-W3-teil-B P13: two extra hard runs on Tuesday and Wednesday.
    const profile = withRun(
      { run_placement: "split", days_per_week: 5 },
      { runs_per_week: 2 },
    );
    const s = setup(profile, MONDAY);
    let v = (await create(s.h, s)).plan!.version;
    const r = await edit(s.h, v, [
      {
        type: "add_run_session",
        session_name: "Intervalle X",
        run_type: "intervals",
        preferred_weekday: 2,
      },
      {
        type: "add_run_session",
        session_name: "Tempo X",
        run_type: "tempo",
        preferred_weekday: 3,
      },
    ]);
    expect(r.error, JSON.stringify(r.error)).toBeNull();
    v = r.result!.plan!.version;
    const monday = r.result!.validation!;
    expect(blocks(monday.findings)).toContain("hard_run_forbidden");
    expect(
      monday.findings!.find((f) => f.code === "hard_run_forbidden")!.class,
    ).toBe("hard");

    s.h.advance(4 * DAY); // Friday
    const friday = await s.h.plans.validate({
      plan_version_id: v.plan_version_id,
    });
    expect(friday.findings).toEqual(monday.findings);
    // The overridable ones get an exception; the hard lock stays.
    const overrides = friday
      .findings!.filter((f) => f.class === "overridable" && f.status === "open")
      .map((f) => ({
        type: "set_plan_override",
        code: f.code,
        scope: f.scope,
        user_wording: WORDS,
      }));
    const o = await edit(s.h, v, overrides);
    expect(o.error, JSON.stringify(o.error)).toBeNull();
    v = o.result!.plan!.version;
    expect(o.result!.validation!.activatable).toBe(false);
    const act = await s.h.write("activate_training_plan", {
      request_id: "act-friday",
      plan_version_id: v.plan_version_id,
      expected_row_revision: v.row_revision,
      confirmation: {
        plan_version_id: v.plan_version_id,
        row_revision: v.row_revision,
        confirmed: true,
      },
    });
    expect(act.ok).toBe(false);
    expect(act.error!.code).toBe("PLAN_INVALID");
    expect(act.error!.details.join(" ")).toContain("hard_run_forbidden");
  });

  it("passes the week from Monday for a draft and the current week for an active version", async () => {
    const seen: (PlannerState | null)[] = [];
    const s = setup(combine(), FRIDAY, { planRules: [recorder(seen)] });
    const v = (await create(s.h, s)).plan!.version;
    const draftState = seen.at(-1)!;
    expect(draftState).not.toBeNull();
    expect(draftState.today_local).toBe("2026-12-07");
    expect(draftState.week_start_local).toBe("2026-12-07");
    expect(draftState.plan_start_date).toBe("2026-12-07");
    expect(draftState.completed).toEqual({ strength: 0, runs: 0, mobility: 0 });
    await s.h.ok("activate_training_plan", {
      request_id: "act",
      plan_version_id: v.plan_version_id,
      expected_row_revision: v.row_revision,
      confirmation: {
        plan_version_id: v.plan_version_id,
        row_revision: v.row_revision,
        confirmed: true,
      },
    });
    // The activation itself checked the draft from Monday.
    expect(seen.at(-1)!.today_local).toBe("2026-12-07");
    await s.h.plans.validate({ plan_version_id: v.plan_version_id });
    const active = seen.at(-1)!;
    expect(active.today_local).toBe("2026-12-11");
    expect(active.plan_start_date).toBe("2026-12-11");
  });

  it("draftWeekState keeps the locks and counts the race from Monday", () => {
    const base: PlannerState = {
      week_start_local: "2026-12-07",
      today_local: "2026-12-11",
      plan_start_date: "2026-12-11",
      completed: { strength: 1, runs: 1, mobility: 0 },
      days_to_race: 10,
      days_since_race: null,
      last_race_distance: null,
      longest_30d_min: 40,
      last_week_run_minutes: 90,
      strength_gap_days: 3,
      run_gap_days: 20,
      run_block_start_date: null,
      run_build_week: null,
      weeks_since_lighter_week: null,
      days_since_lighter_week: null,
      leg_block_week: null,
      plyo_block_week: null,
      lighter_week: null,
    };
    const known = { run: { race_distance_km: 10 } } as Pick<
      PlannerProfile,
      "run"
    >;
    const unknown = { run: { race_distance_km: null } } as Pick<
      PlannerProfile,
      "run"
    >;
    expect(draftWeekState(base, known)).toEqual({
      ...base,
      today_local: "2026-12-07",
      plan_start_date: "2026-12-07",
      completed: { strength: 0, runs: 0, mobility: 0 },
      days_to_race: 14,
    });
    // A race on Wednesday seen from Friday is a race of this week.
    const earlier = {
      ...base,
      days_to_race: null,
      days_since_race: 2,
      last_race_distance: "10k" as const,
    };
    expect(draftWeekState(earlier, known)).toMatchObject({
      days_to_race: 2,
      days_since_race: null,
      last_race_distance: null,
    });
    // OR-75 Nr. 3: without a known distance it stays a race behind, at
    // most on the Monday, with its distance; nothing is turned into a race
    // ahead that the week could not plan.
    for (const profile of [unknown, null])
      expect(draftWeekState(earlier, profile)).toMatchObject({
        days_to_race: null,
        days_since_race: 0,
        last_race_distance: "10k",
      });
    // A race before this week stays behind it.
    expect(
      draftWeekState(
        {
          ...base,
          days_to_race: null,
          days_since_race: 9,
          last_race_distance: "5k",
        },
        unknown,
      ),
    ).toMatchObject({
      days_to_race: null,
      days_since_race: 5,
      last_race_distance: "5k",
    });
    // On a Monday nothing moves but the plan start and the counts.
    const monday = {
      ...base,
      today_local: "2026-12-07",
      plan_start_date: "2026-12-07",
    };
    expect(draftWeekState(monday, known).days_to_race).toBe(10);
  });

  it("a race earlier this week without a known distance does not fail the check", async () => {
    const profile = withRun(
      { run_placement: "split", days_per_week: 4 },
      { goal: "10k", race_date: "2026-12-09", race_distance_km: null },
    );
    const built = buildStoredScaffold({
      profile,
      mode: "onboarding",
      catalog: CATALOG,
      plan_start_local: "2026-12-11",
      now: new Date(FRIDAY),
    });
    expect(built.status).toBe("ok");
    if (built.status !== "ok") return;
    const seen: (PlannerState | null)[] = [];
    const h = harness("empty", {
      dataset: DATASET,
      planner: "v2",
      now: FRIDAY,
      planRules: [
        ...PLAN_RULE_SET.filter((r) => !r.codes.includes("no_rest_day")),
        recorder(seen),
      ],
    });
    const response = await h.plans.createFromScaffold({
      request_id: "race-no-distance",
      scaffold: built.scaffold,
      built: buildPlanFromPicks(built.scaffold, [], CATALOG),
      overrides: [],
      origin: "ai_proposal",
      dry_run: true,
    });
    expect(response.error, JSON.stringify(response.error)).toBeNull();
    expect(seen.at(-1)).toMatchObject({
      days_to_race: null,
      days_since_race: 0,
    });
  });
});

describe("one time zone from the dataset in every path (B-13)", () => {
  it("takes the newest workout, then the newest adjustment, else UTC", () => {
    const workout = (date: string, timezone: string) =>
      ({ workout_date_local: date, timezone, started_at_utc: null }) as never;
    expect(
      checkTimezone({
        workouts: [
          workout("2026-12-01", "Europe/Berlin"),
          workout("2026-12-03", "Pacific/Auckland"),
        ],
      }),
    ).toBe("Pacific/Auckland");
    expect(
      checkTimezone({
        workouts: [],
        planAdjustments: [
          {
            timezone: "America/New_York",
            created_at_utc: "2026-12-01T00:00:00Z",
          },
          { timezone: "Asia/Tokyo", created_at_utc: "2026-12-02T00:00:00Z" },
        ] as never,
      }),
    ).toBe("Asia/Tokyo");
    expect(checkTimezone({ workouts: [] })).toBe("UTC");
  });

  it("writes and reads the same findings at the day boundary (Sunday 20:00 UTC)", async () => {
    const s = setup(randomProfileOf("free", 3), "2026-12-13T20:00:00Z");
    const written = (await create(s.h, s)).validation!;
    const id = (await s.h.plans.getPlan()).plan.plan_version_id;
    const read = await s.h.plans.validate({
      plan_version_id: id,
      timezone: "Pacific/Auckland",
    });
    expect(read.findings).toEqual(written.findings);
    expect((await s.h.plans.getPlan()).validation!.findings).toEqual(
      written.findings,
    );
  });
});

/* ------------------------------------------------------------ B-01 */

describe("no numbered names in route v2 (B-01)", () => {
  it("a planner plan with twice the same template name gets the weekday, not a number", async () => {
    // GUTACHTEN-W3-teil-B: free-0, six strength days, each template twice.
    const s = setup(randomProfileOf("free", 0));
    const names = s.plan.strength.map((x) => x.session_name);
    expect(new Set(names).size).toBe(names.length);
    const result = await create(s.h, s);
    const codes = result.validation!.findings!.map((f) => f.code);
    expect(codes).not.toContain("session_names_numbered");
    for (const session of result.plan!.version.sessions)
      expect(session.session_name).not.toMatch(/\s\d+$/);
  });

  it("refuses two units with the same name with DUPLICATE_SESSION_NAME and writes nothing", async () => {
    const s = setup(randomProfileOf("free", 0));
    const [first, second] = s.plan.strength;
    second!.session_name = first!.session_name;
    const before = (await s.h.dataset()).plans.length;
    const response = await s.h.plans.createFromScaffold({
      request_id: "dup",
      scaffold: s.scaffold,
      built: s.plan,
      overrides: [],
      origin: "ai_proposal",
    });
    expect(response.ok).toBe(false);
    expect(response.error!.code).toBe("VALIDATION_ERROR");
    expect(response.error!.details).toEqual([
      `DUPLICATE_SESSION_NAME: ${first!.session_name}`,
    ]);
    expect((await s.h.dataset()).plans.length).toBe(before);
  });
});

/* ------------------------------------------------------------ B-03 */

describe("measure of a pick (B-03)", () => {
  it("a repetitions exercise on a hold place gets the role's range, a hold on a reps place its seconds", () => {
    let holdPlace = false;
    let repsPlace = false;
    for (let i = 0; i < 40 && !(holdPlace && repsPlace); i++) {
      const s = setup(randomProfileOf("free", i));
      const slots = s.scaffold.template.sessions.flatMap((x) => x.slots);
      const itemOf = (
        plan: ReturnType<typeof buildPlanFromPicks>,
        id: string,
      ) =>
        plan.strength.flatMap((x) => x.exercises).find((e) => e.slot_id === id);
      const hold = slots.find((x) => x.target_seconds !== null);
      const reps = CATALOG.find(
        (e) =>
          e.status === "active" &&
          e.kind === "strength" &&
          traitsOf(e).measure === "reps",
      )!;
      if (hold && !holdPlace) {
        const plan = buildPlanFromPicks(
          s.scaffold,
          [{ slot_id: hold.slot_id, exercise_id: reps.exercise_id }],
          CATALOG,
        );
        const item = itemOf(plan, hold.slot_id);
        if (item) {
          holdPlace = true;
          expect(item.target_seconds).toBeNull();
          expect(item.rep_min).not.toBeNull();
          expect(item.rep_max).not.toBeNull();
          expect(item.rep_max!).toBeGreaterThanOrEqual(item.rep_min!);
          expect(item.target_rir).not.toBeNull();
          expect(plan.measure_mismatch_slot_ids).toContain(hold.slot_id);
          // With its own repetitions the pick's numbers win.
          const own = buildPlanFromPicks(
            s.scaffold,
            [
              {
                slot_id: hold.slot_id,
                exercise_id: reps.exercise_id,
                rep_min: 10,
                rep_max: 15,
              },
            ],
            CATALOG,
          );
          expect(itemOf(own, hold.slot_id)).toMatchObject({
            rep_min: 10,
            rep_max: 15,
            target_seconds: null,
          });
        }
      }
      const repsSlot = slots.find((x) => x.reps_min !== null);
      const timed = CATALOG.find(
        (e) =>
          e.status === "active" &&
          e.kind === "strength" &&
          traitsOf(e).measure === "seconds",
      )!;
      if (repsSlot && !repsPlace) {
        const plan = buildPlanFromPicks(
          s.scaffold,
          [{ slot_id: repsSlot.slot_id, exercise_id: timed.exercise_id }],
          CATALOG,
        );
        const item = itemOf(plan, repsSlot.slot_id);
        if (item) {
          repsPlace = true;
          expect(item).toMatchObject({
            rep_min: null,
            rep_max: null,
            target_rir: null,
          });
          expect(item.target_seconds).toBe(traitsOf(timed).hold_s);
        }
      }
    }
    expect(holdPlace && repsPlace).toBe(true);
  });

  it("no offered candidate leaves rep_range_missing (dry run through the service, real dose rule)", async () => {
    const dose = PLAN_RULE_SET.filter((r) =>
      r.codes.includes("rep_range_missing"),
    );
    let checked = 0;
    let mismatched = 0;
    for (let i = 0; i < 40; i++) {
      const profile = randomProfileOf("free", i);
      const status = buildStoredScaffold({
        profile,
        mode: "onboarding",
        catalog: CATALOG,
        plan_start_local: MONDAY.slice(0, 10),
        now: new Date(MONDAY),
      }).status;
      if (status !== "ok") continue; // needs_input / conflict: no plan
      const s = setup(profile, MONDAY, { planRules: dose });
      const { scaffold } = s;
      // Every candidate of every place, one pick per place and round.
      const offers = scaffold.template.sessions
        .flatMap((x) => x.slots)
        .map((slot) => ({
          slot,
          ids: candidatesFor(slot, scaffold.profile, CATALOG, []).map(
            (c) => c.exercise_id,
          ),
        }));
      const rounds = Math.max(0, ...offers.map((o) => o.ids.length));
      for (let k = 0; k < rounds; k++) {
        const picks = offers
          .filter((o) => o.ids[k] !== undefined)
          .map((o) => ({ slot_id: o.slot.slot_id, exercise_id: o.ids[k]! }));
        const built = buildPlanFromPicks(scaffold, picks, CATALOG);
        mismatched += built.measure_mismatch_slot_ids.length;
        const response = await s.h.plans.createFromScaffold({
          request_id: `b03-${i}-${k}`,
          scaffold,
          built,
          overrides: [],
          origin: "ai_proposal",
          dry_run: true,
        });
        // B-02 (catalog, W3-09k) can still refuse a whole plan; that is not this finding.
        if (!response.ok) {
          expect(response.error!.code).toBe("VALIDATION_ERROR");
          continue;
        }
        checked += built.strength.flatMap((x) => x.exercises).length;
        const missing = response.result!.validation!.findings!.filter(
          (f) => f.code === "rep_range_missing",
        );
        expect(missing, `free-${i} round ${k}`).toEqual([]);
      }
    }
    expect(checked).toBeGreaterThan(500);
    // W3-09c (B-03 planner side): a place offers only exercises of its own
    // measure, so no offered pick has another measure any more.
    expect(mismatched).toBe(0);
  });
});

/* ------------------------------------------------------------ B-17 */

describe("a repeated request_id with a rebuilt scaffold (B-17)", () => {
  it("replays the stored receipt; another plan under the same id is refused", async () => {
    const profile = randomProfileOf("free", 3);
    const s = setup(profile);
    await create(s.h, s, "same-request");
    s.h.advance(5000);
    const rebuilt = buildStoredScaffold({
      profile,
      mode: "onboarding",
      catalog: CATALOG,
      plan_start_local: MONDAY.slice(0, 10),
      now: new Date(Date.parse(MONDAY) + 5000),
    });
    if (rebuilt.status !== "ok") throw new Error(rebuilt.status);
    expect(rebuilt.scaffold.created_at_utc).not.toBe(s.scaffold.created_at_utc);
    const again = await s.h.plans.createFromScaffold({
      request_id: "same-request",
      scaffold: rebuilt.scaffold,
      built: buildPlanFromPicks(rebuilt.scaffold, [], CATALOG),
      overrides: [],
      origin: "ai_proposal",
      name: "Plan",
    });
    expect(again.error, JSON.stringify(again.error)).toBeNull();
    expect(again.replayed).toBe(true);
    expect((await s.h.dataset()).plans).toHaveLength(1);
    const other = await s.h.plans.createFromScaffold({
      request_id: "same-request",
      scaffold: rebuilt.scaffold,
      built: buildPlanFromPicks(rebuilt.scaffold, [], CATALOG),
      overrides: [],
      origin: "ai_proposal",
      name: "Ein anderer Plan",
    });
    expect(other.error!.code).toBe("DUPLICATE_OPERATION");
  });
});

/* ------------------------------------------------------------ B-19 */

describe("scope keys in a fixed order (B-19)", () => {
  it("orders the scope as SCOPE_FIELDS in writing and reading", async () => {
    const reversed: PlanRule = {
      codes: ["leg_load_above_skeleton"],
      check: (input) =>
        input.plan.sessions.slice(0, 1).map((session) => ({
          code: "leg_load_above_skeleton" as const,
          message_de: "",
          fix_hint_de: null,
          drawback_de: null,
          scope: {
            weekday: session.weekday ?? 1,
            session_id: session.session_id,
          },
          data: {},
        })),
    };
    const s = setup(randomProfileOf("free", 3), MONDAY, {
      planRules: [
        ...PLAN_RULE_SET.filter(
          (r) => !r.codes.includes("leg_load_above_skeleton"),
        ),
        reversed,
      ],
    });
    const written = (await create(s.h, s)).validation!;
    const finding = written.findings!.find(
      (f) => f.code === "leg_load_above_skeleton",
    )!;
    expect(Object.keys(finding.scope)).toEqual(["session_id", "weekday"]);
    const id = (await s.h.plans.getPlan()).plan.plan_version_id;
    const read = await s.h.plans.validate({ plan_version_id: id });
    expect(JSON.stringify(read.findings)).toBe(
      JSON.stringify(written.findings),
    );
  });
});

/* ------------------------------------------------------------ A-1 */

describe("every unit of a planned draft has a weekday (A-1, server side)", () => {
  it("refuses 'no weekday' for strength, run and cardio units", async () => {
    const s = setup(combine());
    const v = (await create(s.h, s)).plan!.version;
    const strength = v.sessions[0]!;
    const run = v.run_sessions![0]!;
    for (const e of [
      {
        type: "set_session_weekday",
        session_id: strength.session_id,
        preferred_weekday: null,
      },
      {
        type: "update_run_session",
        session_id: run.session_id,
        preferred_weekday: null,
      },
      { type: "add_run_session", session_name: "Locker X", run_type: "easy" },
      {
        type: "add_run_session",
        session_name: "Locker Y",
        run_type: "easy",
        preferred_weekday: null,
      },
      {
        type: "add_cardio_session",
        minutes: 30,
        intensity: "easy",
        modality: "bike",
        preferred_weekday: null,
      },
      {
        type: "add_cardio_session",
        minutes: 30,
        intensity: "easy",
        modality: "bike",
      },
      {
        type: "add_session",
        session_name: "Extra",
        exercises: [
          {
            exercise_id: strength.exercises[0]!.exercise_id,
            target_sets: 3,
            rep_min: 8,
            rep_max: 12,
          },
        ],
      },
      {
        type: "duplicate_session",
        session_id: strength.session_id,
        session_name: "Kopie",
      },
    ]) {
      const r = await edit(s.h, v, [e]);
      expect(r.ok, `${e.type} ${JSON.stringify(e)}`).toBe(false);
      expect(r.error!.code, e.type).toBe("VALIDATION_ERROR");
    }
    // With a day the new session is accepted.
    const taken = new Set([
      ...v.sessions.map((x) => x.preferred_weekday),
      ...(v.run_sessions ?? []).map((x) => x.preferred_weekday),
    ]);
    const free = [1, 2, 3, 4, 5, 6, 7].find((d) => !taken.has(d))!;
    const ok = await edit(s.h, v, [
      {
        type: "add_session",
        session_name: "Extra",
        preferred_weekday: free,
        exercises: [
          {
            exercise_id: strength.exercises[0]!.exercise_id,
            target_sets: 3,
            rep_min: 8,
            rep_max: 12,
          },
        ],
      },
    ]);
    expect(ok.error, JSON.stringify(ok.error)).toBeNull();
    expect(
      ok.result!.plan!.version.sessions.find((x) => x.session_name === "Extra")!
        .preferred_weekday,
    ).toBe(free);
  });

  it("route v1 refuses the new weekday field; an own plan in route v2 keeps units without a day", async () => {
    const v1 = harness("active_ppl", { planner: "v1" });
    const p1 = (await v1.plans.getPlan()).plan;
    const draft1 = (
      await v1.ok("create_plan_version", {
        request_id: "c1",
        source_plan_version_id: p1.plan_version_id,
      })
    ).plan!.version;
    const refused = await edit(v1, draft1, [
      {
        type: "duplicate_session",
        session_id: draft1.sessions[0]!.session_id,
        preferred_weekday: 3,
      },
    ]);
    expect(refused.error!.code).toBe("VALIDATION_ERROR");
    const v2 = harness("active_ppl", { planner: "v2" });
    const p2 = (await v2.plans.getPlan()).plan;
    const draft2 = (
      await v2.ok("create_plan_version", {
        request_id: "c2",
        source_plan_version_id: p2.plan_version_id,
      })
    ).plan!.version;
    const own = await edit(v2, draft2, [
      { type: "duplicate_session", session_id: draft2.sessions[0]!.session_id },
    ]);
    expect(own.error, JSON.stringify(own.error)).toBeNull();
  });
});

/* ------------------------------------------------------------ A-5 */

describe("a new session takes over the binding of a gone one (A-5)", () => {
  it("binds the new session on the template's day and checks its places", async () => {
    const s = setup(randomProfileOf("free", 3));
    let v = (await create(s.h, s)).plan!.version;
    const data = await s.h.dataset();
    const row = data.plans.find(
      (p) => p.plan_version_id === v.plan_version_id,
    )!;
    const scaffold = row.week_scaffold!;
    if (scaffold.kind !== "planned") throw new Error("planned");
    const [key, gone] = Object.entries(scaffold.bindings).find(([k]) =>
      k.startsWith("s:"),
    )!;
    const session = v.sessions.find((x) => x.session_id === gone)!;
    // Remove it and add a session with one isolation exercise on its day.
    const r = await edit(s.h, v, [
      { type: "remove_session", session_id: gone },
      {
        type: "add_session",
        session_name: "Neu",
        preferred_weekday: session.preferred_weekday,
        exercises: [
          { exercise_id: "plank", target_sets: 3, target_seconds: 30 },
        ],
      },
    ]);
    expect(r.error, JSON.stringify(r.error)).toBeNull();
    v = r.result!.plan!.version;
    const fresh = v.sessions.find((x) => x.session_name === "Neu")!;
    const after = (await s.h.dataset()).plans.find(
      (p) => p.plan_version_id === v.plan_version_id,
    )!.week_scaffold!;
    if (after.kind !== "planned") throw new Error("planned");
    expect(after.bindings[key]).toBe(fresh.session_id);
    // The places of the template are checked on it: a plank does not fill
    // the main place of the session it replaced.
    const unfilled = r.result!.validation!.findings!.filter(
      (f) => f.code === "main_slot_unfilled",
    );
    expect(unfilled.map((f) => f.scope.session_id)).toContain(fresh.session_id);
  });
});

/* ------------------------------------------------------------ B-14, B-16 */

describe("exceptions set by the server (B-14, B-16; OR-76)", () => {
  const split = () =>
    withRun({ run_placement: "split", days_per_week: 5 }, { runs_per_week: 2 });
  const findingOf = (
    v: {
      findings?: readonly {
        code: string;
        scope: object;
        status: string;
        data: Record<string, unknown>;
      }[];
    },
    code: string,
  ) => v.findings!.find((f) => f.code === code);

  it.each([
    ["without value", {}],
    ["with value 1e9 (OR-78)", { value: 1e9 }],
  ])(
    "an exception %s covers exactly today's deviation, not a later larger one",
    async (_label, extra) => {
      const s = setup(split(), MONDAY);
      let v = (await create(s.h, s)).plan!.version;
      const r = await edit(s.h, v, [
        {
          type: "add_run_session",
          session_name: "Intervalle X",
          run_type: "intervals",
          preferred_weekday: 2,
        },
        {
          type: "add_run_session",
          session_name: "Tempo X",
          run_type: "tempo",
          preferred_weekday: 3,
        },
      ]);
      expect(r.error, JSON.stringify(r.error)).toBeNull();
      v = r.result!.plan!.version;
      const open = findingOf(r.result!.validation!, "hard_units_exceeded")!;
      expect(open.status).toBe("open");
      const today = open.data.value as number;
      const set = await edit(s.h, v, [
        {
          type: "set_plan_override",
          code: "hard_units_exceeded",
          scope: {},
          user_wording: WORDS,
          ...extra,
        },
      ]);
      expect(set.error, JSON.stringify(set.error)).toBeNull();
      v = set.result!.plan!.version;
      const stored = (await s.h.dataset()).plans
        .find((p) => p.plan_version_id === v.plan_version_id)!
        .overrides!.find((o) => o.code === "hard_units_exceeded")!;
      expect(stored.value).toBe(today);
      expect(
        findingOf(set.result!.validation!, "hard_units_exceeded")!.status,
      ).toBe("overridden_pending");
      // One more hard unit: the exception no longer covers it.
      const more = await edit(s.h, v, [
        {
          type: "add_run_session",
          session_name: "Intervalle Y",
          run_type: "intervals",
          preferred_weekday: 5,
        },
      ]);
      expect(more.error, JSON.stringify(more.error)).toBeNull();
      const after = findingOf(more.result!.validation!, "hard_units_exceeded")!;
      expect(after.data.value as number).toBeGreaterThan(today);
      expect(after.status).toBe("open");
    },
  );

  it("an exception with value 1e9 but no open finding is not stored (as before)", async () => {
    const s = setup(split(), MONDAY);
    const v = (await create(s.h, s)).plan!.version;
    const r = await edit(s.h, v, [
      {
        type: "set_plan_override",
        code: "hard_units_exceeded",
        scope: {},
        user_wording: WORDS,
        value: 1e9,
      },
    ]);
    expect(r.error, JSON.stringify(r.error)).toBeNull();
    expect(r.result!.warnings.join(" ")).toContain("override_unused");
    const row = (await s.h.dataset()).plans.find(
      (p) => p.plan_version_id === v.plan_version_id,
    )!;
    expect(row.overrides ?? []).toEqual([]);
  });

  it("an exception names a hard cardio session in run_session_id", async () => {
    const s = setup(split(), MONDAY);
    let v = (await create(s.h, s)).plan!.version;
    const taken = new Set([
      ...v.sessions.map((x) => x.preferred_weekday),
      ...(v.run_sessions ?? []).map((x) => x.preferred_weekday),
    ]);
    const cardioIds = new Set<string>();
    let target: { code: string; scope: Record<string, unknown> } | undefined;
    for (const day of [1, 2, 3, 4, 5, 6, 7].filter((d) => !taken.has(d))) {
      const r = await edit(s.h, v, [
        {
          type: "add_cardio_session",
          minutes: 40,
          intensity: "hard",
          modality: "rowing",
          preferred_weekday: day,
        },
      ]);
      if (!r.ok) continue;
      const next = r.result!.plan!.version;
      for (const c of next.cardio_sessions ?? []) cardioIds.add(c.session_id);
      target = r.result!.validation!.findings!.find(
        (f) =>
          f.class === "overridable" &&
          f.status === "open" &&
          typeof f.scope.run_session_id === "string" &&
          cardioIds.has(f.scope.run_session_id),
      );
      v = next;
      if (target) break;
      const removed = await edit(s.h, v, [
        {
          type: "remove_cardio_session",
          session_id: next.cardio_sessions![0]!.session_id,
        },
      ]);
      v = removed.result!.plan!.version;
    }
    expect(target, "a finding at a hard cardio session").toBeDefined();
    const set = await edit(s.h, v, [
      {
        type: "set_plan_override",
        code: target!.code,
        scope: target!.scope,
        user_wording: WORDS,
      },
    ]);
    expect(set.error, JSON.stringify(set.error)).toBeNull();
    const now = set.result!.validation!.findings!.find(
      (f) =>
        f.code === target!.code &&
        f.scope.run_session_id === target!.scope.run_session_id,
    )!;
    expect(now.status).toBe("overridden_pending");
  });
});
